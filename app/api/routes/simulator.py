"""模拟接收机远程控制 API。

代理侧（X-Simulator-Token 鉴权，笔记本 remote_agent 主动调用）：
  POST /api/simulator/agent/sync       上报状态 / 控制项描述
  GET  /api/simulator/agent/commands   长轮询取指令
  POST /api/simulator/agent/results    回传执行结果
用户侧（登录态）：
  GET  /api/simulator/devices                 设备列表
  GET  /api/simulator/devices/{id}            详情（状态 / 描述 / 占用 / 操作日志）
  POST /api/simulator/devices/{id}/commands   下发控制（透明转发给模拟器）
  POST /api/simulator/devices/{id}/query      只读查询（接收机身份目录、表单校验与预览）
  POST /api/simulator/devices/{id}/claim      占用 / 接管
  POST /api/simulator/devices/{id}/release    释放占用
  DELETE /api/simulator/devices/{id}          移除离线设备（管理员）
"""
from __future__ import annotations

import hmac
import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.core.config import settings
from app.models import AuditLog, User
from app.services.permission_service import ensure_admin, ensure_tab_access
from app.services.simulator_hub import MEMBER_OPERATIONS, SimulatorError, describe_payload, hub, is_continuous

router = APIRouter(prefix="/api/simulator", tags=["simulator"])
logger = logging.getLogger(__name__)

TAB_KEY = "simulator"
MAX_PAYLOAD_BYTES = 256 * 1024
# 信封字段由平台填写；停服务只能在笔记本本机操作。
RESERVED_KEYS = frozenset(("receiver_id", "receiver_ids", "shutdown", "_startup_defaults", "_control_sent_at"))
COMMAND_WAIT_SECONDS = 8.0
DEVICE_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$"


def _configure_hub() -> None:
    hub.configure(claim_ttl_seconds=settings.simulator_claim_ttl_seconds,
                  offline_seconds=settings.simulator_agent_offline_seconds)


def _http(error: SimulatorError) -> HTTPException:
    return HTTPException(status_code=error.status_code, detail=error.message)


def _client_ip(request: Request) -> Optional[str]:
    return request.client.host if request.client else None


def require_agent(x_simulator_token: Optional[str] = Header(default=None)) -> None:
    expected = settings.simulator_agent_token
    if not expected:
        raise HTTPException(status_code=503, detail="平台未配置 APP_SIMULATOR_AGENT_TOKEN，模拟接收机接入未启用")
    if not x_simulator_token or not hmac.compare_digest(x_simulator_token.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="接入密钥错误")
    _configure_hub()


# ── 代理侧 ────────────────────────────────────────────────────────────────────

class AgentSyncPayload(BaseModel):
    device_id: str = Field(pattern=DEVICE_ID_PATTERN)
    name: Optional[str] = Field(default=None, max_length=80)
    hostname: Optional[str] = Field(default=None, max_length=80)
    agent_version: Optional[str] = Field(default=None, max_length=32)
    features: list[str] = Field(default_factory=list, max_length=20)
    service_online: bool = False
    service_error: Optional[str] = Field(default=None, max_length=500)
    state: Optional[dict[str, Any]] = None
    state_unchanged: bool = False
    schema_hash: Optional[str] = Field(default=None, max_length=128)
    # 不用字段名 schema：会遮蔽 BaseModel.schema()
    control_schema: Optional[dict[str, Any]] = Field(default=None, alias="schema")

    model_config = {"populate_by_name": True}


class AgentResultItem(BaseModel):
    id: str = Field(max_length=64)
    ok: bool = False
    error: Optional[str] = Field(default=None, max_length=2000)
    data: Optional[dict[str, Any]] = None


class AgentResultsPayload(BaseModel):
    device_id: str = Field(pattern=DEVICE_ID_PATTERN)
    results: list[AgentResultItem] = Field(default_factory=list, max_length=500)


