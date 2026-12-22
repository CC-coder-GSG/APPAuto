"""码上分享：附件 → 分享码（手机「码上来」直接导入）；分享码 → 文件（填进各处上传控件）。"""
from __future__ import annotations

import os
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.core.db_lifecycle import release_read_transaction
from app.services import share_code_service as service
from app.services.audit_service import audit

router = APIRouter(prefix="/api/share-code", tags=["share-code"])


@router.post("/shares")
def create_share(
    background: BackgroundTasks,
    file: UploadFile = File(...),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = current_user.id
    release_read_transaction(db)  # 上传可能要几十秒，期间不占数据库连接
    size = file.file.seek(0, os.SEEK_END)
    file.file.seek(0)
    result = service.create_share(file.filename or "file", file.file, size)
    # 不记分享码本身：审计记录多人可见，码在有效期内等同于下载权限
    audit(db, action="share_code.create", target_type="share_code", actor_id=user_id,
          detail=f"file={result['filename']}, size={size}")
    background.add_task(service.purge_expired)
    return result


@router.get("/shares/{code}")
def get_share(code: str, current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    release_read_transaction(db)
    return service.get_share(code)


@router.get("/shares/{code}/download")
def download_share(code: str, current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    release_read_transaction(db)
    info = service.get_share(code)
    body, length = service.open_share(code)
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(info['filename'], safe='')}",
               "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
    if length is not None:
        headers["Content-Length"] = str(length)
    return StreamingResponse(body, media_type="application/octet-stream", headers=headers)
