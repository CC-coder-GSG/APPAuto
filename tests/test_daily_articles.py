from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.daily_article_service as das
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import DailyArticleRead, User, UserRole
from app.services.permission_service import serialize_tab_permissions

KEY = "platform-test-key"


def _card(i, day="2026-12-30", **extra):
    return {"id": i, "day": day, "topic_id": 1, "topic": "测试设计与方法", "title": f"文章{i}", "url": "https://e.com/a", "license": "CC BY 4.0", **extra}


def _list(*items, **extra):
    return {"status": "ok", "today": "2026-12-30", "state": "published", "publish_at": "09:00", "topics": [], "items": list(items), "more": False, **extra}


@pytest.fixture()
def daily(db_session, monkeypatch):
    """假的 QA Learn：记录收到的请求，按 replies[op] 应答；clock 控制缓存时间。"""
    db_session.add_all([
        User(username="boss", password_hash=User.hash_password("pass"), role=UserRole.ADMIN),
        User(username="member", password_hash=User.hash_password("pass"), role=UserRole.USER),
        User(username="other", password_hash=User.hash_password("pass"), role=UserRole.USER, tab_permissions=serialize_tab_permissions(["mine"])),
    ])
    db_session.commit()
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/webhook/qa-learn/v1/review/api")
    monkeypatch.setattr(settings, "qa_learn_reader_url", "")
    monkeypatch.setattr(settings, "qa_learn_api_key", KEY)
    das.clear_cache()
    calls, replies, clock = [], {"list": _list(_card(3), _card(2, "2026-12-29"))}, [1000.0]
    monkeypatch.setattr(das.time, "monotonic", lambda: clock[0])

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://qa-learn.test/webhook/qa-learn/v1/reader/api"
        assert request.headers["X-QA-Platform-Key"] == KEY
        body = json.loads(request.content)
        calls.append(body)
        reply = replies[body["op"]]
        if isinstance(reply, Exception):
            raise reply
        return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json=reply)

    real_init = das.DailyArticleService.__init__
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(das.DailyArticleService, "__init__", lambda self, db: real_init(self, db, lambda **kw: httpx.Client(transport=transport, **kw)))
    app.dependency_overrides[get_db] = lambda: (yield db_session)
    client = TestClient(app)

    class Ctx:
        def login(self, name):
            r = client.post("/auth/token", data={"username": name, "password": "pass"})
            return {"Authorization": f"Bearer {r.json()['access_token']}"}

    ctx = Ctx()
    ctx.client, ctx.calls, ctx.replies, ctx.clock, ctx.db = client, calls, replies, clock, db_session
    yield ctx
    das.clear_cache()
    app.dependency_overrides.pop(get_db, None)


def test_access(daily):
    member, other = daily.login("member"), daily.login("other")
    assert daily.client.get("/daily-articles").status_code == 401
    for method, url in (("get", "/daily-articles"), ("get", "/daily-articles/today"), ("get", "/daily-articles/3"), ("post", "/daily-articles/3/read")):
        assert getattr(daily.client, method)(url, headers=other).status_code == 403
    for name in ("plan", "health"):
        assert daily.client.get(f"/daily-articles/{name}", headers=member).status_code == 403
    assert daily.calls == []


def test_schedule_is_passed_through(daily):
    member = daily.login("member")
    topics = [{"id": 1, "name": "测试设计与方法", "count": 1, "coming": 1}]
    daily.replies["list"] = _list(_card(3), rest_name="元旦", next_day="2027-01-04", today_topics=topics)
    for url in ("/daily-articles", "/daily-articles/today"):
        d = daily.client.get(url, headers=member).json()
        assert (d["rest_name"], d["next_day"], d["today_topics"]) == ("元旦", "2027-01-04", topics)
    das.clear_cache()
    daily.replies["list"] = _list(_card(3))  # 还没有升级的 QA Learn
    d = daily.client.get("/daily-articles", headers=member).json()
    assert (d["rest_name"], d["next_day"], d["today_topics"]) == (None, None, [])


def test_not_configured(daily, monkeypatch):
    monkeypatch.setattr(settings, "qa_learn_review_url", "")
    member = daily.login("member")
    assert daily.client.get("/daily-articles", headers=member).json()["configured"] is False
    assert daily.client.get("/daily-articles/today", headers=member).json()["unread"] == 0
    assert daily.client.get("/daily-articles/3", headers=member).status_code == 503
    assert daily.calls == []


