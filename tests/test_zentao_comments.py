"""预览弹窗：历史记录归一化、任务完整详情、添加备注（含附件）。数据形状取自禅道 IPD 5.6 实际返回。"""
import json
from email import message_from_bytes
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import zentao_comments, zentao_hydrate
from app.models import AuditLog
from app.services import zentao_comment_service, zentao_web_session as web
from app.services.zentao_client_service import ZentaoClient
from app.services.zentao_normalizer import normalize_actions
from tests.test_zentao_bug_actions import _create_user

USERS = {"alice": "爱丽丝", "bob": "鲍勃"}


def _file(file_id, title, **extra):
    return {"id": str(file_id), "title": title, "extension": title.rsplit(".", 1)[-1], "size": "2048", "deleted": "0", **extra}


def _action(action_id, action, actor="alice", **extra):
    return {"id": action_id, "action": action, "actor": actor, "date": "2026-12-23 10:00:00", "comment": "",
            "files": [], "extra": "", "history": [], **extra}


def test_actions_show_names_files_and_field_changes():
    rows = normalize_actions({
        "1": _action(1, "assigned", extra="bob", history=[
            {"field": "assignedTo", "old": "爱丽丝", "new": "鲍勃", "diff": ""},
            {"field": "title", "old": '说"明"', "new": "说&quot;明&quot;", "diff": "001- x"}]),
        "2": _action(2, "commented", comment="a.docx,b.png", files={"7": _file(7, "a.docx"), "8": _file(8, "b.png")},
                     history=[{"field": "addDiff", "old": "", "new": "", "diff": "a.docx"}]),
        "3": _action(3, "linkparenttask", extra="<a href='/zentao/task-view-9.json'  >#9 父任务</a>\n"),
        "4": _action(4, "started", extra="autobychild"),
        "5": _action(5, "resolved", extra="fixed"),
        "6": _action(6, "commented", comment='第一行\n第二行 <img src="/zentao/file-read-55.png">'),
        "7": _action(7, "commented", comment="第一行\n1 < 2"),
        "8": _action(8, "edited", history=[{"field": "steps", "old": "<p>旧</p>", "new": "<p>新</p>", "diff": "x"},
                                           {"field": "addDiff", "old": "", "new": "", "diff": "log.zip"}]),
    }, USERS)
    by_id = {r["id"]: r for r in rows}
    assert by_id[1]["actor"] == "爱丽丝" and by_id[1]["action_zh"] == "指派给 鲍勃"
    assert [(c["label"], c["old"], c["new"]) for c in by_id[1]["changes"]] == [("指派给", "爱丽丝", "鲍勃")]
    # 只传附件：不重复显示自动生成的文件名备注和「新增附件」
    assert by_id[2]["comment"] == "" and by_id[2]["changes"] == []
    assert [(f["url"], f["is_image"], f["size"]) for f in by_id[2]["files"]] == [
        ("/zentao/files/7", False, 2048), ("/zentao/files/8", True, 2048)]
    assert by_id[3]["action_zh"] == "关联父任务 #9 父任务"
    assert by_id[4]["action_zh"] == "开始"
    assert by_id[5]["action_zh"] == "解决（修复）"
    assert 'src="/zentao/files/55"' in by_id[6]["comment"]
    assert by_id[7]["comment"] == "第一行<br>1 < 2"
    assert [(c["label"], c["old"], c["new"], c["long"]) for c in by_id[8]["changes"]] == [
        ("重现步骤", "旧", "新", True), ("新增附件", "", "log.zip", False)]


