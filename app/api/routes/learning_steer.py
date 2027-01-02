from __future__ import annotations

from datetime import date
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.learning_book_service import with_images
from app.services.learning_steer_service import LearningSteerService, is_configured
from app.services.permission_service import ensure_admin

router = APIRouter(prefix="/learning-steer", tags=["learning-steer"])
MAX_ID = 999_999_999
Version = Annotated[str, Field(max_length=20, pattern=r"^\d*$")]  # 打开表单时的版本，别人先改过则拒绝
# 一天的安排：板块编号到篇数。每个板块 1 到 5 篇，一天最多 10 篇；没写的板块不推
Slots = Annotated[dict[Annotated[str, Field(pattern=r"^[1-9]\d?$")], Annotated[int, Field(strict=True, ge=1, le=5)]], Field(max_length=10)]
DAY_MAX = 10


def check_day(slots: Optional[dict[str, int]]) -> None:
    if slots and sum(slots.values()) > DAY_MAX:
        raise ValueError(f"一天最多推 {DAY_MAX} 篇")


def admin(current_user: User = Depends(get_current_user)) -> User:
    ensure_admin(current_user)
    return current_user


class TopicPayload(BaseModel):
    active: bool
    level_min: int = Field(ge=1, le=5)
    level_max: int = Field(ge=1, le=5)
    directions: list[int] = Field(max_length=20)
    allow_code: bool
    eval_daily: Optional[int] = Field(default=None, ge=0, le=999)  # 每天评估几篇；旧版手机 App 不带
    version: Version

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


class BookPayload(BaseModel):
    key: str = Field(pattern=r"^[0-9a-f]{32}$")


class SwitchPayload(BaseModel):
    name: Literal["push", "quiz"]  # 每日推送、AI 出题
    on: bool = Field(strict=True)


class WeekPayload(BaseModel):
    week: dict[Annotated[str, Field(pattern=r"^[1-7]$")], Slots]  # 周一是 1；没写的日子不推
    version: Version

    @model_validator(mode="after")
    def check(self):
        for slots in self.week.values():
            check_day(slots)
        return self


class DayPayload(BaseModel):
    slots: Optional[Slots]  # 空对象表示这天不推，null 表示恢复每周安排
    version: Version

    @model_validator(mode="after")
    def check(self):
        check_day(self.slots)
        return self


class AutoPayload(BaseModel):
    score: Optional[int] = Field(ge=60, le=100)  # 空表示关闭自动通过
    marks: int = Field(ge=0, le=20)
    version: Version


class WithdrawPayload(BaseModel):
    reason: str = Field(min_length=2, max_length=200)

    @model_validator(mode="after")
    def check(self):
        self.reason = " ".join(self.reason.split())
        if len(self.reason) < 2:
            raise ValueError("请写明撤下的原因")
        return self


class SimilarRulePayload(BaseModel):
    threshold: Optional[int] = Field(ge=50, le=100)  # 空表示不拦
    base: Optional[int] = Field(ge=50, le=100)  # 打开表单时的门槛，别人先改过则拒绝


class SimilarDecidePayload(BaseModel):
    a: int = Field(ge=1, le=MAX_ID)
    b: int = Field(ge=1, le=MAX_ID)
    decision: Literal["duplicate", "different"]
    keep: Optional[int] = None  # 判为重复时留哪篇
    version: Version

    @model_validator(mode="after")
    def check(self):
        if self.a == self.b:
            raise ValueError("请选择两篇不同的文章")
        if (self.decision == "duplicate") != (self.keep is not None) or self.keep not in (None, self.a, self.b):
            raise ValueError("请选择要保留的那一篇")
        return self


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
    book: str = Query(default="", pattern=r"^([0-9a-f]{32})?$"),  # 只看某一本书，按书里的顺序
    offset: int = Query(default=0, ge=0, le=100000),
    _: User = Depends(admin),
    db: Session = Depends(get_db),
):
    return LearningSteerService(db).candidates(topic=topic, level=level, direction=direction, q=q.strip(), fits=fits, book=book, offset=offset)


@router.get("/articles/{article_id}")
def article(request: Request, article_id: int = Path(ge=1, le=MAX_ID), _: User = Depends(admin), db: Session = Depends(get_db)):
    return with_images(LearningSteerService(db).article(article_id), str(request.base_url).rstrip("/"))


@router.get("/similar")
def similar(
    view: Literal["pending", "below", "decided"] = "pending",
    offset: int = Query(default=0, ge=0, le=100000),
    _: User = Depends(admin),
    db: Session = Depends(get_db),
):
    return LearningSteerService(db).similar(view, offset)


@router.put("/similar/threshold")
def set_similar(payload: SimilarRulePayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("similar_set", user, "similar", threshold=payload.threshold, base=payload.base)


@router.post("/similar/decide")
def decide_similar(payload: SimilarDecidePayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    data = payload.model_dump(exclude_none=True)
    return LearningSteerService(db).write("similar_decide", user, f"{payload.a}-{payload.b}", **data)


@router.post("/similar/retry")
def retry_similar(user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("similar_retry", user, "similar")


@router.put("/topics/{topic_id}")
def set_topic(payload: TopicPayload, topic_id: int = Path(ge=1, le=99), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("set", user, topic_id, topic=topic_id, **{k: v for k, v in payload.model_dump().items() if k != "eval_daily" or v is not None})


@router.put("/book")
def push_book(payload: BookPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    """改推这一本：别的书已排上的退回，以后换回来时从那里接着推。"""
    return LearningSteerService(db).write("book_push", user, payload.key, key=payload.key)


@router.put("/switch")
def set_switch(payload: SwitchPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    """打开或关闭每日推送、AI 出题。重复提交结果相同。"""
    return LearningSteerService(db).write("switch", user, payload.name, name=payload.name, on=payload.on)


@router.put("/week")
def set_week(payload: WeekPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("week", user, "week", week=payload.week, version=payload.version)


@router.put("/days/{day}")
def set_day(payload: DayPayload, day: date, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("day", user, day, day=day.isoformat(), slots=payload.slots, version=payload.version)


@router.put("/pace")
def set_pace(_: User = Depends(admin)):
    """没有更新的手机 App 还会调用：每天篇数已改为按板块安排。"""
    raise HTTPException(status_code=410, detail="每天推几篇已改为按板块安排，请更新 App 或在网页上设置")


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


@router.get("/published")
def published(offset: int = Query(default=0, ge=0, le=100000), _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).published(offset)


@router.post("/published/{issue_id}/withdraw")
def withdraw(payload: WithdrawPayload, issue_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("withdraw", user, issue_id, issue_id=issue_id, reason=payload.reason)


@router.post("/published/{issue_id}/restore")
def restore(issue_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("restore", user, issue_id, issue_id=issue_id)


@router.put("/articles/{article_id}/level")
def set_level(payload: LevelPayload, article_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningSteerService(db).write("level", user, article_id, article_id=article_id, level=payload.level)
