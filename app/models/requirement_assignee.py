from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.utils.time_utils import local_now


class RequirementAssignee(Base):
    """需求的协同负责人（2026-12-17 多人负责）。

    主负责人仍是 requirements.owner_id（及其 zentao_task_id），本表只存其余负责人，
    每人各绑一条自己的禅道测试子任务，任务的开始/暂停/完成由本人在工作台单独操作。
    """

    __tablename__ = "requirement_assignees"
    __table_args__ = (
        UniqueConstraint("requirement_id", "user_id", name="uq_requirement_assignees_req_user"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    requirement_id: Mapped[int] = mapped_column(ForeignKey("requirements.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    # 1 起的排序位；主负责人隐含为 0
    position: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    # 本人的禅道测试子任务；空 = 还没建（或已取消待重建）
    zentao_task_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)

    requirement = relationship("Requirement", back_populates="co_owners")
    user = relationship("User", foreign_keys=[user_id])


__all__ = ["RequirementAssignee"]
