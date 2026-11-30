"""禅道 IPD 5.6 新建 Bug：表单解析、步骤清洗、v2 建单字段、附件 / 查重 / 用例搜索接口。"""
from __future__ import annotations

import html
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import zentao_bug_actions
from app.models import User, UserRole
from app.models.bug import BugSourceType, BugTracking
from app.models.enums import VersionType
from app.models.user_zentao_binding import UserZentaoBinding
from app.models.version import Version
from app.services import zentao_bug_form
from app.services.zentao_bug_form import (BugFormAccessError, parse_ajax_items, parse_bug_create_form,
                                          sanitize_steps_html)


def _picker(name, items, *, multiple=False, default="", kind="picker"):
    cfg = {"multiple": multiple, "name": name, "items": items, "defaultValue": default}
    return f'<div zui-create zui-create-{kind}="{html.escape(json.dumps(cfg, ensure_ascii=False), quote=True)}"></div>'


def _group(name, label, body, cls=""):
    return (f'<div class="form-group{(" " + cls) if cls else ""}" data-name="{name}">'
            f'<label class="form-label"><span class="text">{label}</span></label>{body}</div>')


# 结构与 2026-11-30 实测的 ipd5.6 bug-create 页面一致（zin 渲染、选项在 zui-create-picker 里）
FORM_HTML = "".join([
    '<script>window.config={"requiredFields":"title,openedBuild,deadline,project","maxUploadSize":"100M"};</script>',
    _group("product", "所属产品", _picker("product", [{"value": "15", "text": "Survey Master"}], default=15), "required is-pinned"),
    _group("project", "所属项目", _picker("project", [{"value": "134", "text": "Survey Master 5.0"}], default=134)
           + _picker("execution", [{"value": "2033", "text": "/s40416"}, {"value": "2094", "text": "/s40510"}], default=2033),
           "required"),
    _group("openedBuild", "影响版本", _picker("openedBuild[]", [{"value": "trunk", "text": "主干"},
                                                              {"value": "5329", "text": "4.0.4.16.261124_fm(40416008)(64-bit)"}],
                                             multiple=True), "required"),
    _group("assignedTo", "当前指派", _picker("assignedTo", [{"value": "chenwenbo", "text": "C:陈文博", "keys": "chenwenbo cwb"}],
                                           default="chenwenbo")),
    _group("title", "Bug标题", '<input name="title">' + _picker("color", None, kind="colorPicker"), "required"),
    _group("type", "Bug类型", _picker("type", [{"value": "", "text": ""}, {"value": "codeerror", "text": "代码错误"}],
                                     default="codeerror")),
    _group("severity", "严重程度", _picker("severity", ["", "1", "2", "3", "4"], default="3", kind="severityPicker")),
    _group("story", "相关需求", _picker("story", "/zentao/story-ajaxGetProductStories-15-0-0-0-false-active-0-full-0-2033.html"),
           "is-foldable"),
    _group("os", "操作系统", _picker("os", [{"value": "", "text": ""}, {"value": "android", "text": "Android"}], multiple=True),
           "is-foldable"),
    _group("identify", "发现环节", _picker("identify", [{"value": "functional", "text": "功能测试"}]), "is-foldable"),
    _group("files", "附件", '<div zui-create zui-create-fileSelector="{&quot;name&quot;:&quot;files[]&quot;,'
                            '&quot;maxFileSize&quot;:&quot;100MB&quot;,&quot;onAdd&quot;:function(file){ const dangerFileTypes '
                            '= &quot;,php,jsp,&quot;; return file; }}"></div>'),
    _group("keywords", "关键词", '<input name="keywords">', "is-foldable"),
])


