from __future__ import annotations

import logging
from collections import defaultdict
from typing import Any

from sqlalchemy import Table, and_, delete, func, or_, select, union
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.exceptions import AppError
from app.db.base import Base
from app.models import BuildRecord, FeatureTreeLog, FeatureTreeNode, SoftwareProduct, User, Version, VersionType
from app.services.audit_service import audit

logger = logging.getLogger(__name__)

_software = SoftwareProduct.__table__
_versions = Version.__table__
_nodes = FeatureTreeNode.__table__
_logs = FeatureTreeLog.__table__

# 阻止删除时给人看的名称；顺序即展示顺序。没列到的表同样会阻止删除，只是显示表名。
_TABLE_LABELS = {
    "requirements": "需求",
    "bug_tracking": "Bug",
    "test_executions": "用例执行记录",
    "requirement_retest_records": "复测记录",
    "bug_stage5_records": "整体测试记录",
    "feedback_records": "反馈",
    "field_test_records": "外业测试记录",
    "task_board_tasks": "看板任务",
    "feature_tree_nodes": "功能图谱分支",
    "feature_tree_marks": "图谱测试标记",
    "feature_tree_case_links": "图谱关联用例",
    "feature_tree_assignments": "图谱分工",
    "feature_tree_bug_links": "图谱关联 Bug",
    "build_records": "构建记录",
    "build_verify_items": "新包待验证项",
    "bugly_applications": "Bugly 应用",
    "browser_sync_events": "禅道浏览器同步记录",
}
_LABEL_ORDER = {name: i for i, name in enumerate(_TABLE_LABELS)}

# 逻辑上指向版本、但没有外键约束的列，元数据里查不到，需手工登记。
_SOFT_VERSION_REFS = [(BuildRecord.__table__, "auto_archive_minor_version_id")]


def _foreign_key_refs(target: Table) -> dict[Table, list]:
    """所有外键指向 target 的列（自引用除外）。新增的业务表会自动纳入检查，不会漏。"""
    refs: dict[Table, list] = defaultdict(list)
    for table in Base.metadata.tables.values():
        if table.name == target.name:
            continue
        for fk in table.foreign_keys:
            if fk.column.table.name == target.name:
                refs[table].append(fk.parent)
    return refs


def _owned_versions():
    """(版本 id, 软件 id)。子版本缺 software_id 的老数据按父大版本归属。"""
    parent = _versions.alias("parent")
    return union(
        select(_versions.c.id.label("row_id"), _versions.c.software_id.label("software_id")),
        select(_versions.c.id, parent.c.software_id).join(parent, _versions.c.parent_id == parent.c.id),
    ).subquery("owned_versions")


