from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.learning_steer_service as lss
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import AuditLog, User, UserRole

TOPIC = {"active": True, "level_min": 1, "level_max": 2, "directions": [12], "allow_code": False, "version": "1767080000000000"}
WRITES = [
    ("put", "/learning-steer/topics/1", TOPIC, "steer_set"),
    ("post", "/learning-steer/queue", {"article_id": 5}, "steer_pin"),
    ("put", "/learning-steer/queue", {"ids": [2, 1], "base": [1, 2]}, "steer_order"),
    ("delete", "/learning-steer/queue/3", None, "steer_drop"),
    ("put", "/learning-steer/articles/5/level", {"level": 1}, "steer_level"),
    ("post", "/learning-steer/published/3/withdraw", {"reason": "译文意思反了"}, "steer_withdraw"),
    ("post", "/learning-steer/published/3/restore", None, "steer_restore"),
    ("put", "/learning-steer/week", {"week": {"1": {"1": 1, "5": 2}, "6": {}}, "version": "17"}, "steer_week"),
    ("put", "/learning-steer/book", {"key": "a" * 32}, "steer_book_push"),
    ("put", "/learning-steer/days/2027-01-04", {"slots": {"1": 2}, "version": ""}, "steer_day"),
    ("put", "/learning-steer/days/2027-01-05", {"slots": {}, "version": ""}, "steer_day"),
    ("put", "/learning-steer/days/2027-01-06", {"slots": None, "version": "18"}, "steer_day"),
    ("put", "/learning-steer/auto", {"score": None, "marks": 0, "version": ""}, "steer_auto"),
    ("put", "/learning-steer/similar/threshold", {"threshold": 88, "base": None}, "steer_similar_set"),
    ("put", "/learning-steer/similar/threshold", {"threshold": None, "base": 88}, "steer_similar_set"),
    ("post", "/learning-steer/similar/decide", {"a": 5, "b": 9, "decision": "duplicate", "keep": 9, "version": ""}, "steer_similar_decide"),
    ("post", "/learning-steer/similar/decide", {"a": 5, "b": 9, "decision": "different", "version": "17"}, "steer_similar_decide"),
    ("post", "/learning-steer/similar/retry", None, "steer_similar_retry"),
]


@pytest.fixture()
def steer(db_session, monkeypatch):
    db_session.add_all([
        User(username="boss", password_hash=User.hash_password("pass"), role=UserRole.ADMIN),
        User(username="member", password_hash=User.hash_password("pass"), role=UserRole.USER),
    ])
    db_session.commit()
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/webhook/qa-learn/v1/review/api")
    monkeypatch.setattr(settings, "qa_learn_api_key", "platform-test-key")
    calls, state = [], {"reply": {"status": "ok"}}

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == settings.qa_learn_review_url and request.headers["X-QA-Platform-Key"] == "platform-test-key"
        calls.append(json.loads(request.content))
        return httpx.Response(200, json=state["reply"])

    real = lss.LearningSteerService.__init__
    monkeypatch.setattr(lss.LearningSteerService, "__init__", lambda self, db: real(self, db, lambda **kw: httpx.Client(transport=httpx.MockTransport(handler), **kw)))
    app.dependency_overrides[get_db] = lambda: (yield db_session)
    client = TestClient(app)

    class Ctx:
        def send(self, method, url, body=None, user="boss"):
            token = client.post("/auth/token", data={"username": user, "password": "pass"}).json()["access_token"]
            return client.request(method, url, headers={"Authorization": f"Bearer {token}"}, **({"json": body} if body is not None else {}))

    ctx = Ctx()
    ctx.client, ctx.calls, ctx.state, ctx.db = client, calls, state, db_session
    yield ctx
    app.dependency_overrides.pop(get_db, None)


def test_admin_only(steer):
    for method, url, body, _ in [("get", "/learning-steer", None, ""), ("get", "/learning-steer/candidates", None, ""), ("get", "/learning-steer/articles/5", None, ""), ("get", "/learning-steer/similar", None, ""), ("get", "/learning-steer/published", None, ""), *WRITES]:
        assert steer.client.request(method, url, **({"json": body} if body else {})).status_code == 401
        assert steer.send(method, url, body, "member").status_code == 403
    assert steer.calls == []


