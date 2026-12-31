"""AI 出题，仅管理员。出题会产生付费调用，次数上限和开关在 QA Learn。"""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.api.deps import get_db
from app.api.routes.learning_steer import MAX_ID, admin
from app.models import User
from app.services.learning_quiz_ai_service import LearningQuizAIService, is_configured

router = APIRouter(prefix="/learning-quiz-ai", tags=["learning-quiz-ai"])


def clean_title(value: str) -> str:
    value = " ".join(value.split())
    if not value:
        raise ValueError("请填写标题")
    return value


class NewPayload(BaseModel):
    set_id: uuid.UUID  # 页面生成，重复提交时不会重复出题
    title: str = Field(max_length=100)
    issues: list[int] = Field(min_length=1, max_length=20)
    per_article: int = Field(ge=1, le=10)
    kinds: list[Literal["single_choice", "multiple_choice", "fill_blank"]] = Field(min_length=1, max_length=3)

    _title = field_validator("title")(clean_title)

    @field_validator("issues", "kinds")
    @classmethod
    def unique(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("有重复的选择")
        if any(isinstance(x, int) and not 1 <= x <= MAX_ID for x in value):
            raise ValueError("文章编号不对")
        return value


class UsePayload(BaseModel):
    title: str = Field(max_length=200)
    questions: list[int] = Field(min_length=1, max_length=200)

    _title = field_validator("title")(clean_title)

    @field_validator("questions")
    @classmethod
    def unique(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("有重复的题目")
        return value


@router.get("")
def sets(offset: int = Query(default=0, ge=0, le=100000), _: User = Depends(admin), db: Session = Depends(get_db)):
    if not is_configured():
        return {"supported": False, "enabled": False, "items": [], "total": 0}
    return LearningQuizAIService(db).sets(offset)


@router.get("/articles")
def articles(offset: int = Query(default=0, ge=0, le=100000), _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningQuizAIService(db).articles(offset)


@router.get("/{set_id}")
def get(set_id: uuid.UUID, _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningQuizAIService(db).get(set_id)


@router.post("")
def create(payload: NewPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    data = {**payload.model_dump(), "set_id": str(payload.set_id)}
    return LearningQuizAIService(db).write("quiz_new", user, payload.set_id, **data)


@router.post("/{set_id}/retry")
def retry(set_id: uuid.UUID, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningQuizAIService(db).write("quiz_retry", user, set_id, set_id=str(set_id))


@router.delete("/{set_id}")
def drop(set_id: uuid.UUID, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningQuizAIService(db).write("quiz_drop", user, set_id, set_id=str(set_id))


@router.post("/{set_id}/use", status_code=201)
def use(set_id: uuid.UUID, payload: UsePayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningQuizAIService(db).use(set_id, payload.title, payload.questions, user)