class SoftwareService:
    """软件的占用统计与删除。

    只允许删除没有业务数据的软件（误建 / 重复建的）：名下的空版本、系统自动建的图谱根节点随之清理；
    只要有一条需求、Bug、反馈、图谱分支等，就拒绝并列出数量——不做级联删除，避免把正式软件误删。
    """

    def __init__(self, db: Session):
        self.db = db

    def list_usage(self, software_id: int | None = None) -> list[dict[str, Any]]:
        query = self.db.query(SoftwareProduct)
        if software_id is not None:
            query = query.filter(SoftwareProduct.id == software_id)
        rows = query.order_by(SoftwareProduct.created_at.asc(), SoftwareProduct.id.asc()).all()
        versions = self._version_counts()
        blockers = self._blockers()
        return [
            {
                "id": row.id,
                "name": row.name,
                "created_at": row.created_at.isoformat(),
                "major_count": versions[row.id][VersionType.MAJOR],
                "minor_count": versions[row.id][VersionType.MINOR],
                "blockers": blockers.get(row.id, []),
                "deletable": not blockers.get(row.id),
            }
            for row in rows
        ]

    def delete(self, software_id: int, actor: User) -> dict[str, Any]:
        # 先锁软件与版本行再检查：PostgreSQL 下，新写入的需求 / Bug 等外键引用会等到这里提交后失败，
        # 不会在「检查通过」与「删除」之间溜进来被 ON DELETE CASCADE 带走。SQLite 忽略行锁。
        software = (
            self.db.query(SoftwareProduct).filter(SoftwareProduct.id == software_id).with_for_update().first()
        )
        if not software:
            raise AppError("软件不存在，可能已被删除", code="not_found", status_code=404)
        owned = _owned_versions()
        version_ids = select(owned.c.row_id).where(owned.c.software_id == software_id)
        self.db.execute(select(_versions.c.id).where(_versions.c.id.in_(version_ids)).with_for_update())

        usage = self.list_usage(software_id)[0]
        if usage["blockers"]:
            detail = "、".join(f"{b['label']} {b['count']} 条" for b in usage["blockers"])
            raise AppError(
                f"「{software.name}」下还有业务数据（{detail}），不能删除",
                code="software_in_use", status_code=409,
            )
        if self.db.query(func.count(SoftwareProduct.id)).scalar() <= 1:
            raise AppError("至少要保留一个软件", code="last_software", status_code=409)

        name = software.name
        ids = list(self.db.execute(version_ids).scalars())
        # 走 connection 而不是 session.execute：后者删除版本 / 软件会触发全库复测聚合重算
        # （retest_aggregate_events），而这里已确认没有任何需求和 Bug 受影响。
        conn = self.db.connection()
        try:
            conn.execute(delete(_logs).where(_logs.c.software_id == software_id))
            conn.execute(delete(_nodes).where(_nodes.c.software_id == software_id))
            for start in range(0, len(ids), 400):
                chunk = ids[start:start + 400]
                conn.execute(delete(_versions).where(_versions.c.id.in_(chunk), _versions.c.parent_id.is_not(None)))
            for start in range(0, len(ids), 400):
                conn.execute(delete(_versions).where(_versions.c.id.in_(ids[start:start + 400])))
            conn.execute(delete(_software).where(_software.c.id == software_id))
            self.db.expunge(software)
            # audit 会提交，删除与审计记录同一事务落库
            audit(
                self.db, action="software.delete", target_type="software",
                actor_id=actor.id, target_id=str(software_id),
                detail=f"{name}（大版本 {usage['major_count']}，子版本 {usage['minor_count']}）",
            )
        except IntegrityError as exc:
            self.db.rollback()
            logger.warning("delete software %s hit integrity error: %s", software_id, exc)
            raise AppError(
                f"「{name}」刚刚被其他数据引用，未删除，请刷新后重试",
                code="software_in_use", status_code=409,
            ) from exc
        self._notify(software_id, name, actor.id)
        return {
            "id": software_id,
            "name": name,
            "deleted_major": usage["major_count"],
            "deleted_minor": usage["minor_count"],
        }

    # ── 统计 ────────────────────────────────────────────────
    def _version_counts(self) -> dict[int, dict[VersionType, int]]:
        owned = _owned_versions()
        rows = self.db.execute(
            select(owned.c.software_id, _versions.c.version_type, func.count())
            .join(_versions, _versions.c.id == owned.c.row_id)
            .where(owned.c.software_id.is_not(None))
            .group_by(owned.c.software_id, _versions.c.version_type)
        )
        counts: dict[int, dict[VersionType, int]] = defaultdict(lambda: defaultdict(int))
        for software_id, version_type, count in rows:
            counts[software_id][version_type] = count
        return counts

    def _blockers(self) -> dict[int, list[dict[str, Any]]]:
        # 每张表：软件 id → 行主键 的若干查询，UNION 去重后计数（一条 Bug 的发现 / 修复版本可能都指向同一软件）
        queries: dict[Table, list] = defaultdict(list)
        for table, columns in _foreign_key_refs(_software).items():
            queries[table] += [select(col.label("software_id"), *table.primary_key.columns) for col in columns]

        owned = _owned_versions()
        version_refs = _foreign_key_refs(_versions)
        for table, column in _SOFT_VERSION_REFS:
            version_refs[table].append(table.c[column])
        for table, columns in version_refs.items():
            queries[table] += [
                select(owned.c.software_id, *table.primary_key.columns).join(owned, col == owned.c.row_id)
                for col in columns
            ]

        # 图谱根节点在首次打开时自动生成，空的不算数据；分支（含回收站）或写了备注的根节点算
        queries[_nodes].append(
            select(_nodes.c.software_id, _nodes.c.id).where(
                or_(_nodes.c.is_root.is_(False), and_(_nodes.c.note_html.is_not(None), _nodes.c.note_html != ""))
            )
        )
        for table, columns in _foreign_key_refs(_nodes).items():
            queries[table] += [
                select(_nodes.c.software_id, *table.primary_key.columns).join(_nodes, col == _nodes.c.id)
                for col in columns
            ]

        result: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for table in sorted(queries, key=lambda t: (_LABEL_ORDER.get(t.name, len(_LABEL_ORDER)), t.name)):
            hits = union(*queries[table]).subquery()
            rows = self.db.execute(
                select(hits.c.software_id, func.count())
                .where(hits.c.software_id.is_not(None))
                .group_by(hits.c.software_id)
            )
            for software_id, count in rows:
                result[software_id].append({
                    "table": table.name,
                    "label": _TABLE_LABELS.get(table.name, table.name),
                    "count": count,
                })
        return result

    @staticmethod
    def _notify(software_id: int, name: str, actor_id: int) -> None:
        """通知在线页面刷新软件下拉框；正停在该软件上的页面会切到其他软件。失败只记日志。"""
        try:
            from app.services.sse_service import sse_publish
            sse_publish(
                "softwares_changed",
                {"software_id": software_id, "name": name, "reason": "deleted", "actor_id": actor_id},
                channels=["global"],
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("publish softwares_changed failed: %s", exc)