def test_overview(steer, monkeypatch):
    steer.state["reply"] = {"status": "ok", "enabled": False, "topics": [{"id": 1, "steered_by": "omniqa:7:boss"}], "queue": [{"id": 1, "picked_by": "omniqa:7:boss"}, {"id": 2, "picked_by": None}], "auto": {"score": 85, "set_by": "omniqa:7:boss"}, "week_set_by": "omniqa:7:boss", "calendar": [{"day": "2027-01-04", "set_by": "omniqa:7:boss"}, {"day": "2027-01-05", "set_by": None}]}
    d = steer.send("get", "/learning-steer").json()
    assert (d["supported"], d["topics"][0]["steered_by"], [x["picked_by"] for x in d["queue"]]) == (True, "boss", ["boss", None])
    assert d["auto"] == {"score": 85, "set_by": "boss"}
    assert (d["week_set_by"], [x["set_by"] for x in d["calendar"]]) == ("boss", ["boss", None])
    steer.state["reply"] = {"status": "bad_request"}  # 尚未升级的 QA Learn
    assert steer.send("get", "/learning-steer").json() == {"configured": True, "supported": False}
    monkeypatch.setattr(settings, "qa_learn_review_url", "")
    assert steer.send("get", "/learning-steer").json()["configured"] is False
    assert steer.send("post", "/learning-steer/queue", {"article_id": 5}).status_code == 503


def test_article(steer):
    steer.state["reply"] = {"status": "ok", "item": {"article_id": 5, "body": None, "sections": [{"source_md": "Hi", "translated_md": "你好", "x": 1}, {}], "issue": {"id": 2, "status": "planned", "picked_by": "omniqa:7:boss"}}}
    d = steer.send("get", "/learning-steer/articles/5").json()
    assert (d["sections"], d["issue"]["picked_by"]) == ([{"en": "Hi", "zh": "你好"}, {"en": "", "zh": ""}], "boss")
    assert steer.calls == [{"op": "steer_article", "article_id": 5}]
    steer.state["reply"] = {"status": "ok", "item": {"article_id": 5, "body": "# Hi", "sections": None, "issue": None}}
    assert steer.send("get", "/learning-steer/articles/5").json()["sections"] == []
    for status, code in (("not_found", 404), ("bad_request", 503)):
        steer.state["reply"] = {"status": status}
        assert steer.send("get", "/learning-steer/articles/5").status_code == code
    assert steer.send("get", "/learning-steer/articles/0").status_code == 422


def test_writes_carry_operator_and_are_logged(steer):
    steer.state["reply"] = {"status": "ok", "plan": {"dropped": 2}}
    for method, url, body, op in WRITES:
        r = steer.send(method, url, body)
        assert (r.status_code, r.json()) == (200, {"status": "ok", "dropped": 2}), url
        sent = steer.calls[-1]
        assert sent["op"] == op and sent["username"] == "boss" and isinstance(sent["user_id"], int)
    assert steer.calls[0] | TOPIC == steer.calls[0] and steer.calls[0]["topic"] == 1
    assert steer.db.query(AuditLog).filter(AuditLog.action.like("learning_steer.%")).count() == len(WRITES)


def test_day_plan_is_forwarded_exactly(steer):
    """空对象是“这天不推”，null 是“恢复每周安排”，两者不能混。"""
    for slots in ({}, None, {"1": 2, "5": 1}):
        steer.send("put", "/learning-steer/days/2027-01-04", {"slots": slots, "version": "9"})
        assert {k: steer.calls[-1][k] for k in ("day", "slots", "version")} == {"day": "2027-01-04", "slots": slots, "version": "9"}
    n = len(steer.calls)
    r = steer.send("put", "/learning-steer/pace", {"per_day": 3, "base": 1})  # 没更新的 App
    assert r.status_code == 410 and "更新 App" in r.json()["detail"] and len(steer.calls) == n


def test_evaluation_quota_is_optional(steer):
    """旧版手机 App 不带每天评估几篇，不能因此被改掉。"""
    assert steer.send("put", "/learning-steer/topics/1", TOPIC).status_code == 200
    assert "eval_daily" not in steer.calls[-1]
    steer.send("put", "/learning-steer/topics/1", {**TOPIC, "eval_daily": 0})
    assert steer.calls[-1]["eval_daily"] == 0
    n = len(steer.calls)
    assert [steer.send("put", "/learning-steer/topics/1", {**TOPIC, "eval_daily": x}).status_code for x in (-1, 1000, "x")] == [422] * 3
    assert len(steer.calls) == n
    steer.state["reply"] = {"status": "eval_over"}
    r = steer.send("put", "/learning-steer/topics/1", {**TOPIC, "eval_daily": 9})
    assert r.status_code == 409 and "总次数" in r.json()["detail"]


