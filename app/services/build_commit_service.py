"""
待验证清单的「谁改的」：从 Jenkins 构建记录读这个包包含的 SVN 提交（提交人 / 版本号 / 时间 / 提交说明）。

- 只读：GET {job}/api/json?tree=builds[number,result,changeSet[...]]。
- 一个包包含的提交 = 本次构建的 changeSet + 往前连续的失败 / 中断构建的 changeSet（直到上一个成功的包），
  与 notify_wecom.py 的「失败积压一并发布」口径一致。
- 凭据：APP_JENKINS_READ_USER / APP_JENKINS_READ_TOKEN；没配时借用管理员在平台绑定的 Jenkins 账号。
  只访问与凭据同一主机的构建链接，不会把凭据发给别的地址。
- 提交说明按更新日志同一套规则解析，按 Bug / 任务编号、条目文本对应到清单条目。
"""
from __future__ import annotations

import logging
import re
from urllib.parse import urlsplit

from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.build_changelog_parser import parse_changelog, similarity, text_key
from app.utils.time_utils import parse_external_datetime_to_local_naive

logger = logging.getLogger(__name__)

_BUILD_URL_RE = re.compile(r'^(?P<job>https?://.+?/job/[^/]+(?:/job/[^/]+)*)/(?P<number>\d+)/?$')
_PACK_RE = re.compile(r'^\s*[-*—]?\s*打包\s*\d')
_FAILED = {"FAILURE", "ABORTED", "NOT_BUILT", "UNSTABLE"}
_TREE = "builds[number,result,changeSet[items[commitId,revision,msg,date,author[id,fullName]]]]{0,40}"


def _netloc(url: str | None) -> str:
    try:
        return urlsplit(url or "").netloc.lower()
    except ValueError:
        return ""


def _read_creds(db: Session, build_url: str) -> tuple[str, str, str] | None:
    """(base_url, user, token)，只返回与构建链接同一主机的凭据。"""
    host = _netloc(build_url)
    if not host:
        return None
    base = (settings.jenkins_default_base_url or "").rstrip("/")
    if settings.jenkins_read_user and settings.jenkins_read_token and _netloc(base) == host:
        return base, settings.jenkins_read_user, settings.jenkins_read_token
    from app.models import User
    from app.models.enums import UserRole
    from app.models.user_jenkins_binding import UserJenkinsBinding
    from app.services.jenkins_service import get_binding_creds

    admin_ids = [
        row[0] for row in db.query(UserJenkinsBinding.user_id)
        .join(User, User.id == UserJenkinsBinding.user_id)
        .filter(User.role == UserRole.ADMIN, User.is_active.is_(True))
        .all()
    ]
    for uid in admin_ids:
        creds = get_binding_creds(db, uid)
        if creds and _netloc(creds[0]) == host:
            return creds
    return None


def prepare_fetch(db: Session, build_url: str | None) -> tuple[dict | None, str | None]:
    """要查库的部分（解析构建链接、取凭据）单独做，调用方随后可以先释放数据库连接再发网络请求。"""
    m = _BUILD_URL_RE.match((build_url or "").strip())
    if not m:
        return None, "构建链接不是 Jenkins 构建地址，无法读取提交人"
    creds = _read_creds(db, build_url)
    if not creds:
        return None, "没有可用的 Jenkins 只读账号（配置 APP_JENKINS_READ_USER / APP_JENKINS_READ_TOKEN），未读取提交人"
    return {"job_url": m.group("job"), "number": int(m.group("number")), "user": creds[1], "token": creds[2]}, None


def fetch_build_commits(db: Session, build_url: str | None) -> tuple[list[dict] | None, str | None]:
    """返回 (commits, 错误说明)。commits 为 None 表示没读到（无凭据 / Jenkins 不可用），调用方保留旧数据。"""
    ctx, err = prepare_fetch(db, build_url)
    return fetch_prepared(ctx) if ctx else (None, err)


