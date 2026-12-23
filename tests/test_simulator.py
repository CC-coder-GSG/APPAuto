"""模拟接收机远程控制：代理接入 / 指令转发 / 占用接管 / 审计。"""
from __future__ import annotations

import threading
import time

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.api.routes import simulator
from app.core.config import settings
from app.core.exceptions import AppError
from app.models import AuditLog, User, UserRole
from app.services.auth_service import AuthService
from app.services.simulator_hub import describe_payload, hub

TOKEN = "test-simulator-token"
AGENT = {"X-Simulator-Token": TOKEN}


def _state(*receivers):
    return {"revision": 1, "receivers": [
        {"id": rid, "label": f"手机 {host} · {rid}", "name": "SA2", "serial": "SIM1", "online": True,
         "enabled": True, "last_host": host, "coordinate": {"latitude": 30.0},
         "configuration": {"power": {"battery_a": 90}}}
        for rid, host in receivers]}


@pytest.fixture
def ctx(db_session, monkeypatch):
    monkeypatch.setattr(settings, "simulator_agent_token", TOKEN)
    monkeypatch.setattr(settings, "simulator_claim_ttl_seconds", 300)
    monkeypatch.setattr(settings, "simulator_agent_offline_seconds", 15)
    hub.reset()
    people = {}
    for name, role, kind in (("admin1", UserRole.ADMIN, "internal"), ("alice", UserRole.USER, "internal"),
                             ("bob", UserRole.USER, "internal"), ("partner", UserRole.USER, "external")):
        # 显式给空页签权限：模拟器页对内部账号默认开放，不依赖逐人授权。
        user = User(username=name, password_hash=User.hash_password("testpass123"), role=role,
                    account_type=kind, tab_permissions="[]")
        db_session.add(user)
        db_session.commit()
        token = AuthService.login_with_form(db_session, name, "testpass123")["access_token"]
        people[name] = (user, {"Authorization": f"Bearer {token}"})
    app = FastAPI()
    app.include_router(simulator.router)

    @app.exception_handler(AppError)
    async def app_error(request, error):
        return JSONResponse(status_code=error.status_code, content={"detail": error.message})

    def override_db():
        yield db_session
    app.dependency_overrides[get_db] = override_db
    with TestClient(app) as client:
        yield client, people, db_session
    hub.reset()


def _sync(client, **extra):
    body = {"device_id": "LAPTOP-1", "name": "测试笔记本", "service_online": True,
            "state": _state(("R01", "192.168.1.20"), ("R02", "192.168.1.21")), "schema_hash": "h1"}
    body.update(extra)
    return client.post("/api/simulator/agent/sync", headers=AGENT, json=body)


class FakeAgent:
    """后台线程长轮询取指令并按给定规则回执，模拟笔记本代理。"""

    def __init__(self, client, reply=lambda payload: (True, None)):
        self.client = client
        self.reply = reply
        self.received = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self):
        while not self.stop.is_set():
            r = self.client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=1", headers=AGENT)
            commands = r.json()["commands"]
            if not commands:
                continue
            results = []
            for command in commands:
                self.received.append(command)
                ok, error = self.reply(command["payload"])
                results.append({"id": command["id"], "ok": ok, "error": error})
            self.client.post("/api/simulator/agent/results", headers=AGENT,
                             json={"device_id": "LAPTOP-1", "results": results})

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        self.thread.join(timeout=5)


def test_agent_requires_configured_token(ctx, monkeypatch):
    client, _, _ = ctx
    assert client.post("/api/simulator/agent/sync", json={"device_id": "LAPTOP-1"}).status_code == 401
    assert client.post("/api/simulator/agent/sync", headers={"X-Simulator-Token": "wrong"},
                       json={"device_id": "LAPTOP-1"}).status_code == 401
    monkeypatch.setattr(settings, "simulator_agent_token", "")
    assert _sync(client).status_code == 503


