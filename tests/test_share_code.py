"""码上分享：协议、去前缀、过期清理、接口鉴权。云端用 MockTransport 模拟，不联网。"""
from __future__ import annotations

import base64
import io
import json
import time

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.api.routes import share_code
from app.core.config import settings
from app.core.exceptions import AppError
from app.models import AuditLog, User, UserRole
from app.services import share_code_service as service
from app.services.auth_service import AuthService

SECRET = "unit-test-secret"


def _wrap(body):
    return httpx.Response(200, json={"errorcode": 0, "data": base64.b64encode(json.dumps(body).encode()).decode()})


class Cloud:
    def __init__(self):
        self.requests, self.folders, self.deleted = [], [], []
        self.shares = {"0551": ("__F_E01A00_1766370000.ShareAppUnrecognitionFile.图纸 a.b.dwg", b"dwg-data")}
        self.fail_share = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path, method = request.url.path, request.method
        if path == "/fc/v2/s3/bucket":
            return _wrap({"code": 0, "data": {"id": "b1"}})
        if path == "/fc/s3/buckets/b1/device":
            self.upload = request.read()
            prefix = request.url.params["prefix"]
            return httpx.Response(200, json={"code": 0, "data": [
                {"dir": True, "identifyPath": "b1:device" + prefix}, {"dir": False, "identifyPath": "b1:device" + prefix + "/f"}]})
        if path == "/fc/v2/s3/shared" and method == "POST":
            self.share_body = json.loads(base64.b64decode(json.loads(request.content)["data"]))
            return _wrap({"code": 1006, "message": "boom"} if self.fail_share else {"code": 0, "data": {"id": "s1", "shortCode": "1234"}})
        if path == "/fc/v2/s3/shared":
            hit = self.shares.get(request.url.params["code"])
            if not hit:
                return _wrap({"code": 2005, "data": "", "message": "FAILED_NOTFOUND_SHAREDLINK"})
            return _wrap({"code": 0, "data": {"expiryDate": "2026-12-22T02:33:03.000+00:00",
                                              "file": {"name": hit[0], "size": len(hit[1]), "dir": False}}})
        if path == "/fc/s3/shared/download":
            hit = self.shares.get(request.url.params["code"])
            if not hit:
                return httpx.Response(200, json={"code": 1002, "data": "not found", "message": "FAILED_DOWNLOAD_FILE"})
            return httpx.Response(200, content=hit[1], headers={"content-disposition": "attachment; filename=x"})
        if path.endswith("/device/list"):
            return _wrap({"code": 0, "data": [{"name": n, "dir": True} for n in self.folders]})
        if method == "DELETE":
            self.deleted += json.loads(base64.b64decode(json.loads(request.content)["data"]))
            return _wrap({"code": 0, "data": []})
        raise AssertionError(f"unexpected {method} {path}")


@pytest.fixture
def cloud(monkeypatch):
    fake = Cloud()
    monkeypatch.setattr(settings, "share_code_app_id", "42")
    monkeypatch.setattr(settings, "share_code_app_secret", SECRET)
    monkeypatch.setattr(service, "_state", {"bucket_id": None, "last_purge": 0.0})
    monkeypatch.setattr(service, "_client", lambda: httpx.Client(base_url="https://cloud.test", transport=httpx.MockTransport(fake)))
    return fake


@pytest.fixture
def ctx(db_session, cloud):
    db_session.add(User(username="alice", password_hash=User.hash_password("testpass123"), role=UserRole.USER))
    db_session.commit()
    token = AuthService.login_with_form(db_session, "alice", "testpass123")["access_token"]
    app = FastAPI()
    app.include_router(share_code.router)

    @app.exception_handler(AppError)
    async def app_error(request, error):
        return JSONResponse(status_code=error.status_code, content={"detail": error.message})

    def override_db():
        yield db_session
    app.dependency_overrides[get_db] = override_db
    with TestClient(app) as client:
        yield client, {"Authorization": f"Bearer {token}"}, cloud, db_session


@pytest.mark.parametrize("name, expected", [
    ("__F_E01A00_1766370000.ShareAppUnrecognitionFile.图纸 a.b.dwg", "图纸 a.b.dwg"),
    ("__F_I02A00.SharePointFile.点.csv", "点.csv"),
    ("/a/b/__F_I02A00.SharePointFile.点.csv", "点.csv"),
    # 不是完整的 App 前缀就原样保留
    ("__init__.py", "__init__.py"), ("a.b.dwg", "a.b.dwg"), ("__F_note.txt", "__F_note.txt"),
    ("__F_I02A00.SharePointFile.", "__F_I02A00.SharePointFile."), ("", ""),
])
def test_original_name_only_strips_the_app_prefix(name, expected):
    assert service.original_name(name) == expected


def test_safe_name_removes_path_and_reserved_characters_and_keeps_extension():
    assert service.safe_name('..\\x/日志:1?.txt') == "日志_1_.txt"
    assert service.safe_name("...") == "file"
    long = service.safe_name("长" * 300 + ".dwg")
    assert len(long) == 150 and long.endswith(".dwg")