def fetch_prepared(ctx: dict) -> tuple[list[dict] | None, str | None]:
    """只发网络请求，不碰数据库。"""
    from app.services.jenkins_client import JenkinsClient

    user, token = ctx["user"], ctx["token"]
    job_url, number = ctx["job_url"], ctx["number"]
    parts = urlsplit(job_url)
    try:
        # 同一主机已在 _read_creds 校验；用构建链接自己的 scheme://host 拼请求，路径取 Job 部分
        resp = JenkinsClient(f"{parts.scheme}://{parts.netloc}", user, token, timeout=15)._get(
            f"{parts.path.rstrip('/')}/api/json", params={"tree": _TREE})
        builds = (resp.json() or {}).get("builds") or []
    except Exception as exc:  # noqa: BLE001
        logger.warning("read jenkins commits failed | job=%s #%s err=%s", job_url, number, exc)
        return None, f"读取 Jenkins 提交记录失败：{exc}"
    return collect_package_commits(builds, number), None


def collect_package_commits(builds: list[dict], number: int) -> list[dict] | None:
    """本次构建 + 往前连续失败的构建（直到上一个成功的包）里的提交，去掉打包提交，按版本号去重。"""
    by_no = {int(b.get("number") or 0): b for b in builds if isinstance(b, dict)}
    if number not in by_no:
        return None
    picked = [by_no[number]]
    for no in sorted((n for n in by_no if n < number), reverse=True):
        if (by_no[no].get("result") or "").upper() not in _FAILED:
            break
        picked.append(by_no[no])
    commits, seen = [], set()
    for b in picked:
        for it in ((b.get("changeSet") or {}).get("items") or []):
            rev = str(it.get("commitId") or it.get("revision") or "")
            msg = str(it.get("msg") or "")
            if not rev or rev in seen or _PACK_RE.match(msg.strip()):
                continue
            seen.add(rev)
            author = it.get("author") or {}
            account = str(author.get("id") or "").strip()
            full = str(author.get("fullName") or "").strip()
            date = parse_external_datetime_to_local_naive(str(it.get("date") or "") or None)
            commits.append({"rev": rev, "author": account, "name": full if full and full != account else "",
                            "date": date.isoformat(timespec="minutes") if date else None, "msg": msg})
    return commits


def map_commits(commits: list[dict]) -> tuple[dict[str, list[dict]], list[tuple[str, dict]]]:
    """提交 → 清单条目键：bug:<id> / task:<id> 精确对应；无编号条目返回 (文本, 提交) 列表供按文本匹配。"""
    by_key: dict[str, list[dict]] = {}
    texts: list[tuple[str, dict]] = []
    for c in commits:
        brief = {k: c[k] for k in ("rev", "author", "name", "date")}
        for e in parse_changelog(c.get("msg") or ""):
            if e.kind != "entry":
                continue
            keys = [f"bug:{b}" for b in e.bug_ids] + ([f"task:{t}" for t in e.task_ids] if not e.bug_ids else [])
            for k in keys:
                lst = by_key.setdefault(k, [])
                if all(x["rev"] != brief["rev"] for x in lst):
                    lst.append(brief)
            if not e.refs and text_key(e.text):
                texts.append((e.text, brief))
    return by_key, texts


def commits_for_text(text: str | None, texts: list[tuple[str, dict]]) -> list[dict]:
    """无编号条目按文本找提交：去噪后的文本相同 / 一方是另一方开头（拍平日志会把备注拼在后面）/ 相似度 ≥ 0.85。"""
    key = text_key(text)
    if not key:
        return []
    out: list[dict] = []
    for t, brief in texts:
        k = text_key(t)
        if k == key or (len(k) >= 6 and (key.startswith(k) or k.startswith(key))) or similarity(t, text) >= 0.85:
            if all(x["rev"] != brief["rev"] for x in out):
                out.append(brief)
    return out


__all__ = ["fetch_build_commits", "prepare_fetch", "fetch_prepared", "collect_package_commits", "map_commits",
           "commits_for_text"]

