"""禅道已删除 Bug 的识别、默认隐藏，以及流转记录中文化（2026-12-10）。

线上 IPD5.6 实测：v2 `GET bugs/{id}` 对已删除 Bug 回 200 +
{"status":"fail","message":"Bug does not exist."}，原先被当成 422 校验失败，
夜间对账因此永远判定「无法确认」，已删除 Bug 一直按激活/已解决计入统计。
页面 `bug-view-{id}.json` 仍返回该 Bug 且 deleted=1。
"""
import httpx
import pytest

from app.models import BugSourceType, BugTracking, User, UserRole, Version, VersionType
from app.services.overall_test_service import OverallTestService
from app.services.zentao_client_service import ZentaoAPIError, ZentaoClient
from app.services.zentao_normalizer import bug_action_zh, normalize_bug_detail
from app.services.zentao_v2_protocol import decode_v2


def test_v2_does_not_exist_maps_to_404():
    with pytest.raises(ZentaoAPIError) as error:
        decode_v2(httpx.Response(200, json={"status": "fail", "message": "Bug does not exist."}))
    assert error.value.status_code == 404


def test_other_v2_rejections_stay_422():
    with pytest.raises(ZentaoAPIError) as error:
        decode_v2(httpx.Response(200, json={"status": "fail", "message": "权限不足"}))
    assert error.value.status_code == 422


def test_get_bug_of_deleted_bug_falls_back_to_page_and_is_detected(monkeypatch):
    monkeypatch.setattr(httpx, "get", lambda url, **kw: httpx.Response(
        200, json={"status": "fail", "message": "Bug does not exist."}))
    cli = ZentaoClient("https://z.invalid/zentao", "secret")
    monkeypatch.setattr(cli, "get_page", lambda path, params=None: {
        "bug": {"id": "30821", "status": "active", "deleted": "1"},
        "actions": [{"action": "fromfeedback"}, {"action": "deleted"}],
    })
    raw = cli.get_bug(30821)
    assert raw["deleted"] == "1"
    assert OverallTestService._zentao_bug_is_deleted(raw) is True


@pytest.mark.parametrize("code,expected", [
    ("fromfeedback", "由反馈转化"),
    ("recordEstimate", "记录工时"),
    ("deleted", "删除"),
    ("linked2build", "关联版本"),
    ("unlinkedfromplan", "移出计划"),
    ("linked2testtask", "关联测试单"),
    ("fromissue", "由问题转化"),
    ("totally_unknown_action", "其他操作"),
    ("", "操作"),
])
def test_bug_action_codes_are_translated(code, expected):
    assert bug_action_zh(code) == expected


def test_bug_preview_exposes_deleted_flag_and_chinese_actions():
    preview = normalize_bug_detail({"bug": {
        "id": 30821, "title": "x", "status": "active", "deleted": "1",
        "actions": [{"action": "fromfeedback", "actor": "a"}, {"action": "recordestimate", "actor": "b"}],
    }})
    assert preview["deleted"] is True
    assert [a["action_zh"] for a in preview["actions"]] == ["由反馈转化", "记录工时"]
    assert normalize_bug_detail({"id": 1, "status": "active", "deleted": "0"})["deleted"] is False


def _setup_overview(db_session):
    me = User(username="deleted_filter_user", password_hash="x", role=UserRole.USER)
    major = Version(version_no="V7100", version_type=VersionType.MAJOR)
    db_session.add_all([me, major])
    db_session.flush()
    rows = [
        ("b#7101", "7101", "active", False),
        ("b#7102", "7102", "resolved", False),
        ("b#7103", "7103", "active", True),
        ("b#7104", "7104", "resolved", True),
    ]
    for bug_id, zt_id, status, deleted in rows:
        db_session.add(BugTracking(
            major_version_id=major.id, source_type=BugSourceType.MANUAL, bug_id=bug_id,
            zentao_bug_id=zt_id, zentao_live_status=status, zentao_deleted=deleted,
            zentao_bug_title=f"Bug {zt_id}", created_by_id=me.id, closed=False,
        ))
    db_session.commit()
    return OverallTestService(db_session), major, me


def test_workbench_hides_deleted_bugs_by_default(db_session):
    svc, major, me = _setup_overview(db_session)
    data = svc.overview(major.id, me)
    assert {b["zentao_bug_id"] for b in data["bug_pool"]} == {"7101", "7102"}
    assert data["stats"]["total"] == 2
    assert data["stats"]["pending"] == 1
    assert data["stats"]["deleted"] == 2

    # 按状态筛选、按编号搜索都不会带出已删除的
    active = svc.overview(major.id, me, statuses="active")
    assert [b["zentao_bug_id"] for b in active["bug_pool"]] == ["7101"]
    assert svc.overview(major.id, me, keyword="7103")["bug_pool"] == []


def test_workbench_shows_deleted_only_when_filtered(db_session):
    svc, major, me = _setup_overview(db_session)
    only_deleted = svc.overview(major.id, me, statuses="deleted")
    assert {b["zentao_bug_id"] for b in only_deleted["bug_pool"]} == {"7103", "7104"}
    assert all(b["zentao_deleted"] for b in only_deleted["bug_pool"])
    # 已删除的不计入统计
    assert only_deleted["filtered_stats"]["total"] == 0

    mixed = svc.overview(major.id, me, statuses="active,deleted")
    assert {b["zentao_bug_id"] for b in mixed["bug_pool"]} == {"7101", "7103", "7104"}

    searched = svc.overview(major.id, me, statuses="deleted", keyword="7103")
    assert [b["zentao_bug_id"] for b in searched["bug_pool"]] == ["7103"]
