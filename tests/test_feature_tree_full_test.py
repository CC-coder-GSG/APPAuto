"""功能图谱全量测试升级：回收站、修改记录、测试结果、分工、Bug 关联、对比版本。"""
from __future__ import annotations

import pytest

from app.core.exceptions import AppError
from app.models import BugTracking, FeatureTreeLog, SoftwareProduct, User, UserRole, Version
from app.models.enums import VersionType
from app.services.feature_tree_service import FeatureTreeService


def _user(db, name, admin=False):
    u = User(username=name, display_name=name.upper(), password_hash="x",
             role=UserRole.ADMIN if admin else UserRole.USER)
    db.add(u)
    db.commit()
    return u


@pytest.fixture()
def tree(db_session):
    sw = SoftwareProduct(name="测量软件")
    db_session.add(sw)
    db_session.commit()
    svc = FeatureTreeService(db_session)
    u = _user(db_session, "tester")
    root = svc.get_tree(sw.id)["tree"]["id"]
    survey = svc.create_node(sw.id, root, "测量", u)["id"]
    point = svc.create_node(sw.id, survey, "点测量", u)["id"]
    line = svc.create_node(sw.id, survey, "线测量", u)["id"]
    stake = svc.create_node(sw.id, root, "放样", u)["id"]
    v1 = Version(version_no="V4.0.4.0", version_type=VersionType.MAJOR, software_id=sw.id)
    v2 = Version(version_no="V4.0.5.0", version_type=VersionType.MAJOR, software_id=sw.id)
    db_session.add_all([v1, v2])
    db_session.commit()
    return {"db": db_session, "svc": svc, "sw": sw, "u": u, "root": root, "survey": survey,
            "point": point, "line": line, "stake": stake, "v1": v1.id, "v2": v2.id}


def _flat(node, out=None):
    out = {} if out is None else out
    out[node["id"]] = node
    for c in node["children"]:
        _flat(c, out)
    return out


def test_trash_restore_and_purge(tree):
    svc, u, db = tree["svc"], tree["u"], tree["db"]
    svc.set_mark(tree["point"], tree["v2"], "", u)
    svc.delete_node(tree["survey"], u)
    assert tree["survey"] not in _flat(svc.get_tree(tree["sw"].id)["tree"])
    trash = svc.list_trash(tree["sw"].id)
    assert [t["id"] for t in trash] == [tree["survey"]]
    assert trash[0]["children"] == 2 and trash[0]["marks"] == 1 and trash[0]["restorable"]
    assert trash[0]["deleted_by"] == "TESTER" and trash[0]["path"] == "测量"
    with pytest.raises(AppError):
        svc.set_mark(tree["point"], tree["v2"], "", u)          # 回收站里的分支不能操作
    with pytest.raises(AppError):
        svc.purge_node(tree["survey"], u)                         # 普通用户不能彻底删除

    svc.restore_node(tree["survey"], u)
    flat = _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])
    assert flat[tree["point"]]["marks"][0]["user_id"] == u.id    # 标记原样回来
    actions = [l["action"] for l in svc.list_logs(tree["sw"].id)]
    assert actions[:2] == ["restore", "delete"] and "create" in actions

    svc.delete_node(tree["line"], u)
    svc.delete_node(tree["survey"], u)
    nested = {t["id"]: t for t in svc.list_trash(tree["sw"].id)}
    assert nested[tree["line"]]["restorable"] is False             # 上级也在回收站
    with pytest.raises(AppError):
        svc.restore_node(tree["line"], u)
    admin = _user(db, "boss", admin=True)
    svc.purge_node(tree["survey"], admin)
    assert svc.list_trash(tree["sw"].id) == []
    assert db.query(FeatureTreeLog).filter_by(action="purge").count() == 1


def test_restored_subtree_recomputes_parent_auto_mark(tree):
    svc, u = tree["svc"], tree["u"]
    v = tree["v2"]
    svc.set_mark(tree["point"], v, "", u)
    svc.delete_node(tree["line"], u)               # 剩下的子分支都标了 → 「测量」自动汇总
    flat = _flat(svc.get_tree(tree["sw"].id, version_id=v)["tree"])
    assert flat[tree["survey"]]["marks"][0]["is_auto"] is True
    svc.restore_node(tree["line"], u)              # 未测的「线测量」回来 → 自动汇总撤销
    flat = _flat(svc.get_tree(tree["sw"].id, version_id=v)["tree"])
    assert flat[tree["survey"]]["marks"] == []


