"""
Zentao API response normalizer.

Converts raw Zentao v1 API responses to flat, UI-friendly dicts.
These dicts are returned by the hydration proxy endpoints and consumed
by the frontend zentao-hydrator.js module.
"""
from __future__ import annotations

import html
import re
from typing import Any

# 富文本里的禅道文件地址 → 本系统的 /zentao/files/{id} 代理（浏览器没有禅道会话，直连打不开）
_FILE_URL_RE = re.compile(r'(?:https?://)?[^"\'>\s]*/file-(?:read|download|preview)-(\d+)\.[a-zA-Z0-9]+')
_TAG_RE = re.compile(r"</?[a-zA-Z][^>]*>|<!--.*?-->", re.S)


def rewrite_file_urls(content: str | None) -> str:
    return _FILE_URL_RE.sub(lambda m: f"/zentao/files/{m.group(1)}", content) if content else ""


# ---------------------------------------------------------------------------
# Bug normalization
# ---------------------------------------------------------------------------

_BUG_STATUS_ZH: dict[str, str] = {
    "active": "激活",
    "resolved": "已修复",
    "closed": "已关闭",
    "notrepro": "无法重现",
}

_BUG_RESOLUTION_ZH: dict[str, str] = {
    "fixed": "修复",
    "duplicate": "重复",
    "notrepro": "无法重现",
    "bydesign": "设计如此",
    "external": "外部原因",
    "notabug": "非缺陷",
    "postponed": "推迟",
    "wontfix": "不予修复",
}

_SEV_COLORS: dict[str | int, str] = {
    1: "#dc2626",
    2: "#ea580c",
    3: "#ca8a04",
    4: "#64748b",
}


def normalize_bug(raw: dict) -> dict:
    """
    Normalize a raw Zentao bug API response.

    Zentao v1 wraps the resource: {"bug": {...}} or returns the object directly.
    """
    if not raw or not isinstance(raw, dict):
        return {}

    bug = raw.get("bug") or raw
    if not isinstance(bug, dict):
        return {}

    status = bug.get("status") or ""
    resolution = bug.get("resolution") or ""
    severity = bug.get("severity")

    try:
        sev_int = int(severity)
    except (TypeError, ValueError):
        sev_int = 0

    deleted_raw = bug.get("deleted")
    is_deleted = deleted_raw is True or str(deleted_raw).strip() in ("1", "true", "True")

    return {
        "id": bug.get("id"),
        "title": bug.get("title") or "",
        "status": status,
        "status_zh": _BUG_STATUS_ZH.get(status, status),
        "deleted": is_deleted,
        "resolution": resolution,
        "resolution_zh": _BUG_RESOLUTION_ZH.get(resolution, resolution) if resolution else "",
        "severity": sev_int,
        "sev_color": _SEV_COLORS.get(sev_int, "#64748b"),
        "pri": bug.get("pri"),
        "assigned_to": _extract_person_name(bug.get("assignedTo")),
        "opened_by": _extract_person_name(bug.get("openedBy")),
        "build": normalize_resolved_build(bug.get("openedBuild") or bug.get("openedBuilds") or bug.get("foundBuild")),
        "resolved_build": normalize_resolved_build(bug.get("resolvedBuild")),
        "closed_date": bug.get("closedDate") or bug.get("resolvedDate") or "",
    }


_BUG_TYPE_ZH: dict[str, str] = {
    "codeerror": "代码错误",
    "config": "配置相关",
    "install": "安装部署",
    "security": "安全相关",
    "performance": "性能问题",
    "standard": "标准规范",
    "automation": "测试脚本",
    "designchange": "设计变更",
    "others": "其他",
}


