"""离职员工的统一口径。

离职员工（users.left_at 非空）保留组员身份，历史数据照常计入团队统计；但：
- 选人下拉、"应参与人数"等只看在职人员 → ``in_service_clause``；
- 按时间区间展示的人员栏位只显示在职期与查询区间有重叠的人 → ``present_since_clause``。
"""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import or_

from app.models import User


def in_service_clause():
    """当前在职（未办理离职）。"""
    return User.left_at.is_(None)


def present_since_clause(start: date | datetime):
    """在职期与 [start, …] 有重叠：未离职，或离职日不早于区间起点。"""
    if isinstance(start, datetime):
        start = start.date()
    return or_(User.left_at.is_(None), User.left_at >= start)


def is_present_since(user: User, start: date | datetime) -> bool:
    if isinstance(start, datetime):
        start = start.date()
    return user.left_at is None or user.left_at >= start


__all__ = ["in_service_clause", "present_since_clause", "is_present_since"]