def test_sync_registers_device_and_requests_schema_once(ctx):
    client, people, _ = ctx
    first = _sync(client)
    assert first.status_code == 200, first.text
    assert first.json()["need_schema"] is True
    schema = {"version": 1, "groups": [{"id": "power", "fields": []}]}
    assert _sync(client, schema=schema).json()["need_schema"] is False
    assert _sync(client, state=None, state_unchanged=True).json() == {"ok": True, "need_schema": False, "need_state": False}

    devices = client.get("/api/simulator/devices", headers=people["alice"][1]).json()["devices"]
    assert devices[0]["device_id"] == "LAPTOP-1" and devices[0]["online"] and devices[0]["service_online"]
    assert [r["id"] for r in devices[0]["receivers"]] == ["R01", "R02"]

    detail = client.get("/api/simulator/devices/LAPTOP-1", headers=people["alice"][1]).json()
    assert detail["schema"] == schema and detail["state"]["receivers"][1]["last_host"] == "192.168.1.21"
    again = client.get(f"/api/simulator/devices/LAPTOP-1?state_version={detail['state_version']}&schema_hash=h1",
                       headers=people["alice"][1]).json()
    assert "state" not in again and "schema" not in again


def test_page_is_open_to_internal_accounts_only(ctx):
    client, people, _ = ctx
    _sync(client)
    assert client.get("/api/simulator/devices", headers=people["bob"][1]).status_code == 200
    assert client.get("/api/simulator/devices", headers=people["partner"][1]).status_code == 403


def test_command_is_forwarded_unchanged_and_result_returned(ctx):
    client, people, db = ctx
    _sync(client)

    def reply(payload):
        return (False, "unknown receiver controls: bogus") if "bogus" in payload else (True, None)

    with FakeAgent(client, reply) as agent:
        ok = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=people["alice"][1],
                         json={"receiver_ids": ["R01"], "payload": {"battery_a": 55, "new_feature": {"x": 1}}})
        assert ok.status_code == 200, ok.text
        assert ok.json()["ok"] is True
        assert agent.received[0]["payload"] == {"battery_a": 55, "new_feature": {"x": 1}, "receiver_ids": ["R01"]}

        bad = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=people["alice"][1],
                          json={"receiver_ids": ["R01"], "payload": {"bogus": 1}})
        assert bad.json()["ok"] is False and "bogus" in bad.json()["error"]

    log = client.get("/api/simulator/devices/LAPTOP-1", headers=people["alice"][1]).json()["log"]
    assert log[0]["ok"] is False and log[0]["user"] == "alice"
    audits = db.query(AuditLog).filter(AuditLog.target_type == "simulator").all()
    assert len(audits) == 2 and all(a.actor_id == people["alice"][0].id for a in audits)


def test_reserved_and_admin_only_fields_are_rejected(ctx):
    client, people, _ = ctx
    _sync(client)
    headers = people["alice"][1]
    for payload in ({"shutdown": True}, {"receiver_ids": ["R02"], "battery_a": 1}, {}):
        r = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                        json={"receiver_ids": ["R01"], "payload": payload})
        assert r.status_code == 422, payload
    r = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                    json={"receiver_ids": ["R01"], "payload": {"receivers": {"operation": "save", "path": "x.json"}}})
    assert r.status_code == 403
    r = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                    json={"receiver_ids": ["R09"], "payload": {"battery_a": 1}})
    assert r.status_code == 404


def test_claims_block_others_until_takeover_or_release(ctx):
    client, people, _ = ctx
    _sync(client)
    alice, bob = people["alice"][1], people["bob"][1]
    send = lambda headers: client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                                       json={"receiver_ids": ["R01"], "payload": {"battery_a": 1}, "wait": False})
    assert send(alice).status_code == 200
    busy = send(bob)
    assert busy.status_code == 409 and "alice" in busy.json()["detail"]
    # 其他接收机不受影响
    assert client.post("/api/simulator/devices/LAPTOP-1/commands", headers=bob,
                       json={"receiver_ids": ["R02"], "payload": {"battery_a": 1}, "wait": False}).status_code == 200

    taken = client.post("/api/simulator/devices/LAPTOP-1/claim", headers=bob,
                        json={"receiver_ids": ["R01"], "takeover": True}).json()
    assert taken["taken_over"] == [{"receiver_id": "R01", "from": "alice"}]
    assert send(alice).status_code == 409
    assert client.post("/api/simulator/devices/LAPTOP-1/release", headers=bob,
                       json={"receiver_ids": ["R01"]}).json()["released"] == ["R01"]
    assert send(alice).status_code == 200
    claims = client.get("/api/simulator/devices/LAPTOP-1", headers=bob).json()["claims"]
    assert claims["R01"]["user_name"] == "alice" and claims["R02"]["user_name"] == "bob"


