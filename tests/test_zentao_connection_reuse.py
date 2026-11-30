"""禅道交互提速（2026-11-30）：共享网页会话、会话失效安全重试、Token 读页面跳过、v2 连接池。"""
from __future__ import annotations

import httpx
import pytest

import app.services.zentao_client_service as zcs
import app.services.zentao_web_session as web
from app.services.zentao_v2_protocol import ZentaoAPIError

LOGIN = web.ZentaoWebLogin("http://z.example/zentao", "alice", "secret")


def _session_client(handler, opened):
    """与 _open_web_session 相同的钩子配置，传输层换成 MockTransport。"""
    def factory(login):
        state = {"ready": True}
        opened.append(login.account)
        return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True,
                            event_hooks={"response": [web._expiry_hook(state)]})
    return factory


def test_page_reads_share_one_logged_in_session(monkeypatch):
    opened, seen = [], []

    def handler(request):
        seen.append(request.url.path)
        return httpx.Response(200, json={"status": "success", "data": '{"task":{"id":1}}'})

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    for _ in range(3):
        assert web.request_page_via_web(LOGIN, "task-view-1.json") == {"task": {"id": 1}}
    assert opened == ["alice"]  # 只登录一次，不再每次登录 + 登出
    assert all("logout" not in p for p in seen)


def test_expired_session_relogs_in_once_before_anything_ran(monkeypatch):
    opened, posts = [], []

    def handler(request):
        if request.method == "POST":
            posts.append(len(opened))
            if len(opened) == 1:  # 第一次会话已过期：禅道回登录提示，未执行
                return httpx.Response(200, json={"result": False, "load": "login"})
            return httpx.Response(200, json={"result": "success"})
        return httpx.Response(200, text="<html></html>")

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    assert web.pause_task_via_web(LOGIN, 7, comment="x") == {"result": "success"}
    assert opened == ["alice", "alice"]
    assert posts == [1, 2]  # 过期那次没执行，新会话只提交一次


def test_redirect_to_login_counts_as_expired(monkeypatch):
    opened = []

    def handler(request):
        if len(opened) == 1:
            return httpx.Response(302, headers={"location": "/zentao/user-login-xx.html"})
        return httpx.Response(200, json={"status": "success", "data": '{"ok":1}'})

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    assert web.request_page_via_web(LOGIN, "bug-view-1.json") == {"ok": 1}
    assert len(opened) == 2


def test_session_expiring_mid_flow_is_not_replayed(monkeypatch):
    opened, posts = [], []

    def handler(request):
        if request.method == "GET":  # 表单页正常应答过 → 之后失效就不能再自动重做
            return httpx.Response(200, text='<input name="uid" value="u1">')
        posts.append(1)
        return httpx.Response(200, json={"result": False, "load": "login"})

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    with pytest.raises(web.ZentaoWebSessionError) as exc:
        web.close_task_via_web(LOGIN, 7, comment="x")
    assert exc.value.outcome_unknown is True
    assert posts == [1] and opened == ["alice"]


def test_page_write_timeout_still_reports_unknown_without_retry(monkeypatch):
    opened, posts = [], []

    def handler(request):
        posts.append(1)
        raise httpx.ReadTimeout("lost")

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    with pytest.raises(ZentaoAPIError) as exc:
        web.request_page_via_web(LOGIN, "bug-assignTo-8.json", data={"assignedTo": "bob"})
    assert exc.value.outcome_unknown and posts == [1]


def test_token_page_reads_are_skipped_after_first_denial(monkeypatch):
    token_calls, web_calls = [], []
    client = zcs.ZentaoClient("http://z.example/zentao", "tok", account="alice", web_login=LOGIN)
    monkeypatch.setattr(client, "_get_page_with_token", lambda path, params=None: token_calls.append(path))
    monkeypatch.setattr(web, "request_page_via_web",
                        lambda login, path, params=None: web_calls.append(path) or {"ok": path})
    assert client.get_page("bug-view-1.json") == {"ok": "bug-view-1.json"}
    assert client.get_page("bug-view-2.json") == {"ok": "bug-view-2.json"}
    assert token_calls == ["bug-view-1.json"]  # 第二次不再白等 Token 的 302
    assert web_calls == ["bug-view-1.json", "bug-view-2.json"]


