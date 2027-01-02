"""书籍：拆书、草稿、导入到 QA Learn、图片签名。QA Learn 用假的代替。"""
from __future__ import annotations

import io
import json
import re
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.daily_article_service as das
import app.services.learning_book_service as lbs
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import AuditLog, User, UserRole
from app.services.epub_reader import BookError, read_epub, split

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
P = "<p>" + "测试要回答的问题只有一个：这个软件在真实使用时会不会出错。" * 24 + "</p>"  # 约 700 字，近两分钟
INFO = {"title": "测试之道", "author": "作者甲", "rights": "2026年12月出版社邮件同意", "theme": "测试入门", "level": 2, "ai": False, "translate": False}


def chapter(title: str, *sections: str, head: str = "") -> str:
    body = "".join(f'<h2 id="s{i}">{s}</h2>{P * 4}' for i, s in enumerate(sections, 1))
    return f'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><style>p{{}}</style></head><body><h1>{title}</h1>{head}{body}</body></html>'


def epub(lang="zh-CN", files=None, extra=None, opf_head="", title="测试之道") -> bytes:
    files = files or {
        "c1.xhtml": chapter("第一章 为什么测试", "目的", "成本", head='<p>开篇</p><p><img src="../img/a.png" alt="图一"/></p><script>alert(1)</script><p>&lt;img src=x onerror=alert(1)&gt;</p>'),
        "c2.xhtml": chapter("第二章 边界值", "概念", "练习"),
        "c3.xhtml": chapter("第三章 缺陷", "记录", "跟踪"),
    }
    names = list(files)
    opf = f"""<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>作者甲</dc:creator><dc:language>{lang}</dc:language>{opf_head}</metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="im" href="img/a.png" media-type="image/png"/>{"".join(f'<item id="i{k}" href="text/{n}" media-type="application/xhtml+xml"/>' for k, n in enumerate(names))}</manifest>
<spine>{"".join(f'<itemref idref="i{k}"/>' for k in range(len(names)))}</spine></package>"""
    titles = [re.search("<h1>(.*?)</h1>", v)[1] for v in files.values()]
    nav = f"""<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>{"".join(f'<li><a href="text/{n}">{t}</a><ol>{"".join(f"<li><a href=\"text/{n}#s{i}\">{s}</a></li>" for i, s in enumerate(re.findall("<h2[^>]*>(.*?)</h2>", files[n]), 1))}</ol></li>' for n, t in zip(names, titles))}</ol></nav></body></html>"""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("OPS/book.opf", opf)
        z.writestr("OPS/nav.xhtml", nav)
        z.writestr("OPS/img/a.png", PNG)
        for n, v in files.items():
            z.writestr(f"OPS/text/{n}", v)
        for n, v in (extra or {}).items():
            z.writestr(n, v)
    return out.getvalue()


