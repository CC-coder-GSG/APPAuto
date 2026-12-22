from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import SoftwareProduct, User
from app.services.permission_service import ensure_admin
from app.services.software_service import SoftwareService
from app.services.version_service import publish_versions_changed
from app.services.zentao_version_sync_service import VersionSyncError, ZentaoVersionSyncService

router = APIRouter()


class SoftwareCreatePayload(BaseModel):
    name: str
    zentao_product_id: Optional[int] = None
    zentao_product_name: Optional[str] = None


class SoftwareFromZentaoPayload(BaseModel):
    name: str
    zentao_project_id: int
    zentao_project_name: Optional[str] = None
    zentao_product_id: Optional[int] = None
    zentao_product_name: Optional[str] = None
    sync_minor: bool = True
    move_from_other: bool = False


def _serialize(item: SoftwareProduct) -> dict:
    return {
        "id": item.id,
        "name": item.name,
        "created_at": item.created_at.isoformat(),
        "zentao_product_id": item.zentao_product_id,
        "zentao_product_name_cache": item.zentao_product_name_cache,
    }


@router.get("/softwares")
def list_softwares(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.query(SoftwareProduct).order_by(SoftwareProduct.created_at.asc()).all()
    return [_serialize(r) for r in rows]


@router.get("/softwares/usage")
def list_software_usage(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """每个软件名下的版本数与业务数据，数据管理台据此判断能否删除。"""
    ensure_admin(current_user)
    return SoftwareService(db).list_usage()


@router.delete("/softwares/{software_id}")
def delete_software(software_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_admin(current_user)
    return SoftwareService(db).delete(software_id, current_user)


@router.post("/softwares", status_code=201)
def create_software(payload: SoftwareCreatePayload, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_admin(current_user)
    name = (payload.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="软件名称不能为空")
    existing = db.query(SoftwareProduct).filter(SoftwareProduct.name == name).first()
    if existing:
        raise HTTPException(status_code=400, detail="软件名称已存在")
    item = SoftwareProduct(
        name=name,
        zentao_product_id=payload.zentao_product_id,
        zentao_product_name_cache=(payload.zentao_product_name or "").strip() or None,
    )
    db.add(item)
    db.commit()
    db.refresh(item)
    return _serialize(item)


@router.post("/softwares/from-zentao", status_code=201)
async def create_software_from_zentao(
    payload: SoftwareFromZentaoPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    合并入口：新建软件 + 锚定禅道项目 + 立即同步版本。

    一步完成「数据管理」里原本拆成三步的流程（建软件 → 选禅道项目 → 开始同步）。
    禅道项目 ID 只用于同步执行/构建；Bug 同步所需的产品 ID 会从项目执行详情
    的 ``products`` 字段解析，不能把项目 ID 当作产品 ID 保存。
    """
    ensure_admin(current_user)
    name = (payload.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="软件名称不能为空")
    if payload.zentao_project_id <= 0:
        raise HTTPException(status_code=400, detail="请选择禅道项目")
    existing = db.query(SoftwareProduct).filter(SoftwareProduct.name == name).first()
    if existing:
        raise HTTPException(status_code=400, detail="软件名称已存在")

    item = SoftwareProduct(
        name=name,
        zentao_product_id=payload.zentao_product_id,
        zentao_product_name_cache=(payload.zentao_product_name or "").strip() or None,
    )
    db.add(item)
    db.commit()
    db.refresh(item)

    service = ZentaoVersionSyncService(db)
    try:
        result = await service.sync_versions(
            user_id=current_user.id,
            software_id=item.id,
            zentao_project_id=payload.zentao_project_id,
            sync_minor=payload.sync_minor,
            resolve_products=True,
            move_from_other=payload.move_from_other,
        )
    except VersionSyncError as exc:
        # 版本没拉到就不留空软件，修好后可以用同一个名称重试
        db.rollback()
        db.delete(item)
        db.commit()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    if result.needs_confirm:
        db.delete(item)
        db.commit()
        return JSONResponse({"needs_confirm": result.needs_confirm})
    for software_id in result.moved_from:
        publish_versions_changed(software_id, "zentao_sync")

    resolved_products = result.zentao_products
    selected_product = None
    if payload.zentao_product_id:
        selected_product = next(
            (
                product
                for product in resolved_products
                if int(product.get("id") or 0) == payload.zentao_product_id
            ),
            {
                "id": payload.zentao_product_id,
                "name": (payload.zentao_product_name or "").strip(),
            },
        )
    elif len(resolved_products) == 1:
        selected_product = resolved_products[0]
    elif resolved_products:
        selected_product = next(
            (
                product
                for product in resolved_products
                if str(product.get("name") or "").strip().casefold() == name.casefold()
            ),
            None,
        )

    if selected_product:
        item.zentao_product_id = int(selected_product["id"])
        item.zentao_product_name_cache = (
            str(selected_product.get("name") or "").strip() or name
        )
        db.commit()
        db.refresh(item)

    return {
        "software": _serialize(item),
        "sync": {
            **result.as_dict(),
            "zentao_products": resolved_products,
        },
    }
