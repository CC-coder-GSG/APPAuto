from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.core.exceptions import PermissionDenied, ValidationFailed
from app.models import (
    BugTracking,
    FeatureTreeAssignment,
    FeatureTreeBugLink,
    FeatureTreeCaseLink,
    FeatureTreeLog,
    FeatureTreeMark,
    FeatureTreeNode,
    SoftwareProduct,
    User,
    Version,
    ZentaoTestCaseMirror,
)
from app.models.enums import VersionType
from app.services.sse_service import sse_publish
from app.utils.time_utils import local_now

_TAG_RE = re.compile(r"<[^>]+>")
_MEDIA_RE = re.compile(r"<(img|video|svg|iframe|audio)\b", re.IGNORECASE)

MARK_RESULTS = ("pass", "issue")
LOG_ACTIONS = {
    "create": "新建分支", "rename": "重命名", "note": "修改备注", "copy": "复制分支",
    "delete": "删除到回收站", "restore": "从回收站恢复", "purge": "彻底删除",
    "assign": "指派负责人", "claim": "领用分支", "release": "取消负责", "unassign": "清除负责人",
    "link_case": "关联用例", "unlink_case": "解除用例", "link_bug": "关联 Bug", "unlink_bug": "解除 Bug",
}


def html_has_content(html: Optional[str]) -> bool:
    """富文本是否有实际内容：含图片/媒体，或剥离标签后仍有可见文字。
    contenteditable 清空后常残留 <br>/<div><br></div>/&nbsp;，需据此判空。"""
    if not html:
        return False
    if _MEDIA_RE.search(html):
        return True
    text = _TAG_RE.sub("", html).replace("&nbsp;", "").replace(" ", "")
    return bool(text.strip())


# 测试人配色板：按 user_id 取模确定性配色，保证"每人不同颜色"且全局稳定，
# 前端 weave 图例用同一组色值（见 frontend/js/tabs/feature-tree.js）。
MARK_PALETTE = [
    "#5b8cff", "#8b5cf6", "#d946a0", "#f59e0b", "#10b981", "#0ea5e9",
    "#ef4444", "#14b8a6", "#a855f7", "#f97316", "#22c55e", "#ec4899",
]


def user_color(user_id: int) -> str:
    return MARK_PALETTE[(user_id or 0) % len(MARK_PALETTE)]


def _is_admin(user: Optional[User]) -> bool:
    return bool(user) and getattr(user.role, "value", user.role) == "admin"


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


