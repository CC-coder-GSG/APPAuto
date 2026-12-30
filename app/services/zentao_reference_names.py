"""预览里的禅道内部编号 → 名称：所属模块、产品、项目、执行、计划、影响 / 解决版本（2026-12-24）。

禅道详情和历史记录里这些字段常常只有编号。名称依次取自：
  1. 本地已同步的产品、执行、计划、小版本；
  2. 禅道建单页 JSON 的下拉数据（一次带齐全部字段，模块为 {编号: "/一级/二级"}）；
  3. 按编号读单个对象（下拉里没有已关闭的执行、计划），模块没有这种接口。
只有确实出现编号时才读取，并按账号缓存（不同账号能看到的产品不同）。
"""
from __future__ import annotations

import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from sqlalchemy.orm import Session

from app.models import Requirement, SoftwareProduct, Version, VersionType
from app.services.zentao_build_names import _local_names_for, clean_build_name
from app.services.zentao_normalizer import _module_path_label, _rows

logger = logging.getLogger(__name__)

# 字段 → 名称类别
_FIELDS = {"module": "module", "product": "product", "project": "project", "execution": "execution", "plan": "plan",
           "openedBuild": "build", "resolvedBuild": "build"}
_OVERVIEW = ("module", "product", "project", "execution")
_LABEL = {"module": "模块", "product": "产品", "project": "项目", "execution": "执行", "plan": "计划", "build": "版本"}
_MENU_KEYS = {"module": ("moduleOptionMenu", "modulePairs", "modules"), "product": ("products",), "project": ("projects",),
              "execution": ("executions",), "plan": ("plans",), "build": ("builds",)}
_SINGLE = {"product": ("products", "product"), "project": ("projects", "project"),
           "execution": ("executions", "execution"), "plan": ("productplans", "plan")}
_PLAN_SUFFIX = re.compile(r"\s*(?:\[[^\[\]]*~[^\[\]]*\]|待定)\s*$")  # 计划下拉在标题后附带起止日期或「待定」

_TTL = 600.0
_SINGLE_TTL = 86400.0  # 单个对象的名称很少变；预览开了很久再提交备注时也还能用
_RECHECK = 60.0  # 缓存里没有要找的编号时，超过这个时间就重新读取（可能是刚建的）
_WAIT = 6.0      # 预览最多为名称多等这么久；超时后后台继续读完并写入缓存，下次打开即可显示
_MAX_SINGLE = 8
Names = dict[str, dict[int, str]]
_CACHE: dict[tuple, tuple[float, Names]] = {}
_LOCK = threading.Lock()
_POOL = ThreadPoolExecutor(max_workers=6, thread_name_prefix="zt-ref-name")


def _int(value: Any) -> int:
    if isinstance(value, dict):
        value = value.get("id")
    text = str(value or "").strip()
    return int(text) if text.isdecimal() else 0


def _tokens(value: Any, kind: str) -> list[str] | None:
    """「591」「,591,652,」「trunk,5432」→ 编号列表；已经是名称的返回 None。"""
    parts = [p.strip() for p in str(value or "").split(",") if p.strip()]
    ok = parts and all(p.isdecimal() or (kind == "build" and p.lower() == "trunk") for p in parts)
    return [p for p in parts if not p.isdecimal() or int(p)] if ok else None


def _clean(kind: str, name: Any, projects: dict[int, str] | None = None) -> str:
    name = str(name or "").strip()
    if kind == "module":
        return " / ".join(part.strip() for part in name.split("/") if part.strip())
    if kind == "plan":
        return _PLAN_SUFFIX.sub("", name) or name
    if kind == "build":
        return clean_build_name(name)
    if kind == "execution":  # 下拉里是「项目/执行」，项目另有一栏，只留执行名
        head, _, tail = name.strip("/").partition("/")
        return tail.strip() if tail and head in (projects or {}).values() else name.strip("/")
    return name


def _merge(into: Names, more: Names) -> None:
    for kind, rows in more.items():
        into[kind] = {**rows, **into.get(kind, {})}


def _gaps(need: dict[str, set[int]], names: Names) -> dict[str, set[int]]:
    return {kind: left for kind, ids in need.items() if (left := ids - names.get(kind, {}).keys())}


