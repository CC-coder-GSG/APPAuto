"""调用 QA Learn 的 n8n 接口：一个地址一个用途，操作写在 op 里，服务密钥只在后端使用。"""
from __future__ import annotations

import logging
import ssl
from functools import lru_cache
from typing import Any

import httpx
from fastapi import HTTPException

from app.core.config import settings

logger = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(20.0, connect=8.0)


@lru_cache(maxsize=1)
def _tls() -> ssl.SSLContext:
    """证书只加载一次：Windows 上每次新建客户端都重新加载要一秒多，页面会明显变慢。"""
    return httpx.create_ssl_context()


def new_client(**options: Any) -> httpx.Client:
    return httpx.Client(verify=_tls(), **options)


def call(url: str, op: str, data: dict[str, Any], client_factory=new_client) -> dict:
    """返回带 status 的应答；网络、HTTP 或格式问题一律转成 502。"""
    try:
        with client_factory(timeout=TIMEOUT, follow_redirects=False) as client:
            response = client.post(url, json={**data, "op": op}, headers={"X-QA-Platform-Key": settings.qa_learn_api_key})
    except httpx.HTTPError as exc:
        logger.warning("qa learn %s failed: %s", op, type(exc).__name__)
        raise HTTPException(status_code=502, detail="暂时连不上 QA Learn，请稍后重试") from None
    if response.status_code != 200:
        logger.warning("qa learn %s returned HTTP %s", op, response.status_code)
        raise HTTPException(status_code=502, detail=f"QA Learn 返回异常（HTTP {response.status_code}），请稍后重试")
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict) or not isinstance(body.get("status"), str):
        raise HTTPException(status_code=502, detail="QA Learn 返回的内容无法识别")
    return body
