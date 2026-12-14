from __future__ import annotations

import json
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import UploadFile as StarletteUploadFile

from .jobs import JobManager
from .lyrics import extract_embedded_lyrics

ROOT = Path(__file__).resolve().parent.parent
manager = JobManager(ROOT / "data" / "jobs", ROOT / "exports")

app = FastAPI(title="OST 视频工坊 API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/api/jobs")
async def create_job(request: Request) -> dict:
    form = await request.form()
    manifest_raw = form.get("manifest")
    # 兼容以文件形式（带 filename 的 Blob）提交的 manifest
    if isinstance(manifest_raw, StarletteUploadFile):
        manifest_raw = (await manifest_raw.read()).decode("utf-8")
    if not isinstance(manifest_raw, str) or not manifest_raw.strip():
        raise HTTPException(status_code=400, detail="缺少 manifest。")

    try:
        manifest = json.loads(manifest_raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"manifest 不是合法 JSON：{exc}")

    files: dict[str, tuple[str, bytes]] = {}
    for key, value in form.multi_items():
        if key == "manifest" or not isinstance(value, StarletteUploadFile):
            continue
        files[key] = (value.filename or key, await value.read())

    try:
        job_id = manager.create_job(manifest, files)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"jobId": job_id}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict:
    result = manager.cancel(job_id)
    if result == "not_found":
        raise HTTPException(status_code=404, detail="任务不存在。")
    if result == "already_done":
        raise HTTPException(status_code=409, detail="任务已结束，无法终止。")
    return {"jobId": job_id, "status": "cancelling"}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    job = manager.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="任务不存在。")
    return job.public()


def _resolve_export(filename: str, job_id: str | None = None) -> Path:
    """优先从导出目录找文件；找不到时兼容旧任务目录。"""
    filename = Path(filename).name  # 防路径穿越
    export_path = manager.export_root / filename
    if export_path.exists():
        return export_path
    if job_id:
        legacy = manager.root / job_id / "outputs" / filename
        if legacy.exists():
            return legacy
    raise HTTPException(status_code=404, detail="文件不存在。")


@app.get("/api/exports/{filename}")
def download_export(filename: str) -> FileResponse:
    path = _resolve_export(filename)
    return FileResponse(path, filename=path.name, media_type="video/mp4")


@app.get("/api/jobs/{job_id}/files/{filename}")
def download_file(job_id: str, filename: str) -> FileResponse:
    job = manager.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="任务不存在。")
    path = _resolve_export(filename, job_id)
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
