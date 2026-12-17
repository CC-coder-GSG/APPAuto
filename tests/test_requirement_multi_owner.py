"""任务分配台 · 多人负责（2026-12-17）：一个需求多位负责人，每人一条自己的禅道子任务。"""
from __future__ import annotations

from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import requirements as routes
from app.models import Requirement, RequirementAssignee, User, UserRole, Version, VersionType
from app.models.zentao_task_mirror import ZentaoTaskMirror
from app.services.assignment_validation import validate_assignments
from app.services.requirement_owner_service import apply_owners, is_owner, owner_ids, owned_clause
from app.services.requirement_service import RequirementService
from app.services.requirement_task_service import RequirementTaskService
import app.services.zentao_task_sync_service as tss
from app.services.zentao_task_sync_service import ZentaoTaskSyncService
from tests.test_zentao_task_sync import FakeClient


@pytest.fixture()
def setup(db_session, monkeypatch):
    monkeypatch.setattr(tss, "get_holiday_map", lambda db, a, b: {})
    major = Version(version_no="V9.1", version_type=VersionType.MAJOR, zentao_execution_id=2001)
    db_session.add(major)
    db_session.flush()
    alice = User(username="alice", display_name="爱丽丝", password_hash="x", zentao_account="alice")
    bob = User(username="bob", display_name="鲍勃", password_hash="x", zentao_account="bob")
    carol = User(username="carol", display_name="卡萝", password_hash="x", zentao_account="carol")
    boss = User(username="boss", display_name="老板", password_hash="x", zentao_account="boss", role=UserRole.ADMIN)
    db_session.add_all([alice, bob, carol, boss])
    db_session.flush()
    req = Requirement(zentao_req_id="ST1", title="复杂需求", major_version_id=major.id, zentao_story_id=7001)
    db_session.add(req)
    db_session.commit()
    return {"major": major, "alice": alice, "bob": bob, "carol": carol, "boss": boss, "req": req}


def _publish(db, setup, ids):
    items = validate_assignments(db, setup["major"].id, [{"requirement_id": setup["req"].id, "owner_ids": ids}])
    users_map = {u.id: u.shown_name for u in db.query(User).all()}
    return items, RequirementService(db).assign_and_publish(setup["major"].id, items, users_map, actor_id=setup["boss"].id)


def test_owner_ids_normalized_and_validated(db_session, setup):
    a, b = setup["alice"].id, setup["bob"].id
    items = validate_assignments(db_session, setup["major"].id,
                                 [{"requirement_id": setup["req"].id, "owner_ids": [a, b, a, None]}])
    assert items[0]["owner_ids"] == [a, b] and items[0]["owner_id"] == a
    # 旧客户端只传 owner_id 仍可用
    legacy = validate_assignments(db_session, setup["major"].id, [{"requirement_id": setup["req"].id, "owner_id": b}])
    assert legacy[0]["owner_ids"] == [b]
    with pytest.raises(Exception):
        validate_assignments(db_session, setup["major"].id, [{"requirement_id": setup["req"].id, "owner_ids": [999999]}])


def test_publish_multi_owners_and_create_one_task_each(db_session, monkeypatch, setup):
    a, b, c = setup["alice"], setup["bob"], setup["carol"]
    items, result = _publish(db_session, setup, [a.id, b.id, c.id])
    req = setup["req"]
    db_session.refresh(req)
    assert req.owner_id == a.id and owner_ids(req) == [a.id, b.id, c.id]
    assert is_owner(req, c.id) and not is_owner(req, setup["boss"].id)
    assert db_session.query(Requirement).filter(owned_clause(b.id)).count() == 1

    client = FakeClient(assignable={"alice": "爱丽丝", "bob": "鲍勃", "carol": "卡萝"})
    monkeypatch.setattr(tss, "get_system_zentao_client", lambda db: client)
    res = ZentaoTaskSyncService(db_session).create_tasks_for_assignment(
        setup["major"].id, items, est_started="2026-12-21", deadline="2026-12-25", actor=setup["boss"])
    assert res["ok"], res["errors"]
    children = [t for t in client.created if t.get("story") == 7001]
    assert sorted(t["assigned_to"] for t in children) == ["alice", "bob", "carol"]
    # 多人负责时子任务名带负责人姓名，便于在禅道区分
    assert {t["name"] for t in children} == {"[测试]复杂需求（爱丽丝）", "[测试]复杂需求（鲍勃）", "[测试]复杂需求（卡萝）"}
    db_session.refresh(req)
    co = {row.user_id: row.zentao_task_id for row in req.co_owners}
    by_account = {t["assigned_to"]: t["id"] for t in children}
    assert req.zentao_task_id == by_account["alice"]
    assert co == {b.id: by_account["bob"], c.id: by_account["carol"]}

    # 再点一次「更新禅道任务」：都已有任务，不重复创建
    client.created.clear()
    client._existing_tasks = [{"id": tid, "type": "test", "story": 7001, "parent": res["parent_task_id"],
                               "status": "wait", "assignedTo": {"account": acc}} for acc, tid in by_account.items()]
    again = ZentaoTaskSyncService(db_session).create_tasks_for_assignment(
        setup["major"].id, items, est_started="2026-12-21", deadline="2026-12-25", actor=setup["boss"])
    assert again["ok"] and client.created == []


