"""新包待验证清单：日志解析、去重、禅道构建关联、交叉核对、领用 / 指派 / 验证、工作台筛选。"""
from __future__ import annotations

from datetime import datetime

import pytest

import app.services.build_verify_service as bvs
from app.core.exceptions import AppError
from app.models import BugTracking, BuildRecord, Requirement, User, Version
from app.models.build_verify import BuildVerifyItem
from app.models.enums import UserRole, VersionType
from app.models.user_zentao_binding import UserZentaoBinding
from app.schemas.admin import JenkinsBuildReportPayload
from app.services.build_changelog_parser import parse_changelog, similarity
from app.services.build_verify_service import BuildVerifyService, item_status
from app.services.overall_test_service import OverallTestService
from app.services.zentao_v2_protocol import ZentaoAPIError

# 平台实际收到的 change_log：notify_wecom.py send_backend 拍平后的格式（取自 s4050 #44）
FLAT_LOG = """测试说明：重点测试 CAD 多图
屏蔽后相关功能是否受影响

修复界面中编辑图形的代码之后，右下方代码列表不刷新的问题 b#34058
打包4.0.5.0.261124Release_free_Sinognss(40500037)
优化 统一数据回传入口，支持项目、日志和CAD多选上传。 t#21662、b#34088
修复CAD图纸预览时比例尺太小的问题 b#34120
增加俄语翻译
优化测量/放样界面的代码列表
修复编辑图形点的代码后，代码列表不刷新的问题
优化测量放样界面加载。 b#33408
修复CadX放大到分米级时不显示点的问题; b# 33954
预览文件增加底部操作按钮 t#18779"""

# Jenkins 归档的原始 log.md
RAW_LOG = """# 4.0.5.0(40500040)
## 构建目的 / 重点测试项
> 回归 CAD 渲染
## 更新日志
- 修复导出综合图形预览显示异常
>b#34076
* 打包4.0.5.0.261126Release_free_Sinognss(40500039)
- 优化CAD屏蔽多图模式，可在开发者模式中打开
>多图模式问题较多，暂时屏蔽
- 修复定制软件缺少电话
>b#34146,t#21679
Merged revision(s) 30724-30837 from SurveyMaster/Source/branches/2025/4040/s4040/SurveyMaster:
........
- 适配RT1052平台硬件识别号
  >t#21724
"""


# ---------------------------------------------------------------------------
# 解析
# ---------------------------------------------------------------------------

def test_flat_changelog_parsing():
    entries = parse_changelog(FLAT_LOG)
    focus = [e.text for e in entries if e.kind == "focus"]
    assert focus == ["重点测试 CAD 多图", "屏蔽后相关功能是否受影响"]
    rows = [(e.text, e.refs) for e in entries if e.kind == "entry"]
    assert ("优化 统一数据回传入口，支持项目、日志和CAD多选上传", [("t", 21662), ("b", 34088)]) in rows
    assert ("修复CadX放大到分米级时不显示点的问题", [("b", 33954)]) in rows  # 「b# 33954」带空格也认
    assert not any("打包" in text for text, _ in rows)
    assert ("增加俄语翻译", []) in rows


def test_raw_log_md_parsing():
    entries = parse_changelog(RAW_LOG)
    assert [e.text for e in entries if e.kind == "focus"] == ["回归 CAD 渲染"]
    by_text = {e.text: e for e in entries if e.kind == "entry"}
    assert by_text["修复导出综合图形预览显示异常"].refs == [("b", 34076)]
    assert by_text["修复定制软件缺少电话"].refs == [("b", 34146), ("t", 21679)]
    assert by_text["优化CAD屏蔽多图模式，可在开发者模式中打开"].notes == ["多图模式问题较多，暂时屏蔽"]
    assert by_text["适配RT1052平台硬件识别号"].refs == [("t", 21724)]
    assert len(by_text) == 4  # 打包行、Merged revision、分隔线都跳过


@pytest.mark.parametrize("text", [None, "", "（无日志内容）", "   \n  "])
def test_empty_changelog(text):
    assert parse_changelog(text) == []


def test_similarity_separates_duplicate_from_lookalike():
    # 真实日志里的一对重复与一对「像但不是」
    dup = similarity("修复编辑图形点的代码后，代码列表不刷新的问题", "修复界面中编辑图形的代码之后，右下方代码列表不刷新的问题")
    lookalike = similarity("优化测量/放样界面的代码列表", "优化测量放样界面加载。")
    short = similarity("增加翻译", "增加en,sr,ta,tr,vi翻译资源")
    assert dup >= 0.8
    assert 0.6 <= lookalike < 0.8
    assert short < 0.6


