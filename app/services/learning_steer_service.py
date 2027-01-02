"""学习安排：管理员定每周每天各板块推几篇、自动通过门槛、各板块推送方向，指定文章、调整顺序，判断疑似重复的文章。

规则和数据都在 QA Learn，这里只转发并记操作日志。指定文章不会绕过翻译和复核。
"""
from __future__ import annotations

import logging
from typing import Any

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import User
from app.services import qa_learn_client
from app.services.audit_service import audit
from app.services.content_review_service import _reviewer_name, is_configured
from app.services.daily_article_service import clear_cache

logger = logging.getLogger(__name__)

ERRORS = {
    "not_found": (404, "这篇文章现在不能推送，可能已被撤下或原文有更新，请刷新后再试"),
    "stale": (409, "刚刚有别人改过，页面已更新，请核对后再操作"),
    "already_published": (409, "这篇文章已经推送过了"),
    "day_full": (409, "加上今天已经推送的，一天不能超过 10 篇，请减少后再保存"),
    "eval_over": (409, "各板块加起来超过了每天能评估的总次数，请先把别的板块调低"),
    "quiz_off": (409, "AI 出题还没有开启"),
    "quiz_gone": (404, "这次出题已经删除，请刷新后再看"),
    "bad_request": (400, "提交的内容不完整，请检查后重试"),
}

# 同一个状态在个别操作里的意思不同，说得更具体些
SPECIFIC = {
    ("similar_decide", "already_published"): (409, "要去掉的那篇已经推送过，只能留它，或者两篇都留"),
    ("withdraw", "stale"): (409, "这篇已经撤下了，请刷新"),
    ("restore", "stale"): (409, "这篇已经恢复了，请刷新"),
    ("quiz_new", "not_found"): (409, "选的文章里有的刚被撤下，请重新选择"),
    ("book_push", "not_found"): (404, "这本书还没有导入，请刷新后再看"),
    ("book_push", "stale"): (409, "这本书已经推完或停用了，请刷新后再看"),
    ("switch", "bad_request"): (503, "QA Learn 还没有升级到可以在这里开关的版本"),
    ("similar_decide", "not_found"): (404, "这一组已经不在了，可能原文有更新，请刷新后再看"),
}


class LearningSteerService:
    def __init__(self, db: Session, client_factory=qa_learn_client.new_client):
        self.db = db
        self._client_factory = client_factory

    def _call(self, op: str, **data: Any) -> dict:
        if not is_configured():
            raise HTTPException(status_code=503, detail="学习安排尚未配置，请联系系统管理员")
        return qa_learn_client.call(settings.qa_learn_review_url, f"steer_{op}", data, self._client_factory)

    @staticmethod
    def _body(body: dict, op: str = "") -> dict:
        if body["status"] in ERRORS:
            code, detail = SPECIFIC.get((op, body["status"])) or ERRORS[body["status"]]
            raise HTTPException(status_code=code, detail=detail)
        if body["status"] != "ok":
            logger.warning("qa learn steer unexpected status: %s", body["status"])
            raise HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")
        return {k: v for k, v in body.items() if k != "status"}

    def overview(self) -> dict:
        body = self._call("get")
        if body["status"] == "bad_request":  # 还没有升级的 QA Learn 不认识这个操作
            return {"configured": True, "supported": False}
        out = self._body(body)
        for x in out.get("queue") or []:
            x["picked_by"] = _reviewer_name(x["picked_by"]) if x.get("picked_by") else None
        for x in out.get("topics") or []:
            x["steered_by"] = _reviewer_name(x["steered_by"]) if x.get("steered_by") else None
        for x in out.get("calendar") or []:
            x["set_by"] = _reviewer_name(x["set_by"]) if x.get("set_by") else None
        if out.get("week_set_by"):
            out["week_set_by"] = _reviewer_name(out["week_set_by"])
        if (out.get("auto") or {}).get("set_by"):
            out["auto"] = {**out["auto"], "set_by": _reviewer_name(out["auto"]["set_by"])}
        return {"configured": True, "supported": True, **out}

    def candidates(self, **filters: Any) -> dict:
        return self._body(self._call("candidates", **{k: v for k, v in filters.items() if v not in (None, "", False)}))

    def article(self, article_id: int) -> dict:
        """排期前先读：有译文时给原文与译文的对照段落，否则给原文。内容来自外部，前端按不可信文本渲染。"""
        body = self._call("article", article_id=article_id)
        if body["status"] == "bad_request":  # 编号已校验过，只可能是还没有升级的 QA Learn
            raise HTTPException(status_code=503, detail="QA Learn 还没有升级到可以查看原文的版本")
        x = dict(self._body(body)["item"])
        x["sections"] = [{"en": s.get("source_md") or "", "zh": s.get("translated_md") or ""} for s in x.get("sections") or []]
        if x.get("issue") and x["issue"].get("picked_by"):
            x["issue"] = {**x["issue"], "picked_by": _reviewer_name(x["issue"]["picked_by"])}
        return x

    def similar(self, view: str, offset: int) -> dict:
        """内容可能重复的文章，两篇一组。标题和简介来自外部，前端按不可信文本渲染。"""
        out = self._body(self._call("similar", view=view, offset=offset))
        for x in out.get("items") or []:
            x["decided_by"] = _reviewer_name(x["decided_by"]) if x.get("decided_by") else None
        return out

    def published(self, offset: int) -> dict:
        """推送过的文章，含撤下的。"""
        body = self._call("published", offset=offset)
        if body["status"] == "bad_request":  # 编号已校验过，只可能是还没有升级的 QA Learn
            raise HTTPException(status_code=503, detail="QA Learn 还没有升级到可以撤下文章的版本")
        out = self._body(body)
        for x in out.get("items") or []:
            x["withdrawn_by"] = _reviewer_name(x["withdrawn_by"]) if x.get("withdrawn_by") else None
        return out

    def write(self, op: str, actor: User, target: Any, **data: Any) -> dict:
        body = self._call(op, user_id=actor.id, username=actor.username, **data)
        if op == "pin" and body["status"] == "already_pinned":  # 重复点击
            return {"status": "ok", "dropped": 0}
        self._body(body, op)
        if op in ("withdraw", "restore", "day", "switch"):
            clear_cache()  # 读者马上看到
        audit(self.db, action=f"learning_steer.{op}", target_type="qa_learn_steer", actor_id=actor.id, target_id=str(target), detail=str(data)[:500])
        return {"status": "ok", "dropped": (body.get("plan") or {}).get("dropped") or 0}
