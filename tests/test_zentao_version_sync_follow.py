"""禅道版本同步：错挂版本归位、改名跟随、失败如实上报。

数据形状取自 2026-12-22 线上：ComNav Lidar Solution（旧名 Infinity Studio）的 s2000 曾在选错软件时
被建到 Survey Master 名下，之后每次同步都只“更新”它，既不搬回也不改名。
"""
from __future__ import annotations

import asyncio
from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user, get_db
from app.api.routes import software as software_route
from app.api.routes import zentao_version
from app.models import FeatureTreeNode, SoftwareProduct, TaskBoardTask, User, UserRole, Version, VersionType
from app.services import zentao_version_sync_service as sync_module
from app.services.zentao_version_sync_service import VersionSyncError, ZentaoVersionSyncService

PROJECT = 1233


class FakeZentao:
    def __init__(self):
        self.project_name = 'ComNav Lidar Solution'
        self.product_name = 'Comnav Lidar Solution'
        self.executions = {1453: 's1000(v1.0.0.0)', 1454: '管理&产品', 1934: 's2000(v2.0.0.0)', 1935: 's1010(v1.0.1.0)'}
        self.builds = {1934: [(6001, 'CLS_2.0.0.0_alpha.1')]}
        self.broken_builds = set()
        self.broken_executions = False

    def list_projects(self, limit=100):
        return [{'id': str(PROJECT), 'name': self.project_name}, {'id': '134', 'name': 'Survey Master 5.0'}]

    def list_products(self, limit=500):
        return [{'id': '311', 'name': self.product_name}, {'id': '15', 'name': 'Survey Master(测量大师) App'}]

    def list_project_executions(self, project_id, limit=200, status='all'):
        if self.broken_executions:
            raise RuntimeError('timeout')
        return [{'id': str(i), 'name': n} for i, n in self.executions.items()]

    def list_execution_builds(self, execution_id, limit=500):
        if execution_id in self.broken_builds:
            raise RuntimeError('timeout')
        return [{'id': str(i), 'name': n} for i, n in self.builds.get(execution_id, [])]

    def get(self, path, params=None):
        return {}


@pytest.fixture
def zentao(monkeypatch):
    fake = FakeZentao()
    monkeypatch.setattr(sync_module, '_RETRY_DELAY_SECONDS', 0)
    monkeypatch.setattr(ZentaoVersionSyncService, '_get_client', lambda self, user_id: fake)
    return fake


def _software(db, name, product_id=None, product_name=None):
    row = SoftwareProduct(name=name, zentao_product_id=product_id, zentao_product_name_cache=product_name)
    db.add(row)
    db.commit()
    return row


def _major(db, software, version_no, exec_id=None, cache=None):
    row = Version(version_no=version_no, version_type=VersionType.MAJOR, software_id=software.id,
                  zentao_execution_id=exec_id, zentao_execution_name_cache=cache or version_no)
    db.add(row)
    db.commit()
    return row


def _minor(db, major, version_no, software):
    row = Version(version_no=version_no, version_type=VersionType.MINOR, parent_id=major.id, software_id=software.id)
    db.add(row)
    db.commit()
    return row


@pytest.fixture
def world(db_session, zentao):
    db = db_session
    master = _software(db, 'Survey Master', 15, 'Survey Master(测量大师) App')
    lidar = _software(db, 'Infinity Studio', 311, 'Infinity Studio')
    _major(db, lidar, 's1000(v1.0.0)', 1453, 's1000(v1.0.0.0)')
    _major(db, lidar, '管理&amp;产品', 1454)
    s2000 = _major(db, master, 's2000(v2.0.0)', 1934, 's2000(v2.0.0.0)')
    return db, master, lidar, s2000


def _sync(db, software, **kw):
    kw.setdefault('zentao_project_id', PROJECT)
    return asyncio.run(ZentaoVersionSyncService(db).sync_versions(user_id=1, software_id=software.id, **kw))


def _majors(db, software):
    db.expire_all()
    return {v.version_no for v in db.query(Version).filter_by(software_id=software.id, version_type=VersionType.MAJOR)}


def test_misfiled_version_returns_with_children_and_tasks(world):
    db, master, lidar, s2000 = world
    minor = _minor(db, s2000, 'CLS_old', master)
    task = TaskBoardTask(title='t', board_date=date(2026, 12, 22), software_id=master.id, major_version_id=s2000.id)
    db.add(task)
    db.commit()

    result = _sync(db, lidar)

    assert result.needs_confirm is None
    assert _majors(db, lidar) == {'s1000(v1.0.0.0)', '管理&产品', 's2000(v2.0.0.0)', 's1010(v1.0.1.0)'}
    assert _majors(db, master) == set()
    assert (s2000.software_id, minor.software_id, task.software_id) == (lidar.id,) * 3
    assert len(result.moved_major) == 1 and '原在「Survey Master」' in result.moved_major[0]
    assert result.moved_from == {master.id}
    assert result.created_major == ['s1010(v1.0.1.0)'] and result.created_minor == ['CLS_2.0.0.0_alpha.1']
    assert _sync(db, lidar).summary == '大版本 +0 更新4，子版本 +0 更新1'  # 再同步一次不再有变化


def test_wrong_software_selected_writes_nothing_until_confirmed(world):
    db, master, lidar, _ = world
    before = (_majors(db, master), _majors(db, lidar))
    result = _sync(db, master)
    assert result.needs_confirm['project_name'] == 'ComNav Lidar Solution'
    assert [(s['name'], len(s['versions'])) for s in result.needs_confirm['softwares']] == [('Infinity Studio', 2)]
    assert (_majors(db, master), _majors(db, lidar)) == before
    assert db.query(Version).filter_by(zentao_execution_id=1935).count() == 0

    result = _sync(db, master, move_from_other=True)
    assert len(result.moved_major) == 2 and _majors(db, lidar) == set()
    assert master.name == 'Survey Master'


