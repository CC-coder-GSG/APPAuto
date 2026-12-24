"""视频在线播放：票据、Range、权限、禅道附件缓存。不访问真实禅道 / Jenkins。"""
import os
import time

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import media
from app.core.auth import build_user_token
from app.core.exceptions import PermissionDenied
from app.models import User, UserRole
from app.services import media_service, zentao_system_client, zentao_web_session as web

DATA = bytes(range(256)) * 40


class FakeZentao:
    def __init__(self):
        self.downloads, self.status, self.html = 0, 200, False

    def __call__(self, request):
        assert request.url.path == "/zentao/file-read-55.html"
        self.downloads += 1
        if self.html:
            return httpx.Response(200, text="<html>denied</html>", headers={"content-type": "text/html"})
        return httpx.Response(self.status, content=DATA, headers={"content-type": "application/octet-stream"})


@pytest.fixture
def env(db_session, tmp_path, monkeypatch):
    user = User(username="viewer", password_hash="x", role=UserRole.USER, session_token="s1")
    db_session.add(user)
    db_session.commit()
    fake = FakeZentao()
    monkeypatch.setattr(media_service, "CACHE_ROOT", tmp_path / "cache")
    monkeypatch.setattr(web, "_FILE_SESSIONS", {})
    monkeypatch.setattr(web, "_open_web_session", lambda login: httpx.Client(transport=httpx.MockTransport(fake)))
    monkeypatch.setattr(zentao_system_client, "get_user_zentao_web_login",
                        lambda uid, db: web.ZentaoWebLogin("https://z.invalid/zentao", "viewer", "pw"))
    app = FastAPI()
    app.include_router(media.router)
    app.dependency_overrides[get_db] = lambda: db_session
    http = TestClient(app, headers={"Authorization": f"Bearer {build_user_token(user)}"})
    return user, fake, http


def _play(http, url="/zentao/files/55", name="演示.mp4"):
    return http.post("/api/media/play", json={"url": url, "name": name})


def test_zentao_video_streams_by_range_and_is_fetched_once(env):
    _, fake, http = env
    src = _play(http).json()["url"]
    http.headers.pop("Authorization")  # 播放器取流时不带登录头
    full = http.get(src)
    assert (full.status_code, full.content, full.headers["content-type"]) == (200, DATA, "video/mp4")
    part = http.get(src, headers={"Range": "bytes=100-199"})
    assert part.status_code == 206 and part.content == DATA[100:200]
    assert part.headers["content-range"] == f"bytes 100-199/{len(DATA)}"
    assert http.get(src, headers={"Range": "bytes=-5"}).content == DATA[-5:]
    assert http.get(src, headers={"Range": "bytes=999999-"}).status_code == 416
    saved = http.get(src, params={"download": 1}).headers["content-disposition"]
    assert saved.startswith("attachment") and "%E6%BC%94%E7%A4%BA.mp4" in saved
    assert fake.downloads == 1


def test_cached_video_still_checks_zentao_permission(env):
    _, fake, http = env
    assert _play(http).status_code == 200
    fake.status = 403
    assert _play(http).status_code == 403
    fake.status = 401
    assert _play(http).status_code == 502  # 401 会让前端退出登录
    fake.html = True
    assert _play(http).status_code == 502


def test_failed_download_leaves_nothing_behind(env, monkeypatch):
    _, fake, http = env
    monkeypatch.setattr(media_service, "MAX_REMOTE_BYTES", 100)
    assert _play(http).status_code == 413
    fake.html = True
    assert _play(http).status_code == 502
    assert list(media_service.CACHE_ROOT.iterdir()) == []


@pytest.mark.parametrize("url,name,status", [
    ("/zentao/files/55", "a.avi", 415), ("/zentao/files/55", "a.exe", 415), ("/users", "a.mp4", 400),
    ("http://evil.invalid/a.mp4", "a.mp4", 400), ("/jenkins/download?job=a&number=1&path=../x.mp4", "a.mp4", 400),
    ("/jenkins/download?job=a&number=1/..&path=x.mp4", "a.mp4", 400), ("/feedbacks/attachments/9/download", "a.mp4", 404)])
def test_rejects_other_sources(env, url, name, status):
    assert _play(env[2], url, name).status_code == status


def test_ticket_is_not_a_login_token_and_dies_with_the_session(env, db_session):
    user, _, http = env
    src = _play(http).json()["url"]
    ticket = src.rsplit("/", 1)[-1]
    assert http.post("/api/media/play", json={"url": "/zentao/files/55", "name": "a.mp4"},
                     headers={"Authorization": f"Bearer {ticket}"}).status_code == 401
    assert http.get(f"{src}x").status_code == 401
    login = http.headers["Authorization"].split()[1]
    assert http.get(f"/api/media/stream/{login}").status_code == 401
    user.session_token = "s2"
    db_session.commit()
    assert http.get(src).status_code == 401


def test_feedback_video_uses_stored_name(env, db_session, tmp_path, monkeypatch):
    from app.services.feedback_service import FeedbackService
    from types import SimpleNamespace
    (tmp_path / "v.bin").write_bytes(DATA)
    row = SimpleNamespace(file_path="v.bin", original_name="录屏.webm")
    monkeypatch.setattr(media_service, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(FeedbackService, "get_attachment", lambda self, _id: row)
    src = _play(env[2], "/feedbacks/attachments/3/download", "x").json()["url"]
    assert env[2].get(src).headers["content-type"] == "video/webm"
    row.original_name = "page.html"  # 只播视频，不能借播放地址打开网页
    assert env[2].get(src).status_code == 415
    (tmp_path / "v.bin").unlink()
    assert env[2].get(src).status_code == 404


def test_cad_video_needs_tab_permission(env):
    with pytest.raises(PermissionDenied):  # main.py 统一转成 403
        _play(env[2], "/api/cad/attachments/1/download")


def test_purge_drops_stale_then_oldest(env, monkeypatch):
    root = media_service.CACHE_ROOT
    root.mkdir(parents=True)
    now = time.time()
    for name, age in [("stale", 4 * 86400), ("old", 7200), ("new", 60), ("x.part", 7200)]:
        (root / name).write_bytes(b"0" * 100)
        os.utime(root / name, (now - age, now - age))
    monkeypatch.setattr(media_service, "CACHE_MAX_BYTES", 150)
    assert media_service.purge_cache() == 3
    assert [p.name for p in root.iterdir()] == ["new"]
