from app.models import BuildRecord
from app.schemas.admin import JenkinsBuildReportPayload
from app.services.build_record_service import BuildRecordService


def test_upsert_build_report_creates_record(db_session):
    service = BuildRecordService(db_session)

    record, action = service.upsert_report(
        job_name="s40311",
        build_number="6",
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.3(40311003)",
        branch="dev/dubhe",
        build_url="http://jenkins/job/s40311/6/",
        change_log="build report from jenkins",
    )

    assert action == "created"
    assert record.id is not None
    assert record.job_name == "s40311"
    assert record.build_number == "6"
    assert record.version_name == "4.0.3.11.260316_alpha.3(40311003)"


def test_upsert_build_report_updates_existing_record(db_session):
    service = BuildRecordService(db_session)
    first, first_action = service.upsert_report(
        job_name="s40311",
        build_number="6",
        build_status="FAILURE",
        version_name=None,
        branch=None,
        build_url=None,
        change_log="first",
    )

    second, second_action = service.upsert_report(
        job_name="s40311",
        build_number=6,
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.3(40311003)",
        branch="release/s40311",
        build_url="http://jenkins/job/s40311/6/",
        change_log="second",
    )

    rows = db_session.query(BuildRecord).filter(BuildRecord.job_name == "s40311", BuildRecord.build_number == "6").all()
    assert first_action == "created"
    assert second_action == "updated"
    assert first.id == second.id
    assert len(rows) == 1
    assert second.build_status == "SUCCESS"
    assert second.version_name == "4.0.3.11.260316_alpha.3(40311003)"
    assert second.change_log == "second"


def test_list_build_records_supports_filters(db_session):
    service = BuildRecordService(db_session)
    service.upsert_report(job_name="s40311", build_number="6", build_status="SUCCESS")
    service.upsert_report(job_name="s40311", build_number="7", build_status="FAILURE")
    service.upsert_report(job_name="wosense-build", build_number="8", build_status="SUCCESS")

    result = service.list_records(limit=20, offset=0, job_name="s40311", build_status="SUCCESS")

    assert result["total"] == 1
    assert len(result["items"]) == 1
    assert result["items"][0]["job_name"] == "s40311"
    assert result["items"][0]["build_status"] == "SUCCESS"


def test_build_report_payload_accepts_optional_version_name():
    payload = JenkinsBuildReportPayload(
        job_name=" s40311 ",
        build_number=6,
        build_status="success",
        version_name=" 4.0.3.11.260316_alpha.3(40311003) ",
        branch=" ",
        build_url=" http://jenkins/job/s40311/6/ ",
        change_log=" build report from jenkins ",
    )

    assert payload.job_name == "s40311"
    assert payload.build_number == "6"
    assert payload.build_status == "SUCCESS"
    assert payload.version_name == "4.0.3.11.260316_alpha.3(40311003)"
    assert payload.branch is None
    assert payload.build_url == "http://jenkins/job/s40311/6/"


def test_retry_zentao_push_re_runs_push_and_returns_status(db_session):
    service = BuildRecordService(db_session)
    record, _ = service.upsert_report(
        job_name="s40311",
        build_number="9",
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.3(40311003)",
    )
    # 没绑定大版本 → 首跑就是 no_execution；重试应当复现同一结果而不抛错
    initial_status = record.zentao_push_status

    item, status = service.retry_zentao_push(record.id)

    assert item["id"] == record.id
    # 状态可能是 no_execution / no_binding / not_success，但必须是确定的字符串
    assert status
    assert status == item["zentao_push_status"]
    # 重试不应该把成功状态翻成 None
    if initial_status:
        assert item["zentao_push_status"] is not None


def test_retry_zentao_push_raises_on_missing_record(db_session):
    import pytest
    service = BuildRecordService(db_session)
    with pytest.raises(ValueError):
        service.retry_zentao_push(99999)


