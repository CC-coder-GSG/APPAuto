import time

from app.api.routes import zentao_bug_actions as routes
from app.models import BugSourceType, BugTracking, User, UserRole, Version, VersionType


class _Client:
    def __init__(self, delay=0.0):
        self.delay = delay
        self.page_calls = 0
        self.build_calls = []

    def get_bug_action_meta(self, zt_id, action):
        self.page_calls += 1
        time.sleep(self.delay)
        return {
            "users": {"": "", "chenwenbo": "C:陈文博", "wangjie": "W:王杰", "zhangsan": "Z:张三"},
            "builds": {
                "5301": "4.0.4.16.261020_fm_alpha.1(40416001)(64-bit)",
                "5329": "4.0.4.16.261124_fm(40416008)(64-bit)",
                "5432": "4.0.5.0.261127(40500040)(64-bit)",
                "trunk": "主干",
            },
            "bug": {"id": zt_id, "title": "林业大师分享功能无法使用", "execution": 2033,
                    "assignedTo": "chenwenbo", "resolvedBy": "wangjie", "openedBuild": "5329"},
        }

    def get_execution_build_ids(self, execution_id):
        self.build_calls.append(execution_id)
        time.sleep(self.delay)
        return ["5301", "5329", "trunk"]


def _setup(db_session, monkeypatch, client):
    routes._META_CACHE.clear()
    routes._EXEC_BUILDS_CACHE.clear()
    user = User(username="meta_user", password_hash=User.hash_password("pass123"), role=UserRole.USER)
    major = Version(version_no="V4.0.4.16", version_type=VersionType.MAJOR)
    db_session.add_all([user, major])
    db_session.commit()
    db_session.add(BugTracking(major_version_id=major.id, source_type=BugSourceType.MANUAL, bug_id="b#34186",
                               created_by_id=user.id, zentao_bug_id="34186", zentao_execution_id="2033"))
    db_session.commit()
    monkeypatch.setattr(routes, "_get_client", lambda user_id, db: client)
    return user


def test_action_meta_lists_newest_builds_first_with_clean_names(db_session, monkeypatch):
    client = _Client()
    user = _setup(db_session, monkeypatch, client)

    meta = routes.get_bug_action_meta(34186, action="activate", fresh=False, current_user=user, db=db_session)

    # 只保留本执行的构建（5432 属于别的执行），新构建在前，主干放最后
    assert [b["id"] for b in meta["build_list"]] == ["5329", "5301", "trunk"]
    assert meta["build_list"][0]["name"] == "4.0.4.16.261124_fm(40416008)"
    assert meta["build_list"][-1]["name"] == "主干"
    assert meta["users"] == {"chenwenbo": "陈文博", "wangjie": "王杰", "zhangsan": "张三"}
    assert (meta["current_assigned"], meta["resolved_by"]) == ("chenwenbo", "wangjie")
    assert meta["opened_builds"] == ["5329"] and meta["title"] == "林业大师分享功能无法使用"


def test_action_meta_fetches_page_and_builds_in_parallel_and_caches(db_session, monkeypatch):
    client = _Client(delay=0.3)
    user = _setup(db_session, monkeypatch, client)

    started = time.perf_counter()
    first = routes.get_bug_action_meta(34186, action="activate", fresh=False, current_user=user, db=db_session)
    elapsed = time.perf_counter() - started
    # 页面 0.3s + 构建 0.3s 并行，总耗时明显小于两者之和
    assert elapsed < 0.55, elapsed
    assert client.build_calls == [2033]

    started = time.perf_counter()
    again = routes.get_bug_action_meta(34186, action="activate", fresh=False, current_user=user, db=db_session)
    assert time.perf_counter() - started < 0.05
    assert again["cached"] is True and again["build_list"] == first["build_list"]
    assert client.page_calls == 1

    # 写后校验要绕过缓存
    routes.get_bug_action_meta(34186, action="activate", fresh=True, current_user=user, db=db_session)
    assert client.page_calls == 2
    # 执行构建列表单独缓存，不再重复请求
    assert client.build_calls == [2033]


