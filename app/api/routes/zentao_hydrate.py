"""
Zentao hydration proxy endpoints.

The frontend zentao-hydrator.js calls these endpoints to batch-fetch
live Zentao data (bug status, story stage, etc.) for IDs visible on
the current page.  The backend proxies the requests using the calling
user's stored Zentao token, refreshing it automatically if needed.

Token handling
--------------
If Zentao returns 401 (token expired/invalid), the stored token is
invalidated and a fresh one is fetched before retrying the batch.
This handles the common case where Zentao's actual token lifetime is
shorter than our 2-hour assumption.

Concurrency
-----------
Bounded workers fetch labels concurrently. A five-second batch deadline
returns completed labels and marks unfinished IDs retryable. Optional
build lookups have their own shorter budget and worker capacity.

Error semantics
---------------
The response includes an optional "__fetch_errors__" list with IDs that
could not be fetched due to network/server errors (distinct from IDs
simply not present in Zentao).  Callers should NOT cache these as
"not found"; they should retry on the next render cycle.

Routes
------
GET /zentao/hydrate/bugs?ids=29875,29876
GET /zentao/hydrate/stories?ids=5604,5605
"""
from __future__ import annotations

from app.core.db_lifecycle import release_read_transaction

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field

from app.api.deps import get_current_user, get_db
from app.models.bug import BugTracking
from app.models.user_zentao_binding import UserZentaoBinding
from app.models.zentao_task_mirror import ZentaoTaskMirror
from app.services.zentao_auth_service import get_valid_token, invalidate_token
from app.services.zentao_client_service import ZentaoClient, ZentaoAPIError
from app.services.zentao_build_names import local_build_names
from app.services.zentao_reference_names import fill_with_client
from app.services.zentao_normalizer import (
    normalize_actions,
    normalize_bug,
    normalize_story,
    normalize_story_detail,
    normalize_testcase_detail,
    rewrite_file_urls as _rewrite_file_urls,
    story_files,
    story_label_gaps,
    story_module_label,
    story_plan_label,
    story_status_zh,
    task_type_zh,
    zentao_files,
)
from app.services.zentao_task_status import effective_task_status, task_story_change_pending

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/zentao", tags=["zentao_hydrate"])


class StoryChangeConfirmPayload(BaseModel):
    story_id: int = Field(gt=0)
    expected_story_version: int = Field(gt=0)
    expected_latest_story_version: int = Field(gt=0)


