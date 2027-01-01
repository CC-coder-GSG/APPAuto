from __future__ import annotations

import json
from datetime import date

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.learning_quiz_ai_service as qs
from app.api.deps import get_db
from app.core.config import settings
from app.main import app
from app.models import AuditLog, DailyArticleRead, LearningQuiz, User, UserRole

SID = "11111111-1111-4111-8111-111111111111"
URL = f"/learning-quiz-ai/{SID}"
NEW = {"set_id": SID, "title": " 前四课 测验 ", "issues": [1, 2], "per_article": 3, "kinds": ["single_choice", "fill_blank"]}
CHOICE = {"id": 5, "kind": "single_choice", "prompt": "先做什么？", "options": ["复现", "提单", "重启"], "answers": ["复现"], "explanation": "…", "evidence": "…"}
MULTI = {**CHOICE, "id": 6, "kind": "multiple_choice", "answers": ["复现", "提单"]}
FILL = {**CHOICE, "id": 7, "kind": "fill_blank", "prompt": "先 ___ 再提单", "options": [], "answers": ["复现", "重现"]}


def detail(**extra):
    parts = [{"call_id": "c", "issue_id": 1, "status": "done", "questions": [CHOICE, MULTI]}, {"call_id": "d", "issue_id": 2, "status": "done", "questions": [FILL]}]
    return {"status": "ok", "item": {"id": SID, "title": "t", "created_by": "omniqa:1:boss", "issues": [1, 2], "used_ref": None, "parts": parts, **extra}}


@pytest.fixture()
def ai(db_session, monkeypatch):
    def user(name, role=UserRole.USER, **kw):
        u = User(username=name, password_hash=User.hash_password("pass"), role=role, **kw)
        db_session.add(u)
        db_session.flush()
        return u

    user("boss", UserRole.ADMIN)
    a, b, gone, outside = user("a"), user("b"), user("gone", left_at=date(2026, 1, 1)), user("outside", is_team_member=False)
    db_session.add_all([DailyArticleRead(user_id=u.id, issue_id=i, title="x") for u, i in ((a, 1), (a, 2), (b, 1), (gone, 1), (gone, 2), (outside, 1), (outside, 2))])
    db_session.commit()
    monkeypatch.setattr(settings, "qa_learn_review_url", "https://qa-learn.test/webhook/qa-learn/v1/review/api")
    monkeypatch.setattr(settings, "qa_learn_api_key", "k")
    calls, replies = [], {}

    def handler(request):
        calls.append(json.loads(request.content))
        return httpx.Response(200, json=replies.get(calls[-1]["op"], {"status": "ok"}))

    real = qs.LearningQuizAIService.__init__
    monkeypatch.setattr(qs.LearningQuizAIService, "__init__", lambda self, db: real(self, db, lambda **kw: httpx.Client(transport=httpx.MockTransport(handler), **kw)))
    app.dependency_overrides[get_db] = lambda: (yield db_session)
    client = TestClient(app)

    class Ctx:
        def send(self, method, url, body=None, user="boss"):
            token = client.post("/auth/token", data={"username": user, "password": "pass"}).json()["access_token"]
            return client.request(method, url, headers={"Authorization": f"Bearer {token}"}, **({"json": body} if body is not None else {}))

    ctx = Ctx()
    ctx.client, ctx.calls, ctx.replies, ctx.db = client, calls, replies, db_session
    yield ctx
    app.dependency_overrides.pop(get_db, None)


def test_admin_only(ai):
    for method, url, body in (("get", "/learning-quiz-ai", None), ("get", "/learning-quiz-ai/articles", None), ("get", URL, None), ("post", "/learning-quiz-ai", NEW), ("post", f"{URL}/retry", None), ("delete", URL, None), ("post", f"{URL}/use", {"title": "t", "questions": [5]})):
        assert ai.client.request(method, url, **({"json": body} if body else {})).status_code == 401
        assert ai.send(method, url, body, "a").status_code == 403
    assert ai.calls == []


def test_reading_progress_counts_only_current_members(ai):
    ai.replies["steer_quiz_articles"] = {"status": "ok", "total": 2, "items": [{"id": 1}, {"id": 2}]}
    r = ai.send("get", "/learning-quiz-ai/articles").json()
    assert (r["members"], [x["read_count"] for x in r["items"]]) == (3, [2, 1])  # boss、a、b 在职；离职和非组员不算
    ai.replies["steer_quizzes"] = {"status": "ok", "enabled": True, "paused": None, "daily": 20, "used": 1, "total": 1, "items": [{"id": SID, "issues": [1, 2], "created_by": "omniqa:1:boss", "used_ref": None}]}
    r = ai.send("get", "/learning-quiz-ai").json()
    x = r["items"][0]
    assert (r["supported"], x["finished"], x["members"], x["created_by"], x["quiz"]) == (True, 1, 3, "boss", None)
    ai.replies["steer_quizzes"] = {"status": "bad_request"}
    assert ai.send("get", "/learning-quiz-ai").json()["supported"] is False  # 还没有升级的 QA Learn


