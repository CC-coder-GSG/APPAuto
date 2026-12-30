"""
Zentao Bug Action endpoints.

Provides Overall Test with the ability to close, reactivate, reassign, edit and
delete Zentao bugs directly from within the OmniQA interface, using the
calling user's stored Zentao credentials.

Routes
------
GET  /zentao/bugs/{zt_id}/action-meta      – users + builds from page JSON
PUT  /zentao/bugs/{zt_id}                  – edit bug (title)
GET  /zentao/bugs/{zt_id}/edit-form        – every field of Zentao's own edit page
POST /zentao/bugs/{zt_id}/edit             – save changed fields / comment / attachments
POST /zentao/bugs/{zt_id}/close            – close bug, optionally with comment
POST /zentao/bugs/{zt_id}/active           – reactivate closed bug
POST /zentao/bugs/{zt_id}/assign           – reassign without changing status
DELETE /zentao/bugs/{zt_id}               – soft-delete in Zentao, mark locally

All actions that modify Zentao state also update the relevant BugTracking
row(s) in the local database to keep cached fields in sync.
"""
from __future__ import annotations

import json
import logging
import mimetypes
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path
from typing import Optional
from urllib.parse import urljoin, urlsplit

import httpx as _httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models.bug import BugTracking, BugSourceType
from app.models.version import Version
from app.models.enums import VersionType
from app.models.user_zentao_binding import UserZentaoBinding
from app.core.db_lifecycle import release_read_transaction
from app.services.audit_service import audit
from app.services.zentao_auth_service import get_valid_token, invalidate_token
from app.services.zentao_build_names import clean_build_name, resolve_build_labels
from app.services.zentao_bug_form import BugFormAccessError, read_bug_create_form, sanitize_steps_html
from app.services.zentao_bug_edit import BugEditError, form_for_client, read_bug_edit_form, submit_bug_edit
from app.services.zentao_client_service import ZentaoClient, ZentaoAPIError
from app.services.zentao_comment_service import MAX_COMMENT_CHARS, comment_html, prepare_files
from app.services.zentao_reference_names import fill_with_client
from app.services.zentao_normalizer import normalize_bug_detail, rewrite_file_urls
from app.services.zentao_system_client import get_user_zentao_web_login
from app.services.zentao_web_session import ZentaoWebSessionError
from app.utils.time_utils import local_now

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/zentao", tags=["zentao_bug_actions"])


# ---------------------------------------------------------------------------
# Pydantic schemas
# ---------------------------------------------------------------------------

class ClosePayload(BaseModel):
    comment: str = ""


class ActivePayload(BaseModel):
    assigned_to: str = ""
    opened_build: list[str] = []
    comment: str = ""


class AssignPayload(BaseModel):
    assigned_to: str
    comment: str = ""


class EditBugPayload(BaseModel):
    title: str


class EditBugForm(BaseModel):
    """「修改 Bug」弹窗提交的内容：只含用户改过的字段，字段名与禅道一致。"""
    changes: dict[str, str | int | list[str] | None] = {}
    tokens: dict[str, str] = {}
    comment: str = ""
    delete_files: list[int] = []
    rename_files: dict[int, str] = {}


class CreateBugPayload(BaseModel):
    product_id: int
    project_id: Optional[int] = None
    execution_id: Optional[int] = None
    title: str
    deadline: date = Field(description="截止日期，格式 YYYY-MM-DD")
    severity: int = 3
    pri: int = 3
    steps: str = ""
    assigned_to: str = ""
    opened_build: list[str] = []
    bug_type: str = "codeerror"
    module_id: Optional[str] = None
    story_id: Optional[str] = None
    # IPD 5.6 建单页的其余字段（v2 POST /bugs 实测全部生效）
    task_id: Optional[str] = None
    case_id: Optional[str] = None
    plan_id: Optional[str] = None
    os: list[str] = []
    browser: list[str] = []
    mailto: list[str] = []
    keywords: str = ""
    injection: str = ""
    identify: str = ""
    color: str = ""
    # Local tracking context
    major_version_id: Optional[int] = None
    requirement_id: Optional[int] = None
    found_minor_version_id: Optional[int] = None


_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_CODE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")


def _positive_id(value) -> Optional[int]:
    try:
        number = int(str(value or "").strip())
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _codes(values) -> str:
    return ",".join(dict.fromkeys(str(v).strip() for v in (values or []) if _CODE_RE.match(str(v).strip())))


def _create_body_extras(payload: "CreateBugPayload") -> dict:
    """CreateBugPayload → v2 POST /bugs 的可选字段（只发有值的）。"""
    body: dict = {}
    for key, value in (("project", payload.project_id), ("execution", payload.execution_id),
                       ("module", payload.module_id), ("story", payload.story_id), ("task", payload.task_id),
                       ("case", payload.case_id), ("plan", payload.plan_id)):
        number = _positive_id(value)
        if number:
            body[key] = number
    if payload.steps:
        steps = sanitize_steps_html(_format_steps_html(payload.steps))
        if steps:
            body["steps"] = steps
    if payload.assigned_to:
        body["assignedTo"] = payload.assigned_to.strip()
    builds = [str(b).strip() for b in payload.opened_build if str(b).strip()]
    if builds:
        body["openedBuild"] = list(dict.fromkeys(builds))
    for key, values in (("os", payload.os), ("browser", payload.browser), ("mailto", payload.mailto)):
        text = _codes(values)
        if text:
            body[key] = text
    for key, value in (("injection", payload.injection), ("identify", payload.identify)):
        if value and _CODE_RE.match(value.strip()):
            body[key] = value.strip()
    if payload.keywords.strip():
        body["keywords"] = payload.keywords.strip()[:255]
    if payload.color and _COLOR_RE.match(payload.color.strip()):
        body["color"] = payload.color.strip()
    return body


def _create_access_message(probe: dict | None, *, binding: UserZentaoBinding | None = None, product_id: int | None = None) -> str:
    reason = str((probe or {}).get("reason") or "").strip().lower()
    account = (binding.zentao_account or "").strip() if binding else ""
    account_part = f"账号 {account} " if account else ""
    if reason == "missing_binding":
        return "当前用户未配置禅道绑定，请先在禅道账号绑定页保存账号密码。"
    if reason == "access_denied":
        product_part = f"产品 {product_id}" if product_id else "当前产品"
        return f"当前禅道{account_part}无权访问{product_part}，该实例会对创建接口返回空成功但不真正落库，请联系禅道管理员开通该产品的访问或提 Bug 权限。"
    if reason == "login_required":
        return "当前禅道 token 无法访问创建页，请先刷新禅道绑定后再试。"
    return "禅道未返回可确认的创建结果，请先在禅道核实是否已创建，避免重复提交。"


def _find_option_by_label(options: dict[str, str], keyword: str) -> str | None:
    target = (keyword or "").strip().lower()
    if not target:
        return None
    for key, label in options.items():
        if target in str(label or "").strip().lower():
            return str(key)
    return None


def _meta_requires_login(meta: dict | None) -> bool:
    if not isinstance(meta, dict):
        return False
    if meta.get("loginExpired") is True:
        return True
    return str(meta.get("title") or "").strip() in {"用户登录", "鐢ㄦ埛鐧诲綍"}


def _meta_is_effectively_empty(meta: dict | None) -> bool:
    if not isinstance(meta, dict) or not meta:
        return True
    option_keys = (
        "products",
        "projects",
        "executions",
        "users",
        "builds",
        "moduleOptionMenu",
        "modules",
    )
    for key in option_keys:
        if _normalize_meta_options(meta.get(key)):
            return False
    return True


def _load_create_bug_meta_with_retry(
    client: ZentaoClient,
    *,
    user_id: int,
    db: Session,
    product_id: int,
    execution_id: int,
) -> tuple[ZentaoClient, dict]:
    meta = client.get_create_bug_meta(product_id, execution_id) or {}
    if not (_meta_requires_login(meta) or _meta_is_effectively_empty(meta)):
        return client, meta

    invalidate_token(user_id, db)
    refreshed_client = _get_client(user_id, db)
    if refreshed_client is None:
        return client, meta

    refreshed_meta = refreshed_client.get_create_bug_meta(product_id, execution_id) or {}
    if _meta_requires_login(refreshed_meta) or _meta_is_effectively_empty(refreshed_meta):
        return refreshed_client, refreshed_meta or meta
    return refreshed_client, refreshed_meta


def _probe_create_access_with_retry(
    client: ZentaoClient,
    *,
    user_id: int,
    db: Session,
    product_id: int,
    execution_id: int,
) -> tuple[ZentaoClient, dict]:
    probe = client.probe_bug_create_access(product_id, execution_id)
    if str((probe or {}).get("reason") or "").strip().lower() != "login_required":
        return client, probe

    invalidate_token(user_id, db)
    refreshed_client = _get_client(user_id, db)
    if refreshed_client is None:
        return client, probe

    refreshed_probe = refreshed_client.probe_bug_create_access(product_id, execution_id)
    return refreshed_client, refreshed_probe or probe


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


_EXEC_PRODUCT_CACHE: dict[int, tuple[int, int]] = {}


def _local_product_for(db: Session, major_id, execution: int, project: int) -> int:
    """从已同步的 Bug 反查产品：同大版本 → 同执行 → 同项目，取出现最多的产品。"""
    from sqlalchemy import func

    for column, value in ((BugTracking.major_version_id, major_id),
                          (BugTracking.zentao_execution_id, str(execution) if execution else None),
                          (BugTracking.zentao_project_id, str(project) if project else None)):
        if not value:
            continue
        row = (db.query(BugTracking.zentao_product_id, func.count(BugTracking.id))
               .filter(column == value, BugTracking.zentao_product_id.isnot(None))
               .group_by(BugTracking.zentao_product_id)
               .order_by(func.count(BugTracking.id).desc()).first())
        if row and str(row[0]).isdigit():
            return int(row[0])
    return 0