def test_write_operations_drop_cached_meta(db_session, monkeypatch):
    client = _Client()
    user = _setup(db_session, monkeypatch, client)
    routes.get_bug_action_meta(34186, action="activate", fresh=False, current_user=user, db=db_session)
    assert any(k[1] == 34186 for k in routes._META_CACHE)

    routes._forget_bug_meta(34186)

    assert not any(k[1] == 34186 for k in routes._META_CACHE)
    routes.get_bug_action_meta(34186, action="activate", fresh=False, current_user=user, db=db_session)
    assert client.page_calls == 2


class _ExecClient(_Client):
    def __init__(self):
        super().__init__()
        self.exec_list_calls = []
        self.exec_build_calls = []

    def get_execution_context(self, execution_id):
        return {"product_ids": [15], "project_id": 88}

    def list_project_executions(self, project_id):
        self.exec_list_calls.append(project_id)
        return [
            {"id": 1990, "name": "V4.0.3", "status": "closed"},
            {"id": 2033, "name": "V4.0.4.16", "status": "doing"},
            {"id": 2101, "name": "V4.0.5", "status": "wait"},
            {"id": 0, "name": "无效"},
        ]

    def list_execution_builds(self, execution_id):
        self.exec_build_calls.append(execution_id)
        return [
            {"id": 5432, "name": "4.0.5.0.261127(40500040)(64-bit)"},
            {"id": 5440, "name": "4.0.5.0.261201(40500041)(64-bit)"},
            {"id": "trunk", "name": "主干"},
        ]


def test_action_meta_reports_bug_project(db_session, monkeypatch):
    client = _ExecClient()
    user = _setup(db_session, monkeypatch, client)
    original = client.get_bug_action_meta

    def with_project(zt_id, action):
        page = original(zt_id, action)
        page["bug"]["project"] = {"id": 88, "name": "林业大师"}
        return page

    client.get_bug_action_meta = with_project
    meta = routes.get_bug_action_meta(34186, action="activate", fresh=True, current_user=user, db=db_session)
    assert (meta["execution_id"], meta["project_id"]) == (2033, 88)


def test_activate_executions_open_first_and_cached(db_session, monkeypatch):
    client = _ExecClient()
    user = _setup(db_session, monkeypatch, client)
    routes._PROJECT_EXECS_CACHE.clear()

    # 未传项目时，用 Bug 所属执行（本地记录）反查项目
    data = routes.list_bug_activate_executions(34186, project_id=None, execution_id=None,
                                               current_user=user, db=db_session)
    assert data["project_id"] == 88
    assert [e["id"] for e in data["executions"]] == [2101, 2033, 1990]
    assert data["executions"][0]["status_label"] == "未开始"
    assert data["executions"][-1]["status_label"] == "已关闭"

    routes.list_bug_activate_executions(34186, project_id=88, execution_id=2033, current_user=user, db=db_session)
    assert client.exec_list_calls == [88]


def test_activate_executions_keeps_own_execution_when_list_misses_it(db_session, monkeypatch):
    client = _ExecClient()
    client.list_project_executions = lambda project_id: []
    user = _setup(db_session, monkeypatch, client)
    routes._PROJECT_EXECS_CACHE.clear()

    data = routes.list_bug_activate_executions(34186, project_id=88, execution_id=2033, current_user=user, db=db_session)
    assert [e["id"] for e in data["executions"]] == [2033]


def test_execution_build_options_newest_first_with_clean_names(db_session, monkeypatch):
    client = _ExecClient()
    user = _setup(db_session, monkeypatch, client)
    routes._EXEC_BUILD_ROWS_CACHE.clear()

    data = routes.list_execution_build_options(2101, current_user=user, db=db_session)
    assert [b["id"] for b in data["build_list"]] == ["5440", "5432", "trunk"]
    assert data["build_list"][0]["name"] == "4.0.5.0.261201(40500041)"
    routes.list_execution_build_options(2101, current_user=user, db=db_session)
    assert client.exec_build_calls == [2101]