# 禅道流转记录的 action 代码（统一按小写匹配），文案参照禅道中文语言包。
_BUG_ACTION_ZH: dict[str, str] = {
    "opened": "提交",
    "created": "提交",
    "batchcreated": "批量提交",
    "confirmed": "确认",
    "bugconfirmed": "确认",
    "assigned": "指派",
    "resolved": "解决",
    "closed": "关闭",
    "activated": "激活",
    "reactivated": "重新激活",
    "edited": "编辑",
    "changed": "变更",
    "commented": "备注",
    "deleted": "删除",
    "undeleted": "还原",
    "erased": "彻底删除",
    "hidden": "隐藏",
    "restored": "还原",
    "moved": "移动",
    "copied": "复制",
    "imported": "导入",
    "exported": "导出",
    "archived": "归档",
    "deletedfile": "删除附件",
    "editfile": "编辑附件",
    "uploadfile": "上传附件",
    "fromfeedback": "由反馈转化",
    "fromticket": "由工单转化",
    "fromcase": "由用例转化",
    "fromlib": "从用例库导入",
    "frombug": "由 Bug 转化",
    "fromstory": "由需求转化",
    "tostory": "转需求",
    "totask": "转任务",
    "converttotask": "转任务",
    "totodo": "转待办",
    "toticket": "转工单",
    "tofeedback": "转反馈",
    "recordestimate": "记录工时",
    "recordworkhour": "记录工时",
    "editestimate": "编辑工时",
    "deleteestimate": "删除工时",
    "started": "开始",
    "restarted": "继续",
    "paused": "暂停",
    "finished": "完成",
    "canceled": "取消",
    "cancelled": "取消",
    "blocked": "阻塞",
    "delayed": "延期",
    "suspended": "挂起",
    "verified": "验收",
    "reviewed": "评审",
    "submitreview": "提交评审",
    "recalled": "撤回",
    "retracted": "撤销",
    "run": "执行",
    "linked2plan": "关联计划",
    "unlinkedfromplan": "移出计划",
    "linked2build": "关联版本",
    "unlinkedfrombuild": "移出版本",
    "linked2release": "关联发布",
    "unlinkedfromrelease": "移出发布",
    "linked2execution": "关联执行",
    "unlinkedfromexecution": "移出执行",
    "linked2project": "关联项目",
    "unlinkedfromproject": "移出项目",
    "linked2story": "关联需求",
    "unlinkedfromstory": "取消关联需求",
    "linked2bug": "关联 Bug",
    "unlinkedfrombug": "取消关联 Bug",
    "linked2revision": "关联代码提交",
    "unlinkedfromrevision": "取消关联代码提交",
    "linkrelatedbug": "关联相关 Bug",
    "unlinkrelatedbug": "移除相关 Bug",
    "linkrelatedobject": "关联对象",
    "unlinkrelatedobject": "移除关联对象",
    "svncommited": "提交代码",
    "gitcommited": "提交代码",
    "createdbranch": "创建分支",
    "mergedbranch": "合并分支",
    "createmr": "创建合并请求",
    "syncprogram": "同步",
    "managed": "维护",
    "linkparenttask": "关联父任务",
    "unlinkparenttask": "取消关联父任务",
    "linkchildtask": "关联子任务",
    "unlinkchildtask": "取消关联子任务",
    "createchildren": "创建子任务",
    "deletechildrentask": "删除子任务",
    "editeffort": "编辑工时",
    "deleteeffort": "删除工时",
    "deleteworkhour": "删除工时",
    "editcomment": "编辑备注",
    "storychanged": "需求变更",
    "confirmstorychange": "确认需求变更",
    "autobychild": "随子任务更新",
}

# 字典里没有的代码按前缀兜底翻译，避免英文原样露出。
_BUG_ACTION_PREFIX_ZH: tuple[tuple[str, str], ...] = (
    ("unlinkedfrom", "移出"),
    ("linked2", "关联"),
    ("from", "由{}转化"),
    ("to", "转"),
)
_ACTION_OBJECT_ZH: dict[str, str] = {
    "bug": "Bug", "story": "需求", "requirement": "用户需求", "epic": "业务需求", "task": "任务",
    "case": "用例", "testcase": "用例", "feedback": "反馈", "ticket": "工单", "plan": "计划",
    "build": "版本", "release": "发布", "execution": "执行", "project": "项目", "todo": "待办",
    "issue": "问题", "risk": "风险", "doc": "文档", "testtask": "测试单", "revision": "代码提交",
}


def bug_action_zh(action_code: str) -> str:
    """禅道 action 代码 → 中文；未收录的按前缀兜底，最后统一显示「其他操作」。"""
    code = (action_code or "").strip().lower()
    if not code:
        return "操作"
    if code in _BUG_ACTION_ZH:
        return _BUG_ACTION_ZH[code]
    for prefix, template in _BUG_ACTION_PREFIX_ZH:
        rest = code[len(prefix):]
        if code.startswith(prefix) and rest in _ACTION_OBJECT_ZH:
            noun = _ACTION_OBJECT_ZH[rest]
            return template.format(noun) if "{}" in template else f"{template}{noun}"
    return "其他操作"