def test_create_and_errors(ai):
    assert ai.send("post", "/learning-quiz-ai", NEW).status_code == 200
    sent = ai.calls[-1]
    assert (sent["op"], sent["set_id"], sent["title"], sent["issues"], sent["username"]) == ("steer_quiz_new", SID, "前四课 测验", [1, 2], "boss")
    n = len(ai.calls)
    for bad in ({"set_id": "x"}, {"title": "  "}, {"title": "长" * 101}, {"issues": []}, {"issues": [1, 1]}, {"issues": [0]}, {"issues": list(range(1, 22))}, {"per_article": 0}, {"per_article": 11}, {"kinds": []}, {"kinds": ["short_answer"]}, {"kinds": ["fill_blank"] * 2}):
        assert ai.send("post", "/learning-quiz-ai", {**NEW, **bad}).status_code == 422, bad
    assert len(ai.calls) == n
    for status, code in (("quiz_off", 409), ("not_found", 409), ("bad_request", 400)):
        ai.replies["steer_quiz_new"] = {"status": status}
        assert ai.send("post", "/learning-quiz-ai", NEW).status_code == code
    ai.replies["steer_quiz"] = {"status": "quiz_gone"}
    assert ai.send("get", URL).status_code == 404


def test_use_creates_a_draft_quiz(ai):
    ai.replies["steer_quiz"] = detail()
    r = ai.send("post", f"{URL}/use", {"title": "前四课测验", "questions": [7, 5, 6]})
    assert r.status_code == 201
    quiz = ai.db.get(LearningQuiz, r.json()["quiz_id"])
    assert (quiz.title, quiz.status.value, quiz.creator.username, [q.question_type.value for q in quiz.questions]) == ("前四课测验", "draft", "boss", ["fill_blank", "single_choice", "multiple_choice"])
    assert (json.loads(quiz.questions[0].correct_answers_json), quiz.questions[0].fill_grading_mode.value, quiz.questions[1].score) == (["复现", "重现"], "normalized", 10)
    assert {k: ai.calls[-1][k] for k in ("op", "ref", "base")} == {"op": "steer_quiz_used", "ref": quiz.id, "base": None}
    assert ai.db.query(AuditLog).filter(AuditLog.action == "learning_quiz_ai.use").count() == 1
    # 草稿可以照常打开编辑，别人看不到
    assert ai.send("get", f"/learning/quizzes/{quiz.id}").status_code == 200 and ai.send("get", f"/learning/quizzes/{quiz.id}", user="a").status_code == 404
    # 已经导入过：不再生成第二份；草稿删掉后可以重新导入
    ai.replies["steer_quiz"] = detail(used_ref=quiz.id)
    assert ai.send("post", f"{URL}/use", {"title": "t", "questions": [5]}).status_code == 409
    assert ai.send("get", URL).json()["quiz"] == {"id": quiz.id, "title": "前四课测验", "status": "draft", "creator_id": quiz.creator_id}
    old = quiz.id
    assert ai.send("delete", f"/learning/quizzes/{old}").status_code == 200
    assert ai.send("post", f"{URL}/use", {"title": "t", "questions": [5]}).status_code == 201
    assert ai.calls[-1]["base"] == old


def test_use_takes_edited_and_added_questions(ai):
    """导入前改过的题、自己加的题一起进草稿；没改的仍用 QA Learn 里的原题。"""
    ai.replies["steer_quiz"] = detail()
    edited = {"id": 6, "kind": "single_choice", "prompt": " 发现问题后先做什么？ ", "options": ["先复现", "先提单", " "], "answers": ["先复现"]}
    added = [{"kind": "multiple_choice", "prompt": "缺陷单要写什么？", "options": ["步骤", "版本", "心情"], "answers": ["步骤", "版本"]}, {"kind": "fill_blank", "prompt": "RTK 的固定解英文是？", "options": ["多余"], "answers": ["FIX", "fixed"]}]
    r = ai.send("post", f"{URL}/use", {"title": "测验", "questions": [5, edited, *added]})
    assert r.status_code == 201, r.text
    quiz = ai.db.get(LearningQuiz, r.json()["quiz_id"])
    assert [(q.question_type.value, q.prompt, json.loads(q.options_json), json.loads(q.correct_answers_json), q.score) for q in quiz.questions] == [
        ("single_choice", "先做什么？", ["复现", "提单", "重启"], ["复现"], 10), ("single_choice", "发现问题后先做什么？", ["先复现", "先提单"], ["先复现"], 10),
        ("multiple_choice", "缺陷单要写什么？", ["步骤", "版本", "心情"], ["步骤", "版本"], 10), ("fill_blank", "RTK 的固定解英文是？", [], ["FIX", "fixed"], 10)]
    assert "改过 1 题 [6]，自己加 2 题" in ai.db.query(AuditLog).filter(AuditLog.action == "learning_quiz_ai.use").one().detail
    assert "发现问题后" not in json.dumps(ai.calls[-1], ensure_ascii=False)  # 改动不回传


