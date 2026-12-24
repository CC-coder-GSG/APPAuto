"""预览里的所属模块：禅道内部编号 → 模块名称（2026-12-24）。

禅道详情和历史记录只给模块编号。名称取自禅道自己的页面数据，与禅道网页上看到的一致：
  - 当前模块：详情页 JSON 的 modulePath；
  - 其余（修改前的模块等）：建单页 JSON 的模块下拉 {编号: "/一级/二级"}。
只有确实出现编号时才读取，并按账号缓存（不同账号能看到的产品不同）。
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from sqlalchemy.orm import Session

from app.models import SoftwareProduct, Version, VersionType
from app.services.zentao_normalizer import _is_id_like, _module_path_label, _rows

logger = logging.getLogger(__name__)

_TTL = 600.0
_RECHECK = 60.0  # 缓存里没有要找的模块时，超过这个时间就重新读取（可能是刚建的模块）
_WAIT = 6.0      # 预览最多为模块名称多等这么久；超时后后台继续读完并写入缓存，下次打开即可显示
_CACHE: dict[tuple, tuple[float, dict[int, str]]] = {}
_LOCK = threading.Lock()
_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="zt-module-name")


def _int(value: Any) -> int:
    if isinstance(value, dict):
        value = value.get("id")
    text = str(value or "").strip()
    return int(text) if text.isdecimal() else 0


def _parse_menu(page: Any) -> dict[int, str]:
    if not isinstance(page, dict):
        return {}
    page = page["data"] if isinstance(page.get("data"), dict) else page
    menu = next((page[k] for k in ("moduleOptionMenu", "modulePairs", "modules") if isinstance(page.get(k), dict)), {})
    names = {}
    for key, value in menu.items():
        name = str((value.get("name") if isinstance(value, dict) else value) or "").strip()
        label = " / ".join(part.strip() for part in name.split("/") if part.strip())
        if _int(key) and label:
            names[_int(key)] = label
    return names


def _load(key: tuple, get_page: Callable[[str], Any]) -> dict[int, str]:
    names = _parse_menu(get_page(key[-1]))
    if names:
        with _LOCK:
            if len(_CACHE) >= 256:
                _CACHE.clear()
            _CACHE[key] = (time.monotonic(), names)
    return names


def _menu(scope: tuple, path: str, wanted: set[int], get_page, deadline: float) -> dict[int, str]:
    key = (*scope, path)
    with _LOCK:
        at, names = _CACHE.get(key, (0.0, {}))
    age = time.monotonic() - at
    if names and age < _TTL and (wanted <= names.keys() or age < _RECHECK):
        return names
    try:
        return _POOL.submit(_load, key, get_page).result(timeout=max(0.0, deadline - time.monotonic())) or names
    except Exception as exc:  # noqa: BLE001 — 名称取不到不影响预览
        logger.info("zentao module names unavailable path=%s err=%s", path, type(exc).__name__)
        return names


def _products_of_execution(db: Session | None, execution_id: int) -> list[int]:
    if db is None or not execution_id:
        return []
    return [pid for (pid,) in db.query(SoftwareProduct.zentao_product_id).join(
        Version, Version.software_id == SoftwareProduct.id).filter(
        Version.version_type == VersionType.MAJOR, Version.zentao_execution_id == execution_id,
        SoftwareProduct.zentao_product_id.isnot(None)).distinct()]


def _paths(db: Session | None, kind: str, raw: dict, changes: list[dict]):
    """可能包含这些模块的下拉来源，按命中可能性排列。改过产品 / 执行时，旧模块要到原来的产品 / 执行里找。"""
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


def fill_module_names(detail: dict, raw: dict, kind: str, *, get_page: Callable[[str], Any],
                      scope: tuple, db: Session | None = None) -> dict:
    """把 detail 里的 module 和 actions[].changes 的模块编号换成名称（原地修改）。kind：bug / task / case。"""
    try:
        changes = [c for a in detail.get("actions") or [] for c in a.get("changes") or []]
        slots = [(c, side) for c in changes if c["field"] == "module" for side in ("old", "new")]
        slots = [(row, side) for row, side in [(detail, "module"), *slots] if _is_id_like(row.get(side))]
        if not slots:
            return detail
        names: dict[int, str] = {}
        path = _rows(raw.get("modulePath"))
        if path and _int(path[-1]):
            names[_int(path[-1])] = _module_path_label(path)
        wanted = {_int(row[side]) for row, side in slots} - {0}
        deadline = time.monotonic() + _WAIT
        for source in _paths(db, kind, raw, changes) if wanted - names.keys() else ():
            names = {**_menu(scope, source, wanted - names.keys(), get_page, deadline), **names}
            if wanted <= names.keys():
                break
        for row, side in slots:
            module_id = _int(row[side])
            row[side] = (names.get(module_id) or f"模块 #{module_id}（名称未获取到）") if module_id else "未指定模块"
    except Exception as exc:  # noqa: BLE001 — 名称解析失败时保留编号，不影响预览
        logger.warning("zentao module name resolve failed: %s", exc)
    return detail


def fill_with_client(detail: dict, raw: dict, kind: str, client, db: Session | None = None) -> dict:
    return fill_module_names(detail, raw, kind, get_page=lambda path: client.get_page(path), db=db,
                             scope=(getattr(client, "base_url", ""), str(getattr(client, "account", "")).lower()))