@pytest.fixture()
def books(db_session, monkeypatch, tmp_path):
    db_session.add_all([User(username="boss", password_hash=User.hash_password("pass"), role=UserRole.ADMIN), User(username="member", password_hash=User.hash_password("pass"), role=UserRole.USER)])
    db_session.commit()
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/review")
    monkeypatch.setattr(settings, "qa_learn_reader_url", "https://qa-learn.test/reader")
    monkeypatch.setattr(settings, "qa_learn_api_key", "platform-test-key")
    monkeypatch.setattr(lbs, "ROOT", tmp_path / "learning-books")
    calls, state = [], {"reply": lambda q: {"status": "ok"}}

    def handler(request: httpx.Request) -> httpx.Response:
        q = json.loads(request.content)
        calls.append(q)
        r = state["reply"](q)
        if isinstance(r, Exception):
            raise r
        return httpx.Response(200, json=r)

    factory = lambda **kw: httpx.Client(transport=httpx.MockTransport(handler), **kw)
    real = lbs.LearningBookService.__init__
    monkeypatch.setattr(lbs.LearningBookService, "__init__", lambda self, db: real(self, db, factory))
    app.dependency_overrides[get_db] = lambda: (yield db_session)
    client = TestClient(app)
    tokens = {u: client.post("/auth/token", data={"username": u, "password": "pass"}).json()["access_token"] for u in ("boss", "member")}

    class Ctx:
        def send(self, method, url, body=None, user="boss", **kw):
            return client.request(method, url, headers={"Authorization": f"Bearer {tokens[user]}"}, **({"json": body} if body is not None else {}), **kw)

        def upload(self, data=None, name="测试之道.epub", user="boss"):
            return self.send("post", "/learning-books", user=user, files={"file": (name, data if data is not None else epub(), "application/epub+zip")})

        def ready(self, **info):
            b = self.upload().json()
            return self.send("put", f"/learning-books/{b['key']}", {**INFO, **info, "version": b["version"]}).json()

        def run(self, b, previewed=True):
            return self.send("post", f"/learning-books/{b['key']}/import", {"version": b["version"], "previewed": previewed})

        def parts(self, b, parts):
            return self.send("put", f"/learning-books/{b['key']}/parts", {"version": b["version"], "parts": parts})

    ctx = Ctx()
    ctx.client, ctx.calls, ctx.state, ctx.db, ctx.root, ctx.factory = client, calls, state, db_session, tmp_path / "learning-books", factory
    yield ctx
    app.dependency_overrides.pop(get_db, None)


def plan(b):
    return [{"start": p["start"], "title": p["title"], "on": p["on"]} for p in b["parts"]]


# ── 拆书 ──
def test_read_keeps_everything_and_is_contiguous(tmp_path):
    f = tmp_path / "a.epub"
    f.write_bytes(epub())
    saved = {}
    b = read_epub(f, saved.__setitem__, "https://book.invalid/k/")
    assert (b["title"], b["author"], b["language"], b["images"], b["lost_images"]) == ("测试之道", "作者甲", "zh", 1, 0)
    assert list(saved.values()) == [PNG] and re.fullmatch(r"[0-9a-f]{32}\.png", next(iter(saved)))
    parts = b["parts"]
    assert parts[0]["start"] == 0 and parts[-1]["end"] == len(b["blocks"]) and all(x["end"] == y["start"] for x, y in zip(parts, parts[1:]))
    assert {p["chapter"] for p in parts} == {"第一章 为什么测试", "第二章 边界值", "第三章 缺陷"} and all(p["on"] for p in parts)
    text = "\n".join(x["md"] for x in b["blocks"])
    assert text.count("会不会出错") == 24 * 24 and "alert(1)" in text and "p{" not in text and "<script" not in text


@pytest.mark.parametrize("data", [
    b"not a zip", epub(extra={"META-INF/encryption.xml": '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><CipherData><CipherReference URI="OPS/text/c1.xhtml"/></CipherData></EncryptedData></encryption>'}),
    epub(extra={"META-INF/rights.xml": "<rights/>"}),
], ids=["not-zip", "encrypted", "rights"])
def test_unreadable_or_protected_books_are_refused(tmp_path, data):
    f = tmp_path / "a.epub"
    f.write_bytes(data)
    with pytest.raises(BookError):
        read_epub(f, lambda *_: None, "https://book.invalid/k/")


