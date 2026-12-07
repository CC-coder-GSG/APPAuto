"""新包待验证清单：查看、手动生成、领用 / 指派、验证、合并拆开、推送。"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.core.exceptions import AppError
from app.models import BuildRecord, User
from app.services.build_verify_service import BuildVerifyService

router = APIRouter(prefix="/build-verify", tags=["build-verify"])


class VerifyPayload(BaseModel):
    state: str = Field(..., description="passed | failed | pending")
    comment: Optional[str] = Field(default=None, max_length=2000)


class AssignPayload(BaseModel):
    item_ids: list[int] = Field(..., min_length=1, max_length=500)
    verifier_id: Optional[int] = None


class MergePayload(BaseModel):
    target_id: Optional[int] = None


class FollowupPayload(BaseModel):
    zentao_bug_id: int = Field(..., gt=0)


class CommentPayload(BaseModel):
    comment: Optional[str] = Field(default=None, max_length=2000)


@router.get("/minors")
def list_checklists(major_version_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": BuildVerifyService(db).list_minors(major_version_id, current_user)}


@router.get("/minors/{minor_id}")
def get_checklist(minor_id: int, refresh: bool = Query(False), current_user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    return BuildVerifyService(db).checklist(minor_id, current_user, refresh=refresh)


@router.post("/minors/{minor_id}/generate")
def generate_checklist(minor_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """手动生成 / 重新生成（已到达的包补生成、禅道当时不可用时重试）。不推送企业微信。"""
    svc = BuildVerifyService(db)
    result = svc.generate_for_minor(minor_id, notify=False)
    return {"result": result, "checklist": svc.checklist(minor_id, current_user)}


@router.post("/records/{record_id}/generate")
def generate_for_record(record_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not db.get(BuildRecord, record_id):
        raise AppError("构建记录不存在", status_code=404)
    svc = BuildVerifyService(db)
    out = svc.generate_for_record(record_id, notify=False)
    return out


@router.post("/minors/{minor_id}/notify")
def notify_checklist(minor_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return BuildVerifyService(db).notify_now(minor_id, current_user)


@router.get("/mine")
def my_pending(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return BuildVerifyService(db).mine(current_user)


@router.post("/items/{item_id}/claim")
def claim_item(item_id: int, release: bool = Query(False), current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)):
    return BuildVerifyService(db).claim(item_id, current_user, release=release)


@router.post("/items/{item_id}/confirm")
def confirm_item(item_id: int, undo: bool = Query(False), current_user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    """日志条目共同确认：没有指派验证人时每个人都可以确认一次（undo=true 撤销我的确认）。"""
    return BuildVerifyService(db).confirm(item_id, current_user, undo=undo)


@router.post("/items/assign")
def assign_items(payload: AssignPayload, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return BuildVerifyService(db).assign(payload.item_ids, payload.verifier_id, current_user)


@router.post("/items/{item_id}/verify")
def verify_item(item_id: int, payload: VerifyPayload, current_user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    return BuildVerifyService(db).verify(item_id, payload.state, payload.comment, current_user)


@router.post("/items/{item_id}/merge")
def merge_item(item_id: int, payload: MergePayload, current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)):
    return BuildVerifyService(db).merge(item_id, payload.target_id, current_user)


@router.post("/items/{item_id}/followup")
def link_followup(item_id: int, payload: FollowupPayload, current_user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    return BuildVerifyService(db).link_followup(item_id, payload.zentao_bug_id, current_user)


@router.post("/items/{item_id}/close")
def close_bug_item(item_id: int, payload: CommentPayload, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    """Bug 验证通过 = 测试工作台的闭环确认：关闭禅道 Bug（备注写入禅道关闭备注）+ 记我的闭环确认。

    关闭走测试工作台同一个接口函数（先读禅道状态、关后回读确认），失败时本地什么都不记。
    """
    from app.api.routes.zentao_bug_actions import ClosePayload, close_zentao_bug
    from app.services.build_verify_service import _send_wecom

    svc = BuildVerifyService(db)
    item = svc.bug_item_for_close(item_id, current_user)
    close_zentao_bug(int(item.ref_id), ClosePayload(comment=(payload.comment or "").strip()), current_user, db)
    out = svc.record_bug_closed(item_id, payload.comment, current_user)
    notice = out.pop("notice", None)
    if notice:
        _send_wecom(notice)
    return out


@router.post("/items/{item_id}/comment")
def comment_item(item_id: int, payload: CommentPayload, current_user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    """备注；Bug 条目的备注同时是测试工作台的闭环说明。"""
    return BuildVerifyService(db).set_comment(item_id, payload.comment, current_user)


@router.get("/users")
def assignable_users(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """指派下拉框：启用中的用户。"""
    rows = db.query(User).filter(User.is_active.is_(True), User.left_at.is_(None)).order_by(User.id).all()
    return {"items": [{"id": u.id, "name": u.shown_name} for u in rows]}