def test_reassign_major_moves_zentao_build_via_put(db_session, monkeypatch):
    """禅道 IPD 4.3 不允许 API DELETE build。切归属时必须走 PUT 把原 build 直接
    搬到目标执行下，而不是"新建 + 删除"。这条 test 锁死这个行为，防止以后回退。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.20", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="4.0.3.1.260514(40301051)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1,
                    zentao_build_id=4591, zentao_build_name_cache="4.0.3.1.260514(40301051)")
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="51", build_status="SUCCESS",
        version_name="4.0.3.1.260514(40301051)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    calls = []

    class _StubClient:
        def get(self, path):
            calls.append(("get", path))
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def update_build(self, build_id, **kwargs):
            calls.append(("update_build", build_id, kwargs))
            return {"id": build_id, **kwargs}

        def list_execution_builds(self, exec_id, limit=500):
            # target_exec 已经有占位 ⇒ 不会再 create placeholder
            return [{"id": 9000, "name": "4.0.3.1.26xxxx(4030xxxx)"}]

        def list_project_builds(self, project_id, limit=500):
            return []

        def delete_build(self, build_id):
            calls.append(("delete_build", build_id))
            raise AssertionError("reassign must NOT call delete_build — DELETE is forbidden on Zentao IPD 4.3")

        def create_execution_build(self, *args, **kwargs):
            calls.append(("create_execution_build", args, kwargs))
            raise AssertionError("reassign must NOT create a new build when one already exists — use PUT move instead")

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 4591
    assert out["new_zentao_build_id"] is None
    # PUT carried execution=1822 (the target)
    assert any(c[0] == "update_build" and c[2].get("execution_id") == 1822 for c in calls)

    db_session.refresh(minor)
    assert minor.parent_id == target_major.id
    assert minor.zentao_build_id == 4591  # same build, just moved

    # 切归属成功后，"禅道写回"卡片要立刻反映新位置：execution 名 + build 名 + build #id
    db_session.refresh(record)
    assert record.zentao_push_status == "ok"
    assert "s4031定制" in (record.zentao_push_message or "")
    assert "#1822" in (record.zentao_push_message or "")
    assert "#4591" in (record.zentao_push_message or "")
    assert "4.0.3.1.260514(40301051)" in (record.zentao_push_message or "")
    assert "切归属" in (record.zentao_push_message or "")
    assert record.zentao_pushed_at is not None


def test_reassign_major_creates_when_no_existing_build(db_session, monkeypatch):
    """如果 minor 从来没有禅道 build，move 没东西可移 → 退回到"在目标执行下新建"。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.20", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="4.0.3.1.260514(40301051)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1,
                    zentao_build_id=None)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="52", build_status="SUCCESS",
        version_name="4.0.3.1.260514(40301051)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    create_seq = []

    class _StubClient:
        def get(self, path):
            assert path == "executions/1822"
            return {
                "id": 1822, "name": "s4031定制",
                "project": 134, "products": [{"id": 15}],
                "PM": {"account": "zhangchao", "realname": "张超"},
            }

        def list_execution_builds(self, exec_id, limit=500):
            return []

        def list_project_builds(self, project_id, limit=500):
            return []

        def update_build(self, *args, **kwargs):
            raise AssertionError("no existing build → should NOT call update_build")

        def create_execution_build(self, exec_id, name, **kwargs):
            create_seq.append(name)
            assert exec_id == 1822
            assert kwargs.get("project_id") == 134
            assert kwargs.get("builder") == "zhangchao", "reassign create must pass non-empty builder"
            return {"id": 9000 + len(create_seq), "name": name}

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["new_zentao_build_id"] == 9001
    assert out["moved_zentao_build_id"] is None
    # 还应该自动补一条占位
    assert out["new_placeholder_build_id"] == 9002

    db_session.refresh(minor)
    assert minor.zentao_build_id == 9001


