"""Validate a whole assignment batch before any local or remote side effects."""
from __future__ import annotations

import re
from datetime import date

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Requirement, User, Version, VersionType


def validate_task_dates(start: str | None, end: str | None, *, required: bool = True) -> tuple[date | None, date | None]:
    if not required and start is None and end is None:
        return None, None
    if not start or not end:
        raise HTTPException(400, "请设置完整的禅道任务预计开始和预计结束日期")
    try:
        if not all(re.fullmatch(r"\d{4}-\d{2}-\d{2}", v) for v in (start, end)):
            raise ValueError
        first, last = date.fromisoformat(start), date.fromisoformat(end)
    except (ValueError, TypeError):
        raise HTTPException(400, "禅道任务日期非法，请使用有效的 YYYY-MM-DD 日期") from None
    if first > last:
        raise HTTPException(400, "预计开始日期不能晚于预计结束日期")
    return first, last


def validate_selection(db: Session, major_id: int, requirement_ids: list[int]) -> tuple[Version, list[Requirement]]:
    major = db.get(Version, major_id)
    if not major or major.version_type != VersionType.MAJOR:
        raise HTTPException(400, "请选择有效的大版本")
    ids = list(dict.fromkeys(requirement_ids))
    if not ids:
        raise HTTPException(400, "请至少勾选一个需求")
    rows = db.query(Requirement).filter(Requirement.id.in_(ids), Requirement.major_version_id == major_id).all()
    by_id = {r.id: r for r in rows}
    invalid = [rid for rid in ids if rid not in by_id]
    if invalid:
        raise HTTPException(400, f"需求不存在或不属于所选大版本：{', '.join(map(str, invalid))}")
    return major, [by_id[rid] for rid in ids]


def normalize_owner_ids(item: dict) -> list[int]:
    """单人 owner_id 与多人 owner_ids 统一成有序去重列表（第一个为主负责人）。"""
    raw = item.get("owner_ids")
    if raw is None:
        raw = [item.get("owner_id")] if item.get("owner_id") else []
    return [int(i) for i in dict.fromkeys(i for i in raw if i)]


MAX_OWNERS = 10


def validate_assignments(db: Session, major_id: int, assignments: list[dict]) -> list[dict]:
    _, reqs = validate_selection(db, major_id, [a["requirement_id"] for a in assignments])
    from app.services.requirement_owner_service import owner_ids as current_owner_ids
    current_owners = {r.id: set(current_owner_ids(r)) for r in reqs}
    by_id: dict[int, dict] = {}
    for item in assignments:
        rid = item["requirement_id"]
        ids = normalize_owner_ids(item)
        if len(ids) > MAX_OWNERS:
            raise HTTPException(400, f"需求 #{rid} 最多设置 {MAX_OWNERS} 位负责人")
        if rid in by_id and by_id[rid]["owner_ids"] != ids:
            raise HTTPException(400, f"需求 #{rid} 包含冲突的负责人设置")
        by_id[rid] = {**item, "requirement_id": rid, "owner_ids": ids, "owner_id": ids[0] if ids else None}
    owner_ids = {uid for a in by_id.values() for uid in a["owner_ids"]}
    owners = {u.id: u for u in db.query(User).filter(User.id.in_(owner_ids)).all()} if owner_ids else {}
    if owner_ids - set(owners):
        raise HTTPException(400, "所选负责人账号不存在，请重新加载后选择")
    # 离职员工不能接新需求；原本就是负责人的保持不变时放行
    for rid, item in by_id.items():
        for uid in item["owner_ids"]:
            owner = owners[uid]
            if owner.left_at is not None and uid not in current_owners.get(rid, set()):
                raise HTTPException(400, f"{owner.shown_name} 已离职，不能再指派为负责人")
    return list(by_id.values())
