"""需求分配：标出来自之前版本的需求（同一禅道需求在更早的大版本出现过）。"""
from datetime import datetime

from app.models import Requirement, Version
from app.models.enums import VersionType
from app.services.requirement_service import RequirementService, _version_order


def _major(db, name, software_id=1, created=None):
    v = Version(version_no=name, version_type=VersionType.MAJOR, software_id=software_id,
                created_at=created or datetime(2026, 1, 1))
    db.add(v)
    db.flush()
    return v


def test_version_order_reads_version_numbers():
    def v(name, vid=1):
        return Version(id=vid, version_no=name, version_type=VersionType.MAJOR, created_at=datetime(2026, 1, 1))
    names = ["V4.0.5.0", "V4.0.4.12", "s4024(V4.0.2.4)", "V4.0.4.11", "s40311", "V4.0.4.2"]
    ordered = sorted((v(n, i) for i, n in enumerate(names)), key=_version_order)
    assert [x.version_no for x in ordered] == ["s4024(V4.0.2.4)", "s40311", "V4.0.4.2", "V4.0.4.11", "V4.0.4.12", "V4.0.5.0"]


def test_requirements_carried_from_earlier_versions_are_marked(db_session):
    db = db_session
    # 4.0.5.0 先建，4.0.4.11 / 4.0.4.12 后建：先后按版本号，不按建库顺序
    m4050 = _major(db, "V4.0.5.0", created=datetime(2026, 9, 1))
    m40411 = _major(db, "V4.0.4.11", created=datetime(2026, 10, 1))
    m40412 = _major(db, "V4.0.4.12", created=datetime(2026, 10, 2))
    m4060 = _major(db, "V4.0.6.0")
    other_sw = _major(db, "V4.0.3.0", software_id=2)
    rows = {
        "r#1": [m40411, m40412, m4050],   # 两个旧版本都有
        "r#2": [m40412, m4050],
        "r#3": [m4050, m4060],            # 4050 新增、后来并入 4060
        "r#4": [other_sw, m4050],         # 另一个软件的同号需求不算
    }
    for rid, majors in rows.items():
        for m in majors:
            db.add(Requirement(zentao_req_id=rid, title=rid, major_version_id=m.id))
    db.commit()

    svc = RequirementService(db)
    current = db.query(Requirement).filter(Requirement.major_version_id == m4050.id).all()
    got = {r.zentao_req_id: [v["version_no"] for v in svc.earlier_versions_map(current).get(r.id, [])] for r in current}
    assert got == {"r#1": ["V4.0.4.11", "V4.0.4.12"], "r#2": ["V4.0.4.12"], "r#3": [], "r#4": []}

    later = db.query(Requirement).filter(Requirement.major_version_id == m4060.id).all()
    assert [v["version_no"] for v in svc.earlier_versions_map(later)[later[0].id]] == ["V4.0.5.0"]
    oldest = db.query(Requirement).filter(Requirement.major_version_id == m40411.id).all()
    assert svc.earlier_versions_map(oldest) == {}
