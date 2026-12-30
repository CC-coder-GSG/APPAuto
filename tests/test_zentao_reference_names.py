"""预览历史记录 / 概览里的模块、产品、项目、执行、计划、版本显示名称而不是禅道内部编号。"""
import threading
from types import SimpleNamespace

import pytest

from app.api.routes import zentao_bug_actions, zentao_hydrate
from app.models import Requirement, SoftwareProduct, User, Version, VersionType
from app.services import zentao_reference_names as svc
from tests.test_zentao_comments import _action, _post, commenter  # noqa: F401

BASE = "https://z.invalid/zentao"
MENU = {"moduleOptionMenu": {"0": "/", "669": "/项目", "1576": "/项目/导入 导出", "670": "/设备"}}


@pytest.fixture(autouse=True)
def clean_cache():
    svc._CACHE.clear()


class Client:
    base_url, account = BASE, "alice"

    def __init__(self, raw=None, **pages):
        self.raw, self.pages, self.reads, self.objects = raw, pages, [], {}

    def get_page(self, path):
        self.reads.append(path)
        return self.pages.get(path.removesuffix(".json").replace("-", "_"))

    def get(self, path):
        self.reads.append(path)
        return self.objects.get(path)

    def get_build(self, build_id):
        return self.get(f"build/{build_id}")

    def get_bug_with_fallback(self, _):
        return self.raw

    get_task_with_fallback = get_testcase = get_bug_with_fallback


def _moved(old, new, *extra):
    return {"1": _action(1, "edited", history=[{"field": "module", "old": old, "new": new, "diff": ""}, *extra])}


def _changes(detail):
    return [(c["old"], c["new"]) for a in detail["actions"] for c in a["changes"] if c["label"] == "所属模块"]


def _bug(db, monkeypatch, client):
    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda uid, d: client)
    return zentao_bug_actions.get_bug_preview(5, SimpleNamespace(id=1), db)


def test_bug_history_and_overview_show_names_and_cache(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "module": 670, "actions": _moved("0", "1576")}, bug_create_15_0=MENU)
    for _ in range(2):
        data = _bug(db_session, monkeypatch, client)
        assert data["module"] == "设备" and _changes(data) == [("未指定模块", "项目 / 导入 导出")]
    assert client.reads == ["bug-create-15-0.json"]


def test_nothing_is_fetched_when_no_module_id_is_shown(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "module": 0, "actions": {"1": _action(1, "opened")}})
    assert _bug(db_session, monkeypatch, client)["module"] in ("", None) and client.reads == []
    # 概览的模块由详情页 modulePath 给出，不用再读建单页
    client.raw = {"id": 5, "product": 15, "module": 12, "modulePath": [{"id": 3, "name": "测量"}, {"id": 12, "name": "点测量"}]}
    assert _bug(db_session, monkeypatch, client)["module"] == "测量 / 点测量" and client.reads == []


def test_old_module_is_looked_up_in_the_previous_product(db_session, monkeypatch):
    product = {"field": "product", "old": "9", "new": "15", "diff": ""}
    client = Client({"id": 5, "product": 15, "module": 669, "actions": _moved("88", "669", product)},
                    bug_create_15_0=MENU, bug_create_9_0={"moduleOptionMenu": {"88": "/旧产品模块"}})
    assert _changes(_bug(db_session, monkeypatch, client)) == [("旧产品模块", "项目")]


def test_unknown_or_unreachable_module_keeps_a_readable_fallback(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "module": 669, "actions": _moved("404", "669")}, bug_create_15_0=MENU)
    assert _changes(_bug(db_session, monkeypatch, client)) == [("模块 #404（名称未获取到）", "项目")]
    svc._CACHE.clear()
    client.get_page = lambda path: (_ for _ in ()).throw(RuntimeError("down"))
    assert _changes(_bug(db_session, monkeypatch, client))[0][1] == "模块 #669（名称未获取到）"