def test_same_name_in_target_blocks_the_move_and_is_reported(world):
    db, master, lidar, s2000 = world
    _major(db, lidar, 's2000(v2.0.0)')
    result = _sync(db, lidar)
    assert s2000.software_id == master.id
    assert any('已有同名大版本，未搬移' in text for text in result.skipped)
    assert db.query(Version).filter_by(zentao_execution_id=1934).count() == 1


def test_software_follows_project_rename(world, zentao):
    db, master, lidar, _ = world
    db.add(FeatureTreeNode(software_id=lidar.id, parent_id=None, name='Infinity Studio', is_root=True))
    db.commit()
    result = _sync(db, lidar)
    # 旧名来自产品缓存；项目与产品只差大小写时取项目写法
    assert result.renamed_software == {'id': lidar.id, 'old': 'Infinity Studio', 'name': 'ComNav Lidar Solution'}
    assert lidar.zentao_product_name_cache == 'Comnav Lidar Solution'
    assert db.query(FeatureTreeNode).filter_by(is_root=True).one().name == 'ComNav Lidar Solution'

    # 之后按项目 id 跟随，夜间对账也能发现
    zentao.project_name = 'ComNav LiDAR Suite'
    assert [x['name'] for x in ZentaoVersionSyncService(db).refresh_names(1)] == ['ComNav LiDAR Suite']
    assert ZentaoVersionSyncService(db).refresh_names(1) == []
    db.expire_all()
    assert (lidar.name, master.name) == ('ComNav LiDAR Suite', 'Survey Master')


def test_custom_software_name_is_kept_and_name_conflict_retries_later(world, zentao):
    db, master, lidar, _ = world
    other = _software(db, 'ComNav Lidar Solution')
    result = _sync(db, lidar)
    assert lidar.name == 'Infinity Studio' and any('已有同名软件' in text for text in result.skipped)
    db.delete(other)
    db.commit()
    assert _sync(db, lidar).renamed_software['name'] == 'ComNav Lidar Solution'

    lidar.name = '激光雷达'
    db.commit()
    zentao.project_name = zentao.product_name = 'Another'
    assert _sync(db, lidar).renamed_software is None and lidar.name == '激光雷达'


def test_major_rename_keeps_curated_version_numbers(db_session, zentao):
    db = db_session
    software = _software(db, 'Survey Master')
    curated = _major(db, software, 'V4.0.3.0', 1, 's4030定制')
    derived = _major(db, software, 'V4.0.3.1', 2, 's4031')
    blocked = _major(db, software, '管理', 3)
    _major(db, software, '占用')
    zentao.executions = {1: 's4030定制', 2: 's4032', 3: '占用'}
    result = _sync(db, software)
    assert [v.version_no for v in (curated, derived, blocked)] == ['V4.0.3.0', 'V4.0.3.2', '管理']
    assert result.renamed == ['V4.0.3.1 → V4.0.3.2'] and len(result.skipped) == 1


def test_fetch_failures_are_reported(world, zentao):
    db, _, lidar, _ = world
    zentao.broken_builds = {1934}
    result = _sync(db, lidar)
    assert len(result.failed) == 1 and 's2000' in result.failed[0] and '拉取失败 1 个' in result.summary
    zentao.broken_executions = True
    with pytest.raises(VersionSyncError, match='本次未同步'):
        _sync(db, lidar)


def test_one_off_failure_is_retried(world, zentao, monkeypatch):
    db, _, lidar, _ = world
    fetch, calls = zentao.list_execution_builds, []

    def flaky(execution_id, limit=500):
        calls.append(execution_id)
        if calls.count(execution_id) == 1:
            raise RuntimeError('Zentao HTTP 401')
        return fetch(execution_id, limit)

    monkeypatch.setattr(zentao, 'list_execution_builds', flaky)
    result = _sync(db, lidar)
    assert result.failed == [] and result.created_minor == ['CLS_2.0.0.0_alpha.1']


def test_routes_ask_before_moving_and_leave_no_empty_software(world, zentao):
    db, master, lidar, _ = world
    user = User(username='admin2', password_hash='x', role=UserRole.ADMIN)
    db.add(user)
    db.commit()
    app = FastAPI()
    app.include_router(zentao_version.router)
    app.include_router(software_route.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: user
    with TestClient(app) as client:
        body = {'software_id': master.id, 'zentao_project_id': PROJECT}
        assert list(client.post('/zentao/sync-versions', json=body).json()) == ['needs_confirm']

        new = {'name': 'Lidar 2', 'zentao_project_id': PROJECT}
        assert 'needs_confirm' in client.post('/softwares/from-zentao', json=new).json()
        zentao.broken_executions = True
        r = client.post('/softwares/from-zentao', json=new)
        assert r.status_code == 502 and '本次未同步' in r.json()['detail']
        assert client.post('/zentao/sync-versions', json=body).status_code == 502
        assert db.query(SoftwareProduct).filter_by(name='Lidar 2').count() == 0

        zentao.broken_executions = False
        r = client.post('/softwares/from-zentao', json={**new, 'move_from_other': True})
        assert r.status_code == 201 and len(r.json()['sync']['moved_major']) == 3
        r = client.post('/zentao/sync-versions', json={'software_id': r.json()['software']['id'], 'zentao_project_id': PROJECT})
        assert r.json()['summary'].startswith('大版本 +0 更新4')