def test_payload_extras_are_lenient():
    ok = JenkinsBuildReportPayload(job_name="s4050", build_number=46, build_status="success",
                                   svn_revision="30901", build_started_at="2026-11-27T18:57:00")
    assert ok.build_started_at == datetime(2026, 11, 27, 18, 57) and ok.svn_revision == "30901"
    bad = JenkinsBuildReportPayload(job_name="s4050", build_number=46, build_status="success",
                                    build_started_at="2026/11/27 garbage")
    assert bad.build_started_at is None  # 格式不对不拒收整条报告
    old = JenkinsBuildReportPayload(job_name="s4050", build_number=46, build_status="success")
    assert old.svn_revision is None and old.build_started_at is None


# ---------------------------------------------------------------------------
# 生成
# ---------------------------------------------------------------------------

class FakeZentao:
    """禅道：构建 5406 关联 34058 / 34125 / 34201 / 34300；日志里另提到的 Bug 按需查询。"""

    def __init__(self):
        self.calls = []
        self.build_bugs = [
            _bug(34058, "代码列表不刷新", status="resolved", assigned="tester1", opened="tester1"),
            _bug(34125, "已关闭、日志没写", status="closed", assigned="closed", opened="tester2"),
            _bug(34201, "开始出包后才解决的", status="resolved", resolved_at="2026-11-27 19:30:00", opened="tester2"),
            _bug(34300, "不予解决的", status="resolved", resolution="willnotfix", opened="tester1"),
        ]
        self.details = {
            34088: _bug(34088, "统一回传入口", status="resolved", opened="tester2"),
            33408: _bug(33408, "测量放样界面加载慢", status="active", opened="tester1"),
            33954: _bug(33954, "分米级不显示点", status="resolved", opened="tester1"),
        }

    def get(self, path, params=None):
        self.calls.append(path)
        assert path == "builds/5406/bugs"
        return {"bugs": list(self.build_bugs)}

    def get_bug(self, bug_id):
        self.calls.append(f"bug:{bug_id}")
        if bug_id in self.details:
            return self.details[bug_id]
        raise ZentaoAPIError(404, "Bug 不存在")

    def get_task(self, task_id):
        self.calls.append(f"task:{task_id}")
        return {"id": task_id, "name": f"任务{task_id}", "status": "done", "finishedBy": "dev1"}


def _bug(bid, title, *, status, resolution="fixed", assigned="", opened="", resolved_at="2026-11-27 10:00:00"):
    return {"id": str(bid), "title": title, "status": status, "severity": 3, "pri": 2, "resolution": resolution,
            "resolvedBy": "dev1", "resolvedDate": resolved_at, "openedBy": opened, "assignedTo": assigned}


@pytest.fixture()
def world(db_session, monkeypatch):
    monkeypatch.setattr(bvs, "_send_wecom", lambda md: sent.append(md))
    sent: list[str] = []
    users = {}
    for name, role in (("tester1", UserRole.USER), ("tester2", UserRole.USER), ("boss", UserRole.ADMIN)):
        u = User(username=name, display_name=name.upper(), password_hash="x", role=role)
        db_session.add(u)
        users[name] = u
    db_session.flush()
    for name in ("tester1", "tester2"):
        db_session.add(UserZentaoBinding(user_id=users[name].id, base_url="http://zt.example/zentao", zentao_account=name))
    major = Version(version_no="V4.0.5.0", version_type=VersionType.MAJOR, zentao_execution_id=2033)
    db_session.add(major)
    db_session.flush()
    prev_minor = Version(version_no="4.0.5.0.261126(40500039)", version_type=VersionType.MINOR, parent_id=major.id)
    db_session.add(prev_minor)
    db_session.flush()
    minor = Version(version_no="4.0.5.0.261127(40500040)", version_type=VersionType.MINOR, parent_id=major.id,
                    zentao_build_id=5406)
    db_session.add(minor)
    db_session.add(Requirement(major_version_id=major.id, zentao_req_id="R1", title="数据回传入口统一",
                               owner_id=users["tester2"].id, zentao_task_id=21662))
    record = BuildRecord(job_name="s4050", build_number="46", build_status="SUCCESS",
                         version_name="4.0.5.0.261127(40500040)(64-bit)", change_log=FLAT_LOG,
                         build_started_at=datetime(2026, 11, 27, 18, 57), svn_revision="30901")
    db_session.add(record)
    db_session.commit()
    zentao = FakeZentao()
    svc = BuildVerifyService(db_session, client_factory=lambda db: zentao)
    return {"db": db_session, "svc": svc, "zentao": zentao, "users": users, "major": major, "minor": minor,
            "prev_minor": prev_minor, "record": record, "sent": sent}


def _items(db, minor_id):
    return {it.item_key: it for it in db.query(BuildVerifyItem).filter(BuildVerifyItem.minor_version_id == minor_id)}


