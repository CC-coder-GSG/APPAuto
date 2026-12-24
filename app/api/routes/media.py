"""视频附件在线播放：下载地址换播放票据，再按 Range 取流。"""
from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, Request
from jose import jwt
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db, oauth2_scheme
from app.core.auth import normalize_client_type
from app.core.range_file import range_file_response
from app.models import User
from app.services import media_service as service

router = APIRouter(prefix="/api/media", tags=["media"])


class PlayPayload(BaseModel):
    url: str = Field(max_length=2000)  # 附件的下载地址
    name: str = Field(default="", max_length=500)


@router.post("/play")
def play(
    payload: PlayPayload,
    token: str = Depends(oauth2_scheme),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    client_type = normalize_client_type(jwt.get_unverified_claims(token).get("client"))  # 签名已由 get_current_user 校验
    ticket = service.create_ticket(db, current_user, client_type, payload.url, payload.name)
    return {"url": f"/api/media/stream/{ticket}"}


@router.get("/stream/{ticket}")
def stream(ticket: str, request: Request, download: bool = False, db: Session = Depends(get_db)):
    path, name = service.resolve_ticket(db, ticket)
    disposition = "attachment" if download else "inline"
    return range_file_response(path, request, service.video_mime(name), {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(name, safe='')}",
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
    })