# 历史记录里的字段名 → 中文（Bug / 任务共用）；未收录的保留禅道字段名
_FIELD_ZH: dict[str, str] = {
    "status": "状态", "subStatus": "子状态", "assignedTo": "指派给", "assignedDate": "指派日期",
    "title": "标题", "name": "名称", "desc": "描述", "steps": "重现步骤", "comment": "备注",
    "spec": "需求描述", "verify": "验收标准",
    "pri": "优先级", "severity": "严重程度", "type": "类型", "color": "标题颜色", "keywords": "关键词", "mailto": "抄送给",
    "product": "所属产品", "project": "所属项目", "execution": "所属执行", "module": "所属模块", "plan": "所属计划",
    "branch": "所属分支", "story": "相关需求", "storyVersion": "需求版本", "task": "相关任务", "case": "相关用例",
    "parent": "父任务", "isParent": "是否父任务", "design": "相关设计", "designVersion": "设计版本",
    "confirmed": "是否确认", "resolution": "解决方案", "resolvedBuild": "解决版本", "resolvedBy": "解决者",
    "resolvedDate": "解决日期", "openedBuild": "影响版本", "openedBy": "创建者", "openedDate": "创建日期",
    "closedBy": "关闭者", "closedDate": "关闭日期", "closedReason": "关闭原因", "activatedCount": "激活次数",
    "activatedDate": "激活日期", "duplicateBug": "重复 Bug", "relatedBug": "相关 Bug", "os": "操作系统", "browser": "浏览器",
    "injection": "引入阶段", "identify": "发现阶段", "feedbackBy": "反馈者", "notifyEmail": "通知邮箱",
    "estimate": "预计工时", "consumed": "总计消耗", "left": "预计剩余", "deadline": "截止日期",
    "estStarted": "预计开始", "realStarted": "实际开始", "finishedBy": "完成者", "finishedDate": "完成日期",
    "finishedList": "完成者列表", "canceledBy": "取消者", "canceledDate": "取消日期", "realDuration": "实际工期",
    "planDuration": "计划工期", "lastEditedBy": "最后修改", "lastEditedDate": "最后修改日期",
    "addDiff": "新增附件", "delDiff": "删除附件", "files": "附件",
}
_LONG_FIELDS = {"desc", "steps", "comment", "spec", "verify"}
_CHANGE_TEXT_LIMIT = 600


def plain_text(value: Any) -> str:
    """富文本 → 纯文本（段落、换行转成 \n），展示时由前端转义。"""
    text = re.sub(r"(?i)<br\s*/?>|</(?:p|div|li|h[1-6]|tr)>", "\n", str(value or ""))
    text = html.unescape(_TAG_RE.sub("", text)).replace("\xa0", " ")
    return re.sub(r"\n{2,}", "\n", text).strip()


def _change_value(value: Any) -> str:
    text = plain_text(value)
    if text.startswith("0000-00-00"):
        return ""
    return text if len(text) <= _CHANGE_TEXT_LIMIT else f"{text[:_CHANGE_TEXT_LIMIT]}…"


def _normalize_changes(history: Any) -> list[dict]:
    rows = []
    for item in _rows(history):
        field = str(item.get("field") or "")
        old, new, diff = item.get("old"), item.get("new"), item.get("diff")
        if not field:
            continue
        if not old and not new:
            if not diff:
                continue
            new = diff  # 附件增删只在 diff 里写文件名
        old_text, new_text = _change_value(old), _change_value(new)
        if old_text == new_text:
            if field not in _LONG_FIELDS:
                continue  # 只有转义差异，等于没改
            old_text, new_text = "", "内容格式或图片有调整"
        rows.append({"field": field, "label": _FIELD_ZH.get(field, field), "old": old_text, "new": new_text,
                     "long": field in _LONG_FIELDS})
    return rows