@router.post("/agent/sync", dependencies=[Depends(require_agent)])
async def agent_sync(payload: AgentSyncPayload, request: Request):
    data = payload.model_dump(by_alias=False)
    data["schema"] = data.pop("control_schema")
    return hub.agent_sync(data, remote_addr=_client_ip(request))


@router.get("/agent/commands", dependencies=[Depends(require_agent)])
async def agent_commands(request: Request,
                         device_id: str = Query(pattern=DEVICE_ID_PATTERN),
                         wait: float = Query(default=20, ge=0, le=30)):
    commands = await hub.agent_wait_commands(device_id, wait, remote_addr=_client_ip(request))
    return {"commands": commands}


@router.post("/agent/results", dependencies=[Depends(require_agent)])
async def agent_results(payload: AgentResultsPayload, request: Request):
    count = hub.agent_results(payload.device_id, [item.model_dump() for item in payload.results],
                              remote_addr=_client_ip(request))
    return {"ok": True, "accepted": count}


# ── 用户侧 ────────────────────────────────────────────────────────────────────

class CommandPayload(BaseModel):
    # 虚拟接收机管理操作（payload.receivers）按操作内容判断涉及的接收机，这里可以为空
    receiver_ids: list[str] = Field(default_factory=list, max_length=50)
    payload: dict[str, Any]
    wait: bool = True
    # 连续控制的通道名和递增序号：平台据此丢弃被超车的旧值、合并排队中的同类指令
    slot: Optional[str] = Field(default=None, max_length=64)
    seq: Optional[int] = Field(default=None, ge=0)


class QueryPayload(BaseModel):
    name: str = Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")
    args: dict[str, Any] = Field(default_factory=dict)


class ClaimPayload(BaseModel):
    receiver_ids: list[str] = Field(min_length=1, max_length=50)
    takeover: bool = False


def _user_name(user: User) -> str:
    return getattr(user, "shown_name", None) or user.username


def _check_receivers(device_id: str, receiver_ids: list[str]) -> list[str]:
    ids = []
    for rid in receiver_ids:
        text = str(rid).strip()
        if not text or len(text) > 64:
            raise HTTPException(status_code=422, detail="接收机 ID 无效")
        if text not in ids:
            ids.append(text)
    known = hub.known_receiver_ids(device_id)
    unknown = [rid for rid in ids if rid not in known]
    if unknown:
        raise HTTPException(status_code=404, detail=f"接收机不存在：{', '.join(unknown)}")
    return ids


def _validate_payload(payload: dict, user: User) -> dict:
    if not payload:
        raise HTTPException(status_code=422, detail="控制内容为空")
    reserved = RESERVED_KEYS.intersection(payload)
    if reserved:
        raise HTTPException(status_code=422, detail=f"不允许下发的字段：{', '.join(sorted(reserved))}")
    if "receivers" in payload:
        if set(payload) != {"receivers"} or not isinstance(payload["receivers"], dict):
            raise HTTPException(status_code=422, detail="接收机管理操作必须单独提交")
        if str(payload["receivers"].get("operation")) not in MEMBER_OPERATIONS:
            ensure_admin(user)
    _check_size(payload)
    return payload


def _check_size(payload: dict) -> None:
    try:
        size = len(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="控制内容不是合法 JSON")
    if size > MAX_PAYLOAD_BYTES:
        raise HTTPException(status_code=413, detail="控制内容过大")


def _audit(db: Session, user: User, device_id: str, receiver_ids: list[str], payload: dict, command_id: str) -> None:
    detail = json.dumps({"receiver_ids": receiver_ids, "command_id": command_id,
                         "summary": describe_payload(payload)}, ensure_ascii=False)
    try:
        db.add(AuditLog(actor_id=user.id, action="simulator_control", target_type="simulator",
                        target_id=device_id[:64], detail=detail[:4000]))
        db.commit()
    except Exception:  # 审计失败不影响控制
        db.rollback()
        logger.exception("simulator audit write failed")


