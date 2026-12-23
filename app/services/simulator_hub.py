"""模拟接收机远程控制中枢（进程内内存态）。

笔记本上的 remote_agent 主动连平台：每秒 sync 上报状态 / 控制项描述，长轮询取指令，回传结果。
平台只做「鉴权 + 占用 + 审计 + 透明转发」，不理解接收机字段——模拟器新增功能只需在
其 control_schema.json 里加描述，平台不用改代码。

状态全部在内存里：平台重启后代理会在下一次 sync 时自动重新登记、补发描述文件。
依赖单进程部署（与 SSE 广播相同的前提）。
"""
from __future__ import annotations

import asyncio
import itertools
import json
import re
import threading
import time
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from typing import Any, Optional

from app.utils.time_utils import local_now

# 摇杆指令过期即丢：与模拟器 stdin 通道同一个 0.5s 口径，避免网络抖动后旧油门把坐标推跑。
MOTION_DRIVE_MAX_AGE_SECONDS = 0.5
MAX_QUEUE = 200
MAX_RESULTS = 500
MAX_LOG = 200
MAX_SLOTS = 500
SLOT_IDLE_SECONDS = 600.0
LOG_MERGE_SECONDS = 5.0
QUERY_WAIT_SECONDS = 8.0
DRIVE_AXES = ("forward", "turn", "climb", "east", "north")

# 拖动滑块 / 气泡时连续下发的字段：只记内存日志并合并，不逐条写审计。
CONTINUOUS_FIELDS = frozenset((
    "latitude", "longitude", "ellipsoid_height", "orthometric_height", "undulation",
    "pitch", "roll", "heading", "ins_quality", "ins_quality_process", "ins_laser_quality",
    "laser_distance", "laser_valid", "solution_status", "position_type",
    "satellites_tracked", "satellites_used", "latitude_sigma", "longitude_sigma",
    "height_sigma", "differential_age", "motion_drive",
    "battery_a", "battery_b",
))


class SimulatorError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def is_continuous(payload: dict) -> bool:
    keys = set(payload)
    return bool(keys) and keys <= CONTINUOUS_FIELDS


def is_drive_only(payload: dict) -> bool:
    return set(payload) == {"motion_drive"}


def is_neutral_drive(payload: dict) -> bool:
    drive = payload.get("motion_drive")
    if not isinstance(drive, dict):
        return False
    return all(drive.get(axis, 0) in (0, 0.0, None) for axis in DRIVE_AXES)


FILE_SEPARATORS = r"[\\/]"

OPERATION_LABELS = {
    "create": "新建接收机", "rename": "命名", "delete": "删除接收机", "start": "启用", "stop": "停用",
    "bind": "绑定手机 IP", "bind_connection": "归属辅助通道", "endpoint": "开放独立端口",
    "copy": "复制参数", "link": "持续跟随", "link_many": "持续跟随", "unlink": "解除跟随",
    "group": "共同修改", "ungroup": "解除共同修改", "save": "保存场景", "load": "载入场景",
    "save_scene": "保存场景", "load_scene": "载入场景", "delete_scene": "删除场景",
}

# 所有能进「模拟接收机」页的人都能用；其余只限管理员：
# save / load 读写笔记本上的任意路径，endpoint 会在笔记本上打开新的监听端口，
# load_scene 换掉所有人的接收机，delete_scene 和覆盖同名场景会丢掉别人存的东西。
MEMBER_OPERATIONS = frozenset({
    "create", "rename", "delete", "start", "stop", "bind", "bind_connection",
    "copy", "link", "link_many", "unlink", "group", "ungroup", "save_scene",
})


def requires_admin(operation: dict) -> bool:
    return str(operation.get("operation")) not in MEMBER_OPERATIONS or bool(operation.get("overwrite"))


def operation_targets(operation: dict, state: dict | None) -> list[str]:
    """虚拟接收机管理操作会改动哪些接收机：用于占用检查和操作日志。来源接收机只被读取，不算。"""
    name = operation.get("operation")
    if name in ("rename", "delete", "start", "stop", "bind", "bind_connection", "endpoint"):
        targets = [operation.get("id")]
    elif name in ("copy", "link_many"):
        targets = operation.get("targets")
    elif name in ("link", "unlink"):
        targets = [operation.get("target")]
    elif name == "group":
        targets = operation.get("members")
    elif name == "ungroup":
        group = ((state or {}).get("groups") or {}).get(operation.get("name")) or {}
        targets = group.get("members")
    elif name in ("load", "load_scene"):
        targets = [r.get("id") for r in (state or {}).get("receivers") or []]
    else:
        targets = []
    return [str(t) for t in targets if t] if isinstance(targets, (list, tuple)) else []