def _action_label(code: str, extra: Any, users: dict) -> str:
    """动作名 + extra 里的关键信息：指派给谁、解决方案、工时、关联对象。"""
    label = bug_action_zh(code)
    raw = str(extra or "").strip()
    if not raw:
        return label
    if code == "assigned":
        return f"指派给 {users.get(raw) or raw}"
    if code == "resolved":
        return f"{label}（{_BUG_RESOLUTION_ZH.get(raw, raw)}）"
    if code in {"recordestimate", "recordworkhour"}:
        return f"{label} {raw} h"
    text = " ".join(plain_text(raw).split())
    # 其余 extra 多为内部编号 / 标记，只有链接（带标题）或中文说明才给人看
    return f"{label} {text}" if text and (text != raw or re.search(r"[\u4e00-\u9fff]", text)) else label


def _rows(value: Any) -> list[dict]:
    if isinstance(value, dict):
        value = value.values()
    return [v for v in value if isinstance(v, dict)] if value and not isinstance(value, (str, bool)) else []


def normalize_actions(raw_actions: Any, users: Any = None, kind: str = "bug") -> list[dict]:
    """禅道历史记录（Bug / 任务共用）：动作、备注、备注附件、字段变更。"""
    users = users if isinstance(users, dict) else {}
    out = []
    for item in _rows(raw_actions):
        code = str(item.get("action") or item.get("objectType") or "").lower()
        actor = _extract_person_name(item.get("actor") or item.get("actionBy") or item.get("createdBy"))
        files = zentao_files(item.get("files"))
        comment = str(item.get("comment") or "")
        if files and comment.strip() == ",".join(f["title"] for f in files):
            comment = ""  # 只传附件时禅道自动把文件名填成备注，下面已列出附件
        if comment and not _TAG_RE.search(comment):
            comment = comment.replace("\n", "<br>")
        out.append({
            "id": item.get("id"),
            "date": item.get("date") or item.get("createdDate") or "",
            "actor": users.get(actor) or actor,
            "action": code,
            "action_zh": "创建" if kind == "task" and code == "opened" else _action_label(code, item.get("extra"), users),
            "comment": rewrite_file_urls(comment),
            "files": files,
            # 备注附件已单独列出，不再重复「新增附件」
            "changes": [c for c in _normalize_changes(item.get("history")) if not (files and c["field"] == "addDiff")],
        })
    return out


def normalize_bug_detail(raw: dict, base_url: str = "") -> dict:
    """Normalize a full Zentao bug payload for preview dialogs."""
    if not raw or not isinstance(raw, dict):
        return {}

    bug = raw.get("bug") or raw
    if not isinstance(bug, dict):
        return {}

    bug_id = bug.get("id")
    status = str(bug.get("status") or "")
    resolution = str(bug.get("resolution") or "")
    bug_type = str(bug.get("type") or "")
    severity = _safe_int(bug.get("severity"))
    pri = _safe_int(bug.get("pri"))

    files = []
    raw_files = bug.get("files") or []
    if isinstance(raw_files, dict):
        raw_files = raw_files.values()
    for item in raw_files:
        if not isinstance(item, dict):
            continue
        file_title = (
            item.get("title")
            or item.get("name")
            or item.get("pathName")
            or item.get("pathname")
            or item.get("text")
            or ""
        )
        file_url = _normalize_zentao_url(
            base_url,
            item.get("previewUrl")
            or item.get("viewUrl")
            or item.get("thumbUrl")
            or item.get("url")
            or item.get("downloadUrl")
            or item.get("downloadURL")
            or item.get("webPath")
            or item.get("pathName")
            or item.get("pathname")
            or _guess_file_url_from_mapping(item)
            or "",
        )
        extension = str(item.get("extension") or item.get("ext") or "").strip().lower()
        files.append(
            {
                "file_id": item.get("id"),
                "title": file_title,
                "url": file_url,
                "extension": extension,
                "size": _safe_int(item.get("size")),
                "is_image": _is_image_file(
                    file_title,
                    extension=extension,
                    mime=item.get("mimeType") or item.get("mime"),
                ),
            }
        )

    users = bug.get("users") if isinstance(bug.get("users"), dict) else {}

    def person(value: Any) -> str:
        name = _extract_person_name(value)
        return users.get(name) or name

    zentao_url = ""
    if base_url and bug_id:
        zentao_url = f"{base_url.rstrip('/')}/bug-view-{bug_id}.html"

    return {
        "id": bug_id,
        "title": bug.get("title") or "",
        "status": status,
        "status_zh": _BUG_STATUS_ZH.get(status, status),
        "resolution": resolution,
        "resolution_zh": _BUG_RESOLUTION_ZH.get(resolution, resolution) if resolution else "",
        "severity": severity,
        "pri": pri,
        "type": bug_type,
        "type_zh": _BUG_TYPE_ZH.get(bug_type, bug_type),
        "os": _extract_simple_value(bug.get("os")),
        "browser": _extract_simple_value(bug.get("browser")),
        "module": _extract_simple_value(bug.get("moduleTitle") or bug.get("module")),
        "execution": _extract_simple_value(bug.get("executionName") or bug.get("execution")),
        "story_title": _extract_simple_value(bug.get("storyTitle") or bug.get("story")),
        "project": _extract_simple_value(bug.get("projectName") or bug.get("project")),
        "opened_by": person(bug.get("openedBy")),
        "opened_date": bug.get("openedDate") or "",
        "assigned_to": person(bug.get("assignedTo")),
        "deadline": bug.get("deadline") or "",
        "resolved_by": person(bug.get("resolvedBy")),
        "resolved_date": bug.get("resolvedDate") or "",
        "closed_by": person(bug.get("closedBy")),
        "closed_date": bug.get("closedDate") or "",
        "opened_build": _extract_build_name(bug.get("openedBuild") or bug.get("foundBuild")),
        "resolved_build": normalize_resolved_build(bug.get("resolvedBuild")),
        "steps": bug.get("steps") or "",
        "keywords": _extract_simple_value(bug.get("keywords")),
        "zentao_url": zentao_url,
        "files": files,
        "actions": normalize_actions(bug.get("actions"), users),
        "history_unavailable": "actions" not in bug,
        "deleted": str(bug.get("deleted") or "").strip().lower() in {"1", "true", "yes"},
    }