def test_mark_result_and_bug_links(tree):
    svc, u, db = tree["svc"], tree["u"], tree["db"]
    svc.set_mark(tree["point"], tree["v2"], "<p>坐标偏差</p>", u, result="issue")
    with pytest.raises(AppError):
        svc.set_mark(tree["line"], tree["v2"], "", u, result="maybe")
    db.add(BugTracking(major_version_id=tree["v2"], bug_id="b#34500", zentao_bug_id="34500",
                       zentao_bug_title="点测量坐标偏差", zentao_live_status="active"))
    db.commit()
    svc.link_bug(tree["point"], tree["v2"], 34500, u)
    svc.link_bug(tree["point"], tree["v2"], 34500, u)              # 重复关联不报错不重复
    svc.link_bug(tree["point"], tree["v2"], 34999, u)              # 还没同步到平台的 Bug 也能关联
    node = _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])[tree["point"]]
    assert node["marks"][0]["result"] == "issue"
    assert [(b["zentao_bug_id"], b["title"], b["closed"]) for b in node["bugs"]] == [
        (34500, "点测量坐标偏差", False), (34999, "", False)]
    assert _flat(svc.get_tree(tree["sw"].id, version_id=tree["v1"])["tree"])[tree["point"]]["bugs"] == []
    svc.unlink_bug(tree["point"], tree["v2"], 34999, u)
    node = _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])[tree["point"]]
    assert [b["zentao_bug_id"] for b in node["bugs"]] == [34500]


def test_assignment_rules(tree):
    svc, u, db = tree["svc"], tree["u"], tree["db"]
    other = _user(db, "other")
    admin = _user(db, "boss", admin=True)
    svc.assign(tree["survey"], tree["v2"], u.id, u)                # 领用无人负责的分支
    with pytest.raises(AppError):
        svc.assign(tree["survey"], tree["v2"], other.id, other)    # 已有负责人不能抢
    with pytest.raises(AppError):
        svc.assign(tree["stake"], tree["v2"], other.id, u)         # 普通用户不能指派别人
    with pytest.raises(AppError):
        svc.assign(tree["survey"], tree["v2"], None, other)        # 不能取消别人的负责
    svc.assign(tree["survey"], tree["v2"], other.id, admin)        # 管理员改派
    flat = _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])
    assert flat[tree["survey"]]["assignee"]["user_id"] == other.id
    assert flat[tree["point"]]["assignee"] is None                 # 下级沿用上级在前端计算
    assert _flat(svc.get_tree(tree["sw"].id, version_id=tree["v1"])["tree"])[tree["survey"]]["assignee"] is None
    svc.assign(tree["survey"], tree["v2"], None, other)            # 负责人自己取消
    assert _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])[tree["survey"]]["assignee"] is None
    labels = [l["action"] for l in svc.list_logs(tree["sw"].id)]
    assert labels[:3] == ["release", "assign", "claim"]


def test_compare_version_marks(tree):
    svc, u = tree["svc"], tree["u"]
    svc.set_mark(tree["point"], tree["v1"], "", u)
    svc.set_mark(tree["stake"], tree["v1"], "", u, result="issue")
    data = svc.get_tree(tree["sw"].id, version_id=tree["v2"], compare_version_id=tree["v1"])
    assert data["compare_options"] == [{"id": tree["v1"], "version_no": "V4.0.4.0", "marks": 2}]
    flat = _flat(data["tree"])
    assert flat[tree["point"]]["ref_marks"][0]["display_name"] == "TESTER"
    assert flat[tree["stake"]]["ref_marks"][0]["result"] == "issue"
    assert flat[tree["line"]]["ref_marks"] == [] and flat[tree["point"]]["marks"] == []
    assert "ref_marks" not in _flat(svc.get_tree(tree["sw"].id, version_id=tree["v2"])["tree"])[tree["point"]]
