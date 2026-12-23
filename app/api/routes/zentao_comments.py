"""预览弹窗里的「添加备注」：写入禅道 Bug / 任务的历史记录。"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Path, UploadFile
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.services.zentao_comment_service import add_comment

router = APIRouter(prefix="/zentao", tags=["zentao_comments"])


@router.post("/{kind}/{object_id}/comments")
def create_comment(
    kind: Literal["bugs", "tasks"],
    object_id: int = Path(gt=0),
    comment: str = Form(""),
    files: list[UploadFile] = File(default=[]),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return add_comment(db, current_user.id, kind[:-1], object_id, comment, files)
