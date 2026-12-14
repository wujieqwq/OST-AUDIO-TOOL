from __future__ import annotations

import re
import shutil
import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from urllib.parse import quote

from .audio import probe_duration
from .lyrics import extract_embedded_lyrics, parse_lyrics
from .render import RenderCancelled, render_video

DEFAULT_CONFIG = {
    "template": "reference",
    "width": 1920,
    "height": 1080,
    "fps": 30,
    "bars": 60,
    "accent": "#5eead4",
    "rotationPeriod": 10,
    "vinylScale": 1.0,
    "vinylX": 0.31,
    "vinylY": 0.53,
    "spectrumCenterY": 0.58,
    "spectrumHeight": 0.36,
    "waveBars": 96,
    "waveColor": "#ffffff",
    "referenceDarkness": 0.10,
    "lyricSize": 52,
    "lyricY": 0.29,
    "backgroundBlur": 0,
    "darkness": 0.12,
    "crf": 20,
    "preset": "veryfast",
    "audioBitrate": "192k",
}


@dataclass
class Job:
    id: str
    status: str = "queued"
    progress: float = 0.0
    message: str = "等待处理"
    error: str | None = None
    outputs: list[dict] = field(default_factory=list)
    created_at: str = field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))
    updated_at: str = field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))

    def public(self) -> dict:
        return asdict(self)