@router.get("/devices")
def list_devices(current_user: User = Depends(get_current_user)):
    ensure_tab_access(current_user, TAB_KEY)
    _configure_hub()
    return {
        "devices": hub.list_devices(),
        "agent_enabled": bool(settings.simulator_agent_token),
        "claim_ttl_seconds": hub.claim_ttl_seconds,
    }


@router.get("/devices/{device_id}")
def device_detail(device_id: str,
                  state_version: Optional[int] = Query(default=None),
                  schema_hash: Optional[str] = Query(default=None, max_length=128),
                  receiver_id: Optional[str] = Query(default=None, max_length=64),
                  current_user: User = Depends(get_current_user)):
    ensure_tab_access(current_user, TAB_KEY)
    _configure_hub()
    try:
        data = hub.detail(device_id, state_version, schema_hash, receiver_id)
    except SimulatorError as error:
        raise _http(error)
    data["me"] = {"id": current_user.id, "name": _user_name(current_user),
                  "is_admin": getattr(current_user.role, "value", current_user.role) == "admin"}
    return data


@router.post("/devices/{device_id}/commands")
async def send_command(device_id: str, body: CommandPayload,
                       current_user: User = Depends(get_current_user),
                       db: Session = Depends(get_db)):
    ensure_tab_access(current_user, TAB_KEY)
    _configure_hub()
    payload = _validate_payload(body.payload, current_user)
    try:
        managing = "receivers" in payload
        if not managing and not body.receiver_ids:
            raise HTTPException(status_code=422, detail="请先选择接收机")
        receiver_ids = _check_receivers(
            device_id, hub.operation_targets(device_id, payload["receivers"]) if managing else body.receiver_ids)
        command_id, immediate = hub.submit(device_id, receiver_ids, payload, current_user.id, _user_name(current_user),
                                           slot=body.slot, seq=body.seq, hold=not managing)
    except SimulatorError as error:
        raise _http(error)
    if immediate is not None:
        return {"id": command_id, **immediate}
    if not is_continuous(payload):
        _audit(db, current_user, device_id, receiver_ids, payload, command_id)
    if not body.wait:
        return {"id": command_id, "ok": None, "pending": True}
    result = await hub.wait_result(device_id, command_id, COMMAND_WAIT_SECONDS)
    if result is None:
        return {"id": command_id, "ok": None, "pending": True}
    return {"id": command_id, **result}


@router.post("/devices/{device_id}/query")
async def query_device(device_id: str, body: QueryPayload, current_user: User = Depends(get_current_user)):
    ensure_tab_access(current_user, TAB_KEY)
    _configure_hub()
    _check_size(body.args)
    try:
        return await hub.query(device_id, body.name, body.args)
    except SimulatorError as error:
        raise _http(error)


@router.post("/devices/{device_id}/claim")
def claim_receivers(device_id: str, body: ClaimPayload, current_user: User = Depends(get_current_user)):
    ensure_tab_access(current_user, TAB_KEY)
    _configure_hub()
    try:
        receiver_ids = _check_receivers(device_id, body.receiver_ids)
        return hub.claim(device_id, receiver_ids, current_user.id, _user_name(current_user), body.takeover)
    except SimulatorError as error:
        raise _http(error)


@router.post("/devices/{device_id}/release")
def release_receivers(device_id: str, body: ClaimPayload, current_user: User = Depends(get_current_user)):
    ensure_tab_access(current_user, TAB_KEY)
    try:
        return hub.release(device_id, body.receiver_ids, current_user.id)
    except SimulatorError as error:
        raise _http(error)


@router.delete("/devices/{device_id}")
def remove_device(device_id: str, current_user: User = Depends(get_current_user)):
    ensure_admin(current_user)
    try:
        hub.remove(device_id)
    except SimulatorError as error:
        raise _http(error)
    return {"ok": True}