def test_generate_merges_build_bugs_and_changelog(world):
    db, minor = world["db"], world["minor"]
    out = world["svc"].generate_for_record(world["record"].id, notify=True)
    assert out["status"] == "ok" and out["minor_ids"] == [minor.id]
    items = _items(db, minor.id)

    both = items["bug:34058"]
    assert set(both.sources.split(",")) == {"build", "log"} and both.flags == ""
    assert both.verifier_id == world["users"]["tester1"].id and both.assign_mode == "auto"

    assert "not_in_log" in items["bug:34125"].flags              # 构建关联、日志没写，出包前解决
    assert item_status(items["bug:34125"]) == "passed"           # 已关闭
    assert items["bug:34125"].verifier_id == world["users"]["tester2"].id  # 指派人是 closed → 退回提单人
    assert "maybe_not_included" in items["bug:34201"].flags      # 出包开始后才解决
    assert "wontfix" in items["bug:34300"].flags and item_status(items["bug:34300"]) == "wontfix"

    logged = items["bug:34088"]
    assert "log_only" in logged.flags and logged.related_refs == "t#21662"
    assert "logged_but_active" in items["bug:33408"].flags       # 日志写了修复，禅道还激活
    assert item_status(items["bug:33408"]) == "unresolved"
    assert "bug:21662" not in items and "task:21662" not in items  # 同一行有 b# 时任务挂在 Bug 上

    task = items["task:18779"]
    assert task.kind == "task" and task.verifier_id is None and task.zt_title == "任务18779"

    notes = {it.text: it for it in items.values() if it.kind == "note"}
    dup = notes["修复编辑图形点的代码后，代码列表不刷新的问题"]
    assert dup.merged_into_id == both.id and dup.similarity >= 0.8      # 自动归并
    look = notes["优化测量/放样界面的代码列表"]
    assert look.merged_into_id is None and look.dup_hint_id == items["bug:33408"].id  # 只提示
    assert notes["增加俄语翻译"].merged_into_id is None and notes["增加俄语翻译"].dup_hint_id is None

    assert len([it for it in items.values() if it.kind == "focus"]) == 2
    assert world["zentao"].calls.count("builds/5406/bugs") == 1

    md = world["sent"][0]
    assert "新包待验证" in md and "SVN r30901" in md and "TESTER1" in md
    assert "日志写了修复但禅道未解决：b#33408" in md and "可能未进本包：b#34201" in md
    record = db.get(BuildRecord, world["record"].id)
    assert record.verify_status == "ok" and record.verify_generated_at is not None


def test_unknown_reference_is_flagged_invalid(world, monkeypatch):
    world["record"].change_log = "修复一个不存在的 b#99999"
    world["db"].commit()
    world["svc"].generate_for_minor(world["minor"].id)
    item = _items(world["db"], world["minor"].id)["bug:99999"]
    assert "invalid_ref" in item.flags and item_status(item) == "invalid"


def test_regenerate_is_idempotent_and_keeps_manual_work(world):
    db, svc, minor, u = world["db"], world["svc"], world["minor"], world["users"]
    svc.generate_for_minor(minor.id)
    items = _items(db, minor.id)
    note = next(it for it in items.values() if it.text == "增加俄语翻译")
    svc.verify(note.id, "passed", "俄语界面检查过", u["tester2"])
    look = next(it for it in items.values() if it.text == "优化测量/放样界面的代码列表")
    svc.merge(look.id, items["bug:33408"].id, u["tester1"])   # 人工确认是重复
    svc.assign([items["bug:34058"].id], u["tester2"].id, u["boss"])
    count = len(items)

    world["zentao"].build_bugs.append(_bug(34400, "后来解决到本构建的", status="resolved", opened="tester1"))
    svc.generate_for_minor(minor.id)
    after = _items(db, minor.id)
    assert len(after) == count + 1 and "bug:34400" in after   # 补录，不重复
    db.refresh(note), db.refresh(look)
    assert note.local_state == "passed" and note.comment == "俄语界面检查过"
    assert look.merged_into_id == items["bug:33408"].id and look.merge_locked
    assert after["bug:34058"].verifier_id == u["tester2"].id and after["bug:34058"].assign_mode == "assign"


def test_previous_package_duplicates_are_marked_and_carry_verification(world):
    db, svc, u = world["db"], world["svc"], world["users"]
    prev = BuildVerifyItem(minor_version_id=world["prev_minor"].id, kind="note", item_key="x", text="增加俄语翻译",
                           text_key="俄语翻译", sources="log", flags="", local_state="passed",
                           verified_by_id=u["tester1"].id, merge_locked=False)
    db.add(prev)
    db.commit()
    svc.generate_for_minor(world["minor"].id)
    note = next(it for it in _items(db, world["minor"].id).values() if it.text == "增加俄语翻译")
    assert "prev_listed" in note.flags and note.prev_item_id == prev.id
    assert note.local_state == "passed" and note.verified_by_id == u["tester1"].id


