"""数据管理台「删除软件」：只能删没有业务数据的软件，且不留残余、不波及其他软件。"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql

from app.api.deps import get_db
from app.api.routes import software as software_routes
from app.core.exceptions import AppError
from app.models import (
    AuditLog,
    BugTracking,
    BuildRecord,
    FeatureTreeLog,
    FeatureTreeNode,
    Requirement,
    SoftwareProduct,
    TaskBoardTask,
    User,
    UserRole,
    Version,
    VersionType,
)
from app.services.auth_service import AuthService
from app.services.feature_tree_service import FeatureTreeService
from app.services.software_service import SoftwareService


@pytest.fixture()
def api(db_session):
    headers = {}
    for name, role in (("boss", UserRole.ADMIN), ("tester", UserRole.USER)):
        db_session.add(User(username=name, password_hash=User.hash_password("testpass123"), role=role))
        db_session.commit()
        token = AuthService.login_with_form(db_session, name, "testpass123")["access_token"]
        headers[name] = {"Authorization": f"Bearer {token}"}
    app = FastAPI()
    app.include_router(software_routes.router)

    @app.exception_handler(AppError)
    async def app_error(request, error):
        return JSONResponse(status_code=error.status_code, content={"detail": error.message})

    app.dependency_overrides[get_db] = lambda: db_session
    with TestClient(app) as client:
        yield client, headers, db_session


def _software(db, name):
    row = SoftwareProduct(name=name)
    db.add(row)
    db.commit()
    return row


def _version(db, software, no, parent=None):
    row = Version(
        version_no=no, software_id=software.id, parent_id=parent.id if parent else None,
        version_type=VersionType.MINOR if parent else VersionType.MAJOR,
    )
    db.add(row)
    db.commit()
    return row


def _pair(db):
    """正式软件（有版本和需求）+ 重复软件。"""
    real, dup = _software(db, "Survey Master"), _software(db, "Survey Master 5.0")
    major = _version(db, real, "V4.0")
    _version(db, real, "V4.0.1", major)
    db.add(Requirement(zentao_req_id="r#1", title="需求", major_version_id=major.id))
    db.commit()
    return real, dup


def _usage(client, headers, software_id):
    rows = client.get("/softwares/usage", headers=headers["boss"]).json()
    return next(r for r in rows if r["id"] == software_id)


def test_deletes_duplicate_software_and_leaves_the_real_one(api):
    client, headers, db = api
    real, dup = _pair(db)
    real_id, dup_id = real.id, dup.id
    # 打开过功能图谱会自动生成根节点，不能因此删不掉，也不能残留
    FeatureTreeService(db).get_tree(dup_id)
    FeatureTreeService(db).get_tree(real_id)
    db.add(FeatureTreeLog(software_id=dup_id, action="create", node_path="x"))
    db.commit()

    assert _usage(client, headers, dup_id)["deletable"] is True
    response = client.delete(f"/softwares/{dup_id}", headers=headers["boss"])

    assert response.status_code == 200
    assert [s["id"] for s in client.get("/softwares", headers=headers["boss"]).json()] == [real_id]
    assert db.query(FeatureTreeNode).filter_by(software_id=dup_id).count() == 0
    assert db.query(FeatureTreeLog).filter_by(software_id=dup_id).count() == 0
    assert db.query(FeatureTreeNode).filter_by(software_id=real_id).count() == 1
    assert db.query(Version).count() == 2
    assert db.query(Requirement).count() == 1
    log = db.query(AuditLog).filter_by(action="software.delete").one()
    assert log.target_id == str(dup_id)
    assert "Survey Master 5.0" in log.detail


def test_empty_versions_are_deleted_with_the_software(api):
    client, headers, db = api
    _, dup = _pair(db)
    dup_id = dup.id
    major = _version(db, dup, "V4.0")
    minor = _version(db, dup, "V4.0.1", major)
    minor.software_id = None  # 老数据：子版本没写 software_id，按父大版本归属
    db.commit()

    usage = _usage(client, headers, dup_id)
    assert (usage["major_count"], usage["minor_count"], usage["deletable"]) == (1, 1, True)
    body = client.delete(f"/softwares/{dup_id}", headers=headers["boss"]).json()

    assert (body["deleted_major"], body["deleted_minor"]) == (1, 1)
    assert {v.version_no for v in db.query(Version)} == {"V4.0", "V4.0.1"}
    assert db.query(Version).count() == 2


def _add_requirement(db, software):
    db.add(Requirement(zentao_req_id="r#9", title="t", major_version_id=_version(db, software, "M").id))


def _add_bug(db, software):
    major = _version(db, software, "M")
    minor = _version(db, software, "m", major)
    # 同一条 Bug 通过大版本、发现版本两列指向该软件，只能算 1 条
    db.add(BugTracking(bug_id="b#1", major_version_id=major.id, found_minor_version_id=minor.id))


def _add_task(db, software):
    from datetime import date
    db.add(TaskBoardTask(title="t", board_date=date(2026, 12, 22), software_id=software.id))


def _add_build(db, software):
    minor = _version(db, software, "m", _version(db, software, "M"))
    db.add(BuildRecord(job_name="j", build_number="1", build_status="SUCCESS", auto_archive_minor_version_id=minor.id))


def _add_tree_branch(db, software):
    root = FeatureTreeService(db).get_tree(software.id)["tree"]["id"]
    db.add(FeatureTreeNode(software_id=software.id, parent_id=root, name="绘图"))


def _add_root_note(db, software):
    root = FeatureTreeService(db).get_tree(software.id)["tree"]["id"]
    db.get(FeatureTreeNode, root).note_html = "<p>说明</p>"


@pytest.mark.parametrize("add, label", [
    (_add_requirement, "需求"),
    (_add_bug, "Bug"),
    (_add_task, "看板任务"),
    (_add_build, "构建记录"),
    (_add_tree_branch, "功能图谱分支"),
    (_add_root_note, "功能图谱分支"),
])
def test_software_with_business_data_cannot_be_deleted(api, add, label):
    client, headers, db = api
    _, dup = _pair(db)
    dup_id = dup.id
    add(db, dup)
    db.commit()
    versions = db.query(Version).count()

    usage = _usage(client, headers, dup_id)
    assert usage["deletable"] is False
    assert [(b["label"], b["count"]) for b in usage["blockers"]] == [(label, 1)]
    response = client.delete(f"/softwares/{dup_id}", headers=headers["boss"])

    assert response.status_code == 409
    assert f"{label} 1 条" in response.json()["detail"]
    assert db.get(SoftwareProduct, dup_id) is not None
    assert db.query(Version).count() == versions


def test_guards(api):
    client, headers, db = api
    only = _software(db, "唯一软件")
    only_id = only.id
    assert client.get("/softwares/usage", headers=headers["tester"]).status_code == 403
    assert client.delete(f"/softwares/{only_id}", headers=headers["tester"]).status_code == 403
    assert client.delete("/softwares/9999", headers=headers["boss"]).status_code == 404
    response = client.delete(f"/softwares/{only_id}", headers=headers["boss"])
    assert response.status_code == 409
    assert db.query(SoftwareProduct).count() == 1


def test_every_foreign_key_to_a_version_blocks_deletion():
    """新增业务表若引用版本 / 软件会自动纳入检查；这里确认关键表都被发现。"""
    from app.services import software_service as svc
    tables = {t.name for t in svc._foreign_key_refs(svc._versions)} | {t.name for t in svc._foreign_key_refs(svc._software)}
    assert {
        "requirements", "bug_tracking", "test_executions", "feedback_records", "field_test_records",
        "task_board_tasks", "bugly_applications", "build_verify_items", "bug_stage5_records",
    } <= tables


def test_statements_compile_for_postgres(db_session):
    """线上是 PostgreSQL：截获统计与删除用到的语句，用 psycopg 方言编译一遍。"""
    from sqlalchemy import event

    seen = []
    engine = db_session.get_bind()
    _, dup = _pair(db_session)
    admin = User(username="boss", password_hash="x", role=UserRole.ADMIN)
    db_session.add(admin)
    db_session.commit()
    listener = lambda conn, element, *_: seen.append(element)  # noqa: E731
    event.listen(engine, "before_execute", listener)
    try:
        SoftwareService(db_session).delete(dup.id, admin)
    finally:
        event.remove(engine, "before_execute", listener)
    sql = [str(s.compile(dialect=postgresql.dialect())) for s in seen]
    assert any("FOR UPDATE" in s for s in sql)
    assert any(s.startswith("DELETE FROM software_products") for s in sql)
