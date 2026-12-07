"""
新包待验证清单。

数据来源（按 Bug / 任务编号合并，无编号条目按文本去重）：
  1. 禅道构建关联的 Bug —— 开发把 Bug「解决到」占位构建，新包到达时占位构建被改名为真实版本，
     所以这个构建关联的 Bug 就是「本包修复的 Bug」（builds/{id}/bugs）。
  2. Jenkins 更新日志里的 b# / t# 编号。
  3. 更新日志里没有编号的条目、构建目的里的重点测试项。

交叉核对（flags）：
  not_in_log          在构建关联里、日志没写
  maybe_not_included  在构建关联里、日志没写，且解决时间晚于出包开始 —— 修复可能没进本包
  log_only            日志写了、但没解决到本构建（解决到了别的构建或主干）
  logged_but_active   日志写了修复，禅道里还是激活状态（可能忘了解决）
  invalid_ref         编号在禅道里查不到 / 已删除
  wontfix             不予解决 / 重复 / 设计如此等：要关闭但不算「待验证」
  prev_listed         上一包清单里已有（svn log 的起点包含上一包最后一次提交）
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppError
from app.models import BugTracking, BuildRecord, Requirement, User, Version
from app.models.build_verify import BuildVerifyConfirmation, BuildVerifyItem
from app.models.enums import VersionType
from app.models.user_zentao_binding import UserZentaoBinding
from app.services.build_changelog_parser import LogEntry, parse_changelog, similarity, text_key
from app.services.build_commit_service import commits_for_text, fetch_prepared, map_commits, prepare_fetch
from app.services.sse_service import sse_publish
from app.services.zentao_utils import normalize_version_name, parse_job_name_to_major_version_no
from app.utils.time_utils import local_now, parse_external_datetime_to_local_naive

logger = logging.getLogger(__name__)

WONTFIX_RESOLUTIONS = {"bydesign", "duplicate", "external", "notrepro", "willnotfix", "postponed", "tostory"}
KIND_ORDER = {"focus": 0, "bug": 1, "task": 2, "note": 3}
REFRESH_TTL_SECONDS = 60
_REFRESHED_AT: dict[int, float] = {}
_REFRESH_LOCK = threading.Lock()
# 禅道账号 → 姓名（构建页自带的用户表，进程内复用；禅道 v2 用户列表要管理员权限）
_ZT_NAMES: dict[str, str] = {}
# 构建记录 id → 这个包包含的 SVN 提交（已完成的构建不会再变，读到一次就缓存）
_COMMITS_CACHE: dict[int, list[dict]] = {}


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------

def _acct(value: Any) -> str:
    """禅道用户字段：字符串账号或 {account, realname}。"""
    if isinstance(value, dict):
        value = value.get("account") or value.get("realname") or ""
    text = str(value or "").strip()
    return "" if text.lower() in ("closed", "null", "none") else text


def _int(value: Any) -> Optional[int]:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _digest(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


def _flags(item: BuildVerifyItem) -> set[str]:
    return {f for f in (item.flags or "").split(",") if f}


def _set_flags(item: BuildVerifyItem, flags: set[str]) -> None:
    item.flags = ",".join(sorted(flags))[:255]


def _is_admin(user: User | None) -> bool:
    return bool(user) and getattr(user.role, "value", user.role) == "admin"


def is_shared(item: BuildVerifyItem) -> bool:
    """日志条目（无编号）没有管理员指派验证人时是共同确认制：不领用，每个人都可以确认，有人确认即算已验证。"""
    return item.kind == "note" and item.assign_mode != "assign"


def item_status(item: BuildVerifyItem, live_status: str | None = None) -> str:
    """pending | passed | failed | unresolved | invalid | wontfix | merged"""
    if item.merged_into_id:
        return "merged"
    flags = _flags(item)
    if item.kind == "bug":
        if "invalid_ref" in flags:
            return "invalid"
        status = (live_status or item.zt_status or "").lower()
        if status == "closed":
            return "passed"
        if status == "active":
            return "unresolved" if "logged_but_active" in flags else "failed"
        return "wontfix" if "wontfix" in flags else "pending"
    return item.local_state or "pending"


# ---------------------------------------------------------------------------
# 候选条目
# ---------------------------------------------------------------------------

@dataclass
class _Cand:
    kind: str
    key: str
    ref_id: Optional[int] = None
    text: str = ""
    line_no: Optional[int] = None
    sources: set[str] = field(default_factory=set)
    related: list[str] = field(default_factory=list)
    zt: Optional[dict] = None
    zt_missing: bool = False


class BuildVerifyService:
    def __init__(self, db: Session, *, client_factory: Callable[[Session], Any] | None = None):
        self.db = db
        self._client_factory = client_factory
        self._client = None
        self._client_loaded = False

    # -- 禅道客户端（系统账号；webhook 没有用户上下文）--------------------
    def _zentao(self):
        if not self._client_loaded:
            self._client_loaded = True
            try:
                if self._client_factory is not None:
                    self._client = self._client_factory(self.db)
                else:
                    from app.services.zentao_system_client import get_system_zentao_client
                    self._client = get_system_zentao_client(self.db)
            except Exception as exc:  # noqa: BLE001
                logger.warning("build verify: zentao client unavailable: %s", exc)
                self._client = None
        return self._client

    # ------------------------------------------------------------------
    # 入口：构建报告 → 每个对应小版本生成一份
    # ------------------------------------------------------------------
    def generate_for_record(self, record_id: int, *, notify: bool = True) -> dict:
        record = self.db.get(BuildRecord, record_id)
        if not record:
            raise AppError("构建记录不存在", status_code=404)
        if (record.build_status or "").upper() != "SUCCESS":
            return self._mark_record(record, "not_success", "非成功构建，不生成待验证清单")
        minors = self.minors_for_record(record)
        if not minors:
            return self._mark_record(record, "no_minor", "没有找到对应的小版本（归档未成功或大版本不存在）")
        results, errors = [], []
        for minor in minors:
            try:
                results.append(self.generate_for_minor(minor.id, record=record, notify=notify))
            except Exception as exc:  # noqa: BLE001
                logger.exception("build verify generate failed | record=%s minor=%s", record.id, minor.id)
                self.db.rollback()
                errors.append(f"{minor.version_no}: {exc}")
        total = sum(r["summary"]["total"] for r in results)
        pending = sum(r["summary"]["pending"] for r in results)
        if errors and not results:
            return self._mark_record(record, "error", "；".join(errors))
        status = "ok" if total else "empty"
        msg = f"待验证 {pending} / 共 {total} 条" if total else "本包没有关联 Bug，日志也没有可验证条目"
        warnings = [w for r in results for w in r.get("warnings", [])] + errors
        if warnings:
            msg += "；" + "；".join(warnings)
        return self._mark_record(record, status, msg, minors=[r["minor"]["id"] for r in results])

    def _mark_record(self, record: BuildRecord, status: str, message: str, minors: list[int] | None = None) -> dict:
        record.verify_status = status
        record.verify_message = (message or "")[:480]
        record.verify_generated_at = local_now()
        self.db.commit()
        try:  # 构建记录页的徽标 / 详情跟着更新
            from app.services.build_record_service import BuildRecordService
            item = BuildRecordService.serialize(record)
            item["verify"] = self.record_summaries([record.id]).get(record.id)
            sse_publish("build_record_updated", {"item": item, "action": "updated"}, channels=["global"])
        except Exception as exc:  # noqa: BLE001
            logger.warning("publish build record verify status failed: %s", exc)
        return {"status": status, "message": record.verify_message, "minor_ids": minors or []}

    def minors_for_record(self, record: BuildRecord) -> list[Version]:
        normalized = normalize_version_name(record.version_name or "")
        major_no = parse_job_name_to_major_version_no(record.job_name or "")
        if not normalized or not major_no:
            return []
        majors = (
            self.db.query(Version)
            .filter(Version.version_no == major_no, Version.version_type == VersionType.MAJOR)
            .all()
        )
        out: list[Version] = []
        for major in majors:
            minor = (
                self.db.query(Version)
                .filter(Version.parent_id == major.id, Version.version_type == VersionType.MINOR,
                        Version.version_no == normalized)
                .first()
            )
            if minor:
                out.append(minor)
        if not out and record.auto_archive_minor_version_id:
            minor = self.db.get(Version, record.auto_archive_minor_version_id)
            if minor:
                out.append(minor)
        return out

    def record_for_minor(self, minor: Version) -> BuildRecord | None:
        """找小版本对应的构建记录：自动归档时记下的 id 优先，其次按版本名 + Job 对应的大版本匹配。"""
        row = (
            self.db.query(BuildRecord)
            .filter(BuildRecord.auto_archive_minor_version_id == minor.id, BuildRecord.build_status == "SUCCESS")
            .order_by(BuildRecord.id.desc())
            .first()
        )
        if row:
            return row
        parent = self.db.get(Version, minor.parent_id) if minor.parent_id else None
        candidates = (
            self.db.query(BuildRecord)
            .filter(BuildRecord.build_status == "SUCCESS", BuildRecord.version_name.isnot(None))
            .order_by(BuildRecord.id.desc())
            .limit(2000)
            .all()
        )
        for rec in candidates:
            if normalize_version_name(rec.version_name or "") != minor.version_no:
                continue
            if parent and parse_job_name_to_major_version_no(rec.job_name or "") != parent.version_no:
                continue
            return rec
        return None

    # ------------------------------------------------------------------
    # 生成 / 刷新一份清单（幂等）
    # ------------------------------------------------------------------
    def generate_for_minor(self, minor_id: int, *, record: BuildRecord | None = None, notify: bool = False) -> dict:
        minor = self.db.get(Version, minor_id)
        if not minor or minor.version_type != VersionType.MINOR:
            raise AppError("小版本不存在", status_code=404)
        record = record or self.record_for_minor(minor)
        entries = parse_changelog(record.change_log) if record else []
        warnings: list[str] = []
        client = self._zentao()
        build_id = minor.zentao_build_id
        minor_id, parent_id = minor.id, minor.parent_id
        jenkins = self._prepare_commits(record, warnings)
        record_id = record.id if record else None
        started_at = record.build_started_at if record else None
        # 下面是禅道构建页 / Jenkins / Bug 详情的网络请求（可能数秒）：先结束读事务、释放数据库连接
        self.db.commit()

        cands: dict[str, _Cand] = {}

        def cand(kind: str, key: str, **kw) -> _Cand:
            c = cands.get(key)
            if c is None:
                c = cands[key] = _Cand(kind=kind, key=key, **kw)
            return c

        # 1) 禅道构建关联的 Bug
        build_read_ok = False
        if client is None:
            warnings.append("没有可用的禅道账号绑定，只按更新日志生成")
        elif not build_id:
            warnings.append("小版本还没有对应的禅道构建，只按更新日志生成")
        else:
            try:
                rows = self._read_build_bugs(client, int(build_id))
                for row in rows or []:
                    bid = _int(row.get("id")) if isinstance(row, dict) else None
                    if bid:
                        c = cand("bug", f"bug:{bid}", ref_id=bid)
                        c.sources.add("build")
                        c.zt = row
                build_read_ok = True
            except Exception as exc:  # noqa: BLE001
                logger.warning("build verify: read build %s bugs failed: %s", build_id, exc)
                warnings.append(f"读取禅道构建关联 Bug 失败：{exc}")

        # 谁改的：Jenkins 构建记录里的 SVN 提交（读不到时保留上次的结果）
        commits = self._fetch_commits(record_id, jenkins, warnings)
        by_key, commit_texts = map_commits(commits) if commits is not None else ({}, [])

        # 2) 更新日志
        has_log_entries = any(e.kind == "entry" for e in entries)
        for e in entries:
            text = e.text + (f"（{'；'.join(e.notes)}）" if e.notes else "")
            if e.kind == "focus":
                k = text_key(e.text)
                if k:
                    c = cand("focus", f"focus:{_digest(k)}", text=text, line_no=e.line_no)
                    c.sources.add("focus")
                continue
            if e.bug_ids:
                for bid in e.bug_ids:
                    c = cand("bug", f"bug:{bid}", ref_id=bid)
                    c.sources.add("log")
                    if not c.text:
                        c.text, c.line_no = text, e.line_no
                    for tid in e.task_ids:
                        for cm in by_key.get(f"task:{tid}", []):  # 同一行的任务提交也算这个 Bug 的改动
                            lst = by_key.setdefault(f"bug:{bid}", [])
                            if all(x["rev"] != cm["rev"] for x in lst):
                                lst.append(cm)
                        if f"t#{tid}" not in c.related:
                            c.related.append(f"t#{tid}")
                continue
            if e.task_ids:
                for tid in e.task_ids:
                    c = cand("task", f"task:{tid}", ref_id=tid)
                    c.sources.add("log")
                    if not c.text:
                        c.text, c.line_no = text, e.line_no
                continue
            k = text_key(e.text)
            if k:
                c = cand("note", f"note:{_digest(k)}", text=text, line_no=e.line_no)
                c.sources.add("log")

        # 3) 只在日志里出现的 Bug、所有任务：补禅道详情
        if client is not None:
            self._fetch_details(client, [c for c in cands.values() if c.kind in ("bug", "task") and c.zt is None])

        # 4) 写库
        minor = self.db.get(Version, minor_id)
        record = self.db.get(BuildRecord, record_id) if record_id else None
        existing = {
            it.item_key: it
            for it in self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == minor.id).all()
        }
        prev_by_key, prev_by_text = self._previous_items(minor)
        now = local_now()
        created: list[BuildVerifyItem] = []
        carried: list[tuple[BuildVerifyItem, BuildVerifyItem]] = []
        for c in cands.values():
            item = existing.get(c.key)
            is_new = item is None
            if is_new:
                item = BuildVerifyItem(minor_version_id=minor.id, kind=c.kind, item_key=c.key, local_state="pending",
                                       flags="", sources="", merge_locked=False)
                self.db.add(item)
                created.append(item)
            item.build_record_id = record.id if record else item.build_record_id
            item.ref_id = c.ref_id
            if c.text:
                item.text = c.text
                item.text_key = text_key(c.text)
            item.line_no = c.line_no if c.line_no is not None else item.line_no
            item.sources = ",".join(sorted(set(filter(None, (item.sources or "").split(","))) | c.sources))
            if c.related:
                item.related_refs = "、".join(c.related)[:255]

            # 只重算这次读到了依据的提示：禅道暂时不可用时，上次读到的「仅日志提及 / 编号无效」不能被清掉
            resettable = {"not_in_log", "maybe_not_included", "logged_but_active", "wontfix"}
            if build_read_ok:
                resettable.add("log_only")
            if c.zt is not None or c.zt_missing:
                resettable.add("invalid_ref")
            flags = _flags(item) - resettable
            if c.kind in ("bug", "task"):
                if c.zt is not None:
                    self._apply_snapshot(item, c.zt, now)
                elif c.zt_missing:
                    flags.add("invalid_ref")
            if c.kind == "bug":
                in_build, in_log = "build" in item.sources, "log" in item.sources
                if in_build and not in_log and has_log_entries:
                    late = started_at and item.zt_resolved_at and item.zt_resolved_at > started_at
                    flags.add("maybe_not_included" if late else "not_in_log")
                if in_log and not in_build and build_read_ok:
                    flags.add("log_only")
                if in_log and (item.zt_status or "").lower() == "active" and not in_build:
                    flags.add("logged_but_active")
                if (item.zt_resolution or "").lower() in WONTFIX_RESOLUTIONS:
                    flags.add("wontfix")
                if item.bug_tracking_id is None and item.ref_id:
                    bt = self.db.query(BugTracking.id).filter(BugTracking.zentao_bug_id == str(item.ref_id)).first()
                    item.bug_tracking_id = bt[0] if bt else None

            if is_new:
                prev = prev_by_key.get(c.key) or (prev_by_text.get(item.text_key) if c.kind == "note" else None)
                if prev is not None:
                    item.prev_item_id = prev.id
                    flags.add("prev_listed")
                    if c.kind != "bug" and prev.local_state == "passed":
                        item.local_state = "passed"
                        item.verified_by_id = prev.verified_by_id
                        item.verified_at = prev.verified_at
                        item.comment = prev.comment or "上一包已验证"
                        carried.append((item, prev))
            _set_flags(item, flags)
            if c.kind != "focus":
                found = None
                if commits is not None:
                    found = commits_for_text(item.text, commit_texts) if c.kind == "note" else by_key.get(c.key, [])
                self._apply_dev_info(item, found)

        self.db.flush()
        self._carry_confirmations(carried)
        items = list(existing.values()) + created
        self._dedupe_notes(items)
        self._assign_verifiers(minor, items)
        self.db.commit()
        _REFRESHED_AT[minor.id] = time.monotonic()

        summary = self._summary(items)
        result = {
            "minor": {"id": minor.id, "version_no": minor.version_no},
            "summary": summary,
            "created": len(created),
            "warnings": warnings,
        }
        if notify and created:
            self._notify(minor, record, items)
        sse_publish("build_verify_updated", {"minor_id": minor.id, "summary": summary}, channels=["global"])
        return result

    def _carry_confirmations(self, carried: list[tuple[BuildVerifyItem, BuildVerifyItem]]) -> None:
        """上一包已验证过的日志条目：确认人一起带过来（新条目刚 flush，还没有确认记录）。"""
        for item, prev in carried:
            if item.kind != "note":
                continue
            rows = self.db.query(BuildVerifyConfirmation).filter(BuildVerifyConfirmation.item_id == prev.id).all()
            uids = [(r.user_id, r.created_at) for r in rows]
            if not uids and prev.verified_by_id:
                uids = [(prev.verified_by_id, prev.verified_at or local_now())]
            for uid, at in uids:
                self.db.add(BuildVerifyConfirmation(item_id=item.id, user_id=uid, created_at=at))
        if carried:
            self.db.flush()

    @staticmethod
    def _read_build_bugs(client, build_id: int) -> list[dict]:
        """构建详情页：关联的 Bug + 用户表（账号 → 姓名）。客户端没有页面读取时退回 builds/{id}/bugs。"""
        if not hasattr(client, "get_page"):
            data = client.get(f"builds/{build_id}/bugs", params={"limit": 500}) or {}
            return (data.get("bugs") if isinstance(data, dict) else data) or []
        page = client.get_page(f"build-view-{build_id}.json") or {}
        rows = page.get("bugs")
        if not isinstance(rows, (dict, list)):
            raise AppError("禅道构建页面未返回 Bug 列表", status_code=502)
        rows = list(rows.values()) if isinstance(rows, dict) else rows
        pager = page.get("pager") if isinstance(page.get("pager"), dict) else {}
        if pager.get("recTotal") is not None and int(pager["recTotal"]) > len(rows):
            raise AppError("禅道构建页面 Bug 列表不完整", status_code=502)
        users = page.get("users")
        if isinstance(users, dict):
            _ZT_NAMES.update({str(k): str(v) for k, v in users.items() if k and v and str(k) != str(v)})
        return rows

    def _prepare_commits(self, record: BuildRecord | None, warnings: list[str]) -> dict | None:
        """查库部分（凭据）先做；已缓存的包不再读 Jenkins。"""
        if not record or not record.build_url or record.id in _COMMITS_CACHE:
            return None
        ctx, err = prepare_fetch(self.db, record.build_url)
        if err:
            warnings.append(err)
        return ctx

    @staticmethod
    def _fetch_commits(record_id: int | None, ctx: dict | None, warnings: list[str]) -> list[dict] | None:
        if record_id is not None and record_id in _COMMITS_CACHE:
            return _COMMITS_CACHE[record_id]
        if not ctx:
            return None
        commits, err = fetch_prepared(ctx)
        if commits is None:
            if err:
                warnings.append(err)
            return None
        if len(_COMMITS_CACHE) > 500:
            _COMMITS_CACHE.clear()
        _COMMITS_CACHE[record_id] = commits
        return commits

    @staticmethod
    def _apply_dev_info(item: BuildVerifyItem, commits: list[dict] | None) -> None:
        """commits 为 None（这次没读到 Jenkins）时保留上次的提交人，只刷新姓名。"""
        try:
            info = json.loads(item.dev_info) if item.dev_info else {}
        except ValueError:
            info = {}
        if commits is not None:
            info["commits"] = [{k: c.get(k) for k in ("rev", "author", "name", "date")} for c in commits][:20]
        accounts = {a for a in (item.zt_resolved_by, item.zt_opened_by, item.zt_assigned_to) if a}
        accounts |= {c.get("author") for c in info.get("commits") or [] if c.get("author")}
        names = dict(info.get("names") or {})
        names.update({a: _ZT_NAMES[a] for a in accounts if a in _ZT_NAMES})
        for c in info.get("commits") or []:
            if c.get("author") and c.get("name") and c["author"] not in names:
                names[c["author"]] = c["name"]
        info["names"] = {a: n for a, n in names.items() if a in accounts}
        item.dev_info = json.dumps(info, ensure_ascii=False) if (info.get("commits") or info["names"]) else None

    def _fetch_details(self, client, cands: list[_Cand]) -> None:
        if not cands:
            return

        def fetch(c: _Cand):
            try:
                return c, (client.get_bug(c.ref_id) if c.kind == "bug" else client.get_task(c.ref_id))
            except Exception as exc:  # noqa: BLE001
                return c, exc

        with ThreadPoolExecutor(max_workers=6) as pool:
            for c, res in pool.map(fetch, cands):
                if isinstance(res, Exception):
                    status = getattr(res, "status_code", None)
                    # 404 / 已删除 → 编号无效；其它错误（网络、权限）不下结论
                    c.zt_missing = status in (404, 410) or "不存在" in str(res)
                    continue
                if not isinstance(res, dict) or not res or str(res.get("deleted") or "0") not in ("0", "false", "False", ""):
                    c.zt_missing = True
                    continue
                c.zt = res

    @staticmethod
    def _apply_snapshot(item: BuildVerifyItem, row: dict, now: datetime) -> None:
        title = row.get("title") or row.get("name")
        if title:
            item.zt_title = str(title)
        item.zt_status = (str(row.get("status") or "").strip() or None)
        item.zt_severity = _int(row.get("severity"))
        item.zt_pri = _int(row.get("pri"))
        item.zt_resolution = (str(row.get("resolution") or "").strip() or None)
        item.zt_resolved_by = _acct(row.get("resolvedBy") or row.get("finishedBy")) or None
        item.zt_resolved_at = parse_external_datetime_to_local_naive(
            str(row.get("resolvedDate") or row.get("finishedDate") or "") or None)
        item.zt_opened_by = _acct(row.get("openedBy")) or None
        item.zt_assigned_to = _acct(row.get("assignedTo")) or None
        item.zt_synced_at = now

    def _previous_items(self, minor: Version) -> tuple[dict, dict]:
        """同一大版本下、比本小版本早的最近一份清单。"""
        prev_minor_ids = [
            row[0] for row in self.db.query(Version.id)
            .filter(Version.parent_id == minor.parent_id, Version.version_type == VersionType.MINOR,
                    Version.id < minor.id)
            .order_by(Version.id.desc())
            .limit(20)
            .all()
        ]
        for mid in prev_minor_ids:
            rows = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == mid).all()
            if rows:
                by_text = {r.text_key: r for r in rows if r.kind == "note" and r.text_key}
                return {r.item_key: r for r in rows}, by_text
        return {}, {}

    def _dedupe_notes(self, items: list[BuildVerifyItem]) -> None:
        merge_th = settings.build_verify_merge_threshold
        hint_th = settings.build_verify_hint_threshold
        targets = [it for it in items if it.kind in ("bug", "task")]
        for note in (it for it in items if it.kind == "note" and not it.merge_locked):
            best, best_score = None, 0.0
            for t in targets:
                score = max(similarity(note.text, t.text), similarity(note.text, t.zt_title))
                if score > best_score:
                    best, best_score = t, score
            note.merged_into_id = best.id if best is not None and best_score >= merge_th else None
            note.dup_hint_id = best.id if best is not None and hint_th <= best_score < merge_th else None
            note.similarity = best_score if (note.merged_into_id or note.dup_hint_id) else None

    def _assign_verifiers(self, minor: Version, items: list[BuildVerifyItem]) -> None:
        accounts = {a for it in items for a in (it.zt_assigned_to, it.zt_opened_by) if a}
        by_account = self._users_by_account(accounts)
        reqs = None
        for it in items:
            if it.assign_mode in ("claim", "assign"):
                continue
            if it.kind == "bug":
                uid = by_account.get(it.zt_assigned_to or "") or by_account.get(it.zt_opened_by or "")
                it.verifier_id = uid
                it.assign_mode = "auto" if uid else None
                continue
            # 任务 / 日志条目 / 重点测试项：领用制，只给推荐人
            if it.suggested_verifier_id:
                continue
            if it.kind == "task" and it.ref_id:
                owner = (self.db.query(Requirement.owner_id)
                         .filter(Requirement.zentao_task_id == it.ref_id, Requirement.owner_id.isnot(None)).first())
                if owner:
                    it.suggested_verifier_id = owner[0]
                    continue
            if reqs is None:
                reqs = (self.db.query(Requirement.title, Requirement.owner_id)
                        .filter(Requirement.major_version_id == minor.parent_id, Requirement.owner_id.isnot(None))
                        .all())
            best, best_score = None, 0.0
            for title, owner_id in reqs:
                score = similarity(it.text or it.zt_title, title)
                if score > best_score:
                    best, best_score = owner_id, score
            if best and best_score >= 0.5:
                it.suggested_verifier_id = best

    def _users_by_account(self, accounts: set[str]) -> dict[str, int]:
        if not accounts:
            return {}
        from app.services.zentao_user_map import account_user_map, norm_account

        mapped = account_user_map(self.db, accounts)
        return {a: mapped[norm_account(a)] for a in accounts if norm_account(a) in mapped}

    # ------------------------------------------------------------------
    # 读取
    # ------------------------------------------------------------------
    def refresh_if_stale(self, minor_id: int) -> str | None:
        """打开清单时按需刷新禅道状态、补进后来解决到本构建的 Bug（60 秒内只刷一次）。返回错误信息。"""
        with _REFRESH_LOCK:
            last = _REFRESHED_AT.get(minor_id)
            if last and time.monotonic() - last < REFRESH_TTL_SECONDS:
                return None
            _REFRESHED_AT[minor_id] = time.monotonic()
        try:
            res = self.generate_for_minor(minor_id, notify=False)
            return "；".join(res.get("warnings") or []) or None
        except AppError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.db.rollback()
            logger.warning("build verify refresh failed | minor=%s err=%s", minor_id, exc)
            return f"刷新禅道状态失败：{exc}"

    def checklist(self, minor_id: int, current_user: User, *, refresh: bool = False) -> dict:
        minor = self.db.get(Version, minor_id)
        if not minor or minor.version_type != VersionType.MINOR:
            raise AppError("小版本不存在", status_code=404)
        refresh_error = self.refresh_if_stale(minor_id) if refresh else None
        items = (self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == minor_id)
                 .order_by(BuildVerifyItem.id).all())
        record = None
        rec_ids = {it.build_record_id for it in items if it.build_record_id}
        if rec_ids:
            record = self.db.get(BuildRecord, max(rec_ids))
        record = record or self.record_for_minor(minor)
        major = self.db.get(Version, minor.parent_id) if minor.parent_id else None
        live = self._live_status(items)
        confirms = self._confirmations(items)
        users = self._user_names(items, confirms)
        serialized = [self._serialize(it, live.get(it.id), users, confirms.get(it.id)) for it in items]
        serialized.sort(key=lambda x: (KIND_ORDER.get(x["kind"], 9), x["line_no"] or 10 ** 6, x["id"]))
        self._apply_closures(serialized, items)
        base = self._zentao_base()
        for row in serialized:
            if base and row["ref_id"] and row["kind"] in ("bug", "task"):
                row["zentao_url"] = f"{base}/{row['kind']}-view-{row['ref_id']}.html"
        return {
            "minor": {
                "id": minor.id, "version_no": minor.version_no, "zentao_build_id": minor.zentao_build_id,
                "major_id": major.id if major else None, "major_version_no": major.version_no if major else None,
            },
            "record": self._record_brief(record),
            "summary": self._summary(items, live, current_user),
            "confirm_stats": self._confirm_stats(items, confirms, users, current_user),
            "items": serialized,
            "is_admin": _is_admin(current_user),
            "refresh_error": refresh_error,
        }

    def list_minors(self, major_version_id: int, current_user: User) -> list[dict]:
        minors = (self.db.query(Version)
                  .filter(Version.parent_id == major_version_id, Version.version_type == VersionType.MINOR)
                  .order_by(Version.id.desc()).all())
        if not minors:
            return []
        rows = (self.db.query(BuildVerifyItem)
                .filter(BuildVerifyItem.minor_version_id.in_([m.id for m in minors])).all())
        by_minor: dict[int, list[BuildVerifyItem]] = {}
        for it in rows:
            by_minor.setdefault(it.minor_version_id, []).append(it)
        live = self._live_status(rows)
        out = []
        for m in minors:
            items = by_minor.get(m.id)
            if not items:
                continue
            out.append({"minor_id": m.id, "version_no": m.version_no, "created_at": _iso(m.created_at),
                        "summary": self._summary(items, live, current_user)})
        return out

    def mine(self, current_user: User) -> dict:
        rows = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.verifier_id == current_user.id).all()
        live = self._live_status(rows)
        counts: dict[int, int] = {}
        for it in rows:
            if item_status(it, live.get(it.id)) == "pending":
                counts[it.minor_version_id] = counts.get(it.minor_version_id, 0) + 1
        minors = {v.id: v for v in self.db.query(Version).filter(Version.id.in_(list(counts) or [0])).all()}
        majors = {v.id: v for v in self.db.query(Version).filter(
            Version.id.in_([m.parent_id for m in minors.values() if m.parent_id] or [0])).all()}
        items = [{"minor_id": mid, "version_no": minors[mid].version_no if mid in minors else "",
                  "major_id": minors[mid].parent_id if mid in minors else None,
                  "major_version_no": majors[minors[mid].parent_id].version_no
                  if mid in minors and minors[mid].parent_id in majors else "",
                  "pending": n} for mid, n in counts.items()]
        items.sort(key=lambda x: -x["minor_id"])
        return {"pending": sum(counts.values()), "minors": items}

    def bug_ids_for_minor(self, minor_id: int) -> set[str]:
        """测试工作台「本包待验证」筛选：清单里的 Bug 编号（含已关闭，让人看到全貌）。"""
        return {
            str(r[0]) for r in self.db.query(BuildVerifyItem.ref_id)
            .filter(BuildVerifyItem.minor_version_id == minor_id, BuildVerifyItem.kind == "bug",
                    BuildVerifyItem.ref_id.isnot(None)).all()
        }

    def record_summaries(self, record_ids: list[int]) -> dict[int, dict]:
        """构建记录页徽标：每条构建记录对应清单的待验证 / 总数。"""
        if not record_ids:
            return {}
        rows = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.build_record_id.in_(record_ids)).all()
        live = self._live_status(rows)
        grouped: dict[int, list[BuildVerifyItem]] = {}
        for it in rows:
            grouped.setdefault(it.build_record_id, []).append(it)
        out = {}
        for rid, items in grouped.items():
            s = self._summary(items, live)
            out[rid] = {"total": s["total"], "pending": s["pending"],
                        "minor_ids": sorted({it.minor_version_id for it in items})}
        return out

    # ------------------------------------------------------------------
    # 操作
    # ------------------------------------------------------------------
    def _item(self, item_id: int) -> BuildVerifyItem:
        item = self.db.get(BuildVerifyItem, item_id)
        if not item:
            raise AppError("清单条目不存在", status_code=404)
        return item

    def claim(self, item_id: int, user: User, *, release: bool = False) -> dict:
        item = self._item(item_id)
        if is_shared(item):
            raise AppError("日志条目不用领用，每个人都可以直接确认", status_code=409)
        if release:
            if item.verifier_id != user.id and not _is_admin(user):
                raise AppError("只能放弃自己领用的条目", status_code=409)
            item.verifier_id, item.assign_mode, item.assigned_by_id = None, None, None
        else:
            if item.verifier_id and item.verifier_id != user.id and item.assign_mode in ("claim", "assign"):
                raise AppError("该条目已有验证人，请联系管理员改派", status_code=409)
            item.verifier_id, item.assign_mode, item.assigned_by_id = user.id, "claim", user.id
        self.db.commit()
        return self._after_change(item, user)

    def assign(self, item_ids: list[int], verifier_id: int | None, admin: User) -> dict:
        if not _is_admin(admin):
            raise AppError("只有管理员可以指派验证人", status_code=403)
        target = self.db.get(User, verifier_id) if verifier_id else None
        if verifier_id and not target:
            raise AppError("用户不存在", status_code=404)
        items = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.id.in_(item_ids or [0])).all()
        if not items:
            raise AppError("清单条目不存在", status_code=404)
        for item in items:
            item.verifier_id = verifier_id
            item.assign_mode = "assign" if verifier_id else None
            item.assigned_by_id = admin.id if verifier_id else None
        self.db.commit()
        if verifier_id and verifier_id != admin.id:
            minor = self.db.get(Version, items[0].minor_version_id)
            sse_publish("build_verify_assigned", {
                "minor_id": items[0].minor_version_id, "version_no": minor.version_no if minor else "",
                "count": len(items), "by": admin.shown_name,
            }, channels=[f"user:{verifier_id}"])
        return self._after_change(items[0], admin, count=len(items))

    def verify(self, item_id: int, state: str, comment: str | None, user: User) -> dict:
        if state not in ("passed", "failed", "pending"):
            raise AppError("验证结果只能是 通过 / 未通过 / 待验证")
        item = self._item(item_id)
        if item.kind == "bug":
            raise AppError("Bug 的验证结果以禅道状态为准，请在禅道或测试工作台关闭 / 激活")
        if is_shared(item):
            return self._verify_shared(item, state, comment, user)
        if item.verifier_id and item.verifier_id != user.id and not _is_admin(user):
            raise AppError("该条目由其他人验证，如需接手请联系管理员改派", status_code=409)
        if not item.verifier_id:
            item.verifier_id, item.assign_mode, item.assigned_by_id = user.id, "claim", user.id
        item.local_state = state
        item.verified_by_id = user.id if state != "pending" else None
        item.verified_at = local_now() if state != "pending" else None
        if comment is not None:
            item.comment = comment.strip()[:2000] or None
        self.db.commit()
        return self._after_change(item, user)

    # ------------------------------------------------------------------
    # 日志条目共同确认（2026-12-07）
    #   没有管理员指派时：每个人都可以确认一次，有人确认即算已验证（local_state = passed，
    #   verified_by = 最早的确认人）；确认人全部挂在条目上，另按人统计确认了多少条。
    #   未通过：任何人都可以标记（覆盖已确认），由标记人或管理员撤销；撤销后有确认记录则回到已验证。
    # ------------------------------------------------------------------
    def confirm(self, item_id: int, user: User, *, undo: bool = False) -> dict:
        item = self._item(item_id)
        if not is_shared(item):
            raise AppError("该条目已指派验证人，由验证人给出结果", status_code=409)
        if item.merged_into_id:
            raise AppError("已归并的日志条目随归并目标一起验证，不用单独确认", status_code=409)
        mine = (self.db.query(BuildVerifyConfirmation)
                .filter(BuildVerifyConfirmation.item_id == item.id, BuildVerifyConfirmation.user_id == user.id).first())
        if undo:
            if mine is not None:
                self.db.delete(mine)
                self.db.flush()
        else:
            if item.local_state == "failed":
                raise AppError("这条已被标记为未通过，先撤销未通过再确认", status_code=409)
            if mine is None:
                try:
                    with self.db.begin_nested():  # 连点两次 / 两个窗口同时点：唯一约束兜底，算已确认
                        self.db.add(BuildVerifyConfirmation(item_id=item.id, user_id=user.id, created_at=local_now()))
                except IntegrityError:
                    pass
        self._sync_shared_state(item)
        self.db.commit()
        return self._after_change(item, user)

    def _sync_shared_state(self, item: BuildVerifyItem) -> None:
        """未通过以外：有确认 = 已验证（验证人取最早的确认），没有确认 = 待验证。"""
        if item.local_state == "failed":
            return
        first = (self.db.query(BuildVerifyConfirmation).filter(BuildVerifyConfirmation.item_id == item.id)
                 .order_by(BuildVerifyConfirmation.created_at, BuildVerifyConfirmation.id).first())
        if first is None:
            item.local_state, item.verified_by_id, item.verified_at = "pending", None, None
        else:
            item.local_state, item.verified_by_id, item.verified_at = "passed", first.user_id, first.created_at

    def _verify_shared(self, item: BuildVerifyItem, state: str, comment: str | None, user: User) -> dict:
        if state == "passed":
            out = self.confirm(item.id, user)
            if comment is not None:
                out = self.set_comment(item.id, comment, user)
            return out
        if state == "failed":
            item.local_state, item.verified_by_id, item.verified_at = "failed", user.id, local_now()
        elif item.local_state == "failed":
            if item.verified_by_id != user.id and not _is_admin(user):
                raise AppError("未通过由其他人标记，如需撤销请联系标记人或管理员", status_code=409)
            item.local_state = "pending"
            self._sync_shared_state(item)
        else:
            # 已验证（有人确认）时「撤销」= 撤销我的确认
            return self.confirm(item.id, user, undo=True)
        if comment is not None:
            item.comment = comment.strip()[:2000] or None
        self.db.commit()
        return self._after_change(item, user)

    def _confirmations(self, items: list[BuildVerifyItem]) -> dict[int, list[BuildVerifyConfirmation]]:
        ids = [it.id for it in items if it.kind == "note"]
        if not ids:
            return {}
        out: dict[int, list[BuildVerifyConfirmation]] = {}
        rows = (self.db.query(BuildVerifyConfirmation).filter(BuildVerifyConfirmation.item_id.in_(ids))
                .order_by(BuildVerifyConfirmation.created_at, BuildVerifyConfirmation.id).all())
        for r in rows:
            out.setdefault(r.item_id, []).append(r)
        return out

    @staticmethod
    def _confirm_stats(items: list[BuildVerifyItem], confirms: dict[int, list[BuildVerifyConfirmation]],
                       names: dict[int, str], current_user: User | None) -> dict:
        """日志条目按人统计：共同确认的条目里，每个人确认了几条（条目只要有人确认就算已验证，这里另看个人）。"""
        shared = [it for it in items if is_shared(it) and not it.merged_into_id]
        per: dict[int, dict] = {}
        for it in shared:
            for r in confirms.get(it.id, []):
                e = per.setdefault(r.user_id, {"id": r.user_id, "name": names.get(r.user_id, f"用户{r.user_id}"),
                                               "confirmed": 0, "last_at": None})
                e["confirmed"] += 1
                at = _iso(r.created_at)
                if at and (e["last_at"] is None or at > e["last_at"]):
                    e["last_at"] = at
        users = sorted(per.values(), key=lambda e: (-e["confirmed"], e["name"]))
        me = current_user.id if current_user else None
        return {
            "total": len(shared),
            "confirmed": sum(1 for it in shared if confirms.get(it.id)),
            "failed": sum(1 for it in shared if it.local_state == "failed"),
            "users": users,
            "mine": per.get(me, {}).get("confirmed", 0) if me else 0,
        }

    def merge(self, item_id: int, target_id: int | None, user: User) -> dict:
        item = self._item(item_id)
        if item.kind != "note":
            raise AppError("只有无编号的日志条目可以合并 / 拆开")
        if target_id:
            target = self._item(target_id)
            if target.minor_version_id != item.minor_version_id or target.id == item.id:
                raise AppError("只能合并到同一份清单里的其它条目")
            item.merged_into_id, item.dup_hint_id = target.id, None
        else:
            item.merged_into_id, item.dup_hint_id, item.similarity = None, None, None
        item.merge_locked = True
        self.db.commit()
        return self._after_change(item, user)

    def link_followup(self, item_id: int, zentao_bug_id: int, user: User) -> dict:
        item = self._item(item_id)
        item.followup_bug_id = int(zentao_bug_id)
        if item.kind != "bug" and item.local_state == "pending":
            item.local_state, item.verified_by_id, item.verified_at = "failed", user.id, local_now()
        self.db.commit()
        return self._after_change(item, user)

    # ------------------------------------------------------------------
    # Bug 条目 ⇔ 测试工作台闭环确认（2026-11-30）
    #   验证通过 = 关闭禅道 Bug + 记「我的闭环确认」（验证子版本 = 清单小版本）
    #   未通过 / 取消验证 = 禅道重新激活（前端复用测试工作台的激活弹窗，要选指派人）
    #   备注 = 闭环说明（BugStage5Record.comment）
    # 禅道关闭 / 激活走同一组接口（/zentao/bugs/{id}/close|active），接口里回调
    # on_bug_status_changed 同步清单快照，所以两边无论在哪操作状态都一致。
    # ------------------------------------------------------------------
    def _check_verifier(self, item: BuildVerifyItem, user: User) -> None:
        if item.verifier_id and item.verifier_id != user.id and not _is_admin(user):
            raise AppError("该条目由其他人验证，如需接手请联系管理员改派", status_code=409)

    def bug_item_for_close(self, item_id: int, user: User) -> BuildVerifyItem:
        """关闭禅道前的校验；禅道侧状态（未解决不能关）由关闭接口回读判断。"""
        item = self._item(item_id)
        if item.kind != "bug" or not item.ref_id:
            raise AppError("只有带禅道编号的 Bug 条目可以闭环")
        self._check_verifier(item, user)
        status = item_status(item, self._live_status([item]).get(item.id))
        if status == "passed":
            raise AppError("该 Bug 已经关闭", status_code=409)
        if status in ("invalid", "merged"):
            raise AppError("编号无效的条目不能闭环")
        return item

    def record_bug_closed(self, item_id: int, comment: str | None, user: User) -> dict:
        """禅道已关闭之后：写测试工作台的闭环确认，并把结果记到清单条目上。返回 _after_change + notice。"""
        from app.models.stage5 import BugStage5Record
        from app.services.overall_test_service import OverallTestService

        item = self._item(item_id)
        text = (comment or "").strip()[:2000] or None
        now = local_now()
        notice = None
        rows = self.db.query(BugTracking).filter(BugTracking.zentao_bug_id == str(item.ref_id)).all()
        if rows:
            minor = self.db.get(Version, item.minor_version_id)
            target = next((r for r in rows if minor and r.major_version_id == minor.parent_id), rows[0])
            item.bug_tracking_id = item.bug_tracking_id or target.id
            res = OverallTestService(self.db).submit_result(
                target.id, minor_version_id=item.minor_version_id, test_done=True,
                newly_found_bug_id=None, resolution="fixed", current_user=user,
            )
            notice = res.get("notice")
            rec = (self.db.query(BugStage5Record)
                   .filter(BugStage5Record.bug_tracking_id == target.id, BugStage5Record.user_id == user.id).first())
            if rec is not None:
                rec.comment = text or ""
        if not item.verifier_id:
            item.verifier_id, item.assign_mode, item.assigned_by_id = user.id, "claim", user.id
        item.comment = text
        item.zt_status, item.zt_synced_at = "closed", now
        item.verified_by_id, item.verified_at = user.id, now
        self.db.commit()
        out = self._after_change(item, user)
        out["notice"] = notice
        return out

    def set_comment(self, item_id: int, comment: str | None, user: User) -> dict:
        """备注。Bug 条目的备注就是闭环说明：同时改测试工作台里的闭环记录（只改本地，禅道关闭备注已写入不再变）。"""
        item = self._item(item_id)
        self._check_verifier(item, user)
        text = (comment or "").strip()[:2000] or None
        item.comment = text
        if item.kind == "bug" and item.ref_id:
            from app.models.stage5 import BugStage5Record

            shown = self._bug_closures([item]).get(item.ref_id)
            mine = (self.db.query(BugStage5Record).join(BugTracking, BugTracking.id == BugStage5Record.bug_tracking_id)
                    .filter(BugTracking.zentao_bug_id == str(item.ref_id), BugStage5Record.user_id == user.id,
                            BugStage5Record.test_done.is_(True)).all())
            targets = list(mine)
            if shown is not None and shown not in targets and (shown.user_id == user.id or _is_admin(user)):
                targets.append(shown)
            for rec in targets:
                rec.comment = text or ""
        self.db.commit()
        return self._after_change(item, user)

    def on_bug_status_changed(self, zentao_bug_id: int, status: str) -> None:
        """禅道 Bug 在任意入口被关闭 / 激活后调用：同步清单快照并通知打开着的清单刷新。"""
        items = (self.db.query(BuildVerifyItem)
                 .filter(BuildVerifyItem.kind == "bug", BuildVerifyItem.ref_id == int(zentao_bug_id)).all())
        if not items:
            return
        now = local_now()
        for it in items:
            it.zt_status, it.zt_synced_at = status, now
            if status != "closed":
                it.verified_by_id, it.verified_at = None, None
        self.db.commit()
        for minor_id in sorted({it.minor_version_id for it in items}):
            rows = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == minor_id).all()
            sse_publish("build_verify_updated", {"minor_id": minor_id, "summary": self._summary(rows, self._live_status(rows))},
                        channels=["global"])

    def _bug_closures(self, items: list[BuildVerifyItem]) -> dict[int, Any]:
        """禅道 Bug 编号 → 最近一条「闭环确认」记录（测试工作台 BugStage5Record，test_done）。"""
        from app.models.stage5 import BugStage5Record

        refs = {str(it.ref_id) for it in items if it.kind == "bug" and it.ref_id}
        if not refs:
            return {}
        rows = (self.db.query(BugStage5Record, BugTracking.zentao_bug_id)
                .join(BugTracking, BugTracking.id == BugStage5Record.bug_tracking_id)
                .filter(BugTracking.zentao_bug_id.in_(refs), BugStage5Record.test_done.is_(True)).all())
        out: dict[int, Any] = {}
        for rec, zt in rows:
            try:
                key = int(zt)
            except (TypeError, ValueError):
                continue
            cur = out.get(key)
            if cur is None or (rec.updated_at or datetime.min) > (cur.updated_at or datetime.min):
                out[key] = rec
        return out

    def _apply_closures(self, rows: list[dict], items: list[BuildVerifyItem]) -> None:
        """已关闭的 Bug：验证人 / 时间 / 备注以测试工作台的闭环确认为准（在工作台闭环的也能看到）。"""
        closures = self._bug_closures(items)
        if not closures:
            return
        uids = {rec.user_id for rec in closures.values() if rec.user_id}
        names = {u.id: u.shown_name for u in self.db.query(User).filter(User.id.in_(uids or {0})).all()}
        for row in rows:
            if row["kind"] != "bug" or row["status"] != "passed":
                continue
            rec = closures.get(row["ref_id"])
            if rec is None:
                continue
            row["verified_by"] = {"id": rec.user_id, "name": names.get(rec.user_id, f"用户{rec.user_id}")}
            row["verified_at"] = _iso(rec.updated_at)
            if rec.comment:
                row["comment"] = rec.comment

    def _after_change(self, item: BuildVerifyItem, user: User, count: int = 1) -> dict:
        items = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == item.minor_version_id).all()
        summary = self._summary(items, self._live_status(items))
        sse_publish("build_verify_updated", {"minor_id": item.minor_version_id, "summary": summary}, channels=["global"])
        confirms = self._confirmations([item])
        users = self._user_names([item], confirms)
        row = self._serialize(item, None, users, confirms.get(item.id))
        self._apply_closures([row], [item])
        return {"item": row, "summary": self._summary(items, None, user), "count": count}

    def notify_now(self, minor_id: int, user: User) -> dict:
        if not _is_admin(user):
            raise AppError("只有管理员可以推送清单", status_code=403)
        minor = self.db.get(Version, minor_id)
        if not minor:
            raise AppError("小版本不存在", status_code=404)
        items = self.db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == minor_id).all()
        if not items:
            raise AppError("这个小版本还没有待验证清单")
        record = self.record_for_minor(minor)
        self._notify(minor, record, items)
        return {"message": "已推送"}

    # ------------------------------------------------------------------
    # 通知
    # ------------------------------------------------------------------
    def _notify(self, minor: Version, record: BuildRecord | None, items: list[BuildVerifyItem]) -> None:
        live = self._live_status(items)
        pending = [it for it in items if item_status(it, live.get(it.id)) == "pending"]
        per_user: dict[int, int] = {}
        for it in pending:
            if it.verifier_id:
                per_user[it.verifier_id] = per_user.get(it.verifier_id, 0) + 1
        major = self.db.get(Version, minor.parent_id) if minor.parent_id else None
        for uid, n in per_user.items():
            sse_publish("build_verify_ready", {
                "minor_id": minor.id, "major_id": minor.parent_id, "version_no": minor.version_no,
                "major_version_no": major.version_no if major else "", "count": n,
            }, channels=[f"user:{uid}"])
        now = local_now()
        for it in items:
            it.notified_at = it.notified_at or now
        self.db.commit()
        if settings.build_verify_wecom_enabled and pending:
            md = self.build_wecom_markdown(minor, record, items, live)
            _send_wecom(md)

    def build_wecom_markdown(self, minor: Version, record: BuildRecord | None, items: list[BuildVerifyItem],
                             live: dict[int, str] | None = None) -> str:
        live = live or {}
        major = self.db.get(Version, minor.parent_id) if minor.parent_id else None
        pending = [it for it in items if item_status(it, live.get(it.id)) == "pending"]
        count = {k: sum(1 for it in pending if it.kind == k) for k in ("bug", "task", "note", "focus")}
        names = self._user_names(pending)
        per_user: dict[str, int] = {}
        unclaimed = 0
        shared = 0
        for it in pending:
            if is_shared(it):
                shared += 1
            elif it.verifier_id:
                name = names.get(it.verifier_id, f"用户{it.verifier_id}")
                per_user[name] = per_user.get(name, 0) + 1
            else:
                unclaimed += 1
        title = record.version_name if record and record.version_name else minor.version_no
        lines = [f"### 📦 新包待验证 · {title}"]
        meta = [major.version_no if major else ""]
        if record and record.svn_revision:
            meta.append(f"SVN r{record.svn_revision}")
        lines.append("> " + " · ".join(m for m in meta if m))
        parts = [f"Bug **{count['bug']}**"]
        if count["task"]:
            parts.append(f"任务 **{count['task']}**")
        if count["note"]:
            parts.append(f"日志条目 **{count['note']}**")
        if count["focus"]:
            parts.append(f"重点测试项 **{count['focus']}**")
        lines.append("> 待验证：" + " · ".join(parts))
        if per_user:
            lines.append("> 验证人：" + "、".join(f"{n} {c}" for n, c in sorted(per_user.items(), key=lambda x: -x[1])))
        if unclaimed:
            lines.append(f"> 待领用：<font color=\"warning\">{unclaimed}</font> 条")
        if shared:
            lines.append(f"> 日志条目 {shared} 条无需领用，每个人都可以确认")
        active = [f"b#{it.ref_id}" for it in items if it.kind == "bug" and "logged_but_active" in _flags(it)]
        if active:
            lines.append(f"> <font color=\"warning\">日志写了修复但禅道未解决：{'、'.join(active[:10])}</font>")
        late = [f"b#{it.ref_id}" for it in items if it.kind == "bug" and "maybe_not_included" in _flags(it)]
        if late:
            lines.append(f"> <font color=\"warning\">解决时间晚于出包，可能未进本包：{'、'.join(late[:10])}</font>")
        base = (settings.public_base_url or "").rstrip("/")
        if base:
            lines.append(f"[打开待验证清单]({base}/#build-verify={minor.id})")
        return "\n".join(lines)

    # ------------------------------------------------------------------
    # 序列化辅助
    # ------------------------------------------------------------------
    def _live_status(self, items: list[BuildVerifyItem]) -> dict[int, str]:
        """本地 Bug 记录同步得比清单快照新时，用它的禅道状态。"""
        ids = {it.bug_tracking_id for it in items if it.kind == "bug" and it.bug_tracking_id}
        if not ids:
            return {}
        rows = {r.id: r for r in self.db.query(BugTracking).filter(BugTracking.id.in_(ids)).all()}
        out = {}
        for it in items:
            bt = rows.get(it.bug_tracking_id) if it.bug_tracking_id else None
            if not bt or not bt.zentao_live_status or not bt.last_zentao_synced_at:
                continue
            if it.zt_synced_at is None or bt.last_zentao_synced_at > it.zt_synced_at:
                out[it.id] = bt.zentao_live_status
        return out

    def _summary(self, items: list[BuildVerifyItem], live: dict[int, str] | None = None,
                 current_user: User | None = None) -> dict:
        live = live or {}
        by_kind: dict[str, dict[str, int]] = {}
        total = pending = mine = unclaimed = 0
        for it in items:
            st = item_status(it, live.get(it.id))
            if st == "merged":
                continue
            k = by_kind.setdefault(it.kind, {"total": 0, "pending": 0, "passed": 0, "failed": 0})
            if st in ("wontfix", "invalid"):
                k[st] = k.get(st, 0) + 1
                continue
            k["total"] += 1
            total += 1
            if st == "pending":
                k["pending"] += 1
                pending += 1
                shared = is_shared(it)
                if current_user and not shared and it.verifier_id == current_user.id:
                    mine += 1
                if not shared and not it.verifier_id:
                    unclaimed += 1
            elif st == "passed":
                k["passed"] += 1
            else:
                k["failed"] += 1
        return {"total": total, "pending": pending, "done": total - pending, "mine_pending": mine,
                "unclaimed": unclaimed, "by_kind": by_kind}

    def _user_names(self, items: list[BuildVerifyItem],
                    confirms: dict[int, list[BuildVerifyConfirmation]] | None = None) -> dict[int, str]:
        ids = {uid for it in items for uid in (it.verifier_id, it.suggested_verifier_id, it.verified_by_id,
                                                it.assigned_by_id) if uid}
        ids |= {r.user_id for rows in (confirms or {}).values() for r in rows}
        if not ids:
            return {}
        return {u.id: u.shown_name for u in self.db.query(User).filter(User.id.in_(ids)).all()}

    def _zentao_base(self) -> str:
        row = self.db.query(UserZentaoBinding.base_url).first()
        return str(row[0]).rstrip("/") if row and row[0] else ""

    @staticmethod
    def _record_brief(record: BuildRecord | None) -> dict | None:
        if not record:
            return None
        return {
            "id": record.id, "job_name": record.job_name, "build_number": record.build_number,
            "version_name": record.version_name, "build_url": record.build_url,
            "svn_revision": record.svn_revision, "build_started_at": _iso(record.build_started_at),
            "created_at": _iso(record.created_at), "change_log": record.change_log,
            "verify_status": record.verify_status, "verify_message": record.verify_message,
            "verify_generated_at": _iso(record.verify_generated_at),
        }

    @staticmethod
    def _serialize(it: BuildVerifyItem, live_status: str | None, names: dict[int, str],
                   confirms: list[BuildVerifyConfirmation] | None = None) -> dict:
        def user(uid):
            return {"id": uid, "name": names.get(uid, f"用户{uid}")} if uid else None

        shared = is_shared(it)
        return {
            "id": it.id, "kind": it.kind, "ref_id": it.ref_id, "text": it.text, "zt_title": it.zt_title,
            "status": item_status(it, live_status), "zt_status": live_status or it.zt_status,
            "flags": sorted(_flags(it)), "sources": [s for s in (it.sources or "").split(",") if s],
            "related_refs": it.related_refs, "line_no": it.line_no,
            "severity": it.zt_severity, "pri": it.zt_pri, "resolution": it.zt_resolution,
            "resolved_by": it.zt_resolved_by, "resolved_at": _iso(it.zt_resolved_at),
            "opened_by": it.zt_opened_by, "assigned_to": it.zt_assigned_to,
            "verifier": None if shared else user(it.verifier_id), "assign_mode": it.assign_mode,
            "shared": shared,
            "confirmations": [{**user(r.user_id), "at": _iso(r.created_at)} for r in confirms or []],
            "suggested_verifier": user(it.suggested_verifier_id),
            "local_state": it.local_state, "verified_by": user(it.verified_by_id), "verified_at": _iso(it.verified_at),
            "comment": it.comment, "followup_bug_id": it.followup_bug_id,
            "merged_into_id": it.merged_into_id, "dup_hint_id": it.dup_hint_id, "similarity": it.similarity,
            "merge_locked": bool(it.merge_locked), "prev_item_id": it.prev_item_id,
            "bug_tracking_id": it.bug_tracking_id, "zentao_url": None,
            **_dev_view(it),
        }


def _dev_view(it: BuildVerifyItem) -> dict:
    """研发展示：devs（按提交人聚合的版本号）+ 解决人 / 提单人 / 指派人的姓名。"""
    try:
        info = json.loads(it.dev_info) if it.dev_info else {}
    except ValueError:
        info = {}
    names = info.get("names") or {}
    devs: dict[str, dict] = {}
    for c in info.get("commits") or []:
        acc = c.get("author") or ""
        d = devs.setdefault(acc, {"account": acc, "name": names.get(acc) or c.get("name") or acc, "revs": [], "last": None})
        d["revs"].append(c.get("rev"))
        if c.get("date") and (d["last"] is None or c["date"] > d["last"]):
            d["last"] = c["date"]

    def name(account):
        return (names.get(account) or account) if account else None

    return {
        "devs": list(devs.values()),
        "resolved_by_name": name(it.zt_resolved_by),
        "opened_by_name": name(it.zt_opened_by),
        "assigned_to_name": name(it.zt_assigned_to),
    }


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _send_wecom(markdown: str) -> None:
    from app.integrations.wecom import send_markdown

    def run():
        try:
            asyncio.run(send_markdown(markdown))
        except Exception as exc:  # noqa: BLE001
            logger.warning("build verify wecom push failed: %s", exc)

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        run()
        return
    threading.Thread(target=run, daemon=True).start()


def run_build_verify_in_background(record_id: int) -> None:
    """Jenkins 构建报告接口返回之后执行（BackgroundTasks），不拖慢 Jenkins。独立会话。"""
    if not settings.build_verify_enabled:
        return
    from app.db.session import SessionLocal

    db = SessionLocal()
    try:
        BuildVerifyService(db).generate_for_record(record_id, notify=True)
    except Exception:  # noqa: BLE001
        logger.exception("build verify background generation failed | record=%s", record_id)
    finally:
        db.close()


__all__ = ["BuildVerifyService", "is_shared", "item_status", "run_build_verify_in_background"]
