"""QA Learn 内容复核：把平台管理员的复核操作转给 QA Learn。

结论只保存在 QA Learn（按审计编号，一次且仅一次），平台只记操作日志，不另存一份。
QA Learn 返回的标题、正文都来自外部文章和模型译文，前端必须按不可信文本渲染。
"""
from __future__ import annotations

import logging
from typing import Any, Optional

import httpx
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import User
from app.services.audit_service import audit

logger = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(20.0, connect=8.0)

# 标记代码 → (名称, 复核时该看什么)。代码由 QA Learn 的审计规则产生，形如 "14/ABSOLUTE_CLAIM"。
FLAG_TEXT = {
    "ABSOLUTE_CLAIM": ("绝对化表述", "译文出现“保证”等说法，请确认原文确实是这个意思，没有被译得更绝对。"),
    "NEGATION": ("否定可能丢失", "原文有否定词，译文里没有找到对应的否定，请确认意思没有相反。"),
    "LENGTH": ("长度异常", "译文比预期明显偏短或偏长，请检查是否漏译或多译。"),
    "ENGLISH": ("残留英文", "译文里有较长的英文片段，请确认是否应当翻译。"),
    "NO_CHINESE": ("没有中文", "这一段看起来没有翻译。"),
    "EMPTY": ("译文为空", "这一段没有译文。"),
    "CODE": ("代码被改动", "代码块与原文不一致。"),
    "URL": ("链接不一致", "译文中的链接与原文不同。"),
    "NUMBER": ("数字不一致", "译文中的数字与原文不同。"),
    "PLACEHOLDER": ("占位符残留", "译文里残留了处理过程中的占位符。"),
    "IDENTIFIER": ("标识符丢失", "原文中的标识符在译文里没有出现。"),
    "TITLE": ("标题未翻译", "标题里没有中文。"),
    "STRUCTURE": ("结构不一致", "译文的段落、列表或表格结构与原文不同。"),
    "SOURCE_SHA": ("原文不一致", "译文对应的原文与库中不同，需要重新翻译。"),
    "HUMAN_REVIEW": ("机器译文", "机器译文一律需要人工通读，自动检查发现不了意思上的错误。"),
}


def is_configured() -> bool:
    return bool(settings.qa_learn_review_url and settings.qa_learn_api_key)


def _describe(raw: Any) -> dict:
    text = str(raw)
    head, sep, tail = text.partition("/")
    section = int(head) if sep and head.isdigit() else None
    code = tail if section else text
    if code.startswith("TERM_"):
        label, hint = "术语待确认", f"原文出现“{code[5:]}”，译文没有使用本文统一的译法，请确认意思是否正确。"
    else:
        label, hint = FLAG_TEXT.get(code, ("其他标记", f"规则代码 {code}"))
    return {"code": code, "section": section, "label": label, "hint": hint}


def _reviewer_name(raw: Optional[str]) -> str:
    """omniqa:<用户ID>:<用户名> → 用户名。"""
    parts = str(raw or "").split(":", 2)
    return parts[2] if len(parts) == 3 and parts[0] == "omniqa" else str(raw or "")


def _present(item: dict) -> dict:
    out = dict(item)
    out["term_notes"] = item.get("term_notes") or []
    out["revised_by"] = _reviewer_name(item["revised_by"]) if item.get("revised_by") else None
    out["flags"] = [_describe(x) for x in item.get("flags") or []]
    out["errors"] = [_describe(x) for x in item.get("errors") or []]
    if item.get("review"):
        out["review"] = {**item["review"], "reviewer": _reviewer_name(item["review"].get("reviewer"))}
    if "siblings" in item:
        out["siblings"] = [_present(x) for x in item["siblings"]]
    return out


