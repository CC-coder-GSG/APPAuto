from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_db
from app.api.routes.daily_articles import reader
from app.models import User
from app.services.push_device_service import PushDeviceService

router = APIRouter(prefix="/push-devices", tags=["push-devices"])


class DeviceToken(BaseModel):
    token: str = Field(pattern=r"^[0-9a-f]{64,200}$")


class DevicePayload(DeviceToken):
    sandbox: bool = False


@router.post("")
def register(payload: DevicePayload, user: User = Depends(reader), db: Session = Depends(get_db)):
    return PushDeviceService(db).register(user, payload.token, payload.sandbox)


@router.post("/remove")
def remove(payload: DeviceToken, user: User = Depends(reader), db: Session = Depends(get_db)):
    PushDeviceService(db).remove(user, payload.token)
    return {"removed": True}


@router.post("/test")
def send_test(payload: DeviceToken, user: User = Depends(reader), db: Session = Depends(get_db)):
    PushDeviceService(db).send_test(user, payload.token)
    return {"sent": True}
