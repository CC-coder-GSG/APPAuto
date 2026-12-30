from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.main import app
from app.models import User, UserRole


@pytest.fixture()
def learning_client(db_session):
    db_session.add_all(
        [
            User(username="quiz_author", password_hash=User.hash_password("pass"), role=UserRole.USER),
            User(username="quiz_student", password_hash=User.hash_password("pass"), role=UserRole.USER),
        ]
    )
    db_session.commit()

    def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db
    client = TestClient(app)
    try:
        yield client
    finally:
        app.dependency_overrides.pop(get_db, None)


def _login(client: TestClient, username: str, *, mobile: bool = False) -> dict[str, str]:
    headers = {"X-Client-Type": "mobile"} if mobile else None
    response = client.post(
        "/auth/token",
        data={"username": username, "password": "pass"},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_content(client: TestClient, headers: dict[str, str], *, published: bool = True) -> dict:
    response = client.post(
        "/learning/contents",
        headers=headers,
        json={
            "kind": "course",
            "title": "附件课程",
            "description": "用于验证教学附件",
            "published": published,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_complete_quiz_workflow(learning_client):
    author_headers = _login(learning_client, "quiz_author")
    student_headers = _login(learning_client, "quiz_student")
    payload = {
        "title": "发布前学习检查",
        "description": "正式答卷只允许提交一次",
        "questions": [
            {
                "question_type": "single_choice",
                "prompt": "请选择 A",
                "score": 2,
                "options": ["A", "B"],
                "correct_answers": ["A"],
            },
            {
                "question_type": "fill_blank",
                "prompt": "填写关键字",
                "score": 3,
                "correct_answers": ["Omni QA"],
                "fill_grading_mode": "normalized",
            },
            {
                "question_type": "short_answer",
                "prompt": "说明风险",
                "score": 5,
            },
        ],
    }

    created = learning_client.post("/learning/quizzes", headers=author_headers, json=payload)
    assert created.status_code == 201, created.text
    quiz_id = created.json()["id"]

    student_drafts = learning_client.get("/learning/quizzes", headers=student_headers).json()
    assert not any(quiz["id"] == quiz_id for quiz in student_drafts)

    started = learning_client.post(f"/learning/quizzes/{quiz_id}/start", headers=author_headers)
    assert started.status_code == 200, started.text
    detail = learning_client.get(f"/learning/quizzes/{quiz_id}", headers=student_headers).json()
    assert "correct_answers" not in detail["questions"][0]

    answers = {
        "answers": [
            {"question_id": detail["questions"][0]["id"], "answer": "A"},
            {"question_id": detail["questions"][1]["id"], "answer": "Omni， QA!"},
            {"question_id": detail["questions"][2]["id"], "answer": "需要回归验证"},
        ],
        "is_preview": False,
    }
    submitted = learning_client.post(
        f"/learning/quizzes/{quiz_id}/submissions", headers=student_headers, json=answers
    )
    assert submitted.status_code == 201, submitted.text
    assert submitted.json()["status"] == "submitted"
    duplicate = learning_client.post(
        f"/learning/quizzes/{quiz_id}/submissions", headers=student_headers, json=answers
    )
    assert duplicate.status_code == 409

    pending_result = learning_client.get(
        f"/learning/quizzes/{quiz_id}/my-result", headers=student_headers
    ).json()
    assert pending_result["released"] is False
    assert pending_result["answers"][0]["options"] == ["A", "B"]
    assert pending_result["answers"][0]["answer"] == "A"
    assert "correct_answers" not in pending_result["answers"][0]
    assert "awarded_score" not in pending_result["answers"][0]

    learning_client.post(f"/learning/quizzes/{quiz_id}/close", headers=author_headers)
    rows = learning_client.get(
        f"/learning/quizzes/{quiz_id}/submissions", headers=author_headers
    ).json()
    submission = next(row for row in rows if not row["is_preview"])
    assert submission["answers"][0]["options"] == ["A", "B"]
    assert submission["answers"][0]["position"] == 1
    grades = {
        "grades": [
            {
                "question_id": answer["question_id"],
                "awarded_score": 4
                if answer["question_type"] == "short_answer"
                else answer["awarded_score"],
            }
            for answer in submission["answers"]
        ]
    }
    graded = learning_client.put(
        f"/learning/quizzes/{quiz_id}/submissions/{submission['id']}/grade",
        headers=author_headers,
        json=grades,
    )
    assert graded.status_code == 200, graded.text
    assert graded.json()["total_score"] == 9

    released = learning_client.post(
        f"/learning/quizzes/{quiz_id}/release",
        headers=author_headers,
        json={"show_answers": True},
    )
    assert released.status_code == 200, released.text
    result = learning_client.get(
        f"/learning/quizzes/{quiz_id}/my-result", headers=student_headers
    ).json()
    assert result["released"] is True
    assert result["score"] == 9
    assert result["answers"][0]["correct_answers"] == ["A"]
    assert result["answers"][0]["options"] == ["A", "B"]
    assert result["answers"][0]["question_type"] == "single_choice"

    learning_client.post(
        f"/learning/quizzes/{quiz_id}/release", headers=author_headers,
        json={"show_answers": False},
    )
    mobile_headers = _login(learning_client, "quiz_student", mobile=True)
    hidden_result = learning_client.get(
        f"/learning/quizzes/{quiz_id}/my-result", headers=mobile_headers
    ).json()
    assert hidden_result["answers"][0]["options"] == ["A", "B"]
    assert hidden_result["answers"][0]["prompt"] == "请选择 A"
    assert hidden_result["answers"][0]["correct_answers"] is None

    stats = learning_client.get(
        f"/learning/quizzes/{quiz_id}/stats", headers=author_headers
    ).json()
    assert stats["submitted_count"] == 1
    assert stats["questions"][0]["correct_rate"] == 100


def test_web_and_mobile_sessions_can_coexist(learning_client):
    web_headers = _login(learning_client, "quiz_student")
    mobile_headers = _login(learning_client, "quiz_student", mobile=True)

    assert learning_client.get("/auth/me", headers=web_headers).status_code == 200
    assert learning_client.get("/auth/me", headers=mobile_headers).status_code == 200


def test_content_file_upload_preview_download_and_delete(learning_client, monkeypatch, tmp_path):
    import app.learning_api as learning_api

    monkeypatch.setattr(learning_api, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(
        learning_api,
        "LEARNING_CONTENT_UPLOAD_ROOT",
        tmp_path / "uploads" / "learning-content",
    )
    author_headers = _login(learning_client, "quiz_author")
    student_headers = _login(learning_client, "quiz_student")
    content = _create_content(learning_client, author_headers)

    uploaded = learning_client.post(
        f"/learning/contents/{content['id']}/files",
        headers=author_headers,
        files={"file": ("lesson.md", b"# Lesson\n\nStudy carefully.", "text/markdown")},
    )
    assert uploaded.status_code == 201, uploaded.text
    file_data = uploaded.json()
    assert file_data["original_name"] == "lesson.md"
    assert file_data["previewable"] is True
    assert file_data["preview_kind"] == "markdown"

    listed = learning_client.get("/learning/contents", headers=student_headers)
    assert listed.status_code == 200
    listed_file = listed.json()[0]["files"][0]
    assert listed_file["id"] == file_data["id"]

    preview = learning_client.get(
        f"/learning/content-files/{file_data['id']}/preview", headers=student_headers
    )
    assert preview.status_code == 200, preview.text
    assert preview.headers["content-type"].startswith("text/plain")
    assert preview.content == b"# Lesson\n\nStudy carefully."

    download = learning_client.get(
        f"/learning/content-files/{file_data['id']}/download", headers=student_headers
    )
    assert download.status_code == 200
    assert download.content == preview.content
    assert "attachment" in download.headers["content-disposition"]

    assert any(path.is_file() for path in learning_api.LEARNING_CONTENT_UPLOAD_ROOT.rglob("*"))
    deleted = learning_client.delete(f"/learning/contents/{content['id']}", headers=author_headers)
    assert deleted.status_code == 200
    assert not any(path.is_file() for path in learning_api.LEARNING_CONTENT_UPLOAD_ROOT.rglob("*"))


def test_ppt_is_converted_to_pdf_preview(learning_client, monkeypatch, tmp_path):
    import app.learning_api as learning_api

    monkeypatch.setattr(learning_api, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(
        learning_api,
        "LEARNING_CONTENT_UPLOAD_ROOT",
        tmp_path / "uploads" / "learning-content",
    )

    def fake_convert_to_pdf(source, output_dir):
        pdf = output_dir / f"{source.stem}.pdf"
        pdf.write_bytes(b"%PDF-1.4 preview")
        return pdf

    monkeypatch.setattr(learning_api, "convert_to_pdf", fake_convert_to_pdf)
    author_headers = _login(learning_client, "quiz_author")
    content = _create_content(learning_client, author_headers)
    uploaded = learning_client.post(
        f"/learning/contents/{content['id']}/files",
        headers=author_headers,
        files={"file": ("training.pptx", b"fake pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation")},
    )
    assert uploaded.status_code == 201, uploaded.text
    assert uploaded.json()["preview_kind"] == "pdf"

    preview = learning_client.get(
        f"/learning/content-files/{uploaded.json()['id']}/preview", headers=author_headers
    )
    assert preview.status_code == 200
    assert preview.headers["content-type"].startswith("application/pdf")
    assert preview.content.startswith(b"%PDF")


def test_old_office_files_are_converted_on_first_preview(learning_client, monkeypatch, tmp_path):
    """上传时服务器还没装 LibreOffice 的附件，装好后第一次预览时转换，之后直接用结果。"""
    import app.learning_api as learning_api

    monkeypatch.setattr(learning_api, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(learning_api, "LEARNING_CONTENT_UPLOAD_ROOT", tmp_path / "uploads" / "learning-content")
    monkeypatch.setattr(learning_api, "_unconvertible", set())
    monkeypatch.setattr(learning_api, "soffice_available", lambda: False)
    calls = []

    def convert(source, output_dir):
        calls.append(source.suffix)
        if not learning_api.soffice_available() or source.read_bytes() == b"broken":
            return None
        pdf = output_dir / f"{source.stem}.pdf"
        pdf.write_bytes(b"%PDF-1.4 late")
        return pdf

    monkeypatch.setattr(learning_api, "convert_to_pdf", convert)
    headers = _login(learning_client, "quiz_author")
    content = _create_content(learning_client, headers)

    def upload(name, body):
        r = learning_client.post(f"/learning/contents/{content['id']}/files", headers=headers, files={"file": (name, body, "application/octet-stream")})
        assert r.status_code == 201, r.text
        return r.json()

    ppt, doc, broken = upload("a.pptx", b"deck"), upload("b.docx", b"text"), upload("c.ppt", b"broken")
    assert [x["preview_kind"] for x in (ppt, doc, broken)] == ["none"] * 3
    assert learning_client.get(f"/learning/content-files/{ppt['id']}/preview", headers=headers).status_code == 409

    monkeypatch.setattr(learning_api, "soffice_available", lambda: True)
    calls.clear()
    listed = next(x for x in learning_client.get("/learning/contents", headers=headers).json() if x["id"] == content["id"])
    assert {x["preview_kind"] for x in listed["files"]} == {"pdf"}
    for _ in range(2):
        for x in (ppt, doc):
            r = learning_client.get(f"/learning/content-files/{x['id']}/preview", headers=headers)
            assert r.status_code == 200 and r.content == b"%PDF-1.4 late"
        assert learning_client.get(f"/learning/content-files/{broken['id']}/preview", headers=headers).status_code == 409
    assert sorted(calls) == [".docx", ".ppt", ".pptx"], "每个文件只转换一次，转不出来的也不反复尝试"

    assert learning_client.delete(f"/learning/contents/{content['id']}", headers=headers).status_code == 200
    assert not any(p.is_file() for p in learning_api.LEARNING_CONTENT_UPLOAD_ROOT.rglob("*")), "删除时连同预览文件一起删"


def test_content_file_permissions_and_validation(learning_client, monkeypatch, tmp_path):
    import app.learning_api as learning_api

    monkeypatch.setattr(learning_api, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(
        learning_api,
        "LEARNING_CONTENT_UPLOAD_ROOT",
        tmp_path / "uploads" / "learning-content",
    )
    author_headers = _login(learning_client, "quiz_author")
    student_headers = _login(learning_client, "quiz_student")
    content = _create_content(learning_client, author_headers, published=False)

    forbidden = learning_client.post(
        f"/learning/contents/{content['id']}/files",
        headers=student_headers,
        files={"file": ("lesson.pdf", b"%PDF", "application/pdf")},
    )
    assert forbidden.status_code == 403

    rejected = learning_client.post(
        f"/learning/contents/{content['id']}/files",
        headers=author_headers,
        files={"file": ("unsafe.exe", b"not allowed", "application/octet-stream")},
    )
    assert rejected.status_code == 400

    uploaded = learning_client.post(
        f"/learning/contents/{content['id']}/files",
        headers=author_headers,
        files={"file": ("private.pdf", b"%PDF", "application/pdf")},
    )
    assert uploaded.status_code == 201
    hidden = learning_client.get(
        f"/learning/content-files/{uploaded.json()['id']}/download", headers=student_headers
    )
    assert hidden.status_code == 404


def _quiz_payload(**extra) -> dict:
    return {
        "title": "随课小测",
        "questions": [
            {"question_type": "single_choice", "prompt": "选 A", "score": 1, "options": ["A", "B"], "correct_answers": ["A"]}
        ],
        **extra,
    }


def test_quiz_can_belong_to_course_or_stand_alone(learning_client):
    author = _login(learning_client, "quiz_author")
    student = _login(learning_client, "quiz_student")
    course = _create_content(learning_client, author)

    linked = learning_client.post("/learning/quizzes", headers=author, json=_quiz_payload(content_id=course["id"]))
    assert linked.status_code == 201, linked.text
    assert linked.json()["content"] == {"id": course["id"], "kind": "course", "title": "附件课程", "published": True}
    alone = learning_client.post("/learning/quizzes", headers=author, json=_quiz_payload(title="独立答题"))
    assert alone.status_code == 201
    assert alone.json()["content_id"] is None and alone.json()["content"] is None

    quiz_id = linked.json()["id"]
    assert learning_client.post(f"/learning/quizzes/{quiz_id}/start", headers=author).status_code == 200
    listed = {q["id"]: q for q in learning_client.get("/learning/quizzes", headers=student).json()}
    assert listed[quiz_id]["content_id"] == course["id"]
    assert alone.json()["id"] not in listed  # 草稿对他人不可见

    # 开始后题目锁定，但归属仍可调整：先解绑，再挂回去
    moved = learning_client.put(f"/learning/quizzes/{quiz_id}/content", headers=author, json={"content_id": None})
    assert moved.status_code == 200 and moved.json()["content"] is None
    moved = learning_client.put(f"/learning/quizzes/{quiz_id}/content", headers=author, json={"content_id": course["id"]})
    assert moved.json()["content_id"] == course["id"]
    assert learning_client.put(f"/learning/quizzes/{quiz_id}/content", headers=student, json={"content_id": None}).status_code == 403

    # 草稿编辑也能改归属
    draft_id = alone.json()["id"]
    edited = learning_client.put(f"/learning/quizzes/{draft_id}", headers=author, json=_quiz_payload(content_id=course["id"]))
    assert edited.status_code == 200 and edited.json()["content_id"] == course["id"]

    # 删除课程后，随课答题保留并变成独立答题
    deleted = learning_client.delete(f"/learning/contents/{course['id']}", headers=author)
    assert deleted.status_code == 200 and deleted.json()["unlinked_quizzes"] == 2
    detail = learning_client.get(f"/learning/quizzes/{quiz_id}", headers=student)
    assert detail.status_code == 200 and detail.json()["content_id"] is None


def test_quiz_link_respects_content_visibility(learning_client):
    author = _login(learning_client, "quiz_author")
    student = _login(learning_client, "quiz_student")
    draft_course = _create_content(learning_client, author, published=False)

    # 别人的未发布课程不能关联，也不能借此探测标题
    refused = learning_client.post("/learning/quizzes", headers=student, json=_quiz_payload(content_id=draft_course["id"]))
    assert refused.status_code == 404
    assert learning_client.post("/learning/quizzes", headers=author, json=_quiz_payload(content_id=99999)).status_code == 404

    # 作者可以挂到自己的草稿课程；开始答题后，成员能看到答题但看不到未发布课程的信息
    quiz = learning_client.post("/learning/quizzes", headers=author, json=_quiz_payload(content_id=draft_course["id"])).json()
    assert quiz["content"]["published"] is False
    learning_client.post(f"/learning/quizzes/{quiz['id']}/start", headers=author)
    seen = next(q for q in learning_client.get("/learning/quizzes", headers=student).json() if q["id"] == quiz["id"])
    assert seen["content"] is None and seen["content_id"] is None
    assert "附件课程" not in str(seen)
