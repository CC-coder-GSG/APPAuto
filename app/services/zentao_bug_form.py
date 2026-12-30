"""禅道 IPD 5.6「提 Bug」表单元数据：以禅道实际建单页为准。

为什么读 HTML 表单而不是 v2 接口：
  官方 v2 没有「建单表单元数据」接口；5.6 的 ``bug-create-*.json`` 页面数据也缺
  类型 / 操作系统 / 浏览器 / 注入环节 / 发现环节等枚举和必填配置，而 Token 访问
  这些页面会被 302 到登录页。建单页（zin 渲染）把每个字段的选项都放在
  ``zui-create-picker="{json}"`` 配置里，必填项在 ``config.requiredFields``，
  读它能和禅道页面保持完全一致（含管理员自定义的枚举与必填）。

提交仍然走 v2 ``POST /bugs``（2026-11-30 实测 5.6 接受表单上的全部字段）。

URL 约定（5.6 实测）：``bug-create-{产品}-{分支}-projectID=..,executionID=...html``。
旧写法 ``bug-create-{产品}-{执行}.json`` 会把执行号当成分支号，执行过滤不生效。
"""
from __future__ import annotations

import html as _html
import json
import logging
import re
import threading
import time
from html.parser import HTMLParser
from urllib.parse import urlsplit

from app.services.zentao_v2_protocol import ZentaoAPIError

logger = logging.getLogger(__name__)

# 表单上按顺序出现的字段（label 以禅道页面为准，这里只作兜底）
FIELD_LABELS = {
    "product": "所属产品", "project": "所属项目", "execution": "所属执行", "module": "所属模块",
    "openedBuild": "影响版本", "assignedTo": "当前指派", "deadline": "截止日期", "title": "Bug标题",
    "color": "标题颜色", "type": "Bug类型", "severity": "严重程度", "pri": "优先级", "steps": "重现步骤",
    "files": "附件", "plan": "所属计划", "case": "来源用例", "story": "相关需求", "task": "相关任务",
    "injection": "注入环节", "identify": "发现环节", "browser": "浏览器", "os": "操作系统",
    "mailto": "抄送给", "keywords": "关键词",
}
DEFAULT_STEPS = "<p>[步骤]</p><p></p><p>[结果]</p><p></p><p>[期望]</p><p></p>"
DEFAULT_DANGER_TYPES = ("php,php3,php4,phtml,php5,jsp,py,rb,asp,aspx,ashx,asa,cer,cdx,aspl,"
                        "shtm,shtml,html,htm")
_USER_FIELDS = {"assignedTo", "mailto"}
_PICKER_RE = re.compile(r'zui-create-([A-Za-z]+)="([^"]*)"')
_GROUP_RE = re.compile(r'<div class="form-group([^"]*)" data-name="([^"]+)"')


class BugFormAccessError(Exception):
    def __init__(self, reason: str, message: str = ""):
        super().__init__(message or reason)
        self.reason = reason


def _clean_user_label(text: str) -> str:
    # 禅道人员选项带首字母前缀「C:陈文博」
    text = str(text or "").strip()
    return text[2:] if len(text) > 2 and text[1] == ":" else text


def _normalize_items(raw, field: str) -> list[dict]:
    items: list[dict] = []
    if isinstance(raw, dict):
        raw = [{"value": k, "text": v} for k, v in raw.items()]
    if not isinstance(raw, list):
        return items
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, dict):
            value = item.get("value")
            text = item.get("text")
            if isinstance(text, dict):  # ajax 选项的 text 可能是 {"html": ...}
                text = item.get("hint") or re.sub(r"<[^>]+>", "", str(text.get("html") or ""))
            keys = str(item.get("keys") or "").strip()
        else:
            value, text, keys = item, item, ""
        value = "" if value is None else str(value)
        if value in ("",) or value in seen:
            continue
        text = _html.unescape(str(text if text not in (None, "") else value)).strip()
        if field in _USER_FIELDS:
            text = _clean_user_label(text)
        seen.add(value)
        entry = {"value": value, "text": text}
        if keys:
            entry["keys"] = keys
        items.append(entry)
    return items


