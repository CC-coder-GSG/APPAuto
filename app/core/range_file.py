"""支持 HTTP Range 的本地文件响应（视频边播边拖）。当前 Starlette 版本的 FileResponse 还不支持 Range。"""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import Request
from fastapi.responses import Response, StreamingResponse

_CHUNK = 512 * 1024


def range_file_response(path: Path, request: Request, media_type: str, headers: dict | None = None) -> Response:
    file_size = path.stat().st_size
    start, end, status = 0, file_size - 1, 200
    out = {**(headers or {}), "accept-ranges": "bytes"}
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", (request.headers.get("range") or "").strip())
    if m and any(m.groups()):
        first, last = m.groups()
        if first:
            start = int(first)
            end = min(int(last), file_size - 1) if last else file_size - 1
        else:  # bytes=-N → 末尾 N 字节
            start = max(0, file_size - int(last))
        if start > end:
            return Response(status_code=416, headers={**out, "content-range": f"bytes */{file_size}"})
        status = 206
        out["content-range"] = f"bytes {start}-{end}/{file_size}"
    length = end - start + 1
    out["content-length"] = str(length)

    def body():
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                data = f.read(min(_CHUNK, remaining))
                if not data:
                    break
                remaining -= len(data)
                yield data

    return StreamingResponse(body(), status_code=status, headers=out, media_type=media_type)