def test_claim_expires_after_idle_ttl(ctx):
    client, people, _ = ctx
    _sync(client)
    client.post("/api/simulator/devices/LAPTOP-1/claim", headers=people["alice"][1], json={"receiver_ids": ["R01"]})
    hub._devices["LAPTOP-1"].claims["R01"].active_at -= 301
    r = client.post("/api/simulator/devices/LAPTOP-1/claim", headers=people["bob"][1], json={"receiver_ids": ["R01"]})
    assert r.status_code == 200 and r.json()["taken_over"] == []


def test_commands_refused_when_agent_or_service_offline(ctx):
    client, people, _ = ctx
    _sync(client)
    _sync(client, service_online=False, state=None, service_error="控制端口不可用")
    detail = client.get("/api/simulator/devices/LAPTOP-1", headers=people["alice"][1]).json()
    assert detail["service_online"] is False and detail["service_error"] == "控制端口不可用"
    _sync(client)
    hub._devices["LAPTOP-1"].seen_at -= 60
    r = client.post("/api/simulator/devices/LAPTOP-1/commands", headers=people["alice"][1],
                    json={"receiver_ids": ["R01"], "payload": {"battery_a": 1}})
    assert r.status_code == 409 and "离线" in r.json()["detail"]
    assert client.get("/api/simulator/devices", headers=people["alice"][1]).json()["devices"][0]["online"] is False


def test_joystick_frames_coalesce_and_stale_ones_are_dropped(ctx):
    client, people, _ = ctx
    _sync(client)
    headers = people["alice"][1]
    for forward in (0.2, 0.5, 0.9):
        client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                    json={"receiver_ids": ["R01"], "payload": {"motion_drive": {"forward": forward}}, "wait": False})
    commands = client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=0", headers=AGENT).json()["commands"]
    assert [c["payload"]["motion_drive"]["forward"] for c in commands] == [0.9]

    client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                json={"receiver_ids": ["R01"], "payload": {"motion_drive": {"forward": 1}}, "wait": False})
    client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                json={"receiver_ids": ["R02"], "payload": {"motion_drive": {"forward": 0}}, "wait": False})
    for command in hub._devices["LAPTOP-1"].queue:
        command["created"] -= 1.0
    commands = client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=0", headers=AGENT).json()["commands"]
    # 过期的非零油门丢弃；回中帧即使过期也要送达，保证停车
    assert [c["payload"]["receiver_ids"] for c in commands] == [["R02"]]
    log = client.get("/api/simulator/devices/LAPTOP-1", headers=headers).json()["log"]
    assert any(entry["count"] >= 3 for entry in log)


def test_long_poll_wakes_immediately_on_new_command(ctx):
    client, people, _ = ctx
    _sync(client)
    got = {}

    def poll():
        start = time.monotonic()
        r = client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=10", headers=AGENT)
        got["elapsed"] = time.monotonic() - start
        got["commands"] = r.json()["commands"]

    thread = threading.Thread(target=poll)
    thread.start()
    time.sleep(0.3)
    client.post("/api/simulator/devices/LAPTOP-1/commands", headers=people["alice"][1],
                json={"receiver_ids": ["R01"], "payload": {"battery_a": 3}, "wait": False})
    thread.join(timeout=10)
    assert got["commands"][0]["payload"]["battery_a"] == 3
    assert got["elapsed"] < 5


