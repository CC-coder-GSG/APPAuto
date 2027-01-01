from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PushDevice(Base):
    """打开了提醒的 iPhone。只在登记时的那次手机登录仍然有效时推送：换手机登录、改密码后自动停止。"""

    __tablename__ = "push_devices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    # 用 Xcode 直接安装的 App 走苹果的测试通道，TestFlight 和 App Store 版走正式通道
    sandbox: Mapped[bool] = mapped_column(Boolean, nullable=False)
    session_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # 最近一次推送的日期（上海时间），每天最多推一次
    notified_day: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)


__all__ = ["PushDevice"]