def test_parse_form_reads_fields_required_and_options():
    form = parse_bug_create_form(FORM_HTML)
    assert form["required"][:4] == ["title", "openedBuild", "deadline", "project"]
    fields = form["fields"]
    assert fields["product"]["default"] == "15"
    assert fields["execution"]["items"][0] == {"value": "2033", "text": "s40416"}  # 去掉项目内执行名的前导「/」
    assert fields["openedBuild"]["multiple"] is True
    assert [i["value"] for i in fields["openedBuild"]["items"]] == ["trunk", "5329"]
    assert fields["assignedTo"]["items"][0]["text"] == "陈文博"  # 去掉「C:」首字母前缀
    assert fields["assignedTo"]["items"][0]["keys"] == "chenwenbo cwb"
    assert [i["value"] for i in fields["type"]["items"]] == ["codeerror"]  # 空选项不进列表
    assert [i["value"] for i in fields["severity"]["items"]] == ["1", "2", "3", "4"]
    assert fields["story"]["remote"].endswith("-2033.html")
    assert fields["os"]["foldable"] is True and fields["os"]["multiple"] is True
    assert fields["files"]["max_file_size"] == "100MB"
    assert fields["files"]["danger_types"] == "php,jsp"
    assert fields["title"]["required"] is True
    assert form["steps_template"].startswith("<p>[步骤]</p>")


@pytest.mark.parametrize("page,reason", [
    ("<script>alert('您无权访问该产品')</script>", "access_denied"),
    ('<form action="/zentao/user-login.html"></form>', "login_required"),
    ("<html></html>", "unavailable"),
])
def test_parse_form_reports_access_problems(page, reason):
    with pytest.raises(BugFormAccessError) as exc:
        parse_bug_create_form(page)
    assert exc.value.reason == reason


def test_parse_ajax_story_items_and_login_expiry():
    text = json.dumps([{"text": {"html": "<span>SR</span> 7421:样地规划"}, "hint": "7421:样地规划", "value": 7421}])
    assert parse_ajax_items(text, "story") == [{"value": "7421", "text": "7421:样地规划"}]
    with pytest.raises(BugFormAccessError):
        parse_ajax_items('{"result":false,"load":"login"}', "story")


def test_safe_remote_only_allows_same_site_ajax_paths():
    base = "http://zt.example/zentao"
    assert zentao_bug_form._safe_remote(base, "/zentao/story-ajaxGetProductStories-15-0-0-0-false-active-0-full-0-2033.html")
    for bad in ("http://evil/zentao/story-ajaxX.html", "/zentao/bug-ajaxGetProductCases-15-0-{search}-0-0.html",
                "/zentao/user-logout.html", "/zentao/story-ajaxX.html?x=1"):
        assert zentao_bug_form._safe_remote(base, bad) is None


def test_create_page_path_uses_ipd56_param_form():
    assert zentao_bug_form._create_page_path(15) == "bug-create-15.html"
    assert zentao_bug_form._create_page_path(15, 134, 2033) == "bug-create-15-0-projectID=134,executionID=2033.html"


def test_sanitize_steps_keeps_formatting_and_drops_active_content():
    dirty = ('<p onclick="x()" class="MsoNormal">a<script>alert(1)</script><b>粗</b>'
             '<span style="color:#dc2626;font-family:宋体;background:url(x)">红</span>'
             '<img src="javascript:1"><img src="data:image/png;base64,xx">'
             '<img src="http://zt/zentao/file-read-1.png" style="width:60%" onerror="x()">'
             '<a href="javascript:alert(1)">坏</a><a href="https://ok.example/">好</a></p><style>p{}</style><iframe>x</iframe>')
    clean = sanitize_steps_html(dirty)
    assert "<script" not in clean and "onclick" not in clean and "onerror" not in clean
    assert "javascript:" not in clean and "data:image" not in clean and "iframe" not in clean and "宋体" not in clean
    assert '<span style="color:#dc2626">红</span>' in clean
    assert '<img src="http://zt/zentao/file-read-1.png" style="width:60%">' in clean
    assert '<a href="https://ok.example/">好</a>' in clean
    assert "<b>粗</b>" in clean


# ── 路由 ───────────────────────────────────────────────────────────────────────

def _user(db_session) -> User:
    row = User(username="zb_user", password_hash="x", role=UserRole.ADMIN, display_name="测试")
    db_session.add(row)
    db_session.commit()
    db_session.refresh(row)
    db_session.add(UserZentaoBinding(user_id=row.id, base_url="http://zt.example/zentao",
                                     zentao_account="chenwenbo", token_value="token"))
    db_session.commit()
    return row


def _client(db_session, user) -> TestClient:
    app = FastAPI()
    app.include_router(zentao_bug_actions.router)
    app.dependency_overrides[get_current_user] = lambda: user

    def _db():
        yield db_session
    app.dependency_overrides[get_db] = _db
    return TestClient(app)