def test_task_detail_includes_story_files_children_and_history(monkeypatch):
    client = ZentaoClient("https://z.invalid/zentao", "t")
    v2 = {"id": "42", "name": "测试任务", "status": "doing", "type": "test", "parent": "9", "parentName": "父任务",
          "openedBy": "bob", "story": "7", "storyTitle": "需求标题", "storyStatus": "active", "storyVersion": "1",
          "latestStoryVersion": "2", "storySpec": '<img src="/zentao/file-read-5.png">', "storyVerify": "<p>通过</p>",
          "storyFiles": {"6": _file(6, "规格.xlsx")},
          "files": {"8": _file(8, "演示.zip"), "10": _file(10, "已删.zip", deleted="1")},
          "children": {"43": {"id": 43, "name": "子", "status": "wait", "assignedTo": "alice"}}}
    page = {"task": {"id": 42, "name": "旧名"}, "users": USERS, "execution": {"name": "s4050"},
            "linkedBugs": {"3": {"id": 3, "title": "关联 Bug"}}, "actions": {"1": _action(1, "opened", "bob")}}
    monkeypatch.setattr(client, "get_task", lambda i: v2)
    monkeypatch.setattr(client, "get_page", lambda p: page if p == "task-view-42.json" else None)
    monkeypatch.setattr(zentao_hydrate, "_get_client_ctx", lambda u, db: (client, "https://z.invalid/zentao"))
    data = zentao_hydrate.get_task_detail(42, SimpleNamespace(id=1), None)
    assert (data["name"], data["parent_name"], data["opened_by"], data["execution"]) == ("测试任务", "父任务", "鲍勃", "s4050")
    story = data["story_detail"]
    assert (story["id"], story["title"], story["status_zh"], story["version"]) == (7, "需求标题", "激活", "2")
    assert story["spec"] == '<img src="/zentao/files/5">' and story["files"][0]["title"] == "规格.xlsx"
    assert [f["title"] for f in data["files"]] == ["演示.zip"]
    assert data["children"] == [{"id": 43, "name": "子", "status": "wait", "assigned_to": "爱丽丝"}]
    assert data["linked_bugs"] == [{"id": 3, "title": "关联 Bug"}]
    assert data["actions"][0]["action_zh"] == "创建" and not data["history_unavailable"]

    monkeypatch.setattr(client, "get_page", lambda p: None)
    data = zentao_hydrate.get_task_detail(42, SimpleNamespace(id=1), None)
    assert data["history_unavailable"] and data["story_detail"]["title"] == "需求标题"


class FakeZentao:
    """页面 JSON + 备注表单；reply 决定提交后的响应。"""

    def __init__(self, reply="success", save=True, keep_files=True):
        self.reply, self.save, self.keep_files = reply, save, keep_files
        self.actions = {"1": _action(1, "opened")}
        self.posts = []

    def __call__(self, request):
        if request.method == "GET":
            assert request.url.path == "/zentao/task-view-42.json"
            data = {"task": {"id": 42}, "users": USERS, "actions": self.actions}
            return httpx.Response(200, json={"status": "success", "data": json.dumps(data)})
        assert request.url.path == "/zentao/action-comment-task-42.html"
        parts = message_from_bytes(b"Content-Type: " + request.headers["content-type"].encode() + b"\r\n\r\n" + request.read()).get_payload()
        fields = [(p.get_param("name", header="content-disposition"), p.get_filename(), p.get_payload(decode=True)) for p in parts]
        self.posts.append(fields)
        if self.save:
            files = [f for f in fields if f[0] == "files[]"] if self.keep_files else []
            comment = next(f[2].decode() for f in fields if f[0] == "actioncomment")
            self.actions["2"] = _action(2, "commented", "bob", comment="别人同时写的")
            self.actions["3"] = _action(3, "commented", comment=comment,
                                        files={str(i): _file(i, f"f{i}.txt") for i, _ in enumerate(files, 70)})
        if self.reply == "timeout":
            raise httpx.ReadTimeout("slow")
        if self.reply == "fail":
            return httpx.Response(200, json={"result": "fail", "message": {"actioncomment": ["不能为空"]}})
        if self.reply == "html":
            return httpx.Response(200, text="<html>denied</html>")
        return httpx.Response(200, json={"status": "success", "closeModal": True})