def _infer_create_context(db: Session, client: ZentaoClient, major_version_id, product_id, project_id, execution_id):
    """大版本 → (产品, 项目, 执行)。优先本地数据，缺产品时才问禅道执行详情。"""
    product = int(product_id) if product_id else 0
    project = int(project_id) if project_id else 0
    execution = int(execution_id) if execution_id else 0
    major = None
    if major_version_id:
        major = db.query(Version).filter(Version.id == major_version_id,
                                         Version.version_type == VersionType.MAJOR).first()
    if major and not product_id:
        # 用户没主动选产品时，执行 / 项目按大版本的映射带出
        execution = execution or int(major.zentao_execution_id or 0)
        project = project or int(major.zentao_project_id or 0)
    if not product:
        product = _local_product_for(db, major.id if major else None, execution, project)
    if not product and execution:
        cached = _EXEC_PRODUCT_CACHE.get(execution)
        if cached:
            product, project = cached[0], project or cached[1]
    if not product and execution:
        # 本地无数据时才问禅道（IPD 5.6 的 v2 执行详情缺产品，会回落网页，较慢），结果进程内缓存
        try:
            ctx = client.get_execution_context(execution) or {}
            product = int((ctx.get("product_ids") or [0])[0] or 0)
            project = project or int(ctx.get("project_id") or 0)
            if product:
                _EXEC_PRODUCT_CACHE[execution] = (product, project)
        except Exception:  # noqa: BLE001
            logger.info("create-meta: execution context unavailable for %s", execution)
    return major, product, project, execution


def _suggest_opened_build(db: Session, form: dict, minor_version_id: Optional[int]) -> list[str]:
    """把工作台当前选中的小版本映射成表单里的影响版本。"""
    if not minor_version_id:
        return []
    minor = db.get(Version, int(minor_version_id))
    if not minor:
        return []
    items = ((form.get("fields") or {}).get("openedBuild") or {}).get("items") or []
    values = {str(i.get("value")) for i in items}
    if minor.zentao_build_id and str(minor.zentao_build_id) in values:
        return [str(minor.zentao_build_id)]
    wanted = clean_build_name(minor.version_no or "")
    for item in items:
        if wanted and clean_build_name(item.get("text") or "") == wanted:
            return [str(item.get("value"))]
    return []


