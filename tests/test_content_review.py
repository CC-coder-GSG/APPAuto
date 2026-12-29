from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.content_review_service as crs
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import AuditLog, User, UserRole

AUDIT = "4112db4e-01dc-48a8-8e49-4ac8b99b5878"
KEY = "platform-test-key"


def _item(**extra):
    return {
        "document_id": 8, "audit_id": AUDIT, "title": "如何选择测试数据", "gate_status": "review",
        "flags": ["2/ABSOLUTE_CLAIM", "TERM_unit test"], "errors": [], "review": None, **extra,
    }


@pytest.fixture()
def review(db_session, monkeypatch):
    """假的 QA Learn：记录收到的请求，按 replies[op] 应答。"""
    db_session.add_all([
        User(username="boss", password_hash=User.hash_password("pass"), role=UserRole.ADMIN),
        User(username="member", password_hash=User.hash_password("pass"), role=UserRole.USER),
    ])
    db_session.commit()
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/review")
    monkeypatch.setattr(settings, "qa_learn_api_key", KEY)
    calls, replies = [], {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-QA-Platform-Key"] == KEY
        body = json.loads(request.content)
        calls.append(body)
        reply = replies[body["op"]]
        if isinstance(reply, Exception):
            raise reply
        return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json=reply)

    real_init = crs.ContentReviewService.__init__

    def init(self, db):
        real_init(self, db, lambda **kw: httpx.Client(transport=httpx.MockTransport(handler), **kw))

    monkeypatch.setattr(crs.ContentReviewService, "__init__", init)

    def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db
    client = TestClient(app)

    def login(name, mobile=False):
        r = client.post("/auth/token", data={"username": name, "password": "pass"},
                        headers={"X-Client-Type": "mobile"} if mobile else None)
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    class Ctx:
        pass

    ctx = Ctx()
    ctx.client, ctx.calls, ctx.replies, ctx.login, ctx.db = client, calls, replies, login, db_session
    yield ctx
    app.dependency_overrides.pop(get_db, None)


def test_only_admin_can_review(review):
    member = review.login("member")
    url = f"/content-review/audits/{AUDIT}/decision"
    assert review.client.get("/content-review/items").status_code == 401
    assert review.client.get("/content-review/items", headers=member).status_code == 403
    assert review.client.get("/content-review/items/8", headers=member).status_code == 403
    assert review.client.post(url, headers=member, json={"decision": "allow", "reason": "可以"}).status_code == 403
    assert review.calls == []


def test_not_configured_makes_no_request(review, monkeypatch):
    monkeypatch.setattr(settings, "qa_learn_api_key", "")
    boss = review.login("boss")
    assert review.client.get("/content-review/items", headers=boss).json() == {"configured": False, "pending_count": 0, "items": []}
    assert review.client.get("/content-review/items/8", headers=boss).status_code == 503
    assert review.calls == []


def test_list_and_detail_are_readable(review):
    boss = review.login("boss", mobile=True)
    done = {"decision": "allow", "reviewer": "omniqa:3:张:三", "reason": "准确", "reviewed_at": "2026-12-29T00:00:00Z"}
    review.replies["list"] = {"status": "ok", "pending_count": 1, "items": [_item(), _item(document_id=7, review=done)]}
    data = review.client.get("/content-review/items?status=all", headers=boss).json()
    assert review.calls[-1] == {"op": "list", "filter": "all"}
    assert data["pending_count"] == 1
    assert data["items"][1]["review"]["reviewer"] == "张:三"
    assert [f["section"] for f in data["items"][0]["flags"]] == [2, None]
    assert data["items"][0]["flags"][0]["label"] == "绝对化表述"
    assert "unit test" in data["items"][0]["flags"][1]["hint"]

    sections = [{"source_md": "A", "translated_md": "甲"}, {"source_md": "guarantees", "translated_md": "保证"}]
    review.replies["detail"] = {"status": "ok", "item": _item(sections=sections, siblings=[_item(document_id=7, review=done)])}
    item = review.client.get("/content-review/items/8", headers=boss).json()
    assert item["sections"][0] == {"no": 1, "source": "A", "target": "甲", "flags": []}
    assert item["sections"][1]["flags"][0]["code"] == "ABSOLUTE_CLAIM"
    assert item["siblings"][0]["document_id"] == 7

    review.replies["detail"] = {"status": "not_found"}
    assert review.client.get("/content-review/items/9", headers=boss).status_code == 404


