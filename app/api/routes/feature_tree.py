from __future__ import annotations

import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.models import User
from app.services.feature_tree_service import FeatureTreeService

router = APIRouter()

# 复用既有的内联图片目录与公开服务路由（/zentao/inline-images/...），
# 富文本备注 / 标记说明里的 <img> 走它即可，浏览器 img 请求不带鉴权头。
_INLINE_IMAGES_ROOT = Path(__file__).resolve().parents[3] / "uploads" / "inline_images"


class NodeCreatePayload(BaseModel):
    software_id: int
    parent_id: int
    name: str


class NodeUpdatePayload(BaseModel):
    name: Optional[str] = None
    note_html: Optional[str] = None


class MarkPayload(BaseModel):
    version_id: int
    comment_html: Optional[str] = None
    result: Optional[str] = Field(default=None, description="pass 通过 | issue 有问题")


class AssignPayload(BaseModel):
    version_id: int
    user_id: Optional[int] = None   # 空 = 清除 / 取消负责


class BugLinkPayload(BaseModel):
    version_id: int
    zentao_bug_id: int = Field(..., gt=0)


class NodeCopyPayload(BaseModel):
    target_id: int


class CaseLinkPayload(BaseModel):
    case_numeric_id: int


@router.get("/feature-tree")
def get_feature_tree(
    software_id: int,
    version_id: Optional[int] = Query(None),
    compare_version_id: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).get_tree(software_id, version_id=version_id,
                                           compare_version_id=compare_version_id, current_user=current_user)


@router.get("/feature-tree/trash")
def list_trash(software_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """回收站：被删除的分支（每次删除一条，含被一起删除的子分支数、测试标记数）。"""
    return {"items": FeatureTreeService(db).list_trash(software_id)}


@router.post("/feature-tree/nodes/{node_id}/restore")
def restore_node(node_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return FeatureTreeService(db).restore_node(node_id, current_user)


@router.delete("/feature-tree/trash/{node_id}")
def purge_node(node_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """彻底删除回收站里的分支（仅管理员，不可恢复）。"""
    return FeatureTreeService(db).purge_node(node_id, current_user)


@router.get("/feature-tree/logs")
def list_logs(software_id: int, limit: int = Query(200, ge=1, le=500),
              _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": FeatureTreeService(db).list_logs(software_id, limit)}


@router.put("/feature-tree/nodes/{node_id}/assign")
def assign_node(node_id: int, payload: AssignPayload, current_user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    """分工：管理员指派 / 清除；其他人领用无人负责的分支或取消自己的负责。"""
    return FeatureTreeService(db).assign(node_id, payload.version_id, payload.user_id, current_user)


@router.post("/feature-tree/nodes/{node_id}/bugs", status_code=201)
def link_bug(node_id: int, payload: BugLinkPayload, current_user: User = Depends(get_current_user),
             db: Session = Depends(get_db)):
    return FeatureTreeService(db).link_bug(node_id, payload.version_id, payload.zentao_bug_id, current_user)


@router.delete("/feature-tree/nodes/{node_id}/bugs/{zentao_bug_id}")
def unlink_bug(node_id: int, zentao_bug_id: int, version_id: int = Query(...),
               current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return FeatureTreeService(db).unlink_bug(node_id, version_id, zentao_bug_id, current_user)


@router.post("/feature-tree/nodes", status_code=201)
def create_node(
    payload: NodeCreatePayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).create_node(
        payload.software_id, payload.parent_id, payload.name, current_user
    )


@router.put("/feature-tree/nodes/{node_id}")
def update_node(
    node_id: int,
    payload: NodeUpdatePayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).update_node(
        node_id, current_user, name=payload.name, note_html=payload.note_html
    )


@router.post("/feature-tree/nodes/{node_id}/copy", status_code=201)
def copy_node(
    node_id: int,
    payload: NodeCopyPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """把 node_id 子树深拷贝到 target_id 下（仅节点+备注，不含测试标记）。"""
    return FeatureTreeService(db).copy_subtree(node_id, payload.target_id, current_user)


@router.delete("/feature-tree/nodes/{node_id}")
def delete_node(
    node_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).delete_node(node_id, current_user)


@router.put("/feature-tree/nodes/{node_id}/mark")
def set_mark(
    node_id: int,
    payload: MarkPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).set_mark(
        node_id, payload.version_id, payload.comment_html, current_user, result=payload.result
    )


@router.delete("/feature-tree/nodes/{node_id}/mark")
def delete_mark(
    node_id: int,
    version_id: int = Query(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).delete_mark(node_id, version_id, current_user)


@router.get("/feature-tree/case-search")
def search_cases(
    software_id: int,
    keyword: str = Query("", max_length=200),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """按 用例编号/标题 在该软件的禅道用例镜像里模糊搜索（供节点关联用例选择）。"""
    return {"items": FeatureTreeService(db).search_cases(software_id, keyword)}


@router.get("/feature-tree/cases/{case_numeric_id}")
def get_case_detail(
    case_numeric_id: int,
    software_id: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """节点关联用例的预览详情。功能图谱全员可用，故不走用例中心的 tab 权限。"""
    from app.services.zentao_testcase_service import ZentaoTestCaseService

    return ZentaoTestCaseService(db).get_case_detail(
        case_numeric_id, software_id=software_id, current_user=current_user,
    )


@router.post("/feature-tree/nodes/{node_id}/cases", status_code=201)
def link_case(
    node_id: int,
    payload: CaseLinkPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).link_case(node_id, payload.case_numeric_id, current_user)


@router.delete("/feature-tree/nodes/{node_id}/cases/{case_numeric_id}")
def unlink_case(
    node_id: int,
    case_numeric_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return FeatureTreeService(db).unlink_case(node_id, case_numeric_id, current_user)


@router.post("/feature-tree/upload-image")
async def upload_image(
    file: UploadFile = File(...),
    _: User = Depends(get_current_user),
):
    """富文本备注 / 标记说明的内联贴图：本地保存，返回公开可访问的 URL。"""
    if not file or not file.filename:
        raise HTTPException(status_code=400, detail="未提供图片文件")
    content_type = (file.content_type or "").lower()
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="仅支持上传图片文件")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="图片内容为空")
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="图片过大（最大 10MB）")

    ext = content_type.split("/")[-1].split(";")[0].strip() or "png"
    if ext == "jpeg":
        ext = "jpg"
    today = datetime.now().strftime("%Y%m%d")
    target_dir = _INLINE_IMAGES_ROOT / today
    target_dir.mkdir(parents=True, exist_ok=True)
    name = f"{uuid.uuid4().hex}.{ext}"
    (target_dir / name).write_bytes(data)
    return {"url": f"/zentao/inline-images/{today}/{name}"}
