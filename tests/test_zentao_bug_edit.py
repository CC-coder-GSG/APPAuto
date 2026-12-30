"""修改禅道 Bug：编辑页解析、只改动过的字段、冲突拦截、附件、本地同步。页面结构取自 IPD 5.6 的 bug-edit-{id}.html。"""
import html
import json
from email import message_from_bytes

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import zentao_bug_actions as routes
from app.models import AuditLog, BugTracking, Version
from app.models.enums import BugSourceType, VersionType
from app.models.stage5 import BugStage5Record
from app.services import zentao_web_session as web
from app.services.zentao_bug_edit import (
    BugEditError, clean_changes, form_for_client, parse_bug_edit_form, zentao_steps_html,
)
from tests.test_zentao_bug_actions import _create_user

BASE = "https://z.invalid/zentao"
USERS = {"alice": "爱丽丝", "bob": "鲍勃", "closed": "Closed"}
MULTI = {"openedBuild", "os", "browser", "mailto"}
ZERO = {"plan", "case", "task", "duplicateBug", "testtask"}
STEPS = ('<p style="font-size:14px;font-family:宋体">[步骤]</p>\n<p><img src="/zentao/file-read-7.png" alt="" />&nbsp;</p>'
         '<video src="/zentao/file-read-8.mp4" controls="controls"></video>')


def _bug(**extra):
    return {
        "id": 42, "title": '标题 "A" & B', "status": "active", "deleted": "0", "steps": STEPS, "color": "", "product": 15,
        "module": 3, "plan": 0, "case": 0, "type": "codeerror", "severity": 3, "pri": 2, "assignedTo": "alice",
        "deadline": None, "os": "", "browser": "", "mailto": "bob", "project": 134, "execution": 1875, "story": 0, "task": 0,
        "openedBuild": "5328", "resolvedBy": "", "resolvedDate": None, "resolvedBuild": "", "resolution": "",
        "duplicateBug": 0, "closedBy": "", "closedDate": None, "testtask": 0, "keywords": "k", "feedbackBy": "",
        "notifyEmail": "", "openedBy": "bob", "openedDate": "2026-11-01 10:00:00", "lastEditedBy": "bob",
        "lastEditedDate": "2026-11-02 10:00:00",
        "files": {"7": {"id": 7, "title": "日志.txt", "extension": "txt", "size": 2048, "deleted": "0"}}, **extra}


def _page(bug):
    esc = lambda v: html.escape(str(v), quote=True)  # noqa: E731
    out = [f'<html><script>const bug = {json.dumps(bug, ensure_ascii=False)};\n'
           'window.config={"requiredFields":"title,openedBuild"}</script>'
           f'<form class="x" action="/zentao/bug-edit-{bug["id"]}.html" method="post" zui-create-ajaxForm>']
    for name in ("title", "keywords", "feedbackBy", "notifyEmail"):
        out.append(f'<input type="text" name="{name}" value="{esc(bug[name])}" />')
    out.append(f'<input type="hidden" name="id" value="{bug["id"]}"><input type="hidden" name="uid" value="u1">'
               '<input type="hidden" name="uid" value="u1">')
    labels = {"product": {"15": "测量大师", "16": "其他"}, "assignedTo": USERS, "openedBuild": {"5328": "4.0.5", "trunk": "主干"},
              "mailto": USERS, "resolvedBy": USERS}
    for name in ("color", "product", "module", "plan", "case", "type", "severity", "pri", "assignedTo", "deadline", "os",
                 "browser", "mailto", "project", "execution", "story", "task", "openedBuild", "resolvedBy", "resolvedDate",
                 "resolvedBuild", "resolution", "duplicateBug", "closedBy", "closedDate", "testtask"):
        cfg = {"name": f"{name}[]" if name in {"openedBuild", "os", "mailto"} else name, "defaultValue": bug[name],
               "multiple": name in MULTI, "emptyValue": "0," if name in ZERO else "",
               "disabled": name == "assignedTo" and bug["status"] == "closed",
               "items": [{"text": t, "value": v} for v, t in labels.get(name, {}).items()]}
        out.append(f'<div zui-create zui-create-picker="{esc(json.dumps(cfg, ensure_ascii=False))}"></div>')
    out.append(f'<div zui-create-picker="{esc(json.dumps({"name": "contactList", "items": []}))}"></div>'
               f'<div zui-create-picker="{esc(json.dumps({"disabled": True, "defaultValue": "bob"}))}"></div>')
    out.append(f'<zen-editor name="steps"><article slot="content">{bug["steps"]}</article></zen-editor></form></html>')
    return "".join(out)


