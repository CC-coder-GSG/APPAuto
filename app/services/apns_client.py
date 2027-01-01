"""苹果推送服务（APNs）。密钥文件只放在服务器上，由环境变量指定路径，不进仓库、不写日志。"""
from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from jose import jwt
from jose.exceptions import JOSEError

from app.core.config import settings

logger = logging.getLogger(__name__)
TIMEOUT = httpx.Timeout(15.0, connect=8.0)
TOKEN_TTL = 2400  # 苹果要求 20 到 60 分钟换一次
_token: tuple[float, tuple, str] | None = None
_lock = threading.Lock()


class PushUnavailable(Exception):
    """密钥、网络或苹果服务的问题，换哪台手机都发不出去。"""


@dataclass
class Result:
    ok: bool
    gone: bool = False  # 手机已卸载 App 或标识失效，应删除登记
    reason: str = ""


def is_configured() -> bool:
    return bool(settings.apns_key_file and settings.apns_key_id and settings.apns_team_id and settings.apns_topic)


def _provider_token() -> str:
    global _token
    who, now = (settings.apns_key_file, settings.apns_key_id, settings.apns_team_id), time.time()
    with _lock:
        if _token and _token[1] == who and now - _token[0] < TOKEN_TTL:
            return _token[2]
        try:
            key = Path(settings.apns_key_file).read_text(encoding="ascii")
            value = jwt.encode({"iss": settings.apns_team_id, "iat": int(now)}, key, algorithm="ES256", headers={"kid": settings.apns_key_id})
        except OSError:
            raise PushUnavailable("读不到推送密钥文件，请检查 APP_APNS_KEY_FILE 的路径和权限") from None
        except (JOSEError, ValueError):
            raise PushUnavailable("推送密钥文件内容不对，应为苹果下载的 .p8 原文件") from None
        _token = (now, who, value)
        return value


def new_client() -> httpx.Client:
    try:
        return httpx.Client(http2=True, timeout=TIMEOUT)
    except ImportError:
        raise PushUnavailable("服务器缺少 h2 组件，请执行 pip install -r requirements.txt") from None


def send(client: httpx.Client, token: str, sandbox: bool, payload: dict[str, Any], collapse_id: str, expires_at: int) -> Result:
    host = "api.sandbox.push.apple.com" if sandbox else "api.push.apple.com"
    headers = {
        "authorization": f"bearer {_provider_token()}", "apns-topic": settings.apns_topic, "apns-push-type": "alert",
        "apns-priority": "10", "apns-expiration": str(expires_at), "apns-collapse-id": collapse_id,
    }
    try:
        r = client.post(f"https://{host}/3/device/{token}", json=payload, headers=headers)
    except httpx.HTTPError as exc:
        raise PushUnavailable(f"连不上苹果推送服务（{type(exc).__name__}），请检查服务器能否访问 {host}") from None
    if r.status_code == 200:
        return Result(True)
    try:
        reason = str(r.json().get("reason") or "")
    except (ValueError, AttributeError):
        reason = ""
    reason = reason or f"HTTP {r.status_code}"
    if r.status_code == 403:
        raise PushUnavailable(f"苹果不接受推送密钥（{reason}），请检查密钥编号、团队编号和密钥文件是否对应")
    if r.status_code == 429 and reason != "TooManyRequests" or r.status_code >= 500:
        raise PushUnavailable(f"苹果推送服务暂时不可用（{reason}）")
    return Result(False, gone=r.status_code == 410 or reason == "BadDeviceToken", reason=reason)