class JobManager:
    def __init__(self, root: Path, export_root: Path | None = None):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        # 导出目录：任务完成后把成品搬到这里，方便用户直接访问
        self.export_root = export_root or (root.parent / "exports")
        self.export_root.mkdir(parents=True, exist_ok=True)
        self.jobs: dict[str, Job] = {}
        self.cancel_events: dict[str, threading.Event] = {}
        self.lock = threading.Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ost-render")

    def _move_to_export(self, source: Path) -> Path:
        """把成品搬到导出目录（平铺）。若同名已存在则加数字后缀，避免覆盖历史导出。"""
        target = self.export_root / source.name
        if target.exists():
            stem, suffix = source.stem, source.suffix
            index = 2
            while True:
                candidate = self.export_root / f"{stem}_{index}{suffix}"
                if not candidate.exists():
                    target = candidate
                    break
                index += 1
        shutil.move(str(source), str(target))
        return target

    def create_job(self, manifest: dict, files: dict[str, tuple[str, bytes]]) -> str:
        tracks = manifest.get("tracks") or []
        if not tracks:
            raise ValueError("至少需要一条音轨。")

        job_id = uuid.uuid4().hex[:12]
        job_dir = self.root / job_id
        asset_dir = job_dir / "assets"
        output_dir = job_dir / "outputs"
        asset_dir.mkdir(parents=True, exist_ok=True)
        output_dir.mkdir(parents=True, exist_ok=True)

        saved: dict[str, Path] = {}
        for index, (key, (filename, content)) in enumerate(files.items()):
            safe_key = re.sub(r"[^A-Za-z0-9_-]+", "_", key)[:60] or f"asset_{index}"
            safe_filename = re.sub(r"[^\w._-]+", "_", filename, flags=re.UNICODE)[:120] or "asset.bin"
            path = asset_dir / f"{index:03d}_{safe_key}_{safe_filename}"
            path.write_bytes(content)
            saved[key] = path

        config = dict(DEFAULT_CONFIG)
        config.update(manifest.get("config") or {})
        config["gameTitle"] = str(manifest.get("gameTitle") or config.get("gameTitle") or "")

        cover = saved.get("cover")
        background = saved.get("background")
        if cover is None:
            raise ValueError("缺少游戏封面。")

        prepared = []
        for index, item in enumerate(tracks):
            audio_key = item.get("audioKey") or f"audio_{index}"
            audio_path = saved.get(audio_key)
            if audio_path is None:
                raise ValueError(f"第 {index + 1} 首曲目缺少音频文件。")
            prepared.append((index, item, audio_path))

        job = Job(id=job_id)
        with self.lock:
            self.jobs[job_id] = job
            self.cancel_events[job_id] = threading.Event()

        self.executor.submit(self._run, job_id, job_dir, output_dir, config, cover, background, prepared, saved)
        return job_id

    def get(self, job_id: str) -> Job | None:
        with self.lock:
            job = self.jobs.get(job_id)
            return job

    def cancel(self, job_id: str) -> str:
        """请求终止任务。返回 'ok'/'not_found'/'already_done'。"""
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                return "not_found"
            if job.status in ("completed", "failed", "cancelled"):
                return "already_done"
            event = self.cancel_events.get(job_id)
            if event is None:
                return "not_found"
            event.set()
            if job.status == "queued":
                job.status = "cancelled"
                job.message = "已终止"
                job.updated_at = datetime.now().isoformat(timespec="seconds")
            else:
                job.message = "正在终止…"
                job.updated_at = datetime.now().isoformat(timespec="seconds")
            return "ok"

    def _update(self, job_id: str, **changes) -> None:
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                return
            for key, value in changes.items():
                setattr(job, key, value)
            job.updated_at = datetime.now().isoformat(timespec="seconds")

    def _run(
        self,
        job_id: str,
        job_dir: Path,
        output_dir: Path,
        base_config: dict,
        cover: Path,
        background: Path | None,
        prepared: list,
        saved: dict[str, Path],
    ) -> None:
        self._update(job_id, status="running", progress=0.0, message="开始渲染")
        output_paths: list[Path] = []
        total = len(prepared)

        try:
            for track_index, item, audio_path in prepared:
                cancel_event = self.cancel_events.get(job_id)
                if cancel_event is not None and cancel_event.is_set():
                    raise RenderCancelled()
                title = str(item.get("title") or audio_path.stem).strip() or f"Track {track_index + 1}"
                safe_title = re.sub(r"[^\w._-]+", "_", title, flags=re.UNICODE)[:100].strip("._") or f"track_{track_index + 1}"
                output_path = output_dir / f"{track_index + 1:02d}_{safe_title}.mp4"

                self._update(
                    job_id,
                    progress=track_index / total,
                    message=f"正在渲染 {track_index + 1}/{total}：{title}",
                )

                try:
                    lyrics_text = self._resolve_lyrics(track_index, item, audio_path, saved)
                except Exception:
                    # 歌词解析失败不应阻断视频渲染，降级为「无歌词」继续导出
                    lyrics_text = ""
                duration = probe_duration(audio_path)
                lyric_lines = parse_lyrics(
                    lyrics_text,
                    duration=duration,
                    offset=float(item.get("offset", 0) or 0),
                )

                track_config = dict(base_config)
                track_config["trackTitle"] = title

                def report(fraction: float, index: int = track_index) -> None:
                    self._update(job_id, progress=(index + fraction) / total)

                render_video(
                    audio_path=audio_path,
                    cover_path=cover,
                    background_path=background,
                    output_path=output_path,
                    lyric_lines=lyric_lines,
                    config=track_config,
                    progress=report,
                    cancel_event=self.cancel_events.get(job_id),
                )
                output_paths.append(output_path)

            # 把成品视频搬到项目导出目录（平铺），文件管理器里可直接找到
            exported_videos = [self._move_to_export(path) for path in output_paths]

            outputs = [
                {
                    "name": path.name,
                    "url": f"/api/exports/{quote(path.name)}",
                    "size": path.stat().st_size,
                }
                for path in exported_videos
            ]
            self._update(
                job_id,
                status="completed",
                progress=1.0,
                message=f"完成，共 {len(outputs)} 个视频，已保存到导出目录",
                outputs=outputs,
                error=None,
            )
        except RenderCancelled:
            # 清理已生成的半成品（含 FFmpeg 刚创建就被 kill 的空文件）
            for leftover in output_dir.glob("*.mp4"):
                leftover.unlink(missing_ok=True)
            self._update(
                job_id,
                status="cancelled",
                message="已终止",
                progress=0.0,
                outputs=[],
                error=None,
            )
        except Exception as exc:
            detail = str(exc).strip() or f"{type(exc).__name__}（无错误详情）"
            # 完整堆栈落盘，便于重启后仍能定位；界面显示类型+消息
            try:
                (job_dir / "error.log").write_text(traceback.format_exc(), encoding="utf-8")
            except OSError:
                pass
            traceback.print_exc()
            self._update(
                job_id,
                status="failed",
                message="渲染失败",
                error=f"{type(exc).__name__}: {detail}",
            )

    @staticmethod
    def _resolve_lyrics(
        index: int,
        item: dict,
        audio_path: Path,
        saved: dict[str, Path],
    ) -> str:
        mode = str(item.get("lyricsMode") or "auto").lower()
        lyrics_key = item.get("lyricsKey") or f"lyrics_{index}"
        lyrics_path = saved.get(lyrics_key)
        manual = str(item.get("manualLyrics") or "")

        if mode == "none":
            return ""
        if mode == "manual":
            return manual
        if mode == "lrc":
            return lyrics_path.read_text(encoding="utf-8", errors="ignore") if lyrics_path else ""
        if mode == "embedded":
            return extract_embedded_lyrics(audio_path) or ""

        if lyrics_path:
            return lyrics_path.read_text(encoding="utf-8", errors="ignore")
        embedded = extract_embedded_lyrics(audio_path)
        if embedded:
            return embedded
        return manual
