from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.learning_steer_service import LearningSteerService, is_configured
from app.services.permission_service import ensure_admin

router = APIRouter(prefix="/learning-steer", tags=["learning-steer"])
MAX_ID = 999_999_999


def admin(current_user: User = Depends(get_current_user)) -> User:
    ensure_admin(current_user)
    return current_user


class TopicPayload(BaseModel):
    active: bool
    level_min: int = Field(ge=1, le=5)
    level_max: int = Field(ge=1, le=5)
    directions: list[int] = Field(max_length=20)
    allow_code: bool
    version: str = Field(max_length=20, pattern=r"^\d*$")  # 打开表单时的版本，别人先改过则拒绝

    @model_validator(mode="after")
    def check(self):
        if self.level_min > self.level_max:
            raise ValueError("最低难度不能高于最高难度")
        return self


class PinPayload(BaseModel):
    article_id: int = Field(ge=1, le=MAX_ID)


class OrderPayload(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    base: list[int] = Field(min_length=1, max_length=200)  # 页面上看到的原顺序


class LevelPayload(BaseModel):
    level: int = Field(ge=1, le=5)


class PacePayload(BaseModel):
    per_day: int = Field(ge=1, le=5)
    base: int = Field(ge=1, le=5)  # 页面上看到的原设定，别人先改过则拒绝


class AutoPayload(BaseModel):
    score: Optional[int] = Field(ge=60, le=100)  # 空表示关闭自动通过
    marks: int = Field(ge=0, le=20)
    version: str = Field(max_length=20, pattern=r"^\d*$")


@router.get("")
def overview(_: User = Depends(admin), db: Session = Depends(get_db)):
    if not is_configured():
        return {"configured": False, "supported": False}
    return LearningSteerService(db).overview()


@router.get("/candidates")
def candidates(
    topic: Optional[int] = Query(default=None, ge=1, le=99),
    level: Optional[int] = Query(default=None, ge=1, le=5),
    direction: Optional[int] = Query(default=None, ge=1, le=9999),
    q: str = Query(default="", max_length=100),
    fits: bool = False,
    offset: int = Query(default=0, ge=0, le=100000),
    _: User = Depends(admin),
    db: Session = Depends(get_db),
):
    return LearningSteerService(db).candidates(topic=topic, level=level, direction=direction, q=q.strip(), fits=fits, offset=offset)


@router.get("/articles/{article_id}")
def article(article_id: int = Path(ge=1, le=MAX_ID), _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).article(article_id)


@router.put("/topics/{topic_id}")
def set_topic(payload: TopicPayload, topic_id: int = Path(ge=1, le=99), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("set", user, topic_id, topic=topic_id, **payload.model_dump())


@router.put("/pace")
def set_pace(payload: PacePayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("pace", user, "pace", per_day=payload.per_day, base=payload.base)


@router.put("/auto")
def set_auto(payload: AutoPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("auto", user, "auto", score=payload.score, marks=payload.marks, version=payload.version)


@router.post("/queue")
def pin(payload: PinPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("pin", user, payload.article_id, article_id=payload.article_id)


@router.put("/queue")
def reorder(payload: OrderPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("order", user, "queue", ids=payload.ids, base=payload.base)


@router.delete("/queue/{issue_id}")
def remove(issue_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("drop", user, issue_id, issue_id=issue_id)


@router.put("/articles/{article_id}/level")
def set_level(payload: LevelPayload, article_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("level", user, article_id, article_id=article_id, level=payload.level)