def _parse_cfg(raw: str) -> dict | None:
    text = _html.unescape(raw)
    try:
        cfg = json.loads(text)
        return cfg if isinstance(cfg, dict) else None
    except ValueError:
        # fileSelector 等配置里夹着 JS 函数，抽取需要的标量字段即可
        cfg: dict = {}
        for key in ("name", "maxFileSize", "totalFileSize", "defaultValue"):
            m = re.search(r'"%s"\s*:\s*"([^"]*)"' % key, text)
            if m:
                cfg[key] = m.group(1)
        m = re.search(r'dangerFileTypes\s*=\s*"([^"]*)"', text)
        if m:
            cfg["dangerFileTypes"] = m.group(1).strip(",")
        return cfg or None


def parse_bug_create_form(page: str) -> dict:
    """把禅道建单页 HTML 解析成平台可用的表单 schema。"""
    text = page or ""
    if "您无权访问该产品" in text or "denyType" in text[:2000]:
        raise BugFormAccessError("access_denied", "当前禅道账号无权在该产品下提 Bug")
    if 'data-name="title"' not in text:
        if "user-login" in text or '"currentMethod":"login"' in text:
            raise BugFormAccessError("login_required", "禅道网页会话已失效")
        raise BugFormAccessError("unavailable", "禅道建单页未返回表单")

    configs: dict[str, tuple[str, dict]] = {}
    for kind, raw in _PICKER_RE.findall(text):
        cfg = _parse_cfg(raw)
        if not cfg or not cfg.get("name"):
            continue
        name = str(cfg["name"]).replace("[]", "")
        configs.setdefault(name, (kind, cfg))

    groups: dict[str, dict] = {}
    for cls, name in _GROUP_RE.findall(text):
        cls_set = set(cls.split())
        tail = text.find(f'data-name="{name}"')
        label_m = re.search(r'<span class="text">([^<]*)</span>', text[tail: tail + 600]) if tail >= 0 else None
        groups[name] = {
            "label": _html.unescape(label_m.group(1)).strip() if label_m else FIELD_LABELS.get(name, name),
            "required": "required" in cls_set,
            "foldable": "is-foldable" in cls_set,
        }

    m = re.search(r'"requiredFields"\s*:\s*"([^"]*)"', text)
    required = [f for f in (m.group(1).split(",") if m else []) if f]
    for name, meta in groups.items():
        if meta["required"] and name not in required:
            required.append(name)
    # 严重程度 / 优先级在禅道必有值，不算用户必填

    fields: dict[str, dict] = {}
    for name in list(dict.fromkeys(list(groups) + list(configs))):
        kind, cfg = configs.get(name, ("", {}))
        group = groups.get(name, {})
        field = {
            "label": group.get("label") or FIELD_LABELS.get(name, name),
            "required": name in required,
            "foldable": bool(group.get("foldable")),
            "kind": kind or "input",
            "multiple": bool(cfg.get("multiple")),
        }
        default = cfg.get("defaultValue")
        if default not in (None, "", 0, "0"):
            field["default"] = str(default)
        items = cfg.get("items")
        if isinstance(items, str):
            field["remote"] = items
        elif items is not None:
            field["items"] = _normalize_items(items, name)
        if kind == "fileSelector":
            field["max_file_size"] = cfg.get("maxFileSize") or "100MB"
            field["danger_types"] = cfg.get("dangerFileTypes") or DEFAULT_DANGER_TYPES
        fields[name] = field

    # 执行嵌在「所属项目」分组里
    if "execution" in fields:
        fields["execution"]["label"] = FIELD_LABELS["execution"]
        for item in fields["execution"].get("items") or []:
            item["text"] = item["text"].lstrip("/") or item["text"]
    if "color" in fields:
        fields["color"]["label"] = FIELD_LABELS["color"]

    steps_m = re.search(r'<zen-editor[^>]*?\svalue="([^"]*)"', text)
    steps_template = _html.unescape(steps_m.group(1)) if steps_m and steps_m.group(1).strip() else DEFAULT_STEPS
    upload_m = re.search(r'"maxUploadSize"\s*:\s*"([^"]*)"', text)
    return {
        "required": required,
        "fields": fields,
        "steps_template": steps_template,
        "max_upload_size": upload_m.group(1) if upload_m else "100M",
    }


def parse_ajax_items(text: str, field: str) -> list[dict]:
    try:
        data = json.loads((text or "").strip("﻿ \r\n\t"))
    except ValueError:
        return []
    if isinstance(data, dict):
        if data.get("result") is False or data.get("load") == "login":
            raise BugFormAccessError("login_required", "禅道网页会话已失效")
        data = data.get("items") or data.get("data") or []
    return _normalize_items(data, field)