def test_reassign_message_is_fresh_not_appended(db_session, monkeypatch):
    """切归属后，zentao_push_message 不应该是"旧 push 日志 | 切归属：..."这种 append 形态——
    旧位置信息会主导视觉，用户以为没变。改成"切归属 → 新位置..."的崭新一句话。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="v.test", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=7777)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="99", build_status="SUCCESS", version_name="v.test",
    )
    record.auto_archive_minor_version_id = minor.id
    # 模拟之前推送过禅道留下的旧 message
    record.zentao_push_message = "s4031 #1647: 重命名为 \"v.test\" #7777; 占位 \"v.xxxx\" #7778"
    record.zentao_push_status = "ok"
    db_session.commit()

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def update_build(self, build_id, **kwargs):
            return {"id": build_id, **kwargs}

        def list_execution_builds(self, exec_id, limit=500):
            # 假装 target_exec 已经有占位，免得测试还要 mock create
            return [{"id": 9999, "name": "v.xxxx"}]

        def list_project_builds(self, project_id, limit=500):
            return []

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    svc.build_record_reassign_major(db_session, record.id, target_major.id)
    db_session.refresh(record)

    msg = record.zentao_push_message or ""
    # 新 message 必须以"切归属 → "开头，且不能包含旧 push log 的痕迹（"重命名为"）
    assert msg.startswith("切归属 → "), f"message must start fresh, got: {msg}"
    assert "重命名为" not in msg, f"must NOT carry old push log forward, got: {msg}"
    assert "s4031定制" in msg
    assert "#1822" in msg
    assert "#7777" in msg


def test_reassign_publishes_sse_for_live_clients(db_session, monkeypatch):
    """切归属后端要主动推 SSE，否则其他打开页面的客户端看不到禅道写回卡片的变更。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService
    import app.services.sse_service as sse

    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="v.sse", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=8888)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="100", build_status="SUCCESS", version_name="v.sse",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    sse_calls = []

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def update_build(self, build_id, **kwargs):
            return {"id": build_id}

        def list_execution_builds(self, exec_id, limit=500):
            return [{"id": 9999, "name": "v.xxxx"}]

        def list_project_builds(self, project_id, limit=500):
            return []

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())
    monkeypatch.setattr(sse, "sse_publish", lambda event, payload, channels=None: sse_calls.append((event, payload, channels)))

    svc.build_record_reassign_major(db_session, record.id, target_major.id)

    events = [c[0] for c in sse_calls]
    assert "build_record_updated" in events, f"reassign must publish build_record_updated; got {events}"


def test_reassign_adopts_existing_build_already_in_target_exec(db_session, monkeypatch):
    """禅道里已经有同名 build 而本地 minor.zentao_build_id 没记录的情况：reassign
    必须先在项目维度按 name 找一遍，找到再"收编" —— 否则会撞禅道 unique-name
    400 "名称编号已经有 xxx 这条记录了"。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    # 关键：本地 minor.zentao_build_id 为 None（push 时没回填），但禅道里
    # 同名 build #4598 已经存在并且已经在 target_exec (1822) 下
    minor = Version(version_no="4.0.3.1.260515_Gnss7(40301052)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=None)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="52", build_status="SUCCESS",
        version_name="4.0.3.1.260515_Gnss7(40301052)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    class _StubClient:
        def get(self, path):
            if path == "executions/1822":
                return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}
            raise AssertionError(f"unexpected get: {path}")

        def list_project_builds(self, project_id, limit=500):
            assert project_id == 134
            return [
                {"id": 4599, "name": "other-build", "execution": 1822},
                {"id": 4598, "name": "4.0.3.1.260515_Gnss7(40301052)", "execution": 1822},
            ]

        def list_execution_builds(self, exec_id, limit=500):
            # target_exec 已经有占位
            return [{"id": 4596, "name": "4.0.3.1.26xxxx(4030xxxx)"}]

        def create_execution_build(self, *args, **kwargs):
            raise AssertionError("must NOT create when same-name build already exists — 会被禅道 400 挡掉")

        def update_build(self, build_id, **kwargs):
            raise AssertionError("already in target exec; PUT-move is unnecessary")

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 4598   # 收编同名已存在 build
    assert out["new_zentao_build_id"] is None
    db_session.refresh(minor)
    assert minor.zentao_build_id == 4598
    assert minor.parent_id == target_major.id


def test_reassign_moves_existing_build_from_other_exec(db_session, monkeypatch):
    """本地 minor 没绑过 build，但禅道里同名 build 在 OTHER 执行下 ⇒ PUT 把它
    搬到 target，而不是新建（会撞 unique-name）也不是放任不管。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="v.dup", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=None)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="60", build_status="SUCCESS", version_name="v.dup",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    put_calls = []

    class _StubClient:
        def get(self, path):
            if path == "executions/1822":
                return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}
            raise AssertionError(f"unexpected get: {path}")

        def list_project_builds(self, project_id, limit=500):
            # 同名 build 在 source exec (1647) 下，不在 target (1822)
            return [{"id": 4700, "name": "v.dup", "execution": 1647}]

        def list_execution_builds(self, exec_id, limit=500):
            # target_exec 已经有占位 ⇒ 不需要 mock create_execution_build
            return [{"id": 4596, "name": "v.xxxx"}]

        def update_build(self, build_id, **kwargs):
            put_calls.append((build_id, kwargs))
            return {"id": build_id, **kwargs}

        def create_execution_build(self, *args, **kwargs):
            raise AssertionError("must NOT create — duplicate name lives in source exec, PUT-move it")

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 4700
    assert put_calls == [(4700, {"execution_id": 1822})]