# ── 本地名称 ─────────────────────────────────────────────────
def _local(db: Session | None, need: dict[str, set[int]]) -> Names:
    if db is None:
        return {}
    names: Names = {}
    if ids := need.get("product"):
        names["product"] = dict(db.query(SoftwareProduct.zentao_product_id, SoftwareProduct.name).filter(
            SoftwareProduct.zentao_product_id.in_(ids)).all())
    if ids := need.get("execution"):
        rows = db.query(Version.zentao_execution_id, Version.zentao_execution_name_cache).filter(
            Version.version_type == VersionType.MAJOR, Version.zentao_execution_id.in_(ids)).all()
        names["execution"] = {i: name.strip() for i, name in rows if name and name.strip()}
    if ids := need.get("plan"):
        rows = db.query(Requirement.zentao_plan_id, Requirement.zentao_plan_title_cache).filter(
            Requirement.zentao_plan_id.in_(ids)).distinct().all()
        names["plan"] = {i: title.strip() for i, title in rows if title and title.strip() and not _tokens(title, "plan")}
    if ids := need.get("build"):
        names["build"] = _local_names_for(db, sorted(ids))
    return names


def _products_of_execution(db: Session | None, execution_id: int) -> list[int]:
    if db is None or not execution_id:
        return []
    return [pid for (pid,) in db.query(SoftwareProduct.zentao_product_id).join(
        Version, Version.software_id == SoftwareProduct.id).filter(
        Version.version_type == VersionType.MAJOR, Version.zentao_execution_id == execution_id,
        SoftwareProduct.zentao_product_id.isnot(None)).distinct()]


# ── 禅道建单页下拉 ───────────────────────────────────────────
def _parse_menu(page: Any) -> Names:
    if not isinstance(page, dict):
        return {}
    page = page["data"] if isinstance(page.get("data"), dict) else page
    names: Names = {}
    for kind, keys in _MENU_KEYS.items():  # 项目排在执行前面，执行名要用它去掉项目前缀
        menu = next((page[k] for k in keys if isinstance(page.get(k), (dict, list)) and page[k]), {})
        pairs = menu.items() if isinstance(menu, dict) else [(r.get("value"), r.get("text")) for r in menu if isinstance(r, dict)]
        rows = {}
        for key, value in pairs:
            name = _clean(kind, value.get("name") if isinstance(value, dict) else value, names.get("project"))
            if _int(key) and name:
                rows[_int(key)] = name
        if rows:
            names[kind] = rows
    product = page.get("product")  # 产品下拉只列一部分，当前产品单独给出
    if isinstance(product, dict) and _int(product) and product.get("name"):
        names.setdefault("product", {})[_int(product)] = str(product["name"]).strip()
    return names


def _remember(key: tuple, names: Names) -> None:
    with _LOCK:
        if len(_CACHE) >= 512:
            _CACHE.clear()
        _CACHE[key] = (time.monotonic(), names)


def _cached(key: tuple, ttl: float = _TTL) -> tuple[float, Names]:
    with _LOCK:
        at, names = _CACHE.get(key, (0.0, {}))
    age = time.monotonic() - at
    return (age, names) if names and age < ttl else (ttl, {})


def _load_menu(key: tuple, get_page: Callable[[str], Any]) -> Names:
    names = _parse_menu(get_page(key[-1]))
    if names:
        _remember(key, names)
    return names


def _menu_paths(db: Session | None, kind: str, raw: dict, changes: list[dict]):
    """可能包含这些编号的页面，按命中可能性排列。改过产品 / 执行时，旧值要到原来的产品 / 执行里找。"""
    def ids(field: str) -> list[int]:
        values = [_int(raw.get(field)), *(_int(c[side]) for c in changes if c["field"] == field for side in ("old", "new"))]
        return [v for v in dict.fromkeys(values) if v][:4]

    products = ids("product")
    if kind == "case":
        yield from (f"testcase-create-{pid}.json" for pid in products)
    elif kind == "task":
        executions = ids("execution")
        yield from (f"task-create-{eid}.json" for eid in executions)
        products = list(dict.fromkeys([*products, *(p for eid in executions for p in _products_of_execution(db, eid))]))
    yield from (f"bug-create-{pid}-0.json" for pid in products)


def _from_menus(need, names: Names, paths: list[str], scope: tuple, get_page, deadline: float) -> None:
    for path in paths:
        gaps = _gaps(need, names)
        if not gaps:
            return
        age, menu = _cached((*scope, path))
        if not menu or (_gaps(gaps, menu) and age >= _RECHECK):
            try:
                menu = _POOL.submit(_load_menu, (*scope, path), get_page).result(
                    timeout=max(0.0, deadline - time.monotonic())) or menu
            except Exception as exc:  # noqa: BLE001 — 名称取不到不影响预览
                logger.info("zentao names unavailable path=%s err=%s", path, type(exc).__name__)
        _merge(names, menu)