def test_withdraw_and_restore(steer):
    from app.services import daily_article_service as das

    steer.state["reply"] = {"status": "ok", "total": 1, "items": [{"id": 3, "title": "<b>x", "withdrawn_by": "omniqa:7:boss"}, {"id": 2, "withdrawn_by": None}]}
    r = steer.send("get", "/learning-steer/published?offset=20").json()
    assert [x["withdrawn_by"] for x in r["items"]] == ["boss", None] and steer.calls[-1]["offset"] == 20
    steer.state["reply"] = {"status": "ok"}
    das._cache[("list",)] = (0.0, {"status": "ok"})
    assert steer.send("post", "/learning-steer/published/3/withdraw", {"reason": "  译文 \n 反了 "}).status_code == 200
    assert (steer.calls[-1]["issue_id"], steer.calls[-1]["reason"]) == (3, "译文 反了") and not das._cache  # 读者马上看不到
    n = len(steer.calls)
    for body in ({}, {"reason": "短"}, {"reason": "   "}, {"reason": "长" * 201}):
        assert steer.send("post", "/learning-steer/published/3/withdraw", body).status_code == 422
    assert len(steer.calls) == n
    steer.state["reply"] = {"status": "stale"}
    assert "已经撤下" in steer.send("post", "/learning-steer/published/3/withdraw", {"reason": "译错了"}).json()["detail"]
    assert "已经恢复" in steer.send("post", "/learning-steer/published/3/restore").json()["detail"]
    steer.state["reply"] = {"status": "bad_request"}
    assert steer.send("get", "/learning-steer/published").status_code == 503  # 还没有升级的 QA Learn


def test_errors(steer):
    for status, code in (("stale", 409), ("not_found", 404), ("already_published", 409), ("day_full", 409), ("bad_request", 400), ("surprise", 502)):
        steer.state["reply"] = {"status": status}
        assert steer.send("post", "/learning-steer/queue", {"article_id": 5}).status_code == code
    assert steer.db.query(AuditLog).filter(AuditLog.action.like("learning_steer.%")).count() == 0  # 没有生效的不记
    steer.state["reply"] = {"status": "already_pinned"}
    assert steer.send("post", "/learning-steer/queue", {"article_id": 5}).json() == {"status": "ok", "dropped": 0}


def test_push_book(steer):
    key = "a" * 32
    steer.state["reply"] = {"status": "ok", "returned": 3}
    assert steer.send("put", "/learning-steer/book", {"key": key}).status_code == 200
    assert steer.calls[-1]["op"] == "steer_book_push" and steer.calls[-1]["key"] == key
    for status, code, said in (("not_found", 404, "书"), ("stale", 409, "推完或停用")):
        steer.state["reply"] = {"status": status}
        r = steer.send("put", "/learning-steer/book", {"key": key})
        assert r.status_code == code and said in r.json()["detail"]
    steer.state["reply"] = {"status": "ok", "total": 0, "items": []}
    assert steer.send("get", f"/learning-steer/candidates?topic=7&book={key}").status_code == 200
    assert steer.calls[-1] == {"op": "steer_candidates", "topic": 7, "book": key}
    n = len(steer.calls)
    assert steer.send("put", "/learning-steer/book", {"key": "x"}).status_code == 422 and steer.send("get", "/learning-steer/candidates?book=x").status_code == 422 and len(steer.calls) == n


def test_switch(steer):
    for name, on in (("push", True), ("quiz", False)):
        steer.state["reply"] = {"status": "ok"}
        assert steer.send("put", "/learning-steer/switch", {"name": name, "on": on}).status_code == 200
        assert {k: steer.calls[-1][k] for k in ("op", "name", "on")} == {"op": "steer_switch", "name": name, "on": on}
    steer.state["reply"] = {"status": "bad_request"}
    r = steer.send("put", "/learning-steer/switch", {"name": "push", "on": True})
    assert r.status_code == 503 and "没有升级" in r.json()["detail"]
    n = len(steer.calls)
    for body in ({"name": "push"}, {"name": "push", "on": "true"}, {"name": "push", "on": 1}, {"name": "other", "on": True}):
        assert steer.send("put", "/learning-steer/switch", body).status_code == 422
    assert len(steer.calls) == n