def _describe_operation(operation: dict) -> str:
    name = str(operation.get("operation"))
    text = OPERATION_LABELS.get(name, name)
    source = operation.get("source") or operation.get("controller")
    targets = [t for t in operation_targets(operation, None) if t != source]
    if source:
        text += f"：{source} → {'、'.join(targets) or operation.get('id') or '新接收机'}"
    elif targets or operation.get("id") or operation.get("name"):
        text += f"：{'、'.join(targets) or operation.get('id') or operation['name']}"
    if name == "rename":
        text += f" → {operation.get('name') or '（恢复自动命名）'}"
    elif operation.get("host") or operation.get("bind"):
        text += f"（{operation.get('host') or operation['bind']}）"
    return text


def describe_payload(payload: dict) -> str:
    """操作日志里的一行摘要：字段名 + 简短取值。"""
    parts = []
    operation = payload.get("receivers")
    if isinstance(operation, dict):
        return _describe_operation(operation)[:300]
    if "hardware" in payload:
        # 身份载荷带着整张版本清单，日志里只留型号和 SN
        return f"更换接收机身份：{payload['hardware']} · SN {payload.get('serial_number', '')}"[:300]
    if isinstance(payload.get("satellites"), list):
        return f"应用卫星：{len(payload['satellites'])} 颗"
    for key, label in (("handshake_file", "切换到抓包身份"), ("activate_replay_file", "开始纯回放"),
                       ("position_source_file", "切换坐标来源")):
        if payload.get(key):
            # 日志里只留文件名，不带笔记本上的完整路径
            return f"{label}：{re.split(FILE_SEPARATORS, str(payload[key]))[-1]}"[:300]
    if isinstance(payload.get("video"), dict):
        return "切换实时画面来源" if "host_camera" in payload["video"] else "修改相机视频文件"
    for key, value in payload.items():
        if isinstance(value, (dict, list)):
            text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
            if len(text) > 60:
                text = text[:57] + "..."
        else:
            text = str(value)
        parts.append(f"{key}={text}")
    line = ", ".join(parts)
    return line if len(line) <= 240 else line[:237] + "..."


@dataclass
class Claim:
    user_id: int
    user_name: str
    since: str
    active_at: float

    def to_dict(self, ttl: float, now: float) -> dict:
        return {
            "user_id": self.user_id,
            "user_name": self.user_name,
            "since": self.since,
            "idle_seconds": round(max(0.0, now - self.active_at), 1),
            "expires_in": round(max(0.0, ttl - (now - self.active_at)), 1),
        }


@dataclass
class Waiter:
    loop: asyncio.AbstractEventLoop
    event: asyncio.Event

    def wake(self) -> None:
        try:
            self.loop.call_soon_threadsafe(self.event.set)
        except RuntimeError:  # loop already closed
            pass


@dataclass
class Device:
    device_id: str
    name: str = ""
    hostname: str = ""
    agent_version: str = ""
    remote_addr: str = ""
    seen_at: float = 0.0
    seen_wall: Optional[str] = None
    registered_wall: Optional[str] = None
    # 代理声明的能力；旧版代理没有 query，网页据此提示更新笔记本
    features: tuple = ()
    service_online: bool = False
    service_error: Optional[str] = None
    state: Optional[dict] = None
    state_version: int = 0
    state_wall: Optional[str] = None
    schema: Optional[dict] = None
    schema_hash: Optional[str] = None
    queue: deque = field(default_factory=deque)
    command_waiters: list = field(default_factory=list)
    results: "OrderedDict[str, dict]" = field(default_factory=OrderedDict)
    result_waiters: dict = field(default_factory=dict)
    queries: set = field(default_factory=set)   # 等待回传数据的查询 ID
    claims: dict = field(default_factory=dict)
    log: deque = field(default_factory=lambda: deque(maxlen=MAX_LOG))
    # (user_id, receivers, slot) -> 最新已受理的序号：比它旧的指令说明在路上被超车了，直接丢弃
    slot_seq: dict = field(default_factory=dict)


