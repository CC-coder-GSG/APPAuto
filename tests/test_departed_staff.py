"""离职员工：历史数据仍计入团队统计，但不再占报表对比栏、不再出现在选人/缺考名单。"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from fastapi import HTTPException

from app.core.exceptions import ValidationFailed
from app.models import (
    BugSourceType,
    BugTracking,
    FeedbackRecord,
    FeedbackStatus,
    Requirement,
    User,
    UserRole,
    Version,
    VersionType,
)
from app.services.assignment_validation import validate_assignments
from app.services.learning_service import LearningService
from app.services.report_service import ReportService
from app.services.task_board_service import TaskBoardService
from app.services.user_service import UserService


def _user(db, username, role=UserRole.USER, team=True, left_at=None):
    u = User(
        username=username,
        password_hash=User.hash_password("pw"),
        role=role,
        is_team_member=team,
        left_at=left_at,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def _major(db, no):
    v = Version(version_no=no, version_type=VersionType.MAJOR)
    db.add(v)
    db.commit()
    db.refresh(v)
    return v


def _bug(db, major, creator, bug_id, created_at):
    db.add(BugTracking(
        major_version_id=major.id, source_type=BugSourceType.MANUAL, bug_id=bug_id,
        created_by_id=creator.id, created_at=created_at,
    ))
    db.commit()


def test_report_keeps_departed_history_but_hides_row_outside_tenure(db_session):
    admin = _user(db_session, "dep_rpt_admin", role=UserRole.ADMIN)
    gone = _user(db_session, "dep_rpt_gone", left_at=date(2026, 2, 15))
    major = _major(db_session, "V8100")
    _bug(db_session, major, gone, "b#8101", datetime(2026, 2, 10, 10, 0))
    _bug(db_session, major, admin, "b#8102", datetime(2026, 3, 10, 10, 0))
    svc = ReportService(db_session)

    # 查询区间与在职期重叠：照常有一栏，且计入团队合计（不会落到「未归属」）
    feb = svc.summary(date(2026, 2, 1), date(2026, 2, 28), admin, user_id=0)
    team = {r["username"]: r for r in feb["team_comparison"]}
    assert team["dep_rpt_gone"]["created_bugs"] == 1
    assert feb["overview"]["created_bugs"] == 1
    assert team.get("未归属 / 禅道同步", {}).get("created_bugs", 0) == 0

    # 离职日当天作为区间起点仍算重叠
    edge = svc.summary(date(2026, 2, 15), date(2026, 3, 31), admin, user_id=0)
    assert "dep_rpt_gone" in {r["username"] for r in edge["team_comparison"]}

    # 区间完全在离职之后：不再占一栏
    mar = svc.summary(date(2026, 3, 1), date(2026, 3, 31), admin, user_id=0)
    names = {r["username"] for r in mar["team_comparison"]}
    assert "dep_rpt_gone" not in names
    assert "dep_rpt_admin" in names

    # 跨越离职日的长区间：历史数据仍完整计入合计
    q1 = svc.summary(date(2026, 1, 1), date(2026, 3, 31), admin, user_id=0)
    assert q1["overview"]["created_bugs"] == 2


def test_set_departure_blocks_login_and_undo_restores(db_session):
    admin = _user(db_session, "dep_svc_admin", role=UserRole.ADMIN)
    target = _user(db_session, "dep_svc_target")
    target.session_token = "web-token"
    target.session_token_mobile = "mobile-token"
    db_session.commit()

    res = UserService.set_departure(db_session, target.id, date(2026, 11, 30), actor_id=admin.id)
    db_session.refresh(target)
    assert res["left_at"] == "2026-11-30"
    assert target.is_active is False and target.is_team_member is True
    assert target.session_token is None and target.session_token_mobile is None

    UserService.set_departure(db_session, target.id, None, actor_id=admin.id)
    db_session.refresh(target)
    assert target.left_at is None and target.is_active is True

    with pytest.raises(HTTPException) as e:
        UserService.set_departure(db_session, admin.id, date(2026, 11, 30), actor_id=admin.id)
    assert e.value.status_code == 400


def test_pending_work_counts_open_items(db_session):
    target = _user(db_session, "dep_pending")
    major = _major(db_session, "V8200")
    minor = Version(version_no="V8200.1", version_type=VersionType.MINOR, parent_id=major.id)
    db_session.add(minor)
    db_session.commit()
    fb = dict(major_version_id=major.id, minor_version_id=minor.id, assignee_id=target.id, creator_id=target.id)
    db_session.add_all([
        Requirement(zentao_req_id="r#8201", title="未测", major_version_id=major.id, owner_id=target.id),
        Requirement(zentao_req_id="r#8202", title="已测", major_version_id=major.id, owner_id=target.id, test_completed=True),
        FeedbackRecord(summary="待处理", status=FeedbackStatus.PROCESSING, **fb),
        FeedbackRecord(summary="已解决", status=FeedbackStatus.RESOLVED, **fb),
    ])
    db_session.commit()
    assert UserService.pending_work(db_session, target.id) == {"requirements": 1, "feedbacks": 1, "tasks": 0}


def test_task_board_excludes_departed_but_keeps_existing_assignment(db_session):
    admin = _user(db_session, "dep_tb_admin", role=UserRole.ADMIN)
    gone = _user(db_session, "dep_tb_gone")
    svc = TaskBoardService(db_session)
    task = svc.create_task(actor=admin, title="交接前的任务", assignee_id=gone.id)

    UserService.set_departure(db_session, gone.id, date.today(), actor_id=admin.id)
    assert gone.username not in {u["username"] for u in svc.list_team_candidates()}

    with pytest.raises(ValidationFailed):
        svc.create_task(actor=admin, title="新任务", assignee_id=gone.id)
    # 编辑历史任务、指派人不变时不应被拦
    svc.update_task(actor=admin, task_id=task["id"], patch={"title": "改个标题", "assignee_id": gone.id})


def test_learning_absent_skips_staff_who_left_before_assessment(db_session):
    author = _user(db_session, "dep_ln_author")
    _user(db_session, "dep_ln_left_before", left_at=date.today() - timedelta(days=1))
    left_after = _user(db_session, "dep_ln_left_after", left_at=date.today())
    svc = LearningService(db_session)
    topic = svc.create_topic(title="离职缺考", description=None, actor=author)
    a = svc.create_assessment(topic_id=topic["id"], actor=author)
    svc.upsert_questions(
        assessment_id=a["id"],
        questions=[{"type": "judge", "prompt": "1=1", "answer": "true", "score": 10}],
        actor=author,
    )
    svc.publish_assessment(assessment_id=a["id"], actor=author)
    svc.finalize(assessment_id=a["id"], actor=author)

    absent = {p["user_name"] for p in svc.results(a["id"], author)["absent"]}
    assert "dep_ln_left_before" not in absent
    assert left_after.shown_name in absent


def test_requirement_owner_cannot_be_newly_assigned_to_departed(db_session):
    gone = _user(db_session, "dep_req_gone", left_at=date(2026, 11, 1))
    major = _major(db_session, "V8300")
    kept = Requirement(zentao_req_id="r#8301", title="原负责人", major_version_id=major.id, owner_id=gone.id)
    fresh = Requirement(zentao_req_id="r#8302", title="新指派", major_version_id=major.id)
    db_session.add_all([kept, fresh])
    db_session.commit()

    # 原负责人保持不变：放行
    validate_assignments(db_session, major.id, [{"requirement_id": kept.id, "owner_id": gone.id}])
    with pytest.raises(HTTPException) as e:
        validate_assignments(db_session, major.id, [{"requirement_id": fresh.id, "owner_id": gone.id}])
    assert e.value.status_code == 400