def test_bad_edited_questions_are_refused(ai):
    ai.replies["steer_quiz"] = detail()
    good = {"kind": "single_choice", "prompt": "p", "options": ["a", "b"], "answers": ["a"]}
    cases = [({**good, "id": 99}, 409, "刷新"), ({**good, "prompt": "  "}, 400, "没有题目"), ({**good, "options": ["a"]}, 400, "至少需要两个"), ({**good, "answers": ["c"]}, 400, "来自选项"), ({**good, "answers": ["a", "b"]}, 400, "只能有一个"),
             ({**good, "kind": "fill_blank", "answers": [" "]}, 400, "参考答案"), ({**good, "kind": "short_answer"}, 422, ""), ({**good, "answers": []}, 422, ""), ({**good, "options": ["a"] * 11}, 422, ""), ({**good, "prompt": "长" * 2001}, 422, "")]
    for q, code, text in cases:
        r = ai.send("post", f"{URL}/use", {"title": "t", "questions": [5, q]})
        assert (r.status_code, text in r.text) == (code, True), (q, r.text)
    assert ai.send("post", f"{URL}/use", {"title": "t", "questions": [5, {**good, "id": 5}]}).status_code == 422  # 同一题不能又原样又改过
    assert ai.db.query(LearningQuiz).count() == 0


def test_use_leaves_nothing_behind_on_failure(ai):
    ai.replies["steer_quiz"] = detail()
    for reply, code in (({"status": "stale", "ref": 9}, 409), ({"status": "quiz_gone"}, 404), ({"status": "surprise"}, 502)):
        ai.replies["steer_quiz_used"] = reply
        assert ai.send("post", f"{URL}/use", {"title": "t", "questions": [5]}).status_code == code
    for body, code in (({"title": "t", "questions": [99]}, 409), ({"title": "t", "questions": []}, 422), ({"title": "t", "questions": [5, 5]}, 422), ({"title": " ", "questions": [5]}, 422)):
        assert ai.send("post", f"{URL}/use", body).status_code == code
    bad = detail()
    bad["item"]["parts"][0]["questions"][0] = {**CHOICE, "answers": ["不在选项里"]}
    ai.replies["steer_quiz"] = bad
    assert ai.send("post", f"{URL}/use", {"title": "t", "questions": [5]}).status_code == 409
    assert ai.db.query(LearningQuiz).count() == 0


def test_reviewed_draft_can_be_edited_before_start(ai):
    """审核时挑过的题，导入后还能改、加、删；点开始之前组员看不到。"""
    ai.replies["steer_quiz"] = detail()
    qid = ai.send("post", f"{URL}/use", {"title": "测验", "questions": [5, 6]}).json()["quiz_id"]
    url = f"/learning/quizzes/{qid}"
    edited = {"question_type": "single_choice", "prompt": "发现问题后先做什么？", "score": 20, "options": ["先复现", "先提单"], "correct_answers": ["先复现"]}
    added = {"question_type": "short_answer", "prompt": "写一条你最近发现的缺陷", "score": 30, "options": [], "correct_answers": []}
    r = ai.send("put", url, {"title": "测验", "questions": [edited, added]})
    assert r.status_code == 200, r.text
    ai.db.expire_all()
    quiz = ai.db.get(LearningQuiz, qid)
    assert [(q.question_type.value, q.prompt, q.score) for q in quiz.questions] == [("single_choice", "发现问题后先做什么？", 20), ("short_answer", "写一条你最近发现的缺陷", 30)]
    assert ai.send("get", url, user="a").status_code == 404
    assert ai.send("post", f"{url}/start").status_code == 200
    assert ai.send("get", url, user="a").status_code == 200
    assert ai.send("put", url, {"title": "测验", "questions": [edited]}).status_code >= 400  # 开始后不能再改
