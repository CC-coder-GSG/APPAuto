"""我的工作台全局搜索（2026-12-24）：跨全部软件、全部大版本找需求 / Bug / 任务 / 用例，只读本地库。

五个工作台共用。每条需求带上「能在哪个工作台打开」的标记，判定口径与各工作台的列表查询一致。
"""
from __future__ import annotations

import re

from sqlalchemy import and_, case, exists, false, or_
from sqlalchemy.orm import Session, joinedload

from app.models import BugTracking, Requirement, SoftwareProduct, User, Version, VersionType, ZentaoTaskMirror, ZentaoTestCaseMirror
from app.services.requirement_owner_service import owned_clause
from app.services.workbench_service import my_requirement_clause

LIMIT = 30
# 复制过来的编号常带前缀：b#33811 / Bug 33811 / r#7561 / 需求7561 / 任务 21311 / u#23449 / #7561。
# 与前端 components/workbench-search.js 的 NUMBER_RE 保持一致。
_NUMBER = re.compile(
    r"(?:(?P<bugs>b(?:ug)?)|(?P<requirements>r|s|req|story|需求)|(?P<tasks>t|task|任务)|(?P<cases>u|c|case|用例))?"
    r"\s*[#＃]?\s*(?P<id>\d+)", re.IGNORECASE)
KINDS = ("requirements", "bugs", "tasks", "cases")


def _contains(column, term: str):
    return column.icontains(term, autoescape=True)


