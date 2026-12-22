"""
Zentao version sync endpoints.

GET  /zentao/projects          List Zentao projects accessible to the user
POST /zentao/sync-versions     Sync executions → MAJOR versions and
                               builds → MINOR versions into the local DB
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.services.permission_service import ensure_tab_access
from app.services.version_service import publish_versions_changed
from app.services.zentao_version_sync_service import VersionSyncError, ZentaoVersionSyncService

router = APIRouter(prefix="/zentao", tags=["zentao_version"])
logger = logging.getLogger(__name__)


class VersionSyncPayload(BaseModel):
    software_id: int
    zentao_project_id: int
    sync_minor: bool = True
    move_from_other: bool = False


@router.get("/projects")
def list_zentao_projects(
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Return the list of Zentao projects the current user can access.
    Requires a valid Zentao binding for this user.
    """
    ensure_tab_access(current_user, "data")
    service = ZentaoVersionSyncService(db)
    return service.get_accessible_projects(current_user.id)


@router.post("/sync-versions")
async def sync_versions(
    payload: VersionSyncPayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Sync Zentao executions → local MAJOR versions and
    Zentao builds → local MINOR versions.

    Returns created / updated / moved / renamed / skipped items, or only
    ``needs_confirm`` (nothing written) when the project's versions mostly
    belong to another software; resend with ``move_from_other`` to move them.
    Naming rules:
      - Pure sXXXX names → converted to V4.0.3.x
      - All other names  → stored as-is
    """
    if payload.software_id <= 0:
        raise HTTPException(status_code=400, detail='software_id 不能为空')
    if payload.zentao_project_id <= 0:
        raise HTTPException(status_code=400, detail='zentao_project_id 不能为空')

    ensure_tab_access(current_user, "data")
    service = ZentaoVersionSyncService(db)
    try:
        result = await service.sync_versions(
            user_id=current_user.id,
            software_id=payload.software_id,
            zentao_project_id=payload.zentao_project_id,
            sync_minor=payload.sync_minor,
            move_from_other=payload.move_from_other,
        )
    except HTTPException:
        raise
    except VersionSyncError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    except Exception as exc:  # noqa: BLE001 — 给页面一个可读原因，完整堆栈进日志
        db.rollback()
        logger.exception('sync-versions failed software=%s project=%s', payload.software_id, payload.zentao_project_id)
        raise HTTPException(status_code=500, detail=f'版本同步失败（{type(exc).__name__}），本次未写入任何版本，请联系管理员查看服务日志') from exc

    if result.needs_confirm:
        return {'needs_confirm': result.needs_confirm}
    if result.changed:
        for software_id in {payload.software_id, *result.moved_from}:
            publish_versions_changed(software_id, 'zentao_sync')
    return result.as_dict()