# ---------------------------------------------------------------------------
# Story / requirement normalization
# ---------------------------------------------------------------------------

_STORY_STATUS_ZH: dict[str, str] = {
    "draft": "草稿",
    "active": "激活",
    "closed": "已关闭",
    "changing": "变更中",
}

_STORY_STAGE_ZH: dict[str, str] = {
    "wait": "待开发",
    "planned": "已计划",
    "projected": "已立项",
    "developing": "开发中",
    "developed": "开发完成",
    "testing": "测试中",
    "tested": "测试完成",
    "verified": "已验收",
    "released": "已发布",
}


def story_status_zh(status: Any) -> str:
    return _STORY_STATUS_ZH.get(str(status or ""), str(status or ""))


_TASK_TYPE_ZH: dict[str, str] = {
    "design": "设计", "devel": "开发", "request": "需求", "test": "测试", "study": "研究",
    "discuss": "讨论", "ui": "界面", "affair": "事务", "misc": "其他",
}


def task_type_zh(task_type: Any) -> str:
    return _TASK_TYPE_ZH.get(str(task_type or ""), str(task_type or ""))


def normalize_story(raw: dict) -> dict:
    """
    Normalize a raw Zentao story (requirement) API response.
    """
    if not raw or not isinstance(raw, dict):
        return {}

    story = raw.get("story") or raw
    if not isinstance(story, dict):
        return {}

    status = story.get("status") or ""
    stage = story.get("stage") or ""

    return {
        "id": story.get("id"),
        "title": story.get("title") or "",
        "status": status,
        "status_zh": _STORY_STATUS_ZH.get(status, status),
        "stage": stage,
        "stage_zh": _STORY_STAGE_ZH.get(stage, stage),
        "pri": story.get("pri"),
        "assigned_to": _extract_person_name(story.get("assignedTo")),
        "plan": _extract_plan_name(story.get("plan")),
        "estimate": story.get("estimate"),
        "consumed": story.get("consumed"),
    }


def _is_id_like(val: Any) -> bool:
    """禅道内部编号：数字或「,591,」这种逗号分隔的编号串。"""
    text = str(val or "").strip().strip(",")
    return bool(text) and all(part.strip().isdigit() for part in text.split(","))


def _id_list(val: Any) -> list[int]:
    if isinstance(val, dict):
        val = ",".join(str(k) for k in val.keys())
    if isinstance(val, (list, tuple)):
        val = ",".join(str(v) for v in val)
    return [int(p) for p in str(val or "").split(",") if p.strip().isdigit() and int(p) > 0]


