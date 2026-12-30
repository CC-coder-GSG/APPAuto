from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from app.core.config import settings

logger = logging.getLogger(__name__)

# 可被 LibreOffice 转换为 PDF 预览的 Office 扩展名。
CONVERTIBLE_EXTS = {".ppt", ".pptx", ".doc", ".docx", ".xls", ".xlsx"}


# Windows 安装程序不改 PATH，按默认安装位置再找一次。
_WINDOWS_DIRS = (r"C:\Program Files\LibreOffice\program", r"C:\Program Files (x86)\LibreOffice\program")
# 同一份用户配置同时只能有一个 LibreOffice 进程，第二个会直接退出。
_lock = threading.Lock()
# 专用配置目录：不受服务器上已打开的 LibreOffice 窗口影响。首次使用要初始化约半分钟，之后每个文件几秒。
_profile = Path(tempfile.gettempdir()) / "omniqa_libreoffice"


_found: tuple[float, str | None] | None = None


def find_soffice() -> str | None:
    """附件列表每一行都会问一次，结果记一分钟；装好 LibreOffice 后不用重启。"""
    global _found
    if _found is None or time.monotonic() - _found[0] > 60:
        _found = (time.monotonic(), _search())
    return _found[1]


def _search() -> str | None:
    found = shutil.which(settings.libreoffice_bin)
    if found or settings.libreoffice_bin != "soffice":
        return found
    return next((p for d in _WINDOWS_DIRS if (p := shutil.which("soffice", path=d))), None)


def soffice_available() -> bool:
    """LibreOffice 是否就绪（用于优雅降级判定）。"""
    return find_soffice() is not None


def convert_to_pdf(src_path: Path, out_dir: Path) -> Path | None:
    """
    用 LibreOffice headless 把 Office 文档转成 PDF，落到 out_dir。

    成功返回生成的 PDF 路径；LibreOffice 缺失、超时或失败时返回 None
    （调用方据此降级为"仅下载"，不抛异常打断上传流程）。
    """
    global _profile
    src_path = Path(src_path)
    if src_path.suffix.lower() not in CONVERTIBLE_EXTS:
        return None
    binary = find_soffice()
    if not binary:
        logger.info("convert_to_pdf: '%s' 未安装，跳过 PDF 预览生成", settings.libreoffice_bin)
        return None

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    expected_pdf = out_dir / f"{src_path.stem}.pdf"
    try:
        with _lock:
            subprocess.run(
                [
                    binary,
                    f"-env:UserInstallation={_profile.as_uri()}",
                    "--headless",
                    "--convert-to",
                    "pdf",
                    "--outdir",
                    str(out_dir),
                    str(src_path),
                ],
                check=True,
                capture_output=True,
                timeout=settings.libreoffice_convert_timeout_seconds,
            )
    except subprocess.TimeoutExpired:
        # Windows 上超时只结束外层进程，里层可能还占着配置目录，换一份避免后面的文件全部失败
        _profile = _profile.with_name(f"omniqa_libreoffice_{int(time.time())}")
        logger.warning("convert_to_pdf 超时 src=%s", src_path)
        return None
    except (subprocess.SubprocessError, OSError) as exc:  # noqa: BLE001
        logger.warning("convert_to_pdf 失败 src=%s err=%s", src_path, exc)
        return None

    if expected_pdf.exists():
        return expected_pdf
    logger.warning("convert_to_pdf 未产出预期 PDF: %s", expected_pdf)
    return None


__all__ = ["CONVERTIBLE_EXTS", "find_soffice", "soffice_available", "convert_to_pdf"]
