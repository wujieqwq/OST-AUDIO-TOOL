from __future__ import annotations

import json
import math
import shutil
import subprocess
from pathlib import Path

import numpy as np


def ffmpeg_binary() -> str:
    binary = shutil.which("ffmpeg")
    if not binary:
        raise RuntimeError("未找到 ffmpeg，请先安装并加入 PATH。")
    return binary


def ffprobe_binary() -> str | None:
    return shutil.which("ffprobe")


def probe_duration(path: Path) -> float:
    probe = ffprobe_binary()
    if not probe:
        return 0.0
    command = [
        probe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(path),
    ]
    try:
        result = subprocess.run(command, check=True, capture_output=True, text=True)
        return float(json.loads(result.stdout)["format"]["duration"])
    except Exception:
        return 0.0


def decode_mono(path: Path, sample_rate: int = 44100) -> tuple[np.ndarray, int]:
    command = [
        ffmpeg_binary(),
        "-v",
        "error",
        "-i",
        str(path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-f",
        "f32le",
        "pipe:1",
    ]
    result = subprocess.run(command, check=True, capture_output=True)
    pcm = np.frombuffer(result.stdout, dtype="<f4").copy()
    return pcm, sample_rate


def compute_spectrum_features(
    pcm: np.ndarray,
    sample_rate: int,
    fps: int,
    bars: int,
    window_size: int = 2048,
) -> np.ndarray:
    if pcm.size == 0:
        return np.zeros((1, bars), dtype=np.float32)

    duration = pcm.size / sample_rate
    frame_count = max(1, math.ceil(duration * fps))
    fft_size = min(window_size, max(512, 2 ** int(math.log2(max(512, pcm.size)))))
    freqs = np.fft.rfftfreq(fft_size, 1 / sample_rate)
    window = np.hanning(fft_size).astype(np.float32)

    low_hz = 40.0
    high_hz = min(16000.0, sample_rate / 2 - 100)
    if high_hz <= low_hz:
        high_hz = sample_rate / 2
    edges = np.geomspace(low_hz, high_hz, bars + 1)
    indices = np.searchsorted(freqs, edges)
    band_matrix = np.zeros((len(freqs), bars), dtype=np.float32)
    for band in range(bars):
        start = int(indices[band])
        end = max(start + 1, int(indices[band + 1]))
        band_matrix[start:end, band] = 1.0 / (end - start)

    features = np.zeros((frame_count, bars), dtype=np.float32)
    step = sample_rate / fps
    for frame in range(frame_count):
        center = int(frame * step)
        start = center - fft_size // 2
        end = start + fft_size
        if start < 0:
            segment = np.pad(pcm[0:end], (-start, 0))
        elif end > pcm.size:
            segment = np.pad(pcm[start:pcm.size], (0, end - pcm.size))
        else:
            segment = pcm[start:end]
        if segment.size != fft_size:
            segment = np.resize(segment, fft_size)
        spectrum = np.abs(np.fft.rfft(segment * window))
        features[frame] = spectrum @ band_matrix

    reference = np.percentile(features, 96, axis=0)
    reference = np.maximum(reference, 1e-6)
    features = np.clip(features / reference, 0.0, 1.4)

    attack = 0.62
    decay = 0.14
    for frame in range(1, frame_count):
        current = features[frame]
        previous = features[frame - 1]
        features[frame] = np.where(
            current > previous,
            previous * (1 - attack) + current * attack,
            previous * (1 - decay) + current * decay,
        )

    return features.astype(np.float32)