def test_task_suggests_requirement_owner_and_claim_flow(world):
    db, svc, u = world["db"], world["svc"], world["users"]
    world["record"].change_log = "统一回传入口 t#21662\n" + FLAT_LOG.split("\n\n", 1)[1]
    db.commit()
    svc.generate_for_minor(world["minor"].id)
    task = _items(db, world["minor"].id)["task:21662"]
    assert task.suggested_verifier_id == u["tester2"].id and task.verifier_id is None  # 领用制，只推荐

    svc.claim(task.id, u["tester1"])
    with pytest.raises(AppError):
        svc.claim(task.id, u["tester2"])                     # 别人领了不能抢
    with pytest.raises(AppError):
        svc.verify(task.id, "passed", None, u["tester2"])    # 也不能替别人验证
    svc.verify(task.id, "failed", "上传 CAD 失败", u["tester1"])
    svc.link_followup(task.id, 34500, u["tester1"])
    db.refresh(task)
    assert task.local_state == "failed" and task.followup_bug_id == 34500

    with pytest.raises(AppError):
        svc.assign([task.id], u["tester2"].id, u["tester1"])  # 非管理员不能指派
    svc.assign([task.id], u["tester2"].id, u["boss"])
    db.refresh(task)
    assert task.verifier_id == u["tester2"].id and task.assign_mode == "assign"


def test_bug_items_cannot_be_verified_locally(world):
    world["svc"].generate_for_minor(world["minor"].id)
    bug = _items(world["db"], world["minor"].id)["bug:34058"]
    with pytest.raises(AppError):
        world["svc"].verify(bug.id, "passed", None, world["users"]["tester1"])


def test_record_statuses(world, db_session):
    svc = world["svc"]
    failed = BuildRecord(job_name="s4050", build_number="47", build_status="FAILURE", version_name="x")
    orphan = BuildRecord(job_name="s4050", build_number="48", build_status="SUCCESS",
                         version_name="4.0.5.0.261130(40500041)(64-bit)")
    db_session.add_all([failed, orphan])
    db_session.commit()
    assert svc.generate_for_record(failed.id)["status"] == "not_success"
    assert svc.generate_for_record(orphan.id)["status"] == "no_minor"


def test_without_zentao_the_checklist_comes_from_the_log(world, db_session):
    svc = BuildVerifyService(db_session, client_factory=lambda db: None)
    out = svc.generate_for_minor(world["minor"].id)
    assert any("禅道账号" in w for w in out["warnings"])
    items = _items(db_session, world["minor"].id)
    assert "bug:34058" in items and "bug:34125" not in items
    assert not any("log_only" in it.flags for it in items.values())  # 没读到构建关联就不下「仅日志」结论


def test_summary_mine_and_workbench_filter(world, db_session):
    svc, u, minor = world["svc"], world["users"], world["minor"]
    svc.generate_for_minor(minor.id)
    data = svc.checklist(minor.id, u["tester1"])
    s = data["summary"]
    assert s["by_kind"]["bug"]["wontfix"] == 1 and s["mine_pending"] >= 1
    assert data["items"][0]["kind"] == "focus"
    assert next(i for i in data["items"] if i["ref_id"] == 34058)["zentao_url"] == "http://zt.example/zentao/bug-view-34058.html"
    assert svc.mine(u["tester1"])["pending"] == s["mine_pending"]

    db_session.add(BugTracking(major_version_id=world["major"].id, bug_id="b#34058", zentao_bug_id="34058"))
    db_session.add(BugTracking(major_version_id=world["major"].id, bug_id="b#1", zentao_bug_id="1"))
    db_session.commit()
    ids = svc.bug_ids_for_minor(minor.id)
    view = OverallTestService(db_session).overview(world["major"].id, u["tester1"], verify_bug_ids=ids)
    assert [b["zentao_bug_id"] for b in view["bug_pool"]] == ["34058"]


def test_build_report_route_schedules_generation(monkeypatch):
    from fastapi.testclient import TestClient
    import app.api.routes.admin as admin_routes
    from app.main import app

    scheduled = []
    monkeypatch.setattr("app.services.build_verify_service.run_build_verify_in_background",
                        lambda rid: scheduled.append(rid))
    monkeypatch.setattr(admin_routes, "_resolve_build_report_token", lambda: "tok")

    class FakeRecord:
        id, build_status = 7, "SUCCESS"

    calls = []

    class FakeService:
        def __init__(self, db):
            pass

        def upsert_report(self, **kw):
            calls.append(kw)
            return FakeRecord(), "created"

    monkeypatch.setattr(admin_routes, "BuildRecordService", FakeService)
    app.dependency_overrides[admin_routes.get_db] = lambda: None
    try:
        resp = TestClient(app).post("/api/admin/build-report", headers={"X-Build-Token": "tok"}, json={
            "job_name": "s4050", "build_number": "46", "build_status": "SUCCESS",
            "svn_revision": "30901", "build_started_at": "2026-11-27T18:57:00"})
    finally:
        app.dependency_overrides.pop(admin_routes.get_db, None)
    assert resp.status_code == 200
    assert calls[0]["svn_revision"] == "30901" and calls[0]["build_started_at"] == datetime(2026, 11, 27, 18, 57)
    assert scheduled == [7]