# ── 按编号读单个对象 ─────────────────────────────────────────
def _load_single(key: tuple, client) -> str:
    kind, object_id = key[-2:]
    if kind == "build":
        row = client.get_build(object_id)
    else:
        collection, resource = _SINGLE[kind]
        row = client.get(f"{collection}/{object_id}")
        row = row.get(resource) if isinstance(row, dict) and isinstance(row.get(resource), dict) else row
    if not isinstance(row, dict) or _int(row) != object_id:
        return ""
    name = _clean(kind, row.get("name") or row.get("title"))
    if name:
        _remember(key, {kind: {object_id: name}})
    return name


def _from_singles(need, names: Names, scope: tuple, client, deadline: float) -> None:
    pending = {}
    for kind, ids in _gaps(need, names).items():
        for object_id in sorted(ids) if kind != "module" else ():
            key = (*scope, kind, object_id)
            _, hit = _cached(key, _SINGLE_TTL)
            if hit:
                _merge(names, hit)
            elif client is not None and len(pending) < _MAX_SINGLE:
                pending[key] = _POOL.submit(_load_single, key, client)
    for (*_, kind, object_id), future in pending.items():
        try:
            name = future.result(timeout=max(0.0, deadline - time.monotonic()))
        except Exception as exc:  # noqa: BLE001
            logger.info("zentao %s #%s name unavailable: %s", kind, object_id, type(exc).__name__)
            continue
        if name:
            _merge(names, {kind: {object_id: name}})


# ── 入口 ─────────────────────────────────────────────────────
def fill_reference_names(detail: dict, raw: dict, kind: str, *, get_page: Callable[[str], Any], scope: tuple,
                         db: Session | None = None, client=None) -> dict:
    """把概览字段和 actions[].changes 里的编号换成名称（原地修改）。kind：bug / task / case。

    client 为 None 时不按编号读单个对象，只用本地数据、下拉和已有缓存。
    """
    try:
        slots = []  # (所在字典, 键, 类别, 编号列表)
        for field in _OVERVIEW:
            if (ids := _tokens(detail.get(field), _FIELDS[field])) is not None:
                slots.append((detail, field, _FIELDS[field], ids))
        changes = []
        for action in detail.get("actions") or []:
            kept = []
            for change in action.get("changes") or []:
                ref = _FIELDS.get(change["field"])
                sides = {side: _tokens(change[side], ref) for side in ("old", "new")} if ref else {}
                if ref and ref != "module" and all(ids is not None or not change[side] for side, ids in sides.items()) \
                        and (sides["old"] or []) == (sides["new"] or []):
                    continue  # 「空」与「0」、「591」与「,591,」是同一个值，等于没改
                kept.append(change)
                slots += [(change, side, ref, ids) for side, ids in sides.items() if ids is not None]
            if action.get("changes"):
                action["changes"] = kept
            changes += kept
        if not slots:
            return detail

        need: dict[str, set[int]] = {}
        for _, _, ref, ids in slots:
            need.setdefault(ref, set()).update(int(i) for i in ids if i.isdecimal())
        names = _local(db, need)
        path = _rows(raw.get("modulePath"))
        if path and _int(path[-1]):
            _merge(names, {"module": {_int(path[-1]): _module_path_label(path)}})
        if _gaps(need, names):
            deadline = time.monotonic() + _WAIT
            paths = list(_menu_paths(db, kind, raw, changes))
            # 建单页一次可能要几秒：先只为模块加载（顺带得到其余名称），剩下的按编号读，还缺的再查其他建单页
            _from_menus({"module": need.get("module", set())}, names, paths, scope, get_page, deadline)
            _from_singles(need, names, scope, client, deadline)
            _from_menus(need, names, paths, scope, get_page, deadline)

        for row, key, ref, ids in slots:
            labels = ["主干" if not i.isdecimal() else names.get(ref, {}).get(int(i)) or f"{_LABEL[ref]} #{i}（名称未获取到）" for i in ids]
            row[key] = "、".join(dict.fromkeys(labels)) or ("未指定模块" if ref == "module" and row is not detail else "")
    except Exception as exc:  # noqa: BLE001 — 名称解析失败时保留编号，不影响预览
        logger.warning("zentao reference name resolve failed: %s", exc)
    return detail


def fill_with_client(detail: dict, raw: dict, kind: str, client, db: Session | None = None) -> dict:
    return fill_reference_names(detail, raw, kind, get_page=lambda path: client.get_page(path), db=db, client=client,
                                scope=(getattr(client, "base_url", ""), str(getattr(client, "account", "")).lower()))