def test_reassign_creates_placeholder_in_target_with_disambiguator_on_collision(db_session, monkeypatch):
    """禅道 IPD 4.3 的 build name 在 PROJECT 维度唯一。规范占位名 '4.0.3.1.26xxxx(4030xxxx)'
    可能已经被另一个 exec 用了。这时 reassign 给 target_exec 补占位时必须给名字
    加一个 _e<exec_id> 后缀来规避 unique-name 400，不能直接放弃也不能撞墙。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="4.0.3.1.260515_Gnss7(40301052)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=4598)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="52", build_status="SUCCESS",
        version_name="4.0.3.1.260515_Gnss7(40301052)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    create_calls = []

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def update_build(self, build_id, **kwargs):
            return {"id": build_id, **kwargs}

        def list_execution_builds(self, exec_id, limit=500):
            # target_exec 没占位 ⇒ 必须 create 一条
            return []

        def list_project_builds(self, project_id, limit=500):
            # 关键：规范占位名 '4.0.3.1.26xxxx(4030xxxx)' 已经被别的 exec 占了
            return [{"id": 4596, "name": "4.0.3.1.26xxxx(4030xxxx)", "execution": 1647}]

        def create_execution_build(self, exec_id, name, **kwargs):
            create_calls.append((exec_id, name))
            return {"id": 5500, "name": name}

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 4598
    assert out["new_placeholder_build_id"] == 5500
    # 占位名带 _e1822 后缀以避开 project-wide unique 冲突
    assert "_e1822" in out["new_placeholder_name"]
    assert "xxxx" in out["new_placeholder_name"]  # 仍然要含 xxxx 让 is_placeholder_name 认得
    # message 也要把占位信息体现出来
    db_session.refresh(record)
    assert out["new_placeholder_name"] in (record.zentao_push_message or "")
    assert "#5500" in (record.zentao_push_message or "")


def test_reassign_matches_64bit_variant_name_via_normalized_lookup(db_session, monkeypatch):
    """禅道 build name 经常保留 (64-bit) 后缀，本地 minor.version_no 经过
    normalize_version_name 把 (64-bit) 剥掉了。Lookup 必须两边都 normalize
    再比对，否则就会"匹不到 → 落 create → 撞 unique-name 或创出重复"。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    # 本地 minor name 不带 (64-bit)
    minor = Version(version_no="4.0.3.1.260515_Gnss7(40301053)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=None)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="53", build_status="SUCCESS",
        version_name="4.0.3.1.260515_Gnss7(40301053)(64-bit)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    put_calls = []

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def list_project_builds(self, project_id, limit=500):
            # 禅道里 build 带 (64-bit) 后缀，跟 minor.version_no 不字面相等
            return [{"id": 4596, "name": "4.0.3.1.260515_Gnss7(40301053)(64-bit)", "execution": 1647}]

        def list_execution_builds(self, exec_id, limit=500):
            return [{"id": 4602, "name": "v.xxxx"}]  # target 已有占位

        def update_build(self, build_id, **kwargs):
            put_calls.append((build_id, kwargs))
            return {"id": build_id, **kwargs}

        def create_execution_build(self, *args, **kwargs):
            raise AssertionError("normalize-tolerant lookup 应该匹到 (64-bit) 变体，不该落 create")

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 4596
    # 走 PUT-move 把 (64-bit) 那条搬到 target，source 不再留 build
    assert put_calls == [(4596, {"execution_id": 1822})]


def test_reassign_cleans_up_source_orphan_when_local_id_already_in_target(db_session, monkeypatch):
    """本地 minor.zentao_build_id 已经指向 target 内的 build（之前 reassign 留下来的），
    但源 exec 里还有一条 normalize 后同名的孤儿 —— 用户再点一次 reassign 要把
    这条孤儿 PUT 到 target 让源 exec 不留 build。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    # local 已经被绑到 #4608（target 内的那条），但 1647 里还有孤儿 #4596
    minor = Version(version_no="4.0.3.1.260515_Gnss7(40301053)", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=4608)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="53", build_status="SUCCESS",
        version_name="4.0.3.1.260515_Gnss7(40301053)(64-bit)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    put_calls = []

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def list_project_builds(self, project_id, limit=500):
            return [
                {"id": 4596, "name": "4.0.3.1.260515_Gnss7(40301053)(64-bit)", "execution": 1647},
                {"id": 4608, "name": "4.0.3.1.260515_Gnss7(40301053)", "execution": 1822},
            ]

        def list_execution_builds(self, exec_id, limit=500):
            return [{"id": 4602, "name": "v.xxxx"}]

        def update_build(self, build_id, **kwargs):
            put_calls.append((build_id, kwargs))
            return {"id": build_id, **kwargs}

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    svc.build_record_reassign_major(db_session, record.id, target_major.id)

    # 关键：源 exec 的孤儿 #4596 必须被 PUT 到 target_exec，让源不再留 build
    moved_to_target = [c for c in put_calls if c[1].get("execution_id") == 1822]
    moved_ids = {c[0] for c in moved_to_target}
    assert 4596 in moved_ids, f"orphan #4596 should be moved; put_calls={put_calls}"
    # #4608 已在 target；可以再 PUT 一次（无害 no-op），但绝对不能在源 exec 留 #4596


def test_reassign_skips_placeholder_create_when_target_exec_already_has_one(db_session, monkeypatch):
    """如果 target_exec 已经有占位（任意含 'xxxx' 的 build），就不应该再调
    create_execution_build —— 否则可能撞 unique 也浪费一次 RTT。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="v.has_ph", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=6000)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="61", build_status="SUCCESS", version_name="v.has_ph",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}], "PM": {"account": "zhangchao"}}

        def update_build(self, build_id, **kwargs):
            return {"id": build_id}

        def list_execution_builds(self, exec_id, limit=500):
            return [{"id": 6100, "name": "v.260XXXxxxx(4030xxxx)"}]  # 已有占位

        def list_project_builds(self, project_id, limit=500):
            raise AssertionError("不应调 list_project_builds — 已经有 placeholder 就早返")

        def create_execution_build(self, *args, **kwargs):
            raise AssertionError("不应调 create_execution_build — 已经有 placeholder 就早返")

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)
    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 6000


