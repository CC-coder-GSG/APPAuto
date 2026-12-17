"""需求多人负责（2026-12-17）。

主负责人 = requirements.owner_id（绑定 requirements.zentao_task_id，沿用原有单人逻辑）；
其余负责人存 requirement_assignees，每人绑一条自己的禅道测试子任务。

负责人名单变更时按「人 → 任务」重新分配，规则：
  - 留下的人保留自己的任务；
  - 被移除的人的任务按顺序移交给新加入的人（禅道侧改派），与单人「换负责人 = 改派任务」一致；
  - 移交不完的任务不自动取消（禅道 v2 无取消接口，且可能已有工时），在结果里提示到禅道处理；
  - 新加入但没分到任务的人，由建任务步骤认领或新建。
"""
from __future__ import annotations

from sqlalchemy import exists, or_
from sqlalchemy.orm import Session

from app.models import Requirement, RequirementAssignee
from app.models.zentao_task_mirror import ZentaoTaskMirror


def owner_ids(req: Requirement) -> list[int]:
    """全部负责人 id（主负责人在前）。"""
    ids = [req.owner_id] if req.owner_id else []
    ids += [c.user_id for c in sorted(req.co_owners, key=lambda c: c.position) if c.user_id not in ids]
    return ids


def task_slots(req: Requirement) -> list[tuple[int, int | None]]:
    """[(user_id, zentao_task_id)]，主负责人在前。"""
    slots = [(req.owner_id, req.zentao_task_id)] if req.owner_id else []
    slots += [(c.user_id, c.zentao_task_id) for c in sorted(req.co_owners, key=lambda c: c.position)]
    return slots


def is_owner(req: Requirement | None, user_id: int | None) -> bool:
    if req is None or not user_id:
        return False
    return req.owner_id == user_id or any(c.user_id == user_id for c in req.co_owners)


def owned_clause(user_id: int):
    """SQL：当前用户是主负责人或协同负责人。"""
    co = exists().where(RequirementAssignee.requirement_id == Requirement.id,
                        RequirementAssignee.user_id == user_id)
    return or_(Requirement.owner_id == user_id, co)


def co_owner_map(db: Session, requirement_ids) -> dict[int, list[RequirementAssignee]]:
    ids = list({int(i) for i in requirement_ids if i})
    out: dict[int, list[RequirementAssignee]] = {}
    for start in range(0, len(ids), 500):
        for row in db.query(RequirementAssignee).filter(
                RequirementAssignee.requirement_id.in_(ids[start:start + 500])).all():
            out.setdefault(row.requirement_id, []).append(row)
    for rows in out.values():
        rows.sort(key=lambda r: r.position)
    return out


def carry_primary_timing_to_mirror(db: Session, req: Requirement) -> None:
    """主任务的计时从需求字段搬到任务镜像上。

    单任务需求的开始/暂停计时记在 requirements 上；一旦需求有多条任务，工作台改按
    任务（镜像）操作，不搬过去的话主负责人正在计的这一段工时会丢失。
    """
    if not req.zentao_task_id:
        return
    has_timing = bool(req.task_started_at or float(req.task_consumed_accum or 0) > 0
                      or float(req.task_efforts_submitted or 0) > 0)
    if not has_timing:
        return
    mirror = db.get(ZentaoTaskMirror, int(req.zentao_task_id))
    if mirror is None:
        return  # 镜像没同步到，保留原字段，等下次再搬
    if not (mirror.local_started_at or float(mirror.consumed_accum or 0) > 0
            or float(mirror.efforts_submitted or 0) > 0):
        mirror.local_started_at = req.task_started_at
        mirror.consumed_accum = float(req.task_consumed_accum or 0)
        mirror.efforts_submitted = float(req.task_efforts_submitted or 0)
    req.task_started_at = None
    req.task_consumed_accum = 0.0
    req.task_efforts_submitted = 0.0


def _bind_primary_task(db: Session, req: Requirement, task_id: int | None) -> None:
    """换主任务：需求上缓存的任务状态/计时字段要跟着换成新任务的。"""
    if req.zentao_task_id == task_id:
        return
    carry_primary_timing_to_mirror(db, req)
    mirror = db.get(ZentaoTaskMirror, int(task_id)) if task_id else None
    req.zentao_task_id = task_id
    req.zentao_parent_task_id = (mirror.parent or None) if mirror else None
    req.zentao_task_status_cache = mirror.status if mirror else None
    req.zentao_task_assigned_to = mirror.assigned_to if mirror else None
    req.task_story_change_pending = mirror.task_story_change_pending if mirror else None
    req.task_story_version = mirror.task_story_version if mirror else None
    req.task_latest_story_version = mirror.task_latest_story_version if mirror else None
    req.task_change_checked_at = mirror.task_change_checked_at if mirror else None
    req.task_started_at = None
    req.task_consumed_accum = 0.0
    req.task_efforts_submitted = 0.0


def apply_owners(db: Session, req: Requirement, new_ids: list[int]) -> dict:
    """把需求负责人改成 new_ids（第一个为主负责人），按规则重排任务归属。"""
    new_ids = [int(i) for i in dict.fromkeys(i for i in new_ids if i)]
    old_slots = task_slots(req)
    old_ids = [uid for uid, _ in old_slots]
    result = {"changed": old_ids != new_ids, "old_ids": old_ids, "new_ids": new_ids,
              "added": [u for u in new_ids if u not in old_ids],
              "removed": [u for u in old_ids if u not in new_ids],
              "handed_over": [], "orphaned": []}
    if not result["changed"]:
        return result

    task_of = {uid: tid for uid, tid in old_slots}
    pool = [(uid, task_of[uid]) for uid in result["removed"] if task_of.get(uid)]
    assigned: dict[int, int | None] = {}
    for uid in new_ids:
        if uid in task_of:
            assigned[uid] = task_of[uid]
        elif pool:
            from_uid, tid = pool.pop(0)
            assigned[uid] = tid
            result["handed_over"].append({"task_id": tid, "from_user_id": from_uid, "to_user_id": uid})
        else:
            assigned[uid] = None
    result["orphaned"] = [{"task_id": tid, "user_id": uid} for uid, tid in pool]

    primary = new_ids[0] if new_ids else None
    _bind_primary_task(db, req, assigned.get(primary) if primary else None)
    req.owner_id = primary

    existing = {c.user_id: c for c in req.co_owners}
    keep = new_ids[1:]
    for c in list(req.co_owners):
        if c.user_id not in keep:
            req.co_owners.remove(c)
            db.delete(c)
    for pos, uid in enumerate(keep, start=1):
        row = existing.get(uid)
        if row is None:
            row = RequirementAssignee(user_id=uid)
            req.co_owners.append(row)
        row.position = pos
        row.zentao_task_id = assigned.get(uid)
    return result