def test_co_owner_adopts_own_existing_task_without_stealing_primary(db_session, monkeypatch, setup):
    a, b = setup["alice"], setup["bob"]
    items, _ = _publish(db_session, setup, [a.id, b.id])
    # 禅道里同一 story 已有两条任务：一条指派 alice（更早），一条指派 bob（更新、id 更大）
    existing = [{"id": 501, "type": "test", "story": 7001, "parent": 9, "status": "doing", "assignedTo": {"account": "alice"}},
                {"id": 502, "type": "test", "story": 7001, "parent": 9, "status": "wait", "assignedTo": {"account": "bob"}}]
    client = FakeClient(assignable={"alice": "爱丽丝", "bob": "鲍勃"}, existing_tasks=existing)
    monkeypatch.setattr(tss, "get_system_zentao_client", lambda db: client)
    res = ZentaoTaskSyncService(db_session).create_tasks_for_assignment(setup["major"].id, items, actor=setup["boss"])
    assert res["ok"], res["errors"]
    req = setup["req"]
    db_session.refresh(req)
    assert req.zentao_task_id == 501            # 主负责人认领本人那条，而不是 id 最大的 bob 那条
    assert req.co_owners[0].zentao_task_id == 502
    assert client.created == [] and client.reassigned == []


def test_replacing_a_co_owner_hands_over_their_task(db_session, monkeypatch, setup):
    a, b, c = setup["alice"], setup["bob"], setup["carol"]
    req = setup["req"]
    req.owner_id, req.zentao_task_id = a.id, 601
    req.co_owners.append(RequirementAssignee(user_id=b.id, position=1, zentao_task_id=602))
    db_session.commit()
    items, result = _publish(db_session, setup, [a.id, c.id])  # bob 换成 carol
    db_session.refresh(req)
    assert [(r.user_id, r.zentao_task_id) for r in req.co_owners] == [(c.id, 602)]
    assert result["orphaned_tasks"] == []
    assert any("负责人" in m for m in result["change_msgs"])

    existing = [{"id": 601, "type": "test", "story": 7001, "status": "wait", "assignedTo": {"account": "alice"}},
                {"id": 602, "type": "test", "story": 7001, "status": "wait", "assignedTo": {"account": "bob"}}]
    client = FakeClient(assignable={"alice": "爱丽丝", "carol": "卡萝"}, existing_tasks=existing)
    monkeypatch.setattr(tss, "get_system_zentao_client", lambda db: client)
    res = ZentaoTaskSyncService(db_session).create_tasks_for_assignment(setup["major"].id, items, actor=setup["boss"])
    assert res["ok"], res["errors"]
    assert (602, "carol") in client.reassigned and client.created == []


def test_removing_co_owner_reports_kept_task_and_keeps_completion(db_session, setup):
    a, b = setup["alice"], setup["bob"]
    req = setup["req"]
    req.owner_id, req.zentao_task_id, req.case_completed = a.id, 601, True
    req.co_owners.append(RequirementAssignee(user_id=b.id, position=1, zentao_task_id=602))
    db_session.commit()
    _, result = _publish(db_session, setup, [a.id])
    db_session.refresh(req)
    assert req.co_owners == [] and req.zentao_task_id == 601 and req.case_completed
    assert [o["task_id"] for o in result["orphaned_tasks"]] == [602]


def test_promoting_co_owner_swaps_primary_task(db_session, setup):
    a, b = setup["alice"], setup["bob"]
    req = setup["req"]
    req.owner_id, req.zentao_task_id, req.task_started_at = a.id, 601, datetime(2026, 12, 17, 9)
    req.co_owners.append(RequirementAssignee(user_id=b.id, position=1, zentao_task_id=602))
    db_session.add_all([ZentaoTaskMirror(task_id=601, execution_id=2001, name="a", status="doing", assigned_to="alice"),
                        ZentaoTaskMirror(task_id=602, execution_id=2001, name="b", status="wait", assigned_to="bob")])
    db_session.commit()
    _publish(db_session, setup, [b.id, a.id])
    db_session.refresh(req)
    assert (req.owner_id, req.zentao_task_id, req.zentao_task_assigned_to) == (b.id, 602, "bob")
    assert [(r.user_id, r.zentao_task_id) for r in req.co_owners] == [(a.id, 601)]
    # 原主任务的计时搬到了任务镜像，需求上不再残留
    assert req.task_started_at is None
    assert db_session.get(ZentaoTaskMirror, 601).local_started_at == datetime(2026, 12, 17, 9)


def test_co_owner_task_counted_even_without_story(db_session, setup):
    a, b = setup["alice"], setup["bob"]
    req = setup["req"]
    req.zentao_story_id = None
    apply_owners(db_session, req, [a.id, b.id])
    req.zentao_task_id = 701
    req.co_owners[0].zentao_task_id = 702
    db_session.add_all([ZentaoTaskMirror(task_id=701, execution_id=2001, name="a", type="test", status="done", assigned_to="alice"),
                        ZentaoTaskMirror(task_id=702, execution_id=2001, name="b", type="test", status="wait", assigned_to="bob")])
    db_session.commit()
    rows = RequirementTaskService(db_session).rows_by_requirement([req])[req.id]
    assert [t.task_id for t in rows] == [701, 702]


def test_admin_list_and_workbench_visibility(db_session, setup):
    a, b = setup["alice"], setup["bob"]
    req = setup["req"]
    apply_owners(db_session, req, [a.id, b.id])
    db_session.commit()
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_current_user] = lambda: setup["boss"]
    rows = TestClient(app).get(f"/requirements/admin/list?major_version_id={setup['major'].id}").json()
    assert rows[0]["owner_ids"] == [a.id, b.id]
    assert [o["is_primary"] for o in rows[0]["owners"]] == [True, False]

    from app.services.workbench_service import WorkbenchService
    mine = WorkbenchService(db_session).get_my_workbench(current_user=b, major_version_id=setup["major"].id)
    assert [r["id"] for r in mine] == [req.id]