def test_reassign_create_falls_back_to_current_user_when_pm_missing(db_session, monkeypatch):
    """执行的 PM/openedBy 都没解析到时（理论上罕见）必须回退到 /v1/user.profile.account，
    否则 create build 会被禅道挡为 400 "构建者不能为空"。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    source_major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1647)
    target_major = Version(version_no="V4.0.3.20", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add_all([source_major, target_major])
    db_session.commit()

    minor = Version(version_no="v.x", version_type=VersionType.MINOR,
                    parent_id=source_major.id, software_id=1, zentao_build_id=None)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="53", build_status="SUCCESS", version_name="v.x",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    create_seq = []

    class _StubClient:
        def get(self, path):
            if path == "executions/1822":
                # PM / openedBy 都缺
                return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}]}
            if path == "user":
                return {"profile": {"account": "chenwenbo", "realname": "陈文博"}}
            raise AssertionError(f"unexpected get path: {path}")

        def list_execution_builds(self, exec_id, limit=500):
            return []

        def list_project_builds(self, project_id, limit=500):
            return []

        def create_execution_build(self, exec_id, name, **kwargs):
            create_seq.append(name)
            assert kwargs.get("builder") == "chenwenbo"
            return {"id": 9100 + len(create_seq) - 1, "name": name}

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)
    assert out["ok"] is True
    assert out["new_zentao_build_id"] == 9100


def test_reassign_major_does_not_early_error_when_local_parent_matches_target(db_session, monkeypatch):
    """旧逻辑：local minor.parent_id == target_major.id → hard fail "已经在该大版本"。
    新逻辑：local 状态可能跟禅道脱节（早期 reassign 失败留下来的），用户重复点击
    "切到 X" 恰恰是想 reconcile —— 不能 early-return，必须再跑一遍禅道侧动作。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services import zentao_version_diff_service as svc
    from app.services.build_record_service import BuildRecordService

    target_major = Version(version_no="V4.0.3.1.custom", version_type=VersionType.MAJOR,
                           software_id=1, zentao_execution_id=1822)
    db_session.add(target_major)
    db_session.commit()

    # minor.parent_id 已经指向 target —— 用户重复点 "切到 target"，老逻辑会拒绝
    minor = Version(version_no="4.0.3.1.260513_Gnss7(40301050)", version_type=VersionType.MINOR,
                    parent_id=target_major.id, software_id=1,
                    zentao_build_id=5001)
    db_session.add(minor)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="50", build_status="SUCCESS",
        version_name="4.0.3.1.260513_Gnss7(40301050)",
    )
    record.auto_archive_minor_version_id = minor.id
    db_session.commit()

    update_calls = []

    class _StubClient:
        def get(self, path):
            return {"id": 1822, "name": "s4031定制", "project": 134, "products": [{"id": 15}]}

        def update_build(self, build_id, **kwargs):
            update_calls.append((build_id, kwargs))
            return {"id": build_id, **kwargs}

        def list_execution_builds(self, exec_id, limit=500):
            return [{"id": 5999, "name": "v.xxxx"}]  # 占位已存在

        def list_project_builds(self, project_id, limit=500):
            return []

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    out = svc.build_record_reassign_major(db_session, record.id, target_major.id)

    # 不再 "目标大版本就是当前大版本，无需切换"；走完一整轮禅道侧 PUT
    assert out["ok"] is True
    assert out["moved_zentao_build_id"] == 5001
    assert update_calls == [(5001, {"execution_id": 1822})]