def test_admin_can_remove_device(ctx):
    client, people, _ = ctx
    _sync(client)
    assert client.delete("/api/simulator/devices/LAPTOP-1", headers=people["alice"][1]).status_code == 403
    assert client.delete("/api/simulator/devices/LAPTOP-1", headers=people["admin1"][1]).status_code == 200
    assert client.get("/api/simulator/devices", headers=people["admin1"][1]).json()["devices"] == []


def test_out_of_order_live_values_never_win(ctx):
    """拖动时请求可能互相超车：序号更旧的值到得晚也不能覆盖新值。"""
    client, people, _ = ctx
    _sync(client)
    headers = people["alice"][1]
    post = lambda value, seq, slot="attitude:pitch": client.post(
        "/api/simulator/devices/LAPTOP-1/commands", headers=headers,
        json={"receiver_ids": ["R01"], "payload": {"pitch": value}, "wait": False, "slot": slot, "seq": seq})
    assert post(3.0, 30).json()["pending"] is True
    late = post(2.0, 20).json()          # 旧值晚到
    assert late["ok"] is True and late["superseded"] is True
    assert post(2.5, 25).json()["superseded"] is True
    post(9.0, 5, slot="attitude:roll")   # 其他通道各自计序
    commands = client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=0", headers=AGENT).json()["commands"]
    assert [c["payload"] for c in commands] == [
        {"pitch": 3.0, "receiver_ids": ["R01"]}, {"pitch": 9.0, "receiver_ids": ["R01"]}]


def test_queued_live_value_is_replaced_by_newer_one(ctx):
    client, people, _ = ctx
    _sync(client)
    headers = people["alice"][1]
    for seq, value in enumerate((1.0, 2.0, 3.0), start=1):
        client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                    json={"receiver_ids": ["R01"], "payload": {"pitch": value}, "wait": False,
                          "slot": "attitude:pitch", "seq": seq})
    client.post("/api/simulator/devices/LAPTOP-1/commands", headers=headers,
                json={"receiver_ids": ["R01"], "payload": {"battery_a": 5}, "wait": False})
    commands = client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=0", headers=AGENT).json()["commands"]
    assert [c["payload"].get("pitch", c["payload"].get("battery_a")) for c in commands] == [3.0, 5]


def test_detail_can_return_only_the_selected_receiver_state(ctx):
    client, people, _ = ctx
    _sync(client)
    data = client.get("/api/simulator/devices/LAPTOP-1?receiver_id=R02", headers=people["alice"][1]).json()
    assert [r["id"] for r in data["state"]["receivers"]] == ["R02"]
    assert [r["id"] for r in data["receivers"]] == ["R01", "R02"]


def test_query_returns_data_without_claim_log_or_audit(ctx):
    client, people, db = ctx
    _sync(client, features=["query"])
    replies = {"identity_form": {"ok": True, "data": {"preview": ["预览"]}}, "broken": {"ok": False, "error": "unknown query: broken"}}
    stop = threading.Event()
    seen = []

    def agent():
        while not stop.is_set():
            for command in client.get("/api/simulator/agent/commands?device_id=LAPTOP-1&wait=1", headers=AGENT).json()["commands"]:
                seen.append(command)
                client.post("/api/simulator/agent/results", headers=AGENT, json={
                    "device_id": "LAPTOP-1", "results": [{"id": command["id"], **replies[command["query"]["name"]]}]})

    thread = threading.Thread(target=agent, daemon=True)
    thread.start()
    try:
        url = "/api/simulator/devices/LAPTOP-1/query"
        ok = client.post(url, headers=people["alice"][1], json={"name": "identity_form", "args": {"receiver_id": "R01"}})
        assert ok.status_code == 200 and ok.json()["data"] == {"preview": ["预览"]}
        assert seen[0]["query"] == {"name": "identity_form", "args": {"receiver_id": "R01"}} and "payload" not in seen[0]
        assert client.post(url, headers=people["alice"][1], json={"name": "broken"}).json()["ok"] is False
        assert client.post(url, headers=people["partner"][1], json={"name": "identity_form"}).status_code == 403
        assert client.post(url, headers=people["alice"][1], json={"name": "../x"}).status_code == 422
    finally:
        stop.set()
        thread.join(timeout=5)
    device = hub._devices["LAPTOP-1"]
    assert not device.claims and not device.log and not device.results and not device.queries
    assert db.query(AuditLog).filter(AuditLog.target_type == "simulator").count() == 0


