"""
Zentao version sync service.

Pulls executions and builds from Zentao and upserts them into the
local Version table as MAJOR / MINOR versions.

Naming rules
------------
- Pure sXXXX (only digits after 's', no suffix) → V4.0.3.x  (human-readable)
- sXXXX with ANY suffix, or names with no sXXXX prefix → original name as-is

Upsert strategy (avoids duplication)
-------------------------------------
For MAJOR versions:
  1. Look up by zentao_execution_id (precise, survives renames)
  2. Fall back to version_no + software_id (links manually-created versions)
  Matched rows follow Zentao: they are renamed when the execution is renamed, and
  moved back when an earlier sync filed them under another software (see _find_strays).

For MINOR versions:
  1. Look up by zentao_build_id
  2. Fall back to version_no + parent_id
"""
from __future__ import annotations

import asyncio
import html
import logging
import re
import time
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from app.core.db_lifecycle import release_read_transaction
from app.models import FeatureTreeNode, SoftwareProduct, TaskBoardTask, Version, VersionType
from app.models.user_zentao_binding import UserZentaoBinding
from app.services.zentao_auth_service import get_valid_token
from app.services.zentao_client_service import ZentaoClient
from app.services.zentao_utils import is_placeholder_name, normalize_version_name

logger = logging.getLogger(__name__)

_MAX_CONCURRENCY = 5
# 解析禅道产品时最多查看的执行详情数（同一项目下各执行挂的是同一产品）。
# 原先逐个请求全部历史执行（Survey Master 5.0 有 137 个，约 2.5 分钟），
# 而禅道 v2 执行详情常常不带 products，等于每次都白跑一整圈。
_PRODUCT_PROBE_LIMIT = 5
_PURE_S_PATTERN = re.compile(r'^s(\d{4,})$', re.IGNORECASE)
_PURE_V_PATTERN = re.compile(r'^V\d+(\.\d+)+$', re.IGNORECASE)


class VersionSyncError(Exception):
    """同步没法进行，且没有写入任何版本；message 可直接给用户看。"""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


_RETRY_DELAY_SECONDS = 0.5


def _read(fetch, *args):
    """只读拉取，失败重试一次：禅道并发时偶尔对个别请求回 401 / 5xx，同批其他请求正常。"""
    try:
        return fetch(*args)
    except Exception as exc:
        logger.info('sync_versions: retry %s%s after %s', getattr(fetch, '__name__', 'fetch'), args, exc)
        time.sleep(_RETRY_DELAY_SECONDS)
        return fetch(*args)


def _clean_name(value) -> str:
    """禅道有的接口会把名称做 HTML 转义（管理&amp;产品），入库前还原。"""
    return html.unescape(str(value or '')).strip()


def _as_int(value) -> int | None:
    """禅道 v2 列表里的 id 是字符串（"1647"）。直接拿去和整型列比较，
    SQLAlchemy + psycopg3 会渲染成 ``integer = $1::VARCHAR``，PostgreSQL 报
    「操作符不存在」（SQLite 宽松比较，所以迁移前一直没暴露）。入库/查询前统一转 int。"""
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _execution_to_version_no(name: str) -> str:
    """
    Convert a Zentao execution name to a local major version_no.

    Only pure sXXXX (exactly 's' + 4+ digits, no suffix) is converted
    to V4.0.3.x format.  All other names are returned as-is.

    Examples:
        s4031     → V4.0.3.1
        s40318    → V4.0.3.18
        s40311    → V4.0.3.11
        s4030(V4.0.3.0) → s4030(V4.0.3.0)  (has suffix → original)
        s4030东南亚      → s4030东南亚        (has suffix → original)
        SDK              → SDK               (no sXXXX → original)
        外业测试          → 外业测试           (no sXXXX → original)
    """
    text = (name or '').strip()
    m = _PURE_S_PATTERN.match(text)
    if m:
        digits = m.group(1)
        a, b, c = digits[0], digits[1], digits[2]
        rest = digits[3:]
        if rest:
            return f'V{a}.{b}.{c}.{rest}'
        return f'V{a}.{b}.{c}'
    return text


