"""禅道账号 → 平台用户：同一账号多人绑定时按统一规则取人，结果与数据库返回顺序无关。"""
from __future__ import annotations

import pytest

from app.models import User
from app.models.enums import UserRole
from app.models.user_zentao_binding import UserZentaoBinding
from app.services.build_verify_service import BuildVerifyService
from app.services.overall_test_service import OverallTestService
from app.services.zentao_user_map import account_user_map, user_id_for_account, users_sharing_account


def _user(db, name, role=UserRole.USER, active=True, zentao_account=None):
    u = User(username=name, display_name=name.upper(), password_hash="x", role=role, is_active=active,
             zentao_account=zentao_account)
    db.add(u)
    db.flush()
    return u


def _bind(db, user, account):
    db.add(UserZentaoBinding(user_id=user.id, base_url="http://zt.example/zentao", zentao_account=account))
    db.flush()


@pytest.mark.parametrize("admin_first", [True, False])
def test_shared_account_goes_to_the_person_not_admin(db_session, admin_first):
    admin = _user(db_session, "admin", UserRole.ADMIN)
    person = _user(db_session, "chenwenbo")
    pairs = [(admin, "chenwenbo"), (person, "chenwenbo")]
    for u, acc in (pairs if admin_first else pairs[::-1]):
        _bind(db_session, u, acc)
    db_session.commit()

    assert user_id_for_account(db_session, "chenwenbo") == person.id
    assert user_id_for_account(db_session, " ChenWenBo ") == person.id       # 不区分大小写、空格
    assert [u.id for u in users_sharing_account(db_session, "chenwenbo")] == [person.id, admin.id]
    assert OverallTestService(db_session)._resolve_dispatched_to_id("chenwenbo") == person.id
    assert OverallTestService(db_session)._resolve_actor_from_opened_by("chenwenbo", admin).id == person.id
    assert BuildVerifyService(db_session)._users_by_account({"chenwenbo"}) == {"chenwenbo": person.id}


def test_ranking_active_then_non_admin_then_binding_then_id(db_session):
    admin = _user(db_session, "boss", UserRole.ADMIN)
    gone = _user(db_session, "left_company", active=False)
    bot = db_session.query(User).filter_by(username="zentao_sync_bot").first() or _user(db_session, "zentao_sync_bot")
    manual = _user(db_session, "manual_match", zentao_account="lisi")
    bound = _user(db_session, "bound_later")
    for u in (admin, gone, bot):
        _bind(db_session, u, "lisi")
    _bind(db_session, bound, "lisi")
    db_session.commit()
    # 启用 > 非管理员 > 非机器人 > 自己绑定的 > ID 小
    assert user_id_for_account(db_session, "lisi") == bound.id
    assert [u.id for u in users_sharing_account(db_session, "lisi")] == [bound.id, manual.id, bot.id, admin.id, gone.id]

    # 只有管理员和离职的人：启用的管理员优先于停用的普通用户
    admin2 = _user(db_session, "boss2", UserRole.ADMIN)
    gone2 = _user(db_session, "left_too", active=False)
    _bind(db_session, gone2, "wangwu")
    _bind(db_session, admin2, "wangwu")
    db_session.commit()
    assert user_id_for_account(db_session, "wangwu") == admin2.id
    assert account_user_map(db_session, ["lisi", "nobody"]) == {"lisi": bound.id}


def test_binding_save_warns_when_account_is_shared(db_session, monkeypatch):
    import app.api.routes.zentao_binding as zb

    monkeypatch.setattr(zb, "drop_web_sessions", lambda *a, **k: 0)
    person = _user(db_session, "chenwenbo")
    admin = _user(db_session, "admin", UserRole.ADMIN)
    _bind(db_session, person, "chenwenbo")
    db_session.commit()

    payload = zb.ZentaoBindingUpdatePayload(base_url="http://zt.example/zentao", zentao_account="chenwenbo",
                                            zentao_password="pw")
    out = zb.upsert_my_binding(payload, admin, db_session)
    assert out["shared"]["owner"]["id"] == person.id
    assert "算在 CHENWENBO 名下" in out["shared"]["message"]

    mine = zb.get_my_binding(person, db_session)["shared"]
    assert mine["owner"]["id"] == person.id and "算在你名下" in mine["message"]

    payload.zentao_account = "admin_own"
    assert zb.upsert_my_binding(payload, admin, db_session)["shared"] is None   # 改绑后提示消失
