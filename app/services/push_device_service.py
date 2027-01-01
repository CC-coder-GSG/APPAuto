"""手机推送：登记打开提醒的 iPhone，文章发布后每人每天推一次。

由后台任务每分钟检查；没有登记手机，或今天都推过、读过时不发任何请求。
"""
from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.account_access import ensure_active_account
from app.models import DailyArticleRead, PushDevice, User
from app.services import apns_client, daily_article_service
from app.services.permission_service import has_tab_access

logger = logging.getLogger(__name__)
SHANGHAI = ZoneInfo("Asia/Shanghai")
# 最近一次“谁都发不出去”的原因，成功一次后清除；管理员在“运行异常”里能看到
last_error: Optional[str] = None


def _now() -> datetime:
    return datetime.now(SHANGHAI)


def _note(error: Optional[str]) -> None:
    global last_error
    if error and error != last_error:
        logger.warning("push unavailable: %s", error)
    last_error = error


def _hash(session: str) -> str:
    return hashlib.sha256(session.encode()).hexdigest()


def _end_of_day(now: datetime) -> int:
    """过了当天就不再补送，免得第二天收到昨天的提醒。"""
    return int((now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)).timestamp())


class PushDeviceService:
    def __init__(self, db: Session, client_factory=None, articles=None):
        self.db = db
        self._client_factory = client_factory or apns_client.new_client
        self._articles = articles or daily_article_service.DailyArticleService(db)

    def register(self, user: User, token: str, sandbox: bool) -> dict:
        """App 每次登录和启动时调用。手机端共用一个登录，所以每人只留最后登记的一台。"""
        if not user.session_token_mobile:
            raise HTTPException(status_code=409, detail="请在手机 App 里登录后再打开提醒")
        row = self.db.query(PushDevice).filter(PushDevice.token == token).first()
        if row is None or row.user_id != user.id:
            day = self._already_out()
            if row is None:
                row = PushDevice(token=token)
                self.db.add(row)
            row.user_id, row.notified_day = user.id, day
        row.sandbox, row.session_hash = sandbox, _hash(user.session_token_mobile)
        self.db.query(PushDevice).filter(PushDevice.user_id == user.id, PushDevice.token != token).delete(synchronize_session=False)
        try:
            self.db.commit()
        except IntegrityError:  # 同一台手机同时登记两次，先到的已经存好
            self.db.rollback()
        return {"enabled": apns_client.is_configured() and last_error is None}

    def _already_out(self) -> Optional[str]:
        """刚打开提醒时今天的文章已经发布，人就在 App 里，不用再推一遍。"""
        try:
            body = self._articles.published_today()
        except HTTPException:
            return None
        return body["today"] if body["items"] else None

    def remove(self, user: User, token: str) -> None:
        self.db.query(PushDevice).filter(PushDevice.user_id == user.id, PushDevice.token == token).delete(synchronize_session=False)
        self.db.commit()

    def send_test(self, user: User, token: str) -> None:
        row = self.db.query(PushDevice).filter(PushDevice.user_id == user.id, PushDevice.token == token).first()
        if row is None:
            raise HTTPException(status_code=404, detail="这台手机还没有登记，请关掉提醒再打开")
        if not apns_client.is_configured():
            raise HTTPException(status_code=503, detail="平台还没有配置推送密钥")
        now, device, sandbox = _now(), row.token, row.sandbox
        self.db.commit()
        alert = {"title": "测试提醒", "body": "收到这条，说明每日文章能准时推送到这台手机"}
        try:
            with self._client_factory() as client:
                result = apns_client.send(client, device, sandbox, {"aps": {"alert": alert, "sound": "default"}}, "test", int(now.timestamp()) + 600)
        except apns_client.PushUnavailable as exc:
            _note(str(exc))
            raise HTTPException(status_code=502, detail=str(exc)) from None
        _note(None)
        if not result.ok:
            raise HTTPException(status_code=502, detail=f"苹果没有接受这台手机的推送标识（{result.reason}），请关掉提醒再打开")

    def push_daily(self) -> int:
        """返回推送成功的手机数。没发出去的下一分钟再试。"""
        now = _now()
        day = now.date().isoformat()
        if not apns_client.is_configured() or not daily_article_service.is_configured():
            return 0
        rows = self.db.query(PushDevice, User).join(User, User.id == PushDevice.user_id).filter(
            or_(PushDevice.notified_day.is_(None), PushDevice.notified_day != day)
        ).all()
        targets = [(d.id, d.token, d.sandbox, u.id) for d, u in rows if self._may_receive(d, u)]
        self.db.commit()  # 下面要访问外部网络，不占着数据库连接
        if not targets:
            return 0
        try:
            body = self._articles.published_today()
        except HTTPException:
            return 0
        if body["today"] != day or not body["items"]:
            return 0
        read = set(self.db.query(DailyArticleRead.user_id, DailyArticleRead.issue_id).filter(
            DailyArticleRead.issue_id.in_([x["id"] for x in body["items"]])).tuples())
        self.db.commit()
        sent = 0
        try:
            with self._client_factory() as client:
                for device_id, token, sandbox, user_id in targets:
                    unread = [x for x in body["items"] if (user_id, x["id"]) not in read]
                    if not unread:
                        continue
                    result = apns_client.send(client, token, sandbox, _daily(unread), f"daily-{day}", _end_of_day(now))
                    _note(None)
                    device = self.db.query(PushDevice).filter(PushDevice.id == device_id)
                    if result.ok:
                        device.update({"notified_day": day}, synchronize_session=False)
                        sent += 1
                    elif result.gone:
                        device.delete(synchronize_session=False)
                    else:
                        logger.warning("push rejected device=%s reason=%s", device_id, result.reason)
                    self.db.commit()
        except apns_client.PushUnavailable as exc:
            _note(str(exc))
        return sent

    @staticmethod
    def _may_receive(device: PushDevice, user: User) -> bool:
        try:
            ensure_active_account(user)
        except HTTPException:
            return False
        session = user.session_token_mobile
        return bool(session) and _hash(session) == device.session_hash and user.account_type != "external" and has_tab_access(user, "learning")


def _daily(items: list[dict]) -> dict:
    """标题来自外部文章，只作为纯文本显示；截短以免超过苹果 4 KB 的上限。"""
    first, n = items[0], len(items)
    topic = str(first.get("topic") or "")[:40]
    alert = {"title": "今日文章", "subtitle": f"{topic} 等 {n} 篇" if n > 1 else topic, "body": str(first.get("title") or "")[:150]}
    return {"aps": {"alert": alert, "sound": "default"}, "daily": first["id"]}