@router.get("/bugs/create-meta")
def get_create_bug_meta(
    major_version_id: Optional[int] = None,
    product_id: Optional[int] = None,
    project_id: Optional[int] = None,
    execution_id: Optional[int] = None,
    minor_version_id: Optional[int] = None,
    fresh: bool = False,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """提 Bug 表单元数据：以禅道 IPD 5.6 建单页为准（字段、必填、选项一致）。

    读不到网页表单（无可解密的绑定密码等）时回落到旧的页面 JSON 元数据。
    """
    client = _get_client(current_user.id, db)
    if client is None or getattr(client, "web_login", None) is None:
        return _legacy_create_meta(major_version_id, product_id, project_id, execution_id, current_user, db,
                                   client=client)

    major, product, project, execution = _infer_create_context(
        db, client, major_version_id, product_id, project_id, execution_id)
    product = product or 15  # 与旧逻辑一致：测量大师为默认产品
    try:
        form = read_bug_create_form(client.web_login, product, project, execution, fresh=fresh)
    except BugFormAccessError as exc:
        reason = "access_denied" if exc.reason == "access_denied" else "login_required"
        return {
            "binding_status": "ok", "meta_scope": "form", "product_ids": [product],
            "selected_product_id": product, "selected_project_id": project or None,
            "selected_execution_id": execution or None, "form": None,
            "create_access": {"ok": False, "reason": reason,
                              "message": _create_access_message({"reason": reason}, product_id=product)},
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning("create-meta: form read failed, falling back to page JSON: %s", exc)
        return _legacy_create_meta(major_version_id, product_id, project_id, execution_id, current_user, db,
                                   client=client)

    fields = form.get("fields") or {}
    selected_project = int((fields.get("project") or {}).get("default") or project or 0) or None
    selected_execution = int((fields.get("execution") or {}).get("default") or execution or 0) or None
    return {
        "binding_status": "ok",
        "meta_scope": "form",
        "product_ids": [product],
        "selected_product_id": product,
        "selected_project_id": selected_project,
        "selected_execution_id": selected_execution,
        "execution_id": selected_execution,
        "major_version_id": major.id if major else None,
        "form": form,
        "suggested": {"openedBuild": _suggest_opened_build(db, form, minor_version_id)},
        "create_access": {"ok": True, "reason": "ok", "message": ""},
    }


def _legacy_create_meta(
    major_version_id: Optional[int],
    product_id: Optional[int],
    project_id: Optional[int],
    execution_id: Optional[int],
    current_user,
    db: Session,
    client: ZentaoClient | None = None,
):
    """
    Return metadata needed for the Create Bug form, including:
    - current product_ids
    - available executions for the mapped project
    - users / builds / modules / stories / bug types for the selected execution
    """
    client = client or _get_client(current_user.id, db)
    if client is None:
        return {
            "product_ids": [],
            "execution_id": None,
            "selected_execution_id": None,
            "executions": {},
            "users": {},
            "builds": {},
            "modules": {},
            "stories": {},
            "bug_types": {},
            "binding_status": "missing",
            "create_access": {
                "ok": False,
                "reason": "missing_binding",
                "message": _create_access_message({"reason": "missing_binding"}),
            },
        }

    requested_product_id = int(product_id) if product_id else None
    requested_project_id = int(project_id) if project_id else None
    requested_execution_id = int(execution_id) if execution_id else None
    inferred_execution_id: Optional[int] = requested_execution_id
    inferred_product_ids: list[int] = []
    inferred_project_id: Optional[int] = requested_project_id
    if major_version_id:
        major = db.query(Version).filter(
            Version.id == major_version_id,
            Version.version_type == VersionType.MAJOR,
        ).first()
        if major:
            if not inferred_execution_id and major.zentao_execution_id:
                inferred_execution_id = int(major.zentao_execution_id)
            if major.zentao_project_id:
                inferred_project_id = int(major.zentao_project_id)

        if inferred_execution_id:
            ctx = client.get_execution_context(inferred_execution_id)
            inferred_product_ids = ctx.get("product_ids") or []
            inferred_project_id = ctx.get("project_id") or inferred_project_id

    # If we have no product yet, try to infer from an existing synced bug
    if not inferred_product_ids and major_version_id:
        sample = db.query(BugTracking).filter(
            BugTracking.major_version_id == major_version_id,
            BugTracking.zentao_product_id.isnot(None),
        ).first()
        if sample and sample.zentao_product_id:
            try:
                inferred_product_ids = [int(sample.zentao_product_id)]
            except (TypeError, ValueError):
                pass

    anchor_product_id = requested_product_id or (inferred_product_ids[0] if inferred_product_ids else None) or 15
    client, anchor_meta = _load_create_bug_meta_with_retry(
        client,
        user_id=current_user.id,
        db=db,
        product_id=anchor_product_id,
        execution_id=requested_execution_id or inferred_execution_id or 0,
    )
    all_products = _normalize_meta_options(anchor_meta.get("products"))

    selected_product_key = None
    if requested_product_id and str(requested_product_id) in all_products:
        selected_product_key = str(requested_product_id)
    if not selected_product_key:
        selected_product_key = _find_option_by_label(all_products, "survey master")
    if not selected_product_key and inferred_product_ids:
        for pid in inferred_product_ids:
            if str(pid) in all_products:
                selected_product_key = str(pid)
                break
    if not selected_product_key and str(anchor_product_id) in all_products:
        selected_product_key = str(anchor_product_id)
    if not selected_product_key and all_products:
        selected_product_key = next(iter(all_products.keys()))

    selected_product_id = int(selected_product_key) if selected_product_key else None
    product_meta = anchor_meta
    if selected_product_id and selected_product_id != anchor_product_id:
        client, product_meta = _load_create_bug_meta_with_retry(
            client,
            user_id=current_user.id,
            db=db,
            product_id=selected_product_id,
            execution_id=requested_execution_id or inferred_execution_id or 0,
        )

    all_projects = _normalize_meta_options(product_meta.get("projects"))
    selected_project_key = None
    if requested_project_id and str(requested_project_id) in all_projects:
        selected_project_key = str(requested_project_id)
    if not selected_project_key and inferred_project_id and str(inferred_project_id) in all_projects:
        selected_project_key = str(inferred_project_id)
    if not selected_project_key:
        selected_project_key = _find_option_by_label(all_projects, "survey master")
    if not selected_project_key and len(all_projects) == 1:
        selected_project_key = next(iter(all_projects.keys()))
    if not selected_project_key and all_projects:
        selected_project_key = next(iter(all_projects.keys()))

    selected_project_id = int(selected_project_key) if selected_project_key else None
    executions: dict[str, str] = {}
    if selected_project_id:
        for row in client.list_project_executions(selected_project_id):
            exec_id = row.get("id")
            exec_name = str(row.get("name") or "").strip()
            if exec_id and exec_name:
                executions[str(exec_id)] = exec_name
    if not executions:
        executions = _normalize_meta_options(product_meta.get("executions"))

    selected_execution_key = None
    if requested_execution_id and str(requested_execution_id) in executions:
        selected_execution_key = str(requested_execution_id)
    if not selected_execution_key and inferred_execution_id and str(inferred_execution_id) in executions:
        selected_execution_key = str(inferred_execution_id)
    if not selected_execution_key and len(executions) == 1:
        selected_execution_key = next(iter(executions.keys()))

    selected_execution_id = int(selected_execution_key) if selected_execution_key else None
    field_meta = product_meta
    if selected_product_id and (selected_execution_id or 0) != (requested_execution_id or inferred_execution_id or 0):
        client, field_meta = _load_create_bug_meta_with_retry(
            client,
            user_id=current_user.id,
            db=db,
            product_id=selected_product_id,
            execution_id=selected_execution_id or 0,
        )
        field_meta = field_meta or product_meta
    elif selected_product_id and selected_product_id != anchor_product_id:
        client, field_meta = _load_create_bug_meta_with_retry(
            client,
            user_id=current_user.id,
            db=db,
            product_id=selected_product_id,
            execution_id=selected_execution_id or 0,
        )
        field_meta = field_meta or product_meta

    # Fetch user list / builds / modules from the selected create-bug meta
    users: dict[str, str] = {}
    builds: dict[str, str] = {}
    modules: dict[str, str] = {}
    stories: dict[str, str] = {}
    bug_types: dict[str, str] = {}
    meta_scope = "none"
    create_access = {"ok": None, "reason": "unavailable", "message": ""}
    if selected_product_id:
        if field_meta:
            meta_scope = str(field_meta.get("__meta_scope__") or "unknown")
            users_raw = field_meta.get("users") or {}
            for account, display in (users_raw.items() if isinstance(users_raw, dict) else []):
                if isinstance(display, str) and len(display) > 2 and display[1] == ":":
                    display = display[2:]
                users[account] = display
            builds = _normalize_meta_options(field_meta.get("builds"))
            modules = _normalize_meta_options(field_meta.get("moduleOptionMenu") or field_meta.get("modules") or field_meta.get("module"))
            stories = _normalize_meta_options(field_meta.get("stories") or field_meta.get("story"))
            bug_types = _normalize_meta_options(field_meta.get("typeList") or field_meta.get("type"))
            if selected_execution_id and builds:
                execution_build_ids = set(client.get_execution_build_ids(selected_execution_id))
                if execution_build_ids:
                    filtered_builds = {bid: name for bid, name in builds.items() if bid in execution_build_ids}
                    if filtered_builds:
                        builds = filtered_builds
        client, create_access = _probe_create_access_with_retry(
            client,
            user_id=current_user.id,
            db=db,
            product_id=selected_product_id,
            execution_id=selected_execution_id or 0,
        )
        create_access["message"] = _create_access_message(create_access, product_id=selected_product_id)

    return {
        "product_ids": [selected_product_id] if selected_product_id else [],
        "products": all_products,
        "projects": all_projects,
        "selected_product_id": selected_product_id,
        "selected_project_id": selected_project_id,
        "execution_id": selected_execution_id,
        "selected_execution_id": selected_execution_id,
        "executions": executions,
        "users": users,
        "builds": builds,
        "modules": modules,
        "stories": stories,
        "bug_types": bug_types,
        "meta_scope": meta_scope,
        "binding_status": "ok",
        "create_access": create_access,
    }


@router.post("/bugs")
def create_zentao_bug(
    payload: CreateBugPayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Create a new bug in Zentao, then write the result back to local BugTracking.
    """
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    body: dict = {
        "title": payload.title,
        "deadline": payload.deadline.isoformat(),
        "severity": payload.severity,
        "pri": payload.pri,
        "type": payload.bug_type,
    }
    body.update(_create_body_extras(payload))

    try:
        result = client.create_bug(payload.product_id, body)
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                result = client2.create_bug(payload.product_id, body)
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道创建Bug失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道创建Bug失败: {exc.message}")

    # Extract returned bug ID. Write responses vary by Zentao version:
    #   {"id":N, "title":..., ...}         — 18.x (bug object at root)
    #   {"bug":{"id":N, ...}}              — some forks
    #   {"data":{"id":N}} / {"data":{...}} — IPD forks
    #   {"bugID":N}                        — legacy-ajax style
    #   {"message":"success"}              — empty body, already normalized
    #   {"error":"..."}                    — validation failure w/ HTTP 200
    if not isinstance(result, dict) or not result:
        logger.warning("create_zentao_bug: empty response from Zentao")
        raise HTTPException(status_code=502, detail="禅道返回了空响应，Bug可能未创建成功")
    if result.get("error"):
        err_msg = str(result.get("error")).strip() or "未知错误"
        logger.warning("create_zentao_bug: Zentao returned error: %s", err_msg)
        raise HTTPException(status_code=502, detail=f"禅道创建Bug失败: {err_msg}")

    bug_data: dict = {}
    for candidate in (
        result.get("bug") if isinstance(result.get("bug"), dict) else None,
        result.get("data") if isinstance(result.get("data"), dict) else None,
        result,
    ):
        if isinstance(candidate, dict) and (candidate.get("id") or candidate.get("bugID")):
            bug_data = candidate
            break

    binding = db.query(UserZentaoBinding).filter(UserZentaoBinding.user_id == current_user.id).first()
    zentao_bug_id = str(bug_data.get("id") or bug_data.get("bugID") or "").strip()
    if not zentao_bug_id:
        create_probe = client.probe_bug_create_access(payload.product_id, payload.execution_id or 0)
        create_message = _create_access_message(create_probe, binding=binding, product_id=payload.product_id)
        logger.warning("create_zentao_bug: cannot extract bug id from response: %s", result)
        raw_preview = json.dumps(result, ensure_ascii=False)[:300]
        raise HTTPException(status_code=502, detail=f"{create_message} 响应: {raw_preview}")

    # Get the Zentao base URL from the user's binding
    base_url = (binding.base_url or "").rstrip("/") if binding else ""

    # 发现版本优先按影响版本对应的本地小版本，取不到再用工作台当前选中的
    found_minor_id = payload.found_minor_version_id
    build_ids = [int(b) for b in payload.opened_build if str(b).isdigit()]
    if build_ids:
        minor_q = db.query(Version.id).filter(Version.version_type == VersionType.MINOR,
                                              Version.zentao_build_id.in_(build_ids))
        if payload.major_version_id:
            minor_q = minor_q.filter(Version.parent_id == payload.major_version_id)
        matched = minor_q.order_by(Version.id.desc()).first()
        if matched:
            found_minor_id = matched[0]

    # Write back to local BugTracking
    bug_id_str = f"b#{zentao_bug_id}"
    local_row = BugTracking(
        major_version_id=payload.major_version_id,
        requirement_id=payload.requirement_id,
        source_type=BugSourceType.MANUAL,
        bug_id=bug_id_str,
        found_minor_version_id=found_minor_id,
        created_by_id=current_user.id,
        zentao_bug_id=zentao_bug_id,
        zentao_bug_title=payload.title,
        zentao_bug_url=f"{base_url}/bug-view-{zentao_bug_id}.html" if base_url else None,
        zentao_product_id=str(payload.product_id),
        zentao_project_id=str(payload.project_id) if payload.project_id else None,
        zentao_execution_id=str(payload.execution_id) if payload.execution_id else None,
        zentao_opened_build_ids=json.dumps(payload.opened_build or [], ensure_ascii=False),
        zentao_opened_by_account=(binding.zentao_account if binding and binding.zentao_account else None),
        zentao_opened_by_name=(current_user.display_name or current_user.username or (binding.zentao_account if binding else None)),
        zentao_creator_name=(current_user.display_name or current_user.username or (binding.zentao_account if binding else None)),
        zentao_live_status="active",
        zentao_assigned_to_account=(result.get('verified_fields', {}).get('assignedTo')
                                   if 'assignedTo' in result.get('verified_fields', {}) else payload.assigned_to) or None,
        zentao_assigned_to_name=(result.get('verified_fields', {}).get('assignedTo')
                                if 'assignedTo' in result.get('verified_fields', {}) else payload.assigned_to) or None,
        zentao_sync_status="synced",
        zentao_sync_message=result.get('compat_warning') or "通过测试管理系统创建",
        last_zentao_synced_at=local_now(),
        last_zentao_checked_at=local_now(),
    )
    db.add(local_row)
    try:
        db.commit()
        db.refresh(local_row)
    except Exception as e:
        db.rollback()
        logger.warning("create_zentao_bug: local write failed: %s", e)

    audit(db, action="zentao_bug.create", target_type="bug", actor_id=current_user.id,
          target_id=zentao_bug_id, detail=f"title={payload.title}")
    return {
        "message": result.get('compat_warning') or "禅道Bug创建成功",
        "warning": result.get('compat_warning'),
        "zentao_bug_id": zentao_bug_id,
        "zentao_bug_url": local_row.zentao_bug_url,
        "local_id": local_row.id if local_row.id else None,
        "bug_id": bug_id_str,
    }


_ATTACH_MAX_BYTES = 100 * 1024 * 1024
_ATTACH_MAX_COUNT = 20


@router.post("/bugs/{zt_id}/files")
async def upload_bug_attachments(
    zt_id: int,
    files: list[UploadFile] = File(...),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """新建 Bug 后补传附件：逐个走 v2 POST /files（objectType=bug）。

    Bug 已经创建，单个附件失败只报告该附件，不回滚、不重试已成功的。
    """
    from app.services.zentao_bug_form import DEFAULT_DANGER_TYPES

    if zt_id <= 0:
        raise HTTPException(status_code=400, detail="Bug 编号无效")
    if not files:
        raise HTTPException(status_code=400, detail="未选择附件")
    if len(files) > _ATTACH_MAX_COUNT:
        raise HTTPException(status_code=400, detail=f"一次最多上传 {_ATTACH_MAX_COUNT} 个附件")
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")
    danger = {f".{ext}" for ext in DEFAULT_DANGER_TYPES.split(",") if ext}
    results = []
    for upload in files:
        name = Path(upload.filename or "file").name[:200] or "file"
        if Path(name).suffix.lower() in danger:
            results.append({"name": name, "ok": False, "error": "禅道不允许上传该类型文件"})
            continue
        data = await upload.read()
        if not data:
            results.append({"name": name, "ok": False, "error": "文件为空"})
            continue
        if len(data) > _ATTACH_MAX_BYTES:
            results.append({"name": name, "ok": False, "error": "超过 100MB"})
            continue
        content_type = upload.content_type or mimetypes.guess_type(name)[0] or "application/octet-stream"
        try:
            try:
                info = client.upload_file(data, name, content_type, object_type="bug", object_id=zt_id)
            except ZentaoAPIError as exc:
                if exc.status_code != 401:
                    raise
                invalidate_token(current_user.id, db)
                client = _get_client(current_user.id, db)
                if client is None:
                    raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
                info = client.upload_file(data, name, content_type, object_type="bug", object_id=zt_id)
            results.append({"name": name, "ok": True, "file_id": info.get("id"), "size": len(data)})
        except ZentaoAPIError as exc:
            results.append({"name": name, "ok": False, "error": exc.message,
                            "outcome_unknown": bool(getattr(exc, "outcome_unknown", False))})
    ok = sum(1 for r in results if r["ok"])
    audit(db, action="zentao_bug.upload_attachments", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail=f"ok={ok}, total={len(results)}")
    return {"uploaded": ok, "total": len(results), "results": results}


def _title_bigrams(text: str) -> set[str]:
    text = re.sub(r"[\s\W_]+", "", str(text or "").lower())
    return {text[i:i + 2] for i in range(len(text) - 1)} if len(text) > 1 else {text} if text else set()


@router.get("/bugs/similar")
def find_similar_bugs(
    title: str,
    major_version_id: Optional[int] = None,
    product_id: Optional[int] = None,
    limit: int = 6,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """提单查重：在本地已同步的 Bug 里找标题相近的（不访问禅道）。"""
    from difflib import SequenceMatcher

    target = str(title or "").strip()
    if len(re.sub(r"\s+", "", target)) < 4:
        return {"items": []}
    query = db.query(BugTracking.id, BugTracking.zentao_bug_id, BugTracking.zentao_bug_title,
                     BugTracking.zentao_live_status, BugTracking.zentao_assigned_to_name,
                     BugTracking.zentao_bug_url, BugTracking.major_version_id).filter(
        BugTracking.zentao_bug_id.isnot(None), BugTracking.zentao_bug_title.isnot(None))
    if major_version_id:
        query = query.filter(BugTracking.major_version_id == major_version_id)
    elif product_id:
        query = query.filter(BugTracking.zentao_product_id == str(product_id))
    else:
        return {"items": []}
    target_grams = _title_bigrams(target)
    target_norm = re.sub(r"\s+", "", target.lower())
    scored = []
    seen: set[str] = set()
    for row in query.order_by(BugTracking.id.desc()).limit(4000):
        zt = str(row.zentao_bug_id or "")
        if not zt or zt in seen:
            continue
        seen.add(zt)
        grams = _title_bigrams(row.zentao_bug_title)
        if not grams or not (grams & target_grams):
            continue
        jaccard = len(grams & target_grams) / len(grams | target_grams)
        ratio = SequenceMatcher(None, target_norm, re.sub(r"\s+", "", str(row.zentao_bug_title).lower())).ratio()
        score = max(jaccard, ratio)
        if score >= 0.45:
            scored.append((score, row))
    scored.sort(key=lambda x: x[0], reverse=True)
    return {"items": [{
        "zentao_bug_id": row.zentao_bug_id, "title": row.zentao_bug_title, "score": round(score, 2),
        "status": row.zentao_live_status or "", "assigned_to": row.zentao_assigned_to_name or "",
        "url": row.zentao_bug_url or "",
    } for score, row in scored[:max(1, min(int(limit), 20))]]}


@router.get("/bugs/create-cases")
def search_bug_source_cases(
    product_id: int,
    q: str = "",
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """「来源用例」搜索：查本地用例镜像（禅道表单同样是按关键字远程搜索）。"""
    from app.models.zentao_testcase_mirror import ZentaoTestCaseMirror

    query = db.query(ZentaoTestCaseMirror.zentao_case_numeric_id, ZentaoTestCaseMirror.title,
                     ZentaoTestCaseMirror.zentao_module_name).filter(
        ZentaoTestCaseMirror.zentao_product_id == int(product_id))
    if hasattr(ZentaoTestCaseMirror, "deleted"):
        query = query.filter(ZentaoTestCaseMirror.deleted.is_(False))
    keyword = str(q or "").strip()
    if keyword:
        if keyword.isdigit():
            query = query.filter(ZentaoTestCaseMirror.zentao_case_numeric_id == int(keyword))
        else:
            query = query.filter(ZentaoTestCaseMirror.title.ilike(f"%{keyword}%"))
    rows = query.order_by(ZentaoTestCaseMirror.zentao_case_numeric_id.desc()).limit(50).all()
    return {"items": [{"value": str(r[0]), "text": f"{r[0]}:{r[1] or ''}", "hint": r[2] or ""} for r in rows]}


def _mark_local_bug_deleted(db: Session, zt_id: int, message: str = "禅道已删除（预览核对）") -> None:
    """把本地对应的 Bug 记录标记为禅道已删除（不物理删除，保留历史验证数据）。"""
    try:
        rows = (db.query(BugTracking)
                .filter(BugTracking.zentao_bug_id == str(zt_id), BugTracking.zentao_deleted.isnot(True))
                .all())
        for row in rows:
            row.zentao_deleted = True
            row.zentao_sync_message = message
            row.updated_at = local_now()
        if rows:
            db.commit()
    except Exception as e:  # noqa: BLE001 — 标记失败不影响主流程
        logger.warning("mark local bug %s deleted failed: %s", zt_id, e)
        db.rollback()


@router.get("/bugs/{zt_id}/preview")
def get_bug_preview(
    zt_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    binding = db.query(UserZentaoBinding).filter(UserZentaoBinding.user_id == current_user.id).first()
    base_url = (binding.base_url or "").rstrip("/") if binding else ""

    # get_bug_with_fallback 内部已处理 v1 异常（PHP Fatal Error / 仅返回 BOM 的
    # 空响应 / 非 JSON 等）→ 回退页面 JSON（bug-view-{id}.json，带完整 bug +
    # actions + users）。只有 401 会抛出，交由这里刷新 token 后重试。
    raw = None
    try:
        raw = client.get_bug_with_fallback(zt_id)
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client = _get_client(current_user.id, db)
            if client is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                raw = client.get_bug_with_fallback(zt_id)
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道获取Bug详情失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道获取Bug详情失败: {exc.message}")

    if not raw:
        raise HTTPException(status_code=502, detail="禅道 Bug 详情获取失败（v1 API 异常，页面接口也无数据）")

    preview = normalize_bug_detail(raw, base_url=base_url)
    if not preview:
        raise HTTPException(status_code=502, detail="禅道 Bug 详情解析失败")

    if preview.get("deleted"):
        _mark_local_bug_deleted(db, zt_id)

    fill_with_client(preview, raw.get("bug") or raw, "bug", client, db)

    # 发现 / 解决版本常只给构建编号（如 5432），翻译成构建版本名；原编号另存供悬停提示
    opened_ref = preview.get("opened_build") or ""
    resolved_ref = preview.get("resolved_build") or ""
    preview["opened_build_ref"] = opened_ref
    preview["resolved_build_ref"] = resolved_ref
    if opened_ref or resolved_ref:
        try:
            preview["opened_build"], preview["resolved_build"] = resolve_build_labels(db, client, [opened_ref, resolved_ref])
        except Exception as exc:  # noqa: BLE001 — 名称解析失败时保留编号，不影响预览
            logger.warning("bug preview build name resolve failed bug=%s err=%s", zt_id, exc)

    # steps / 附件里的禅道文件地址换成本系统代理路径（actions 的备注已在归一化时处理）
    preview["steps"] = rewrite_file_urls(preview.get("steps"))

    # 附件：直接用 file_id 构建代理 URL，比正则解析 URL 更可靠
    for f in preview.get("files") or []:
        fid = f.get("file_id")
        if fid:
            f["url"] = f"/zentao/files/{fid}"
        elif f.get("url"):
            f["url"] = rewrite_file_urls(f["url"])

    return preview


@router.get("/files/{file_id}")
def proxy_zentao_file(
    file_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Proxy the retained authenticated file resource; REST v1 is never used."""
    if file_id <= 0:
        raise HTTPException(status_code=400, detail="附件编号无效")
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="未配置可用的禅道绑定")
    try:
        try:
            resp = client.get_file(file_id)
        except ZentaoAPIError as exc:
            if exc.status_code != 401:
                raise
            invalidate_token(current_user.id, db)
            refreshed = _get_client(current_user.id, db)
            if refreshed is None:
                raise HTTPException(status_code=400, detail="禅道认证刷新失败")
            resp = refreshed.get_file(file_id)
        content_type = resp.headers.get("content-type", "application/octet-stream")
        # 禅道附件按 ID 不可变：允许浏览器私有缓存，重复打开预览不再经后端回源禅道
        return Response(content=resp.content, media_type=content_type,
                        headers={"Cache-Control": "private, max-age=604800, immutable"})
    except HTTPException:
        raise
    except ZentaoAPIError as exc:
        raise HTTPException(status_code=exc.status_code if exc.status_code in (401, 403, 404) else 502,
                            detail=exc.message)


# Directory used to persist inline images when the user's Zentao rejects our
# upload (extension whitelist, API mismatch, etc.). We fall back to serving
# them from OmniQA itself via the public route below, and the bug's steps
# HTML references the full URL so Zentao's viewer can still render them.
_INLINE_IMAGES_ROOT = Path(__file__).resolve().parents[3] / "uploads" / "inline_images"


def _save_local_inline_image(data: bytes, extension: str) -> Path:
    today = datetime.now().strftime("%Y%m%d")
    target_dir = _INLINE_IMAGES_ROOT / today
    target_dir.mkdir(parents=True, exist_ok=True)
    uid = uuid.uuid4().hex
    ext = (extension or "png").lstrip(".").lower() or "png"
    path = target_dir / f"{uid}.{ext}"
    path.write_bytes(data)
    return path


def _public_url_for(request: Request, relative_path: str) -> str:
    base = str(request.base_url).rstrip("/")
    return f"{base}{relative_path}"


@router.get("/inline-images/{date_dir}/{filename}", include_in_schema=False)
def serve_inline_image(date_dir: str, filename: str):
    """
    Publicly serve a locally-stored inline bug image.

    The images are referenced by absolute URL inside bug descriptions so
    Zentao's viewer (which cannot authenticate to OmniQA) can load them.
    Paths are constrained to the inline_images directory.
    """
    if not re.fullmatch(r"\d{8}", date_dir):
        raise HTTPException(status_code=404, detail="not found")
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-zA-Z0-9]{1,8}", filename):
        raise HTTPException(status_code=404, detail="not found")
    path = _INLINE_IMAGES_ROOT / date_dir / filename
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="not found")
    media_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return FileResponse(str(path), media_type=media_type)


