from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.content_review_service import ContentReviewService, is_configured
from app.services.permission_service import ensure_admin

router = APIRouter(prefix="/content-review", tags=["content-review"])


class DecisionPayload(BaseModel):
    decision: Literal["allow", "reject"]
    reason: str = Field(max_length=1000)

    @field_validator("reason")
    @classmethod
    def check_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 2:
            raise ValueError("请填写复核理由")
        return value


@router.get("/items")
def list_items(
    status: Literal["pending", "done", "all"] = Query(default="pending"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    if not is_configured():
        return {"configured": False, "pending_count": 0, "items": []}
    return ContentReviewService(db).list_items(status)


@router.get("/items/{document_id}")
def get_item(
    document_id: int = Path(ge=1),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    return ContentReviewService(db).get_item(document_id)


@router.post("/audits/{audit_id}/decision")
def decide(
    audit_id: UUID,
    payload: DecisionPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    return ContentReviewService(db).decide(str(audit_id), payload.decision, payload.reason, current_user)
