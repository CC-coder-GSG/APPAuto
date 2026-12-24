"""视频附件在线播放（2026-12-24）。

<video src> 不能带 Authorization 头，所以分两步：
  1. create_ticket：前端拿附件的下载地址来换播放票据，此时校验本人权限；
  2. resolve_ticket：播放器带票据按 Range 取流。票据只对应这一个文件、有时限、随登录会话失效，
     不把登录 token 放进地址（会进访问日志）。

本系统的附件（反馈 / 学习资料 / CAD）直接读磁盘。禅道和 Jenkins 的附件接口不能按段读取，没法拖动进度，
先取到 uploads/media_cache 再播；命中缓存时仍会以本人账号向来源确认一次权限。
"""
from __future__ import annotations

import hashlib
import os
import re
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import httpx
from fastapi import HTTPException
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from app.core.account_access import ensure_active_account
from app.core.auth import session_token_for
from app.core.config import settings
from app.core.db_lifecycle import release_read_transaction
from app.models import User
from app.services.permission_service import ensure_tab_access
from app.services.zentao_v2_protocol import ZentaoAPIError

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = PROJECT_ROOT / "uploads" / "media_cache"
CACHE_MAX_BYTES = 5 * 1024 ** 3
CACHE_MAX_AGE_SECONDS = 3 * 86400
MAX_REMOTE_BYTES = 1024 ** 3
TICKET_HOURS = 6

# 浏览器有可能解码的容器格式，与前端 video-player.js 的 PLAYABLE 保持一致。
# mov 与 mp4 同源，按 mp4 声明浏览器才肯播。
VIDEO_MIME = {
    "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm",
    "ogv": "video/ogg", "ogg": "video/ogg", "mkv": "video/x-matroska", "3gp": "video/3gpp",
}

_LOCAL_URLS = [
    ("feedback", re.compile(r"/feedbacks/attachments/(\d+)/download")),
    ("learning", re.compile(r"/learning/materials/(\d+)/download")),
    ("cad", re.compile(r"/api/cad/attachments/(\d+)/download")),
    ("cad-file", re.compile(r"/api/cad/cad-files/(\d+)/download")),
]
_ZENTAO_URL = re.compile(r"/zentao/files/(\d+)")
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def video_mime(name: str) -> str:
    mime = VIDEO_MIME.get(Path(name or "").suffix.lstrip(".").lower())
    if not mime:
        raise HTTPException(415, "该文件格式不支持在线播放，请下载后查看")
    return mime


def _local_file(db: Session, user: User, source: str, item_id: int) -> tuple[Path, str]:
    if source == "feedback":
        from app.services.feedback_service import FeedbackService
        row = FeedbackService(db).get_attachment(item_id)
    elif source == "learning":
        from app.services.learning_service import LearningService
        row = LearningService(db).get_material(item_id)
    else:
        from app.services.cad_test_service import CadTestService
        ensure_tab_access(user, "cad-test")
        service = CadTestService(db)
        row = service.get_attachment(item_id) if source == "cad" else service.get_item_cad_file(item_id)
    path = PROJECT_ROOT / row.file_path
    if not path.is_file():
        raise HTTPException(404, "文件不存在或已被清理")
    return path, row.original_name


# ── 远端附件缓存 ─────────────────────────────────────────────
def _cached(identity: str, fetch) -> str:
    """fetch(target)：把文件写进 target；target 为 None 表示已有缓存，只确认本人有权读取。"""
    key = hashlib.sha256(identity.encode()).hexdigest()[:40]
    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        path = CACHE_ROOT / key
        if path.is_file():
            fetch(None)
            os.utime(path)
            return key
        CACHE_ROOT.mkdir(parents=True, exist_ok=True)
        part = CACHE_ROOT / f"{key}.{uuid.uuid4().hex[:8]}.part"
        try:
            fetch(part)
            if not part.stat().st_size:
                raise HTTPException(502, "附件内容为空")
            os.replace(part, path)
        finally:
            part.unlink(missing_ok=True)
    return key


def _zentao_video(db: Session, user: User, file_id: int) -> str:
    from app.services.zentao_system_client import get_user_zentao_web_login
    from app.services.zentao_web_session import download_file_via_web
    login = get_user_zentao_web_login(user.id, db)
    if login is None:
        raise HTTPException(400, "请先绑定本人禅道账号或重新保存禅道登录凭据")
    release_read_transaction(db)  # 取大文件可能要几十秒，期间不占数据库连接
    try:
        return _cached(f"zentao|{login.base_url}|{file_id}",
                       lambda target: download_file_via_web(login, file_id, target, max_bytes=MAX_REMOTE_BYTES))
    except ZentaoAPIError as exc:
        # 401 会让前端退出本系统登录，禅道侧的失效一律按 502 返回
        raise HTTPException(exc.status_code if exc.status_code in (403, 404, 413) else 502, exc.message) from exc


