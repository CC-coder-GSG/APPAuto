"""书籍：管理员上传有授权的电子书，拆成小节、预览、选好后登记到 QA Learn，按顺序连载。

书的原文件、图片、分节草稿和授权依据只存在平台服务器的 uploads/learning-books/<编号>/，不进数据库也不进代码仓库。
授权依据不发给 QA Learn，翻译和出题的程序接触不到，也就不会发给 AI。
选中的章节登记到 QA Learn 后，翻译、复核、排期都走原来的流程；同一节重复提交不会产生第二份。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, BinaryIO, Optional

from fastapi import HTTPException, Request
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import User
from app.services import qa_learn_client
from app.services.audit_service import audit
from app.services.content_review_service import _reviewer_name, is_configured
from app.services.daily_article_service import clear_cache
from app.services.epub_reader import IMAGE_HOST, BookError, minutes, read_epub, size_of

# 连载到哪一步：还剩几节、是不是正在推、下一节哪天推、预计哪天推完
SERIES = ("left", "now", "next_day", "ends")
logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2] / "uploads" / "learning-books"
MAX_SIZE = 100 * 1024 * 1024
BATCH, BATCH_SECONDS = 10, 12.0
KEY = r"[0-9a-f]{32}"
IMAGE_TTL = 86400
_IMAGE = re.compile(rf"{re.escape(IMAGE_HOST)}({KEY})/([0-9a-f]{{32}}\.(?:png|jpg|gif|webp))")
_SIGNED = re.compile(rf"https?://[^\s()<>/]+/learning-books/media/({KEY})/([0-9a-f]{{32}}\.(?:png|jpg|gif|webp))\?[A-Za-z0-9=&_-]*")
_lock = threading.RLock()  # 平台只有一个进程，草稿的读改写都在锁里

ERRORS = {
    "not_found": (404, "这本书还没有导入过，请刷新后再试"),
    "stale": (409, "这本书已经导入过，语言不能再改"),
    "already_published": (409, "有一节已经推送过，不能再改"),
    "bad_request": (400, "提交的内容不完整，请检查后重试"),
}


# ── 图片地址 ─────────────────────────────────
# 图片标签带不了登录信息，所以用会过期的签名地址；正文里只保存占位网址
def _sign(key: str, name: str, until: int) -> str:
    return hmac.new(settings.secret_key.encode(), f"learning-book:{key}/{name}:{until}".encode(), hashlib.sha256).hexdigest()[:32]


def public_base(request: Request) -> str:
    """访问者用的网址。从备用线路转来时框架不认它的协议头，图片会变成 http，手机打不开，所以这里自己看一眼。
    协议头只影响返回给提交者本人的图片网址，伪造它没有用处。"""
    base = str(request.base_url).rstrip("/")
    return base.replace("http://", "https://", 1) if request.headers.get("x-forwarded-proto") == "https" else base


def with_images(value: Any, base: str) -> Any:
    """把正文里的占位网址换成能打开的地址。同一天内地址不变，浏览器可以用缓存。"""
    until = (int(time.time()) // IMAGE_TTL + 2) * IMAGE_TTL
    if isinstance(value, str):
        return _IMAGE.sub(lambda m: f"{base}/learning-books/media/{m[1]}/{m[2]}?e={until}&s={_sign(m[1], m[2], until)}", value) if IMAGE_HOST in value else value
    if isinstance(value, list):
        return [with_images(x, base) for x in value]
    if isinstance(value, dict):
        return {k: with_images(v, base) for k, v in value.items()}
    return value


def without_images(value: Any) -> Any:
    """修改正文后保存时换回占位网址，签名不进库。"""
    if isinstance(value, str):
        return _SIGNED.sub(lambda m: f"{IMAGE_HOST}{m[1]}/{m[2]}", value)
    if isinstance(value, list):
        return [without_images(x) for x in value]
    if isinstance(value, dict):
        return {k: without_images(v) for k, v in value.items()}
    return value


def image_file(key: str, name: str, until: int, sign: str) -> Path:
    path = ROOT / key / "img" / name
    if until < time.time() or not hmac.compare_digest(sign, _sign(key, name, until)) or not path.is_file():
        raise HTTPException(status_code=404, detail="图片不存在或链接已过期")
    return path


# ── 草稿文件 ─────────────────────────────────
def _write(path: Path, data: Any) -> None:
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(temp, path)


def _load(key: str) -> dict:
    try:
        return json.loads((ROOT / key / "book.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=404, detail="这本书不存在，可能已被删除") from None


def _blocks(key: str) -> list[dict]:
    try:
        return json.loads((ROOT / key / "blocks.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=404, detail="这本书的正文文件不见了，请重新上传") from None


def _all() -> list[dict]:
    out = []
    for path in ROOT.glob("*/book.json"):
        if re.fullmatch(KEY, path.parent.name):
            try:
                out.append(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                logger.warning("learning book %s is unreadable", path.parent.name)
    return out


def _sizes(blocks: list[dict], zh: bool) -> list[int]:
    total = [0]
    for b in blocks:
        total.append(total[-1] + size_of(b["md"], zh))
    return total


def _excerpt(blocks: list[dict]) -> str:
    """给卡片用的简介：这一节开头的正文，去掉格式。"""
    text = ""
    for b in blocks:
        if b.get("level") or b.get("code") or b["md"].startswith(("|", "![")):
            continue
        plain = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", b["md"].replace("<br>", " "))
        plain = re.sub(r"(?m)^\s*(?:[-*>]|\d+\.)\s+", "", plain)
        text += (" " if text else "") + re.sub(r"\s+", " ", re.sub(r"[*`~\\]", "", plain)).strip()
        if len(text) >= 90:
            break
    return (text[:89] + "…" if len(text) > 90 else text) or "本节以图片、代码或表格为主。"


def _locked(part: dict) -> bool:
    """已登记，或提交后没有收到回音（可能已登记）的一节，位置和标题不能再动。"""
    return bool(part.get("sent") or part.get("trying"))


def part_title(part: dict) -> str:
    """组员看到的标题要能独立看懂：“总结”这类小标题前面带上章名。"""
    chapter, title = part.get("chapter") or "", part["title"]
    return (title if not chapter or chapter in title else f"{chapter}：{title}")[:300]


def part_text(part: dict, blocks: list[dict]) -> str:
    """一节的正文。开头统一成一个标题，书里重复的章名、节名不再出现。"""
    k = 0
    while k < len(blocks) - 1 and blocks[k].get("level") and blocks[k].get("title") in (part["title"], part.get("chapter")):
        k += 1
    return "\n\n".join([f"# {part_title(part)}", *(b["md"] for b in blocks[k:])]) + "\n"


class LearningBookService:
    def __init__(self, db: Session, client_factory=qa_learn_client.new_client):
        self.db = db
        self._client_factory = client_factory

    # ── QA Learn ──
    def _call(self, op: str, **data: Any) -> dict:
        if not is_configured():
            raise HTTPException(status_code=503, detail="学习安排尚未配置，请联系系统管理员")
        return qa_learn_client.call(settings.qa_learn_review_url, f"steer_{op}", data, self._client_factory)

    def _write_remote(self, op: str, actor: User, **data: Any) -> dict:
        body = self._call(op, user_id=actor.id, username=actor.username, **data)
        if body["status"] in ERRORS:
            code, detail = ERRORS[body["status"]]
            raise HTTPException(status_code=code, detail=detail)
        if body["status"] != "ok":
            logger.warning("qa learn book unexpected status: %s", body["status"])
            raise HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")
        return body

    def _remote(self) -> tuple[bool, dict[str, dict], list[dict]]:
        body = self._call("books")
        if body["status"] != "ok":  # 还没有升级的 QA Learn 不认识这个操作
            return False, {}, []
        return True, {x["key"]: x for x in body.get("items") or []}, body.get("topics") or []

    # ── 读 ──
    def overview(self) -> dict:
        supported, remote, topics = self._remote()
        local = {x["key"]: x for x in _all()}
        items = []
        for key in {**local, **{k: v for k, v in remote.items() if v.get("total")}}:
            x, r = local.get(key), remote.get(key)
            base = x or {"key": key, "title": r["title"], "author": r.get("author"), "language": r["language"], "created_by": _reviewer_name(r["created_by"]), "created_at": r["created_at"], "parts": []}
            items.append({
                **{k: base.get(k) for k in ("key", "title", "author", "language", "created_by", "created_at")}, "has_file": x is not None,
                "parts": len(base["parts"]), "chosen": sum(1 for p in base["parts"] if p["on"]), "sent": sum(1 for p in base["parts"] if p.get("sent")),
                "progress": {k: r.get(k) for k in ("state", "total", "published", "waiting", "review", "next", "last_day", "theme", *SERIES)} if r else None,
            })
        items.sort(key=lambda x: str(x["created_at"]), reverse=True)
        return {"configured": True, "supported": supported, "topics": topics, "items": items}

    def detail(self, key: str) -> dict:
        book, blocks = _load(key), _blocks(key)
        remote, notice = None, None
        if any(p.get("sent") for p in book["parts"]):
            try:
                body = self._call("book", key=key)
                remote = body.get("item") if body["status"] == "ok" else None
            except HTTPException as exc:
                notice = str(exc.detail)
        return self._present(book, blocks, remote, notice)

    @staticmethod
    def _present(book: dict, blocks: list[dict], remote: Optional[dict] = None, notice: Optional[str] = None) -> dict:
        zh = book["language"] == "zh"
        total = _sizes(blocks, zh)
        stage = {p["pos"]: p for p in (remote or {}).get("parts") or []}
        parts = [{
            "start": p["start"], "end": p["end"], "title": p["title"], "chapter": p.get("chapter") or "", "on": p["on"], "sent": bool(p.get("sent")), "locked": _locked(p),
            "minutes": max(1, round(minutes(total[p["end"]] - total[p["start"]], zh))), "stage": (stage.get(p["start"]) or {}).get("stage"), "day": (stage.get(p["start"]) or {}).get("day"),
        } for p in book["parts"]]
        return {**{k: book.get(k) for k in ("key", "version", "title", "author", "publisher", "language", "rights", "theme", "level", "ai", "translate", "file_name", "images", "lost_images", "created_by", "created_at")},
                "parts": parts, "state": (remote or {}).get("state"), "notice": notice, **{k: (remote or {}).get(k) for k in SERIES}}

    def text(self, key: str, start: int, end: int) -> dict:
        blocks = _blocks(key)
        if not 0 <= start < end <= len(blocks) or end - start > 5000:
            raise HTTPException(status_code=400, detail="要看的范围不对，请刷新后再试")
        return {"blocks": [{"i": start + k, "md": b["md"], "level": b.get("level") or 0} for k, b in enumerate(blocks[start:end])]}

    # ── 写草稿 ──
    def upload(self, name: str, source: BinaryIO, actor: User) -> dict:
        name = Path((name or "").replace("\\", "/")).name.strip()[:200]
        if not name.lower().endswith(".epub"):
            raise HTTPException(status_code=400, detail="目前只支持 EPUB 格式的电子书")
        key = uuid.uuid4().hex
        folder = ROOT / key
        (folder / "img").mkdir(parents=True)
        try:
            digest, size = hashlib.sha256(), 0
            with (folder / "source.epub").open("wb") as target:
                while chunk := source.read(1024 * 1024):
                    size += len(chunk)
                    if size > MAX_SIZE:
                        raise HTTPException(status_code=413, detail="电子书不能超过 100 MB")
                    digest.update(chunk)
                    target.write(chunk)
            if not size:
                raise HTTPException(status_code=400, detail="这是一个空文件")
            same = next((x for x in _all() if x.get("sha256") == digest.hexdigest()), None)
            if same:
                raise HTTPException(status_code=409, detail=f"这个文件已经上传过，就是《{same['title']}》")
            try:
                parsed = read_epub(folder / "source.epub", lambda file, data: (folder / "img" / file).write_bytes(data), f"{IMAGE_HOST}{key}/")
            except BookError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from None
            blocks = parsed.pop("blocks")
            book = {**parsed, "key": key, "version": 1, "sha256": digest.hexdigest(), "file_name": name, "title": (parsed["title"] or Path(name).stem)[:190], "rights": "", "theme": "", "level": 2, "ai": False, "translate": False,
                    "created_by": actor.username, "created_by_id": actor.id, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            _write(folder / "blocks.json", blocks)
            _write(folder / "book.json", book)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise
        audit(self.db, action="learning_book.upload", target_type="learning_book", actor_id=actor.id, target_id=key, detail=f"{book['title']}; {name}; {size} bytes"[:500])
        return self._present(book, blocks)

    def _change(self, key: str, version: int, change) -> dict:
        with _lock:
            book = _load(key)
            if book["version"] != version:
                raise HTTPException(status_code=409, detail="刚刚有别人改过，页面已更新，请核对后再操作")
            change(book)
            book["version"] += 1
            _write(ROOT / key / "book.json", book)
            return book

    def set_info(self, key: str, version: int, data: dict, actor: User) -> dict:
        sent = False

        def change(book: dict) -> None:
            nonlocal sent
            sent = any(_locked(p) for p in book["parts"])
            if data["translate"] and (book["language"] == "zh" or not data["ai"]):
                raise HTTPException(status_code=400, detail="中文书不用翻译" if book["language"] == "zh" else "翻译要把正文交给 AI，请先允许")
            if sent:  # 先改 QA Learn，失败时两边都不变
                self._save_remote({**book, **data}, actor, False)
            book.update(data)

        book = self._change(key, version, change)
        if sent:
            clear_cache()
        audit(self.db, action="learning_book.info", target_type="learning_book", actor_id=actor.id, target_id=key, detail=str({k: v for k, v in data.items() if k != "rights"})[:500])  # 授权依据不进操作记录
        return self.detail(key) if sent else self._present(book, _blocks(key))

    def set_parts(self, key: str, version: int, parts: list[dict]) -> dict:
        blocks = _blocks(key)

        def change(book: dict) -> None:
            starts = [p["start"] for p in parts]
            if starts[0] != 0 or starts != sorted(set(starts)) or starts[-1] >= len(blocks):
                raise HTTPException(status_code=400, detail="分节的位置不对，请刷新后重试")
            old, ends, out = {p["start"]: p for p in book["parts"]}, [*starts[1:], len(blocks)], []
            for p, end in zip(parts, ends):
                was = old.get(p["start"])
                # 合并、拆开后沿用所在章的名字
                near = was or max((x for x in book["parts"] if x["start"] <= p["start"]), key=lambda x: x["start"])
                row = {"start": p["start"], "end": end, "title": p["title"], "chapter": near.get("chapter") or "", "on": p["on"]}
                if was and _locked(was):
                    if (was["end"], was["title"]) != (end, p["title"]) or not p["on"]:
                        raise HTTPException(status_code=409, detail=f"“{was['title']}”已经导入，不能再合并、拆开或改名。正文有错请到“内容复核”里修改")
                    row.update({k: was[k] for k in ("sent", "trying") if was.get(k)})
                out.append(row)
            if {p["start"] for p in book["parts"] if _locked(p)} - set(starts):
                raise HTTPException(status_code=409, detail="已经导入的章节不能再合并")
            book["parts"] = out

        return self.detail(key) if any(p.get("sent") for p in self._change(key, version, change)["parts"]) else self._present(_load(key), blocks)

    # ── 导入 ──
    def _save_remote(self, book: dict, actor: User, previewed: bool) -> None:
        self._write_remote("book_save", actor, key=book["key"], title=book["title"], author=book.get("author") or "", theme=book["theme"], level=book["level"],
                           language=book["language"], ai=book["ai"], translate=book["translate"], previewed=previewed)

    def send(self, key: str, version: int, previewed: bool, actor: User) -> dict:
        """每次登记几节，页面接着调用直到完成。中途断开后再点一次，从没登记的接着来。"""
        with _lock:
            book = _load(key)
            if book["version"] != version:
                raise HTTPException(status_code=409, detail="刚刚有别人改过，页面已更新，请核对后再操作")
            if not book["theme"] or not book["rights"]:
                raise HTTPException(status_code=400, detail="请先填写授权依据和主题名")
            todo = [p for p in book["parts"] if p["on"] and not p.get("sent")]
            if not todo:
                raise HTTPException(status_code=400, detail="没有新选中的章节")
            blocks, first, begun = _blocks(key), not any(p.get("sent") for p in book["parts"]), time.monotonic()
            self._save_remote(book, actor, previewed)
            count, path = 0, ROOT / key / "book.json"
            try:
                for p in todo[:BATCH]:
                    body = blocks[p["start"]:p["end"]]
                    p["trying"] = True
                    _write(path, book)  # 先记下再提交：平台中途退出也知道哪一节可能已登记
                    try:
                        self._write_remote("book_part", actor, key=key, pos=p["start"], chapter=p.get("chapter") or "", title=part_title(p), summary=_excerpt(body), md=part_text(p, body))
                    except HTTPException as exc:
                        if exc.status_code < 500:  # 明确没有登记
                            del p["trying"]
                        raise
                    del p["trying"]
                    p["sent"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    count += 1
                    if time.monotonic() - begun > BATCH_SECONDS:
                        break
            finally:
                _write(path, book)  # 版本不变，页面可以接着提交
        if first or count == len(todo):
            audit(self.db, action="learning_book.import", target_type="learning_book", actor_id=actor.id, target_id=key,
                  detail=f"{book['title']}; previewed={previewed}; ai={book['ai']}; translate={book['translate']}; left={len(todo) - count}"[:500])
        return {"sent": count, "left": len(todo) - count}

    def set_state(self, key: str, state: str, actor: User) -> dict:
        self._write_remote("book_state", actor, key=key, state=state)
        clear_cache()  # 停用后读者马上看不到
        audit(self.db, action="learning_book.state", target_type="learning_book", actor_id=actor.id, target_id=key, detail=state)
        return {"status": "ok"}

    def delete(self, key: str, actor: User) -> dict:
        with _lock:
            book = _load(key)
            if any(_locked(p) for p in book["parts"]):
                raise HTTPException(status_code=409, detail="这本书已经导入过，不能删除。不想再用可以“停用”")
            shutil.rmtree(ROOT / key, ignore_errors=True)
        audit(self.db, action="learning_book.delete", target_type="learning_book", actor_id=actor.id, target_id=key, detail=book["title"][:500])
        return {"status": "ok"}