@router.post("/bugs/upload-inline-image")
async def upload_inline_bug_image(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Upload a pasted/attached inline image for a bug's reproduce-steps
    editor. We try uploading to Zentao first so the file is hosted there;
    if Zentao rejects the upload (extension whitelist, version mismatch),
    we transparently fall back to saving the image in OmniQA's local
    `uploads/inline_images/` directory and returning an absolute OmniQA
    URL. Either way the caller gets a usable `zentao_url` and `proxy_url`.
    """
    if not file or not file.filename:
        raise HTTPException(status_code=400, detail="未提供图片文件")
    content_type = (file.content_type or "").lower()
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="仅支持上传图片文件")

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="图片内容为空")
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="图片过大（最大 10MB）")

    ext_from_mime = content_type.split("/")[-1].split(";")[0].strip() if content_type.startswith("image/") else ""
    if ext_from_mime == "jpeg":
        ext_from_mime = "jpg"
    derived_ext = ext_from_mime or (file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else "png")

    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    info: dict | None = None
    upload_error: Optional[str] = None
    try:
        info = client.upload_file(
            file_bytes=data,
            filename=file.filename,
            content_type=content_type or "application/octet-stream",
            object_type="bug",
            object_id=0,
        )
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is not None:
                try:
                    info = client2.upload_file(
                        file_bytes=data,
                        filename=file.filename,
                        content_type=content_type or "application/octet-stream",
                        object_type="bug",
                        object_id=0,
                    )
                except ZentaoAPIError as exc2:
                    upload_error = exc2.message
            else:
                upload_error = "token 刷新失败"
        else:
            upload_error = exc.message

    if info and info.get("id"):
        binding = db.query(UserZentaoBinding).filter(UserZentaoBinding.user_id == current_user.id).first()
        base_url = (binding.base_url or "").rstrip("/") if binding else ""
        file_id = int(info.get("id"))
        extension = str(info.get("extension") or "").lstrip(".").lower() or derived_ext
        zentao_url = urljoin(base_url + '/', str(info.get("url") or "")) if info.get('url') else ''
        if not zentao_url or urlsplit(zentao_url).scheme not in {'http', 'https'}:
            zentao_url = f"{base_url}/file-read-{file_id}.{extension}" if base_url else ""
        audit(db, action="zentao_bug.upload_inline_image", target_type="bug",
              actor_id=current_user.id, target_id=str(file_id),
              detail=f"filename={file.filename}, size={len(data)}, storage=zentao")
        return {
            "file_id": file_id,
            "extension": extension,
            "proxy_url": f"/zentao/files/{file_id}",
            "zentao_url": zentao_url,
            "title": info.get("title") or file.filename,
            "storage": "zentao",
        }

    # Fallback: Zentao rejected the upload. Persist locally and expose via
    # an absolute OmniQA URL so the image is still viewable from the Bug
    # in Zentao (Zentao's viewer just <img src="..."> loads it).
    logger.warning(
        "upload_inline_bug_image: Zentao upload failed, falling back to local storage: %s",
        upload_error,
    )
    path = _save_local_inline_image(data, derived_ext)
    relative_path = f"/zentao/inline-images/{path.parent.name}/{path.name}"
    absolute_url = _public_url_for(request, relative_path)
    audit(db, action="zentao_bug.upload_inline_image", target_type="bug",
          actor_id=current_user.id, target_id=path.name,
          detail=f"filename={file.filename}, size={len(data)}, storage=local, zentao_err={upload_error}")
    return {
        "file_id": 0,
        "extension": derived_ext,
        "proxy_url": absolute_url,
        "zentao_url": absolute_url,
        "title": file.filename,
        "storage": "local",
        "zentao_error": upload_error or "",
    }


# ── 激活 / 指派弹窗的候选数据（指派人 + 影响版本） ───────────────────────────────
# 以前每次打开弹窗都串行请求两次禅道（动作页 JSON → 执行构建列表），且不缓存。现在：
# 1. 用本地记录的 Bug 所属执行提前并行拉构建列表（与页面请求同时发出）；
# 2. 执行构建列表缓存 10 分钟、单个 Bug 的候选数据缓存 2 分钟（前端悬停按钮时预取即可命中）；
# 3. 写操作（激活 / 指派 / 关闭）前清掉该 Bug 的缓存；写后校验用 fresh=1 绕过缓存。
_META_TTL_SECONDS = 120
_EXEC_BUILDS_TTL_SECONDS = 600
_META_CACHE: dict[tuple[int, int, str], tuple[float, dict]] = {}
_EXEC_BUILDS_CACHE: dict[tuple[int, int], tuple[float, list[str]]] = {}
_META_LOCK = threading.Lock()
_META_POOL = ThreadPoolExecutor(max_workers=6, thread_name_prefix="zt-bug-meta")


def _forget_bug_meta(zt_id: int) -> None:
    with _META_LOCK:
        for key in [k for k in _META_CACHE if k[1] == int(zt_id)]:
            _META_CACHE.pop(key, None)


def _cached_execution_build_ids(client: ZentaoClient, user_id: int, execution_id: int) -> list[str]:
    key = (int(user_id), int(execution_id))
    now = time.monotonic()
    with _META_LOCK:
        hit = _EXEC_BUILDS_CACHE.get(key)
        if hit and now - hit[0] < _EXEC_BUILDS_TTL_SECONDS:
            return hit[1]
    ids = list(client.get_execution_build_ids(execution_id))
    with _META_LOCK:
        if len(_EXEC_BUILDS_CACHE) > 500:
            _EXEC_BUILDS_CACHE.clear()
        _EXEC_BUILDS_CACHE[key] = (time.monotonic(), ids)
    return ids


def _local_execution_hint(db: Session, zt_id: int) -> Optional[int]:
    row = (
        db.query(BugTracking.zentao_execution_id)
        .filter(BugTracking.zentao_bug_id == str(zt_id), BugTracking.zentao_execution_id.isnot(None))
        .first()
    )
    try:
        return int(row[0]) if row and str(row[0]).strip() else None
    except (TypeError, ValueError):
        return None


def _account_of(value) -> str:
    if isinstance(value, dict):
        return str(value.get("account") or value.get("realname") or "")
    return str(value or "")


def _build_id_list(value) -> list[str]:
    if isinstance(value, dict):
        return [str(k) for k in value.keys() if str(k).strip()]
    if isinstance(value, list):
        return [str(v.get("id") if isinstance(v, dict) else v) for v in value if v]
    return [part.strip() for part in str(value or "").split(",") if part.strip()]


@router.get("/bugs/{zt_id}/action-meta")
def get_bug_action_meta(
    zt_id: int,
    action: str = "activate",
    fresh: bool = False,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Return users + builds metadata from the Zentao page JSON for a given
    bug action page (activate / resolve / view / close).

    The `users` dict has the form {"account": "display_name"} and is suitable
    for building a searchable assignee dropdown. `build_list` carries the
    same builds newest-first (a JS object would reorder numeric keys).
    """
    cache_key = (int(current_user.id), int(zt_id), str(action))
    if not fresh:
        with _META_LOCK:
            hit = _META_CACHE.get(cache_key)
        if hit and time.monotonic() - hit[0] < _META_TTL_SECONDS:
            return {**hit[1], "cached": True}

    client = _get_client(current_user.id, db)
    if client is None:
        return {"users": {}, "builds": {}, "build_list": []}

    # 用本地记录的所属执行先把构建列表请求发出去，和页面请求并行
    hint_exec = _local_execution_hint(db, zt_id)
    hint_future = (
        _META_POOL.submit(_cached_execution_build_ids, client, current_user.id, hint_exec) if hint_exec else None
    )

    meta = client.get_bug_action_meta(zt_id, action)
    if meta is None:
        # Try fallback pages
        for fallback in ("view", "activate", "resolve"):
            if fallback == action:
                continue
            meta = client.get_bug_action_meta(zt_id, fallback)
            if meta:
                break

    if meta is None:
        return {"users": {}, "builds": {}, "build_list": []}

    users_raw = meta.get("users") or {}
    builds_raw = meta.get("builds") or {}
    bug_raw = meta.get("bug") or {}

    # Normalize users: strip leading "X:" prefix from display names (activate page quirk)
    users: dict[str, str] = {}
    for account, display in users_raw.items():
        if not account:
            continue
        if isinstance(display, str) and len(display) > 2 and display[1] == ":":
            display = display[2:]
        users[account] = display

    # Normalize builds: Zentao returns dict or list; convert to {build_id_str: name}
    builds: dict[str, str] = {}
    if isinstance(builds_raw, dict):
        for bid, bval in builds_raw.items():
            name = bval if isinstance(bval, str) else (bval.get("name") or str(bid))
            builds[str(bid)] = name
    elif isinstance(builds_raw, list):
        for b in builds_raw:
            if isinstance(b, dict):
                builds[str(b.get("id", ""))] = b.get("name") or str(b.get("id", ""))

    current_assigned = ""
    resolved_by = ""
    opened_builds: list[str] = []
    title = ""
    bug_execution_id: Optional[int] = None
    bug_project_id: Optional[int] = None
    if isinstance(bug_raw, dict):
        project_raw = bug_raw.get("project")
        bug_project_id = _positive_id(project_raw.get("id") if isinstance(project_raw, dict) else project_raw)
        current_assigned = _account_of(bug_raw.get("assignedTo"))
        resolved_by = _account_of(bug_raw.get("resolvedBy"))
        opened_builds = _build_id_list(bug_raw.get("openedBuild"))
        title = str(bug_raw.get("title") or "")
        execution_raw = bug_raw.get("execution")
        if isinstance(execution_raw, dict):
            try:
                bug_execution_id = int(execution_raw.get("id")) if execution_raw.get("id") else None
            except (TypeError, ValueError):
                bug_execution_id = None
        elif execution_raw:
            try:
                bug_execution_id = int(execution_raw)
            except (TypeError, ValueError):
                bug_execution_id = None

    # Only show builds that belong to the bug's own execution. Fall back to
    # the full list if the execution has no bound builds (older Zentao
    # instances, or freshly created executions) so the user is never
    # stuck with an empty dropdown.
    if bug_execution_id and builds:
        try:
            if hint_future is not None and bug_execution_id == hint_exec:
                execution_build_ids = set(hint_future.result(timeout=20))
            else:
                execution_build_ids = set(_cached_execution_build_ids(client, current_user.id, bug_execution_id))
        except Exception as exc:  # noqa: BLE001 — 取不到执行构建时退回全量列表
            logger.info("action-meta execution builds unavailable bug=%s err=%s", zt_id, exc)
            execution_build_ids = set()
        if execution_build_ids:
            filtered = {bid: name for bid, name in builds.items() if bid in execution_build_ids}
            if filtered:
                builds = filtered

    # 新构建在前；名称去掉 "(64-bit)" 架构后缀，与平台版本号同格式。trunk（主干）放最后
    def _order(item):
        bid = item[0]
        return (0, -int(bid)) if bid.isdecimal() else (1, 0)

    build_list = [
        {"id": bid, "name": "主干" if bid == "trunk" else (clean_build_name(name) or bid)}
        for bid, name in sorted(builds.items(), key=_order)
        if bid
    ]

    result = {
        "users": users,
        "builds": builds,
        "build_list": build_list,
        "current_assigned": current_assigned,
        "resolved_by": resolved_by if resolved_by in users else "",
        "opened_builds": opened_builds,
        "title": title,
        "execution_id": bug_execution_id,
        "project_id": bug_project_id,
    }
    with _META_LOCK:
        if len(_META_CACHE) > 1000:
            _META_CACHE.clear()
        _META_CACHE[cache_key] = (time.monotonic(), result)
    return result


# ── 激活弹窗「先选执行、再选小版本」：执行列表 + 任一执行的构建列表（各缓存 10 分钟） ──
_EXEC_STATUS_LABELS = {"wait": "未开始", "doing": "进行中", "suspended": "已挂起", "closed": "已关闭"}
_PROJECT_EXECS_CACHE: dict[tuple[int, int], tuple[float, list[dict]]] = {}
_EXEC_BUILD_ROWS_CACHE: dict[tuple[int, int], tuple[float, list[dict]]] = {}


def _cache_get(cache: dict, key):
    with _META_LOCK:
        hit = cache.get(key)
    if hit and time.monotonic() - hit[0] < _EXEC_BUILDS_TTL_SECONDS:
        return hit[1]
    return None


def _cache_put(cache: dict, key, value) -> None:
    with _META_LOCK:
        if len(cache) > 500:
            cache.clear()
        cache[key] = (time.monotonic(), value)


def _build_option_order(item: dict):
    bid = str(item.get("id") or "")
    return (0, -int(bid)) if bid.isdecimal() else (1, 0)


@router.get("/bugs/{zt_id}/activate-executions")
def list_bug_activate_executions(
    zt_id: int,
    project_id: Optional[int] = None,
    execution_id: Optional[int] = None,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """激活弹窗的「执行」候选：Bug 所属项目下的全部执行，未关闭的在前、新执行在前。"""
    client = _get_client(current_user.id, db)
    if client is None:
        return {"project_id": project_id, "executions": []}
    exec_id = _positive_id(execution_id) or _local_execution_hint(db, zt_id)
    pid = _positive_id(project_id)
    if not pid and exec_id:
        try:
            pid = _positive_id(client.get_execution_context(exec_id).get("project_id"))
        except Exception as exc:  # noqa: BLE001 — 取不到项目时只返回所属执行
            logger.info("activate-executions project unavailable bug=%s err=%s", zt_id, exc)
    rows: list[dict] = []
    if pid:
        key = (int(current_user.id), pid)
        rows = _cache_get(_PROJECT_EXECS_CACHE, key)
        if rows is None:
            try:
                raw = client.list_project_executions(pid) or []
            except Exception as exc:  # noqa: BLE001
                logger.info("activate-executions list failed project=%s err=%s", pid, exc)
                raw = None
            rows = []
            for row in raw or []:
                rid = _positive_id(row.get("id"))
                name = str(row.get("name") or "").strip()
                if rid and name:
                    status = str(row.get("status") or "").strip().lower()
                    rows.append({"id": rid, "name": name, "status": status,
                                 "status_label": _EXEC_STATUS_LABELS.get(status, "")})
            if raw is not None:
                _cache_put(_PROJECT_EXECS_CACHE, key, rows)
    rows = sorted(rows, key=lambda r: (r["status"] == "closed", -r["id"]))
    if exec_id and not any(r["id"] == exec_id for r in rows):
        rows.insert(0, {"id": exec_id, "name": f"执行 #{exec_id}", "status": "", "status_label": ""})
    return {"project_id": pid, "executions": rows}


@router.get("/executions/{execution_id}/build-options")
def list_execution_build_options(
    execution_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """某个执行下的构建（小版本），新构建在前、名称去掉架构后缀；供激活时改选其他执行的版本。"""
    client = _get_client(current_user.id, db)
    if client is None:
        return {"execution_id": execution_id, "build_list": []}
    key = (int(current_user.id), int(execution_id))
    builds = _cache_get(_EXEC_BUILD_ROWS_CACHE, key)
    if builds is None:
        try:
            raw = client.list_execution_builds(execution_id) or []
        except ZentaoAPIError as exc:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"读取执行构建失败: {exc.message}")
        builds = []
        for row in raw:
            bid = str(row.get("id") or "").strip()
            if not bid:
                continue
            name = str(row.get("name") or "").strip()
            builds.append({"id": bid, "name": "主干" if bid == "trunk" else (clean_build_name(name) or bid)})
        builds = sorted({b["id"]: b for b in builds}.values(), key=_build_option_order)
        _cache_put(_EXEC_BUILD_ROWS_CACHE, key, builds)
    return {"execution_id": execution_id, "build_list": builds}


@router.put("/bugs/{zt_id}")
def edit_zentao_bug(
    zt_id: int,
    payload: EditBugPayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Edit a Zentao bug (currently: title only).

    Also syncs the updated title back to the local BugTracking row.
    """
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    try:
        client.update_bug(zt_id, {"title": payload.title})
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                client2.update_bug(zt_id, {"title": payload.title})
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code, detail=f"禅道更新失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道更新失败: {exc.message}")

    # Write back to local BugTracking rows matching this zentao_bug_id
    _sync_local_title(db, str(zt_id), payload.title)
    audit(db, action="zentao_bug.edit", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail=f"title={payload.title}")
    return {"message": "禅道 Bug 标题已更新"}


def _edit_login(db: Session, user_id: int):
    login = get_user_zentao_web_login(user_id, db)
    if login is None:
        raise HTTPException(400, "请先绑定本人禅道账号或重新保存禅道登录凭据")
    release_read_transaction(db)  # 禅道读写可能要几十秒，期间不占数据库连接
    return login


def _bug_option(db: Session, zt_id: str) -> dict:
    title = db.query(BugTracking.zentao_bug_title).filter(BugTracking.zentao_bug_id == zt_id).scalar()
    return {"value": zt_id, "text": f"{zt_id}:{title}" if title else f"#{zt_id}"}


@router.get("/bugs/{zt_id}/edit-form")
def get_bug_edit_form(zt_id: int, current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    """禅道「编辑 Bug」页面的当前值、选项和必填项；每次打开都实时读取。"""
    login = _edit_login(db, current_user.id)
    try:
        data = form_for_client(read_bug_edit_form(login, zt_id))
    except BugEditError as exc:
        # 403 会被前端统一换成「无权限执行此操作」，这里要让用户看到是禅道权限
        raise HTTPException(422 if exc.status == 403 else exc.status, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — 只读，连不上时提示重试
        logger.warning("bug edit form unavailable #%s: %s", zt_id, exc)
        raise HTTPException(502, "读取禅道编辑页失败，请稍后重试") from exc
    # 这两个字段的选项在禅道是远程搜索，先补上当前值的标题
    values = data["values"]
    if values.get("case") and "case" in data["fields"]:
        found = search_bug_source_cases(int(values.get("product") or 0), values["case"], current_user, db)["items"]
        data["fields"]["case"]["items"] = found or [{"value": values["case"], "text": f"#{values['case']}"}]
    if values.get("duplicateBug") and "duplicateBug" in data["fields"]:
        data["fields"]["duplicateBug"]["items"] = [_bug_option(db, values["duplicateBug"])]
    return data


@router.get("/bugs/search-options")
def search_bug_options(product_id: int, q: str = "", exclude: int = 0,
                       current_user=Depends(get_current_user), db: Session = Depends(get_db)):
    """「重复 Bug」选择器：在本地已同步的 Bug 里按编号或标题搜索。"""
    query = db.query(BugTracking.zentao_bug_id, BugTracking.zentao_bug_title).filter(
        BugTracking.zentao_product_id == str(product_id), BugTracking.zentao_bug_id.isnot(None),
        BugTracking.zentao_bug_id != str(exclude), BugTracking.zentao_deleted.isnot(True))
    keyword = q.strip().removeprefix("#")
    if keyword.isdigit():
        query = query.filter(BugTracking.zentao_bug_id.like(f"{keyword}%"))
    elif keyword:
        query = query.filter(BugTracking.zentao_bug_title.ilike(f"%{keyword}%"))
    rows = query.order_by(BugTracking.id.desc()).limit(50).all()
    return {"items": [{"value": r[0], "text": f"{r[0]}:{r[1] or ''}"} for r in rows]}


@router.post("/bugs/{zt_id}/edit")
def save_bug_edit(
    zt_id: int,
    payload: str = Form(...),
    files: list[UploadFile] = File(default=[]),
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """保存「修改 Bug」：以本人禅道账号提交，保存后回读禅道并更新本地记录。"""
    try:
        form = EditBugForm.model_validate_json(payload)
    except ValidationError as exc:
        raise HTTPException(422, "提交的内容格式不正确，请刷新页面后重试") from exc
    comment = form.comment.strip()
    if len(comment) > MAX_COMMENT_CHARS:
        raise HTTPException(400, f"备注最多 {MAX_COMMENT_CHARS} 字")
    renames = {i: Path(name.strip()).name[:200] for i, name in form.rename_files.items()}
    if not all(renames.values()):
        raise HTTPException(422, "附件名称不能为空")
    uploads = prepare_files(files)
    login = _edit_login(db, current_user.id)
    try:
        result = submit_bug_edit(login, zt_id, changes=form.changes, tokens=form.tokens,
                                 comment=comment_html(comment) if comment else "", files=uploads,
                                 delete_files=form.delete_files, rename_files=renames)
    except BugEditError as exc:
        raise HTTPException(422 if exc.status == 403 else exc.status, str(exc)) from exc
    except ZentaoWebSessionError as exc:
        if exc.outcome_unknown:
            raise HTTPException(502, "没有收到禅道的保存结果，请先刷新预览核对，不要直接重复提交",
                                headers={"X-Operation-Outcome": "unknown"}) from exc
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — 登录 / 提交前读取失败：修改尚未发出
        logger.warning("bug edit not started #%s: %s", zt_id, exc)
        raise HTTPException(502, "连接禅道失败，修改未提交，请稍后重试",
                            headers={"X-Operation-Outcome": "not-started"}) from exc

    _forget_bug_meta(zt_id)
    status = _sync_edited_bug(db, zt_id, result["bug"], login.base_url, current_user) if result["bug"] else ""
    audit(db, action="zentao_bug.edit", target_type="bug", actor_id=current_user.id, target_id=str(zt_id),
          detail=f"fields={'、'.join(result['changed']) or '-'}, files={len(uploads)}, comment={len(comment)}")
    if not result["changed"] and not comment:
        return {"message": "禅道上已经是这些内容，没有需要保存的修改", "warning": False, "status": status}
    message = f"Bug #{zt_id} 已保存到禅道"
    if result["mismatched"]:
        message += f"，但禅道实际保存的{'、'.join(result['mismatched'])}与填写的不同，请核对"
    return {"message": message, "warning": bool(result["mismatched"]), "status": status, "changed": result["changed"]}


def _sync_edited_bug(db: Session, zt_id: int, raw_bug: dict, base_url: str, current_user) -> str:
    """修改成功后更新本地记录；改动「解决 / 关闭」信息会让禅道切换状态，本地闭环标记跟着走。"""
    from app.services.overall_test_service import OverallTestService

    status = str(raw_bug.get("status") or "")
    try:
        moved = OverallTestService(db).apply_edited_bug(raw_bug, base_url, current_user)
    except Exception as exc:  # noqa: BLE001 — 禅道已保存，本地失败时等下次同步补上
        logger.warning("sync edited bug failed #%s: %s", zt_id, exc)
        db.rollback()
        return status
    if moved and moved[0] == "closed" and moved[1] != "closed":
        _reset_local_closed(db, str(zt_id))
    _notify_bug_status(db, zt_id, status, current_user)
    return status


@router.post("/bugs/{zt_id}/close")
def close_zentao_bug(
    zt_id: int,
    payload: ClosePayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Close a Zentao bug.

    State rules (enforced by reading live status first):
    - resolved → allowed to close
    - closed   → skip Zentao call (already closed), just return success
    - active   → rejected with 422: must be resolved before closing
    """
    _forget_bug_meta(zt_id)
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    # Validate live status
    live_status = _fetch_live_status(client, zt_id)
    if live_status == "active":
        raise HTTPException(
            status_code=422,
            detail="禅道中该 Bug 尚未解决 (active)，不能直接闭环关闭。请先在禅道中将 Bug 标记为已解决 (resolved)。",
        )

    already_closed = live_status == "closed"
    if not already_closed:
        active_client = client
        try:
            client.close_bug(zt_id, payload.comment)
        except ZentaoAPIError as exc:
            if exc.status_code == 401:
                invalidate_token(current_user.id, db)
                client2 = _get_client(current_user.id, db)
                if client2 is None:
                    raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
                try:
                    client2.close_bug(zt_id, payload.comment)
                    active_client = client2
                except ZentaoAPIError as exc2:
                    raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道关闭失败: {exc2.message}")
            else:
                raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道关闭失败: {exc.message}")

        # 关闭后回读禅道状态确认确实已关闭：禅道写接口可能返回空体/软失败而未真正关闭，
        # 此时绝不落本地闭环状态，避免本地与远端不一致。（读不到状态则不阻断，按原逻辑继续）
        verify_status = _fetch_live_status(active_client, zt_id)
        if verify_status and verify_status != "closed":
            raise HTTPException(
                status_code=502,
                detail=f"禅道未成功关闭（当前状态：{verify_status}），本地未记录闭环，请稍后重试",
            )

    _update_local_live_status(db, str(zt_id), "closed")
    _apply_local_close_side_effects(db, str(zt_id), current_user, comment=payload.comment)
    _notify_bug_status(db, zt_id, "closed", current_user)
    audit(db, action="zentao_bug.close", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail=f"comment={payload.comment[:100]}")
    return {"message": "禅道 Bug 已关闭", "already_closed": already_closed}


@router.post("/bugs/{zt_id}/active")
def active_zentao_bug(
    zt_id: int,
    payload: ActivePayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Reactivate a closed Zentao bug.

    Also resets the local BugTracking `closed` flag to False so the row
    shows up again as pending in Overall Test.
    """
    _forget_bug_meta(zt_id)
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    active_client = client
    try:
        client.active_bug(
            zt_id,
            assigned_to=payload.assigned_to,
            opened_build=payload.opened_build or [],
            comment=payload.comment,
        )
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                client2.active_bug(zt_id, assigned_to=payload.assigned_to,
                                   opened_build=payload.opened_build or [], comment=payload.comment)
                active_client = client2
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道激活失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道激活失败: {exc.message}")

    # 激活后回读禅道确认真实状态：禅道写接口可能返回空体/软失败而未真正激活，
    # 此时不动本地状态，避免本地显示已激活而禅道仍是关闭。回读同时拿到最新
    # 指派人，用于覆盖关闭时缓存的 "closed" 占位指派（前端会把它当作已关闭标记）。
    live = _fetch_live_bug_brief(active_client, zt_id)
    live_status = str(live.get("status") or "").strip().lower()
    if live_status == "closed":
        raise HTTPException(
            status_code=502,
            detail="禅道未成功激活（当前状态仍为 closed），本地状态未变更，请稍后重试",
        )

    # Reset local closed state and live status
    _update_local_live_status(db, str(zt_id), live_status or "active")
    _reset_local_closed(
        db,
        str(zt_id),
        assigned_account=(live.get("assigned_account") or payload.assigned_to or None),
        assigned_name=(live.get("assigned_name") or payload.assigned_to or None),
    )
    _notify_bug_status(db, zt_id, live_status or "active", current_user)
    audit(db, action="zentao_bug.active", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail=f"assignedTo={payload.assigned_to}, comment={payload.comment[:100]}")
    return {"message": "禅道 Bug 已重新激活", "live_status": live_status or "active"}


@router.post("/bugs/{zt_id}/assign")
def assign_zentao_bug(
    zt_id: int,
    payload: AssignPayload,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Reassign a Zentao bug without changing its current status.
    """
    _forget_bug_meta(zt_id)
    if not payload.assigned_to:
        raise HTTPException(status_code=400, detail="必须指定指派人 (assigned_to)")

    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    live_status = _fetch_live_status(client, zt_id).strip().lower()
    if live_status == "closed":
        raise HTTPException(status_code=422, detail="已关闭的禅道 Bug 不能再执行指派，请先重新激活。")

    try:
        client.assign_bug(zt_id, payload.assigned_to, payload.comment)
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                client2.assign_bug(zt_id, payload.assigned_to, payload.comment)
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道指派失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道指派失败: {exc.message}")

    audit(db, action="zentao_bug.assign", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail=f"assignedTo={payload.assigned_to}")
    return {"message": f"禅道 Bug 已指派给 {payload.assigned_to}"}


@router.delete("/bugs/{zt_id}")
def delete_zentao_bug(
    zt_id: int,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Delete a Zentao bug (soft-delete in Zentao).

    The local BugTracking row is marked as `zentao_deleted=True` and hidden
    from Overall Test. It is NOT hard-deleted from the local DB so audit
    records and historical verification data are preserved.
    """
    client = _get_client(current_user.id, db)
    if client is None:
        raise HTTPException(status_code=400, detail="当前用户未配置可用的禅道绑定")

    try:
        client.delete_bug(zt_id)
    except ZentaoAPIError as exc:
        if exc.status_code == 401:
            invalidate_token(current_user.id, db)
            client2 = _get_client(current_user.id, db)
            if client2 is None:
                raise HTTPException(status_code=400, detail="禅道 token 刷新失败")
            try:
                client2.delete_bug(zt_id)
            except ZentaoAPIError as exc2:
                raise HTTPException(status_code=exc2.status_code or 502, detail=f"禅道删除失败: {exc2.message}")
        else:
            raise HTTPException(status_code=exc.status_code or 502, detail=f"禅道删除失败: {exc.message}")

    _mark_local_bug_deleted(db, zt_id, "禅道已删除（平台内删除）")

    audit(db, action="zentao_bug.delete", target_type="bug", actor_id=current_user.id,
          target_id=str(zt_id), detail="soft-deleted in zentao")
    return {"message": "禅道 Bug 已删除（软删除），本地记录已标记隐藏"}


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _get_client(user_id: int, db: Session) -> ZentaoClient | None:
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


def _fetch_live_status(client: ZentaoClient, zt_id: int) -> str:
    """Return the live Zentao bug status, or empty string if not fetchable."""
    try:
        raw = client.get_bug(zt_id)
        if raw:
            bug = raw.get("bug") or raw
            if isinstance(bug, dict):
                return str(bug.get("status") or "")
    except Exception:
        pass
    return ""


def _fetch_live_bug_brief(client: ZentaoClient, zt_id: int) -> dict:
    """
    Return {"status", "assigned_account", "assigned_name"} read live from
    Zentao, or {} when the bug is not fetchable. assignedTo may come back as
    a plain account string (v1 API) or a {"account", "realname"} dict (page
    JSON fallback); both forms are normalized here.
    """
    raw = None
    try:
        raw = client.get_bug_with_fallback(zt_id)
    except Exception:
        return {}
    bug = raw.get("bug") if isinstance(raw, dict) and isinstance(raw.get("bug"), dict) else raw
    if not isinstance(bug, dict):
        return {}
    assigned = bug.get("assignedTo")
    if isinstance(assigned, dict):
        account = str(assigned.get("account") or "").strip()
        name = str(assigned.get("realname") or account).strip()
    else:
        account = str(assigned or "").strip()
        name = account
    return {
        "status": str(bug.get("status") or ""),
        "assigned_account": account,
        "assigned_name": name,
    }


def _update_local_live_status(db: Session, zt_id_str: str, status: str) -> None:
    try:
        rows = db.query(BugTracking).filter(BugTracking.zentao_bug_id == zt_id_str).all()
        for row in rows:
            row.zentao_live_status = status
            if status != "closed":
                row.zentao_closed_by_account = None
                row.zentao_closed_by_name = ""
                row.zentao_close_date = None
                row.zentao_close_comment = ""
            row.updated_at = local_now()
        db.commit()
    except Exception as e:
        logger.warning("_update_local_live_status: %s", e)
        db.rollback()


def _notify_bug_status(db: Session, zt_id: int, status: str, current_user) -> None:
    """测试工作台与待验证清单同步：任一入口关闭 / 激活禅道 Bug 后，清单快照跟着变，两边打开着的页面实时刷新。"""
    try:
        from app.services.build_verify_service import BuildVerifyService
        BuildVerifyService(db).on_bug_status_changed(int(zt_id), status)
    except Exception as e:  # noqa: BLE001 — 同步失败不影响禅道操作本身
        logger.warning("_notify_bug_status: %s", e)
        db.rollback()
    try:
        from app.services.sse_service import sse_publish
        sse_publish("overall_bug_status", {"zentao_bug_id": int(zt_id), "status": status,
                                           "by": getattr(current_user, "id", None)}, channels=["global"])
    except Exception as e:  # noqa: BLE001
        logger.warning("_notify_bug_status sse: %s", e)


def _reset_local_closed(
    db: Session,
    zt_id_str: str,
    *,
    assigned_account: str | None = None,
    assigned_name: str | None = None,
) -> None:
    """
    After reactivation, reset every local trace of the closure so the bug
    shows as pending again immediately (mirror of _apply_local_close_side_effects):
    - BugTracking.closed / closed_by / zentao close fields
    - cached assignee: Zentao parks closed bugs on the literal account
      "closed", which the frontend treats as a closed marker — overwrite it
      with the fresh assignee (or clear the stale placeholder)
    - BugStage5Record.test_done unchecked for all users, so closure
      confirmations and report counters reflect the reactivation at once
    """
    from app.models.stage5 import BugStage5Record
    try:
        rows = db.query(BugTracking).filter(BugTracking.zentao_bug_id == zt_id_str).all()
        for row in rows:
            row.closed = False
            row.closed_by_id = None
            row.zentao_closed_by_account = None
            row.zentao_closed_by_name = ""
            row.zentao_close_date = None
            row.zentao_close_comment = ""
            if assigned_account:
                row.zentao_assigned_to_account = assigned_account
                row.zentao_assigned_to_name = assigned_name or assigned_account
            elif str(row.zentao_assigned_to_name or "").strip().lower() == "closed" \
                    or str(row.zentao_assigned_to_account or "").strip().lower() == "closed":
                row.zentao_assigned_to_account = None
                row.zentao_assigned_to_name = None
            row.updated_at = local_now()

            stale_records = (
                db.query(BugStage5Record)
                .filter(
                    BugStage5Record.bug_tracking_id == row.id,
                    BugStage5Record.test_done.is_(True),
                )
                .all()
            )
            for record in stale_records:
                record.test_done = False
                record.updated_at = local_now()
        db.commit()
    except Exception as e:
        logger.warning("_reset_local_closed: %s", e)
        db.rollback()


def _apply_local_close_side_effects(db: Session, zt_id_str: str, current_user, *, comment: str = "") -> None:
    """
    When a bug is closed via the single-action Zentao route, keep local state
    aligned so the report center does not need another full sync to reflect
    the closure:
    - BugTracking.closed = True
    - BugTracking.closed_by_id = current user
    - BugTracking.zentao_live_status already set to "closed" by caller
    - BugStage5Record auto-created (source="zentao_sync") so closed_bugs
      counters on the report summary tick up immediately.
    """
    from app.models.stage5 import BugStage5Record
    try:
        rows = db.query(BugTracking).filter(BugTracking.zentao_bug_id == zt_id_str).all()
        for row in rows:
            row.closed = True
            if row.closed_by_id is None:
                row.closed_by_id = current_user.id
            if not row.zentao_close_date:
                row.zentao_close_date = local_now()
            if comment and not row.zentao_close_comment:
                row.zentao_close_comment = comment
            row.updated_at = local_now()

            # Upsert Stage5 record for the closing user so reports count it.
            existing = (
                db.query(BugStage5Record)
                .filter(
                    BugStage5Record.bug_tracking_id == row.id,
                    BugStage5Record.user_id == current_user.id,
                )
                .first()
            )
            if existing:
                if not existing.test_done:
                    existing.test_done = True
                    existing.source = existing.source or "zentao_sync"
                    existing.resolution = existing.resolution or "fixed"
                    existing.updated_at = local_now()
                if comment:
                    existing.comment = comment
            else:
                db.add(BugStage5Record(
                    bug_tracking_id=row.id,
                    user_id=current_user.id,
                    minor_version_id=row.found_minor_version_id,
                    test_done=True,
                    resolution="fixed",
                    source="zentao_sync",
                    comment=comment or "",
                ))
        db.commit()
    except Exception as e:
        logger.warning("_apply_local_close_side_effects: %s", e)
        db.rollback()


def _sync_local_title(db: Session, zt_id_str: str, title: str) -> None:
    try:
        rows = db.query(BugTracking).filter(BugTracking.zentao_bug_id == zt_id_str).all()
        for row in rows:
            row.zentao_bug_title = title
            row.updated_at = local_now()
        db.commit()
    except Exception as e:
        logger.warning("_sync_local_title: %s", e)
        db.rollback()


def _normalize_meta_options(raw: object) -> dict[str, str]:
    result: dict[str, str] = {}
    if isinstance(raw, dict):
        for key, value in raw.items():
            if key in (None, "", "0", 0):
                continue
            label = ""
            if isinstance(value, dict):
                label = (
                    value.get("name")
                    or value.get("title")
                    or value.get("pathName")
                    or value.get("text")
                    or ""
                )
            else:
                label = str(value or "")
            label = str(label).strip()
            if label:
                result[str(key)] = label
    elif isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            key = item.get("id") or item.get("value")
            label = item.get("name") or item.get("title") or item.get("pathName") or item.get("text")
            if key and label:
                result[str(key)] = str(label).strip()
    return result


def _format_steps_html(text: str) -> str:
    content = (text or "").strip()
    if not content:
        return ""
    if any(tag in content.lower() for tag in ("<p", "<br", "<div", "<ol", "<ul", "<li", "<img")):
        return content
    # User already structured the text with the [步骤]/[结果]/[期望] markers
    # (e.g. kept our pre-filled template). Preserve the structure, just
    # convert newlines to <br> so it renders correctly in Zentao.
    if "[步骤]" in content or "[结果]" in content or "[期望]" in content:
        return content.replace("\r\n", "\n").replace("\n", "<br>")
    lines = [line.strip() for line in content.replace("\r\n", "\n").split("\n") if line.strip()]
    body = "<br>".join(lines)
    return f"<p>[步骤]</p><p>{body}</p><p>[结果]</p><p></p><p>[期望]</p><p></p>"