def test_decision_sends_verified_identity_and_is_logged_once(review):
    boss = review.login("boss")
    url = f"/content-review/audits/{AUDIT}/decision"
    review.replies["decide"] = {"status": "saved", "item": _item(gate_status="ready")}
    body = {"decision": "allow", "reason": "  原文就是 guarantees  ", "user_id": 999, "username": "forged"}
    assert review.client.post(url, headers=boss, json=body).json()["status"] == "saved"
    me = review.db.query(User).filter_by(username="boss").one()
    assert review.calls[-1] == {
        "op": "decide", "audit_id": AUDIT, "decision": "allow", "reason": "原文就是 guarantees", "user_id": me.id, "username": "boss",
    }
    review.replies["decide"] = {"status": "already_saved", "review": {}}
    assert review.client.post(url, headers=boss, json=body).status_code == 200
    logs = review.db.query(AuditLog).filter_by(action="content_review.allow").all()
    assert len(logs) == 1 and logs[0].actor_id == me.id and logs[0].target_id == "8"


@pytest.mark.parametrize("payload", [{"decision": "allow", "reason": "   "}, {"decision": "approve", "reason": "可以"}, {"decision": "reject"}])
def test_invalid_decision_is_rejected_locally(review, payload):
    r = review.client.post(f"/content-review/audits/{AUDIT}/decision", headers=review.login("boss"), json=payload)
    assert r.status_code == 422
    assert review.calls == []


@pytest.mark.parametrize("reply,code,text", [
    ({"status": "conflict", "review": {"decision": "reject", "reviewer": "omniqa:5:李四"}}, 409, "李四"),
    ({"status": "stale"}, 409, "刷新"),
    ({"status": "not_reviewable", "gate_status": "blocked"}, 409, "不需要"),
    ({"status": "bad_request"}, 400, "理由"),
    ({"status": "surprise"}, 502, "无法识别"),
    (["not a dict"], 502, "无法识别"),
    (httpx.Response(200, text="<html>"), 502, "无法识别"),
    (httpx.Response(403, json={"message": KEY}), 502, "403"),
    (httpx.ConnectError(f"boom {KEY}"), 502, "连不上"),
    (httpx.ReadTimeout("slow"), 502, "连不上"),
])
def test_upstream_problems_are_explained_without_leaking_the_key(review, reply, code, text):
    review.replies["decide"] = reply
    r = review.client.post(f"/content-review/audits/{AUDIT}/decision", headers=review.login("boss"), json={"decision": "allow", "reason": "可以"})
    assert r.status_code == code and text in r.json()["detail"]
    assert KEY not in r.text
    assert review.db.query(AuditLog).filter(AuditLog.action.like("content_review.%")).count() == 0


def test_revision_sends_only_changes_and_is_logged(review):
    boss, member = review.login("boss"), review.login("member")
    url = f"/content-review/audits/{AUDIT}/revision"
    body = {"title": "新标题", "edits": [{"no": 2, "text": "改后"}], "notes": [{"en": "arid node", "zh": "贫瘠节点"}], "username": "forged"}
    assert review.client.post(url, headers=member, json=body).status_code == 403
    assert review.calls == []
    review.replies["revise"] = {"status": "revised", "document_id": 12, "translation_version": "2.1.0-r1"}
    r = review.client.post(url, headers=boss, json=body)
    assert r.status_code == 201 and r.json()["document_id"] == 12
    me = review.db.query(User).filter_by(username="boss").one()
    assert review.calls[-1] == {
        "op": "revise", "audit_id": AUDIT, "user_id": me.id, "username": "boss", "title": "新标题",
        "edits": [{"no": 2, "text": "改后"}], "notes": [{"en": "arid node", "zh": "贫瘠节点", "note": ""}],
    }
    log = review.db.query(AuditLog).filter_by(action="content_review.revise").one()
    assert log.target_id == "12" and "sections=[2]" in log.detail
    review.client.post(url, headers=boss, json={"edits": [{"no": 1, "text": "只改一段"}]})
    assert "notes" not in review.calls[-1] and "title" not in review.calls[-1]


@pytest.mark.parametrize("body", [{}, {"edits": [{"no": 1, "text": "  "}]}, {"edits": [{"no": 0, "text": "x"}]}, {"notes": [{"en": "x", "zh": "y" * 41}]}])
def test_invalid_revision_is_rejected_locally(review, body):
    r = review.client.post(f"/content-review/audits/{AUDIT}/revision", headers=review.login("boss"), json=body)
    assert r.status_code == 422 and review.calls == []


@pytest.mark.parametrize("status,code", [("not_reviewable", 409), ("stale", 409), ("bad_request", 400), ("odd", 502)])
def test_revision_conflicts_are_explained(review, status, code):
    review.replies["revise"] = {"status": status}
    r = review.client.post(f"/content-review/audits/{AUDIT}/revision", headers=review.login("boss"), json={"title": "新"})
    assert r.status_code == code
    assert review.db.query(AuditLog).filter_by(action="content_review.revise").count() == 0