def test_query_needs_an_agent_that_supports_it(ctx):
    client, people, _ = ctx
    _sync(client)
    r = client.post("/api/simulator/devices/LAPTOP-1/query", headers=people["alice"][1], json={"name": "identity_catalog"})
    assert r.status_code == 409 and "版本过旧" in r.json()["detail"]


def test_receiver_management_checks_affected_receivers_but_keeps_no_claim(ctx):
    client, people, _ = ctx
    state = _state(("R01", "192.168.1.20"), ("R02", "192.168.1.21"))
    state["groups"] = {"sync-1": {"members": ["R01", "R02"], "controller": "R01", "fields": ["power"], "writable": "any"}}
    state["receivers"][0]["connections"] = [{"session": "s", "role": "main", "host": "192.168.1.20", "local_ip": "192.168.1.8", "port": 25001}]
    _sync(client, state=state)
    admin, alice = people["admin1"][1], people["alice"][1]
    url = "/api/simulator/devices/LAPTOP-1/commands"
    manage = lambda operation, headers=admin: client.post(url, headers=headers, json={"payload": {"receivers": operation}, "wait": False})
    assert manage({"operation": "create", "name": "新手机"}).status_code == 200
    # 成员可以日常管理；读写笔记本文件、开监听端口和不认识的操作仍只限管理员
    assert manage({"operation": "create", "name": "备用"}, alice).status_code == 200
    assert manage({"operation": "copy", "source": "R01", "targets": ["R02"], "fields": ["power"]}, alice).status_code == 200
    for operation in ({"operation": "save", "path": "x"}, {"operation": "load", "path": "x"}, {"operation": "endpoint", "id": "R01", "bind": "192.168.1.9"}, {"operation": ["create"]}, {},
                      {"operation": "load_scene", "name": "x"}, {"operation": "delete_scene", "name": "x"}, {"operation": "save_scene", "name": "x", "overwrite": True}):
        assert manage(operation, alice).status_code == 403, operation
    assert manage({"operation": "save_scene", "name": "回归"}, alice).status_code == 200
    assert manage({"operation": "rename", "id": "R09", "name": "x"}).status_code == 404
    assert client.post(url, headers=admin, json={"payload": {"receivers": {"operation": "create"}, "battery_a": 1}}).status_code == 422
    assert client.post(url, headers=admin, json={"payload": {"battery_a": 1}}).status_code == 422
    # 只看会被改动的接收机：R02 被占用时不能改它，但可以拿它当复制来源
    client.post("/api/simulator/devices/LAPTOP-1/claim", headers=alice, json={"receiver_ids": ["R02"]})
    assert manage({"operation": "delete", "id": "R02"}).status_code == 409
    copy = lambda source, target: manage({"operation": "copy", "source": source, "targets": [target], "fields": ["power"]})
    assert copy("R01", "R02").status_code == 409 and copy("R02", "R01").status_code == 200
    assert manage({"operation": "ungroup", "name": "sync-1"}).status_code == 409
    # 载入场景会换掉全部接收机：有人占用任何一台都要先接管
    assert manage({"operation": "load_scene", "name": "回归"}).status_code == 409
    detail = client.get("/api/simulator/devices/LAPTOP-1?receiver_id=R02", headers=admin).json()
    assert set(detail["claims"]) == {"R02"}
    assert detail["log"][0]["action"] == "复制参数：R02 → R01"
    assert describe_payload({"position_source_file": "D:\\media\\a b.smtr"}) == "切换坐标来源：a b.smtr"
    assert describe_payload({"satellites": [{}, {}]}) == "应用卫星：2 颗"
    assert {"新建接收机：新手机", "保存场景：回归"} <= {entry["action"] for entry in detail["log"]}
    assert detail["receivers"][0]["connections"] == [{"role": "main", "host": "192.168.1.20", "local_ip": "192.168.1.8", "port": 25001}]