def _module_path_label(path: Any) -> str:
    """禅道页面的 modulePath（父 → 子的模块列表）→「一级模块 / 二级模块」。"""
    if isinstance(path, dict):
        path = list(path.values())
    if not isinstance(path, list):
        return ""
    names = [str(m.get("name") or "").strip() for m in path if isinstance(m, dict)]
    return " / ".join(n for n in names if n)


def story_module_label(story: dict, page: dict | None = None) -> str:
    """需求所属模块的显示名（禅道网页上看到的模块路径），取不到名称时为空。

    v2 详情的 module 只有内部编号；名称优先取 moduleTitle，其次是需求页面 JSON 的 modulePath。
    """
    title = story.get("moduleTitle")
    if title and not _is_id_like(title):
        return _extract_simple_value(title)
    label = _module_path_label((page or {}).get("modulePath"))
    if label:
        return label
    module = story.get("module")
    if isinstance(module, dict):
        return _extract_simple_value(module)
    if module and not _is_id_like(module):
        return str(module)
    return ""


def story_plan_label(story: dict, page_story: dict | None = None, plan_titles: dict[int, str] | None = None) -> str:
    """需求所属计划的显示名。planTitle（{编号: 名称}）→ plan 字典 → 按编号查到的计划名。"""
    for src in (story, page_story or {}):
        pt = src.get("planTitle")
        if isinstance(pt, dict):
            names = [str(v).strip() for v in pt.values() if v and not _is_id_like(v)]
            if names:
                return "、".join(names)
        elif isinstance(pt, list):
            names = [_extract_simple_value(v) for v in pt if v]
            names = [n for n in names if n and not _is_id_like(n)]
            if names:
                return "、".join(names)
        elif pt and not _is_id_like(pt):
            return str(pt)
    plan = story.get("plan")
    if isinstance(plan, dict):
        names = [str(v).strip() for v in plan.values() if v and not _is_id_like(v)]
        if names:
            return "、".join(names)
    if plan and not isinstance(plan, (dict, list)) and not _is_id_like(plan):
        return str(plan)
    titles = plan_titles or {}
    names = [titles[i] for i in _id_list(plan) if titles.get(i)]
    return "、".join(names)


def story_label_gaps(story: dict) -> tuple[bool, list[int]]:
    """v2 详情里模块 / 计划是否只有编号：(模块要补名称, 要补名称的计划编号)。"""
    if not isinstance(story, dict):
        return False, []
    module_gap = not story_module_label(story) and bool(_id_list(story.get("module")))
    plan_ids = [] if story_plan_label(story) else _id_list(story.get("plan"))
    return module_gap, plan_ids


def zentao_files(files: Any) -> list[dict]:
    """禅道附件列表（数组或 {编号: 附件}）→ 预览用附件，地址走本系统的 /zentao/files 代理。"""
    rows = []
    for f in _rows(files):
        if not str(f.get("id") or "").isdigit() or str(f.get("deleted") or "0") == "1":
            continue
        title = str(f.get("title") or f.get("name") or "附件")
        extension = str(f.get("extension") or "").strip().lower()
        rows.append({"id": f.get("id"), "title": title, "url": f"/zentao/files/{int(f['id'])}",
                     "extension": extension, "is_image": _is_image_file(title, extension=extension),
                     "size": _safe_int(f.get("size"))})
    return rows


def story_files(raw: dict | None, page: dict | None = None) -> list[dict]:
    """需求附件（走本系统的 /zentao/files 代理）。详情接口没带附件时取需求页面 JSON 里的。"""
    for source in (raw, page):
        if not isinstance(source, dict):
            continue
        story = source.get("story") if isinstance(source.get("story"), dict) else {}
        rows = zentao_files(story.get("files") or source.get("files"))
        if rows:
            return rows
    return []