class FakeZentao:
    """编辑页 + 提交 + 详情页。save=False 表示禅道没有落库；before_post 模拟别人抢先修改。"""

    def __init__(self, bug=None, reply="success", save=True, readback=True):
        self.bug, self.reply, self.save, self.readback = bug or _bug(), reply, save, readback
        self.posts = []

    def __call__(self, request):
        path = request.url.path
        if request.method == "GET" and path == "/zentao/bug-edit-42.html":
            return httpx.Response(200, text=_page(self.bug), headers={"content-type": "text/html"})
        if request.method == "GET" and path == "/zentao/bug-view-42.json":
            if not self.readback:
                return httpx.Response(500, text="x")
            return httpx.Response(200, json={"status": "success", "data": json.dumps({"bug": self.bug, "users": USERS})})
        assert (request.method, path) == ("POST", "/zentao/bug-edit-42.html"), path
        assert request.headers["x-requested-with"] == "XMLHttpRequest"
        parts = message_from_bytes(
            b"Content-Type: " + request.headers["content-type"].encode() + b"\r\n\r\n" + request.read()).get_payload()
        fields = [(p.get_param("name", header="content-disposition"), p.get_filename(), p.get_payload(decode=True).decode())
                  for p in parts]
        self.posts.append(fields)
        if self.save:
            new = {}
            for name, filename, value in fields:
                key = name.removesuffix("[]")
                if filename is None and key in self.bug and key != "files":
                    new[key] = ",".join(filter(None, [new.get(key, ""), value])) if key in MULTI else value
            self.bug = {**self.bug, **new, "lastEditedBy": "alice", "lastEditedDate": "2026-12-29 09:00:00"}
            if new.get("closedBy"):
                self.bug["status"] = "closed"
            elif new.get("resolution"):
                self.bug["status"] = "resolved"
            else:
                self.bug["status"] = "active"
        if self.reply == "timeout":
            raise httpx.ReadTimeout("slow")
        if self.reply == "fail":
            return httpx.Response(200, json={"result": "fail", "message": {"title": ["『标题』不能为空"]}})
        return httpx.Response(200, json={"result": "success", "load": "bug-view-42.html"})

    def post(self):
        assert len(self.posts) == 1
        out = {}
        for name, filename, value in self.posts[0]:
            out.setdefault(name, []).append(filename or value)
        return out


@pytest.fixture
def editor(db_session, monkeypatch):
    user = _create_user(db_session)
    events = []
    monkeypatch.setattr(routes, "_notify_bug_status", lambda db, zt, status, user: events.append((zt, status)))

    def start(fake=None):
        fake = fake or FakeZentao()
        session = httpx.Client(transport=httpx.MockTransport(fake))
        monkeypatch.setattr(web, "_FILE_SESSIONS", {})
        monkeypatch.setattr(web, "_open_web_session", lambda login: session)
        monkeypatch.setattr(routes, "get_user_zentao_web_login", lambda uid, db: web.ZentaoWebLogin(BASE, "Alice", "pw"))
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[get_db] = lambda: db_session
        app.dependency_overrides[get_current_user] = lambda: user
        client = TestClient(app)
        client.events = events
        return fake, client
    return start


