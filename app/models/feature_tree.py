from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.utils.time_utils import local_now


class FeatureTreeNode(Base):
    """软件功能树节点（自引用邻接表）。

    根节点（is_root）每个软件一个，名取软件名；其余为可自由命名、无限层级的
    功能分支。note_html 为富文本功能备注（用途 / 测试注意点），与"测试标记"
    （FeatureTreeMark）相互独立——备注是图谱本身的说明，标记是某次最终测试的留痕。
    """

    __tablename__ = "feature_tree_nodes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    # 与 Version.software_id 一致：裸 Integer + 索引，不设外键约束。
    software_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    parent_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("feature_tree_nodes.id", ondelete="CASCADE"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    is_root: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    note_html: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    note_updated_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    note_updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)

    # 回收站（2026-11-30）：删除分支 = 整棵子树打上删除时间，可恢复；管理员才能彻底删除。
    # deleted_root_id 记这次删除操作的顶层节点，恢复时按它整批还原。
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, index=True)
    deleted_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    deleted_root_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)

    parent = relationship("FeatureTreeNode", remote_side=[id], back_populates="children")
    children = relationship(
        "FeatureTreeNode",
        back_populates="parent",
        cascade="all, delete-orphan",
        order_by="FeatureTreeNode.sort_order, FeatureTreeNode.id",
    )
    marks = relationship("FeatureTreeMark", back_populates="node", cascade="all, delete-orphan")
    case_links = relationship("FeatureTreeCaseLink", back_populates="node", cascade="all, delete-orphan")


class FeatureTreeMark(Base):
    """某个最终测试大版本下，某测试人对某功能节点打的"已测"标记 + 富文本说明。

    一个 (node, version, user) 只有一条；每个测试人前端用按 user_id 确定性配色的
    彩色小圆点区分。
    """

    __tablename__ = "feature_tree_marks"
    __table_args__ = (
        UniqueConstraint("node_id", "version_id", "user_id", name="uq_feature_mark_node_ver_user"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    node_id: Mapped[int] = mapped_column(
        ForeignKey("feature_tree_nodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    comment_html: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # True 表示该标记是"子节点全部标记后自动汇总"产生的（非测试人手动所打）。
    is_auto: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # 测试结果：pass 通过 / issue 有问题（旧数据为空，按通过处理）。自动汇总标记不填。
    result: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, onupdate=local_now, nullable=False)

    node = relationship("FeatureTreeNode", back_populates="marks")


class FeatureTreeCaseLink(Base):
    """功能节点 ↔ 禅道用例（镜像库 zentao_testcase_mirror）的关联。

    以 zentao_case_numeric_id 为锚（镜像表的唯一键），不设外键——镜像行可能被
    重新同步/软删，关联关系保留，前端按 deleted 标注"用例已删除"。
    一个节点可关联多条用例；同一 (node, case) 只有一条。
    """

    __tablename__ = "feature_tree_case_links"
    __table_args__ = (
        UniqueConstraint("node_id", "zentao_case_numeric_id", name="uq_feature_case_link_node_case"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    node_id: Mapped[int] = mapped_column(
        ForeignKey("feature_tree_nodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    zentao_case_numeric_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    created_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)

    node = relationship("FeatureTreeNode", back_populates="case_links")


class FeatureTreeAssignment(Base):
    """全量测试分工：某个最终测试大版本里，某个分支由谁负责。

    可以指派在任意层级；下级分支没有单独指派时沿用最近上级的负责人。
    一个 (node, version) 只有一个负责人。管理员可指派 / 清除，其他人可领用无人负责的分支。
    """

    __tablename__ = "feature_tree_assignments"
    __table_args__ = (
        UniqueConstraint("node_id", "version_id", name="uq_feature_assign_node_ver"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    node_id: Mapped[int] = mapped_column(
        ForeignKey("feature_tree_nodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    assigned_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)


class FeatureTreeBugLink(Base):
    """全量测试中在某功能节点上发现 / 关联的禅道 Bug（按最终测试大版本区分）。

    状态与标题不在这里存，展示时从测试工作台的 bug_tracking 取最新值。
    """

    __tablename__ = "feature_tree_bug_links"
    __table_args__ = (
        UniqueConstraint("node_id", "version_id", "zentao_bug_id", name="uq_feature_bug_node_ver_bug"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    node_id: Mapped[int] = mapped_column(
        ForeignKey("feature_tree_nodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    zentao_bug_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    created_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False)


class FeatureTreeLog(Base):
    """功能图谱修改记录：结构改动（增删改、复制、恢复、彻底删除）、分工、用例关联。

    节点被彻底删除后记录仍保留，所以冗余存节点名与路径，不设外键。
    """

    __tablename__ = "feature_tree_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    software_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    node_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    node_path: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    detail: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    user_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=local_now, nullable=False, index=True)


__all__ = [
    "FeatureTreeNode", "FeatureTreeMark", "FeatureTreeCaseLink",
    "FeatureTreeAssignment", "FeatureTreeBugLink", "FeatureTreeLog",
]
