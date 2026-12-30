"""修改禅道 Bug：以禅道自己的「编辑 Bug」页面为准读取字段、以同一张表单提交。

协议（IPD 5.6，2026-12-29 只读实测 bug-edit-{id}.html）：
- 编辑页没有建单页那种 ``data-name`` 分组；字段值在 ``zui-create-*Picker`` 的 ``defaultValue`` 和静态
  ``<input>`` 里，步骤、附件、最后修改人等在页内脚本 ``const bug = {...}`` 里。
- 页面提交的是整张表单：缺的字段会被禅道按空值处理。所以保存时重新读一遍编辑页，拿禅道当前值打底，
  只替换用户改过的字段，不会用旧内容盖掉别人刚改的其他字段。
- 多选字段一律以 ``name[]`` 提交，清空时也要带一个空值；单选清空时提交 ``emptyValue`` 的第一项（如 0）；
  ``disabled`` 的选择器（已关闭 Bug 的指派人）浏览器不提交，这里同样不提交。
- 附件随表单一起提交：新增 ``files[]``、删除 ``deleteFiles[id]=id``、改名 ``renameFiles[id]=名称``。
- 表单没有并发校验字段，两人同时改同一字段时由 ``tokens`` 比对拦下。
"""
from __future__ import annotations

import hashlib
import html as _html
import json
import logging
import re
from datetime import datetime
from urllib.parse import urlsplit

from app.services.zentao_bug_form import (
    DEFAULT_DANGER_TYPES, FIELD_LABELS, _normalize_items, _parse_cfg, sanitize_steps_html,
)
from app.services.zentao_web_session import (
    ZentaoWebSessionError, _COMMENT_TIMEOUT, _SessionExpired, _fail_reason, _guarded_form_post, _loads_lenient,
    _read_object_page, _with_session,
)

logger = logging.getLogger(__name__)

LABELS = {
    **FIELD_LABELS, "branch": "所属平台 / 分支", "assignedTo": "指派给", "feedbackBy": "反馈者", "notifyEmail": "通知邮箱",
    "resolvedBy": "解决者", "resolvedDate": "解决日期", "resolvedBuild": "解决版本", "resolution": "解决方案",
    "duplicateBug": "重复 Bug", "closedBy": "关闭者", "closedDate": "关闭日期", "testtask": "测试单",
}
_TEXT = {"title": 255, "keywords": 255, "feedbackBy": 100, "notifyEmail": 100}
_IDS = {"product", "branch", "module", "plan", "case", "project", "execution", "story", "task", "duplicateBug", "testtask"}
_CODES = {"type", "severity", "pri", "resolution", "injection", "identify", "assignedTo", "resolvedBy", "closedBy"}
_LISTS = {"openedBuild", "os", "browser", "mailto"}
_DATETIMES = {"resolvedDate", "closedDate"}
EDITABLE = {*_TEXT, *_IDS, *_CODES, *_LISTS, *_DATETIMES, "color", "deadline", "resolvedBuild", "steps"}

_WIDGET_RE = re.compile(r'zui-create-([A-Za-z]*[pP]icker)="([^"]*)"')
_INPUT_RE = re.compile(r"<input\b[^>]*>", re.I)
_ATTR_RE = re.compile(r'([\w-]+)="([^"]*)"')
_FORM_RE = re.compile(r'<form\b[^>]*\baction="[^"]*bug-edit-\d+[^"]*"[^>]*>.*?</form>', re.S)
_CODE_RE = re.compile(r"[A-Za-z0-9_.@-]{1,60}")
_BUILD_RE = re.compile(r"\d{1,12}|trunk")
_IMG_LINK_RE = re.compile(r'\bsrc="([^"]*/file-read-\d+\.\w+)"\s*')