class WorkbenchSearchService:
    def __init__(self, db: Session):
        self.db = db

    def search(self, *, current_user: User, query: str, software_id: int | None = None) -> dict:
        text = (query or "").strip()
        out = {kind: {"total": 0, "items": []} for kind in KINDS}
        if text:
            self.user, self.software_id = current_user, software_id
            m = _NUMBER.fullmatch(text)
            self.number = m["id"] if m else ""
            self.value = int(self.number) if m and int(self.number) < 2**31 else -1
            self.terms = text.split()
            only = next((kind for kind in KINDS if m and m[kind]), None)
            self.prefixed = only is not None
            self.software_names = dict(self.db.query(SoftwareProduct.id, SoftwareProduct.name).all())
            for kind in (only,) if only else KINDS:
                out[kind] = getattr(self, f"_{kind}")()
        return {**out, "limit": LIMIT}

    # ── 匹配与排序 ───────────────────────────────────────────
    def _match(self, title, code, exact):
        """(过滤条件, 排序档位)：编号完全一致 → 编号包含 → 标题命中。"""
        by_title = false() if self.prefixed else and_(*[_contains(title, t) for t in self.terms])
        if not self.number:
            return by_title, case((by_title, 2), else_=3)
        by_code = _contains(code, self.number)
        return or_(exact, by_code, by_title), case((exact, 0), (by_code, 1), else_=2)

    @staticmethod
    def _page(base, rows) -> int:
        return base.count() if len(rows) == LIMIT else len(rows)

    def _in_software(self, execution_column):
        """任务 / 用例只有禅道执行编号，经大版本折算到软件，仅用于排序。"""
        return exists().where(Version.zentao_execution_id == execution_column, Version.software_id == self.software_id)

    # ── 各类结果 ─────────────────────────────────────────────
    def _requirements(self) -> dict:
        exact = or_(Requirement.zentao_story_id == self.value, Requirement.zentao_task_id == self.value)
        where, tier = self._match(Requirement.title, Requirement.zentao_req_id, exact)
        base = self._requirement_query().filter(where)
        rows = base.order_by(
            tier, case((Version.software_id == self.software_id, 0), else_=1),
            case((self._mine(), 0), else_=1), Requirement.id.desc(),
        ).limit(LIMIT).all()
        return {"total": self._page(base, rows), "items": [self._requirement(*row) for row in rows]}

    def _bugs(self) -> dict:
        exact = or_(BugTracking.zentao_bug_id == self.number, BugTracking.bug_id == f"b#{self.number}")
        where, tier = self._match(BugTracking.zentao_bug_title, BugTracking.bug_id, exact)
        base = self.db.query(BugTracking).join(Version, Version.id == BugTracking.major_version_id).filter(where)
        rows = base.options(joinedload(BugTracking.major_version)).order_by(
            tier, case((BugTracking.zentao_deleted.is_(True), 1), else_=0),
            case((Version.software_id == self.software_id, 0), else_=1), BugTracking.id.desc(),
        ).limit(LIMIT).all()
        linked = self._linked([(b.id, b.requirement_id, None, b.zentao_story_id, b.major_version_id) for b in rows])
        return {"total": self._page(base, rows), "items": [{
            "id": b.id,
            "bug_id": b.bug_id,
            "zentao_id": re.sub(r"\D", "", b.zentao_bug_id or b.bug_id or ""),
            "title": b.zentao_bug_title or "",
            "status": (b.zentao_live_status or "").lower() or ("closed" if b.closed else ""),
            "deleted": bool(b.zentao_deleted),
            "assigned_to": b.zentao_assigned_to_name or "",
            **self._version(b.major_version),
            "requirement": linked.get(b.id),
        } for b in rows]}

    def _tasks(self) -> dict:
        task = ZentaoTaskMirror
        if self.number:
            # 编号是整数主键，没有可做包含匹配的文本列
            where, tier = or_(task.task_id == self.value, false() if self.prefixed else _contains(task.name, self.number)), case((task.task_id == self.value, 0), else_=2)
        else:
            where, tier = self._match(task.name, None, false())
        base = self.db.query(task).filter(where)
        mine = task.assignee_user_id == self.user.id  # 与任务工作台列表同口径
        rows = base.order_by(
            tier, case((mine, 0), else_=1), case((self._in_software(task.execution_id), 0), else_=1), task.task_id.desc(),
        ).limit(LIMIT).all()
        versions = self._execution_versions({t.execution_id for t in rows})
        linked = self._linked([(t.task_id, None, t.task_id, t.story, getattr(versions.get(t.execution_id), "id", None)) for t in rows])
        return {"total": self._page(base, rows), "items": [{
            "id": t.task_id,
            "title": t.name,
            "status": (t.status or "").lower(),
            "assigned_to": t.assigned_to_realname or t.assigned_to or "",
            "mine": t.assignee_user_id == self.user.id,
            **self._version(versions.get(t.execution_id), t.execution_name_cache),
            "requirement": linked.get(t.task_id),
        } for t in rows]}

    def _cases(self) -> dict:
        tc = ZentaoTestCaseMirror
        where, tier = self._match(tc.title, tc.zentao_case_id, tc.zentao_case_numeric_id == self.value)
        base = self.db.query(tc).filter(tc.deleted.is_(False), where)
        rows = base.order_by(
            tier, case((self._in_software(tc.zentao_execution_id), 0), else_=1), tc.zentao_case_numeric_id.desc(),
        ).limit(LIMIT).all()
        versions = self._execution_versions({c.zentao_execution_id for c in rows if c.zentao_execution_id})
        linked = self._linked([(c.id, None, None, c.zentao_story_id, getattr(versions.get(c.zentao_execution_id), "id", None)) for c in rows])
        items = []
        for c in rows:
            req = linked.get(c.id)
            version = self._version(versions.get(c.zentao_execution_id))
            if req and not version["major_version_id"]:  # 用例多数不挂执行，按所属需求显示版本
                version = {k: req[k] for k in version}
            items.append({"id": c.id, "case_id": c.zentao_case_id, "zentao_id": c.zentao_case_numeric_id,
                          "title": c.title or "", **version, "requirement": req})
        return {"total": self._page(base, rows), "items": items}

    # ── 需求与版本 ───────────────────────────────────────────
    def _mine(self):
        return or_(Version.final_test_enabled.is_(True), my_requirement_clause(self.db, self.user))

    def _requirement_query(self):
        return self.db.query(
            Requirement, self._mine(),
            # 复测工作台：别人负责且已测完；最终测试阶段暂停复测
            and_(Requirement.test_completed.is_(True), Requirement.owner_id.isnot(None),
                 ~owned_clause(self.user.id), Version.final_test_enabled.isnot(True)),
        ).join(Version, Version.id == Requirement.major_version_id).options(
            joinedload(Requirement.major_version), joinedload(Requirement.owner))

    def _linked(self, keys: list[tuple]) -> dict:
        """所属需求。keys: (自身 id, 本地需求 id, 禅道任务 id, 禅道需求 id, 大版本 id)。

        直接关联优先，其次同一禅道需求（同大版本 → 我工作台里的 → 最新的）。
        """
        req_ids, task_ids, story_ids = ({k[i] for k in keys if k[i]} for i in (1, 2, 3))
        if not (req_ids or task_ids or story_ids):
            return {}
        rows = self._requirement_query().filter(or_(
            Requirement.id.in_(req_ids), Requirement.zentao_task_id.in_(task_ids), Requirement.zentao_story_id.in_(story_ids))).all()
        out = {}
        for own_id, req_id, task_id, story_id, major_id in keys:
            hits = []
            for row in rows:
                r = row[0]
                direct = r.id == req_id or bool(task_id and r.zentao_task_id == task_id)
                if direct or (story_id and r.zentao_story_id == story_id):
                    hits.append(((direct, r.major_version_id == major_id, bool(row[1]), r.id), row))
            if hits:
                out[own_id] = self._requirement(*max(hits, key=lambda h: h[0])[1])
        return out

    def _execution_versions(self, execution_ids: set[int]) -> dict[int, Version]:
        rows = self.db.query(Version).filter(
            Version.version_type == VersionType.MAJOR, Version.zentao_execution_id.in_(execution_ids)).all() if execution_ids else []
        return {v.zentao_execution_id: v for v in rows}

    def _version(self, version: Version | None, fallback_name: str | None = "") -> dict:
        return {
            "major_version_id": version.id if version else None,
            "major_version_name": version.version_no if version else (fallback_name or ""),
            "software_id": version.software_id if version else None,
            "software_name": self.software_names.get(version.software_id, "") if version else "",
        }

    def _requirement(self, r: Requirement, in_workbench, can_retest) -> dict:
        return {
            "id": r.id,
            "req_id": r.zentao_req_id,
            "zentao_id": r.zentao_story_id or int(re.sub(r"\D", "", r.zentao_req_id or "") or 0),
            "title": r.title,
            "owner_name": r.owner.shown_name if r.owner else "",
            "test_completed": bool(r.test_completed),
            "in_workbench": bool(in_workbench),  # 能否在当前用户的需求工作台里打开
            "can_retest": bool(can_retest),      # 能否在当前用户的复测工作台里打开
            **self._version(r.major_version),
        }