def test_zentao_push_message_shows_execution_and_build_names(db_session, monkeypatch):
    """禅道写回卡片不能只显示 'exec=1647 renamed=4585'。
    要把执行名（'s4031'）和 build 名（version_name）都摆出来才便于查看。"""
    from app.models import Version
    from app.models.enums import VersionType
    from app.services.build_record_service import BuildRecordService
    from app.services import zentao_build_push_service as svc

    major = Version(version_no="V4.0.3.1", version_type=VersionType.MAJOR,
                    software_id=1, zentao_execution_id=1647)
    db_session.add(major)
    db_session.commit()

    record, _ = BuildRecordService(db_session).upsert_report(
        job_name="s4031", build_number="50", build_status="SUCCESS",
        version_name="4.0.3.1.260513_Gnss7(40301050)",
    )

    class _StubClient:
        def list_execution_builds(self, exec_id, **kwargs):
            # 一个占位 build 等着被重命名
            return [{"id": 4500, "name": "4.0.3.1.26xxxx(4030xxxx)"}]

        def get(self, path):
            return {"id": 1647, "name": "s4031", "project": 134, "products": [{"id": 15}]}

        def update_build(self, build_id, **kwargs):
            return {"id": build_id, **kwargs}

        def create_execution_build(self, exec_id, name, **kwargs):
            # 占位补建
            return {"id": 4502, "name": name}

        def list_projects(self, **kwargs):
            return []

    monkeypatch.setattr(svc, "get_system_zentao_client", lambda db: _StubClient())

    push = svc.push_build_to_zentao(db_session, record)
    svc.apply_push_result_to_record(record, push)

    msg = record.zentao_push_message or ""
    assert "s4031" in msg                                # execution 名
    assert "#1647" in msg                                # execution id
    assert "4.0.3.1.260513_Gnss7(40301050)" in msg       # real build 名
    assert "#4500" in msg                                # renamed build id
    assert "4.0.3.1.26xxxx(4030xxxx)" in msg             # 占位 build 名
    assert "#4502" in msg                                # 占位 build id
    # 不再用 'exec=' / 'renamed=' / 'placeholder=' 这种代号
    assert "exec=" not in msg
    assert "renamed=" not in msg