def normalize_story_detail(raw: dict, base_url: str = "", *, page: dict | None = None,
                           plan_titles: dict[int, str] | None = None) -> dict:
    """Normalize a full Zentao story payload for preview dialogs.

    Returns the same fields as ``normalize_story`` plus ``spec`` / ``verify``
    (HTML strings — caller must sanitize before injecting) and editor /
    timestamp metadata useful for the preview panel header.

    ``page`` is the optional ``story-view-{id}.json`` page payload and
    ``plan_titles`` maps plan id → title; both only fill module / plan names
    the v2 detail returns as internal ids.
    """
    if not raw or not isinstance(raw, dict):
        return {}

    story = raw.get("story") or raw
    if not isinstance(story, dict):
        return {}

    status = str(story.get("status") or "")
    stage = str(story.get("stage") or "")
    story_id = story.get("id")

    zentao_url = ""
    if base_url and story_id:
        zentao_url = f"{base_url.rstrip('/')}/story-view-{story_id}.html"

    return {
        "id": story_id,
        "title": story.get("title") or "",
        "status": status,
        "status_zh": _STORY_STATUS_ZH.get(status, status),
        "stage": stage,
        "stage_zh": _STORY_STAGE_ZH.get(stage, stage),
        "pri": story.get("pri"),
        "assigned_to": _extract_person_name(story.get("assignedTo")),
        "opened_by": _extract_person_name(story.get("openedBy")),
        "opened_date": story.get("openedDate") or "",
        "last_edited_by": _extract_person_name(story.get("lastEditedBy")),
        "last_edited_date": story.get("lastEditedDate") or "",
        "module": story_module_label(story, page),
        "product": _extract_simple_value(story.get("productName") or story.get("product")),
        "plan": story_plan_label(story, (page or {}).get("story") if isinstance((page or {}).get("story"), dict) else None,
                                 plan_titles),
        "category": _extract_simple_value(story.get("category")),
        "type": _extract_simple_value(story.get("type")),
        "keywords": _extract_simple_value(story.get("keywords")),
        "estimate": story.get("estimate"),
        "spec": story.get("spec") or "",
        "verify": story.get("verify") or "",
        "zentao_url": zentao_url,
    }


# ---------------------------------------------------------------------------
# Testcase normalization
# ---------------------------------------------------------------------------

_TESTCASE_TYPE_ZH: dict[str, str] = {
    "feature": "功能测试",
    "performance": "性能测试",
    "config": "配置相关",
    "install": "安装部署",
    "security": "安全相关",
    "interface": "接口测试",
    "unit": "单元测试",
    "other": "其他",
}

_TESTCASE_STATUS_ZH: dict[str, str] = {
    "normal": "正常",
    "wait": "待执行",
    "blocked": "阻塞",
    "investigate": "调研中",
    "tested": "已测试",
}


def normalize_testcase_detail(raw: dict, base_url: str = "") -> dict:
    """Normalize a Zentao testcase payload for the preview modal."""
    if not raw or not isinstance(raw, dict):
        return {}

    tc = raw.get("testcase") or raw
    if not isinstance(tc, dict):
        return {}

    case_id = tc.get("id")
    type_code = str(tc.get("type") or "")
    status_code = str(tc.get("status") or "")

    steps_out: list[dict] = []
    raw_steps = tc.get("steps") or []
    if isinstance(raw_steps, dict):
        raw_steps = list(raw_steps.values())
    if isinstance(raw_steps, list):
        for s in raw_steps:
            if not isinstance(s, dict):
                continue
            steps_out.append(
                {
                    "name": s.get("name") or "",
                    "step": s.get("step") or s.get("desc") or "",
                    "expect": s.get("expect") or "",
                    "type": s.get("type") or "step",
                }
            )

    zentao_url = ""
    if base_url and case_id:
        zentao_url = f"{base_url.rstrip('/')}/testcase-view-{case_id}.html"

    return {
        "id": case_id,
        "title": tc.get("title") or "",
        "type": type_code,
        "type_zh": _TESTCASE_TYPE_ZH.get(type_code, type_code),
        "pri": tc.get("pri"),
        "status": status_code,
        "status_zh": _TESTCASE_STATUS_ZH.get(status_code, status_code),
        "stage": _extract_simple_value(tc.get("stage")),
        "precondition": tc.get("precondition") or "",
        "keywords": _extract_simple_value(tc.get("keywords")),
        "story": _extract_simple_value(tc.get("storyTitle") or tc.get("story")),
        "module": _extract_simple_value(tc.get("moduleTitle") or tc.get("module")),
        "product": _extract_simple_value(tc.get("productName") or tc.get("product")),
        "opened_by": _extract_person_name(tc.get("openedBy")),
        "opened_date": tc.get("openedDate") or "",
        "last_edited_by": _extract_person_name(tc.get("lastEditedBy")),
        "last_edited_date": tc.get("lastEditedDate") or "",
        "last_run_result": tc.get("lastRunResult") or "",
        "last_run_date": tc.get("lastRunDate") or "",
        "steps": steps_out,
        "zentao_url": zentao_url,
    }


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _extract_person_name(val: Any) -> str:
    """
    Zentao person fields may be a dict {"realname": "…", "account": "…"} or a string.
    """
    if not val:
        return ""
    if isinstance(val, dict):
        return val.get("realname") or val.get("account") or ""
    return str(val)


