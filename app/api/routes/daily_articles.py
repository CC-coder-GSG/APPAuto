from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Path, Query, Request
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.daily_article_service import DailyArticleService, is_configured
from app.services.learning_book_service import with_images
from app.services.permission_service import ensure_admin, ensure_tab_access

router = APIRouter(prefix="/daily-articles", tags=["daily-articles"])
MAX_ID = 999_999_999
EMPTY = {"configured": False, "today": None, "state": "off", "publish_at": None, "rest_name": None, "next_day": None, "today_topics": [], "items": []}


def reader(current_user: User = Depends(get_current_user)) -> User:
    ensure_tab_access(current_user, "learning")
    return current_user


@router.get("")
def list_articles(
    before: Optional[int] = Query(default=None, ge=1, le=MAX_ID),
    topic: Optional[int] = Query(default=None, ge=1, le=99),
    user: User = Depends(reader),
    db: Session = Depends(get_db),
):
    if not is_configured():
        return {**EMPTY, "topics": [], "more": False, "stale": False}
    return DailyArticleService(db).list_articles(user, before, topic)


@router.get("/today")
def today(user: User = Depends(reader), db: Session = Depends(get_db)):
    if not is_configured():
        return {**EMPTY, "unread": 0}
    return DailyArticleService(db).today(user)


@router.get("/plan")
def plan(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_admin(current_user)
    if not is_configured():
        return {"configured": False}
    return DailyArticleService(db).plan()


@router.get("/health")
def health(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_admin(current_user)
    if not is_configured():
        return {"configured": False, "checked_at": None, "alerts": []}
    return DailyArticleService(db).health()


@router.get("/{issue_id}")
def get_article(request: Request, issue_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(reader), db: Session = Depends(get_db)):
    return with_images(DailyArticleService(db).get_article(user, issue_id), str(request.base_url).rstrip("/"))


@router.post("/{issue_id}/read")
def mark_read(issue_id: int = Path(ge=1, le=MAX_ID), user: User = Depends(reader), db: Session = Depends(get_db)):
    return DailyArticleService(db).mark_read(user, issue_id)