def test_token_page_reads_still_used_without_web_login(monkeypatch):
    client = zcs.ZentaoClient("http://z.example/zentao", "tok", account="alice")
    calls = []
    monkeypatch.setattr(client, "_get_page_with_token", lambda path, params=None: calls.append(path) or {"users": {}})
    zcs._mark_token_pages_denied(client.base_url)
    client.get_page("bug-activate-1.json")
    assert calls == ["bug-activate-1.json"]


def test_v2_requests_go_through_the_shared_pool(monkeypatch):
    sent = []

    def fake_request(method, url, **kwargs):
        sent.append((method, url))
        return httpx.Response(200, json={"status": "success", "bug": {"id": 5}},
                              request=httpx.Request(method, url))

    monkeypatch.setattr(zcs._POOL, "request", fake_request)
    client = zcs.ZentaoClient("http://z.example/zentao", "tok", account="alice")
    assert client.get("bugs/5")["id"] == 5
    assert sent == [("GET", "http://z.example/zentao/api.php/v2/bugs/5")]


def test_session_lifetime_is_60min_idle_and_4h_max():
    assert web._FILE_SESSION_TTL == 3600 and web._SESSION_MAX_AGE == 4 * 3600


def test_same_account_with_different_password_never_shares_a_session(monkeypatch):
    opened = []

    def handler(request):
        return httpx.Response(200, json={"status": "success", "data": '{"ok":1}'})

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    other = web.ZentaoWebLogin("http://z.example/zentao", "alice", "wrong-password")
    web.request_page_via_web(LOGIN, "bug-view-1.json")
    web.request_page_via_web(other, "bug-view-1.json")
    web.request_page_via_web(LOGIN, "bug-view-2.json")
    assert opened == ["alice", "alice"]  # 错误密码要自己登录（会失败），不能借用已登录的会话


def test_rebinding_drops_cached_sessions(monkeypatch):
    opened, retired = [], []

    def handler(request):
        return httpx.Response(200, json={"status": "success", "data": '{"ok":1}'})

    monkeypatch.setattr(web, "_open_web_session", _session_client(handler, opened))
    monkeypatch.setattr(web, "_retire_file_session", lambda client, base: retired.append(base))
    web.request_page_via_web(LOGIN, "bug-view-1.json")
    assert web.drop_web_sessions("http://z.example/zentao/", "bob") == 0
    assert web.drop_web_sessions("http://z.example/zentao/", "alice") == 1
    web.request_page_via_web(LOGIN, "bug-view-1.json")
    assert opened == ["alice", "alice"] and retired == ["http://z.example/zentao"]


def test_binding_routes_drop_sessions(db_session, monkeypatch):
    import app.api.routes.zentao_binding as routes
    from app.models import User

    dropped = []
    monkeypatch.setattr(routes, "drop_web_sessions", lambda base, account: dropped.append((base, account)))
    monkeypatch.setattr(routes, "encrypt_password", lambda pwd: "cipher")
    user = User(username="u1", password_hash="x")
    db_session.add(user)
    db_session.commit()
    payload = routes.ZentaoBindingUpdatePayload(base_url="http://z.example/zentao", zentao_account="alice",
                                                zentao_password="p1")
    routes.upsert_my_binding(payload, current_user=user, db=db_session)
    payload2 = routes.ZentaoBindingUpdatePayload(base_url="http://z.example/zentao", zentao_account="carol",
                                                 zentao_password="p2")
    routes.upsert_my_binding(payload2, current_user=user, db=db_session)
    routes.delete_my_binding(current_user=user, db=db_session)
    assert ("http://z.example/zentao", "alice") in dropped        # 改绑：旧账号的会话作废
    assert dropped[-1] == ("http://z.example/zentao", "carol")    # 解绑：当前账号的会话作废