class BugEditError(Exception):
    """禅道没有保存；status 供接口返回。"""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _token(value) -> str:
    return hashlib.sha1(json.dumps(value, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def _split(value) -> list[str]:
    parts = value if isinstance(value, list) else str(value if value is not None else "").split(",")
    return list(dict.fromkeys(str(p).strip() for p in parts if str(p).strip()))


class BugEditForm:
    """解析后的编辑表单：``values`` 为禅道当前值，``base_fields`` 为原样提交时的表单项。"""

    def __init__(self, bug: dict, controls: dict[str, dict], inputs: dict[str, str], required: list[str]):
        self.bug, self.controls, self.inputs, self.required = bug, controls, inputs, required
        self.values: dict[str, str | list[str]] = {name: c["value"] for name, c in controls.items()}
        self.values.update({name: inputs[name] for name in _TEXT if name in inputs})
        self.values["steps"] = str(bug.get("steps") or "")

    @property
    def tokens(self) -> dict[str, str]:
        return {name: _token(value) for name, value in self.values.items()}

    @property
    def files(self) -> list[dict]:
        raw = self.bug.get("files") or []
        return [f for f in (raw.values() if isinstance(raw, dict) else raw)
                if isinstance(f, dict) and f.get("id") and str(f.get("deleted") or "0") == "0"]

    def payload(self, values: dict) -> list[tuple[str, str]]:
        rows = [(name, values[name] if name in _TEXT else value) for name, value in self.inputs.items()]
        for name, control in self.controls.items():
            if control["disabled"]:
                continue
            value = values[name]
            if control["multiple"]:
                rows.extend((f"{name}[]", item) for item in (value or [""]))
            else:
                rows.append((name, value or control["empty"]))
        rows.append(("steps", values["steps"]))
        return [(name, str(value)) for name, value in rows]


def _denied_message(page: str) -> tuple[int, str]:
    alert = re.search(r"""alert\(['"](.+?)['"]\)""", page or "")
    if alert and "不存在" in alert.group(1):
        return 404, "禅道中找不到该 Bug"
    if re.search(r"denyType|user-deny|无权|访问受限", (page or "")[:20000]):
        return 403, "当前禅道账号没有编辑该 Bug 的权限"
    return 502, f"禅道没有返回编辑表单{'：' + alert.group(1) if alert else ''}"


def parse_bug_edit_form(page: str, bug_id: int) -> BugEditForm:
    text = page or ""
    form = _FORM_RE.search(text)
    marker = re.search(r"\bconst bug = (?=\{)", text)
    bug = None
    if marker:
        try:
            bug = json.JSONDecoder().raw_decode(text, marker.end())[0]
        except ValueError:
            bug = None
    if not form or not isinstance(bug, dict) or str(bug.get("id")) != str(bug_id):
        raise BugEditError(*_denied_message(text))
    if str(bug.get("deleted") or "0") == "1":
        raise BugEditError(409, "该 Bug 在禅道中已删除，不能修改")

    controls: dict[str, dict] = {}
    for kind, raw in _WIDGET_RE.findall(form.group(0)):
        cfg = _parse_cfg(raw)
        name = str((cfg or {}).get("name") or "").removesuffix("[]")
        if not name or name == "contactList" or name in controls:
            continue
        multiple, empties = bool(cfg.get("multiple")), str(cfg.get("emptyValue") or "").split(",")
        value = cfg.get("defaultValue")
        if multiple:
            value = _split(value)
        else:
            value = "" if value is None or str(value) in empties else str(value)
        items = cfg.get("items")
        controls[name] = {
            "kind": kind, "multiple": multiple, "disabled": bool(cfg.get("disabled")), "value": value,
            "empty": empties[0],
            "items": _normalize_items(items, "mailto" if name in {"resolvedBy", "closedBy"} else name)
            if isinstance(items, (list, dict)) else [],
        }
    inputs: dict[str, str] = {}
    for tag in _INPUT_RE.findall(form.group(0)):
        attrs = {k.lower(): _html.unescape(v) for k, v in _ATTR_RE.findall(tag)}
        if attrs.get("name") and attrs.get("type", "text") in {"text", "hidden"}:
            inputs.setdefault(attrs["name"], attrs.get("value", ""))
    if "title" not in inputs or "openedBuild" not in controls:
        raise BugEditError(502, "禅道编辑页的字段和预期不一致，请在禅道中修改")
    required = re.search(r'"requiredFields"\s*:\s*"([^"]*)"', text)
    return BugEditForm(bug, controls, inputs, _split(required.group(1) if required else "title,openedBuild"))


def _clean_datetime(value: str, *, with_time: bool) -> str:
    text = value.strip().replace("T", " ")
    if not text:
        return ""
    for pattern in (("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M") if with_time else ("%Y-%m-%d",)):
        try:
            parsed = datetime.strptime(text, pattern)
        except ValueError:
            continue
        return parsed.strftime("%Y-%m-%d %H:%M:%S" if with_time else "%Y-%m-%d")
    raise ValueError


def zentao_steps_html(value: str, base_url: str) -> str:
    """编辑器内容 → 提交给禅道的 HTML。

    禅道保存时把 `` src="/zentao/file-read-1.png" `` 换成内部文件引用：要求站内相对地址且后面有空格。
    """
    site = urlsplit(base_url).path.rstrip("/")
    origin = base_url.rstrip("/")

    def link(match):
        src = _html.unescape(match.group(1))
        if src.startswith(f"{origin}/"):
            src = site + src[len(origin):]
        return f'src="{_html.escape(src, quote=True)}" '
    return _IMG_LINK_RE.sub(link, sanitize_steps_html(value, keep_format=True))


def clean_changes(changes: dict, base_url: str) -> dict:
    """校验并规范用户改过的字段；不认识或格式不对的直接拒绝，不静默丢弃。"""
    cleaned: dict = {}
    for name, value in changes.items():
        label = LABELS.get(name, name)
        if name not in EDITABLE:
            raise BugEditError(422, f"不支持修改的字段：{label}")
        if name in _LISTS:
            if not isinstance(value, list):
                raise BugEditError(422, f"{label}的格式不正确")
            pattern, items = _BUILD_RE if name == "openedBuild" else _CODE_RE, _split(value)
            if not all(pattern.fullmatch(item) for item in items):
                raise BugEditError(422, f"{label}的格式不正确")
            cleaned[name] = items
            continue
        if value is not None and not isinstance(value, (str, int)):
            raise BugEditError(422, f"{label}的格式不正确")
        text = "" if value is None else str(value)
        if name == "steps":
            cleaned[name] = zentao_steps_html(text, base_url)
            continue
        text = " ".join(text.split()) if name in _TEXT else text.strip()
        try:
            if name in _TEXT:
                valid = len(text) <= _TEXT[name]
            elif name == "deadline" or name in _DATETIMES:
                text, valid = _clean_datetime(text, with_time=name in _DATETIMES), True
            elif not text:
                valid = True
            elif name == "color":
                valid = bool(re.fullmatch(r"#[0-9a-fA-F]{6}", text))
            elif name == "resolvedBuild":
                valid = bool(_BUILD_RE.fullmatch(text))
            else:
                valid = bool((re.compile(r"\d{1,12}") if name in _IDS else _CODE_RE).fullmatch(text))
        except ValueError:
            valid = False
        if not valid:
            raise BugEditError(422, f"{label}的格式不正确" + (f"（最多 {_TEXT[name]} 字）" if name in _TEXT else ""))
        cleaned[name] = text
    return cleaned


def _same(name: str, a, b) -> bool:
    if name in _LISTS:
        return sorted(_split(a)) == sorted(_split(b))
    a, b = ("" if v is None else str(v) for v in (a, b))
    if name in _IDS or name in {"resolvedBuild", "injection", "identify"}:  # 旧数据用 0 表示未填
        return (a or "0") == (b or "0")
    return a == b


def _read_form(client, base: str, bug_id: int) -> BugEditForm:
    response = client.get(f"{base}/bug-edit-{int(bug_id)}.html")
    return parse_bug_edit_form(response.text if response.status_code == 200 else "", bug_id)


def read_bug_edit_form(login, bug_id: int) -> BugEditForm:
    base = login.base_url.rstrip("/")
    return _with_session(login, lambda client: _read_form(client, base, bug_id))


def _user_name(form: BugEditForm, account: str) -> str:
    for name in ("mailto", "resolvedBy", "closedBy", "assignedTo"):
        for item in (form.controls.get(name) or {}).get("items") or []:
            if item["value"] == account:
                return item["text"]
    return account


def _merge(form: BugEditForm, changes: dict, tokens: dict) -> tuple[dict, list[str]]:
    """禅道当前值 + 用户改动 → 要提交的值；返回 (values, 实际有变化的字段)。"""
    changed, conflicts = [], []
    for name, value in changes.items():
        label = LABELS.get(name, name)
        if name not in form.values:
            raise BugEditError(422, f"禅道编辑表单里没有「{label}」，请在禅道中修改")
        if _same(name, value, form.values[name]):
            continue
        if (form.controls.get(name) or {}).get("disabled"):
            raise BugEditError(409, f"该 Bug 当前不能修改「{label}」（已关闭的 Bug 请先重新激活）")
        if tokens.get(name) != _token(form.values[name]):
            conflicts.append(label)
        changed.append(name)
    if conflicts:
        who = _user_name(form, str(form.bug.get("lastEditedBy") or ""))
        when = str(form.bug.get("lastEditedDate") or "")[:16]
        by = f"（{who} {when}）".replace("  ", " ") if who else ""
        raise BugEditError(409, f"打开修改窗口之后，禅道上的{'、'.join(conflicts)}已被改动{by}，请先载入最新内容再保存")
    values = {**form.values, **{name: changes[name] for name in changed}}
    if "product" in changed and "branch" in form.controls and "branch" not in changed:
        values["branch"] = ""  # 分支属于原产品，换产品后不能沿用
    missing = [LABELS.get(name, name) for name in form.required if name in values and not values[name]]
    if missing:
        raise BugEditError(422, f"请填写：{'、'.join(missing)}")
    return values, changed


def _with_names(bug: dict | None, users) -> dict | None:
    """页面 JSON 里的人是账号，换成同步逻辑认识的 {account, realname}。"""
    if bug is None or not isinstance(users, dict):
        return bug
    people = {key: {"account": bug[key], "realname": users[bug[key]]}
              for key in ("assignedTo", "openedBy", "closedBy") if isinstance(bug.get(key), str) and users.get(bug[key])}
    return {**bug, **people}


def submit_bug_edit(login, bug_id: int, *, changes: dict, tokens: dict, comment: str = "",
                    files: list[tuple] = (), delete_files: list[int] = (), rename_files: dict[int, str] | None = None) -> dict:
    """以本人账号提交修改。返回 {bug, changed, mismatched}；bug 为保存后回读的禅道数据（读不到时为 None）。"""
    base = login.base_url.rstrip("/")
    changes = clean_changes(changes, base)

    def run(client):
        form = _read_form(client, base, bug_id)
        values, changed = _merge(form, changes, tokens)
        existing = {int(f["id"]): str(f.get("title") or "") for f in form.files}
        deleted = [i for i in delete_files if i in existing]
        renamed = {i: name for i, name in (rename_files or {}).items()
                   if i in existing and i not in deleted and name != existing[i]}
        labels = [LABELS.get(name, name) for name in changed]
        if deleted or renamed or files:
            labels.append("附件")
        if not labels and not comment:
            return {"bug": None, "changed": [], "mismatched": []}
        body = form.payload(values)
        body.append(("comment", comment))
        body.extend((f"deleteFiles[{i}]", str(i)) for i in deleted)
        body.extend((f"renameFiles[{i}]", name) for i, name in renamed.items())
        payload, problem = {}, None
        try:
            response = _guarded_form_post(
                client, f"{base}/bug-edit-{int(bug_id)}.html",
                files=[*((name, (None, value)) for name, value in body), *(("files[]", f) for f in files)],
                headers={"X-Requested-With": "XMLHttpRequest"}, timeout=_COMMENT_TIMEOUT,
            )
        except _SessionExpired:
            raise
        except ZentaoWebSessionError as exc:
            if not exc.outcome_unknown:
                raise
            problem = exc
        else:
            try:
                payload = _loads_lenient(response.text)
            except ValueError:
                pass
            payload = payload if isinstance(payload, dict) else {}
        if "fail" in (payload.get("result"), payload.get("status")):
            raise BugEditError(422, f"禅道未保存：{_fail_reason(payload)}")
        after, users = None, {}
        try:
            page = _read_object_page(client, base, "bug", int(bug_id))
            after, users = page["bug"], page.get("users") or {}
        except Exception as exc:  # noqa: BLE001 — 可能已保存，不能因回读失败报错让人重复提交
            logger.warning("bug edit readback failed #%s: %s", bug_id, type(exc).__name__)
        # 步骤里的图片地址、特殊字符会被禅道改写，不参与逐字比对
        mismatched = [name for name in changed if name not in {"steps", *_TEXT} and after is not None
                      and not _same(name, values[name], after.get(name))]
        if "success" not in (payload.get("result"), payload.get("status")):
            advanced = after is not None and (
                str(after.get("lastEditedBy") or "").lower() == login.account.lower()
                and str(after.get("lastEditedDate") or "") > str(form.bug.get("lastEditedDate") or ""))
            if not advanced or mismatched:
                alert = payload.get("load") if isinstance(payload.get("load"), dict) else {}
                if after is not None and alert.get("alert"):
                    raise BugEditError(422, f"禅道未保存：{alert['alert']}")
                raise problem or ZentaoWebSessionError("禅道没有确认修改已保存", outcome_unknown=True)
        return {"bug": _with_names(after, users), "changed": labels,
                "mismatched": [LABELS.get(n, n) for n in mismatched]}

    return _with_session(login, run)


def form_for_client(form: BugEditForm) -> dict:
    """给前端的表单：当前值、选项、并发校验标记。步骤已清洗，可放进编辑器。"""
    bug = form.bug
    fields = {
        name: {"label": LABELS.get(name, name), "items": c["items"], "multiple": c["multiple"], "disabled": c["disabled"]}
        for name, c in form.controls.items() if name in EDITABLE
    }
    values = {name: value for name, value in form.values.items() if name in EDITABLE}
    values["steps"] = sanitize_steps_html(form.values["steps"], keep_format=True)
    return {
        "id": int(bug["id"]), "status": str(bug.get("status") or ""),
        "last_edited_by": _user_name(form, str(bug.get("lastEditedBy") or "")),
        "last_edited_date": str(bug.get("lastEditedDate") or ""),
        "required": form.required, "fields": fields, "values": values, "tokens": form.tokens,
        "files": [{"id": int(f["id"]), "title": str(f.get("title") or f"附件 {f['id']}"),
                   "extension": str(f.get("extension") or ""), "size": int(f.get("size") or 0),
                   "url": f"/zentao/files/{int(f['id'])}"} for f in form.files],
        "danger_types": DEFAULT_DANGER_TYPES,
    }