def _save(client, form, changes, files=None, **extra):
    payload = {"changes": changes, "tokens": form["tokens"], **extra}
    return client.post("/zentao/bugs/42/edit", data={"payload": json.dumps(payload)}, files=files or None)


def _local(db, **extra):
    major = Version(version_no="4.0.5.0", version_type=VersionType.MAJOR)
    db.add(major)
    db.flush()
    row = BugTracking(**{"major_version_id": major.id, "source_type": BugSourceType.MANUAL, "bug_id": "b#42", "zentao_bug_id": "42",
                         "zentao_bug_title": "旧标题", "zentao_live_status": "active", "zentao_product_id": "15",
                         "zentao_story_id": 9, "zentao_linked_case_id": "u#9", "created_by_id": 1, **extra})
    db.add(row)
    db.commit()
    return row


def test_form_exposes_current_values_options_and_files(editor):
    _, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    assert form["values"]["title"] == '标题 "A" & B'
    assert form["values"]["openedBuild"] == ["5328"] and form["values"]["mailto"] == ["bob"] and form["values"]["os"] == []
    assert form["values"]["plan"] == "" and form["values"]["product"] == "15"
    assert form["required"] == ["title", "openedBuild"] and "contactList" not in form["fields"]
    assert form["last_edited_by"] == "鲍勃"
    assert form["files"] == [{"id": 7, "title": "日志.txt", "extension": "txt", "size": 2048, "url": "/zentao/files/7"}]
    assert "font-size:14px" in form["values"]["steps"].replace(" ", "") and "<video" in form["values"]["steps"]
    assert not {"id", "uid"} & set(form["values"])


def test_only_changed_fields_differ_from_what_zentao_already_has(editor, db_session):
    fake, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    # 打开窗口后别人改了严重程度：没被我改到的字段要用禅道最新值提交，不能被旧值盖回去
    fake.bug["severity"] = 1
    res = _save(client, form, {"title": "  新 标题 ", "pri": "1", "mailto": []}, comment="第一行\n<b>")
    assert res.status_code == 200, res.text
    assert res.json()["changed"] == ["Bug标题", "优先级", "抄送给"] and res.json()["warning"] is False
    post = fake.post()
    assert post["title"] == ["新 标题"] and post["pri"] == ["1"] and post["severity"] == ["1"]
    assert post["mailto[]"] == [""] and post["os[]"] == [""] and post["browser[]"] == [""] and post["openedBuild[]"] == ["5328"]
    assert post["plan"] == ["0"] and post["resolution"] == [""] and post["uid"] == ["u1"] and post["id"] == ["42"]
    assert post["steps"] == [STEPS] and post["comment"] == ["<p>第一行</p><p>&lt;b&gt;</p>"]
    assert "contactList" not in post
    log = db_session.query(AuditLog).filter_by(action="zentao_bug.edit").one()
    assert log.target_id == "42" and "优先级" in log.detail


def test_same_field_changed_by_someone_else_is_a_conflict(editor):
    fake, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    fake.bug.update(pri=4, lastEditedDate="2026-12-29 08:30:00")
    res = _save(client, form, {"pri": "1"})
    assert res.status_code == 409 and "优先级" in res.json()["detail"] and "鲍勃 2026-12-29 08:30" in res.json()["detail"]
    assert not fake.posts
    fake.bug["pri"] = 1  # 别人改成了同一个值：不算冲突，也不用再提交
    res = _save(client, form, {"pri": "1"})
    assert res.status_code == 200 and "没有需要保存的修改" in res.json()["message"] and not fake.posts


