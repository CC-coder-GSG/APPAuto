from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Path, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.learning_book_service import LearningBookService, image_file, is_configured, with_images
from app.services.permission_service import ensure_admin

router = APIRouter(prefix="/learning-books", tags=["learning-books"])
Key = Annotated[str, Path(pattern=r"^[0-9a-f]{32}$")]


def admin(current_user: User = Depends(get_current_user)) -> User:
    ensure_admin(current_user)
    return current_user


def base_url(request: Request) -> str:
    return str(request.base_url).rstrip("/")


def _line(value: str) -> str:
    return " ".join(value.split())


class InfoPayload(BaseModel):
    version: int
    title: str = Field(max_length=190)
    author: str = Field(default="", max_length=200)
    rights: str = Field(max_length=1000)
    theme: str = Field(max_length=30)
    level: int = Field(ge=1, le=5)
    ai: bool
    translate: bool

    @field_validator("title", "author", "theme")
    @classmethod
    def one_line(cls, value: str) -> str:
        return _line(value)

    @field_validator("title")
    @classmethod
    def has_title(cls, value: str) -> str:
        if not value:
            raise ValueError("请填写书名")
        return value

    @field_validator("theme")
    @classmethod
    def has_theme(cls, value: str) -> str:
        if not value:
            raise ValueError("请给这本书起一个主题名")
        return value

    @field_validator("rights")
    @classmethod
    def has_rights(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 2:
            raise ValueError("请写明授权依据，例如哪家出版社、什么时候同意的")
        return value


class Part(BaseModel):
    start: int = Field(ge=0, le=999_999)
    title: str = Field(max_length=200)
    on: bool

    @field_validator("title")
    @classmethod
    def has_title(cls, value: str) -> str:
        value = _line(value)
        if not value:
            raise ValueError("每一节都要有标题")
        return value


class PartsPayload(BaseModel):
    version: int
    parts: list[Part] = Field(min_length=1, max_length=3000)


class ImportPayload(BaseModel):
    version: int
    previewed: bool


class StatePayload(BaseModel):
    state: Literal["active", "paused", "stopped"]


@router.get("")
def overview(_: User = Depends(admin), db: Session = Depends(get_db)):
    if not is_configured():
        return {"configured": False, "supported": False, "topics": [], "items": []}
    return LearningBookService(db).overview()


@router.post("", status_code=201)
def upload(file: UploadFile = File(...), user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).upload(file.filename or "", file.file, user)


@router.get("/media/{key}/{name}")
def media(key: Key, name: str = Path(pattern=r"^[0-9a-f]{32}\.(png|jpg|gif|webp)$"), e: int = Query(ge=0), s: str = Query(pattern=r"^[0-9a-f]{32}$")):
    """图片标签带不了登录信息，凭有时限的签名打开。签名只发给已登录的人。"""
    path = image_file(key, name, e, s)
    kind = {"jpg": "jpeg"}.get(path.suffix[1:], path.suffix[1:])
    return FileResponse(path, media_type=f"image/{kind}", headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})


@router.get("/{key}")
def detail(key: Key, _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).detail(key)


@router.get("/{key}/text")
def text(key: Key, request: Request, start: int = Query(ge=0), end: int = Query(ge=1), _: User = Depends(admin), db: Session = Depends(get_db)):
    return with_images(LearningBookService(db).text(key, start, end), base_url(request))


@router.put("/{key}")
def set_info(key: Key, payload: InfoPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).set_info(key, payload.version, payload.model_dump(exclude={"version"}), user)


@router.put("/{key}/parts")
def set_parts(key: Key, payload: PartsPayload, _: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).set_parts(key, payload.version, [p.model_dump() for p in payload.parts])


@router.post("/{key}/import")
def send(key: Key, payload: ImportPayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).send(key, payload.version, payload.previewed, user)


@router.put("/{key}/state")
def set_state(key: Key, payload: StatePayload, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).set_state(key, payload.state, user)


@router.delete("/{key}")
def delete(key: Key, user: User = Depends(admin), db: Session = Depends(get_db)):
    return LearningBookService(db).delete(key, user)