class ContentReviewService:
    def __init__(self, db: Session, client_factory=httpx.Client):
        self.db = db
        self._client_factory = client_factory

    def _call(self, op: str, **data: Any) -> dict:
        if not is_configured():
            raise HTTPException(status_code=503, detail="内容复核尚未配置，请联系系统管理员")
        try:
            with self._client_factory(timeout=TIMEOUT, follow_redirects=False) as client:
                response = client.post(
                    settings.qa_learn_review_url,
                    json={**data, "op": op},
                    headers={"X-QA-Platform-Key": settings.qa_learn_api_key},
                )
        except httpx.HTTPError as exc:
            logger.warning("qa learn review %s failed: %s", op, type(exc).__name__)
            raise HTTPException(status_code=502, detail="暂时连不上 QA Learn，请稍后重试") from None
        if response.status_code != 200:
            logger.warning("qa learn review %s returned HTTP %s", op, response.status_code)
            raise HTTPException(status_code=502, detail=f"QA Learn 返回异常（HTTP {response.status_code}），请稍后重试")
        try:
            body = response.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("status"), str):
            raise HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")
        return body

    @staticmethod
    def _unexpected(status: str) -> HTTPException:
        logger.warning("qa learn review unexpected status: %s", status)
        return HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")

    def list_items(self, status: str) -> dict:
        body = self._call("list", filter=status)
        if body["status"] != "ok":
            raise self._unexpected(body["status"])
        return {
            "configured": True,
            "pending_count": body.get("pending_count") or 0,
            "items": [_present(x) for x in body.get("items") or []],
        }

    def get_item(self, document_id: int) -> dict:
        body = self._call("detail", document_id=document_id)
        if body["status"] == "not_found":
            raise HTTPException(status_code=404, detail="内容不存在")
        if body["status"] != "ok":
            raise self._unexpected(body["status"])
        item = _present(body["item"])
        by_section: dict[int, list[dict]] = {}
        for flag in item["errors"] + item["flags"]:
            if flag["section"]:
                by_section.setdefault(flag["section"], []).append(flag)
        item["sections"] = [
            {"no": no, "source": s.get("source_md", ""), "target": s.get("translated_md", ""), "flags": by_section.get(no, [])}
            for no, s in enumerate(item.get("sections") or [], start=1)
        ]
        return item

    def decide(self, audit_id: str, decision: str, reason: str, actor: User) -> dict:
        body = self._call(
            "decide", audit_id=audit_id, decision=decision, reason=reason, user_id=actor.id, username=actor.username
        )
        status = body["status"]
        if status == "saved":
            audit(
                self.db,
                action=f"content_review.{decision}",
                target_type="qa_learn_document",
                actor_id=actor.id,
                target_id=str((body.get("item") or {}).get("document_id") or ""),
                detail=f"audit={audit_id}; {reason}"[:500],
            )
            return {"status": "saved", "message": "已通过" if decision == "allow" else "已退回"}
        if status == "already_saved":
            return {"status": "already_saved", "message": "该结论此前已保存"}
        if status == "conflict":
            review = body.get("review") or {}
            done = "通过" if review.get("decision") == "allow" else "退回"
            raise HTTPException(status_code=409, detail=f"{_reviewer_name(review.get('reviewer'))} 已将此内容标为“{done}”，不能再改为其他结论")
        if status in ("stale", "not_found"):
            raise HTTPException(status_code=409, detail="内容已更新，请刷新后重新核对")
        if status == "not_reviewable":
            raise HTTPException(status_code=409, detail="该内容当前不需要人工复核，请刷新列表")
        if status == "bad_request":
            raise HTTPException(status_code=400, detail="提交内容不完整，请检查理由后重试")
        raise self._unexpected(status)

    def revise(self, audit_id: str, changes: dict, actor: User) -> dict:
        """修改译文：QA Learn 另存为新版本并重新自动检查，原版本保留。"""
        body = self._call("revise", audit_id=audit_id, user_id=actor.id, username=actor.username, **changes)
        status = body["status"]
        if status == "revised":
            audit(
                self.db,
                action="content_review.revise",
                target_type="qa_learn_document",
                actor_id=actor.id,
                target_id=str(body.get("document_id") or ""),
                detail=f"from audit={audit_id}; version={body.get('translation_version')}; sections={[e['no'] for e in changes.get('edits', [])]}"[:500],
            )
            return {
                "status": "revised",
                "document_id": body.get("document_id"),
                "message": "修改已保存为新版本，自动检查约一分钟后完成",
            }
        if status == "unchanged":
            return {"status": "unchanged", "message": "内容没有变化"}
        if status in ("stale", "not_found", "not_reviewable"):
            raise HTTPException(status_code=409, detail="这份译文已被处理或修改过，请刷新后在最新版本上修改")
        if status == "bad_request":
            raise HTTPException(status_code=400, detail="修改内容不符合要求，译文不能为空，术语译法不超过 40 字")
        raise self._unexpected(status)
