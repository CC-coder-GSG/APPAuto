"""禅道账号 → 平台用户：全站统一的映射规则（2026-11-30）。

同一个禅道账号可能对应多个平台用户（例如管理员 admin 也绑定了自己的禅道账号）。
以前各处用 `.first()` 或字典覆盖取人，结果取决于数据库返回顺序——PostgreSQL 里
记录一更新（比如禅道 Token 刷新）顺序就会变，于是「指派给陈文博的 Bug」有时被算到 admin 名下。

现在统一按下面的顺序挑一个人（确定、可预期）：
  1. 启用中的用户优先
  2. 非管理员优先（管理员账号多是代人操作 / 测试用）
  3. 系统机器人（zentao_sync_bot）排最后
  4. 自己保存的禅道绑定（user_zentao_bindings）优先于 users.zentao_account（人工 / 自动匹配填的）
  5. 用户 ID 小的优先
账号比较不区分大小写、去掉首尾空格。
"""
from __future__ import annotations

from typing import Iterable

from sqlalchemy.orm import Session

from app.models import User
from app.models.user_zentao_binding import UserZentaoBinding


def norm_account(account: object) -> str:
    return str(account or "").strip().lower()


def _rank(user: User, from_binding: bool) -> tuple:
    from app.db.seed import ZENTAO_SYNC_BOT_USERNAME

    role = getattr(user.role, "value", user.role)
    return (
        0 if user.is_active else 1,
        1 if str(role) == "admin" else 0,
        1 if user.username == ZENTAO_SYNC_BOT_USERNAME else 0,
        0 if from_binding else 1,
        user.id,
    )


def _candidates(db: Session, accounts: set[str] | None) -> dict[str, list[tuple[tuple, User]]]:
    users = {u.id: u for u in db.query(User).all()}
    out: dict[str, list[tuple[tuple, User]]] = {}

    def add(account, uid, from_binding):
        key = norm_account(account)
        user = users.get(uid)
        if not key or user is None or (accounts is not None and key not in accounts):
            return
        out.setdefault(key, []).append((_rank(user, from_binding), user))

    for account, uid in db.query(UserZentaoBinding.zentao_account, UserZentaoBinding.user_id).all():
        add(account, uid, True)
    for u in users.values():
        if u.zentao_account:
            add(u.zentao_account, u.id, False)
    return out


def account_user_map(db: Session, accounts: Iterable[str] | None = None) -> dict[str, int]:
    """{小写禅道账号: user_id}。accounts 为空表示全部。"""
    wanted = None if accounts is None else {norm_account(a) for a in accounts if norm_account(a)}
    if wanted is not None and not wanted:
        return {}
    return {key: min(rows, key=lambda r: r[0])[1].id for key, rows in _candidates(db, wanted).items()}


def user_id_for_account(db: Session, account: object) -> int | None:
    key = norm_account(account)
    return account_user_map(db, [key]).get(key) if key else None


def users_sharing_account(db: Session, account: object) -> list[User]:
    """绑定 / 填写了同一个禅道账号的所有平台用户，按上面的优先顺序排列（第一个就是归属人）。"""
    key = norm_account(account)
    if not key:
        return []
    rows = _candidates(db, {key}).get(key, [])
    seen: dict[int, tuple[tuple, User]] = {}
    for rank, user in rows:
        if user.id not in seen or rank < seen[user.id][0]:
            seen[user.id] = (rank, user)
    return [u for _, u in sorted(seen.values(), key=lambda r: r[0])]
