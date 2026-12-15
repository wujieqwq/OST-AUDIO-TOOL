from __future__ import annotations

import re
import shutil
import tempfile
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .lyrics import extract_embedded_lyrics

ROOT = Path(__file__).resolve().parent.parent
EXPORT_ROOT = ROOT / "exports"
EXPORT_ROOT.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="OST 视频工坊 API", version="0.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _unique_export_path(raw_name: str) -> Path:
    """清理文件名并生成不覆盖历史导出的目标路径。"""
    base_name = Path(raw_name or "export.mp4").name
    stem = Path(base_name).stem
    suffix = Path(base_name).suffix or ".mp4"
    safe_stem = re.sub(r"[^\w._-]+", "_", stem, flags=re.UNICODE)[:100].strip("._") or "export"
    safe_suffix = re.sub(r"[^A-Za-z0-9.]+", "", suffix) or ".mp4"

    target = EXPORT_ROOT / f"{safe_stem}{safe_suffix}"
    if not target.exists():
        return target
    index = 2
    while True:
        candidate = EXPORT_ROOT / f"{safe_stem}_{index}{safe_suffix}"
        if not candidate.exists():
            return candidate
        index += 1


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/api/exports")
async def save_export(
    file: UploadFile = File(...),
    filename: str | None = Form(None),
) -> dict:
    """接收前端 WebCodecs 编码完成的 MP4 并落盘到项目 exports/ 目录。"""
    EXPORT_ROOT.mkdir(parents=True, exist_ok=True)
    target = _unique_export_path(filename or file.filename or "export.mp4")
    temp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=EXPORT_ROOT, suffix=".part", delete=False) as temp:
            temp_path = Path(temp.name)
            while chunk := await file.read(1024 * 1024):
                temp.write(chunk)
        shutil.move(str(temp_path), str(target))
        temp_path = None
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"保存导出文件失败：{exc}")
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)

    return {
        "name": target.name,
        "url": f"/api/exports/{quote(target.name)}",
        "size": target.stat().st_size,
    }


@app.get("/api/exports/{filename}")
def download_export(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    path = EXPORT_ROOT / safe_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="文件不存在。")
    return FileResponse(path, filename=path.name, media_type="video/mp4")


@app.post("/api/lyrics/extract")
async def extract_lyrics(file: UploadFile = File(...)) -> dict:
    content = await file.read()
    suffix = Path(file.filename or "audio.bin").suffix or ".bin"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as temp:
        temp.write(content)
        temp_path = Path(temp.name)
    try:
        lyrics = extract_embedded_lyrics(temp_path)
    finally:
        temp_path.unlink(missing_ok=True)
    return {"lyrics": lyrics or "", "found": bool(lyrics)}


dist = ROOT / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