# ── 读取（复用只读网页会话缓存，切换产品 / 执行无需重复登录）────────────────────
_FORM_TTL = 300.0
_FORM_CACHE: dict[tuple, tuple[float, dict]] = {}
_FORM_LOCK = threading.Lock()


def _create_page_path(product_id: int, project_id: int = 0, execution_id: int = 0) -> str:
    params = []
    if project_id:
        params.append(f"projectID={int(project_id)}")
    if execution_id:
        params.append(f"executionID={int(execution_id)}")
    tail = f"-0-{','.join(params)}" if params else ""
    return f"bug-create-{int(product_id)}{tail}.html"


def _safe_remote(base_url: str, remote: str) -> str | None:
    """只允许同站点、无占位符的禅道 ajax 地址。"""
    if not remote or "{" in remote:
        return None
    base_path = urlsplit(base_url).path.rstrip("/")
    parts = urlsplit(remote)
    if parts.scheme or parts.netloc or parts.query:
        return None
    path = parts.path
    if base_path and path.startswith(base_path + "/"):
        path = path[len(base_path) + 1:]
    path = path.lstrip("/")
    if not re.fullmatch(r"[A-Za-z]+-ajax[A-Za-z]+(-[A-Za-z0-9_]*)*\.html", path):
        return None
    return path


def read_bug_create_form(login, product_id: int, project_id: int = 0, execution_id: int = 0,
                         *, fresh: bool = False) -> dict:
    """读取并解析禅道建单表单（含执行范围内的相关需求列表）。"""
    from app.services.zentao_web_session import _file_session

    if int(product_id) <= 0:
        raise ZentaoAPIError(400, "缺少禅道产品")
    key = (login.base_url, login.account, int(product_id), int(project_id or 0), int(execution_id or 0))
    now = time.monotonic()
    if not fresh:
        with _FORM_LOCK:
            hit = _FORM_CACHE.get(key)
        if hit and hit[0] > now:
            return hit[1]

    base = login.base_url.rstrip("/")
    path = _create_page_path(product_id, project_id, execution_id)
    client = None
    form = None
    for attempt in range(2):
        client = _file_session(login, stale=client)
        try:
            resp = client.get(f"{base}/{path}")
        except Exception as exc:  # noqa: BLE001
            if attempt == 0:
                continue
            raise ZentaoAPIError(0, "读取禅道建单页失败") from exc
        try:
            form = parse_bug_create_form(resp.text if resp.status_code == 200 else "")
            break
        except BugFormAccessError as exc:
            if exc.reason == "login_required" and attempt == 0:
                continue  # 缓存会话过期：重新登录再试一次
            raise

    story = (form or {}).get("fields", {}).get("story") or {}
    remote = _safe_remote(base, story.get("remote") or "")
    if remote:
        try:
            resp = client.get(f"{base}/{remote}", headers={"X-Requested-With": "XMLHttpRequest"})
            story["items"] = parse_ajax_items(resp.text, "story")
        except Exception as exc:  # noqa: BLE001 — 需求列表缺失不阻塞提单
            logger.warning("bug form: story list unavailable %s: %s", remote, exc)
            story["items"] = []
        story.pop("remote", None)

    with _FORM_LOCK:
        _FORM_CACHE[key] = (now + _FORM_TTL, form)
        if len(_FORM_CACHE) > 256:
            for old in sorted(_FORM_CACHE, key=lambda k: _FORM_CACHE[k][0])[:64]:
                _FORM_CACHE.pop(old, None)
    return form


def forget_bug_forms() -> None:
    with _FORM_LOCK:
        _FORM_CACHE.clear()


# ── 重现步骤富文本清洗（白名单）──────────────────────────────────────────────
_ALLOWED_TAGS = {
    "p", "br", "div", "span", "strong", "b", "em", "i", "u", "s", "strike", "del", "sub", "sup",
    "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "code", "a", "img", "hr",
    "table", "thead", "tbody", "tr", "th", "td", "font",
}
_VOID_TAGS = {"br", "img", "hr", "source", "col"}
_DROP_CONTENT = {"script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math"}
_ALLOWED_ATTRS = {
    "a": {"href", "title", "target"},
    "img": {"src", "alt", "title", "width", "height"},
    "td": {"colspan", "rowspan"},
    "th": {"colspan", "rowspan"},
    "font": {"color"},
    "ol": {"start"},
}
_ALLOWED_STYLE = {"color", "background-color", "text-align", "font-weight", "font-style",
                  "text-decoration", "width", "height", "max-width"}