class SimulatorHub:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._devices: dict[str, Device] = {}
        self._ids = itertools.count(1)
        self.claim_ttl_seconds: float = 300.0
        self.offline_seconds: float = 15.0

    # ── 基础 ────────────────────────────────────────────────────────────────

    def configure(self, *, claim_ttl_seconds: float, offline_seconds: float) -> None:
        self.claim_ttl_seconds = float(max(10, claim_ttl_seconds))
        self.offline_seconds = float(max(3, offline_seconds))

    def reset(self) -> None:
        with self._lock:
            self._devices.clear()

    def _device(self, device_id: str) -> Device:
        device = self._devices.get(device_id)
        if device is None:
            raise SimulatorError("模拟接收机不存在或已下线", 404)
        return device

    def _ensure_device(self, device_id: str) -> Device:
        device = self._devices.get(device_id)
        if device is None:
            device = Device(device_id=device_id, name=device_id, registered_wall=local_now().isoformat(timespec="seconds"))
            self._devices[device_id] = device
        return device

    def _online(self, device: Device, now: float) -> bool:
        return device.seen_at > 0 and now - device.seen_at <= self.offline_seconds

    def _touch(self, device: Device, remote_addr: str | None) -> None:
        device.seen_at = time.monotonic()
        device.seen_wall = local_now().isoformat(timespec="seconds")
        if remote_addr:
            device.remote_addr = remote_addr

    # ── 代理侧 ──────────────────────────────────────────────────────────────

    def agent_sync(self, data: dict, remote_addr: str | None = None) -> dict:
        with self._lock:
            device = self._ensure_device(data["device_id"])
            self._touch(device, remote_addr)
            for key in ("name", "hostname", "agent_version"):
                if data.get(key):
                    setattr(device, key, str(data[key]))
            device.features = tuple(data.get("features") or ())
            device.service_online = bool(data.get("service_online"))
            device.service_error = None if device.service_online else (data.get("service_error") or "模拟接收机服务未运行")
            if data.get("schema") is not None:
                device.schema = data["schema"]
                device.schema_hash = data.get("schema_hash")
            if data.get("state") is not None:
                device.state = data["state"]
                device.state_version += 1
                device.state_wall = device.seen_wall
            elif not device.service_online:
                if device.state is not None:
                    device.state_version += 1
                device.state = None
            need_schema = bool(data.get("schema_hash")) and data.get("schema_hash") != device.schema_hash
            need_state = device.service_online and device.state is None
            return {"ok": True, "need_schema": need_schema, "need_state": need_state}

    def _drain(self, device: Device) -> list[dict]:
        now = time.monotonic()
        out = []
        while device.queue:
            command = device.queue.popleft()
            if "query" in command:
                # 页面早已不等的查询不再打扰笔记本
                if now - command["created"] <= QUERY_WAIT_SECONDS:
                    out.append({"id": command["id"], "query": command["query"]})
                continue
            payload = command["payload"]
            if (is_drive_only(payload) and not is_neutral_drive(payload)
                    and now - command["created"] > MOTION_DRIVE_MAX_AGE_SECONDS):
                self._store_result(device, command["id"], {"ok": False, "error": "摇杆指令已过期，已丢弃", "expired": True})
                continue
            out.append({"id": command["id"], "payload": {**payload, "receiver_ids": command["receiver_ids"]}})
        return out

    async def agent_wait_commands(self, device_id: str, wait: float, remote_addr: str | None = None) -> list[dict]:
        deadline = time.monotonic() + max(0.0, wait)
        while True:
            with self._lock:
                device = self._ensure_device(device_id)
                self._touch(device, remote_addr)
                commands = self._drain(device)
                if commands or time.monotonic() >= deadline:
                    return commands
                waiter = Waiter(asyncio.get_running_loop(), asyncio.Event())
                device.command_waiters.append(waiter)
            try:
                await asyncio.wait_for(waiter.event.wait(), timeout=max(0.0, deadline - time.monotonic()))
            except asyncio.TimeoutError:
                pass
            finally:
                with self._lock:
                    if waiter in device.command_waiters:
                        device.command_waiters.remove(waiter)

    def agent_results(self, device_id: str, results: list[dict], remote_addr: str | None = None) -> int:
        with self._lock:
            device = self._ensure_device(device_id)
            self._touch(device, remote_addr)
            count = 0
            for item in results:
                command_id = str(item.get("id") or "")
                if not command_id:
                    continue
                ok = bool(item.get("ok"))
                result = {"ok": ok, "error": None if ok else (item.get("error") or "执行失败")}
                if command_id in device.queries:
                    device.queries.discard(command_id)
                    result["data"] = item.get("data")
                self._store_result(device, command_id, result)
                count += 1
            return count

    def _store_result(self, device: Device, command_id: str, result: dict) -> None:
        device.results[command_id] = result
        while len(device.results) > MAX_RESULTS:
            device.results.popitem(last=False)
        for entry in device.log:
            if command_id in entry.get("_ids", ()):
                if not result["ok"] and not result.get("expired"):
                    entry["ok"] = False
                    entry["error"] = result.get("error")
                break
        for waiter in device.result_waiters.pop(command_id, []):
            waiter.wake()

    # ── 用户侧 ──────────────────────────────────────────────────────────────

    def _active_claim(self, device: Device, receiver_id: str, now: float) -> Optional[Claim]:
        claim = device.claims.get(receiver_id)
        if claim is None:
            return None
        if now - claim.active_at > self.claim_ttl_seconds:
            device.claims.pop(receiver_id, None)
            return None
        return claim

    def _receiver_label(self, device: Device, receiver_id: str) -> str:
        for receiver in (device.state or {}).get("receivers") or []:
            if receiver.get("id") == receiver_id:
                return receiver.get("label") or receiver_id
        return receiver_id

    def _claim_locked(self, device: Device, receiver_ids: list[str], user_id: int, user_name: str,
                      takeover: bool, hold: bool = True) -> list[dict]:
        now = time.monotonic()
        taken = []
        for rid in receiver_ids:
            claim = self._active_claim(device, rid, now)
            if claim is not None and claim.user_id != user_id:
                if not takeover:
                    raise SimulatorError(
                        f"{claim.user_name} 正在操作「{self._receiver_label(device, rid)}」，可接管后再操作", 409)
                taken.append({"receiver_id": rid, "from": claim.user_name})
        for rid in receiver_ids if hold else ():
            claim = self._active_claim(device, rid, now)
            if claim is not None and claim.user_id == user_id:
                claim.active_at = now
            else:
                device.claims[rid] = Claim(user_id, user_name, local_now().isoformat(timespec="seconds"), now)
        return taken

    def claim(self, device_id: str, receiver_ids: list[str], user_id: int, user_name: str,
              takeover: bool = False) -> dict:
        with self._lock:
            device = self._device(device_id)
            taken = self._claim_locked(device, receiver_ids, user_id, user_name, takeover)
            for item in taken:
                self._log(device, user_name, [item["receiver_id"]], f"接管操作（原操作人：{item['from']}）", merge=False)
            return {"ok": True, "taken_over": taken}

    def release(self, device_id: str, receiver_ids: list[str], user_id: int) -> dict:
        with self._lock:
            device = self._device(device_id)
            released = []
            for rid in receiver_ids:
                claim = device.claims.get(rid)
                if claim is not None and claim.user_id == user_id:
                    device.claims.pop(rid, None)
                    released.append(rid)
            return {"ok": True, "released": released}

    def _require_ready(self, device: Device, now: float) -> None:
        if not self._online(device, now):
            raise SimulatorError("笔记本上的远程代理已离线，请检查代理窗口是否在运行", 409)
        if not device.service_online:
            raise SimulatorError("模拟接收机服务未启动，请在笔记本上点击「启动服务」", 409)

    async def query(self, device_id: str, name: str, args: dict) -> dict:
        """只读查询（身份目录、表单校验与预览）：不占用接收机、不进操作日志，结果取走即删。"""
        with self._lock:
            device = self._device(device_id)
            now = time.monotonic()
            self._require_ready(device, now)
            if "query" not in device.features:
                raise SimulatorError("笔记本上的模拟接收机版本过旧，不支持此功能：请更新代码并重启服务和远程代理", 409)
            command_id = f"q{next(self._ids)}"
            device.queries.add(command_id)
            device.queue.append({"id": command_id, "query": {"name": name, "args": args}, "created": now})
            for waiter in device.command_waiters:
                waiter.wake()
            device.command_waiters.clear()
        try:
            result = await self.wait_result(device_id, command_id, QUERY_WAIT_SECONDS)
        finally:
            with self._lock:
                device.queries.discard(command_id)
                device.results.pop(command_id, None)
        if result is None:
            raise SimulatorError("笔记本没有及时应答，请稍后重试", 504)
        return result

    def submit(self, device_id: str, receiver_ids: list[str], payload: dict, user_id: int, user_name: str,
               *, slot: str | None = None, seq: int | None = None, hold: bool = True) -> tuple[str, Optional[dict]]:
        """受理一条指令，返回 (指令 ID, 立即结果)。

        hold=False：只检查有没有被别人占用，不给自己留占用（管理操作一次可能涉及很多台）。

        slot/seq 用于连续控制（拖动滑块、气泡、摇杆）：同一用户对同一组接收机的同一 slot，
        - 序号比已受理的旧 → 是被后发请求超车的旧值，直接丢弃（立即结果 superseded）；
        - 队列里还有没被代理取走的同 slot 指令 → 用新值替换，网络慢时不堆积旧值。
        """
        with self._lock:
            device = self._device(device_id)
            now = time.monotonic()
            self._require_ready(device, now)
            self._claim_locked(device, receiver_ids, user_id, user_name, takeover=False, hold=hold)
            command_id = f"c{next(self._ids)}"
            if slot is None and is_drive_only(payload):
                slot = "motion_drive"
            slot_key = (user_id, tuple(receiver_ids), slot) if slot else None
            if slot_key is not None and seq is not None:
                last = device.slot_seq.get(slot_key)
                if last is not None and seq <= last[0]:
                    result = {"ok": True, "error": None, "superseded": True}
                    self._store_result(device, command_id, result)
                    return command_id, result
                device.slot_seq[slot_key] = (seq, now)
                if len(device.slot_seq) > MAX_SLOTS:
                    # 页面每次打开都是新通道：丢掉长时间不用的
                    cutoff = now - SLOT_IDLE_SECONDS
                    device.slot_seq = {k: v for k, v in device.slot_seq.items() if v[1] >= cutoff}
            command = {"id": command_id, "receiver_ids": list(receiver_ids), "payload": payload,
                       "created": now, "user_id": user_id, "slot": slot_key}
            if slot_key is not None:
                for index in range(len(device.queue) - 1, -1, -1):
                    old = device.queue[index]
                    if old.get("slot") == slot_key:
                        del device.queue[index]
                        self._store_result(device, old["id"], {"ok": True, "error": None, "superseded": True})
                        break
            device.queue.append(command)
            while len(device.queue) > MAX_QUEUE:
                dropped = device.queue.popleft()
                device.queries.discard(dropped["id"])
                self._store_result(device, dropped["id"], {"ok": False, "error": "指令积压过多，已丢弃"})
            self._log(device, user_name, receiver_ids, describe_payload(payload),
                      merge=is_continuous(payload), command_id=command_id, keys=tuple(sorted(payload)))
            for waiter in device.command_waiters:
                waiter.wake()
            device.command_waiters.clear()
            return command_id, None

    async def wait_result(self, device_id: str, command_id: str, timeout: float) -> Optional[dict]:
        with self._lock:
            device = self._device(device_id)
            if command_id in device.results:
                return dict(device.results[command_id])
            waiter = Waiter(asyncio.get_running_loop(), asyncio.Event())
            device.result_waiters.setdefault(command_id, []).append(waiter)
        try:
            await asyncio.wait_for(waiter.event.wait(), timeout=timeout)
        except asyncio.TimeoutError:
            pass
        with self._lock:
            waiters = device.result_waiters.get(command_id)
            if waiters and waiter in waiters:
                waiters.remove(waiter)
                if not waiters:
                    device.result_waiters.pop(command_id, None)
            result = device.results.get(command_id)
            return dict(result) if result is not None else None

    def _log(self, device: Device, user_name: str, receiver_ids: list[str], text: str, *, merge: bool,
             command_id: str | None = None, keys: tuple = ()) -> None:
        now = time.monotonic()
        if merge and device.log:
            last = device.log[-1]
            if (last.get("_merge") and last["user"] == user_name and last["receiver_ids"] == list(receiver_ids)
                    and last.get("_keys") == keys and now - last["_at"] <= LOG_MERGE_SECONDS):
                last.update(at=local_now().isoformat(timespec="seconds"), action=text, _at=now)
                last["count"] += 1
                if command_id:
                    last["_ids"] = (last["_ids"] + (command_id,))[-50:]
                return
        device.log.append({
            "at": local_now().isoformat(timespec="seconds"),
            "user": user_name,
            "receiver_ids": list(receiver_ids),
            "action": text,
            "count": 1,
            "ok": True,
            "error": None,
            "_at": now,
            "_merge": merge,
            "_keys": keys,
            "_ids": (command_id,) if command_id else (),
        })

    def remove(self, device_id: str) -> None:
        with self._lock:
            self._device(device_id)
            self._devices.pop(device_id, None)

    # ── 查询 ────────────────────────────────────────────────────────────────

    def _claims_view(self, device: Device, now: float) -> dict:
        view = {}
        for rid in list(device.claims):
            claim = self._active_claim(device, rid, now)
            if claim is not None:
                view[rid] = claim.to_dict(self.claim_ttl_seconds, now)
        return view

    @staticmethod
    def _receivers_brief(device: Device) -> list[dict]:
        brief = []
        for receiver in (device.state or {}).get("receivers") or []:
            row = {key: receiver.get(key) for key in ("id", "label", "name", "serial", "online", "enabled", "last_host")}
            row["connections"] = [{key: c.get(key) for key in ("role", "host", "local_ip", "port")}
                                  for c in receiver.get("connections") or []]
            brief.append(row)
        return brief

    def _base_view(self, device: Device, now: float) -> dict:
        online = self._online(device, now)
        return {
            "device_id": device.device_id,
            "name": device.name or device.device_id,
            "hostname": device.hostname,
            "agent_version": device.agent_version,
            "features": list(device.features),
            "remote_addr": device.remote_addr,
            "online": online,
            "service_online": online and device.service_online,
            "service_error": device.service_error if online else None,
            "last_seen": device.seen_wall,
            "last_seen_seconds": round(now - device.seen_at, 1) if device.seen_at else None,
            "receivers": self._receivers_brief(device) if online else [],
            "claims": self._claims_view(device, now),
        }

    def list_devices(self) -> list[dict]:
        with self._lock:
            now = time.monotonic()
            views = [self._base_view(device, now) for device in self._devices.values()]
        views.sort(key=lambda item: (not item["online"], item["name"]))
        return views

    def detail(self, device_id: str, known_state_version: int | None = None, known_schema_hash: str | None = None,
               receiver_id: str | None = None) -> dict:
        with self._lock:
            device = self._device(device_id)
            now = time.monotonic()
            view = self._base_view(device, now)
            view["state_version"] = device.state_version
            view["state_at"] = device.state_wall
            if known_state_version is None or known_state_version != device.state_version:
                state = device.state if view["online"] else None
                if state is not None and receiver_id:
                    # 页面只需要所选接收机的完整状态，其他接收机看 receivers 摘要即可
                    state = {**state, "receivers": [r for r in state.get("receivers") or [] if r.get("id") == receiver_id]}
                view["state"] = state
            view["schema_hash"] = device.schema_hash
            if known_schema_hash is None or known_schema_hash != device.schema_hash:
                view["schema"] = device.schema
            view["log"] = [
                {k: v for k, v in entry.items() if not k.startswith("_")}
                for entry in reversed(device.log)
            ][:100]
            view["claim_ttl_seconds"] = self.claim_ttl_seconds
            return view

    def operation_targets(self, device_id: str, operation: dict) -> list[str]:
        with self._lock:
            return operation_targets(operation, self._device(device_id).state)

    def known_receiver_ids(self, device_id: str) -> set[str]:
        with self._lock:
            device = self._device(device_id)
            return {r.get("id") for r in (device.state or {}).get("receivers") or [] if r.get("id")}


hub = SimulatorHub()