def test_attachments_add_delete_rename(editor):
    fake, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    res = _save(client, form, {}, files=[("files", ("new.log", b"abc", "text/plain"))], rename_files={7: "改名.txt", 99: "x"})
    assert res.status_code == 200, res.text
    post = fake.post()
    assert post["files[]"] == ["new.log"] and post["renameFiles[7]"] == ["改名.txt"] and "renameFiles[99]" not in post
    assert res.json()["changed"] == ["附件"]

    fake, client = editor()
    res = _save(client, form, {}, delete_files=[7, 99], rename_files={7: "改名.txt"})
    post = fake.post()
    assert post["deleteFiles[7]"] == ["7"] and "deleteFiles[99]" not in post and "renameFiles[7]" not in post
    assert _save(client, form, {}, files=[("files", ("a.php", b"abc", "text/plain"))]).status_code == 400
    assert _save(client, form, {}, rename_files={7: " "}).status_code == 422


@pytest.mark.parametrize("changes,word", [
    ({"title": ""}, "Bug标题"), ({"openedBuild": []}, "影响版本"), ({"status": "closed"}, "不支持"), ({"uid": "x"}, "不支持"),
    ({"pri": "<x>"}, "优先级"), ({"deadline": "明天"}, "截止日期"), ({"openedBuild": "5328"}, "影响版本"),
    ({"product": "a"}, "产品"), ({"title": "长" * 256}, "255"), ({"resolvedDate": "2026-13-01"}, "解决日期"),
])
def test_invalid_values_are_rejected_before_posting(editor, changes, word):
    fake, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    res = _save(client, form, changes)
    assert res.status_code == 422 and word in res.json()["detail"], res.text
    assert not fake.posts


def test_closed_bug_keeps_assignee_locked(editor):
    fake, client = editor(FakeZentao(_bug(status="closed", assignedTo="closed", closedBy="bob", resolution="fixed")))
    form = client.get("/zentao/bugs/42/edit-form").json()
    assert form["fields"]["assignedTo"]["disabled"] is True
    assert _save(client, form, {"assignedTo": "alice"}).status_code == 409 and not fake.posts
    assert _save(client, form, {"title": "只改标题"}).status_code == 200
    assert "assignedTo" not in fake.post()


def test_local_row_follows_the_saved_bug(editor, db_session):
    row = _local(db_session)
    fake, client = editor()
    form = client.get("/zentao/bugs/42/edit-form").json()
    res = _save(client, form, {"title": "新标题", "assignedTo": ""})
    assert res.status_code == 200, res.text
    db_session.refresh(row)
    assert row.zentao_bug_title == "新标题" and row.zentao_sync_message == "通过平台修改 Bug"
    assert row.zentao_assigned_to_account is None and row.zentao_story_id is None and row.zentao_linked_case_id is None
    assert client.events == [(42, "active")]


def test_clearing_closed_info_reopens_locally(editor, db_session):
    row = _local(db_session, zentao_live_status="closed", closed=True, zentao_assigned_to_account="closed")
    db_session.add(BugStage5Record(bug_tracking_id=row.id, user_id=row.created_by_id, test_done=True, resolution="fixed"))
    db_session.commit()
    _, client = editor(FakeZentao(_bug(status="closed", closedBy="bob", closedDate="2026-12-01 10:00:00", resolution="fixed",
                                       resolvedBy="alice", assignedTo="alice")))
    form = client.get("/zentao/bugs/42/edit-form").json()
    res = _save(client, form, {"closedBy": "", "closedDate": "", "resolution": "", "resolvedBy": ""})
    assert res.status_code == 200 and res.json()["status"] == "active", res.text
    db_session.refresh(row)
    assert row.closed is False and row.zentao_live_status == "active"
    assert db_session.query(BugStage5Record).one().test_done is False