def test_slow_zentao_does_not_hold_the_preview_and_fills_the_cache(db_session, monkeypatch):
    monkeypatch.setattr(svc, "_WAIT", 0.05)
    gate, client = threading.Event(), Client({"id": 5, "product": 15, "module": 669, "actions": {}})
    client.get_page = lambda path: gate.wait(5) and MENU
    assert _bug(db_session, monkeypatch, client)["module"].startswith("模块 #669")
    gate.set()
    svc._POOL.submit(int).result(5)
    for _ in range(100):
        if svc._CACHE:
            break
        threading.Event().wait(0.02)
    assert _bug(db_session, monkeypatch, client)["module"] == "项目"


def test_task_uses_execution_modules_then_product_modules(db_session, monkeypatch):
    soft = SoftwareProduct(name="甲", zentao_product_id=15)
    db_session.add(soft)
    db_session.flush()
    db_session.add(Version(version_no="V1", version_type=VersionType.MAJOR, software_id=soft.id, zentao_execution_id=20))
    db_session.commit()
    client = Client({"id": 7, "name": "任务", "execution": 20, "module": 501, "actions": _moved("669", "501")},
                    task_create_20={"modulePairs": {"501": "/甲/执行模块"}}, bug_create_15_0=MENU)
    monkeypatch.setattr(zentao_hydrate, "_get_client_ctx", lambda uid, db: (client, BASE))
    data = zentao_hydrate.get_task_detail(7, SimpleNamespace(id=1), db_session)
    assert data["module"] == "甲 / 执行模块" and _changes(data) == [("项目", "甲 / 执行模块")]
    assert client.reads == ["task-create-20.json", "bug-create-15-0.json"]


def test_testcase_overview_shows_module_name(db_session, monkeypatch):
    client = Client({"id": 8, "title": "用例", "product": 15, "module": 670}, testcase_create_15=MENU)
    monkeypatch.setattr(zentao_hydrate, "_get_client_ctx", lambda uid, db: (client, BASE))
    assert zentao_hydrate.get_testcase_detail(8, SimpleNamespace(id=1), db_session)["module"] == "设备"


def test_history_returned_after_commenting_also_shows_names(commenter, monkeypatch):  # noqa: F811
    from app.services import zentao_comment_service
    fake, http = commenter()
    fake.actions["1"] = _moved("669", "670")["1"]
    monkeypatch.setattr(zentao_comment_service, "request_page_via_web", lambda login, path: MENU)
    seen = {}
    original = zentao_comment_service.fill_reference_names

    def spy(detail, raw, kind, **kw):
        seen.update(raw)
        return original(detail, {**raw, "execution": 20}, kind, **kw)

    monkeypatch.setattr(zentao_comment_service, "fill_reference_names", spy)
    r = _post(http, "备注")
    assert r.status_code == 200 and seen["id"] == 42
    assert _changes(r.json()) == [("项目", "设备")]


FORM = {**MENU, "product": {"id": 15, "name": "Survey Master(测量大师) App"}, "products": {"455": "AG502"},
        "projects": {"134": "Survey Master 5.0"}, "executions": {"2094": "Survey Master 5.0/s40510"},
        "plans": {"631": "V4.0.4.0-定制 待定", "652": "V5.0.0.0(5000) /V4.0.5.10(40510) [2026-12-03 ~ 2027-05-01]"},
        "builds": [{"value": "trunk", "text": "主干"}, {"value": 5434, "text": "4.0.5.0.26xxxx(4050xxxx)(64-bit)"}]}


def _edited(**fields):
    return {"1": _action(1, "edited", history=[{"field": k, "old": o, "new": n, "diff": ""} for k, (o, n) in fields.items()])}


def _all(detail):
    return {c["field"]: (c["old"], c["new"]) for a in detail["actions"] for c in a["changes"]}