@dataclass
class VersionSyncResult:
    created_major: list[str] = field(default_factory=list)
    updated_major: list[str] = field(default_factory=list)
    created_minor: list[str] = field(default_factory=list)
    updated_minor: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    zentao_products: list[dict] = field(default_factory=list)
    moved_major: list[str] = field(default_factory=list)
    renamed: list[str] = field(default_factory=list)
    renamed_software: dict | None = None
    failed: list[str] = field(default_factory=list)
    # 从哪些软件搬走了版本（通知这些软件的页面刷新）
    moved_from: set[int] = field(default_factory=set)
    # 非空表示什么都没写：该项目的版本主要在别的软件名下，要用户确认后再搬
    needs_confirm: dict | None = None

    @property
    def changed(self) -> bool:
        return bool(self.created_major or self.updated_major or self.created_minor or self.updated_minor)

    @property
    def summary(self) -> str:
        parts = [
            f"大版本 +{len(self.created_major)} 更新{len(self.updated_major)}",
            f"子版本 +{len(self.created_minor)} 更新{len(self.updated_minor)}",
        ]
        for label, rows in (("归位", self.moved_major), ("改名", self.renamed),
                            ("跳过", self.skipped), ("拉取失败", self.failed)):
            if rows:
                parts.append(f"{label} {len(rows)} 个")
        return "，".join(parts)

    def as_dict(self) -> dict:
        return {
            "created_major": self.created_major, "updated_major": self.updated_major,
            "created_minor": self.created_minor, "updated_minor": self.updated_minor,
            "moved_major": self.moved_major, "renamed": self.renamed,
            "renamed_software": self.renamed_software,
            "skipped": self.skipped, "failed": self.failed, "summary": self.summary,
        }


