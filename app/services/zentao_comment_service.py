"""给禅道 Bug / 任务添加备注（可带附件），以当前用户本人的禅道账号提交。"""
from __future__ import annotations

import html
import mimetypes
import os
from pathlib import Path

from fastapi import HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.core.db_lifecycle import release_read_transaction
from app.services.audit_service import audit
from app.services.zentao_bug_form import DEFAULT_DANGER_TYPES
from app.services.zentao_reference_names import fill_reference_names
from app.services.zentao_normalizer import normalize_actions
from app.services.zentao_system_client import get_user_zentao_web_login
from app.services.zentao_web_session import ZentaoWebSessionError, add_comment_via_web, request_page_via_web

# 禅道备注表单的限制：所有附件合计 100MB
MAX_TOTAL_BYTES = 100 * 1024 * 1024
MAX_FILES = 20
MAX_COMMENT_CHARS = 20000
_DANGER = {f".{ext}" for ext in DEFAULT_DANGER_TYPES.split(",") if ext}


def comment_html(text: str) -> str:
    """纯文本 → 禅道编辑器同款的分段 HTML。"""
    text = text.strip()
    return "".join(f"<p>{html.escape(line) or '<br>'}</p>" for line in text.splitlines())


def _prepare_files(files: list[UploadFile]) -> list[tuple]:
    if len(files) > MAX_FILES:
        raise HTTPException(400, f"一次最多添加 {MAX_FILES} 个附件")
    prepared, total = [], 0
    for upload in files:
        name = Path(upload.filename or "file").name[:200] or "file"
        size = upload.file.seek(0, os.SEEK_END)
        upload.file.seek(0)
        if Path(name).suffix.lower() in _DANGER:
            raise HTTPException(400, f"禅道不允许上传该类型文件：{name}")
        if not size:
            raise HTTPException(400, f"文件为空：{name}")
        total += size
        content_type = upload.content_type or mimetypes.guess_type(name)[0] or "application/octet-stream"
        prepared.append((name, upload.file, content_type))
    if total > MAX_TOTAL_BYTES:
        raise HTTPException(413, "附件合计超过 100MB，禅道不支持")
    return prepared


def add_comment(db: Session, user_id: int, object_type: str, object_id: int, text: str,
                uploads: list[UploadFile]) -> dict:
    text = (text or "").strip()
    if len(text) > MAX_COMMENT_CHARS:
        raise HTTPException(400, f"备注最多 {MAX_COMMENT_CHARS} 字")
    files = _prepare_files(uploads)
    if not text and not files:
        raise HTTPException(400, "请填写备注内容或添加附件")
    login = get_user_zentao_web_login(user_id, db)
    if login is None:
        raise HTTPException(400, "请先绑定本人禅道账号或重新保存禅道登录凭据")
    release_read_transaction(db)  # 上传可能要几十秒，期间不占数据库连接
    # 只传附件时与禅道网页一致：备注正文为文件名
    body = comment_html(text) or html.escape(",".join(name for name, *_ in files))
    try:
        page, action = add_comment_via_web(login, object_type, object_id, comment=body, files=files)
    except ZentaoWebSessionError as exc:
        if exc.outcome_unknown:
            raise HTTPException(502, "没有收到禅道的保存结果，请先刷新预览核对，不要直接重复提交",
                                headers={"X-Operation-Outcome": "unknown"}) from exc
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # 登录 / 提交前读取失败：备注尚未发出
        raise HTTPException(502, "连接禅道失败，备注未提交，请稍后重试",
                            headers={"X-Operation-Outcome": "not-started"}) from exc
    actions = normalize_actions(page.get("actions"), page.get("users"), object_type) if page else None
    if actions:  # 返回的历史记录会整段替换预览里的，编号同样要换成名称
        raw = page.get(object_type) if isinstance(page.get(object_type), dict) else {}
        fill_reference_names({"actions": actions}, {**raw, "modulePath": page.get("modulePath")}, object_type, db=db,
                          get_page=lambda path: request_page_via_web(login, path),
                          scope=(login.base_url.rstrip("/"), login.account.lower()))
    action_id = action.get("id") if action else None
    saved = len(next((a["files"] for a in actions or [] if a["id"] == action_id), [])) if action else None
    audit(db, action="zentao_comment.create", target_type=object_type, actor_id=user_id, target_id=str(object_id),
          detail=f"action={action_id}, chars={len(text)}, files={saved if saved is not None else '?'}/{len(files)}")
    missing = saved is not None and saved < len(files)
    return {
        "message": f"备注已保存，但禅道只收下 {saved}/{len(files)} 个附件，请核对" if missing else "备注已添加到禅道",
        "warning": missing, "action_id": action_id, "actions": actions,
    }
