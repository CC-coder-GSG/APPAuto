"""
System-level Zentao client provider.

Jenkins build-report 这种匿名/系统调用没有用户 JWT，必须借用某个真实禅道账号
的绑定才能调用禅道写接口。本模块封装"借谁的 token"的策略：

优先级：
  1. 用户名 == "chenwenbo"
  2. 任意管理员账号
  3. 任意已配置有效绑定的账号

任何一步拿不到 token 就退到下一个。全部失败返回 None — 调用方应当把这种情况
当作"无法写禅道"，记录 push_status='no_binding' 后继续，而不要让 Jenkins 入库失败。
"""
from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy.orm import Session

from app.models import User, UserRole
from app.models.user_zentao_binding import UserZentaoBinding
from app.services.zentao_auth_service import get_valid_token
from app.services.zentao_client_service import ZentaoClient

logger = logging.getLogger(__name__)

PREFERRED_USERNAMES = ["chenwenbo"]


def _try_user(user_id: int, db: Session) -> Optional[ZentaoClient]:
    binding = (
        db.query(UserZentaoBinding)
        .filter(UserZentaoBinding.user_id == user_id)
        .first()
    )
    if not binding or not binding.base_url:
        return None
    token = get_valid_token(user_id, db)
    if not token:
        return None
    return ZentaoClient.from_binding(binding, token)


def get_user_zentao_client(user_id: int, db: Session) -> Optional[ZentaoClient]:
    """构造「指定用户本人」的禅道客户端（用其绑定 token）。用于用户主动发起的写操作，
    让禅道把操作人记为其本人、并保持任务指派不变。无绑定/无有效 token 时返回 None，
    调用方应回退到 get_system_zentao_client 并显式回写指派人以免被清空。"""
    if not user_id:
        return None
    return _try_user(user_id, db)


def _bound_in_service_user_ids(db: Session) -> list[tuple[int]]:
    """兜底候选：有禅道绑定且未离职的用户（离职员工的禅道账号多半已停用）。"""
    return (
        db.query(UserZentaoBinding.user_id)
        .join(User, User.id == UserZentaoBinding.user_id)
        .filter(User.left_at.is_(None))
        .order_by(UserZentaoBinding.user_id.asc())
        .all()
    )


def get_system_zentao_client(db: Session) -> Optional[ZentaoClient]:
    # 1) Try the preferred usernames first
    for username in PREFERRED_USERNAMES:
        user = db.query(User).filter(User.username == username).first()
        if user:
            client = _try_user(user.id, db)
            if client:
                return client

    # 2) Any admin with a binding
    admin_ids = [
        uid for (uid,) in db.query(User.id).filter(User.role == UserRole.ADMIN, User.left_at.is_(None)).all()
    ]
    for uid in admin_ids:
        client = _try_user(uid, db)
        if client:
            return client

    # 3) Any user with a valid binding
    candidate_ids = [
        uid for (uid,) in _bound_in_service_user_ids(db)
    ]
    for uid in candidate_ids:
        client = _try_user(uid, db)
        if client:
            return client

    logger.warning("get_system_zentao_client: no usable Zentao binding found")
    return None


def _try_web_login(user_id: int, db: Session) -> Optional["ZentaoWebLogin"]:
    from app.services.zentao_auth_service import decrypt_password
    from app.services.zentao_web_session import ZentaoWebLogin

    binding = (
        db.query(UserZentaoBinding)
        .filter(UserZentaoBinding.user_id == user_id)
        .first()
    )
    if not binding or not binding.base_url or not binding.zentao_account:
        return None
    plain = decrypt_password(binding.zentao_password_ciphertext or "")
    if not plain:
        return None
    return ZentaoWebLogin(base_url=binding.base_url, account=binding.zentao_account, password=plain)


def get_user_zentao_web_login(user_id: int, db: Session) -> Optional["ZentaoWebLogin"]:
    """指定用户的禅道网页登录凭据（cookie 会话用）。用于 REST/Token 都走不通的
    页面动作（如 ipd4.3 的任务暂停）。无绑定/解密失败返回 None。"""
    if not user_id:
        return None
    return _try_web_login(user_id, db)


def get_system_zentao_web_login(db: Session) -> Optional["ZentaoWebLogin"]:
    """系统账号的禅道网页登录凭据，选取顺序与 get_system_zentao_client 一致。"""
    for username in PREFERRED_USERNAMES:
        user = db.query(User).filter(User.username == username).first()
        if user:
            login = _try_web_login(user.id, db)
            if login:
                return login
    admin_ids = [
        uid for (uid,) in db.query(User.id).filter(User.role == UserRole.ADMIN, User.left_at.is_(None)).all()
    ]
    for uid in admin_ids:
        login = _try_web_login(uid, db)
        if login:
            return login
    for (uid,) in _bound_in_service_user_ids(db):
        login = _try_web_login(uid, db)
        if login:
            return login
    return None


__all__ = [
    "get_system_zentao_client",
    "get_user_zentao_client",
    "get_user_zentao_web_login",
    "get_system_zentao_web_login",
]