def test_refresh_without_zentao_keeps_zentao_based_flags(world, db_session):
    world["record"].change_log = FLAT_LOG + "\n修复一个不存在的 b#99999"
    db_session.commit()
    world["svc"].generate_for_minor(world["minor"].id)
    BuildVerifyService(db_session, client_factory=lambda db: None).generate_for_minor(world["minor"].id)
    items = _items(db_session, world["minor"].id)
    assert "log_only" in items["bug:34088"].flags          # 这次没读到构建关联，不能清掉
    assert "invalid_ref" in items["bug:99999"].flags       # 这次没查禅道，不能清掉
    assert "not_in_log" in items["bug:34125"].flags        # 只依赖本地数据的照常重算


# ---------------------------------------------------------------------------
# 谁改的：Jenkins 构建记录里的 SVN 提交 + 禅道用户姓名
# ---------------------------------------------------------------------------

def _cs(*items):
    return {"items": [{"commitId": rev, "msg": msg, "date": "2026-11-27T02:54:49.7Z",
                       "author": {"id": acc, "fullName": full}} for rev, acc, full, msg in items]}


def test_package_commits_include_failed_builds_until_previous_success():
    from app.services.build_commit_service import collect_package_commits

    builds = [
        {"number": 46, "result": "SUCCESS", "changeSet": _cs(("30865", "mengjiazhuo", "孟嘉卓", "- 更新保加利亚语翻译"))},
        {"number": 45, "result": "FAILURE", "changeSet": _cs(("30850", "wangjie", "wangjie", "- 修复 A\n>b#34196"),
                                                             ("30851", "chenqiang", "chenqiang", "* 打包4.0.5.0.261126(40500039)"))},
        {"number": 44, "result": "ABORTED", "changeSet": _cs(("30840", "xujing", "xujing", "- 预览按钮\n>t#18779"))},
        {"number": 43, "result": "SUCCESS", "changeSet": _cs(("30800", "zhangchao", "zhangchao", "- 上一包的"))},
    ]
    commits = collect_package_commits(builds, 46)
    assert [c["rev"] for c in commits] == ["30865", "30850", "30840"]      # 打包提交、上一包都不算
    assert commits[0]["name"] == "孟嘉卓" and commits[1]["name"] == ""     # fullName 与账号相同时不重复
    assert commits[0]["date"] == "2026-11-27T10:54" or commits[0]["date"].startswith("2026-11-27")
    assert collect_package_commits(builds, 99) is None


def test_commits_map_to_items_by_reference_and_text():
    from app.services.build_commit_service import commits_for_text, map_commits

    commits = [
        {"rev": "1", "author": "wangjie", "name": "", "date": None, "msg": "- 修复面积测量高亮\n>b#34193"},
        {"rev": "2", "author": "xujing", "name": "", "date": None, "msg": "- 预览文件增加底部操作按钮\n>t#18779"},
        {"rev": "3", "author": "zhangchao", "name": "", "date": None,
         "msg": "* 优化CAD屏蔽多图模式，可在开发者模式中打开\n>多图模式问题较多，暂时屏蔽"},
    ]
    by_key, texts = map_commits(commits)
    assert [c["author"] for c in by_key["bug:34193"]] == ["wangjie"]
    assert [c["author"] for c in by_key["task:18779"]] == ["xujing"]
    # 平台收到的拍平日志把备注拼在了后面，也要对得上
    flat = "优化CAD屏蔽多图模式，可在开发者模式中打开; 多图模式问题较多，暂时屏蔽"
    assert [c["author"] for c in commits_for_text(flat, texts)] == ["zhangchao"]
    assert commits_for_text("增加俄语翻译", texts) == []


def test_jenkins_credentials_only_go_to_the_configured_host(db_session, monkeypatch):
    from app.core.config import settings
    from app.services import build_commit_service as bcs

    monkeypatch.setattr(settings, "jenkins_default_base_url", "http://192.168.2.229:8080")
    monkeypatch.setattr(settings, "jenkins_read_user", "reader")
    monkeypatch.setattr(settings, "jenkins_read_token", "tok")
    assert bcs._read_creds(db_session, "http://192.168.2.229:8080/job/s4050/46/")[1:] == ("reader", "tok")
    assert bcs._read_creds(db_session, "http://evil.example/job/s4050/46/") is None
    commits, err = bcs.fetch_build_commits(db_session, "http://evil.example/job/s4050/46/")
    assert commits is None and "Jenkins 只读账号" in err
    commits, err = bcs.fetch_build_commits(db_session, "not a url")
    assert commits is None and err