@router.get("/tasks/{task_id}/story-change")
def preview_task_story_change(task_id: int, current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    from app.services.zentao_story_change_service import ZentaoStoryChangeService
    return ZentaoStoryChangeService(db).preview(task_id, current_user)


@router.post("/tasks/{task_id}/confirm-story-change")
def confirm_task_story_change(task_id: int, payload: StoryChangeConfirmPayload,
                              current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    from app.services.zentao_story_change_service import ZentaoStoryChangeService
    return ZentaoStoryChangeService(db).confirm(task_id, current_user, **payload.model_dump())

# Hard cap: don't let a single request fan out to an unbounded number of
# upstream calls.  Stage5 now supports configurable page sizes, so the cap is
# raised to 500 to avoid silently truncating the lower half of long pages.
_MAX_BATCH = 500
# Maximum concurrent upstream requests per hydration call
_MAX_CONCURRENCY = 10
_BATCH_TIMEOUT = 5.0
_BUILD_TIMEOUT = 0.75
# Cancellation cannot stop a synchronous HTTP call. Keep its slot until the
# actual worker finishes, so timeouts/retries cannot create unbounded threads.
_HYDRATION_WORKERS = ThreadPoolExecutor(max_workers=20, thread_name_prefix="zt-hydrate")
_HYDRATION_SLOTS = BoundedSemaphore(20)
_BUILD_WORKERS = ThreadPoolExecutor(max_workers=2, thread_name_prefix="zt-build-label")
_BUILD_SLOTS = BoundedSemaphore(2)
_TASK_DETAIL_FALLBACK_LIMIT = 2000


async def _upstream_call(func, *args, optional=False):
    slots = _BUILD_SLOTS if optional else _HYDRATION_SLOTS
    workers = _BUILD_WORKERS if optional else _HYDRATION_WORKERS
    if not slots.acquire(blocking=False):
        raise ZentaoAPIError(503, "禅道信息查询繁忙，请稍后重试")
    try:
        future = workers.submit(func, *args)
    except BaseException:
        slots.release()
        raise
    future.add_done_callback(lambda _: slots.release())
    return await asyncio.wrap_future(future)


async def _finish_batch(jobs, id_list, result, errors):
    if not jobs:
        return
    tasks = [asyncio.create_task(job) for job in jobs]
    try:
        await asyncio.wait(tasks, timeout=_BATCH_TIMEOUT)
    finally:
        # Also clean up when the client disconnects or the route is cancelled.
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    for item_id, task in zip(id_list, tasks):
        if task.cancelled() and str(item_id) not in result:
            errors.append(str(item_id))


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@router.get("/hydrate/bugs")
async def hydrate_bugs(
    ids: str = Query(..., description="Comma-separated Zentao bug IDs (numeric)"),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Batch-fetch live bug data from Zentao (concurrent).

    Returns a mapping: { "<bug_id>": normalized_bug_dict, … }
    IDs with transient errors are listed under "__fetch_errors__" so
    callers can distinguish them from confirmed-not-found IDs.
    Missing binding is an authentication error, never a missing entity.
    """
    user_id = current_user.id
    id_list = _parse_id_list(ids)
    if not id_list:
        return {}

    ctx = await asyncio.to_thread(_get_client_ctx, user_id, db)
    if ctx is None:
        return {"__fetch_errors__": [str(i) for i in id_list], "__auth_required__": True}
    client, base_url = ctx

    build_names = local_build_names(db)
    release_read_transaction(db)
    result, got_401, errors = await _fetch_bugs_concurrent(client, base_url, id_list, build_names)

    if got_401:
        retry_ids = [i for i in id_list if str(i) in errors or (not errors and str(i) not in result)]
        await asyncio.to_thread(invalidate_token, user_id, db)
        try:
            ctx2 = await asyncio.to_thread(_get_client_ctx, user_id, db)
        except HTTPException:
            if not result:
                raise
            _writeback_bug_fields(db, result, base_url)
            return _build_response(result, [str(i) for i in retry_ids])
        if ctx2 is None:
            return {**result, "__fetch_errors__": [str(i) for i in retry_ids], "__auth_required__": True}
        client2, base_url2 = ctx2
        release_read_transaction(db)
        if retry_ids:
            retried, got_401, errors = await _fetch_bugs_concurrent(client2, base_url2, retry_ids, build_names)
            result.update(retried)
        else:
            got_401 = False

    # Write-back: persist title + URL for bugs that don't have them yet.
    # Matches on bug_id like "b#29009" → Zentao numeric ID 29009.
    _writeback_bug_fields(db, result, base_url)

    response = _build_response(result, errors)
    if got_401:
        response["__auth_required__"] = True
    return response


@router.get("/hydrate/stories")
async def hydrate_stories(
    ids: str = Query(..., description="Comma-separated Zentao story IDs (numeric)"),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Batch-fetch live story/requirement data from Zentao (concurrent).

    Returns a mapping: { "<story_id>": normalized_story_dict, … }
    Transient errors are listed under "__fetch_errors__".
    """
    user_id = current_user.id
    id_list = _parse_id_list(ids)
    if not id_list:
        return {}

    ctx = await asyncio.to_thread(_get_client_ctx, user_id, db)
    if ctx is None:
        return {"__fetch_errors__": [str(i) for i in id_list], "__auth_required__": True}
    client, base_url = ctx

    release_read_transaction(db)
    result, got_401, errors = await _fetch_stories_concurrent(client, base_url, id_list)

    if got_401:
        retry_ids = [i for i in id_list if str(i) in errors or (not errors and str(i) not in result)]
        await asyncio.to_thread(invalidate_token, user_id, db)
        try:
            ctx2 = await asyncio.to_thread(_get_client_ctx, user_id, db)
        except HTTPException:
            if not result:
                raise
            return _build_response(result, [str(i) for i in retry_ids])
        if ctx2 is None:
            return {**result, "__fetch_errors__": [str(i) for i in retry_ids], "__auth_required__": True}
        client2, base_url2 = ctx2
        release_read_transaction(db)
        if retry_ids:
            retried, got_401, errors = await _fetch_stories_concurrent(client2, base_url2, retry_ids)
            result.update(retried)
        else:
            got_401 = False

    response = _build_response(result, errors)
    if got_401:
        response["__auth_required__"] = True
    return response


def _story_label_sources(client: ZentaoClient, story_id: int, raw: dict) -> tuple[dict | None, dict[int, str]]:
    """v2 需求详情的模块 / 计划只有内部编号时，补名称（尽力而为，取不到就不显示编号）。

    模块路径与计划名取需求页面 JSON（story-view-{id}.json，与禅道网页显示一致）；
    页面里仍没有计划名时，按编号读计划详情（productplans/{id}）。
    """
    story = raw.get("story") if isinstance(raw.get("story"), dict) else raw
    module_gap, plan_ids = story_label_gaps(story)
    if not module_gap and not plan_ids:
        return None, {}
    page = None
    try:
        got = client.get_page(f"story-view-{int(story_id)}.json")
        if isinstance(got, dict) and str((got.get("story") or {}).get("id")) == str(story_id):
            page = got
    except Exception as exc:  # noqa: BLE001
        logger.info("story %s label page unavailable: %s", story_id, exc)
    page_story = page.get("story") if page else None
    titles: dict[int, str] = {}
    if plan_ids and not story_plan_label(story, page_story):
        for pid in plan_ids[:5]:
            try:
                plan = client.get(f"productplans/{pid}")
            except Exception as exc:  # noqa: BLE001
                logger.info("plan %s title unavailable: %s", pid, exc)
                continue
            if isinstance(plan, dict):
                plan = plan.get("plan") if isinstance(plan.get("plan"), dict) else plan
                if str(plan.get("title") or "").strip():
                    titles[pid] = str(plan["title"]).strip()
    return page, titles


@router.get("/story/{story_id}/detail")
def get_story_detail(
    story_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Fetch one Zentao story's full payload (including spec/verify) for the
    requirement preview modal.

    Returns the normalized dict from ``normalize_story_detail``. On any
    failure the response carries an ``error`` key so the frontend can show
    a friendly message in the modal instead of failing silently.
    """
    ctx = _get_client_ctx(current_user.id, db)
    if ctx is None:
        return {"error": "no_binding", "message": "当前用户未绑定禅道账号"}
    client, base_url = ctx

    def _fetch(c: ZentaoClient) -> tuple[dict | None, int | None]:
        try:
            raw = c.get_story(story_id)
            return raw, None
        except ZentaoAPIError as exc:
            return None, exc.status_code
        except Exception as exc:  # noqa: BLE001
            logger.warning("get_story_detail story=%s err=%s", story_id, exc)
            return None, -1

    raw, err_code = _fetch(client)
    if err_code == 401:
        invalidate_token(current_user.id, db)
        ctx2 = _get_client_ctx(current_user.id, db)
        if ctx2 is None:
            return {"error": "no_binding", "message": "禅道 token 失效且无法续期"}
        client2, base_url = ctx2
        raw, err_code = _fetch(client2)

    if raw is None:
        if err_code == 404:
            return {"error": "not_found", "message": f"禅道中找不到需求 s#{story_id}"}
        return {"error": "fetch_failed", "message": "拉取禅道需求详情失败"}

    page, plan_titles = _story_label_sources(client, story_id, raw)
    detail = normalize_story_detail(raw, base_url=base_url, page=page, plan_titles=plan_titles)
    detail["spec"] = _rewrite_file_urls(detail.get("spec"))
    detail["verify"] = _rewrite_file_urls(detail.get("verify"))
    detail["files"] = story_files(raw, page)
    return detail


@router.get("/testcase/{case_id}/detail")
def get_testcase_detail(
    case_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Fetch one Zentao testcase's full payload for the preview modal."""
    ctx = _get_client_ctx(current_user.id, db)
    if ctx is None:
        return {"error": "no_binding", "message": "当前用户未绑定禅道账号"}
    client, base_url = ctx

    def _fetch(c: ZentaoClient) -> tuple[dict | None, int | None]:
        try:
            raw = c.get_testcase(case_id)
            return raw, None
        except ZentaoAPIError as exc:
            return None, exc.status_code
        except Exception as exc:  # noqa: BLE001
            logger.warning("get_testcase_detail case=%s err=%s", case_id, exc)
            return None, -1

    raw, err_code = _fetch(client)
    if err_code == 401:
        invalidate_token(current_user.id, db)
        ctx2 = _get_client_ctx(current_user.id, db)
        if ctx2 is None:
            return {"error": "no_binding", "message": "禅道 token 失效且无法续期"}
        client, base_url = ctx2
        raw, err_code = _fetch(client)

    if raw is None:
        if err_code == 404:
            return {"error": "not_found", "message": f"禅道中找不到用例 case#{case_id}"}
        return {"error": "fetch_failed", "message": "拉取禅道用例详情失败"}

    detail = normalize_testcase_detail(raw, base_url=base_url)
    fill_with_client(detail, raw, "case", client, db)
    detail["precondition"] = _rewrite_file_urls(detail.get("precondition"))
    for step in detail.get("steps") or []:
        if isinstance(step, dict):
            step["step"] = _rewrite_file_urls(step.get("step"))
            step["expect"] = _rewrite_file_urls(step.get("expect"))
    return detail


@router.get("/task/{task_id}/detail")
def get_task_detail(
    task_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """禅道任务详情：基本信息、相关研发需求、附件、子任务、关联 Bug、历史记录（含备注附件）。

    时刻字段转上海本地；assignedTo 兼容对象/字符串。失败时返回 error 键。
    """
    from app.utils.time_utils import parse_external_datetime_to_local_naive

    ctx = _get_client_ctx(current_user.id, db)
    if ctx is None:
        return {"error": "no_binding", "message": "当前用户未绑定禅道账号"}
    client, base_url = ctx

    def _fetch(c: ZentaoClient):
        try:
            return c.get_task_with_fallback(task_id), None
        except ZentaoAPIError as exc:
            return None, exc.status_code
        except Exception as exc:  # noqa: BLE001
            logger.warning("get_task_detail task=%s err=%s", task_id, exc)
            return None, -1

    raw, err_code = _fetch(client)
    if err_code == 401:
        invalidate_token(current_user.id, db)
        ctx2 = _get_client_ctx(current_user.id, db)
        if ctx2 is None:
            return {"error": "no_binding", "message": "禅道 token 失效且无法续期"}
        client2, base_url = ctx2
        client = client2
        raw, err_code = _fetch(client2)

    if not isinstance(raw, dict):
        # Some Zentao IPD releases render task action history while serving the
        # single-task endpoint. A malformed action can therefore make
        # /tasks/{id} return PHP Fatal Error even though the same task is still
        # available from /executions/{id}/tasks. Use the mirror only to locate
        # the execution, then recover the live task from that list endpoint.
        raw = _fetch_task_from_execution_list(client, task_id, db)
        if isinstance(raw, dict):
            logger.warning(
                "get_task_detail task=%s recovered from execution list after direct fetch status=%s",
                task_id,
                err_code,
            )

    if not isinstance(raw, dict):
        if err_code == 404:
            return {"error": "not_found", "message": f"禅道中找不到任务 #{task_id}"}
        return {"error": "fetch_failed", "message": "拉取禅道任务详情失败"}

    users = raw.get("users") if isinstance(raw.get("users"), dict) else {}

    def _acc(v, realname=None):
        if isinstance(v, dict):
            return v.get("realname") or realname or v.get("account") or ""
        return str(realname or users.get(v) or v or "")

    def _items(value):
        value = value.values() if isinstance(value, dict) else value or []
        return [v for v in value if isinstance(v, dict) and v.get("id")]

    def _positive(value):
        return int(value) if str(value or "").isdigit() and int(value) > 0 else None

    def _local(v):
        dt = parse_external_datetime_to_local_naive(v) if v else None
        return dt.isoformat() if dt else None

    # 父/子任务判定：isParent=1 为父任务；parent>0 为子任务（其父为 parent_id）。
    is_parent = str(raw.get("isParent") or "0").strip() in ("1", "true", "True")
    try:
        parent_id = int(raw.get("parent") or 0)
    except (TypeError, ValueError):
        parent_id = 0
    parent_name = raw.get("parentName") or None
    if parent_id > 0 and not parent_name:
        try:
            pctx = _get_client_ctx(current_user.id, db)
            if pctx:
                praw = pctx[0].get_task(parent_id)
                if isinstance(praw, dict):
                    parent_name = praw.get("name")
        except Exception:  # noqa: BLE001
            parent_name = None

    story_id = _positive(raw.get("story"))
    story_detail = {
        "id": story_id,
        "title": raw.get("storyTitle") or "",
        "status": raw.get("storyStatus") or "",
        "status_zh": story_status_zh(raw.get("storyStatus")),
        "version": raw.get("latestStoryVersion") or raw.get("storyVersion"),
        "spec": _rewrite_file_urls(raw.get("storySpec")),
        "verify": _rewrite_file_urls(raw.get("storyVerify")),
        "files": zentao_files(raw.get("storyFiles")),
        # 只从执行列表找回的任务没有需求正文，前端提示去看需求详情
        "content_unavailable": "storySpec" not in raw,
    } if story_id else None

    detail = {
        "id": raw.get("id"),
        "name": raw.get("name"),
        "type": raw.get("type"),
        "type_zh": task_type_zh(raw.get("type")),
        "execution": raw.get("executionName") or "",
        "module": story_module_label(raw, {"modulePath": raw.get("modulePath")}) or str(_positive(raw.get("module")) or ""),
        "keywords": raw.get("keywords") or "",
        "mailto": "、".join(_acc(a.strip()) for a in str(raw.get("mailto") or "").split(",") if a.strip()),
        "opened_by": _acc(raw.get("openedBy")),
        "opened_date": _local(raw.get("openedDate")),
        "closed_by": _acc(raw.get("closedBy")),
        "closed_date": _local(raw.get("closedDate")),
        "deleted": str(raw.get("deleted") or "0") in ("1", "True", "true"),
        "story_detail": story_detail,
        "files": zentao_files(raw.get("files")),
        "children": [{"id": c["id"], "name": c.get("name") or "", "status": c.get("status") or "",
                      "assigned_to": _acc(c.get("assignedTo"), c.get("assignedToRealName"))}
                     for c in _items(raw.get("children"))],
        "linked_bugs": [{"id": b["id"], "title": b.get("title") or ""} for b in _items(raw.get("linkedBugs"))],
        "actions": normalize_actions(raw.get("actions"), users, "task"),
        "history_unavailable": "actions" not in raw,
        "status": effective_task_status(raw),
        "task_story_change_pending": task_story_change_pending(raw),
        "task_story_version": raw.get("storyVersion"),
        "task_latest_story_version": raw.get("latestStoryVersion"),
        "pri": raw.get("pri"),
        "story": raw.get("story"),
        "story_title": raw.get("storyTitle"),
        "parent": parent_id or None,
        "is_parent": is_parent,
        "parent_name": parent_name,
        "assigned_to": _acc(raw.get("assignedTo"), raw.get("assignedToRealName")),
        "finished_by": _acc(raw.get("finishedBy"), raw.get("finishedByRealName")),
        "estimate": raw.get("estimate"),
        "consumed": raw.get("consumed"),
        "left": raw.get("left"),
        "est_started": raw.get("estStarted"),
        "deadline": raw.get("deadline"),
        "real_started": _local(raw.get("realStarted")),
        "finished_date": _local(raw.get("finishedDate")),
        "desc": _rewrite_file_urls(raw.get("desc")),
        "url": f"{base_url}/task-view-{task_id}.html",
    }
    return fill_with_client(detail, raw, "task", client, db)


def _fetch_task_from_execution_list(
    client: ZentaoClient,
    task_id: int,
    db: Session,
) -> dict | None:
    mirror = (
        db.query(ZentaoTaskMirror)
        .filter(ZentaoTaskMirror.task_id == task_id)
        .first()
    )
    if mirror is None or not mirror.execution_id:
        return None

    try:
        tasks = client.list_execution_tasks(
            int(mirror.execution_id),
            limit=_TASK_DETAIL_FALLBACK_LIMIT,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "get_task_detail fallback task=%s execution=%s err=%s",
            task_id,
            mirror.execution_id,
            exc,
        )
        return None

    wanted = str(task_id)
    for task in tasks or []:
        if isinstance(task, dict) and str(task.get("id") or "") == wanted:
            return task
    return None


# ---------------------------------------------------------------------------
# Concurrent fetch helpers
# ---------------------------------------------------------------------------

async def _fetch_bugs_concurrent(
    client: ZentaoClient,
    base_url: str,
    id_list: list[int],
    build_names: dict[str, str] | None = None,
) -> tuple[dict, bool, list[str]]:
    """
    Fetch bug data for all IDs concurrently (up to _MAX_CONCURRENCY at once).

    Returns (result_dict, got_401, error_id_strings).
    """
    sem = asyncio.Semaphore(_MAX_CONCURRENCY)
    result: dict[str, dict] = {}
    errors: list[str] = []
    got_401 = False
    build_tasks: dict[str, asyncio.Task] = {}

    async def _build_name(build_id: str) -> str:
        nonlocal got_401
        if build_names and build_id in build_names:
            return build_names[build_id]
        try:
            build = await asyncio.wait_for(_upstream_call(client.get_build, int(build_id), optional=True), _BUILD_TIMEOUT)
            if isinstance(build, dict) and str(build.get('id')) == build_id:
                name = str(build.get('name') or build.get('title') or '').strip()
                if name and not name.isdecimal():
                    return name
        except ZentaoAPIError as exc:
            if exc.status_code == 401:
                got_401 = True
            logger.warning('hydrate_bugs: build_id=%s err=%s', build_id, exc)
        except Exception as exc:  # noqa: BLE001
            logger.warning('hydrate_bugs: build_id=%s err=%s', build_id, exc)
        # Preserve the reference for retry; display code hides unresolved numeric IDs.
        return build_id

    async def _readable_build_name(value: str) -> str:
        names = []
        for part in value.split(','):
            part = part.strip()
            if part.isdecimal():
                build_id = str(int(part))
                if build_id not in build_tasks:
                    build_tasks[build_id] = asyncio.create_task(_build_name(build_id))
                part = await build_tasks[build_id]
            if part:
                names.append(part)
        return ', '.join(dict.fromkeys(names))

    async def _one(bug_id: int) -> None:
        nonlocal got_401
        async with sem:
            try:
                # Labels don't need action history; get_bug retains detail-page
                # recovery only when REST detail itself is unavailable.
                raw = await _upstream_call(client.get_bug, bug_id)
                if raw:
                    data = normalize_bug(raw)
                    data["zentao_url"] = f"{base_url}/bug-view-{bug_id}.html"
                    result[str(bug_id)] = data
                    data['build'], data['resolved_build'] = await asyncio.gather(
                        _readable_build_name(data['build']), _readable_build_name(data['resolved_build']),
                    )
            except ZentaoAPIError as exc:
                if exc.status_code == 401:
                    got_401 = True
                    errors.append(str(bug_id))
                else:
                    logger.warning("hydrate_bugs: bug_id=%s err=%s", bug_id, exc)
                    errors.append(str(bug_id))
            except Exception as exc:  # noqa: BLE001
                logger.warning("hydrate_bugs: bug_id=%s unexpected=%s", bug_id, exc)
                errors.append(str(bug_id))

    await _finish_batch([_one(bug_id) for bug_id in id_list], id_list, result, errors)
    return result, got_401, errors


async def _fetch_stories_concurrent(
    client: ZentaoClient,
    base_url: str,
    id_list: list[int],
) -> tuple[dict, bool, list[str]]:
    """
    Fetch story data for all IDs concurrently (up to _MAX_CONCURRENCY at once).

    Returns (result_dict, got_401, error_id_strings).
    """
    sem = asyncio.Semaphore(_MAX_CONCURRENCY)
    result: dict[str, dict] = {}
    errors: list[str] = []
    got_401 = False

    async def _one(story_id: int) -> None:
        nonlocal got_401
        async with sem:
            try:
                raw = await _upstream_call(client.get_story, story_id)
                if raw:
                    data = normalize_story(raw)
                    data["zentao_url"] = f"{base_url}/story-view-{story_id}.html"
                    result[str(story_id)] = data
            except ZentaoAPIError as exc:
                if exc.status_code == 401:
                    got_401 = True
                    errors.append(str(story_id))
                else:
                    logger.warning("hydrate_stories: story_id=%s err=%s", story_id, exc)
                    errors.append(str(story_id))
            except Exception as exc:  # noqa: BLE001
                logger.warning("hydrate_stories: story_id=%s unexpected=%s", story_id, exc)
                errors.append(str(story_id))

    await _finish_batch([_one(story_id) for story_id in id_list], id_list, result, errors)
    return result, got_401, errors


# ---------------------------------------------------------------------------
# Response builder
# ---------------------------------------------------------------------------

def _build_response(result: dict, errors: list[str]) -> dict:
    """Attach __fetch_errors__ to the result dict when there are transient errors."""
    response = dict(result)
    if errors:
        response["__fetch_errors__"] = errors
    return response


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def _parse_id_list(raw: str) -> list[int]:
    """Parse IDs; reject oversized batches rather than silently dropping IDs."""
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    result: list[int] = []
    if len(parts) > _MAX_BATCH:
        raise HTTPException(status_code=422, detail=f"At most {_MAX_BATCH} IDs per request")
    for part in parts:
        try:
            result.append(int(part))
        except ValueError:
            pass
    return result


def _get_client_ctx(user_id: int, db: Session) -> tuple[ZentaoClient, str] | None:
    """
    Return (ZentaoClient, base_url), or None if the user has no binding.
    Authentication failures are retryable upstream errors, never missing records.
    """
    binding = (
        db.query(UserZentaoBinding)
        .filter(UserZentaoBinding.user_id == user_id)
        .first()
    )
    if not binding or not binding.base_url:
        return None

    token = get_valid_token(user_id, db)
    if not token:
        raise HTTPException(status_code=502, detail=binding.last_error_message or "禅道 Token 获取失败，请稍后重试")

    base_url = binding.base_url.rstrip('/')
    return ZentaoClient.from_binding(binding, token), base_url


def _writeback_bug_fields(db: Session, result: dict, base_url: str) -> None:
    """
    For each fetched bug, persist title, URL, zentao_bug_id and live status
    back to BugTracking so they are available on next page load without
    requiring a fresh hydration call.

    Matching key: BugTracking.bug_id == "b#<zt_id>"
    """
    if not result:
        return
    try:
        any_changed = False
        for zt_id_str, data in result.items():
            if not data or not isinstance(data, dict):
                continue
            title = data.get("title") or ""
            status = data.get("status") or ""
            zt_url = f"{base_url}/bug-view-{zt_id_str}.html"
            bug_id_str = f"b#{zt_id_str}"
            row = db.query(BugTracking).filter(BugTracking.bug_id == bug_id_str).first()
            if row is None:
                continue
            if not row.zentao_bug_title and title:
                row.zentao_bug_title = title
                any_changed = True
            if not row.zentao_bug_url:
                row.zentao_bug_url = zt_url
                any_changed = True
            if not row.zentao_bug_id:
                row.zentao_bug_id = zt_id_str
                any_changed = True
            if status and row.zentao_live_status != status:
                row.zentao_live_status = status
                any_changed = True
            if "resolved_build" in data and row.zentao_resolved_build != data["resolved_build"]:
                row.zentao_resolved_build = data["resolved_build"]
                any_changed = True
            found_build = str(data.get("build") or "").strip()
            if found_build and not any(part.strip().isdecimal() for part in found_build.split(',')):
                if row.zentao_affected_version != found_build:
                    row.zentao_affected_version = found_build
                    any_changed = True
            # 禅道已删除：实时核对到 deleted 即回写标记，供大盘排除统计/筛选并红色展示。
            if data.get("deleted") and not row.zentao_deleted:
                row.zentao_deleted = True
                row.zentao_sync_message = "禅道已删除（页面核对）"
                any_changed = True
        if any_changed:
            db.commit()
    except Exception as exc:
        logger.warning("_writeback_bug_fields: %s", exc)
        db.rollback()
