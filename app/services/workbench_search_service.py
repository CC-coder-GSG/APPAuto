"""需求工作台全局搜索（2026-12-24）：跨全部软件、全部大版本找需求和 Bug，只读本地库。"""
from __future__ import annotations

import re

from sqlalchemy import and_, case, false, or_
from sqlalchemy.orm import Session, joinedload

from app.models import BugTracking, Requirement, SoftwareProduct, User, Version
from app.services.workbench_service import my_requirement_clause

LIMIT = 30
# 复制过来的编号常带前缀：b#33811 / Bug 33811 / r#7561 / 需求7561 / #7561
_NUMBER = re.compile(r"(?:(?P<bug>b(?:ug)?)|(?P<story>r|s|req|story|需求))?\s*[#＃]?\s*(?P<id>\d+)", re.IGNORECASE)


def _contains(column, term: str):
    return column.icontains(term, autoescape=True)


class WorkbenchSearchService:
    def __init__(self, db: Session):
        self.db = db

    def search(self, *, current_user: User, query: str, software_id: int | None = None) -> dict:
        text = (query or "").strip()
        empty = {"total": 0, "items": []}
        if not text:
            return {"requirements": empty, "bugs": empty, "limit": LIMIT}
        m = _NUMBER.fullmatch(text)
        number = m["id"] if m else ""
        terms = text.split()
        return {
            "requirements": empty if m and m["bug"] else self._requirements(current_user, terms, number, bool(m and m["story"]), software_id),
            "bugs": empty if m and m["story"] else self._bugs(current_user, terms, number, bool(m and m["bug"]), software_id),
            "limit": LIMIT,
        }

    @staticmethod
    def _match(title, code, number: str, prefixed: bool, terms: list[str], exact):
        """(过滤条件, 排序档位)：编号完全一致 → 编号包含 → 标题命中。"""
        by_title = false() if prefixed else and_(*[_contains(title, t) for t in terms])
        if not number:
            return by_title, case((by_title, 2), else_=3)
        by_code = _contains(code, number)
        return or_(exact, by_code, by_title), case((exact, 0), (by_code, 1), else_=2)

    def _requirements(self, user: User, terms, number, prefixed, software_id) -> dict:
        value = int(number) if number and int(number) < 2**31 else -1
        exact = or_(Requirement.zentao_story_id == value, Requirement.zentao_task_id == value)
        where, tier = self._match(Requirement.title, Requirement.zentao_req_id, number, prefixed, terms, exact)
        mine = or_(Version.final_test_enabled.is_(True), my_requirement_clause(self.db, user))
        base = self.db.query(Requirement, mine.label("in_workbench")).join(
            Version, Version.id == Requirement.major_version_id).filter(where)
        rows = base.options(joinedload(Requirement.major_version), joinedload(Requirement.owner)).order_by(
            tier, case((Version.software_id == software_id, 0), else_=1),
            case((mine, 0), else_=1), Requirement.id.desc(),
        ).limit(LIMIT).all()
        names = self._software_names()
        return {"total": base.count() if len(rows) == LIMIT else len(rows),
                "items": [self._requirement(r, bool(flag), names) for r, flag in rows]}

    def _bugs(self, user: User, terms, number, prefixed, software_id) -> dict:
        exact = or_(BugTracking.zentao_bug_id == number, BugTracking.bug_id == f"b#{number}")
        where, tier = self._match(BugTracking.zentao_bug_title, BugTracking.bug_id, number, prefixed, terms, exact)
        base = self.db.query(BugTracking).join(Version, Version.id == BugTracking.major_version_id).filter(where)
        rows = base.options(joinedload(BugTracking.major_version)).order_by(
            tier, case((BugTracking.zentao_deleted.is_(True), 1), else_=0),
            case((Version.software_id == software_id, 0), else_=1), BugTracking.id.desc(),
        ).limit(LIMIT).all()
        names = self._software_names()
        linked = self._linked_requirements(user, rows, names)
        return {"total": base.count() if len(rows) == LIMIT else len(rows), "items": [{
            "id": b.id,
            "bug_id": b.bug_id,
            "zentao_id": re.sub(r"\D", "", b.zentao_bug_id or b.bug_id or ""),
            "title": b.zentao_bug_title or "",
            "status": (b.zentao_live_status or "").lower() or ("closed" if b.closed else ""),
            "deleted": bool(b.zentao_deleted),
            "assigned_to": b.zentao_assigned_to_name or "",
            **self._version(b.major_version, names),
            "requirement": linked.get(b.id),
        } for b in rows]}

    def _linked_requirements(self, user: User, bugs: list[BugTracking], names) -> dict[int, dict]:
        """Bug 所属的需求：本地关联优先，其次同一禅道需求（同大版本 → 我工作台里的 → 最新的）。"""
        req_ids = {b.requirement_id for b in bugs if b.requirement_id}
        story_ids = {b.zentao_story_id for b in bugs if b.zentao_story_id}
        if not req_ids and not story_ids:
            return {}
        mine = or_(Version.final_test_enabled.is_(True), my_requirement_clause(self.db, user))
        rows = self.db.query(Requirement, mine).join(Version, Version.id == Requirement.major_version_id).options(
            joinedload(Requirement.major_version), joinedload(Requirement.owner),
        ).filter(or_(Requirement.id.in_(req_ids), Requirement.zentao_story_id.in_(story_ids))).all()
        out = {}
        for bug in bugs:
            hits = [(r.id == bug.requirement_id, r.major_version_id == bug.major_version_id, bool(flag), r.id, r)
                    for r, flag in rows
                    if r.id == bug.requirement_id or (bug.zentao_story_id and r.zentao_story_id == bug.zentao_story_id)]
            if hits:
                best = max(hits, key=lambda h: h[:4])
                out[bug.id] = self._requirement(best[4], best[2], names)
        return out

    def _software_names(self) -> dict[int, str]:
        return dict(self.db.query(SoftwareProduct.id, SoftwareProduct.name).all())

    @staticmethod
    def _version(version: Version | None, names: dict[int, str]) -> dict:
        return {
            "major_version_id": version.id if version else None,
            "major_version_name": version.version_no if version else "",
            "software_id": version.software_id if version else None,
            "software_name": names.get(version.software_id, "") if version else "",
        }

    def _requirement(self, r: Requirement, in_workbench: bool, names) -> dict:
        return {
            "id": r.id,
            "req_id": r.zentao_req_id,
            "zentao_id": r.zentao_story_id or int(re.sub(r"\D", "", r.zentao_req_id or "") or 0),
            "title": r.title,
            "owner_name": r.owner.shown_name if r.owner else "",
            "test_completed": bool(r.test_completed),
            "in_workbench": in_workbench,  # 能否在当前用户的需求工作台里打开
            **self._version(r.major_version, names),
        }
