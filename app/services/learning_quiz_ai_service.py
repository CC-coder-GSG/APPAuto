"""AI 出题：QA Learn 根据推送过的文章出题，管理员逐题看过、选用后变成答题活动草稿。

题目和原文依据保存在 QA Learn，平台只在导入时写入 LearningQuiz；导入后照常编辑、预览、开始答题。
管理员在导入前改过、加上的题随导入请求一起提交，QA Learn 里仍是 AI 的原题。
题目由模型生成，前端必须按不可信文本渲染。
"""
from __future__ import annotations

import uuid
from typing import Any, Optional

from fastapi import HTTPException
from pydantic import ValidationError

from app.learning_api import QuestionPayload, _dump
from app.models import DailyArticleRead, LearningQuestion, LearningQuiz, User
from app.services.audit_service import audit
from app.services.content_review_service import _reviewer_name
from app.services.learning_steer_service import LearningSteerService, is_configured  # noqa: F401
from app.services.staff_scope import in_service_clause


class LearningQuizAIService(LearningSteerService):
    def _read(self, op: str, **data: Any) -> dict:
        body = self._call(op, **data)
        if body["status"] == "bad_request":  # 参数已校验过，只可能是还没有升级的 QA Learn
            raise HTTPException(status_code=503, detail="QA Learn 还没有升级到支持 AI 出题的版本")
        return self._body(body)

    # ── 学完没有 ──
    def _readers(self, issues: list[int]) -> tuple[int, dict[int, set[int]]]:
        """在职组员人数，以及每篇文章读完的组员。"""
        members = {x for (x,) in self.db.query(User.id).filter(User.is_team_member.is_(True), in_service_clause())}
        out: dict[int, set[int]] = {i: set() for i in issues}
        if issues:
            for issue, user in self.db.query(DailyArticleRead.issue_id, DailyArticleRead.user_id).filter(DailyArticleRead.issue_id.in_(issues)):
                if user in members:
                    out[issue].add(user)
        return len(members), out

    def _decorate(self, sets: list[dict]) -> list[dict]:
        total, readers = self._readers(sorted({i for x in sets for i in x.get("issues") or []}))
        refs = [x["used_ref"] for x in sets if x.get("used_ref")]
        quizzes = {q.id: q for q in self.db.query(LearningQuiz).filter(LearningQuiz.id.in_(refs))} if refs else {}
        for x in sets:
            done = [readers[i] for i in x.get("issues") or []]
            quiz = quizzes.get(x.get("used_ref"))
            x["created_by"] = _reviewer_name(x.get("created_by"))
            x["members"] = total
            x["finished"] = len(set.intersection(*done)) if done else 0  # 所有文章都读完的人数
            x["quiz"] = {"id": quiz.id, "title": quiz.title, "status": quiz.status.value, "creator_id": quiz.creator_id} if quiz else None
        return sets

    def articles(self, offset: int) -> dict:
        out = self._read("quiz_articles", offset=offset)
        total, readers = self._readers([x["id"] for x in out["items"]])
        for x in out["items"]:
            x["read_count"] = len(readers[x["id"]])
        return {**out, "members": total}

    def sets(self, offset: int) -> dict:
        body = self._call("quizzes", offset=offset)
        if body["status"] == "bad_request":
            return {"supported": False, "enabled": False, "items": [], "total": 0}
        out = self._body(body)
        return {"supported": True, **out, "items": self._decorate(out["items"])}

    def get(self, set_id: uuid.UUID) -> dict:
        item = self._decorate([self._read("quiz", set_id=str(set_id))["item"]])[0]
        _, readers = self._readers([p["issue_id"] for p in item["parts"]])
        for p in item["parts"]:
            p["read_count"] = len(readers[p["issue_id"]])
        return item

    # ── 导入为答题活动草稿 ──
    def use(self, set_id: uuid.UUID, title: str, questions: list, actor: User) -> dict:
        """questions：题目编号（原样采用），或者 OwnQuestion（改过的、自己加的）。"""
        item = self._read("quiz", set_id=str(set_id))["item"]
        old: Optional[int] = item.get("used_ref")
        if old and self.db.get(LearningQuiz, old):
            raise HTTPException(status_code=409, detail="这次出的题已经导入过答题活动，请刷新。要重新导入，先删掉那份草稿")
        have = {q["id"]: q for p in item["parts"] for q in p["questions"]}
        if any(i not in have for i in (q if isinstance(q, int) else q.id for q in questions) if i is not None):
            raise HTTPException(status_code=409, detail="题目有变化，请刷新后重新选择")
        changed = [q.id for q in questions if not isinstance(q, int) and q.id]
        added = sum(not isinstance(q, int) and not q.id for q in questions)
        quiz = LearningQuiz(creator_id=actor.id, title=title)
        for index, item_ in enumerate(questions, start=1):
            own = not isinstance(item_, int)
            q = item_.model_dump() if own else have[item_]
            if own and not q["prompt"].strip():
                raise HTTPException(status_code=400, detail=f"第 {index} 道题没有题目")
            try:
                p = QuestionPayload(
                    question_type=q["kind"], prompt=q["prompt"].strip(), score=10, options=q["options"] if q["kind"] != "fill_blank" else [], correct_answers=q["answers"],
                    fill_grading_mode="normalized" if q["kind"] == "fill_blank" else None,
                )
            except ValidationError as error:
                if own:
                    raise HTTPException(status_code=400, detail=f"第 {index} 道题：{error.errors()[0]['msg'].removeprefix('Value error, ')}") from None
                raise HTTPException(status_code=409, detail=f"第 {index} 道题的格式不对，请修改或去掉它再导入") from None
            quiz.questions.append(LearningQuestion(
                position=index, question_type=p.question_type, prompt=p.prompt, score=p.score, options_json=_dump(p.options),
                correct_answers_json=_dump(p.correct_answers), fill_grading_mode=p.fill_grading_mode, match_count=p.match_count,
            ))
        self.db.add(quiz)
        self.db.flush()
        try:
            # 先在 QA Learn 占住：两个人同时导入时只有一个成功，另一个整份回滚
            body = self._call("quiz_used", user_id=actor.id, username=actor.username, set_id=str(set_id), ref=quiz.id, base=old)
            if body["status"] == "stale":
                raise HTTPException(status_code=409, detail="刚刚有别人导入了这次出的题，请刷新")
            self._body(body, "quiz_used")
        except HTTPException:
            self.db.rollback()
            raise
        self.db.commit()
        audit(self.db, action="learning_quiz_ai.use", target_type="learning_quiz", actor_id=actor.id, target_id=str(quiz.id), detail=f"set={set_id}; 共 {len(questions)} 题，改过 {len(changed)} 题 {changed}，自己加 {added} 题"[:500])
        return {"status": "ok", "quiz_id": quiz.id}
