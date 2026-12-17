"""Scoped test-task selection without changing a requirement's primary binding."""
from __future__ import annotations

import json
from types import SimpleNamespace
from collections import defaultdict

from fastapi import HTTPException
from sqlalchemy import and_, false, func, or_

from app.models import FinalTestRecord, Requirement, RequirementChangeRetest, User, Version
from app.models.zentao_task_mirror import ZentaoTaskMirror
from app.utils.time_utils import local_now


class RequirementTaskService:
    DONE = {"done", "closed"}

    def __init__(self, db):
        self.db = db

    def rows_by_requirement(self, reqs):
        from app.services.workbench_link_service import _load_matching

        ids = {r.zentao_task_id for r in reqs if r.zentao_task_id}
        # 多人负责：协同负责人各自的子任务按 id 直接归到需求（需求没绑 story 时也不丢）
        # 一次批量查询，避免逐个需求懒加载 co_owners（工作台查询数有上限测试）
        from app.services.requirement_owner_service import co_owner_map
        co_rows = co_owner_map(self.db, [r.id for r in reqs])
        co_tasks = {rid: {c.zentao_task_id for c in rows if c.zentao_task_id} for rid, rows in co_rows.items()}
        ids.update(t for group in co_tasks.values() for t in group)
        req_ids = {r.id for r in reqs}
        self.change_records = [c for c in _load_matching(self.db.query(RequirementChangeRetest).join(
            Requirement, Requirement.id == RequirementChangeRetest.requirement_id),
            [(Requirement.major_version_id, {r.major_version_id for r in reqs})])
            if c.requirement_id in req_ids]
        change_rows = [c for c in self.change_records if c.status == 'active']
        ids.update(r.task_id for r in change_rows if r.task_id)
        stories = {r.zentao_story_id for r in reqs if r.zentao_story_id}
        query = self.db.query(ZentaoTaskMirror).filter(
            ZentaoTaskMirror.is_parent == 0, ZentaoTaskMirror.type == "test",
            or_(ZentaoTaskMirror.status != "cancel", ZentaoTaskMirror.status.is_(None)),
        )
        rows = _load_matching(query, [(ZentaoTaskMirror.task_id, ids),
                                      (ZentaoTaskMirror.story, stories)], identity="task_id")
        by_story = defaultdict(dict)
        by_id = {t.task_id: t for t in rows}
        for task in rows:
            by_story[(task.execution_id, task.story)][task.task_id] = task
        result = {}
        for req in reqs:
            execution_id = req.major_version.zentao_execution_id
            matches = dict(by_story.get((execution_id, req.zentao_story_id), {})) if req.zentao_story_id else {}
            primary = by_id.get(req.zentao_task_id)
            if primary and primary.execution_id == execution_id:
                matches[primary.task_id] = primary
            for tid in co_tasks.get(req.id, ()):
                co = by_id.get(tid)
                if co and co.execution_id == execution_id:
                    matches[co.task_id] = co
            for change in change_rows:
                if change.requirement_id != req.id:
                    continue
                selected = by_id.get(change.task_id)
                if selected and selected.story == req.zentao_story_id:
                    matches[selected.task_id] = selected
                # Preserve previous generated copies as history, outside this round's progress.
                replaced = json.loads(change.previous_state or '{}').get('replaced_task_id')
                if replaced and replaced != req.zentao_task_id:
                    matches.pop(replaced, None)
            result[req.id] = [matches[key] for key in sorted(matches)]
        return result

    @staticmethod
    def belongs_to_user(row, user, *, include_finished=True):
        """任务是否算「我的」。

        include_finished=True（工作台归属）：已完成 / 已关闭的任务按完成人算——禅道完成任务后
        会把指派人转给任务创建者，按指派人算会让派发任务的人在工作台看到别人测完的需求。
        完成人缺失时才退回指派人。include_finished=False（能否操作）仍按当前指派人。
        """
        account = (user.zentao_account or "").strip().lower()
        assigned = (row.assignee_user_id == user.id or
                    bool(account and (row.assigned_to or "").strip().lower() == account))
        finished_by = (row.finished_by or "").strip().lower()
        if include_finished and row.status in RequirementTaskService.DONE and finished_by:
            return bool(account) and finished_by == account
        return assigned

    @staticmethod
    def owned_by_clause(user):
        """belongs_to_user(include_finished=True) 的 SQL 版本，用于工作台查询。"""
        account = (user.zentao_account or "").strip().lower()
        assigned = or_(ZentaoTaskMirror.assignee_user_id == user.id,
                       ZentaoTaskMirror.assigned_to == account if account else false())
        done = ZentaoTaskMirror.status.in_(RequirementTaskService.DONE)
        no_finisher = or_(ZentaoTaskMirror.finished_by.is_(None), ZentaoTaskMirror.finished_by == "")
        return or_(
            and_(or_(ZentaoTaskMirror.status.is_(None), ~done), assigned),
            and_(done, func.lower(ZentaoTaskMirror.finished_by) == account) if account else false(),
            and_(done, no_finisher, assigned),
        )

    def describe(self, reqs, user=None, *, task_rows=None):
        from app.services.zentao_task_mirror_service import ZentaoTaskMirrorService

        result = {}
        for req_id, rows in (task_rows if task_rows is not None else self.rows_by_requirement(reqs)).items():
            result[req_id] = [{**ZentaoTaskMirrorService._serialize(t),
                               "assigned_to_me": bool(user and self.belongs_to_user(t, user)),
                               "can_operate": bool(user and self.belongs_to_user(t, user, include_finished=False))}
                              for t in rows]
        return result

    @staticmethod
    def missing_primary(req, rows):
        return bool(req.zentao_task_id and req.zentao_task_status_cache != "cancel"
                    and req.zentao_task_id not in {t.task_id for t in rows})

    def task_count(self, req, rows):
        return len(rows) + int(self.missing_primary(req, rows))

    def reconcile(self, req, rows=None):
        """Only multi-task requirements use the all-tasks completion rule."""
        rows = self.rows_by_requirement([req])[req.id] if rows is None else rows
        missing_primary = self.missing_primary(req, rows)
        manual_only = bool(rows and rows[0].task_id != req.zentao_task_id)
        if self.task_count(req, rows) < 2 and not manual_only:
            return False
        complete = all(t.status in self.DONE and not t.task_story_change_pending for t in rows)
        # A known primary task missing from the mirror must not disappear from the denominator.
        if missing_primary:
            complete = complete and req.zentao_task_status_cache in self.DONE
        if bool(req.test_completed) == complete:
            return False
        from app.services.requirement_service import RequirementService

        svc = RequirementService(self.db)
        if complete:
            req.test_completed = True
            req.test_completed_at = max((t.finished_date for t in rows if t.finished_date), default=local_now())
            svc.recalculate_requirement_status(req)
        else:
            svc.reopen_after_task_reactivation(req)
        return True

    def get_requirement_task(self, requirement_id, task_id):
        req = self.db.get(Requirement, requirement_id)
        if not req:
            raise HTTPException(404, "需求不存在")
        row = next((t for t in self.rows_by_requirement([req])[req.id] if t.task_id == task_id), None)
        if row is None:
            raise HTTPException(404, "所选任务不属于该需求及大版本，或已取消")
        return req, row

    def _verify_remote(self, req, row, actor=None):
        from app.services.zentao_system_client import get_system_zentao_client

        client = get_system_zentao_client(self.db)
        if client is None and actor is not None:
            from app.services.zentao_system_client import get_user_zentao_client
            client = get_user_zentao_client(actor.id, self.db)
        if client is None:
            raise HTTPException(502, "找不到可用的禅道账号绑定", headers={'X-Operation-Outcome': 'not-started'})
        try:
            from app.services.zentao_task_read_service import read_task_with_fallback
            task = read_task_with_fallback(client, row.task_id, row.execution_id)
        except Exception as exc:
            raise HTTPException(502, "无法读取所选任务，未执行修改",
                                headers={'X-Operation-Outcome': 'not-started'}) from exc
        from app.services.zentao_task_schedule_service import _id

        explicit_change = self.db.query(RequirementChangeRetest.id).filter_by(
            requirement_id=req.id, task_id=row.task_id, status='active').first()
        execution_id = row.execution_id if explicit_change else req.major_version.zentao_execution_id

        if (not isinstance(task, dict) or _id(task.get("id")) != row.task_id or
                _id(task.get("execution")) != execution_id or
                (req.zentao_story_id and _id(task.get("story")) != req.zentao_story_id) or
                task.get("type") != "test" or task.get("deleted") in (True, 1, "1") or
                task.get("isParent") in (True, 1, "1") or task.get("status") == "cancel"):
            raise HTTPException(409, "所选任务的需求、版本或类型已变化，请刷新后重试")
        from app.services.zentao_task_mirror_service import ZentaoTaskMirrorService
        ZentaoTaskMirrorService(self.db)._apply_task_data(row, task)
        if "assignedTo" in task:
            from app.services.zentao_task_mirror_service import _account_of
            if not _account_of(task.get("assignedTo"))[0]:
                row.assigned_to = None
                row.assignee_user_id = None
        return client

    def operate(self, requirement_id, task_id, user, *, action, hours=None, consumed=None,
                minor_version_id=None, result_status="passed", notes=None):
        if action not in {"start", "pause", "finish", "reactivate", "set_time"}:
            raise HTTPException(400, "不支持的需求任务操作")
        req, row = self.get_requirement_task(requirement_id, task_id)
        from app.models import TestExecution, TestResultStatus, VersionType
        if minor_version_id is not None:
            minor = self.db.get(Version, minor_version_id)
            if minor is None or minor.version_type != VersionType.MINOR or minor.parent_id != req.major_version_id:
                raise HTTPException(400, "小版本与需求所属大版本不匹配")
            if result_status not in {s.value for s in TestResultStatus}:
                raise HTTPException(400, "测试结果非法")
        if not self.belongs_to_user(row, user, include_finished=False):
            raise HTTPException(403, "所选任务未指派给你，无法操作")
        self._verify_remote(req, row, user)
        if not self.belongs_to_user(row, user, include_finished=False):
            raise HTTPException(403, "所选任务已改派给其他人，请刷新后重试")
        from app.services.zentao_task_mirror_service import ZentaoTaskMirrorService

        result = ZentaoTaskMirrorService(self.db).operate_task(
            task_id=task_id, action=action, current_user=user, hours=hours, consumed=consumed,
        )
        if not result.get("ok"):
            raise HTTPException(502, "；".join(result.get("errors") or []) or "禅道任务操作未确认生效")
        if action == "set_time":
            self._verify_remote(req, row, user)
            if row.estimate is None or abs(float(row.estimate) - hours) > 0.001:
                raise HTTPException(502, "禅道未保存所选任务的预计用时，请刷新后核实")
        if action == "set_time" and task_id == req.zentao_task_id:
            req.estimated_test_hours = hours
        rows = self.rows_by_requirement([req])[req.id]
        self.reconcile(req, rows)
        if req.major_version.final_test_enabled and action in {"finish", "reactivate"}:
            from app.services.final_test_service import write_final_state
            own = [t for t in rows if self.belongs_to_user(t, user)]
            done = bool(own) and all(t.status in self.DONE for t in own)
            write_final_state(self.db, req.id, user.id, test_completed=done)
        if action == "finish" and minor_version_id is not None:
            prefix = f"任务 #{task_id}"
            execution = self.db.query(TestExecution).filter(
                TestExecution.requirement_id == req.id, TestExecution.minor_version_id == minor_version_id,
                TestExecution.executed_by_id == user.id,
                or_(TestExecution.notes == prefix, TestExecution.notes.startswith(prefix + "：")),
            ).first()
            if execution is None:
                execution = TestExecution(requirement_id=req.id, minor_version_id=minor_version_id,
                                          executed_by_id=user.id)
                self.db.add(execution)
            execution.result_status = TestResultStatus(result_status)
            execution.notes = prefix + (f"：{notes}" if notes else "")
            execution.executed_at = local_now()
        from app.services.audit_service import audit
        audit(self.db, action="requirement.operate_linked_task", target_type="zentao_task", target_id=str(task_id),
              actor_id=user.id, detail=f"requirement={req.id},action={action}")
        self.db.commit()
        from app.services.requirement_service import RequirementService
        RequirementService._publish_completion_status(req, source="requirement_linked_task")
        if req.major_version.final_test_enabled and action in {"finish", "reactivate"}:
            from app.services.sse_service import sse_publish
            from app.models import FinalTestRecord
            final_record = self.db.query(FinalTestRecord).filter_by(requirement_id=req.id, user_id=user.id).populate_existing().one()
            sse_publish('final_test_requirement_status_changed',
                        {'requirement_id':req.id, 'user_id':user.id, 'user_name':user.shown_name,
                         'major_version_id':req.major_version_id, 'testing':bool(final_record.testing and not final_record.test_completed),
                         'test_completed':bool(final_record.test_completed), 'case_completed':bool(final_record.case_completed)},
                        channels=['global'])
        return {**result, "requirement_test_completed": bool(req.test_completed)}

    def edit(self, requirement_id, task_id, actor, *, owner_id=None, start=None, deadline=None):
        req, row = self.get_requirement_task(requirement_id, task_id)
        from app.services.zentao_task_schedule_service import ZentaoTaskScheduleService
        from app.services.assignment_validation import validate_task_dates
        from app.services.audit_service import audit

        if start is not None or deadline is not None:
            validate_task_dates(start, deadline)
        owner = self.db.get(User, owner_id) if owner_id else None
        if owner_id and (owner is None or not owner.is_active or not owner.zentao_account):
            raise HTTPException(400, "所选人员未启用或未配置禅道账号")
        client = self._verify_remote(req, row, actor)
        results = {}
        if owner is not None:
            from app.services.zentao_task_mirror_service import ZentaoTaskMirrorService

            assigned = ZentaoTaskMirrorService(self.db).operate_task(
                task_id=task_id, action="assign", current_user=actor, assigned_to=owner.zentao_account,
            )
            results["assignment"] = assigned
            if not assigned.get("ok"):
                raise HTTPException(502, "；".join(assigned.get("errors") or []) or "任务改派未确认生效")
        if start is not None or deadline is not None:
            target = SimpleNamespace(zentao_task_id=task_id, zentao_story_id=req.zentao_story_id,
                                     zentao_parent_task_id=None, allow_root_task=True)
            schedule = ZentaoTaskScheduleService(self.db)
            outcome, observed = schedule._update_one(client, [target], row.execution_id, start, deadline)
            if observed:
                schedule._cache(observed)
            results["dates"] = outcome
        audit(self.db, action="requirement.edit_linked_task", target_type="zentao_task", target_id=str(task_id),
              actor_id=actor.id, detail=f"requirement={req.id},owner={owner_id},start={start},deadline={deadline}")
        self.db.commit()
        ok = results.get("dates", {}).get("status") not in {"failed", "skipped", "unverified"}
        return {"ok": ok, "task_id": task_id, "results": results}