class _FormClient:
    web_login = object()

    def __init__(self):
        self.created = []
        self.uploads = []

    def get_execution_context(self, execution_id):
        raise AssertionError("产品应从本地 Bug 反查，不该问禅道")

    def create_bug(self, product_id, body):
        self.created.append((product_id, body))
        return {"id": 34999}

    def upload_file(self, data, name, content_type, object_type="bug", object_id=0):
        self.uploads.append((name, object_type, object_id, len(data)))
        return {"id": 600 + len(self.uploads)}


def test_create_meta_returns_form_with_local_product_and_suggested_build(db_session, monkeypatch):
    user = _user(db_session)
    major = Version(version_no="s40416", version_type=VersionType.MAJOR, zentao_execution_id=2033, zentao_project_id=134)
    db_session.add(major)
    db_session.commit()
    minor = Version(version_no="4.0.4.16.261124_fm(40416008)", version_type=VersionType.MINOR, parent_id=major.id,
                    zentao_build_id=5329)
    db_session.add_all([minor, BugTracking(major_version_id=major.id, source_type=BugSourceType.MANUAL, bug_id="b#1",
                                           zentao_bug_id="1", zentao_product_id="15", created_by_id=user.id)])
    db_session.commit()
    seen = {}

    def _read(login, product, project, execution, fresh=False):
        seen.update(product=product, project=project, execution=execution, fresh=fresh)
        return parse_bug_create_form(FORM_HTML)

    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda *a: _FormClient())
    monkeypatch.setattr(zentao_bug_actions, "read_bug_create_form", _read)
    client = _client(db_session, user)
    data = client.get(f"/zentao/bugs/create-meta?major_version_id={major.id}&minor_version_id={minor.id}").json()
    assert seen == {"product": 15, "project": 134, "execution": 2033, "fresh": False}
    assert data["meta_scope"] == "form" and data["create_access"]["ok"] is True
    assert data["selected_product_id"] == 15 and data["selected_execution_id"] == 2033
    assert data["suggested"]["openedBuild"] == ["5329"]
    assert "os" in data["form"]["fields"]


def test_create_meta_reports_access_denied_from_form(db_session, monkeypatch):
    user = _user(db_session)

    def _deny(*a, **k):
        raise BugFormAccessError("access_denied")

    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda *a: _FormClient())
    monkeypatch.setattr(zentao_bug_actions, "read_bug_create_form", _deny)
    data = _client(db_session, user).get("/zentao/bugs/create-meta?product_id=391").json()
    assert data["create_access"]["ok"] is False
    assert "无权访问产品 391" in data["create_access"]["message"]


def test_create_bug_forwards_all_ipd56_fields_to_v2(db_session, monkeypatch):
    user = _user(db_session)
    major = Version(version_no="s40416", version_type=VersionType.MAJOR)
    db_session.add(major)
    db_session.commit()
    minor = Version(version_no="b", version_type=VersionType.MINOR, parent_id=major.id, zentao_build_id=5329)
    db_session.add(minor)
    db_session.commit()
    fake = _FormClient()
    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda *a: fake)
    resp = _client(db_session, user).post("/zentao/bugs", json={
        "product_id": 15, "project_id": 134, "execution_id": 2033, "title": "全字段", "deadline": "2026-12-31",
        "severity": 2, "pri": 1, "bug_type": "others", "assigned_to": "chenwenbo",
        "opened_build": ["5329", "trunk", "5329"], "module_id": "671", "story_id": "7421", "task_id": "21872",
        "case_id": "5100", "plan_id": "652", "os": ["android", "ios", "bad value"], "browser": ["chrome"],
        "mailto": ["chenwenbo", "wangchao"], "keywords": " 分享 ", "injection": "code", "identify": "functional",
        "color": "#2dbdb2", "steps": '<p>步骤<script>x</script><img src="/zentao/file-read-9.png"></p>',
        "major_version_id": major.id,
    })
    assert resp.status_code == 200, resp.text
    body = fake.created[0][1]
    assert body["openedBuild"] == ["5329", "trunk"]
    assert body["os"] == "android,ios" and body["browser"] == "chrome" and body["mailto"] == "chenwenbo,wangchao"
    assert (body["module"], body["story"], body["task"], body["case"], body["plan"]) == (671, 7421, 21872, 5100, 652)
    assert body["injection"] == "code" and body["identify"] == "functional" and body["color"] == "#2dbdb2"
    assert body["keywords"] == "分享" and body["deadline"] == "2026-12-31"
    assert "<script" not in body["steps"] and 'src="/zentao/file-read-9.png"' in body["steps"]
    row = db_session.query(BugTracking).filter_by(zentao_bug_id="34999").one()
    assert row.found_minor_version_id == minor.id  # 发现版本按影响版本对应的本地小版本
    assert resp.json()["zentao_bug_url"].endswith("/bug-view-34999.html")


