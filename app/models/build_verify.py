from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.utils.time_utils import local_now


class BuildVerifyItem(Base):
    """新包待验证清单的一条：禅道构建关联的 Bug、更新日志里的 Bug / 任务 / 无编号条目、构建目的里的重点测试项。

    一个小版本一份清单，item_key 在小版本内唯一（bug:34058 / task:21662 / note:<文本指纹> / focus:<文本指纹>），
    重复上报、手动重新生成都只会更新同一行。Bug 的验证状态取禅道实时状态（zt_status），
    任务 / 日志条目 / 重点测试项禅道里没有可验证的状态，用本地 local_state。
    """

    __tablename__ = "build_verify_items"
    __table_args__ = (
        UniqueConstraint("minor_version_id", "item_key", name="uq_build_verify_items_minor_key"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    minor_version_id: Mapped[int] = mapped_column(ForeignKey("versions.id", ondelete="CASCADE"), nullable=False, index=True)
    build_record_id: Mapped[Optional[int]] = mapped_column(ForeignKey("build_records.id", ondelete="SET NULL"), nullable=True, index=True)

    # bug | task | note | focus
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    item_key: Mapped[str] = mapped_column(String(160), nullable=False)
    ref_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    text_key: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    related_refs: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    # 逗号分隔：build（禅道构建关联）/ log（更新日志）/ focus（构建目的）
    sources: Mapped[str] = mapped_column(String(40), default="", nullable=False)
    line_no: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    # 逗号分隔的提示：not_in_log / log_only / maybe_not_included / logged_but_active / invalid_ref / wontfix / prev_listed
    flags: Mapped[str] = mapped_column(String(255), default="", nullable=False)

    # 禅道快照（Bug / 任务），打开清单时按需刷新
    zt_title: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    zt_status: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    zt_severity: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    zt_pri: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    zt_resolution: Mapped[Optional[str]] = mapped_column(String(30), nullable=True)
    zt_resolved_by: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    zt_resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    zt_opened_by: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    zt_assigned_to: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    zt_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    bug_tracking_id: Mapped[Optional[int]] = mapped_column(ForeignKey("bug_tracking.id", ondelete="SET NULL"), nullable=True)

    # 验证人：auto（按禅道指派人/提单人）| claim（自己领用）| assign（管理员指派）
    # 日志条目（note）没有管理员指派时是共同确认制：不领用，确认人记在 build_verify_confirmations
    verifier_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    assign_mode: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    assigned_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)
    suggested_verifier_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)

    # 本地验证结果（任务 / 日志条目 / 重点测试项）：pending | passed | failed
    local_state: Mapped[str] = mapped_column(String(12), default="pending", nullable=False)
    verified_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)
    verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    comment: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    followup_bug_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    # 去重：merged_into 为已归并（不单独计数）；dup_hint 只提示可能重复
    merged_into_id: Mapped[Optional[int]] = mapped_column(ForeignKey("build_verify_items.id", ondelete="SET NULL"), nullable=True)
    dup_hint_id: Mapped[Optional[int]] = mapped_column(ForeignKey("build_verify_items.id", ondelete="SET NULL"), nullable=True)
    similarity: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    # 人工合并 / 拆开过：重新生成时不再按相似度改动
    merge_locked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    prev_item_id: Mapped[Optional[int]] = mapped_column(ForeignKey("build_verify_items.id", ondelete="SET NULL"), nullable=True)

    # 研发信息（JSON）：{"commits": [{rev, author, name, date}], "names": {禅道账号: 姓名}}
    # commits 来自 Jenkins 构建记录的 SVN 提交（谁改的），names 来自禅道构建页的用户表（解决人 / 提单人显示姓名）
    dev_info: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    notified_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, onupdate=local_now, nullable=False)


class BuildVerifyConfirmation(Base):
    """日志条目（无编号）的共同确认：没有指派验证人时，每个人都可以确认一次。

    有人确认即算这条已验证（local_state = passed），确认人全部列在条目上，并按人统计。
    """

    __tablename__ = "build_verify_confirmations"
    __table_args__ = (
        UniqueConstraint("item_id", "user_id", name="uq_build_verify_confirm_item_user"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    item_id: Mapped[int] = mapped_column(ForeignKey("build_verify_items.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)


__all__ = ["BuildVerifyConfirmation", "BuildVerifyItem"]