def test_read_state_is_per_user_and_idempotent(daily):
    member, boss = daily.login("member"), daily.login("boss")
    daily.replies["article"] = {"status": "ok", "item": _card(3, sections=[{"zh": "甲", "en": "A"}], term_notes=[])}
    today = daily.client.get("/daily-articles/today", headers=member).json()
    assert ([x["id"] for x in today["items"]], today["unread"]) == ([3], 1)
    assert daily.client.get("/daily-articles/3", headers=member).json()["read"] is False
    for _ in range(2):
        assert daily.client.post("/daily-articles/3/read", headers=member).json() == {"read": True}
    assert daily.db.query(DailyArticleRead).count() == 1
    assert daily.client.get("/daily-articles/today", headers=member).json()["unread"] == 0
    assert daily.client.get("/daily-articles/today", headers=boss).json()["unread"] == 1
    assert [x["read"] for x in daily.client.get("/daily-articles", headers=member).json()["items"]] == [True, False]
    assert [c["op"] for c in daily.calls] == ["list", "article"]  # 其余都来自缓存


def test_cache_expiry_outage_and_withdrawal(daily):
    member = daily.login("member")
    get = lambda url: daily.client.get(url, headers=member)
    daily.replies["article"] = {"status": "ok", "item": _card(3, sections=[], term_notes=[])}
    assert get("/daily-articles").json()["stale"] is False and get("/daily-articles/3").status_code == 200
    daily.clock[0] += 3600
    daily.replies.update(list=httpx.ConnectError("x"), article=httpx.Response(500))
    assert get("/daily-articles").json()["stale"] is True  # 连不上时用最近一次的内容
    assert get("/daily-articles/3").json()["title"] == "文章3"
    assert get("/daily-articles?topic=2").status_code == 502  # 从没取过的不能编造
    daily.replies["article"] = {"status": "not_found"}
    assert get("/daily-articles/3").status_code == 404
    daily.replies["article"] = httpx.Response(500)
    assert get("/daily-articles/3").status_code == 502  # 已撤下的不会从缓存里再冒出来
    assert daily.client.post("/daily-articles/3/read", headers=member).status_code == 502
    daily.clock[0] += 90000
    assert get("/daily-articles").status_code == 502


def test_paging_and_bad_input(daily):
    member = daily.login("member")
    daily.client.get("/daily-articles?before=3&topic=1", headers=member)
    assert daily.calls[-1] == {"op": "list", "before": 3, "topic": 1}
    for url in ("/daily-articles?before=0", "/daily-articles?topic=x", "/daily-articles/0", "/daily-articles/9999999999"):
        assert daily.client.get(url, headers=member).status_code == 422
    daily.replies["list"] = {"status": "surprise"}
    daily.clock[0] += 3600
    assert daily.client.get("/daily-articles", headers=member).status_code == 502


def test_plan_is_admin_only_and_never_cached(daily):
    boss = daily.login("boss")
    daily.replies["plan"] = {"status": "ok", "enabled": True, "items": [{"id": 1, "stage": "ready"}], "sources": []}
    for _ in range(2):
        plan = daily.client.get("/daily-articles/plan", headers=boss).json()
    assert plan["configured"] is True and plan["items"][0]["stage"] == "ready" and "status" not in plan
    assert [c["op"] for c in daily.calls] == ["plan", "plan"]


def test_health_reports_outage_as_an_alert(daily, monkeypatch):
    boss = daily.login("boss")
    get = lambda: daily.client.get("/daily-articles/health", headers=boss).json()
    alert = {"code": "silent_backup", "level": "error", "title": "没有备份", "detail": "x", "since": None}
    daily.replies["health"] = {"status": "ok", "checked_at": "2026-12-30T09:00:00+08:00", "alerts": [alert]}
    assert get()["alerts"] == [alert]
    for broken in (httpx.ConnectError("x"), httpx.Response(500), httpx.Response(200, text="<html>")):
        daily.replies["health"] = broken  # 每次都重新查，不沿用上次的结果
        assert [(a["code"], a["level"]) for a in get()["alerts"]] == [("unreachable", "error")]
    daily.replies["health"] = {"status": "bad_request"}  # 还没有升级的 QA Learn
    assert get() == {"configured": True, "checked_at": None, "alerts": []}
    monkeypatch.setattr(settings, "qa_learn_review_url", "")
    assert get()["configured"] is False