def normalize_resolved_build(value: Any) -> str:
    # Zentao uses zero as the empty build reference on some API versions.
    if value in (None, "", "0", 0):
        return ""
    if isinstance(value, dict):
        if value.get("name") or value.get("title"):
            return str(value.get("name") or value["title"]).strip()
        if "id" in value:
            return normalize_resolved_build(value["id"])
        value = [name or build_id for build_id, name in value.items()]
    if isinstance(value, list):
        names = [normalize_resolved_build(item) for item in value]
        return ", ".join(dict.fromkeys(name for name in names if name))
    return str(value).strip()


def _extract_build_name(val: Any) -> str:
    """
    openedBuild / resolvedBuild can be a build number string or a dict.
    """
    if not val:
        return ""
    if isinstance(val, dict):
        return val.get("name") or val.get("title") or ", ".join(str(v) for v in val.values() if v)
    if isinstance(val, list):
        return ", ".join(_extract_build_name(item) for item in val if item)
    return str(val)


def _extract_plan_name(val: Any) -> str:
    """
    plan can be a dict of {plan_id: plan_title} or a single value.
    """
    if not val:
        return ""
    if isinstance(val, dict):
        # May be {id: name} mapping
        parts = [str(v) for v in val.values() if v]
        return ", ".join(parts) if parts else ""
    return str(val)


def _extract_simple_value(val: Any) -> str:
    if not val:
        return ""
    if isinstance(val, dict):
        return val.get("name") or val.get("title") or val.get("realname") or val.get("account") or ", ".join(str(v) for v in val.values() if v)
    if isinstance(val, list):
        return ", ".join(_extract_simple_value(item) for item in val if item)
    return str(val)


def _safe_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _normalize_zentao_url(base_url: str, raw_url: Any) -> str:
    text = str(raw_url or "").strip()
    if not text:
        return ""
    if text.startswith(("http://", "https://")):
        return text
    if not base_url:
        return text
    if text.startswith("/"):
        return f"{base_url.rstrip('/')}{text}"
    return f"{base_url.rstrip('/')}/{text.lstrip('/')}"


def _guess_file_url_from_mapping(value: Any) -> str:
    for text in _iter_string_values(value):
        lowered = text.lower()
        if lowered.startswith(("http://", "https://", "/")):
            return text
        if any(token in lowered for token in ("/file-", "download", "preview", "imgproxy.php", "thumb")):
            return text
        if any(lowered.endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg")):
            return text
    return ""


def _iter_string_values(value: Any) -> list[str]:
    results: list[str] = []
    if isinstance(value, dict):
        for item in value.values():
            results.extend(_iter_string_values(item))
    elif isinstance(value, list):
        for item in value:
            results.extend(_iter_string_values(item))
    elif isinstance(value, str):
        text = value.strip()
        if text:
            results.append(text)
    return results


def _is_image_file(name: Any, *, extension: str = "", mime: Any = None) -> bool:
    mime_text = str(mime or "").strip().lower()
    if mime_text.startswith("image/"):
        return True
    ext = str(extension or "").strip().lower().lstrip(".")
    if not ext:
        text = str(name or "").strip().lower()
        if "." in text:
            ext = text.rsplit(".", 1)[-1]
    return ext in {"png", "jpg", "jpeg", "gif", "bmp", "webp", "svg"}


__all__ = [
    "normalize_actions",
    "normalize_bug",
    "normalize_bug_detail",
    "normalize_story",
    "normalize_story_detail",
    "normalize_testcase_detail",
]