def test_get_major_log_aggregates_change_logs_in_created_order(db_session):
    service = BuildRecordService(db_session)
    service.upsert_report(
        job_name="s40311",
        build_number="5",
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.1(40311001)",
        change_log="修复 A",
    )
    service.upsert_report(
        job_name="s40311",
        build_number="6",
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.2(40311002)",
        change_log="修复 B",
    )
    service.upsert_report(
        job_name="s40311",
        build_number="7",
        build_status="SUCCESS",
        version_name="4.0.3.11.260316_alpha.3(40311003)",
        change_log="",
    )

    result = service.get_major_log("s40311")

    assert result["job_name"] == "s40311"
    assert result["record_count"] == 3
    assert result["latest_build_number"] == "7"
    assert "## 4.0.3.11.260316_alpha.1(40311001)\n修复 A" in result["major_log"]
    assert "## 4.0.3.11.260316_alpha.2(40311002)\n修复 B" in result["major_log"]
    assert "alpha.3" not in result["major_log"]


def test_new_minor_from_build_report_notifies_open_pages(db_session, monkeypatch):
    """新构建自动归档出小版本 → 推 versions_changed，工作台版本下拉框不用刷新网页就能看到。"""
    import app.services.sse_service as sse
    from app.models import Version
    from app.models.enums import VersionType

    events = []
    monkeypatch.setattr(sse, "sse_publish", lambda event, payload, channels=None: events.append((event, payload)))
    major = Version(version_no="V4.0.5.0", version_type=VersionType.MAJOR, software_id=3)
    db_session.add(major)
    db_session.commit()

    BuildRecordService(db_session).upsert_report(
        job_name="s4050", build_number="47", build_status="SUCCESS",
        version_name="4.0.5.0.261201(40500041)(64-bit)")
    changed = [p for e, p in events if e == "versions_changed"]
    assert len(changed) == 1
    assert changed[0]["reason"] == "build_archived" and changed[0]["software_id"] == 3
    assert changed[0]["version_no"] == "4.0.5.0.261201(40500041)" and changed[0]["major_id"] == major.id

    events.clear()  # 同一个包重复上报：小版本已存在，不再打扰
    BuildRecordService(db_session).upsert_report(
        job_name="s4050", build_number="47", build_status="SUCCESS",
        version_name="4.0.5.0.261201(40500041)(64-bit)")
    assert not [e for e, _ in events if e == "versions_changed"]


def test_manual_version_changes_notify_open_pages(db_session, monkeypatch):
    import app.services.sse_service as sse
    from app.api.routes import versions as routes
    from app.models import User
    from app.models.enums import UserRole

    events = []
    monkeypatch.setattr(sse, "sse_publish", lambda event, payload, channels=None: events.append((event, payload)))
    admin = User(username="boss", password_hash="x", role=UserRole.ADMIN)
    db_session.add(admin)
    db_session.commit()
    created = routes.create_version(routes.VersionCreatePayload(version_no="V9.9", version_type="major", software_id=5),
                                    admin, db_session)
    routes.delete_version(created["id"], admin, db_session)
    assert [(e, p["reason"], p["software_id"]) for e, p in events] == [
        ("versions_changed", "manual", 5), ("versions_changed", "manual", 5)]