def test_entity_bomb_and_outside_paths(tmp_path):
    f = tmp_path / "a.epub"
    z = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(epub())) as src, zipfile.ZipFile(z, "w") as dst:
        for n in src.namelist():
            d = src.read(n)
            dst.writestr(n, d.replace(b'<?xml version="1.0"?>', b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]>') if n.endswith(".opf") else d)
    f.write_bytes(z.getvalue())
    with pytest.raises(BookError):
        read_epub(f, lambda *_: None, "https://book.invalid/k/")
    f.write_bytes(epub(files={"c1.xhtml": chapter("章", "节", head='<p><img src="../../../../secret.png"/><img src="file:///c:/x.png"/><img src="http://evil.test/t.png"/></p>')}))
    saved = {}
    b = read_epub(f, saved.__setitem__, "https://book.invalid/k/")
    assert saved == {} and "evil.test" not in "".join(x["md"] for x in b["blocks"])


# ── 接口 ──
def test_admin_only(books):
    key = "a" * 32
    for m, u, body in [("get", "", None), ("get", f"/{key}", None), ("get", f"/{key}/text?start=0&end=1", None), ("put", f"/{key}", {**INFO, "version": 1}), ("put", f"/{key}/parts", {"version": 1, "parts": [{"start": 0, "title": "x", "on": True}]}),
                       ("post", f"/{key}/import", {"version": 1, "previewed": True}), ("put", f"/{key}/state", {"state": "paused"}), ("delete", f"/{key}", None)]:
        assert books.client.request(m, "/learning-books" + u, **({"json": body} if body else {})).status_code == 401
        assert books.send(m, "/learning-books" + u, body, "member").status_code == 403
    assert books.upload(user="member").status_code == 403 and books.client.post("/learning-books", files={"file": ("a.epub", b"x")}).status_code == 401
    assert books.calls == [] and not books.root.exists()


def test_upload_and_bad_files_leave_nothing(books, monkeypatch):
    r = books.upload()
    b = r.json()
    assert r.status_code == 201 and b["title"] == "测试之道" and len(b["parts"]) >= 2 and not b["rights"]
    assert (books.root / b["key"] / "source.epub").is_file() and len(list((books.root / b["key"] / "img").iterdir())) == 1
    again = books.upload(name="别的名字.epub")
    assert again.status_code == 409 and "测试之道" in again.json()["detail"]
    for data, name, code in [(b"xx", "a.epub", 400), (b"", "a.epub", 400), (epub(), "a.pdf", 400)]:
        assert books.upload(data, name).status_code == code
    monkeypatch.setattr(lbs, "MAX_SIZE", 100)
    assert books.upload(epub(title="大书")).status_code == 413
    assert [p.name for p in books.root.iterdir()] == [b["key"]]
    assert books.calls == [] and [a.action for a in books.db.query(AuditLog).all() if a.action.startswith("learning_book")] == ["learning_book.upload"]


def test_overview_without_upgrade_and_with_remote_only_book(books):
    b = books.upload().json()
    books.state["reply"] = lambda q: {"status": "bad_request"}
    d = books.send("get", "/learning-books").json()
    assert d["supported"] is False and [x["key"] for x in d["items"]] == [b["key"]] and d["items"][0]["progress"] is None
    far = {"key": "f" * 32, "title": "别处的书", "author": None, "language": "zh", "created_by": "omniqa:7:boss", "created_at": "2026-01-01T00:00:00+00:00", "state": "active", "total": 3, "published": 1, "waiting": 2, "review": 0, "next": "第二节", "last_day": None, "theme": "别的"}
    books.state["reply"] = lambda q: {"status": "ok", "items": [far, {**far, "key": "e" * 32, "total": 0}], "topics": [{"id": 7, "name": "书籍连载", "weekly": 0}]}
    d = books.send("get", "/learning-books").json()
    assert d["supported"] and [(x["key"], x["has_file"]) for x in d["items"]] == [(b["key"], True), ("f" * 32, False)] and d["items"][1]["created_by"] == "boss"
    assert d["items"][1]["progress"]["left"] is None  # 旧版 QA Learn 没有连载进度
    far |= {"left": 2, "now": True, "next_day": "2027-01-05", "ends": "2027-01-06"}
    p = books.send("get", "/learning-books").json()["items"][1]["progress"]
    assert (p["left"], p["now"], p["next_day"], p["ends"]) == (2, True, "2027-01-05", "2027-01-06")


def test_edit_parts(books):
    b = books.upload().json()
    parts = plan(b)
    merged = [parts[0], *parts[2:]]
    r = books.parts(b, merged).json()
    assert len(r["parts"]) == len(parts) - 1 and r["parts"][0]["end"] == b["parts"][1]["end"] and r["version"] == b["version"] + 1
    assert books.parts(b, parts).status_code == 409  # 旧版本
    cut = [merged[0], {"start": parts[1]["start"], "title": " 新的 一节 ", "on": False}, *merged[1:]]
    r = books.parts(r, cut).json()
    assert (r["parts"][1]["title"], r["parts"][1]["on"], r["parts"][1]["chapter"]) == ("新的 一节", False, b["parts"][0]["chapter"])
    for bad in ([{**parts[0], "start": 1}], [parts[0], parts[0]], [parts[1], parts[0]], [parts[0], {**parts[1], "start": 99999}]):
        assert books.parts(r, bad).status_code == 400
    assert books.parts(r, [{**parts[0], "title": "  "}]).status_code == 422
    text = books.send("get", f"/learning-books/{b['key']}/text?start=0&end={r['parts'][0]['end']}").json()["blocks"]
    assert text[0]["i"] == 0 and books.send("get", f"/learning-books/{b['key']}/text?start=5&end=5").status_code == 400


def test_images_open_only_with_valid_signature(books, monkeypatch):
    b = books.upload().json()
    blocks = books.send("get", f"/learning-books/{b['key']}/text?start=0&end={b['parts'][0]['end']}").json()["blocks"]
    url = re.search(r"\((http://testserver/learning-books/media/[^)]+)\)", "".join(x["md"] for x in blocks))[1]
    r = books.client.get(url)
    assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png" and r.headers["x-content-type-options"] == "nosniff"
    assert books.client.get(url[:-1] + ("0" if url[-1] != "0" else "1")).status_code == 404
    assert books.client.get(re.sub(r"e=\d+", "e=99999999999", url)).status_code == 404
    assert books.client.get(url.split("?")[0]).status_code == 422
    assert books.client.get(url.replace("/media/", "/media/../")).status_code in (401, 404, 422)
    md = f"![图]({url}) ![外链](https://a.test/x.png)"
    back = lbs.without_images({"sections": [{"text": md}]})["sections"][0]["text"]
    assert "testserver" not in back and back.startswith("![图](https://book.invalid/") and "https://a.test/x.png" in back
    assert lbs.with_images([back], "http://testserver") == [md]
    real = lbs.time.time
    monkeypatch.setattr(lbs.time, "time", lambda: real() + 3 * 86400)
    assert books.client.get(url).status_code == 404


def test_image_links_are_https_even_through_the_backup_line(books):
    """备用线路转来时框架不认协议头，图片地址仍要是 https，否则手机打不开。"""
    b = books.upload().json()
    token = books.client.post("/auth/token", data={"username": "boss", "password": "pass"}).json()["access_token"]
    url = f"/learning-books/{b['key']}/text?start=0&end={b['parts'][0]['end']}"
    for head, scheme in (({"X-Forwarded-Proto": "https"}, "https"), ({"X-Forwarded-Proto": "http"}, "http"), ({"X-Forwarded-Proto": "evil"}, "http")):
        md = "".join(x["md"] for x in books.client.get(url, headers={"Authorization": f"Bearer {token}", **head}).json()["blocks"])
        assert f"({scheme}://testserver/learning-books/media/" in md


def test_import_needs_rights_then_registers_in_order(books):
    b = books.upload().json()
    assert books.run(b).status_code == 400 and books.calls == []
    for bad in ({"rights": " "}, {"title": "  "}, {"theme": " "}, {"theme": "长" * 31}, {"level": 6}):
        assert books.send("put", f"/learning-books/{b['key']}", {**INFO, **bad, "version": b["version"]}).status_code == 422
    b = books.send("put", f"/learning-books/{b['key']}", {**INFO, "version": b["version"]}).json()
    assert b["rights"] == INFO["rights"] and books.calls == []  # 还没导入，不通知 QA Learn
    p = plan(b)
    p[1]["on"] = False
    b = books.parts(b, p).json()
    r = books.run(b)
    assert r.json() == {"sent": len(p) - 1, "left": 0}
    save, *rest = books.calls
    assert {k: save[k] for k in ("op", "key", "title", "author", "theme", "level", "language", "ai", "translate", "previewed", "username")} == {"op": "steer_book_save", "key": b["key"], "title": "测试之道", "author": "作者甲", "theme": "测试入门", "level": 2, "language": "zh", "ai": False, "translate": False, "previewed": True, "username": "boss"}
    assert [(q["op"], q["pos"]) for q in rest] == [("steer_book_part", x["start"]) for x in p if x["on"]]
    assert rest[0]["chapter"] == "第一章 为什么测试"
    # 授权依据只留在平台的草稿文件里：不发给 QA Learn（也就到不了 AI），不进操作记录
    assert not any("rights" in q or INFO["rights"] in json.dumps(q, ensure_ascii=False) for q in books.calls)
    assert INFO["rights"] in (books.root / b["key"] / "book.json").read_text(encoding="utf-8")
    md = rest[0]["md"]
    assert md.startswith(f"# {rest[0]['title']}\n\n") and md.count("为什么测试") == 1 and f"https://book.invalid/{b['key']}/" in md and "testserver" not in md
    assert 10 <= len(rest[0]["summary"]) <= 90 and "![" not in rest[0]["summary"]
    assert books.run(b).status_code == 400  # 没有新的
    log = [a.detail for a in books.db.query(AuditLog).filter(AuditLog.action == "learning_book.import").all()]
    assert len(log) == 1 and not any(INFO["rights"] in (a.detail or "") for a in books.db.query(AuditLog).all())


def test_interrupted_import_continues_without_duplicates(books, monkeypatch):
    b = books.ready()
    n = 0

    def flaky(q):
        nonlocal n
        n += q["op"] == "steer_book_part"
        return httpx.ReadTimeout("lost") if q["op"] == "steer_book_part" and n == 2 else {"status": "ok"}

    books.state["reply"] = flaky
    assert books.run(b).status_code == 502
    d = books.send("get", f"/learning-books/{b['key']}").json()
    assert [p["sent"] for p in d["parts"]][:3] == [True, False, False] and [p["locked"] for p in d["parts"]][:3] == [True, True, False]
    # 没收到回音的一节可能已登记：不能改分法，也不能删书；书的信息照样可以改
    p = plan(d)
    p[1]["title"] = "改名"
    assert books.parts(d, p).status_code == 409 and books.send("delete", f"/learning-books/{b['key']}").status_code == 409
    monkeypatch.setattr(lbs, "BATCH", 1)
    sent = []
    while True:
        r = books.run(d).json()
        sent.append(r["sent"])
        if not r["left"]:
            break
    done = [q["pos"] for q in books.calls if q["op"] == "steer_book_part"]
    want = [x["start"] for x in b["parts"]]
    assert sent == [1] * (len(want) - 1) and done == [want[0], want[1], *want[1:]]


def test_refused_part_stays_editable(books):
    b = books.ready()
    books.state["reply"] = lambda q: {"status": "bad_request" if q["op"] == "steer_book_part" else "ok"}
    assert books.run(b).status_code == 400
    d = books.send("get", f"/learning-books/{b['key']}").json()
    assert not any(p["locked"] for p in d["parts"])
    assert books.send("delete", f"/learning-books/{b['key']}").status_code == 200 and not (books.root / b["key"]).exists()


def test_after_import(books):
    b = books.ready()
    books.run(b)
    books.state["reply"] = lambda q: {"status": "ok", **({"item": {"state": "active", "parts": [{"pos": 0, "stage": "published", "day": "2027-01-04"}]}} if q["op"] == "steer_book" else {})}
    d = books.send("get", f"/learning-books/{b['key']}").json()
    assert d["state"] == "active" and (d["parts"][0]["stage"], d["parts"][0]["day"]) == ("published", "2027-01-04")
    p = plan(d)
    for bad in ([{**p[0], "title": "x"}, *p[1:]], [{**p[0], "on": False}, *p[1:]], [p[0], *p[2:]], [p[0], {"start": p[0]["start"] + 1, "title": "x", "on": True}, *p[1:]]):
        assert books.parts(d, bad).status_code == 409
    url = f"/learning-books/{b['key']}"
    assert books.send("delete", url).status_code == 409
    books.calls.clear()
    r = books.send("put", url, {**INFO, "title": "新书名", "version": d["version"]}).json()
    assert r["title"] == "新书名" and (books.calls[0]["op"], books.calls[0]["title"], books.calls[0]["previewed"]) == ("steer_book_save", "新书名", False)
    books.state["reply"] = lambda q: httpx.ConnectError("down")
    assert books.send("put", url, {**INFO, "title": "没改成", "version": r["version"]}).status_code == 502
    d = books.send("get", url).json()
    assert d["title"] == "新书名" and d["notice"] and d["version"] == r["version"]
    books.state["reply"] = lambda q: {"status": "ok"}
    for s in ("paused", "active", "stopped"):
        assert books.send("put", url + "/state", {"state": s}).status_code == 200 and books.calls[-1]["state"] == s
    assert books.send("put", url + "/state", {"state": "gone"}).status_code == 422


def test_foreign_book_translation_is_the_admins_choice(books):
    en = {"c1.xhtml": "<html><body><h1>Why test</h1><h2 id='s1'>Goal</h2>" + "<p>" + "Testing shows the presence of bugs, not their absence. " * 40 + "</p>" + "</body></html>"}
    b = books.upload(epub("en", en, title="The Art")).json()
    url = f"/learning-books/{b['key']}"
    assert b["language"] == "en" and b["translate"] is False
    assert books.send("put", url, {**INFO, "translate": True, "version": b["version"]}).status_code == 400  # 翻译就要交给 AI
    b = books.send("put", url, {**INFO, "version": b["version"]}).json()
    assert books.run(b).status_code == 200 and [(q["language"], q["ai"], q["translate"]) for q in books.calls if q["op"] == "steer_book_save"] == [("en", False, False)]
    b = books.send("get", url).json()
    b = books.send("put", url, {**INFO, "ai": True, "translate": True, "version": b["version"]}).json()  # 导入以后还能改
    assert b["translate"] and (books.calls[-2]["op"], books.calls[-2]["translate"]) == ("steer_book_save", True)
    zh = books.upload().json()
    assert books.send("put", f"/learning-books/{zh['key']}", {**INFO, "ai": True, "translate": True, "version": zh["version"]}).status_code == 400


def test_readers_get_signed_images(books, monkeypatch):
    b = books.upload().json()
    name = next((books.root / b["key"] / "img").iterdir()).name
    monkeypatch.setattr(das.DailyArticleService, "get_article", lambda self, user, i: {"id": i, "sections": [{"zh": f"![图](https://book.invalid/{b['key']}/{name})", "en": ""}]})
    md = books.send("get", "/daily-articles/5", user="member").json()["sections"][0]["zh"]
    assert books.client.get(md[md.index("http"):-1]).content == PNG


def old_epub(ncx: bool) -> bytes:
    """旧式 EPUB 2：标题只是加粗的段落，目录在 toc.ncx 里，也可能没有目录。"""
    out = io.BytesIO()
    names = [f"{i}.html" for i in range(1, 4)]
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("content.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>旧书</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
                   + "".join(f'<item id="c{i}" href="{n}" media-type="application/xhtml+xml"/>' for i, n in enumerate(names)) + '</manifest><spine toc="ncx">' + "".join(f'<itemref idref="c{i}"/>' for i in range(3)) + "</spine></package>")
        if ncx:
            z.writestr("toc.ncx", '<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>'
                       + "".join(f'<navPoint id="n{i}" playOrder="{i}"><navLabel><text>第{i}章</text></navLabel><content src="{n}"/></navPoint>' for i, n in enumerate(names, 1)) + "</navMap></ncx>")
        for i, n in enumerate(names, 1):
            z.writestr(n, f'<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><body><p class="t"><b>第{i}章</b></p>{P * 14}&nbsp;</body></html>')
    return out.getvalue()


@pytest.mark.parametrize("ncx", [True, False])
def test_old_books_without_headings(tmp_path, ncx):
    f = tmp_path / "a.epub"
    f.write_bytes(old_epub(ncx))
    b = read_epub(f, lambda *_: None, "https://book.invalid/k/")
    parts = b["parts"]
    assert parts[0]["start"] == 0 and parts[-1]["end"] == len(b["blocks"]) and all(x["end"] == y["start"] for x, y in zip(parts, parts[1:]))
    assert "".join(x["md"] for x in b["blocks"]).count("会不会出错") == 24 * 14 * 3 and all(p["title"].strip() for p in parts) and len(parts) >= 3
    if ncx:
        assert [c for i, c in enumerate(p["chapter"] for p in parts) if not i or parts[i - 1]["chapter"] != c] == ["第1章", "第2章", "第3章"]


# ── 分节 ──
def cut(*items, zh=True):
    """items: (层级, 标题, 分钟)；层级 0 表示接着写正文。返回 (小节, 段落)。"""
    blocks, toc = [], {}
    for level, title, mins in items:
        if level:
            toc[len(blocks)] = (level, title)
            blocks.append({"md": f"# {title}", "level": level, "title": title, "code": False})
        blocks += [{"md": "字" * 200, "level": 0, "title": "", "code": False} for _ in range(round(mins * 2))]
    parts = split(blocks, toc, zh)
    assert parts[0]["start"] == 0 and parts[-1]["end"] == len(blocks) and all(x["end"] == y["start"] for x, y in zip(parts, parts[1:])), "首尾相接，不丢内容"
    return [(p["chapter"], p["title"], round(sum(not b["level"] for b in blocks[p["start"]:p["end"]]) / 2)) for p in parts]


def test_split_never_crosses_chapters_and_unwraps_parts():
    tree = [(1, "第一部分 基础", 0.5), (2, "第1章 概念", 1), (3, "定义", 4), (3, "目的", 4), (2, "第2章 流程", 1), (3, "计划", 6), (1, "第二部分 技术", 4), (2, "第3章 边界值", 6), (2, "第4章 等价类", 5)]
    got = cut(*tree)
    assert [x[0] for x in got] == ["第1章 概念", "第2章 流程", "第二部分 技术", "第3章 边界值", "第4章 等价类"]
    # 整本书包在一个总标题下面，也一样按章分
    assert [x[0] for x in cut((1, "软件测试入门", 0), *((n + 1, t, m) for n, t, m in tree))] == [x[0] for x in got]


def test_split_balances_length():
    got = cut((1, "第1章", 0), *((2, f"小节{i}", 3.5) for i in range(6)), (1, "第2章", 40), (1, "第3章", 0), (2, "很长", 14), (2, "总结", 2))
    assert [t for c, t, _ in got if c == "第1章"] == ["小节0、小节1、小节2", "小节3、小节4、小节5"]
    assert [t for c, t, _ in got if c == "第2章"] == [f"第2章（{i}/4）" for i in range(1, 5)]
    assert [x for x in got if x[0] == "第3章"] == [("第3章", "很长、总结", 16)]  # 太短的总结不单独成一节
    assert all(3 <= m <= 18 for _, _, m in got)


@pytest.mark.parametrize("name,on", [("推荐序一", False), ("译者序", False), ("Scott Chacon 序", False), ("序言", False), ("前言", True), ("排序", True), ("第7章 测试程序", True), ("附录A 检查表", True)])
def test_front_matter_is_left_out_by_default(name, on):
    blocks = [{"md": "字" * 2000, "level": 0, "title": "", "code": False}]
    assert split(blocks, {0: (1, name)}, True)[0]["on"] is on