def test_every_reference_field_reads_from_one_form_page(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "project": 134, "execution": 2094, "module": 669, "actions": _edited(
        product=("455", "15"), project=("0", "134"), execution=("0", "2094"), plan=("631", ",652,"),
        openedBuild=("trunk", "trunk,5434"), resolvedBuild=("", "5434"), module=("0", "669"))}, bug_create_15_0=FORM)
    data = _bug(db_session, monkeypatch, client)
    build = "4.0.5.0.26xxxx(4050xxxx)"
    assert _all(data) == {
        "product": ("AG502", "Survey Master(测量大师) App"), "project": ("", "Survey Master 5.0"), "execution": ("", "s40510"),
        "plan": ("V4.0.4.0-定制", "V5.0.0.0(5000) /V4.0.5.10(40510)"), "openedBuild": ("主干", f"主干、{build}"),
        "resolvedBuild": ("", build), "module": ("未指定模块", "项目")}
    assert (data["project"], data["execution"]) == ("Survey Master 5.0", "s40510")
    assert client.reads == ["bug-create-15-0.json"]


def test_local_names_need_no_zentao_read(db_session, monkeypatch):
    user = User(username="u", password_hash="x")
    soft = SoftwareProduct(name="测量大师", zentao_product_id=15)
    db_session.add_all([user, soft])
    db_session.flush()
    major = Version(version_no="V1", version_type=VersionType.MAJOR, software_id=soft.id, zentao_execution_id=20,
                    zentao_execution_name_cache="s4050")
    db_session.add(major)
    db_session.flush()
    db_session.add_all([
        Version(version_no="4.0.5.0.1", version_type=VersionType.MINOR, software_id=soft.id, parent_id=major.id, zentao_build_id=5329),
        Requirement(zentao_req_id="r#1", title="t", major_version_id=major.id, zentao_plan_id=591, zentao_plan_title_cache="4.0.5.0 迭代")])
    db_session.commit()
    client = Client({"id": 5, "actions": _edited(product=("", "15"), execution=("", "20"), plan=("", "591"), openedBuild=("", "5329"))})
    assert _all(_bug(db_session, monkeypatch, client)) == {
        "product": ("", "测量大师"), "execution": ("", "s4050"), "plan": ("", "4.0.5.0 迭代"), "openedBuild": ("", "4.0.5.0.1")}
    assert client.reads == []


def test_closed_objects_missing_from_the_form_are_read_one_by_one(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "actions": _edited(execution=("1875", "2094"), plan=("1", "2"))}, bug_create_15_0=FORM)
    client.objects = {"executions/1875": {"id": 1875, "name": "s4040"}, "executions/2094": {"execution": {"id": "2094", "name": "s40510"}},
                      "productplans/1": {"plan": {"id": 1, "title": "旧计划"}}, "productplans/2": {"id": 99, "title": "串号"}}
    for _ in range(2):
        assert _all(_bug(db_session, monkeypatch, client)) == {
            "execution": ("s4040", "s40510"), "plan": ("旧计划", "计划 #2（名称未获取到）")}
    assert client.reads.count("executions/1875") == 1 and client.reads.count("bug-create-15-0.json") == 1


def test_other_form_pages_are_not_loaded_for_names_readable_one_by_one(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "actions": _edited(module=("", "669"), product=("455", "15"), execution=("1875", "2094"))},
                    bug_create_15_0=FORM)
    client.objects = {"executions/1875": {"id": 1875, "name": "s4040"}}
    assert _all(_bug(db_session, monkeypatch, client))["execution"] == ("s4040", "s40510")
    assert client.reads == ["bug-create-15-0.json", "executions/1875"]


def test_readable_values_and_unchanged_references(db_session, monkeypatch):
    client = Client({"id": 5, "product": 15, "actions": _edited(
        plan=("591", ",591,"), project=("", "0"), execution=("s4040", "s4050"), title=("12", "34"), storyVersion=("1", "2"))})
    assert _all(_bug(db_session, monkeypatch, client)) == {
        "execution": ("s4040", "s4050"), "title": ("12", "34"), "storyVersion": ("1", "2")}
    assert client.reads == []