def test_checklist_shows_who_changed_each_item(world, db_session, monkeypatch):
    import app.services.build_commit_service as bcs

    world["record"].build_url = "http://192.168.2.229:8080/job/s4050/46/"
    db_session.commit()
    commits = [
        {"rev": "30860", "author": "zhangchao", "name": "", "date": "2026-11-27T10:54", "msg": "- 修复界面中编辑图形的代码之后，右下方代码列表不刷新的问题\n>b#34058"},
        {"rev": "30861", "author": "mengjiazhuo", "name": "孟嘉卓", "date": "2026-11-27T11:14", "msg": "- 增加俄语翻译"},
        {"rev": "30862", "author": "xujing", "name": "", "date": "2026-11-27T11:20", "msg": "- 优化 统一数据回传入口，支持项目、日志和CAD多选上传。\n  >t#21662"},
    ]
    calls = []
    monkeypatch.setattr(bvs, "prepare_fetch", lambda db, url: ({"url": url}, None))
    monkeypatch.setattr(bvs, "fetch_prepared", lambda ctx: (calls.append(ctx["url"]), (commits, None))[1])
    bvs._COMMITS_CACHE.clear()

    zentao = world["zentao"]
    zentao.get_page = lambda path: {"bugs": list(zentao.build_bugs),
                                    "users": {"zhangchao": "张超", "dev1": "开发一", "tester1": "测试一", "xujing": "徐静"}}
    svc = BuildVerifyService(db_session, client_factory=lambda db: zentao)
    svc.generate_for_minor(world["minor"].id)
    svc.generate_for_minor(world["minor"].id)
    assert calls == ["http://192.168.2.229:8080/job/s4050/46/"]           # 同一个包只读一次 Jenkins

    data = svc.checklist(world["minor"].id, world["users"]["tester1"])
    by_ref = {i["ref_id"]: i for i in data["items"] if i["ref_id"]}
    assert by_ref[34058]["devs"][0]["name"] == "张超" and by_ref[34058]["devs"][0]["revs"] == ["30860"]
    assert by_ref[34058]["resolved_by_name"] == "开发一" and by_ref[34058]["opened_by_name"] == "测试一"
    assert by_ref[34088]["devs"][0]["name"] == "徐静"                     # 同一行 t#21662 的提交算到 b#34088
    note = next(i for i in data["items"] if i["text"] == "增加俄语翻译")
    assert note["devs"][0]["name"] == "孟嘉卓"                            # 无编号条目按文本对应

    # Jenkins 这次读不到：保留上次的提交人
    monkeypatch.setattr(bvs, "fetch_prepared", lambda ctx: (None, "Jenkins 不可用"))
    bvs._COMMITS_CACHE.clear()
    svc.generate_for_minor(world["minor"].id)
    again = svc.checklist(world["minor"].id, world["users"]["tester1"])
    assert next(i for i in again["items"] if i["ref_id"] == 34058)["devs"][0]["name"] == "张超"


# ---------------------------------------------------------------------------
# Bug 条目 ⇔ 测试工作台闭环确认（验证通过 = 关闭禅道；未通过 / 取消验证 = 重新激活；备注 = 闭环说明）
# ---------------------------------------------------------------------------

class FakeZentaoWriter:
    def __init__(self, status="resolved"):
        self.status, self.calls = status, []

    def close_bug(self, zt_id, comment):
        self.calls.append(("close", zt_id, comment))
        self.status = "closed"

    def active_bug(self, zt_id, *, assigned_to, opened_build, comment):
        self.calls.append(("active", zt_id, assigned_to, comment))
        self.status = "active"


@pytest.fixture()
def zt_writer(monkeypatch):
    import app.api.routes.zentao_bug_actions as zba

    writer = FakeZentaoWriter()
    events: list[tuple[str, dict]] = []
    monkeypatch.setattr(zba, "_get_client", lambda uid, db: writer)
    monkeypatch.setattr(zba, "_fetch_live_status", lambda client, zt_id: writer.status)
    monkeypatch.setattr(zba, "_fetch_live_bug_brief",
                        lambda client, zt_id: {"status": writer.status, "assigned_account": "dev1", "assigned_name": "DEV1"})
    monkeypatch.setattr("app.services.sse_service.sse_publish", lambda ev, payload, channels=None: events.append((ev, payload)))
    monkeypatch.setattr(bvs, "sse_publish", lambda ev, payload, channels=None: events.append((ev, payload)))
    writer.events = events
    return writer


def _bug_world(world):
    db, minor = world["db"], world["minor"]
    world["svc"].generate_for_minor(minor.id)
    bt = BugTracking(major_version_id=world["major"].id, bug_id="b#34058", zentao_bug_id="34058")
    db.add(bt)
    db.commit()
    return _items(db, minor.id)["bug:34058"], bt


