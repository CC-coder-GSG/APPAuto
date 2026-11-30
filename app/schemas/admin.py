from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator


class JenkinsBuildReportPayload(BaseModel):
    job_name: str = Field(..., description="Jenkins Job ??")
    build_number: str | int = Field(..., description="???")
    build_status: str = Field(..., description="??????? SUCCESS / FAILURE")
    version_name: str | None = Field(default=None, description="软件版本字符串")
    branch: str | None = Field(default=None, description="Git ???")
    build_url: str | None = Field(default=None, description="Jenkins ????")
    change_log: str | None = Field(default=None, description="????")
    # notify_wecom.py 新版附带（旧版不带）：用于待验证清单「解决时间晚于出包开始」的判断
    svn_revision: str | None = Field(default=None, description="SVN revision of this build")
    build_started_at: datetime | None = Field(default=None, description="Build start time (local)")

    @field_validator("job_name", mode="before")
    @classmethod
    def validate_job_name(cls, value: Any) -> str:
        text = str(value or "").strip()
        if not text:
            raise ValueError("job_name ????")
        return text

    @field_validator("build_number", mode="before")
    @classmethod
    def validate_build_number(cls, value: Any) -> str:
        text = str(value or "").strip()
        if not text:
            raise ValueError("build_number ????")
        return text

    @field_validator("build_status", mode="before")
    @classmethod
    def validate_build_status(cls, value: Any) -> str:
        text = str(value or "").strip().upper()
        if not text:
            raise ValueError("build_status ????")
        return text

    @field_validator("build_started_at", mode="before")
    @classmethod
    def lenient_started_at(cls, value: Any) -> datetime | None:
        """格式不对就当没传 —— 不能因为附加字段让整条构建报告被拒。"""
        if value in (None, ""):
            return None
        if isinstance(value, datetime):
            return value.replace(tzinfo=None)
        from app.utils.time_utils import parse_external_datetime_to_local_naive
        try:
            return parse_external_datetime_to_local_naive(str(value).strip())
        except Exception:  # noqa: BLE001
            return None

    @field_validator("version_name", "branch", "build_url", "change_log", "svn_revision", mode="before")
    @classmethod
    def normalize_optional_text(cls, value: Any) -> str | None:
        text = str(value or "").strip()
        return text or None


__all__ = ["JenkinsBuildReportPayload"]