def test_candidates_and_bad_input(steer):
    steer.state["reply"] = {"status": "ok", "total": 0, "items": []}
    assert steer.send("get", "/learning-steer/candidates?topic=1&q=%20ab%20&fits=true&offset=20").json() == {"total": 0, "items": []}
    assert steer.calls[-1] == {"op": "steer_candidates", "topic": 1, "q": "ab", "fits": True, "offset": 20}
    n = len(steer.calls)
    for method, url, body in (
        ("get", "/learning-steer/candidates?level=6", None), ("put", "/learning-steer/topics/1", {**TOPIC, "level_min": 3}), ("put", "/learning-steer/topics/1", {"active": True}),
        ("post", "/learning-steer/queue", {"article_id": 0}), ("put", "/learning-steer/queue", {"ids": [1]}), ("put", "/learning-steer/topics/1", {**TOPIC, "version": "x"}), ("put", "/learning-steer/articles/5/level", {"level": 0}),
        *(("put", "/learning-steer/days/2027-01-04", {"slots": x, "version": ""}) for x in ({"1": 0}, {"1": 6}, {"1": 1.5}, {"1": "2"}, {"1": True}, {"0": 1}, {"x": 1}, {"1": 5, "2": 5, "3": 1}, [1])),
        ("put", "/learning-steer/days/2027-02-30", {"slots": {}, "version": ""}), ("put", "/learning-steer/days/2027-01-04", {"version": ""}), ("put", "/learning-steer/days/2027-01-04", {"slots": {}}),
        ("put", "/learning-steer/week", {"week": {"8": {"1": 1}}, "version": ""}), ("put", "/learning-steer/week", {"week": {"1": {"1": 6}}, "version": ""}), ("put", "/learning-steer/week", {"week": {}}),
        ("put", "/learning-steer/auto", {"score": 59, "marks": 0, "version": ""}), ("put", "/learning-steer/auto", {"marks": 0, "version": ""}), ("put", "/learning-steer/auto", {"score": 80, "marks": 21, "version": ""}),
    ):
        assert steer.send(method, url, body).status_code == 422, (method, url)
    assert len(steer.calls) == n


def test_qa_learn_client_reuses_certificates(monkeypatch):
    """每次调用都新建连接，但证书只加载一次。"""
    from app.services import qa_learn_client

    loads = []
    real = qa_learn_client.httpx.create_ssl_context
    monkeypatch.setattr(qa_learn_client.httpx, "create_ssl_context", lambda: loads.append(1) or real())
    qa_learn_client._tls.cache_clear()
    with qa_learn_client.new_client(timeout=1) as a, qa_learn_client.new_client(timeout=1) as b:
        assert a is not b
    assert loads == [1]
    qa_learn_client._tls.cache_clear()


def test_similar_list(steer):
    steer.state["reply"] = {"status": "ok", "total": 2, "threshold": 88, "items": [{"decided_by": "omniqa:7:boss", "a": {"title": "<b>x"}}, {"decided_by": None}], "bands": [{"from": 88, "count": 4}]}
    r = steer.send("get", "/learning-steer/similar?view=decided&offset=20")
    assert r.status_code == 200 and [x["decided_by"] for x in r.json()["items"]] == ["boss", None]
    assert (steer.calls[-1]["op"], steer.calls[-1]["view"], steer.calls[-1]["offset"]) == ("steer_similar", "decided", 20)
    n = len(steer.calls)
    assert [steer.send("get", f"/learning-steer/similar?{q}").status_code for q in ("view=all", "offset=-1", "offset=x")] == [422] * 3
    assert len(steer.calls) == n


def test_similar_writes(steer):
    url, base = "/learning-steer/similar/decide", {"a": 5, "b": 9, "decision": "duplicate", "keep": 9, "version": ""}
    bad = [{"keep": 7}, {"keep": None}, {"b": 5, "keep": 5}, {"decision": "different"}, {"decision": "maybe"}, {"version": "1;x"}, {"a": 0}]
    assert [steer.send("post", url, {**base, **x}).status_code for x in bad] == [422] * len(bad)
    rule = "/learning-steer/similar/threshold"
    assert [steer.send("put", rule, x).status_code for x in ({"threshold": 49, "base": None}, {"threshold": 101, "base": None}, {"threshold": 88}, {"threshold": 88.5, "base": None})] == [422] * 4
    assert steer.calls == []
    assert steer.send("post", url, base).status_code == 200
    sent = steer.calls[-1]
    assert (sent["a"], sent["b"], sent["decision"], sent["keep"], sent["version"]) == (5, 9, "duplicate", 9, "")
    steer.send("post", url, {**base, "decision": "different", "keep": None})
    assert "keep" not in steer.calls[-1]
    steer.send("put", rule, {"threshold": None, "base": 88})
    assert (steer.calls[-1]["threshold"], steer.calls[-1]["base"]) == (None, 88)
    for status, code, word in (("stale", 409, "别人改过"), ("already_published", 409, "已经推送过"), ("not_found", 404, "不在了")):
        steer.state["reply"] = {"status": status}
        r = steer.send("post", url, base)
        assert r.status_code == code and word in r.json()["detail"], (status, r.text)