def test_unclear_results_are_not_reported_as_saved(editor):
    # 超时但禅道已保存：回读确认后按成功处理，不重复提交
    fake, client = editor(FakeZentao(reply="timeout"))
    form = client.get("/zentao/bugs/42/edit-form").json()
    assert _save(client, form, {"pri": "1"}).status_code == 200 and len(fake.posts) == 1
    # 超时且没有保存
    fake, client = editor(FakeZentao(reply="timeout", save=False))
    res = _save(client, form, {"pri": "1"})
    assert res.status_code == 502 and res.headers["x-operation-outcome"] == "unknown" and len(fake.posts) == 1
    # 禅道明确拒绝
    fake, client = editor(FakeZentao(reply="fail", save=False))
    res = _save(client, form, {"pri": "1"})
    assert res.status_code == 422 and "『标题』不能为空" in res.json()["detail"]
    # 说成功但值没变：提示核对
    fake, client = editor(FakeZentao(save=False))
    res = _save(client, form, {"pri": "1"})
    assert res.status_code == 200 and res.json()["warning"] is True and "优先级" in res.json()["message"]
    # 明确成功但回读失败：仍算成功
    fake, client = editor(FakeZentao(readback=False))
    assert _save(client, form, {"pri": "1"}).status_code == 200


def test_unavailable_pages_have_clear_messages():
    alert = "<html><script>window.alert('Bug不存在。')</script>"
    for page, status in ((alert, 404), ("<div>user-deny</div>", 403), ("", 502), (_page(_bug(deleted="1")), 409)):
        with pytest.raises(BugEditError) as exc:
            parse_bug_edit_form(page, 42)
        assert exc.value.status == status


def test_steps_keep_format_but_not_scripts():
    value = ('<p style="font-size:14px; position:fixed; background:url(x)" onclick="x()">a</p><script>x</script>'
             f'<img src="{BASE}/file-read-9.png"><img src="/zentao/file-read-10.jpg" alt="">'
             '<a href="javascript:x">b</a><video controls src="/zentao/file-read-8.mp4"></video>')
    out = zentao_steps_html(value, BASE)
    assert "font-size:14px" in out.replace(" ", "") and "position" not in out and "url(" not in out
    assert "onclick" not in out and "script" not in out
    # 禅道靠「站内相对地址 + 空格」识别自己的图片
    assert 'src="/zentao/file-read-9.png" ' in out and 'src="/zentao/file-read-10.jpg" ' in out
    assert "<video" in out and "/zentao/file-read-8.mp4" in out
    assert clean_changes({"color": "#ff0000", "resolvedDate": "2026-12-01T10:20", "deadline": None}, BASE) == {
        "color": "#ff0000", "resolvedDate": "2026-12-01 10:20:00", "deadline": ""}


def test_search_options_and_case_labels(editor, db_session):
    _local(db_session)
    _local(db_session, zentao_bug_id="421", bug_id="b#421", zentao_bug_title="点库崩溃")
    _local(db_session, zentao_bug_id="43", bug_id="b#43", zentao_bug_title="点库删除", zentao_deleted=True)
    _, client = editor(FakeZentao(_bug(duplicateBug=421, case=88, resolution="duplicate")))
    items = client.get("/zentao/bugs/search-options", params={"product_id": 15, "q": "42", "exclude": 42}).json()["items"]
    assert items == [{"value": "421", "text": "421:点库崩溃"}]
    assert [i["value"] for i in client.get("/zentao/bugs/search-options", params={"product_id": 15, "q": "点库"}).json()["items"]] == ["421"]
    fields = client.get("/zentao/bugs/42/edit-form").json()["fields"]
    assert fields["duplicateBug"]["items"] == [{"value": "421", "text": "421:点库崩溃"}]
    assert fields["case"]["items"] == [{"value": "88", "text": "#88"}]


def test_round_trip_of_untouched_form_is_lossless():
    form = parse_bug_edit_form(_page(_bug()), 42)
    assert form_for_client(form)["tokens"] == parse_bug_edit_form(_page(_bug()), 42).tokens
    rows = dict(form.payload(form.values))
    assert rows["steps"] == STEPS and rows["title"] == '标题 "A" & B' and rows["module"] == "3" and rows["deadline"] == ""