def _row(svc, minor_id, user, ref):
    return next(i for i in svc.checklist(minor_id, user)["items"] if i["ref_id"] == ref)


def test_checklist_pass_closes_zentao_and_confirms_closure_in_workbench(world, zt_writer):
    from app.api.routes.build_verify import CommentPayload, close_bug_item
    from app.models.stage5 import BugStage5Record

    db, svc, u, minor = world["db"], world["svc"], world["users"], world["minor"]
    item, bt = _bug_world(world)
    with pytest.raises(AppError):   # 验证人是 tester1，别人不能替他闭环
        svc.bug_item_for_close(item.id, u["tester2"])

    close_bug_item(item.id, CommentPayload(comment="40500040 已确认修复"), u["tester1"], db)
    assert zt_writer.calls == [("close", 34058, "40500040 已确认修复")]
    rec = db.query(BugStage5Record).filter_by(bug_tracking_id=bt.id, user_id=u["tester1"].id).one()
    assert rec.test_done and rec.minor_version_id == minor.id and rec.comment == "40500040 已确认修复"
    db.refresh(bt)
    assert bt.closed and bt.fixed_minor_version_id == minor.id

    row = _row(svc, minor.id, u["tester1"], 34058)
    assert row["status"] == "passed" and row["verified_by"]["id"] == u["tester1"].id
    assert row["comment"] == "40500040 已确认修复"
    view = OverallTestService(db).overview(world["major"].id, u["tester1"])
    mine = next(b for b in view["bug_pool"] if b["zentao_bug_id"] == "34058")
    assert mine["my_test_done"] and mine["my_minor_version_id"] == minor.id and mine["my_comment"] == "40500040 已确认修复"
    assert any(ev == "overall_bug_status" and p["status"] == "closed" for ev, p in zt_writer.events)
    with pytest.raises(AppError):   # 已关闭不能再「验证通过」
        svc.bug_item_for_close(item.id, u["tester1"])


def test_workbench_close_and_reactivate_show_up_in_checklist(world, zt_writer):
    from app.api.routes.zentao_bug_actions import ActivePayload, ClosePayload, active_zentao_bug, close_zentao_bug
    from app.models.stage5 import BugStage5Record

    db, svc, u, minor = world["db"], world["svc"], world["users"], world["minor"]
    item, bt = _bug_world(world)
    close_zentao_bug(34058, ClosePayload(comment="工作台里闭环"), u["tester2"], db)   # 在测试工作台闭环
    row = _row(svc, minor.id, u["tester1"], 34058)
    assert row["status"] == "passed" and row["verified_by"]["id"] == u["tester2"].id and row["comment"] == "工作台里闭环"
    assert ("build_verify_updated", ) == tuple(ev for ev, p in zt_writer.events if ev == "build_verify_updated")[:1]

    active_zentao_bug(34058, ActivePayload(assigned_to="dev1", comment="没修好"), u["tester1"], db)  # 重新激活 = 未通过
    row = _row(svc, minor.id, u["tester1"], 34058)
    assert row["status"] == "failed" and row["verified_by"] is None
    rec = db.query(BugStage5Record).filter_by(bug_tracking_id=bt.id, user_id=u["tester2"].id).one()
    assert rec.test_done is False   # 工作台的闭环确认一并取消
    db.refresh(item)
    assert item.zt_status == "active"


def test_checklist_note_is_the_closure_note(world, zt_writer):
    from app.api.routes.build_verify import CommentPayload, close_bug_item
    from app.models.stage5 import BugStage5Record

    db, svc, u, minor = world["db"], world["svc"], world["users"], world["minor"]
    item, bt = _bug_world(world)
    svc.set_comment(item.id, "先记一笔：横屏也要看", u["tester1"])
    view = OverallTestService(db).overview(world["major"].id, u["tester1"])
    # 还没闭环：工作台的闭环说明用清单备注预填
    assert next(b for b in view["bug_pool"] if b["zentao_bug_id"] == "34058")["my_comment"] == "先记一笔：横屏也要看"

    close_bug_item(item.id, CommentPayload(comment="横屏竖屏都确认修复"), u["tester1"], db)
    svc.set_comment(item.id, "补充：平板也看过", u["tester1"])   # 闭环后改备注 = 改闭环说明
    rec = db.query(BugStage5Record).filter_by(bug_tracking_id=bt.id, user_id=u["tester1"].id).one()
    assert rec.comment == "补充：平板也看过"
    assert _row(svc, minor.id, u["tester1"], 34058)["comment"] == "补充：平板也看过"
    assert zt_writer.calls[-1] == ("close", 34058, "横屏竖屏都确认修复")   # 禅道关闭备注只在关闭时写一次