@pytest.fixture
def commenter(db_session, monkeypatch):
    user = _create_user(db_session)

    def start(**kwargs):
        fake = FakeZentao(**kwargs)
        session = httpx.Client(transport=httpx.MockTransport(fake))
        monkeypatch.setattr(web, "_FILE_SESSIONS", {})
        monkeypatch.setattr(web, "_open_web_session", lambda login: session)
        monkeypatch.setattr(zentao_comment_service, "get_user_zentao_web_login",
                            lambda uid, db: web.ZentaoWebLogin("https://z.invalid/zentao", "Alice", "pw"))
        app = FastAPI()
        app.include_router(zentao_comments.router)
        app.dependency_overrides[get_db] = lambda: db_session
        app.dependency_overrides[get_current_user] = lambda: user
        return fake, TestClient(app)
    return start


def _post(http, comment="", files=(), path="/zentao/tasks/42/comments"):
    return http.post(path, data={"comment": comment}, files=[("files", f) for f in files] or None)


def test_comment_with_files_is_saved_as_the_user(commenter, db_session):
    fake, http = commenter()
    r = _post(http, "第一行 <b>\n第二行", [("a.txt", b"aaa", "text/plain"), ("b.log", b"bb", "text/plain")])
    assert r.status_code == 200, r.text
    fields = fake.posts[0]
    assert len(fake.posts) == 1
    assert ("actioncomment", None, "<p>第一行 &lt;b&gt;</p><p>第二行</p>".encode()) in fields
    assert [(n, name, data) for n, name, data in fields if n == "files[]"] == [
        ("files[]", "a.txt", b"aaa"), ("files[]", "b.log", b"bb")]
    data = r.json()
    assert data["action_id"] == 3 and not data["warning"]  # 认的是本人那条，不是别人同时写的
    assert len(data["actions"][-1]["files"]) == 2 and data["actions"][-1]["actor"] == "爱丽丝"
    row = db_session.query(AuditLog).filter(AuditLog.action == "zentao_comment.create").one()
    assert row.target_id == "42" and "files=2/2" in row.detail and "第一行" not in row.detail


def test_file_only_comment_uses_file_names(commenter):
    fake, http = commenter()
    assert _post(http, "  ", [("a.txt", b"a", "text/plain")]).status_code == 200
    assert ("actioncomment", None, b"a.txt") in fake.posts[0]


def test_timeout_after_saving_is_recognised_and_never_resent(commenter):
    fake, http = commenter(reply="timeout")
    r = _post(http, "备注")
    assert r.status_code == 200 and r.json()["action_id"] == 3 and len(fake.posts) == 1


@pytest.mark.parametrize("reply", ["timeout", "html"])
def test_unconfirmed_result_asks_to_check_first(commenter, reply):
    fake, http = commenter(reply=reply, save=False)
    r = _post(http, "备注")
    assert r.status_code == 502 and r.headers["X-Operation-Outcome"] == "unknown" and "不要直接重复提交" in r.json()["detail"]
    assert len(fake.posts) == 1


def test_rejection_and_lost_files_are_reported(commenter):
    _, http = commenter(reply="fail", save=False)
    r = _post(http, "备注")
    assert r.status_code == 422 and "不能为空" in r.json()["detail"]
    _, http = commenter(keep_files=False)
    data = _post(http, "备注", [("a.txt", b"a", "text/plain")]).json()
    assert data["warning"] and "0/1" in data["message"]


def test_invalid_input_never_reaches_zentao(commenter):
    fake, http = commenter()
    assert _post(http, " ").status_code == 400
    assert _post(http, "x", [("a.php", b"a", "text/plain")]).status_code == 400
    assert _post(http, "x", [("a.txt", b"", "text/plain")]).status_code == 400
    assert _post(http, "x", path="/zentao/stories/42/comments").status_code == 422
    assert fake.posts == []


def test_expired_session_relogs_before_anything_is_sent(commenter, monkeypatch):
    fake, http = commenter()
    good = web._open_web_session(None)
    expired = httpx.Client(transport=httpx.MockTransport(lambda r: (_ for _ in ()).throw(web._SessionExpired("x"))))
    sessions = [expired, good]
    monkeypatch.setattr(web, "_open_web_session", lambda login: sessions.pop(0))
    monkeypatch.setattr(web, "_retire_file_session", lambda *a: None)
    assert _post(http, "备注").status_code == 200 and len(fake.posts) == 1