class ZentaoVersionSyncService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def get_accessible_projects(self, user_id: int) -> list[dict]:
        """Return list of Zentao projects the user can access."""
        client = self._get_client(user_id)
        if not client:
            return []
        try:
            projects = client.list_projects()
            return [
                {
                    'id': p['id'],
                    'name': p.get('name', ''),
                    'code': p.get('code', ''),
                    'status': p.get('status', ''),
                }
                for p in projects
                if p.get('id') and p.get('name')
            ]
        except Exception as exc:
            logger.warning('get_accessible_projects: %s', exc)
            return []

    async def sync_versions(
        self,
        user_id: int,
        software_id: int,
        zentao_project_id: int,
        sync_minor: bool = True,
        resolve_products: bool = False,
        move_from_other: bool = False,
    ) -> VersionSyncResult:
        """
        Sync MAJOR versions (executions) and optionally MINOR versions (builds).
        Returns a VersionSyncResult with counts of created / updated / skipped.

        ``resolve_products``：只有「新建软件」需要回填禅道产品；单纯同步版本不查，
        省掉一轮逐个请求执行详情。

        ``move_from_other``：用户已确认把该项目在其他软件名下的版本搬过来。没确认且
        该项目的版本主要在别的软件时，只返回 ``needs_confirm``，不写任何数据。
        """
        result = VersionSyncResult()
        client = self._get_client(user_id)
        if not client:
            logger.warning('sync_versions: no client for user_id=%s', user_id)
            raise VersionSyncError('无法登录禅道，请先绑定禅道账号或检查账号密码', 400)
        software = self.db.get(SoftwareProduct, software_id)
        product_id = software.zentao_product_id if software else None
        # 下面要等禅道好几轮网络请求：先把只读事务还给连接池，
        # 避免整次同步占着一个数据库连接（线上日志见过 205s）。
        release_read_transaction(self.db)

        # ── Step 1: fetch executions ──────────────────────────────────────
        # 用客户端的 list_project_executions（status=all + 分页）拉全部执行，
        # 否则禅道默认会丢掉 closed/suspended 状态的执行（s4031定制 就因此漏拉）。
        try:
            executions = await asyncio.to_thread(
                _read,
                client.list_project_executions,
                zentao_project_id,
                200,
                'all',
            )
        except Exception as exc:
            logger.warning('sync_versions: fetch executions failed: %s', exc)
            raise VersionSyncError(f'从禅道拉取迭代列表失败，本次未同步：{exc}') from exc
        projects, products = await asyncio.to_thread(self._fetch_names, client, bool(product_id))
        project_name = projects.get(zentao_project_id, '')

        if resolve_products:
            result.zentao_products = await asyncio.to_thread(
                self._resolve_products_from_executions,
                client,
                executions,
            )

        # ── Step 2: upsert major versions ─────────────────────────────────
        strays, own_count = self._find_strays(software_id, executions)
        if strays and not move_from_other and own_count <= len(strays):
            result.needs_confirm = self._describe_strays(strays, project_name)
            return result
        for major in strays:
            self._move_major(major, software_id, result)

        exec_id_to_major: dict[int, Version] = {}
        for exc_row in executions:
            exec_id = _as_int(exc_row.get('id'))
            exec_name = _clean_name(exc_row.get('name'))
            if not exec_id or not exec_name:
                continue

            version_no = _execution_to_version_no(exec_name)
            if not version_no:
                result.skipped.append(exec_name)
                continue

            major = self._upsert_major(
                version_no=version_no,
                software_id=software_id,
                zentao_execution_id=exec_id,
                zentao_execution_name_cache=exec_name,
                result=result,
            )
            if major:
                exec_id_to_major[exec_id] = major

        # 改名被挡住时保留旧名缓存，等重名解决后下次同步还能跟上
        if not software or self._follow_software_name(
                software, {zentao_project_id: project_name}, products, result):
            for major in exec_id_to_major.values():
                major.zentao_project_id = zentao_project_id
                if project_name:
                    major.zentao_project_name_cache = project_name
        self.db.flush()  # populate Version.id for newly created majors

        if not sync_minor or not exec_id_to_major:
            self._commit()
            self._publish_software_rename(result)
            return result

        # ── Step 3: fetch builds concurrently and upsert minor versions ───
        sem = asyncio.Semaphore(_MAX_CONCURRENCY)

        async def _sync_one_execution(exec_id: int, major: Version) -> None:
            async with sem:
                try:
                    rows = await asyncio.to_thread(_read, client.list_execution_builds, exec_id, 200)
                except Exception as exc:
                    logger.warning('sync_versions: builds exec_id=%s err=%s', exec_id, exc)
                    result.failed.append(f'{major.version_no} 的构建：{exc}')
                    return

                for b in rows:
                    build_id = _as_int(b.get('id'))
                    build_name = _clean_name(b.get('name'))
                    if not build_id or not build_name:
                        continue
                    version_no = normalize_version_name(build_name) or build_name
                    # DB mutations happen in the event loop (not in the thread).
                    # 单条 upsert 失败不应阻塞整次同步 — 记日志 + 跳过即可。
                    try:
                        self._upsert_minor(
                            version_no=version_no,
                            parent_id=major.id,
                            software_id=major.software_id,
                            zentao_build_id=build_id,
                            zentao_build_name_cache=build_name,
                            result=result,
                        )
                    except Exception as exc:
                        logger.warning(
                            'sync_versions: upsert minor failed exec=%s build=%s name=%s err=%s',
                            exec_id, build_id, build_name, exc,
                        )
                        result.skipped.append(f'{build_name} (exec={exec_id})')

        await asyncio.gather(*[
            _sync_one_execution(exec_id, major)
            for exec_id, major in exec_id_to_major.items()
        ])

        self._commit()
        self._publish_software_rename(result)
        return result

    def refresh_names(self, user_id: int) -> list[dict]:
        """只核对改名（夜间对账用）：返回跟随禅道改了名的软件。"""
        client = self._get_client(user_id)
        if not client:
            return []
        release_read_transaction(self.db)
        projects, products = self._fetch_names(client, True)
        renamed, blocked = [], set()
        for software in self.db.query(SoftwareProduct).order_by(SoftwareProduct.id.asc()).all():
            result = VersionSyncResult()
            if not self._follow_software_name(software, projects, products, result):
                blocked.add(software.id)
            if result.renamed_software:
                renamed.append(result.renamed_software)
        for major in self.db.query(Version).filter(Version.zentao_project_id.in_(list(projects))).all():
            if major.software_id not in blocked:
                major.zentao_project_name_cache = projects[major.zentao_project_id]
        self._commit()
        for item in renamed:
            self._publish_software_rename(VersionSyncResult(renamed_software=item))
        return renamed

    def reconcile_execution_minors(
        self,
        client: ZentaoClient,
        *,
        software_id: int,
        parent_id: int,
        zentao_execution_id: int,
    ) -> VersionSyncResult:
        """
        Pull a single execution's builds from Zentao and upsert local MINOR
        versions under ``parent_id``.

        与 ``sync_versions`` 不同，本方法是**同步**的、接受一个已认证好的
        ``ZentaoClient``（通常是系统账号），且只处理单个执行——用于 Jenkins
        构建写回禅道之后立即对齐本地小版本（webhook 没有用户级禅道绑定）。

        幂等：按 ``zentao_build_id`` / ``version_no+parent`` 命中已有行只更新；
        占位 build（名字带 xxxx）不算真实小版本，跳过。
        """
        result = VersionSyncResult()
        try:
            builds = client.list_execution_builds(zentao_execution_id, limit=500) or []
        except Exception as exc:
            logger.warning(
                "reconcile_execution_minors: list builds exec=%s failed: %s",
                zentao_execution_id, exc,
            )
            return result

        for b in builds:
            build_id = _as_int(b.get("id"))
            build_name = (b.get("name") or "").strip()
            if not build_id or not build_name:
                continue
            if is_placeholder_name(build_name):
                continue
            version_no = normalize_version_name(build_name) or build_name
            try:
                self._upsert_minor(
                    version_no=version_no,
                    parent_id=parent_id,
                    software_id=software_id,
                    zentao_build_id=build_id,
                    zentao_build_name_cache=build_name,
                    result=result,
                )
            except Exception as exc:
                logger.warning(
                    "reconcile_execution_minors: upsert minor failed exec=%s build=%s name=%s err=%s",
                    zentao_execution_id, build_id, build_name, exc,
                )
                result.skipped.append(f"{build_name} (exec={zentao_execution_id})")

        try:
            self.db.commit()
        except Exception as exc:
            logger.warning("reconcile_execution_minors: commit failed (%s)", exc)
            self.db.rollback()
        return result

    def _commit(self) -> None:
        """提交失败时整批都回滚了，必须如实报错，不能当成“部分跳过”。"""
        try:
            self.db.commit()
        except Exception as exc:
            self.db.rollback()
            logger.exception('sync_versions: commit failed')
            raise VersionSyncError('写入版本时发生冲突，本次未写入任何版本，请重试', 409) from exc

    # ------------------------------------------------------------------
    # 归属与改名
    # ------------------------------------------------------------------

    @staticmethod
    def _fetch_names(client: ZentaoClient, with_products: bool) -> tuple[dict[int, str], dict[int, str]]:
        """禅道当前的项目名、产品名。拿不到只影响改名跟随，不影响同步版本。"""
        def names(rows) -> dict[int, str]:
            pairs = ((_as_int(row.get('id')), _clean_name(row.get('name'))) for row in rows)
            return {i: name for i, name in pairs if i and name}

        projects: dict[int, str] = {}
        products: dict[int, str] = {}
        try:
            projects = names(_read(client.list_projects, 500))
            if with_products:
                products = names(_read(client.list_products, 500))
        except Exception as exc:
            logger.warning('sync_versions: fetch project/product names failed: %s', exc)
        return projects, products

    def _find_strays(self, software_id: int, executions: list[dict]) -> tuple[list[Version], int]:
        """
        该项目的大版本里挂在其他软件名下的，以及已在当前软件名下的数量。

        来源是选错软件时的同步：已有版本不动，只有新出现的迭代被建到选错的软件下
        （ComNav Lidar Solution 的 s2000 就这样进了 Survey Master）。
        """
        exec_ids = [i for i in (_as_int(e.get('id')) for e in executions) if i]
        rows = (
            self.db.query(Version)
            .filter(Version.version_type == VersionType.MAJOR, Version.zentao_execution_id.in_(exec_ids))
            .order_by(Version.id.asc())
            .all()
        )
        own = {v.zentao_execution_id for v in rows if v.software_id == software_id}
        strays = {}
        for v in rows:
            if v.zentao_execution_id not in own:
                strays.setdefault(v.zentao_execution_id, v)
        return list(strays.values()), len(own)

    def _software_names(self) -> dict[int, str]:
        return {i: name for i, name in self.db.query(SoftwareProduct.id, SoftwareProduct.name).all()}

    def _describe_strays(self, strays: list[Version], project_name: str) -> dict:
        names = self._software_names()
        groups: dict[int | None, list[str]] = {}
        for v in strays:
            groups.setdefault(v.software_id, []).append(v.version_no)
        return {
            'project_name': project_name,
            'softwares': [
                {'id': sid, 'name': names.get(sid, '未归属软件'), 'versions': versions}
                for sid, versions in groups.items()
            ],
        }

    def _name_taken(self, version_no: str, version_type: VersionType, software_id: int, exclude_id: int) -> bool:
        self.db.flush()  # autoflush=False：先让本批新增 / 改名对查询可见
        return self.db.query(Version.id).filter(
            Version.version_no == version_no, Version.version_type == version_type,
            Version.software_id == software_id, Version.id != exclude_id,
        ).first() is not None

    def _move_major(self, major: Version, software_id: int, result: VersionSyncResult) -> None:
        """把大版本连同子版本搬到 software_id；需求、Bug 等挂在版本 id 上，会跟着走。"""
        source_id = major.software_id
        if self._name_taken(major.version_no, VersionType.MAJOR, software_id, major.id):
            result.skipped.append(f'{major.version_no}：当前软件已有同名大版本，未搬移')
            return
        major.software_id = software_id
        for child in self.db.query(Version).filter(Version.parent_id == major.id).all():
            if child.software_id == software_id:
                continue
            if self._name_taken(child.version_no, VersionType.MINOR, software_id, child.id):
                result.skipped.append(f'{child.version_no}：当前软件已有同名子版本，未搬移')
                continue
            child.software_id = software_id
        self.db.query(TaskBoardTask).filter(
            TaskBoardTask.major_version_id == major.id, TaskBoardTask.software_id == source_id,
        ).update({TaskBoardTask.software_id: software_id}, synchronize_session=False)
        self.db.flush()
        if source_id:
            result.moved_from.add(source_id)
        source = self._software_names().get(source_id, '未归属软件')
        logger.info('sync_versions: move major id=%s software %s -> %s', major.id, source_id, software_id)
        result.moved_major.append(f'{major.version_no}（原在「{source}」）')

    def _follow_major_name(self, v: Version, version_no: str, result: VersionSyncResult) -> None:
        """
        禅道迭代改名后大版本跟着改。V4.0.3.0 这种人工整理过的版本号保留，
        除非它本来就是由旧迭代名换算来的（s4031 → V4.0.3.1）。
        须在刷新 zentao_execution_name_cache 之前调用。
        """
        if v.version_no == version_no:
            return
        from_zentao = v.version_no == _execution_to_version_no(_clean_name(v.zentao_execution_name_cache))
        if _PURE_V_PATTERN.match(v.version_no) and not from_zentao:
            return
        if self._name_taken(version_no, VersionType.MAJOR, v.software_id, v.id):
            result.skipped.append(f'{v.version_no}：禅道已改名为 {version_no}，但已有同名大版本，未改名')
            return
        result.renamed.append(f'{v.version_no} → {version_no}')
        v.version_no = version_no

    def _follow_software_name(
        self, software: SoftwareProduct, projects: dict[int, str], products: dict[int, str], result: VersionSyncResult,
    ) -> bool:
        """
        禅道项目 / 产品改名后软件跟着改。只有软件名原本就等于禅道旧名时才跟随，
        用户自己起的名字（Survey Master ← 项目 Survey Master 5.0）不动。
        须在刷新各名称缓存之前调用；返回 False 表示该改名但被挡住了。
        """
        old = software.name
        target = ''
        cached = (
            self.db.query(Version.zentao_project_id, Version.zentao_project_name_cache)
            .filter(Version.software_id == software.id, Version.zentao_project_id.in_(list(projects)))
            .distinct().all()
        )
        for project_id, name in cached:
            if name == old and projects.get(project_id):
                target = projects[project_id]
        product_name = products.get(software.zentao_product_id or 0, '')
        if not target and product_name and software.zentao_product_name_cache == old:
            target = product_name
        # 项目与产品名常常只差大小写（ComNav / Comnav），以项目写法为准
        linked = {project_id for project_id, _ in cached} | (set(projects) if len(projects) == 1 else set())
        for project_id in linked:
            if projects.get(project_id, '').casefold() == (target or old).casefold():
                target = projects[project_id]
        if not target or target == old:
            if product_name:
                software.zentao_product_name_cache = product_name
            return True
        taken = self.db.query(SoftwareProduct.id).filter(
            SoftwareProduct.name == target, SoftwareProduct.id != software.id).first()
        if taken or len(target) > 120:
            result.skipped.append(f'软件「{old}」：禅道已改名为「{target}」，但{"已有同名软件" if taken else "名称过长"}，未改名')
            return False
        software.name = target
        if product_name:
            software.zentao_product_name_cache = product_name
        # 功能图谱根节点名取自软件名
        self.db.query(FeatureTreeNode).filter(
            FeatureTreeNode.software_id == software.id, FeatureTreeNode.is_root.is_(True), FeatureTreeNode.name == old,
        ).update({FeatureTreeNode.name: target}, synchronize_session=False)
        self.db.flush()
        logger.info('sync_versions: rename software id=%s %r -> %r', software.id, old, target)
        result.renamed_software = {'id': software.id, 'old': old, 'name': target}
        return True

    @staticmethod
    def _publish_software_rename(result: VersionSyncResult) -> None:
        if not result.renamed_software:
            return
        try:
            from app.services.sse_service import sse_publish
            sse_publish('softwares_changed', {
                'software_id': result.renamed_software['id'], 'name': result.renamed_software['name'], 'reason': 'renamed',
            }, channels=['global'])
        except Exception as exc:  # noqa: BLE001
            logger.warning('publish softwares_changed failed: %s', exc)

    # ------------------------------------------------------------------
    # Upsert helpers
    # ------------------------------------------------------------------

    def _find_pending(
        self,
        version_type: VersionType,
        version_no: str,
        software_id: int,
    ) -> Version | None:
        """
        Session autoflush=False，两个 coroutine 在同一次 sync 里 add 同名 Version 时
        互相看不见对方的 pending insert，commit 时撞唯一约束。这里扫一遍 session.new
        把当前 batch 里已 add 但还没 flush 的同名行找出来，让后来者直接复用并更新。
        """
        for obj in list(self.db.new):
            if (
                isinstance(obj, Version)
                and obj.version_type == version_type
                and obj.version_no == version_no
                and obj.software_id == software_id
            ):
                return obj
        return None

    def _upsert_major(
        self,
        version_no: str,
        software_id: int,
        zentao_execution_id: int,
        zentao_execution_name_cache: str,
        result: VersionSyncResult,
    ) -> Version | None:
        zentao_execution_id = _as_int(zentao_execution_id)
        # 0. Pending insert in this session (autoflush=False guard)
        v = self._find_pending(VersionType.MAJOR, version_no, software_id)

        # 1. Precise match by Zentao execution ID
        if v is None:
            v = (
                self.db.query(Version)
                .filter(
                    Version.zentao_execution_id == zentao_execution_id,
                    Version.version_type == VersionType.MAJOR,
                )
                .order_by((Version.software_id == software_id).desc(), Version.id.asc())
                .first()
            )
            if v is not None and v.software_id != software_id:
                if v.software_id is not None:
                    return None  # 同名冲突没能搬过来，原因已记入 skipped
                v.software_id = software_id

        # 2. Fallback: match by version_no + software_id (links manual entries)
        if v is None:
            v = (
                self.db.query(Version)
                .filter(
                    Version.version_no == version_no,
                    Version.software_id == software_id,
                    Version.version_type == VersionType.MAJOR,
                )
                .first()
            )

        if v is not None:
            self._follow_major_name(v, version_no, result)
            v.zentao_execution_id = zentao_execution_id
            v.zentao_execution_name_cache = zentao_execution_name_cache
            result.updated_major.append(version_no)
            return v

        v = Version(
            version_no=version_no,
            version_type=VersionType.MAJOR,
            software_id=software_id,
            zentao_execution_id=zentao_execution_id,
            zentao_execution_name_cache=zentao_execution_name_cache,
        )
        self.db.add(v)
        result.created_major.append(version_no)
        return v

    def _upsert_minor(
        self,
        version_no: str,
        parent_id: int,
        software_id: int,
        zentao_build_id: int,
        zentao_build_name_cache: str,
        result: VersionSyncResult,
    ) -> Version | None:
        zentao_build_id = _as_int(zentao_build_id)
        # 0. Pending insert in this session (autoflush=False guard)
        v = self._find_pending(VersionType.MINOR, version_no, software_id)

        # 1. Precise match by Zentao build ID
        if v is None:
            v = (
                self.db.query(Version)
                .filter(
                    Version.zentao_build_id == zentao_build_id,
                    Version.version_type == VersionType.MINOR,
                )
                .first()
            )

        # 2. Fallback: match by version_no + parent_id
        if v is None:
            v = (
                self.db.query(Version)
                .filter(
                    Version.version_no == version_no,
                    Version.parent_id == parent_id,
                    Version.version_type == VersionType.MINOR,
                )
                .first()
            )

        # 3. Software fallback: a build may move between executions inside one
        #    software, but a same-named build in another software is unrelated.
        if v is None:
            v = (
                self.db.query(Version)
                .filter(
                    Version.version_no == version_no,
                    Version.version_type == VersionType.MINOR,
                    Version.software_id == software_id,
                )
                .first()
            )

        if v is not None:
            v.zentao_build_id = zentao_build_id
            v.zentao_build_name_cache = zentao_build_name_cache
            # 跟随禅道侧的归属：build 在禅道被搬到另一个执行后，本地 parent 也要跟着搬。
            # 否则按 zentao_build_id 命中后只更新名字，version 永远卡在旧 major 下，
            # 新 major 的对账永远显示"本地无"。
            if v.parent_id != parent_id:
                v.parent_id = parent_id
            if software_id and v.software_id != software_id:
                v.software_id = software_id
            # 跟随禅道侧的 build name：push 流程会把"占位 build"在禅道侧 rename 成真实
            # 版本名（id 不变），但本地行的 version_no 不会自动变。下次 sync 按
            # zentao_build_id 命中本地行时，如果只刷 cache、不刷 version_no，会留下
            # "version_no=占位 + cache=真实名"的脏状态；后续禅道补的新占位 build 同步
            # 时会通过"按 version_no+parent 匹配"误抢这一行的 zentao_build_id，导致
            # 真实 build 在本地丢失。这里把 version_no 也跟随到禅道当前名。
            if v.version_no != version_no:
                conflict = (
                    self.db.query(Version)
                    .filter(
                        Version.version_no == version_no,
                        Version.version_type == VersionType.MINOR,
                        Version.software_id == software_id,
                        Version.id != v.id,
                    )
                    .first()
                )
                if conflict is None:
                    logger.info(
                        'sync_versions: rename minor id=%s %r -> %r (build_id=%s)',
                        v.id, v.version_no, version_no, zentao_build_id,
                    )
                    v.version_no = version_no
                else:
                    # 唯一约束 (version_no, version_type) 不允许两行同名 MINOR。
                    # 命中冲突时不强行 rename —— 把脏状态保留下来不致 500，下次
                    # sync 在另一条 build 上仍有机会修复。
                    logger.warning(
                        'sync_versions: cannot rename minor id=%s %r -> %r '
                        '(conflict with id=%s); leaving version_no as-is',
                        v.id, v.version_no, version_no, conflict.id,
                    )
                    result.skipped.append(
                        f'rename-blocked {v.version_no!r} -> {version_no!r} '
                        f'(conflict id={conflict.id})'
                    )
            result.updated_minor.append(version_no)
            return v

        v = Version(
            version_no=version_no,
            version_type=VersionType.MINOR,
            parent_id=parent_id,
            software_id=software_id,
            zentao_build_id=zentao_build_id,
            zentao_build_name_cache=zentao_build_name_cache,
        )
        self.db.add(v)
        result.created_minor.append(version_no)
        return v

    @staticmethod
    def _resolve_products_from_executions(
        client: ZentaoClient,
        executions: list[dict],
    ) -> list[dict]:
        """
        Resolve a project's real product IDs from execution details.

        The Zentao project payload only says ``product=single/multiple``; it
        does not contain the product ID.  Execution details expose the linked
        products as ``[{"id": ..., "name": ...}]``.
        """
        products: dict[int, dict] = {}
        # 只看最近的几个执行（id 越大越新），不再遍历全部历史执行
        candidates = sorted(
            {_as_int(e.get("id")) for e in executions if isinstance(e, dict)} - {None},
            reverse=True,
        )[:_PRODUCT_PROBE_LIMIT]
        for execution_id in candidates:
            try:
                detail = client.get(f"executions/{int(execution_id)}") or {}
            except Exception as exc:
                logger.debug(
                    "sync_versions: resolve products from execution=%s failed: %s",
                    execution_id,
                    exc,
                )
                continue
            raw_products = detail.get("products", []) if isinstance(detail, dict) else []
            if isinstance(raw_products, dict):
                raw_products = list(raw_products.values())
            for raw in raw_products if isinstance(raw_products, list) else []:
                if not isinstance(raw, dict):
                    continue
                try:
                    product_id = int(raw.get("id"))
                except (TypeError, ValueError):
                    continue
                products[product_id] = {
                    "id": product_id,
                    "name": str(raw.get("name") or "").strip(),
                }
            if products:
                # Every execution under a single-product project exposes the
                # same product.  One successful detail is enough and avoids a
                # request per historical execution.
                break
        return list(products.values())

    # ------------------------------------------------------------------
    # Internal
    # ------------------------------------------------------------------

    def _get_client(self, user_id: int) -> ZentaoClient | None:
        binding = (
            self.db.query(UserZentaoBinding)
            .filter(UserZentaoBinding.user_id == user_id)
            .first()
        )
        if not binding or not binding.base_url:
            return None
        token = get_valid_token(user_id, self.db)
        if not token:
            return None
        return ZentaoClient.from_binding(binding, token)


__all__ = ['ZentaoVersionSyncService', 'VersionSyncError', 'VersionSyncResult']
