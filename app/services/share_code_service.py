"""「码上分享」对接：把文件传到司南云换一个短码，或凭短码把文件取回来。

协议与测量大师 App 内的「码上分享 / 码上来」一致：
- 上传、建码用应用级密钥（APP_SHARE_CODE_APP_ID / _APP_SECRET），不需要用户登录司南云；
- 查询、下载只凭分享码，不需要任何密钥。
密钥只留在后端，不返回给浏览器、不写日志。
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import BinaryIO, Iterator

import httpx

from app.core.config import settings
from app.core.exceptions import AppError

logger = logging.getLogger(__name__)

_CST = timezone(timedelta(hours=8))
_CODE_RE = re.compile(r"^[0-9A-Za-z]{4,12}$")
# App 上传时会把文件名写成 __F_E01A00.ShareAppUnrecognitionFile.原名 或
# __F_E01A00_1766370000.ShareAppUnrecognitionFile.原名；只认这个完整格式，普通文件名不受影响。
_APP_PREFIX_RE = re.compile(r"^__[A-Z]_[A-Z]\d{2}(?:[A-Z]\d{2})?(?:_\d+)?\.[A-Za-z][A-Za-z0-9]*\.(?=.)")
_BAD_NAME_CHARS = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|]+')
# 本系统上传的文件都放在这个目录下，清理时也只碰这里。
_ROOT = ("/Application/{app}/__D_A00.AppData/__D_B02.AppUserData/__D_C03.AppUserPersonal.omniqa"
         "/__D_D01.AppUserShare/__D_E01.ShareAppUnrecognition")
_FOLDER_RE = re.compile(r"^(\d{10})-[0-9a-f]{32}$")
_PURGE_INTERVAL_SECONDS = 600
_CHUNK = 256 * 1024
_NOT_FOUND = {1002, 2005}
_TIMEOUT = httpx.Timeout(30.0, read=300.0, write=300.0)

_state_lock = threading.Lock()
_state: dict = {"bucket_id": None, "last_purge": 0.0}


class ShareCodeError(AppError):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message=message, code="share_code_error", status_code=status_code)


def _client() -> httpx.Client:
    return httpx.Client(base_url=settings.share_code_base_url.rstrip("/"), timeout=_TIMEOUT)


def share_enabled() -> bool:
    return bool(settings.share_code_app_id and settings.share_code_app_secret)


def max_bytes() -> int:
    return settings.share_code_max_mb * 1000 * 1000


def original_name(name: str | None) -> str:
    """去掉 App 分享时加的类别前缀，得到用户看得懂的文件名。"""
    text = str(name or "").replace("\\", "/").rsplit("/", 1)[-1]
    return _APP_PREFIX_RE.sub("", text, count=1)


def safe_name(name: str | None) -> str:
    text = _BAD_NAME_CHARS.sub("_", original_name(name)).strip(" .") or "file"
    if len(text) <= 150:
        return text
    stem, dot, ext = text.rpartition(".")
    return f"{stem[:149 - len(ext)]}.{ext}" if dot and len(ext) <= 16 else text[:150]


def check_code(code: str) -> str:
    text = str(code or "").strip()
    if not _CODE_RE.match(text):
        raise ShareCodeError("分享码格式不正确，应为 4 位以上的数字或字母", 400)
    return text


def _headers() -> dict[str, str]:
    key, secret = settings.share_code_app_id, settings.share_code_app_secret
    return {
        "access-key": key, "access-secret": secret, "appid": key,
        "locale": "zh_CN", "locale_language": "zh", "locale_country": "CN",
        "commit": str(int(time.time() * 1000)),
        "acceptKey": hashlib.md5(secret.encode()).hexdigest(),
    }


def _encoded(value) -> dict[str, str]:
    raw = json.dumps(value, ensure_ascii=False).encode()
    return {"data": base64.b64encode(raw).decode()}


def _unwrap(response: httpx.Response):
    """还原云端应答：v2 接口把真正的 {code,message,data} 再做一层 base64。"""
    if response.status_code >= 400:
        raise ShareCodeError(f"码上分享服务异常（HTTP {response.status_code}），请稍后再试")
    try:
        body = response.json()
        if isinstance(body, dict) and isinstance(body.get("data"), str):
            try:
                inner = json.loads(base64.b64decode(body["data"], validate=True))
            except ValueError:
                inner = None
            if isinstance(inner, dict) and ("code" in inner or "errorcode" in inner):
                body = inner
        code = int(body.get("code", body.get("errorcode")))
    except (ValueError, TypeError, AttributeError) as exc:
        raise ShareCodeError("码上分享服务返回了无法识别的内容") from exc
    if code == 0:
        return body.get("data")
    logger.warning("share code api rejected | path=%s code=%s message=%s",
                   response.request.url.path, code, str(body.get("message"))[:120])
    if code in _NOT_FOUND:
        raise ShareCodeError("分享码不存在或已过期", 404)
    if code == 1013:
        raise ShareCodeError("码上分享的云端空间已满，请联系管理员")
    raise ShareCodeError(f"码上分享服务拒绝了请求（错误码 {code}）")


def _call(client: httpx.Client, method: str, path: str, **kwargs):
    try:
        return _unwrap(client.request(method, path, **kwargs))
    except httpx.TimeoutException as exc:
        raise ShareCodeError("连接码上分享服务超时，请稍后再试", 504) from exc
    except httpx.HTTPError as exc:
        raise ShareCodeError("无法连接码上分享服务，请检查服务器网络") from exc


def _bucket_id(client: httpx.Client) -> str:
    if not _state["bucket_id"]:
        data = _call(client, "GET", "/fc/v2/s3/bucket",
                     params={"name": settings.share_code_bucket}, headers=_headers())
        if not isinstance(data, dict) or not data.get("id"):
            raise ShareCodeError("码上分享服务返回了无法识别的内容")
        _state["bucket_id"] = str(data["id"])
    return _state["bucket_id"]


def _root() -> str:
    return _ROOT.format(app=settings.share_code_bucket)


def _delete_folder(client: httpx.Client, bucket: str, name: str) -> None:
    _call(client, "DELETE", f"/fc/v2/s3/buckets/{bucket}/device",
          headers=_headers(), json=_encoded([f"{_root()}/{name}"]))


def create_share(filename: str, stream: BinaryIO, size: int) -> dict:
    if not share_enabled():
        raise ShareCodeError("码上分享未启用，请联系管理员配置", 503)
    if size <= 0:
        raise ShareCodeError("文件为空，无法分享", 400)
    if size > max_bytes():
        raise ShareCodeError(f"文件超过 {settings.share_code_max_mb} MB，码上分享不支持", 413)
    name = safe_name(filename)
    expires = datetime.now(_CST) + timedelta(minutes=settings.share_code_expire_minutes)
    folder = f"{int(expires.timestamp())}-{uuid.uuid4().hex}"
    with _client() as client:
        bucket = _bucket_id(client)
        uploaded = _call(
            client, "POST", f"/fc/s3/buckets/{bucket}/device",
            params={"prefix": f"{_root()}/{folder}", "creatorId": "omniqa", "template": "false"},
            headers=_headers(),
            data={"access-key": settings.share_code_app_id, "access-secret": settings.share_code_app_secret,
                  "appid": settings.share_code_app_id},
            files={"files": (name, stream, "application/octet-stream")},
        )
        try:
            item = next((f for f in uploaded or [] if isinstance(f, dict) and not f.get("dir")), None)
            if not item or not item.get("identifyPath"):
                raise ShareCodeError("码上分享上传失败，请重试")
            share = _call(
                client, "POST", "/fc/v2/s3/shared", headers=_headers(),
                json=_encoded({"fileId": item["identifyPath"], "needShortCode": True, "len": 4, "charType": "num",
                               "expiryDate": expires.strftime("%Y-%m-%d %H:%M:%S")}),
            )
            code = str((share or {}).get("shortCode") or "")
            if not code:
                raise ShareCodeError("码上分享没有返回分享码，请重试")
        except ShareCodeError:
            # 没拿到码的文件谁也取不到，别留在云端
            try:
                _delete_folder(client, bucket, folder)
            except ShareCodeError:
                logger.warning("share code orphan folder left | folder=%s", folder)
            raise
    return {
        "code": code,
        "filename": name,
        "size": size,
        "expires_at": expires.isoformat(timespec="seconds"),
        # App「码上来」扫码认的就是这个地址
        "qr_text": f"{settings.share_code_base_url.rstrip('/')}/fc/s3/shared/download?code={code}",
        "pc_url": settings.share_code_pc_url,
    }


def get_share(code: str) -> dict:
    code = check_code(code)
    with _client() as client:
        data = _call(client, "GET", "/fc/v2/s3/shared", params={"code": code})
    info = data.get("file") if isinstance(data, dict) else None
    if not isinstance(info, dict) or not info.get("name"):
        raise ShareCodeError("分享码不存在或已过期", 404)
    if info.get("dir"):
        raise ShareCodeError("该分享码对应的是文件夹，暂不支持获取", 400)
    return {
        "code": code,
        "filename": original_name(info["name"]),
        "cloud_name": info["name"],
        "size": int(info.get("size") or 0),
        "expires_at": data.get("expiryDate"),
    }


def open_share(code: str) -> tuple[Iterator[bytes], int | None]:
    """打开分享文件的下载流；失败在返回之前抛出，便于接口给出正确状态码。"""
    code = check_code(code)
    limit = max_bytes()
    client = _client()
    response = None
    try:
        response = client.send(
            client.build_request("GET", "/fc/s3/shared/download", params={"code": code}), stream=True)
        # 出错时云端仍回 200，只是没有附件头、正文是 JSON
        if response.status_code >= 400 or "content-disposition" not in response.headers:
            response.read()
            _unwrap(response)
            raise ShareCodeError("码上分享服务返回了无法识别的内容")
        length = response.headers.get("content-length")
        total = int(length) if length and length.isdigit() and "content-encoding" not in response.headers else None
        if total is not None and total > limit:
            raise ShareCodeError(f"文件超过 {settings.share_code_max_mb} MB，无法获取", 413)
    except BaseException as exc:
        if response is not None:
            response.close()
        client.close()
        if isinstance(exc, httpx.TimeoutException):
            raise ShareCodeError("连接码上分享服务超时，请稍后再试", 504) from exc
        if isinstance(exc, httpx.HTTPError):
            raise ShareCodeError("无法连接码上分享服务，请检查服务器网络") from exc
        raise

    def body() -> Iterator[bytes]:
        sent = 0
        try:
            for chunk in response.iter_bytes(_CHUNK):
                sent += len(chunk)
                if sent > limit:
                    raise ShareCodeError("文件超过大小限制", 413)
                yield chunk
        finally:
            response.close()
            client.close()

    return body(), total


def purge_expired() -> int:
    """删除本系统上传、分享码已过期的云端文件（云端不会自动删）。失败只记日志，下次再试。"""
    now = time.time()
    with _state_lock:
        if not share_enabled() or now - _state["last_purge"] < _PURGE_INTERVAL_SECONDS:
            return 0
        _state["last_purge"] = now
    removed = 0
    try:
        with _client() as client:
            bucket = _bucket_id(client)
            rows = _call(client, "POST", f"/fc/v2/s3/buckets/{bucket}/device/list",
                         params={"path": _root(), "status": "ENABLED"}, headers=_headers(), json=_encoded({}))
            for row in rows or []:
                match = _FOLDER_RE.match(str(row.get("name") or "")) if isinstance(row, dict) else None
                if match and int(match.group(1)) < now:
                    _delete_folder(client, bucket, match.group(0))
                    removed += 1
    except ShareCodeError as exc:
        logger.warning("share code cleanup failed | removed=%s error=%s", removed, exc.message)
    return removed
