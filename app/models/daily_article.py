from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class DailyArticleRead(Base):
    """谁读过哪一期每日文章。文章本身在 QA Learn，issue_id 是那边的期号；标题留一份供统计时查看。"""

    __tablename__ = "daily_article_reads"
    __table_args__ = (UniqueConstraint("user_id", "issue_id", name="uq_daily_article_read_user_issue"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    issue_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    read_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)


__all__ = ["DailyArticleRead"]
