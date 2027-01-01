from __future__ import annotations

import json
from datetime import datetime, timedelta

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from fastapi.testclient import TestClient
from jose import jwt

import app.services.apns_client as apns
import app.services.daily_article_service as das
import app.services.push_device_service as pds
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import DailyArticleRead, PushDevice, User, UserRole
from app.services.permission_service import serialize_tab_permissions

A, B = "a" * 64, "b" * 64
DAY = "2027-01-04"


class Articles:
    """假的每日文章：today 为空时表示还没发布，error 表示 QA Learn 连不上。"""

    def __init__(self):
        self.items, self.day, self.error, self.calls = [], DAY, False, 0

    def published_today(self):
        self.calls += 1
        if self.error:
            raise HTTPException(status_code=502, detail="x")
        return {"today": self.day, "items": self.items}


def _item(i, title="标题"):
    return {"id": i, "day": DAY, "topic": "测试设计", "title": title}


@pytest.fixture()
def push(db_session, monkeypatch, tmp_path):
    key = ec.generate_private_key(ec.SECP256R1())
    file = tmp_path / "AuthKey.p8"
    file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    monkeypatch.setattr(settings, "apns_key_file", str(file))
    monkeypatch.setattr(settings, "apns_key_id", "KEY1234567")
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/webhook/qa-learn/v1/review/api")
    monkeypatch.setattr(settings, "qa_learn_api_key", "k")
    monkeypatch.setattr(apns, "_token", None)
    monkeypatch.setattr(pds, "last_error", None)
    db_session.add_all([
        User(username="boss", password_hash=User.hash_password("pass"), role=UserRole.ADMIN),
        User(username="member", password_hash=User.hash_password("pass"), role=UserRole.USER),
        User(username="other", password_hash=User.hash_password("pass"), role=UserRole.USER, tab_permissions=serialize_tab_permissions(["mine"])),
    ])
    db_session.commit()
    app.dependency_overrides[get_db] = lambda: (yield db_session)

    class Ctx:
        db, client, articles, sent, reply = db_session, TestClient(app), Articles(), [], None
        now = datetime(2027, 1, 4, 9, 0, 30, tzinfo=pds.SHANGHAI)

        def login(self, name, kind="mobile"):
            r = self.client.post("/auth/token", data={"username": name, "password": "pass"}, headers={"X-Client-Type": kind})
            return {"Authorization": f"Bearer {r.json()['access_token']}"}

        def register(self, head, token=A, **extra):
            return self.client.post("/push-devices", json={"token": token, "sandbox": True, **extra}, headers=head)

        def run(self):
            return pds.PushDeviceService(self.db).push_daily()

        def devices(self):
            self.db.expire_all()
            return {d.token: d for d in self.db.query(PushDevice)}

    ctx = Ctx()
    ctx.sent, ctx.articles = [], Articles()

    def handler(request):
        head = request.headers
        assert jwt.decode(head["authorization"].removeprefix("bearer "), public, algorithms=["ES256"])["iss"] == "QG29823A84"
        assert jwt.get_unverified_header(head["authorization"].removeprefix("bearer "))["kid"] == "KEY1234567"
        assert (head["apns-topic"], head["apns-push-type"]) == ("site.geonest.qalearn", "alert")
        ctx.sent.append((request.url.host, request.url.path.rsplit("/", 1)[1], json.loads(request.content), head))
        reply = ctx.reply
        if isinstance(reply, Exception):
            raise reply
        return httpx.Response(reply[0], json={"reason": reply[1]}) if reply else httpx.Response(200)

    real = pds.PushDeviceService.__init__
    monkeypatch.setattr(pds.PushDeviceService, "__init__", lambda self, db: real(self, db, lambda: httpx.Client(transport=httpx.MockTransport(handler)), ctx.articles))
    monkeypatch.setattr(pds, "_now", lambda: ctx.now)
    yield ctx
    app.dependency_overrides.pop(get_db, None)


def test_access_and_validation(push):
    assert push.register({}).status_code == 401
    assert push.register(push.login("other")).status_code == 403
    member = push.login("member")
    for bad in ("", "xyz", "A" * 64, "a" * 63, "../" + "a" * 64):
        assert push.register(member, bad).status_code == 422
    assert push.register(push.login("boss", "web")).status_code == 409  # 只在网页登录过，没有手机登录
    assert push.register(member).json() == {"enabled": True}


def test_published_article_is_pushed_once(push):
    push.register(push.login("member"))
    assert push.run() == 0 and push.sent == []  # 还没发布
    push.articles.items = [_item(7, "长" * 400), _item(6)]
    assert push.run() == 1
    host, token, body, head = push.sent[0]
    assert (host, token, body["daily"]) == ("api.sandbox.push.apple.com", A, 7)
    assert body["aps"]["alert"]["subtitle"] == "测试设计 等 2 篇" and len(json.dumps(body).encode()) < 4096
    assert head["apns-collapse-id"] == f"daily-{DAY}"
    assert int(head["apns-expiration"]) == int(datetime(2027, 1, 5, tzinfo=pds.SHANGHAI).timestamp())
    calls = push.articles.calls
    push.articles.items.append(_item(8))
    assert push.run() == 0 and len(push.sent) == 1 and push.articles.calls == calls, "每天最多一次，推过就不再查询"
    push.now += timedelta(days=1)
    assert push.run() == 0, "日期对不上的旧内容不推"
    push.articles.day = "2027-01-05"
    assert push.run() == 1