def test_create_share_uploads_original_name_and_hides_the_secret(ctx):
    client, auth, cloud, db = ctx
    r = client.post("/api/share-code/shares", headers=auth,
                    files={"file": ("__F_I02A00.SharePointFile.点 a+b.csv", b"1,2,3", "text/csv")})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["code"] == "1234" and data["filename"] == "点 a+b.csv" and data["size"] == 5
    assert data["qr_text"] == "https://cloud.sinognss.com/fc/s3/shared/download?code=1234"
    assert SECRET not in r.text
    assert 'filename="点 a+b.csv"'.encode() in cloud.upload and b"1,2,3" in cloud.upload
    assert cloud.share_body["needShortCode"] is True and cloud.share_body["fileId"].endswith("/f")
    row = db.query(AuditLog).filter(AuditLog.action == "share_code.create").one()
    assert "1234" not in (row.detail or "") and "点 a+b.csv" in row.detail


def test_upload_is_removed_when_no_code_can_be_created(ctx):
    client, auth, cloud, _ = ctx
    cloud.fail_share = True
    r = client.post("/api/share-code/shares", headers=auth, files={"file": ("a.txt", b"x")})
    assert r.status_code == 502 and "1006" in r.json()["detail"]
    assert len(cloud.deleted) == 1 and "AppUserPersonal.omniqa" in cloud.deleted[0]


def test_rejects_empty_oversized_and_unconfigured(ctx, monkeypatch):
    client, auth, cloud, _ = ctx
    assert client.post("/api/share-code/shares", headers=auth, files={"file": ("a.txt", b"")}).status_code == 400
    monkeypatch.setattr(settings, "share_code_app_secret", "")
    assert client.post("/api/share-code/shares", headers=auth, files={"file": ("a.txt", b"x")}).status_code == 503
    # 没配密钥也能凭码取文件
    assert client.get("/api/share-code/shares/0551", headers=auth).status_code == 200
    monkeypatch.setattr(settings, "share_code_app_secret", SECRET)
    monkeypatch.setattr(service, "max_bytes", lambda: 3)
    assert client.post("/api/share-code/shares", headers=auth, files={"file": ("a.txt", b"xxxx")}).status_code == 413
    assert client.get("/api/share-code/shares/0551/download", headers=auth).status_code == 413
    assert not any(q.url.path == "/fc/s3/buckets/b1/device" for q in cloud.requests)


def test_lookup_and_download_strip_prefix_without_sending_credentials(ctx):
    client, auth, cloud, _ = ctx
    info = client.get("/api/share-code/shares/0551", headers=auth).json()
    assert info["filename"] == "图纸 a.b.dwg" and info["cloud_name"].startswith("__F_") and info["size"] == 8
    r = client.get("/api/share-code/shares/0551/download", headers=auth)
    assert r.content == b"dwg-data" and "__F_" not in r.headers["content-disposition"]
    assert all("access-secret" not in q.headers for q in cloud.requests)


def test_unknown_or_malformed_code_and_login_required(ctx):
    client, auth, cloud, _ = ctx
    r = client.get("/api/share-code/shares/9999", headers=auth)
    assert r.status_code == 404 and "不存在或已过期" in r.json()["detail"]
    assert client.get("/api/share-code/shares/9999/download", headers=auth).status_code == 404
    count = len(cloud.requests)
    assert client.get("/api/share-code/shares/12", headers=auth).status_code == 400
    assert client.get("/api/share-code/shares/0551").status_code == 401
    assert client.post("/api/share-code/shares", files={"file": ("a.txt", b"x")}).status_code == 401
    assert len(cloud.requests) == count


def test_network_failure_is_reported_in_plain_words(cloud, monkeypatch):
    def down(request):
        raise httpx.ConnectError("refused", request=request)
    monkeypatch.setattr(service, "_client", lambda: httpx.Client(base_url="https://cloud.test", transport=httpx.MockTransport(down)))
    for action in (lambda: service.get_share("0551"), lambda: service.open_share("0551"),
                   lambda: service.create_share("a.txt", io.BytesIO(b"x"), 1)):
        with pytest.raises(service.ShareCodeError, match="无法连接"):
            action()


def test_purge_only_touches_expired_folders_created_here(cloud):
    now = int(time.time())
    old, live = f"{now - 60}-{'a' * 32}", f"{now + 600}-{'b' * 32}"
    cloud.folders = [old, live, "someone-else", "7c6c810161e9488e8b69459cd5420cd6"]
    assert service.purge_expired() == 1
    assert [p.rsplit("/", 1)[-1] for p in cloud.deleted] == [old]
    assert service.purge_expired() == 0  # 短时间内不重复扫描


def test_story_files_come_from_detail_or_page_and_use_the_local_proxy():
    from app.services.zentao_normalizer import story_files
    row = {"id": "7", "title": "坐标系", "extension": "LOC", "webPath": "http://zentao.internal/x"}
    expected = [{"id": "7", "title": "坐标系", "url": "/zentao/files/7", "extension": "loc", "is_image": False, "size": None}]
    assert story_files({"files": {"7": row}}) == expected
    assert story_files({"story": {"id": 1, "files": [row, {"id": "bad"}]}}) == expected
    assert story_files({"id": 1}, {"story": {"files": {"7": row}}}) == expected
    assert story_files({"id": 1}, None) == [] and story_files(None) == []