_STYLE_VALUE_RE = re.compile(r"^[#a-zA-Z0-9(),.%\s-]{1,64}$")
# 修改已有 Bug 时保留禅道编辑器原有的排版（字体、字号、表格边框、@ 提及、内嵌视频），只去掉可执行内容
_KEEP_TAGS = _ALLOWED_TAGS | {"video", "source", "h5", "h6", "figure", "figcaption", "colgroup", "col", "label", "mark"}
_KEEP_ATTRS = {"class", "title", "align", "valign", "width", "height", "colspan", "rowspan", "start", "type", "border",
               "cellpadding", "cellspacing", "controls", "color", "size", "face", "alt", "target"}
_KEEP_STYLE_RE = re.compile(r"^(font|line-height|letter-spacing|text|white-space|vertical-align|padding|margin|border|"
                            r"(min-|max-)?(width|height)$|list-style-type$|(background-)?color$)")
_KEEP_STYLE_VALUE_RE = re.compile(r"^[#\w(),.%\s'\"!-]{1,200}$")


def _safe_url(value: str, *, image: bool) -> str | None:
    value = (value or "").strip()
    low = value.lower()
    if low.startswith(("http://", "https://")) or value.startswith("/"):
        return value
    if not image and low.startswith("mailto:"):
        return value
    return None


class _Sanitizer(HTMLParser):
    def __init__(self, keep_format: bool = False):
        super().__init__(convert_charrefs=True)
        self.keep = keep_format
        self.tags = _KEEP_TAGS if keep_format else _ALLOWED_TAGS
        self.out: list[str] = []
        self.stack: list[str] = []
        self.drop = 0

    def _style_allowed(self, prop: str, value: str) -> bool:
        if re.search(r"url|expression|javascript", value, re.I):
            return False
        if self.keep:
            return bool(_KEEP_STYLE_RE.match(prop) and _KEEP_STYLE_VALUE_RE.match(value))
        return prop in _ALLOWED_STYLE and bool(_STYLE_VALUE_RE.match(value))

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in _DROP_CONTENT:
            self.drop += 1
            return
        if self.drop or tag not in self.tags:
            return
        kept = []
        allowed = _ALLOWED_ATTRS.get(tag, set())
        if self.keep:
            allowed = allowed | _KEEP_ATTRS | ({"src"} if tag in {"video", "source"} else set())
        for name, value in attrs:
            name = (name or "").lower()
            value = value or ""
            if name == "style":
                rules = []
                for decl in value.split(";"):
                    if ":" not in decl:
                        continue
                    prop, val = (x.strip() for x in decl.split(":", 1))
                    if self._style_allowed(prop.lower(), val):
                        rules.append(f"{prop.lower()}:{val}")
                if rules:
                    kept.append(("style", ";".join(rules)))
            elif name in allowed or (self.keep and re.fullmatch(r"data-[a-z0-9-]{1,40}", name)):
                if name in {"href", "src"}:
                    value = _safe_url(value, image=name == "src")
                    if value is None:
                        continue
                kept.append((name, value))
        if tag == "img" and not any(n == "src" for n, _ in kept):
            return
        attr_text = "".join(f' {n}="{_html.escape(v, quote=True)}"' for n, v in kept)
        self.out.append(f"<{tag}{attr_text}>")
        if tag not in _VOID_TAGS:
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag.lower() not in _VOID_TAGS and self.stack and self.stack[-1] == tag.lower():
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in _DROP_CONTENT:
            self.drop = max(0, self.drop - 1)
            return
        if self.drop or tag not in self.tags or tag in _VOID_TAGS or tag not in self.stack:
            return
        while self.stack:
            top = self.stack.pop()
            self.out.append(f"</{top}>")
            if top == tag:
                break

    def handle_data(self, data):
        if not self.drop:
            self.out.append(_html.escape(data, quote=False))

    def close(self):
        super().close()
        while self.stack:
            self.out.append(f"</{self.stack.pop()}>")
        return "".join(self.out)


def sanitize_steps_html(value: str, *, keep_format: bool = False) -> str:
    parser = _Sanitizer(keep_format)
    parser.feed(value or "")
    return parser.close().strip()