# ---------------------------------------------------------------------------
# 日志条目共同确认（2026-12-07）
# ---------------------------------------------------------------------------

def _note(world, text="增加俄语翻译"):
    world["svc"].generate_for_minor(world["minor"].id)
    return next(it for it in _items(world["db"], world["minor"].id).values() if it.text == text)


def test_notes_are_confirmed_by_everyone_and_count_once(world):
    db, svc, u, minor = world["db"], world["svc"], world["users"], world["minor"]
    note = _note(world)
    with pytest.raises(AppError):
        svc.claim(note.id, u["tester1"])                      # 日志条目不领用
    before = svc.checklist(minor.id, u["tester1"])
    row = next(r for r in before["items"] if r["id"] == note.id)
    assert row["shared"] and row["verifier"] is None and row["confirmations"] == []
    assert before["summary"]["unclaimed"] == before["summary"]["by_kind"]["task"]["pending"] + \
        before["summary"]["by_kind"].get("focus", {}).get("pending", 0)   # 日志条目不算待领用

    svc.confirm(note.id, u["tester1"])
    svc.confirm(note.id, u["tester1"])                        # 重复点不重复记
    out = svc.verify(note.id, "passed", None, u["tester2"])   # 通过 = 确认
    db.refresh(note)
    assert note.local_state == "passed" and note.verified_by_id == u["tester1"].id
    assert [c["name"] for c in out["item"]["confirmations"]] == ["TESTER1", "TESTER2"]

    after = svc.checklist(minor.id, u["tester1"])
    k_before, k_after = before["summary"]["by_kind"]["note"], after["summary"]["by_kind"]["note"]
    assert k_after["passed"] == k_before["passed"] + 1        # 两个人确认，只算一条已验证
    assert after["summary"]["done"] == before["summary"]["done"] + 1
    stats = after["confirm_stats"]
    assert stats["confirmed"] == 1 and stats["mine"] == 1
    assert {s["name"]: s["confirmed"] for s in stats["users"]} == {"TESTER1": 1, "TESTER2": 1}

    svc.confirm(note.id, u["tester1"], undo=True)             # 最早的确认人撤销 → 验证人换成下一位
    db.refresh(note)
    assert note.local_state == "passed" and note.verified_by_id == u["tester2"].id
    svc.verify(note.id, "pending", None, u["tester2"])        # 撤销 = 撤销我的确认，没人确认了 → 待验证
    db.refresh(note)
    assert note.local_state == "pending" and note.verified_by_id is None


def test_shared_note_failure_and_admin_assignment(world):
    db, svc, u = world["db"], world["svc"], world["users"]
    note = _note(world)
    svc.confirm(note.id, u["tester1"])
    svc.verify(note.id, "failed", "俄语有截断", u["tester2"])  # 任何人都能标记未通过
    db.refresh(note)
    assert note.local_state == "failed" and note.verified_by_id == u["tester2"].id and note.verifier_id is None
    with pytest.raises(AppError):
        svc.confirm(note.id, u["boss"])                       # 未通过时先撤销再确认
    with pytest.raises(AppError):
        svc.verify(note.id, "pending", None, u["tester1"])    # 只有标记人 / 管理员能撤销未通过
    svc.verify(note.id, "pending", None, u["tester2"])
    db.refresh(note)
    assert note.local_state == "passed" and note.verified_by_id == u["tester1"].id  # 还有确认 → 回到已验证

    svc.assign([note.id], u["tester2"].id, u["boss"])         # 管理员指派后回到单人验证
    with pytest.raises(AppError):
        svc.confirm(note.id, u["tester1"])
    row = svc.checklist(world["minor"].id, u["tester2"])
    item = next(r for r in row["items"] if r["id"] == note.id)
    assert not item["shared"] and item["verifier"]["id"] == u["tester2"].id
    svc.assign([note.id], None, u["boss"])                    # 清空指派 → 又是共同确认
    svc.confirm(note.id, u["boss"])


def test_previous_package_carries_note_confirmations(world):
    db, svc, u = world["db"], world["svc"], world["users"]
    from app.models.build_verify import BuildVerifyConfirmation

    prev = BuildVerifyItem(minor_version_id=world["prev_minor"].id, kind="note", item_key="x", text="增加俄语翻译",
                           text_key="俄语翻译", sources="log", flags="", local_state="passed",
                           verified_by_id=u["tester1"].id, merge_locked=False)
    db.add(prev)
    db.flush()
    db.add_all([BuildVerifyConfirmation(item_id=prev.id, user_id=u["tester1"].id),
                BuildVerifyConfirmation(item_id=prev.id, user_id=u["tester2"].id)])
    db.commit()
    note = _note(world)
    rows = db.query(BuildVerifyConfirmation).filter(BuildVerifyConfirmation.item_id == note.id).all()
    assert {r.user_id for r in rows} == {u["tester1"].id, u["tester2"].id}
