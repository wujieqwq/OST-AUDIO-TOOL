from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

LRC_TIMESTAMP = re.compile(r"\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]")
PLAIN_TIMESTAMP = re.compile(r"^\s*\[?(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]?\s*(.*)$")
OFFSET_TAG = re.compile(r"\[offset:([+-]?\d+)\]", re.I)


@dataclass(frozen=True)
class LyricLine:
    time: float
    text: str


def _to_seconds(minutes: str, seconds: str) -> float:
    return int(minutes) * 60 + float(seconds)


def parse_lyrics(text: str | None, duration: float = 0.0, offset: float = 0.0) -> list[LyricLine]:
    if not text or not text.strip():
        return []

    raw = text.replace("\r\n", "\n").replace("\r", "\n")
    offset_match = OFFSET_TAG.search(raw)
    extra_offset = int(offset_match.group(1)) / 100 if offset_match else 0.0
    raw = OFFSET_TAG.sub("", raw)

    parsed: list[LyricLine] = []
    for line in raw.split("\n"):
        stamps = LRC_TIMESTAMP.findall(line)
        if stamps:
            content = LRC_TIMESTAMP.sub("", line).strip()
            if not content:
                continue
            for minutes, seconds in stamps:
                parsed.append(LyricLine(_to_seconds(minutes, seconds) + offset + extra_offset, content))
            continue

        match = PLAIN_TIMESTAMP.match(line)
        if match and match.group(3).strip():
            parsed.append(
                LyricLine(
                    _to_seconds(match.group(1), match.group(2)) + offset + extra_offset,
                    match.group(3).strip(),
                )
            )

    if parsed:
        parsed.sort(key=lambda item: item.time)
        return _dedupe(parsed)

    plain = [line.strip() for line in raw.split("\n") if line.strip()]
    if not plain:
        return []

    usable_duration = duration if duration > 0 else max(4.0, len(plain) * 4.0)
    step = usable_duration / (len(plain) + 1)
    return [LyricLine(i * step + offset, line) for i, line in enumerate(plain, start=1)]


def _dedupe(lines: list[LyricLine]) -> list[LyricLine]:
    result: list[LyricLine] = []
    for line in lines:
        if result and abs(result[-1].time - line.time) < 0.01 and result[-1].text == line.text:
            continue
        result.append(line)
    return result


def current_lyric_index(lines: list[LyricLine], time: float) -> int:
    index = -1
    for i, line in enumerate(lines):
        if line.time <= time:
            index = i
        else:
            break
    return index


def extract_embedded_lyrics(path: Path) -> str | None:
    try:
        import mutagen
    except ImportError:
        return None

    try:
        audio = mutagen.File(path, easy=False)
    except Exception:
        return None

    if audio is None or audio.tags is None:
        return None

    tags = audio.tags
    candidates = [
        "LYRICS",
        "LYRIC",
        "UNSYNCEDLYRICS",
        "USLT",
        "©lyr",
        "lyr",
        "LYRICS_TEXT",
    ]

    for key in candidates:
        # 不同容器（MP3/FLAC/M4A...）的标签接口行为不一致：
        #  - ID3 有 getall，缺失 key 返回空列表
        #  - Vorbis(FLAC) 的 DictProxy.get 缺失 key 时会抛裸 ValueError
        # 因此把「取标签」整体包在 try 里，任何异常都视为该 key 不存在，跳过即可。
        try:
            if hasattr(tags, "getall"):
                values = list(tags.getall(key))
            else:
                value = tags.get(key)
                values = [] if value is None else [value]
        except Exception:
            # 包括 Vorbis __getitem__ 抛出的 ValueError：这个 key 不存在
            continue
        for value in values or []:
            text = _value_to_text(value)
            if text:
                return text
    return None


def _value_to_text(value: object) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    text_attr = getattr(value, "text", None)
    if isinstance(text_attr, list):
        joined = "\n".join(str(item) for item in text_attr if str(item).strip())
        return joined.strip() or None
    if isinstance(text_attr, str):
        return text_attr.strip() or None
    if isinstance(value, (list, tuple)):
        joined = "\n".join(str(item) for item in value if str(item).strip())
        return joined.strip() or None
    return str(value).strip() or None
