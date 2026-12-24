"""需求工作台全局搜索：跨软件、跨大版本。"""
import pytest

from app.models import BugSourceType, BugTracking, Requirement, SoftwareProduct, User, Version, VersionType
from app.services.workbench_search_service import WorkbenchSearchService


@pytest.fixture
def seeded(db_session):
    db = db_session
    me, other = User(username="me", password_hash="x"), User(username="other", password_hash="x", display_name="张三")
    soft = [SoftwareProduct(name="测量大师"), SoftwareProduct(name="WoSense")]
    db.add_all([me, other, *soft])
    db.flush()
    vers = [Version(version_no=n, version_type=VersionType.MAJOR, software_id=s.id)
            for n, s in [("V1", soft[0]), ("V2", soft[0]), ("W1", soft[1])]]
    db.add_all(vers)
    db.flush()
    reqs = [Requirement(zentao_req_id=f"r#{sid}", zentao_story_id=sid, title=title, major_version_id=v.id, owner_id=u.id)
            for sid, title, v, u in [(7561, "图层 管理", vers[0], me), (7561, "图层 管理", vers[1], other),
                                     (75610, "CADX 100%放样", vers[2], me)]]
    db.add_all(reqs)
    db.flush()
    db.add_all([
        BugTracking(bug_id="b#33811", zentao_bug_id="33811", zentao_bug_title="图层退出后崩溃", major_version_id=vers[1].id,
                    source_type=BugSourceType.MANUAL, zentao_story_id=7561, zentao_live_status="active"),
        BugTracking(bug_id="b#7561", zentao_bug_id="7561", zentao_bug_title="已删的", major_version_id=vers[2].id,
                    source_type=BugSourceType.MANUAL, zentao_deleted=True),
    ])
    db.commit()
    return me, soft, vers, reqs


def _run(db, me, q, software_id=None):
    r = WorkbenchSearchService(db).search(current_user=me, query=q, software_id=software_id)
    return r["requirements"]["items"], r["bugs"]["items"]


def test_number_search_covers_every_version_and_software(db_session, seeded):
    me, soft, vers, reqs = seeded
    found, bugs = _run(db_session, me, "7561", soft[0].id)
    assert [(r["req_id"], r["major_version_name"], r["in_workbench"]) for r in found] == [
        ("r#7561", "V1", True), ("r#7561", "V2", False), ("r#75610", "W1", True)]  # 完全一致在前，本人的在前
    assert found[1]["owner_name"] == "张三" and found[2]["software_name"] == "WoSense"
    assert [(b["bug_id"], b["deleted"]) for b in bugs] == [("b#7561", True)]


@pytest.mark.parametrize("q,req_count,bug_count", [
    ("b#7561", 0, 1), ("Bug 33811", 0, 1), ("r#7561", 3, 0), ("需求7561", 3, 0), ("#33811", 0, 1),
    ("图层", 2, 1), ("管理 图层", 2, 0), ("cadx", 1, 0), ("100%", 1, 0), ("%", 1, 0), ("_", 0, 0), ("", 0, 0),
    ("99999999999999", 0, 0)])
def test_query_forms(db_session, seeded, q, req_count, bug_count):
    found, bugs = _run(db_session, seeded[0], q)
    assert (len(found), len(bugs)) == (req_count, bug_count)


def test_bug_links_to_requirement_in_its_own_version(db_session, seeded):
    me, _, vers, reqs = seeded
    (bug,) = _run(db_session, me, "33811")[1]
    assert bug["requirement"]["id"] == reqs[1].id and bug["requirement"]["in_workbench"] is False
    assert (bug["status"], bug["major_version_name"]) == ("active", "V2")