def test_create_bug_drops_invalid_optional_values(db_session, monkeypatch):
    user = _user(db_session)
    fake = _FormClient()
    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda *a: fake)
    resp = _client(db_session, user).post("/zentao/bugs", json={
        "product_id": 15, "title": "x", "deadline": "2026-12-31", "color": "red;x", "module_id": "abc",
        "injection": "a b", "story_id": "0",
    })
    assert resp.status_code == 200
    body = fake.created[0][1]
    assert not {"color", "module", "injection", "story"} & set(body)


def test_upload_attachments_goes_to_v2_files_per_file(db_session, monkeypatch):
    user = _user(db_session)
    fake = _FormClient()
    monkeypatch.setattr(zentao_bug_actions, "_get_client", lambda *a: fake)
    files = [("files", ("log.txt", b"hello", "text/plain")), ("files", ("evil.php", b"x", "text/plain")),
             ("files", ("empty.txt", b"", "text/plain"))]
    data = _client(db_session, user).post("/zentao/bugs/34999/files", files=files).json()
    assert data["uploaded"] == 1 and data["total"] == 3
    assert fake.uploads == [("log.txt", "bug", 34999, 5)]
    reasons = {r["name"]: r.get("error") for r in data["results"] if not r["ok"]}
    assert "evil.php" in reasons and "empty.txt" in reasons


def test_similar_bugs_ranks_close_titles_within_major(db_session):
    user = _user(db_session)
    major = Version(version_no="m", version_type=VersionType.MAJOR)
    other = Version(version_no="o", version_type=VersionType.MAJOR)
    db_session.add_all([major, other])
    db_session.commit()
    for i, (mid, title) in enumerate([(major.id, "分享功能在华为手机上无法使用"), (major.id, "导出报表格式错误"),
                                      (other.id, "分享功能在华为手机上无法使用")]):
        db_session.add(BugTracking(major_version_id=mid, source_type=BugSourceType.MANUAL, bug_id=f"b#{i}",
                                   zentao_bug_id=str(100 + i), zentao_bug_title=title, created_by_id=user.id))
    db_session.commit()
    client = _client(db_session, user)
    items = client.get("/zentao/bugs/similar", params={"title": "华为手机分享功能无法使用", "major_version_id": major.id}).json()["items"]
    assert [i["zentao_bug_id"] for i in items] == ["100"]
    assert client.get("/zentao/bugs/similar", params={"title": "短"}).json()["items"] == []


def test_create_cases_searches_local_mirror(db_session):
    from app.models.zentao_testcase_mirror import ZentaoTestCaseMirror

    user = _user(db_session)
    db_session.add_all([
        ZentaoTestCaseMirror(zentao_case_id="c#5100", zentao_case_numeric_id=5100, zentao_product_id=15, title="分享-微信"),
        ZentaoTestCaseMirror(zentao_case_id="c#5101", zentao_case_numeric_id=5101, zentao_product_id=15, title="导出"),
        ZentaoTestCaseMirror(zentao_case_id="c#5102", zentao_case_numeric_id=5102, zentao_product_id=16, title="分享-QQ"),
    ])
    db_session.commit()
    client = _client(db_session, user)
    assert [i["value"] for i in client.get("/zentao/bugs/create-cases", params={"product_id": 15, "q": "分享"}).json()["items"]] == ["5100"]
    assert [i["value"] for i in client.get("/zentao/bugs/create-cases", params={"product_id": 15, "q": "5101"}).json()["items"]] == ["5101"]
