from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.models import Version

logger = logging.getLogger(__name__)


def publish_versions_changed(software_id: int | None, reason: str, **extra) -> None:
    """版本（大 / 小版本）有增删改：通知所有在线页面静默重载版本下拉框。失败只记日志。

    reason：build_archived（新构建自动归档）/ zentao_reconcile（按禅道构建对齐）/ manual（数据管理增删改）/
    zentao_sync（禅道版本同步）/ reassign（构建切换归属）/ apply_diff（版本差异应用）。
    """
    try:
        from app.services.sse_service import sse_publish
        sse_publish("versions_changed", {"software_id": software_id, "reason": reason, **extra}, channels=["global"])
    except Exception as exc:  # noqa: BLE001
        logger.warning("publish versions_changed failed: %s", exc)


class VersionService:
    @staticmethod
    def list_versions(db: Session, software_id: int | None = None) -> list[dict]:
        q = db.query(Version)
        if software_id:
            q = q.filter(Version.software_id == software_id)
        rows = q.order_by(Version.created_at.desc()).all()

        return [
            {
                "id": row.id,
                "version_no": row.version_no,
                "version_type": row.version_type.value,
                "parent_id": row.parent_id,
                "software_id": row.software_id,
                "final_test_enabled": row.final_test_enabled,
                "zentao_execution_id": row.zentao_execution_id,
            }
            for row in rows
        ]
