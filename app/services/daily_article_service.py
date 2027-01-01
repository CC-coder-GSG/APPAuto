"""每日文章：从 QA Learn 读取已发布的译文，在平台记录每个人的已读状态。

列表短时缓存，正文缓存更久；QA Learn 暂时连不上时用最近一次的结果，不影响阅读。
标题与正文来自外部文章和模型译文，前端必须按不可信文本渲染。
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import DailyArticleRead, User
from app.services import qa_learn_client

LIST_TTL, ARTICLE_TTL, STALE_LIMIT, CACHE_SIZE = 60, 600, 86400, 200
_cache: OrderedDict[tuple, tuple[float, dict]] = OrderedDict()
_lock = threading.Lock()


def reader_url() -> str:
    if settings.qa_learn_reader_url:
        return settings.qa_learn_reader_url
    head, sep, tail = settings.qa_learn_review_url.rpartition("/review/")
    return f"{head}/reader/{tail}" if sep else ""


def is_configured() -> bool:
    return bool(reader_url() and settings.qa_learn_api_key)


def clear_cache() -> None:
    with _lock:
        _cache.clear()


class DailyArticleService:
    def __init__(self, db: Session, client_factory=qa_learn_client.new_client):
        self.db = db
        self._client_factory = client_factory

    def _fetch(self, op: str, ttl: int, **data: Any) -> dict:
        if not is_configured():
            raise HTTPException(status_code=503, detail="每日文章尚未配置，请联系系统管理员")
        key, now = (op, *sorted(data.items())), time.monotonic()
        with _lock:
            hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
        try:
            body = qa_learn_client.call(reader_url(), op, data, self._client_factory)
        except HTTPException:
            if ttl and hit and now - hit[0] < STALE_LIMIT:
                return {**hit[1], "stale": True}
            raise
        with _lock:
            if body["status"] == "ok" and ttl:
                _cache[key] = (now, body)
                _cache.move_to_end(key)
                while len(_cache) > CACHE_SIZE:
                    _cache.popitem(last=False)
            else:
                _cache.pop(key, None)
        if body["status"] == "not_found":
            raise HTTPException(status_code=404, detail="文章不存在或已撤下")
        if body["status"] != "ok":
            raise HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")
        return body

    def _read_ids(self, user: User, ids: list[int]) -> set[int]:
        if not ids:
            return set()
        rows = self.db.query(DailyArticleRead.issue_id).filter(
            DailyArticleRead.user_id == user.id, DailyArticleRead.issue_id.in_(ids)
        )
        return {x for (x,) in rows}

    def list_articles(self, user: User, before: Optional[int] = None, topic: Optional[int] = None) -> dict:
        args = {k: v for k, v in (("before", before), ("topic", topic)) if v is not None}
        body = self._fetch("list", LIST_TTL, **args)
        items = body.get("items") or []
        done = self._read_ids(user, [x["id"] for x in items])
        return {
            "configured": True,
            "stale": bool(body.get("stale")),
            "today": body.get("today"),
            "state": body.get("state"),
            "publish_at": body.get("publish_at"),
            **self._schedule(body),
            "topics": body.get("topics") or [],
            "items": [{**x, "read": x["id"] in done} for x in items],
            "more": bool(body.get("more")),
        }

    @staticmethod
    def _schedule(body: dict) -> dict:
        """今天各板块推几篇、放什么假、下次哪天推。旧版 QA Learn 没有这些。"""
        return {"rest_name": body.get("rest_name"), "next_day": body.get("next_day"), "today_topics": body.get("today_topics") or []}

    def today(self, user: User) -> dict:
        """供网页提示和 App 通知轮询，只含当天的文章。"""
        body = self.list_articles(user)
        items = [x for x in body["items"] if x.get("day") == body["today"]]
        return {
            "configured": True, "today": body["today"], "state": body["state"], "publish_at": body["publish_at"],
            **self._schedule(body), "items": items, "unread": sum(not x["read"] for x in items),
        }

    def published_today(self) -> dict:
        """后台推送用：只含当天已发布的文章，不用连不上时留下的旧内容。"""
        body = self._fetch("list", 30)
        fresh = not body.get("stale")
        return {"today": body.get("today"), "items": [x for x in body.get("items") or [] if fresh and x.get("day") == body.get("today")]}

    def get_article(self, user: User, issue_id: int) -> dict:
        item = self._fetch("article", ARTICLE_TTL, id=issue_id)["item"]
        return {**item, "read": bool(self._read_ids(user, [issue_id]))}

    def mark_read(self, user: User, issue_id: int) -> dict:
        item = self._fetch("article", ARTICLE_TTL, id=issue_id)["item"]
        if not self._read_ids(user, [issue_id]):
            self.db.add(DailyArticleRead(user_id=user.id, issue_id=issue_id, title=str(item.get("title") or "")[:300]))
            try:
                self.db.commit()
            except IntegrityError:  # 网页和 App 同时标记
                self.db.rollback()
        return {"read": True}

    def health(self) -> dict:
        """运行异常清单。QA Learn 连不上本身就是一条异常，不向外报错。"""
        from app.services import push_device_service

        why = push_device_service.last_error
        push = [{"code": "push", "level": "error", "title": "手机提醒发不出去", "since": None, "detail": why}] if why else []
        try:
            body = qa_learn_client.call(reader_url(), "health", {}, self._client_factory)
        except HTTPException as exc:
            return {"configured": True, "checked_at": None, "alerts": [*push, {
                "code": "unreachable", "level": "error", "title": "连不上 QA Learn", "since": None,
                "detail": f"{exc.detail}。如果一直这样，请检查服务器和 n8n 是否正常",
            }]}
        # 还没有升级的 QA Learn 不认识这个操作，按没有异常处理
        alerts = body.get("alerts") if body["status"] == "ok" else []
        return {"configured": True, "checked_at": body.get("checked_at"), "alerts": [*push, *(alerts or [])]}

    def plan(self) -> dict:
        body = self._fetch("plan", 0)
        return {"configured": True, **{k: v for k, v in body.items() if k != "status"}}