def _jenkins_video(db: Session, user: User, job: str, number: str, path: str) -> str:
    from app.services import jenkins_service
    if not job or not number.isdigit() or not path or path.startswith("/") or ".." in path:
        raise HTTPException(400, "非法的产物路径")
    creds = jenkins_service.get_binding_creds(db, user.id)
    if not creds:
        raise HTTPException(400, "当前用户未配置 Jenkins 绑定")
    release_read_transaction(db)
    base_url, account, token = creds
    job_path = "/".join(f"job/{quote(s)}" for s in job.split("/") if s)
    url = f"{base_url}/{job_path}/{number}/artifact/{quote(path)}"

    def fetch(target):
        try:
            with httpx.stream("GET", url, auth=(account, token), timeout=30.0) as response:
                if response.status_code != 200:
                    raise HTTPException(response.status_code if response.status_code in (403, 404) else 502,
                                        f"Jenkins 产物读取失败（{response.status_code}）")
                if target is None:
                    return
                size = 0
                with open(target, "wb") as out:
                    for chunk in response.iter_bytes(1024 * 1024):
                        size += len(chunk)
                        if size > MAX_REMOTE_BYTES:
                            raise HTTPException(413, "附件过大，请下载后查看")
                        out.write(chunk)
        except httpx.HTTPError as exc:
            raise HTTPException(502, "连接 Jenkins 失败，请稍后重试") from exc

    return _cached(f"jenkins|{url}", fetch)


def purge_cache() -> int:
    """删掉久未播放的缓存，并把总量压回上限（最久未播放的先删）。正在播放的文件 Windows 删不掉，下次再试。"""
    if not CACHE_ROOT.is_dir():
        return 0
    now, removed, kept = time.time(), 0, []
    for path in CACHE_ROOT.iterdir():
        try:
            info = path.stat()
            if now - info.st_mtime > (3600 if path.suffix == ".part" else CACHE_MAX_AGE_SECONDS):
                path.unlink()
                removed += 1
            else:
                kept.append((info.st_mtime, info.st_size, path))
        except OSError:
            continue
    total = sum(size for _, size, _ in kept)
    for _, size, path in sorted(kept, key=lambda item: item[0]):
        if total <= CACHE_MAX_BYTES:
            break
        try:
            path.unlink()
            total -= size
            removed += 1
        except OSError:
            continue
    return removed


# ── 播放票据 ─────────────────────────────────────────────────
def _session_mark(user: User, client_type: str) -> str:
    return hashlib.sha256((session_token_for(user, client_type) or "").encode()).hexdigest()[:16]


def create_ticket(db: Session, user: User, client_type: str, url: str, name: str) -> str:
    parts = urlsplit(url or "")
    claims: dict = {}
    for source, pattern in _LOCAL_URLS:
        if m := pattern.fullmatch(parts.path):
            _, stored_name = _local_file(db, user, source, int(m[1]))
            video_mime(stored_name)
            claims = {"src": source, "id": int(m[1])}
            break
    if not claims:
        video_mime(name)  # 禅道 / Jenkins 不单独查文件名，用页面上显示的名字判断格式
        if m := _ZENTAO_URL.fullmatch(parts.path):
            key = _zentao_video(db, user, int(m[1]))
        elif parts.path == "/jenkins/download":
            query = {k: v[0] for k, v in parse_qs(parts.query).items()}
            key = _jenkins_video(db, user, query.get("job", ""), query.get("number", ""), query.get("path", ""))
        else:
            raise HTTPException(400, "该附件不支持在线播放")
        claims = {"src": "cache", "key": key, "name": Path(name).name[-120:]}
    # 不用 sub / session 这两个登录 token 的字段名，票据因此不能拿去调用其它接口
    return jwt.encode({**claims, "media_uid": user.id, "ct": client_type, "mark": _session_mark(user, client_type),
                       "exp": datetime.now(timezone.utc) + timedelta(hours=TICKET_HOURS)},
                      settings.secret_key, algorithm=settings.algorithm)


def resolve_ticket(db: Session, ticket: str) -> tuple[Path, str]:
    expired = HTTPException(401, "播放地址已失效，请重新打开")
    try:
        claims = jwt.decode(ticket, settings.secret_key, algorithms=[settings.algorithm])
    except JWTError as exc:
        raise expired from exc
    user = db.get(User, claims.get("media_uid") or 0)
    if user is None or claims.get("mark") != _session_mark(user, claims.get("ct")):
        raise expired
    ensure_active_account(user)
    if claims["src"] != "cache":
        return _local_file(db, user, claims["src"], int(claims["id"]))
    path = CACHE_ROOT / claims["key"]
    if not path.is_file():
        raise HTTPException(404, "播放缓存已清理，请重新打开")
    return path, claims["name"]