class FeatureTreeService:
    """功能图谱 / 全量测试树状图。

    2026-11-30 全量测试升级：
      - 删除改为进回收站（整棵子树），可恢复；管理员才能彻底删除；结构改动写修改记录
      - 测试标记带结果（通过 / 有问题），可关联禅道 Bug
      - 分支分工（指派 / 领用），下级沿用最近上级的负责人
      - 对比版本：同一软件其它最终测试大版本的标记（get_tree 的 compare_version_id）
    覆盖率 / 进度 / 只看未测在前端按返回的树计算（叶子有任一人标记即算覆盖）。
    """

    def __init__(self, db: Session):
        self.db = db

    # ── 读取 ────────────────────────────────────────────────
    def get_tree(self, software_id: int, version_id: Optional[int] = None,
                 compare_version_id: Optional[int] = None,
                 current_user: Optional[User] = None) -> dict[str, Any]:
        software = self.db.query(SoftwareProduct).filter(SoftwareProduct.id == software_id).first()
        if not software:
            raise ValidationFailed("软件不存在")

        root = self._ensure_root(software)
        nodes = self._alive_nodes(software_id)
        node_ids = [n.id for n in nodes]

        marks_by_node = self._marks_by_node(node_ids, version_id) if version_id else {}
        ref_by_node = (self._marks_by_node(node_ids, compare_version_id)
                       if compare_version_id and compare_version_id != version_id else {})
        assign_by_node = self._assignments_by_node(node_ids, version_id) if version_id else {}
        bugs_by_node = self._bugs_by_node(node_ids, version_id) if version_id else {}
        cases_by_node = self._cases_by_node(node_ids)

        by_id = {}
        for n in nodes:
            row = self._serialize(n, marks_by_node.get(n.id, []), cases_by_node.get(n.id, []))
            if version_id:
                row["assignee"] = assign_by_node.get(n.id)
                row["bugs"] = bugs_by_node.get(n.id, [])
            if ref_by_node:
                row["ref_marks"] = ref_by_node.get(n.id, [])
            by_id[n.id] = row
        for n in nodes:
            if n.parent_id and n.parent_id in by_id:
                by_id[n.parent_id]["children"].append(by_id[n.id])

        return {
            "software_id": software_id,
            "software_name": software.name,
            "version_id": version_id,
            "compare_version_id": compare_version_id if ref_by_node or compare_version_id else None,
            "compare_options": self._compare_options(software_id, version_id) if version_id else [],
            "trash_count": self._trash_query(software_id).count(),
            "is_admin": _is_admin(current_user),
            "tree": by_id.get(root.id),
        }

    def _alive_nodes(self, software_id: int) -> list[FeatureTreeNode]:
        return (
            self.db.query(FeatureTreeNode)
            .filter(FeatureTreeNode.software_id == software_id, FeatureTreeNode.deleted_at.is_(None))
            .order_by(FeatureTreeNode.sort_order, FeatureTreeNode.id)
            .all()
        )

    def _user_names(self, user_ids: set[int]) -> dict[int, str]:
        if not user_ids:
            return {}
        return {u.id: (u.display_name or u.username) for u in self.db.query(User).filter(User.id.in_(user_ids)).all()}

    def _marks_by_node(self, node_ids: list[int], version_id: int) -> dict[int, list[dict[str, Any]]]:
        if not node_ids:
            return {}
        rows = (
            self.db.query(FeatureTreeMark)
            .filter(FeatureTreeMark.version_id == version_id, FeatureTreeMark.node_id.in_(node_ids))
            .order_by(FeatureTreeMark.id)
            .all()
        )
        names = self._user_names({m.user_id for m in rows})
        out: dict[int, list[dict[str, Any]]] = {}
        for m in rows:
            out.setdefault(m.node_id, []).append({
                "user_id": m.user_id,
                "display_name": names.get(m.user_id, f"#{m.user_id}"),
                "color": user_color(m.user_id),
                "comment_html": m.comment_html or "",
                "is_auto": bool(m.is_auto),
                "result": None if m.is_auto else (m.result or "pass"),
                "updated_at": _iso(m.updated_at),
            })
        return out

    def _assignments_by_node(self, node_ids: list[int], version_id: int) -> dict[int, dict[str, Any]]:
        if not node_ids:
            return {}
        rows = (
            self.db.query(FeatureTreeAssignment)
            .filter(FeatureTreeAssignment.version_id == version_id, FeatureTreeAssignment.node_id.in_(node_ids))
            .all()
        )
        names = self._user_names({a.user_id for a in rows})
        return {a.node_id: {"user_id": a.user_id, "display_name": names.get(a.user_id, f"#{a.user_id}"),
                            "color": user_color(a.user_id)} for a in rows}

    def _bugs_by_node(self, node_ids: list[int], version_id: int) -> dict[int, list[dict[str, Any]]]:
        if not node_ids:
            return {}
        links = (
            self.db.query(FeatureTreeBugLink)
            .filter(FeatureTreeBugLink.version_id == version_id, FeatureTreeBugLink.node_id.in_(node_ids))
            .order_by(FeatureTreeBugLink.id)
            .all()
        )
        if not links:
            return {}
        rows = (self.db.query(BugTracking)
                .filter(BugTracking.zentao_bug_id.in_({str(l.zentao_bug_id) for l in links})).all())
        info: dict[str, BugTracking] = {}
        for r in rows:
            info.setdefault(str(r.zentao_bug_id), r)
        out: dict[int, list[dict[str, Any]]] = {}
        for l in links:
            bt = info.get(str(l.zentao_bug_id))
            status = (bt.zentao_live_status or "").lower() if bt else ""
            out.setdefault(l.node_id, []).append({
                "zentao_bug_id": l.zentao_bug_id,
                "title": (bt.zentao_bug_title or "") if bt else "",
                "status": status,
                "closed": bool(bt and (status == "closed" or bt.closed)),
                "deleted": bool(bt and bt.zentao_deleted),
                "url": (bt.zentao_bug_url or "") if bt else "",
            })
        return out

    def _compare_options(self, software_id: int, version_id: Optional[int]) -> list[dict[str, Any]]:
        """可选的对比版本：同一软件、在功能树上有过测试标记的其它大版本（新的在前）。"""
        node_ids = [r[0] for r in self.db.query(FeatureTreeNode.id).filter(FeatureTreeNode.software_id == software_id).all()]
        if not node_ids:
            return []
        rows = (
            self.db.query(FeatureTreeMark.version_id)
            .filter(FeatureTreeMark.node_id.in_(node_ids), FeatureTreeMark.is_auto.is_(False))
            .all()
        )
        counts: dict[int, int] = {}
        for (vid,) in rows:
            if vid != version_id:
                counts[vid] = counts.get(vid, 0) + 1
        if not counts:
            return []
        versions = {v.id: v for v in self.db.query(Version).filter(Version.id.in_(list(counts))).all()}
        return [
            {"id": vid, "version_no": versions[vid].version_no if vid in versions else f"版本{vid}", "marks": n}
            for vid, n in sorted(counts.items(), key=lambda x: -x[0])
            if vid not in versions or versions[vid].version_type == VersionType.MAJOR
        ]

    def _serialize(self, n: FeatureTreeNode, marks: list[dict[str, Any]],
                   cases: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "id": n.id,
            "parent_id": n.parent_id,
            "name": n.name,
            "is_root": n.is_root,
            "note_html": n.note_html if html_has_content(n.note_html) else "",
            "has_note": html_has_content(n.note_html),
            "note_updated_at": _iso(n.note_updated_at),
            "marks": marks,
            "cases": cases,
            "children": [],
        }

    def _cases_by_node(self, node_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
        """批量取出各节点的关联用例（联镜像表补标题/状态/链接），一次查询。"""
        if not node_ids:
            return {}
        rows = (
            self.db.query(FeatureTreeCaseLink, ZentaoTestCaseMirror)
            .outerjoin(
                ZentaoTestCaseMirror,
                ZentaoTestCaseMirror.zentao_case_numeric_id == FeatureTreeCaseLink.zentao_case_numeric_id,
            )
            .filter(FeatureTreeCaseLink.node_id.in_(node_ids))
            .order_by(FeatureTreeCaseLink.id)
            .all()
        )
        out: dict[int, list[dict[str, Any]]] = {}
        for link, mirror in rows:
            out.setdefault(link.node_id, []).append(self._serialize_case(link, mirror))
        return out

    @staticmethod
    def _serialize_case(link: FeatureTreeCaseLink,
                        mirror: Optional[ZentaoTestCaseMirror]) -> dict[str, Any]:
        return {
            "case_numeric_id": link.zentao_case_numeric_id,
            "case_id": mirror.zentao_case_id if mirror else str(link.zentao_case_numeric_id),
            "title": (mirror.title or "") if mirror else "（用例已不在镜像库）",
            "status": (mirror.status or "") if mirror else "",
            "url": (mirror.zentao_case_url or "") if mirror else "",
            "deleted": bool(mirror.deleted) if mirror else True,
        }

    # ── 关联用例 ────────────────────────────────────────────
    def search_cases(self, software_id: int, keyword: str, limit: int = 15) -> list[dict[str, Any]]:
        """在该软件的禅道用例镜像里按 编号/标题 模糊搜索，供关联选择。"""
        from app.services.zentao_testcase_service import ZentaoTestCaseService

        data = ZentaoTestCaseService(self.db).list_cases(
            software_id=software_id, keyword=keyword, page=1, page_size=limit,
        )
        return [
            {
                "case_numeric_id": item.get("zentao_case_numeric_id"),
                "case_id": item.get("zentao_case_id"),
                "title": item.get("title") or "",
                "status": item.get("status") or "",
                "url": item.get("zentao_case_url") or "",
            }
            for item in data.get("items", [])
        ]

    def link_case(self, node_id: int, case_numeric_id: int, user: User) -> dict[str, Any]:
        node = self._get_node(node_id)
        mirror = (
            self.db.query(ZentaoTestCaseMirror)
            .filter(ZentaoTestCaseMirror.zentao_case_numeric_id == case_numeric_id)
            .first()
        )
        if not mirror:
            raise ValidationFailed("用例不存在（镜像库中未找到）")
        existing = (
            self.db.query(FeatureTreeCaseLink)
            .filter(
                FeatureTreeCaseLink.node_id == node_id,
                FeatureTreeCaseLink.zentao_case_numeric_id == case_numeric_id,
            )
            .first()
        )
        if existing:
            raise ValidationFailed("该用例已关联到此节点")
        link = FeatureTreeCaseLink(
            node_id=node_id, zentao_case_numeric_id=case_numeric_id, created_by=user.id,
        )
        self.db.add(link)
        self._log(node, "link_case", user, f"{mirror.zentao_case_id} {mirror.title or ''}")
        self.db.commit()
        self._notify(node.software_id)
        return self._serialize_case(link, mirror)

    def unlink_case(self, node_id: int, case_numeric_id: int, user: Optional[User] = None) -> dict[str, Any]:
        node = self._get_node(node_id, alive=False)
        deleted = (
            self.db.query(FeatureTreeCaseLink)
            .filter(
                FeatureTreeCaseLink.node_id == node_id,
                FeatureTreeCaseLink.zentao_case_numeric_id == case_numeric_id,
            )
            .delete()
        )
        if deleted:
            self._log(node, "unlink_case", user, str(case_numeric_id))
        self.db.commit()
        if deleted:
            self._notify(node.software_id)
        return {"node_id": node_id, "case_numeric_id": case_numeric_id, "deleted": bool(deleted)}

    def _ensure_root(self, software: SoftwareProduct) -> FeatureTreeNode:
        root = (
            self.db.query(FeatureTreeNode)
            .filter(FeatureTreeNode.software_id == software.id, FeatureTreeNode.is_root.is_(True))
            .first()
        )
        if root:
            return root
        root = FeatureTreeNode(
            software_id=software.id, parent_id=None, name=software.name, is_root=True,
        )
        self.db.add(root)
        self.db.commit()
        self.db.refresh(root)
        return root

    def _get_node(self, node_id: int, *, alive: bool = True) -> FeatureTreeNode:
        node = self.db.query(FeatureTreeNode).filter(FeatureTreeNode.id == node_id).first()
        if not node:
            raise ValidationFailed("节点不存在")
        if alive and node.deleted_at is not None:
            raise ValidationFailed("该分支已在回收站，请先恢复")
        return node

    # ── 写入 ────────────────────────────────────────────────
    def create_node(self, software_id: int, parent_id: int, name: str, user: User) -> dict[str, Any]:
        name = (name or "").strip()
        if not name:
            raise ValidationFailed("分支名称不能为空")
        parent = self._get_node(parent_id)
        if parent.software_id != software_id:
            raise ValidationFailed("父节点不属于该软件")
        max_order = (
            self.db.query(FeatureTreeNode.sort_order)
            .filter(FeatureTreeNode.parent_id == parent_id)
            .order_by(FeatureTreeNode.sort_order.desc())
            .first()
        )
        node = FeatureTreeNode(
            software_id=software_id, parent_id=parent_id, name=name,
            is_root=False, sort_order=((max_order[0] + 1) if max_order else 0),
            created_by=user.id,
        )
        self.db.add(node)
        self.db.flush()
        # 新增的子分支默认未标记 → 让原本"已全标自动汇总"的父链标记失效
        for v, u in self._marks_vu([parent_id]):
            self._propagate_auto(parent_id, v, u)
        self._log(node, "create", user)
        self.db.commit()
        self.db.refresh(node)
        self._notify(software_id)
        return {"id": node.id, "name": node.name, "parent_id": node.parent_id}

    def copy_subtree(self, source_id: int, target_id: int, user: User) -> dict[str, Any]:
        """把 source 节点及其所有子分支，深拷贝接到 target 节点下。

        只复制「节点结构 + 名称 + 功能备注（note_html）」，不复制任何测试标记
        （FeatureTreeMark）——复制出来的子树一律为"未测"。常用于"多个完全一样
        的功能"，复制一份再微调，省去逐个手建分支。回收站里的子分支不复制。
        """
        source = self._get_node(source_id)
        target = self._get_node(target_id)
        if source.is_root:
            raise ValidationFailed("根节点不可复制")
        if source.software_id != target.software_id:
            raise ValidationFailed("只能在同一软件的功能图谱内复制")
        if target_id == source_id:
            raise ValidationFailed("不能把节点复制到它自身")
        if target_id in self._descendant_ids(source_id):
            raise ValidationFailed("不能把节点复制到它自己的子分支下")

        max_order = (
            self.db.query(FeatureTreeNode.sort_order)
            .filter(FeatureTreeNode.parent_id == target_id)
            .order_by(FeatureTreeNode.sort_order.desc())
            .first()
        )
        clone = self._clone_node_recursive(
            source, target_id, target.software_id, user.id,
            sort_order=((max_order[0] + 1) if max_order else 0),
        )
        self.db.flush()
        # target 下新接入了一整棵"未测"子树 → 其原有"子分支全标自动汇总"的标记需失效
        for v, u in self._marks_vu([target_id]):
            self._propagate_auto(target_id, v, u)
        self._log(clone, "copy", user, f"复制自「{self._path(source)}」")
        self.db.commit()
        self.db.refresh(clone)
        self._notify(target.software_id)
        return {"new_node_id": clone.id, "source_id": source_id, "target_id": target_id}

    def _descendant_ids(self, node_id: int, *, alive: bool = True) -> set[int]:
        """返回 node_id 的所有后代节点 id（不含自身）。"""
        ids: set[int] = set()
        stack = [node_id]
        while stack:
            for child in self._children(stack.pop(), alive=alive):
                if child.id not in ids:
                    ids.add(child.id)
                    stack.append(child.id)
        return ids

    def _clone_node_recursive(self, src: FeatureTreeNode, new_parent_id: int,
                              software_id: int, user_id: int, sort_order: int) -> FeatureTreeNode:
        has_note = html_has_content(src.note_html)
        clone = FeatureTreeNode(
            software_id=software_id, parent_id=new_parent_id, name=src.name,
            is_root=False, sort_order=sort_order,
            note_html=src.note_html if has_note else None,
            note_updated_by=user_id if has_note else None,
            note_updated_at=local_now() if has_note else None,
            created_by=user_id,
        )
        self.db.add(clone)
        self.db.flush()
        children = (
            self.db.query(FeatureTreeNode)
            .filter(FeatureTreeNode.parent_id == src.id, FeatureTreeNode.deleted_at.is_(None))
            .order_by(FeatureTreeNode.sort_order, FeatureTreeNode.id)
            .all()
        )
        for i, child in enumerate(children):
            self._clone_node_recursive(child, clone.id, software_id, user_id, i)
        return clone

    def update_node(self, node_id: int, user: User, *, name: Optional[str] = None,
                    note_html: Optional[str] = None) -> dict[str, Any]:
        node = self._get_node(node_id)
        if name is not None:
            name = name.strip()
            if not name:
                raise ValidationFailed("名称不能为空")
            if name != node.name:
                self._log(node, "rename", user, f"「{node.name}」→「{name}」")
            node.name = name
        if note_html is not None:
            # 空备注（仅残留 <br>/&nbsp; 等）规整为真正空串，避免显示空图标/空预览
            node.note_html = note_html if html_has_content(note_html) else ""
            node.note_updated_by = user.id
            node.note_updated_at = local_now()
            self._log(node, "note", user, "清空备注" if not node.note_html else None)
        self.db.commit()
        self._notify(node.software_id)
        return {"id": node.id}

    # ── 删除 / 回收站 ────────────────────────────────────────
    def delete_node(self, node_id: int, user: Optional[User] = None) -> dict[str, Any]:
        """删除分支 = 整棵子树进回收站（标记、关联用例、分工、Bug 关联都保留，恢复后原样回来）。"""
        node = self._get_node(node_id)
        if node.is_root:
            raise ValidationFailed("根节点不可删除")
        now = local_now()
        batch = [node] + [self.db.get(FeatureTreeNode, i) for i in self._descendant_ids(node_id)]
        for n in batch:
            n.deleted_at, n.deleted_by, n.deleted_root_id = now, (user.id if user else None), node.id
        self.db.flush()
        # 子树消失后父链可能"变全标"（少了未标的子）或"残留失效自动标记"，重算
        parent_id = node.parent_id
        if parent_id is not None:
            remaining = [c.id for c in self._children(parent_id)]
            for v, u in self._marks_vu(remaining + [parent_id]):
                self._propagate_auto(parent_id, v, u)
        self._log(node, "delete", user, f"连同 {len(batch) - 1} 个子分支" if len(batch) > 1 else None)
        self.db.commit()
        self._notify(node.software_id)
        return {"deleted": node_id, "count": len(batch)}

    def _trash_query(self, software_id: int):
        return (self.db.query(FeatureTreeNode)
                .filter(FeatureTreeNode.software_id == software_id, FeatureTreeNode.deleted_at.isnot(None),
                        FeatureTreeNode.deleted_root_id == FeatureTreeNode.id))

    def list_trash(self, software_id: int) -> list[dict[str, Any]]:
        tops = self._trash_query(software_id).order_by(FeatureTreeNode.deleted_at.desc()).all()
        if not tops:
            return []
        names = self._user_names({t.deleted_by for t in tops if t.deleted_by})
        out = []
        for t in tops:
            batch_ids = [r[0] for r in self.db.query(FeatureTreeNode.id)
                         .filter(FeatureTreeNode.deleted_root_id == t.id).all()]
            parent = self.db.get(FeatureTreeNode, t.parent_id) if t.parent_id else None
            out.append({
                "id": t.id, "name": t.name, "path": self._path(t),
                "deleted_at": _iso(t.deleted_at), "deleted_by": names.get(t.deleted_by) if t.deleted_by else None,
                "children": len(batch_ids) - 1,
                "marks": self.db.query(FeatureTreeMark).filter(FeatureTreeMark.node_id.in_(batch_ids),
                                                               FeatureTreeMark.is_auto.is_(False)).count(),
                "restorable": bool(parent is not None and parent.deleted_at is None),
            })
        return out

    def restore_node(self, node_id: int, user: User) -> dict[str, Any]:
        node = self._get_node(node_id, alive=False)
        if node.deleted_at is None:
            raise ValidationFailed("该分支不在回收站")
        if node.deleted_root_id != node.id:
            raise ValidationFailed("这是被一起删除的子分支，请恢复它所在的上级分支")
        parent = self.db.get(FeatureTreeNode, node.parent_id) if node.parent_id else None
        if parent is None or parent.deleted_at is not None:
            raise ValidationFailed("上级分支也在回收站，请先恢复上级分支")
        batch = self.db.query(FeatureTreeNode).filter(FeatureTreeNode.deleted_root_id == node.id).all()
        for n in batch:
            n.deleted_at, n.deleted_by, n.deleted_root_id = None, None, None
        self.db.flush()
        # 恢复回来的子树带着原来的标记：父链的自动汇总按现状重算
        for v, u in self._marks_vu([n.id for n in batch] + [parent.id]):
            self._propagate_auto(node.id, v, u)
        self._log(node, "restore", user, f"连同 {len(batch) - 1} 个子分支" if len(batch) > 1 else None)
        self.db.commit()
        self._notify(node.software_id)
        return {"restored": node.id, "count": len(batch)}

    def purge_node(self, node_id: int, user: User) -> dict[str, Any]:
        """彻底删除（不可恢复）：仅管理员，且只能删回收站里的分支。"""
        if not _is_admin(user):
            raise PermissionDenied("只有管理员可以彻底删除")
        node = self._get_node(node_id, alive=False)
        if node.deleted_at is None or node.deleted_root_id != node.id:
            raise ValidationFailed("只能彻底删除回收站里的分支")
        software_id, path = node.software_id, self._path(node)
        count = 1 + len(self._descendant_ids(node.id, alive=False))
        self.db.add(FeatureTreeLog(software_id=software_id, node_id=node.id, node_path=path[:500],
                                   action="purge", detail=f"共 {count} 个节点", user_id=user.id))
        self.db.delete(node)  # 子树、标记、用例 / Bug 关联、分工经 cascade 级联删除
        self.db.commit()
        self._notify(software_id)
        return {"purged": node_id, "count": count}

    # ── 测试标记 ────────────────────────────────────────────
    def set_mark(self, node_id: int, version_id: int, comment_html: Optional[str], user: User,
                 result: Optional[str] = None) -> dict[str, Any]:
        node = self._get_node(node_id)
        if not version_id:
            raise ValidationFailed("缺少最终测试版本")
        if self._children(node_id):
            raise ValidationFailed("含子分支的节点会在其所有子分支都标记后自动汇总，无法手动标记")
        result = result or "pass"
        if result not in MARK_RESULTS:
            raise ValidationFailed("测试结果只能是 通过 / 有问题")
        mark = self._mark_row(node_id, version_id, user.id)
        if mark:
            if mark.is_auto:
                # 理论上叶子不会有自动标记，防御性处理：转为手动
                mark.is_auto = False
            mark.comment_html = comment_html
            mark.result = result
            mark.updated_at = local_now()
        else:
            mark = FeatureTreeMark(
                node_id=node_id, version_id=version_id, user_id=user.id,
                comment_html=comment_html, is_auto=False, result=result,
            )
            self.db.add(mark)
        self.db.flush()
        self._propagate_auto(node_id, version_id, user.id)  # 向上汇总
        self.db.commit()
        self._notify(node.software_id)
        return {"node_id": node_id, "user_id": user.id, "color": user_color(user.id), "result": result}

    def delete_mark(self, node_id: int, version_id: int, user: User) -> dict[str, Any]:
        node = self._get_node(node_id)
        mark = self._mark_row(node_id, version_id, user.id)
        if mark:
            if mark.is_auto:
                raise ValidationFailed("该标记由子分支自动汇总产生，请取消对应子分支的标记")
            self.db.delete(mark)
            self.db.flush()
            self._propagate_auto(node_id, version_id, user.id)  # 取消后向上撤销自动汇总
            self.db.commit()
            self._notify(node.software_id)
        return {"node_id": node_id, "user_id": user.id}

    # ── 分工 ────────────────────────────────────────────────
    def assign(self, node_id: int, version_id: int, user_id: Optional[int], actor: User) -> dict[str, Any]:
        """管理员：指派 / 改派 / 清除任意分支；其他人：领用无人负责的分支、取消自己的负责。"""
        node = self._get_node(node_id)
        if not version_id:
            raise ValidationFailed("缺少最终测试版本")
        row = (self.db.query(FeatureTreeAssignment)
               .filter(FeatureTreeAssignment.node_id == node_id, FeatureTreeAssignment.version_id == version_id)
               .first())
        admin = _is_admin(actor)
        if user_id:
            target = self.db.get(User, user_id)
            if not target:
                raise ValidationFailed("用户不存在")
            if not admin:
                if user_id != actor.id:
                    raise PermissionDenied("只有管理员可以指派别人，你可以领用分支给自己")
                if row and row.user_id != actor.id:
                    raise PermissionDenied("该分支已有负责人，如需改派请联系管理员")
            if row:
                row.user_id, row.assigned_by = user_id, actor.id
            else:
                self.db.add(FeatureTreeAssignment(node_id=node_id, version_id=version_id,
                                                  user_id=user_id, assigned_by=actor.id))
            action = "claim" if user_id == actor.id and not admin else "assign"
            self._log(node, action, actor, None if action == "claim" else f"负责人：{target.display_name or target.username}")
        else:
            if not row:
                return {"node_id": node_id, "assignee": None}
            if not admin and row.user_id != actor.id:
                raise PermissionDenied("只能取消自己负责的分支")
            self.db.delete(row)
            self._log(node, "release" if row.user_id == actor.id else "unassign", actor)
        self.db.commit()
        self._notify(node.software_id)
        return {"node_id": node_id, "assignee": user_id}

    # ── Bug 关联 ────────────────────────────────────────────
    def link_bug(self, node_id: int, version_id: int, zentao_bug_id: int, user: User) -> dict[str, Any]:
        node = self._get_node(node_id)
        if not version_id or not zentao_bug_id or int(zentao_bug_id) <= 0:
            raise ValidationFailed("缺少最终测试版本或 Bug 编号")
        exists = (self.db.query(FeatureTreeBugLink)
                  .filter(FeatureTreeBugLink.node_id == node_id, FeatureTreeBugLink.version_id == version_id,
                          FeatureTreeBugLink.zentao_bug_id == int(zentao_bug_id)).first())
        if not exists:
            self.db.add(FeatureTreeBugLink(node_id=node_id, version_id=version_id,
                                           zentao_bug_id=int(zentao_bug_id), created_by=user.id))
            self._log(node, "link_bug", user, f"b#{int(zentao_bug_id)}")
            self.db.commit()
            self._notify(node.software_id)
        return {"node_id": node_id, "zentao_bug_id": int(zentao_bug_id), "linked": True}

    def unlink_bug(self, node_id: int, version_id: int, zentao_bug_id: int, user: User) -> dict[str, Any]:
        node = self._get_node(node_id, alive=False)
        deleted = (self.db.query(FeatureTreeBugLink)
                   .filter(FeatureTreeBugLink.node_id == node_id, FeatureTreeBugLink.version_id == version_id,
                           FeatureTreeBugLink.zentao_bug_id == int(zentao_bug_id)).delete())
        if deleted:
            self._log(node, "unlink_bug", user, f"b#{int(zentao_bug_id)}")
            self.db.commit()
            self._notify(node.software_id)
        return {"node_id": node_id, "zentao_bug_id": int(zentao_bug_id), "deleted": bool(deleted)}

    # ── 修改记录 ────────────────────────────────────────────
    def _path(self, node: FeatureTreeNode) -> str:
        names, cur, guard = [], node, 0
        while cur is not None and guard < 64:
            if not cur.is_root:
                names.append(cur.name)
            cur = self.db.get(FeatureTreeNode, cur.parent_id) if cur.parent_id else None
            guard += 1
        return " / ".join(reversed(names)) or node.name

    def _log(self, node: FeatureTreeNode, action: str, user: Optional[User], detail: Optional[str] = None) -> None:
        self.db.add(FeatureTreeLog(
            software_id=node.software_id, node_id=node.id, node_path=self._path(node)[:500],
            action=action, detail=(detail or None) and detail[:500], user_id=user.id if user else None,
        ))

    def list_logs(self, software_id: int, limit: int = 200) -> list[dict[str, Any]]:
        rows = (self.db.query(FeatureTreeLog).filter(FeatureTreeLog.software_id == software_id)
                .order_by(FeatureTreeLog.id.desc()).limit(max(1, min(limit, 500))).all())
        names = self._user_names({r.user_id for r in rows if r.user_id})
        return [{"id": r.id, "at": _iso(r.created_at), "user": names.get(r.user_id) if r.user_id else None,
                 "action": r.action, "action_label": LOG_ACTIONS.get(r.action, r.action),
                 "node_id": r.node_id, "path": r.node_path, "detail": r.detail} for r in rows]

    # ── 自动汇总（子节点全标 → 父节点自动标记，逐级向上）──────
    def _children(self, node_id: int, *, alive: bool = True) -> list[FeatureTreeNode]:
        q = self.db.query(FeatureTreeNode).filter(FeatureTreeNode.parent_id == node_id)
        if alive:
            q = q.filter(FeatureTreeNode.deleted_at.is_(None))
        return q.all()

    def _mark_row(self, node_id: int, version_id: int, user_id: int) -> Optional[FeatureTreeMark]:
        return (
            self.db.query(FeatureTreeMark)
            .filter(
                FeatureTreeMark.node_id == node_id,
                FeatureTreeMark.version_id == version_id,
                FeatureTreeMark.user_id == user_id,
            )
            .first()
        )

    def _has_mark(self, node_id: int, version_id: int, user_id: int) -> bool:
        return self._mark_row(node_id, version_id, user_id) is not None

    def _marks_vu(self, node_ids: list[int]) -> set[tuple[int, int]]:
        """收集给定节点上出现过的 (version_id, user_id) 组合，作为重算候选。"""
        if not node_ids:
            return set()
        rows = (
            self.db.query(FeatureTreeMark.version_id, FeatureTreeMark.user_id)
            .filter(FeatureTreeMark.node_id.in_(node_ids))
            .distinct()
            .all()
        )
        return {(r[0], r[1]) for r in rows}

    def _propagate_auto(self, start_node_id: int, version_id: int, user_id: int) -> None:
        """从 start_node 沿父链逐级评估某 (version,user) 的自动标记：
        - 有子节点且子节点全部已被该用户标记 → 该节点应有自动标记（缺则补）
        - 否则该节点不应有自动标记（有则撤；手动标记不动）
        """
        cur_id: Optional[int] = start_node_id
        while cur_id is not None:
            cur = self.db.query(FeatureTreeNode).filter(FeatureTreeNode.id == cur_id).first()
            if cur is None:
                break
            children = self._children(cur.id)
            should = bool(children) and all(self._has_mark(c.id, version_id, user_id) for c in children)
            row = self._mark_row(cur.id, version_id, user_id)
            if should and row is None:
                self.db.add(FeatureTreeMark(
                    node_id=cur.id, version_id=version_id, user_id=user_id, is_auto=True,
                ))
                self.db.flush()
            elif not should and row is not None and row.is_auto:
                self.db.delete(row)
                self.db.flush()
            cur_id = cur.parent_id

    def _notify(self, software_id: int) -> None:
        sse_publish("feature_tree_updated", {"software_id": software_id})


__all__ = ["FeatureTreeService", "user_color", "MARK_PALETTE", "MARK_RESULTS", "LOG_ACTIONS"]
