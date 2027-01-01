from __future__ import annotations

from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.content_review_service import ContentReviewService, is_configured
from app.services.learning_book_service import with_images, without_images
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


class SectionEdit(BaseModel):
    no: int = Field(ge=1, le=9999)
    text: str = Field(min_length=1, max_length=40000)


class TermNote(BaseModel):
    en: str = Field(min_length=2, max_length=60)
    zh: str = Field(min_length=1, max_length=40)
    note: str = Field(default="", max_length=300)


class RevisionPayload(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    edits: list[SectionEdit] = Field(default_factory=list, max_length=2000)
    notes: Optional[list[TermNote]] = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def check(self):
        if any(not e.text.strip() for e in self.edits):
            raise ValueError("译文不能为空")
        if self.title is None and not self.edits and self.notes is None:
            raise ValueError("没有需要保存的修改")
        return self


@router.get("/items")
def list_items(
    status: Literal["pending", "auto", "done", "all"] = Query(default="pending"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    if not is_configured():
        return {"configured": False, "pending_count": 0, "items": []}
    return ContentReviewService(db).list_items(status)


@router.get("/items/{document_id}")
def get_item(
    request: Request,
    document_id: int = Path(ge=1),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    return with_images(ContentReviewService(db).get_item(document_id), str(request.base_url).rstrip("/"))


@router.post("/audits/{audit_id}/decision")
def decide(
    audit_id: UUID,
    payload: DecisionPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    return ContentReviewService(db).decide(str(audit_id), payload.decision, payload.reason, current_user)


@router.post("/audits/{audit_id}/revision", status_code=201)
def revise(
    audit_id: UUID,
    payload: RevisionPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_admin(current_user)
    return ContentReviewService(db).revise(str(audit_id), without_images(payload.model_dump(exclude_none=True)), current_user)