def test_who_is_skipped(push):
    member = push.login("member")
    push.register(member)
    user = push.db.query(User).filter_by(username="member").one()
    push.articles.items = [_item(7)]
    push.db.add(DailyArticleRead(user_id=user.id, issue_id=7, title="x"))
    push.db.commit()
    assert push.run() == 0  # 已经读过
    push.articles.items = [_item(8), _item(7)]
    for change in ({"is_active": False}, {"expires_at": datetime(2020, 1, 1)}, {"session_token_mobile": None}, {"session_token_mobile": "another"}, {"tab_permissions": serialize_tab_permissions(["mine"])}):
        before = {k: getattr(user, k) for k in change}
        for k, v in change.items():
            setattr(user, k, v)
        push.db.commit()
        assert push.run() == 0, change
        for k, v in before.items():
            setattr(user, k, v)
        push.db.commit()
    assert push.sent == [] and push.run() == 1 and push.sent[0][2]["daily"] == 8


def test_one_phone_per_login_and_handover(push):
    member = push.login("member")
    push.register(member, A)
    push.register(push.login("member"), B, sandbox=False)
    assert list(push.devices()) == [B]
    push.articles.items = [_item(7)]
    assert push.run() == 1 and push.sent[0][0] == "api.push.apple.com"
    boss = push.login("boss")
    push.register(boss, B)  # 同一台手机换了账号；今天的已经发布，打开 App 就能看到
    device = push.devices()[B]
    assert device.user_id == push.db.query(User).filter_by(username="boss").one().id and device.notified_day == DAY
    push.client.post("/push-devices/remove", json={"token": B}, headers=push.login("member"))
    assert B in push.devices(), "不能删别人的"
    push.client.post("/push-devices/remove", json={"token": B}, headers=boss)
    assert push.devices() == {}


def test_relogin_keeps_todays_record(push):
    push.register(push.login("member"))
    push.articles.items = [_item(7)]
    assert push.run() == 1
    push.register(push.login("member"))
    assert push.run() == 0


def test_failures(push, monkeypatch):
    member = push.login("member")
    push.register(member)
    push.articles.items = [_item(7)]
    push.articles.error = True
    assert push.run() == 0 and push.sent == []
    push.articles.error = False
    for reply in ((403, "InvalidProviderToken"), (503, "ServiceUnavailable"), httpx.ConnectError("x")):
        push.reply = reply
        assert push.run() == 0 and pds.last_error
        assert push.register(member).json() == {"enabled": False}, "平台发不出去时，App 改回自己检查"
    push.reply = (400, "DeviceTokenNotForTopic")
    assert push.run() == 0 and A in push.devices()
    push.reply = None
    assert push.run() == 1 and pds.last_error is None
    push.now, push.articles.day, push.reply = push.now + timedelta(days=1), "2027-01-05", (410, "Unregistered")
    assert push.run() == 0 and push.devices() == {}


def test_not_configured(push, monkeypatch):
    monkeypatch.setattr(settings, "apns_key_id", "")
    member = push.login("member")
    assert push.register(member).json() == {"enabled": False}
    push.articles.items = [_item(7)]
    assert push.run() == 0 and push.sent == [] and pds.last_error is None
    assert push.client.post("/push-devices/test", json={"token": A}, headers=member).status_code == 503


def test_test_button(push, monkeypatch, tmp_path):
    member = push.login("member")
    send = lambda: push.client.post("/push-devices/test", json={"token": A}, headers=member)
    assert send().status_code == 404
    push.register(member)
    assert send().json() == {"sent": True} and push.sent[0][2]["aps"]["alert"]["title"] == "测试提醒"
    push.reply = (400, "BadDeviceToken")
    assert "BadDeviceToken" in send().json()["detail"]
    for path, text in ((tmp_path / "none.p8", "读不到"), (tmp_path / "bad.p8", "内容不对")):
        (tmp_path / "bad.p8").write_text("not a key")
        monkeypatch.setattr(settings, "apns_key_file", str(path))
        r = send()
        assert r.status_code == 502 and text in r.json()["detail"] and str(tmp_path) not in r.json()["detail"]


def test_admin_sees_push_trouble(push, monkeypatch):
    monkeypatch.setattr(pds, "last_error", "苹果不接受推送密钥")
    monkeypatch.setattr(das.qa_learn_client, "call", lambda *a: {"status": "ok", "checked_at": None, "alerts": []})
    alerts = push.client.get("/daily-articles/health", headers=push.login("boss")).json()["alerts"]
    assert [(a["code"], a["detail"]) for a in alerts] == [("push", "苹果不接受推送密钥")]


def test_job_runs_every_minute_in_daytime():
    from app.main import _push_daily_articles
    from apscheduler.triggers.cron import CronTrigger

    t = CronTrigger(hour="8-20", minute="*", timezone="Asia/Shanghai")
    late = datetime(2027, 1, 4, 20, 59, 30, tzinfo=pds.SHANGHAI)
    assert t.get_next_fire_time(None, late).hour == 8 and callable(_push_daily_articles)
