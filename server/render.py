from __future__ import annotations

import math
import os
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .audio import compute_spectrum_features, decode_mono, ffmpeg_binary
from .lyrics import LyricLine, current_lyric_index

RESAMPLE = getattr(Image, "Resampling", Image)


class RenderCancelled(Exception):
    """用户主动终止渲染。"""
    pass

FONT_CANDIDATES = [
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


@lru_cache(maxsize=96)
def get_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = FONT_CANDIDATES if bold else FONT_CANDIDATES[1:]
    for candidate in candidates:
        if Path(candidate).exists():
            try:
                return ImageFont.truetype(candidate, size)
            except OSError:
                continue
    return ImageFont.load_default()


def hex_to_rgb(value: str | None, default: tuple[int, int, int] = (94, 234, 212)) -> tuple[int, int, int]:
    if not value:
        return default
    text = str(value).strip().lstrip("#")
    if len(text) == 3:
        text = "".join(char * 2 for char in text)
    if len(text) != 6:
        return default
    try:
        return tuple(int(text[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]
    except ValueError:
        return default


def mix_color(a: tuple[int, int, int], b: tuple[int, int, int], ratio: float) -> tuple[int, int, int]:
    ratio = max(0.0, min(1.0, ratio))
    return tuple(int(a[i] + (b[i] - a[i]) * ratio) for i in range(3))  # type: ignore[return-value]


def fit_image(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    width, height = size
    ratio = max(width / image.width, height / image.height)
    new_size = (max(1, math.ceil(image.width * ratio)), max(1, math.ceil(image.height * ratio)))
    resized = image.resize(new_size, RESAMPLE.LANCZOS)
    left = (resized.width - width) // 2
    top = (resized.height - height) // 2
    return resized.crop((left, top, left + width, top + height))


def make_background(
    background_path: Path | None,
    cover_path: Path | None,
    size: tuple[int, int],
    blur: float,
    darkness: float,
) -> Image.Image:
    source: Image.Image | None = None
    for candidate in (background_path, cover_path):
        if candidate and candidate.exists():
            try:
                source = Image.open(candidate).convert("RGB")
                break
            except OSError:
                continue
    if source is None:
        source = Image.new("RGB", size, (18, 18, 24))

    background = fit_image(source, size)
    if blur > 0:
        background = background.filter(ImageFilter.GaussianBlur(blur))
    overlay = Image.new("RGBA", size, (0, 0, 0, int(max(0.0, min(1.0, darkness)) * 230)))
    return Image.alpha_composite(background.convert("RGBA"), overlay)


def make_vinyl_base(radius: int) -> Image.Image:
    padding = 4
    size = radius * 2 + padding * 2
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    box = (padding, padding, padding + radius * 2, padding + radius * 2)
    draw.ellipse(box, fill=(13, 13, 16, 255), outline=(38, 38, 44, 255), width=max(1, radius // 80))

    for step in range(6, 95, 6):
        r = int(radius * step / 100)
        groove_box = (padding + radius - r, padding + radius - r, padding + radius + r, padding + radius + r)
        alpha = 50 if step % 12 == 0 else 26
        draw.ellipse(groove_box, outline=(150, 150, 158, alpha), width=1)

    highlight_box = (padding + 4, padding + 4, padding + radius * 2 - 4, padding + radius * 2 - 4)
    draw.arc(highlight_box, start=205, end=305, fill=(220, 225, 235, 72), width=max(2, radius // 90))
    draw.arc(highlight_box, start=25, end=95, fill=(255, 255, 255, 28), width=max(1, radius // 140))
    return image


def make_label(cover_path: Path | None, diameter: int) -> Image.Image:
    if cover_path is None or not cover_path.exists():
        return Image.new("RGBA", (diameter, diameter), (0, 0, 0, 0))
    try:
        cover = Image.open(cover_path).convert("RGB")
    except OSError:
        return Image.new("RGBA", (diameter, diameter), (0, 0, 0, 0))

    side = min(cover.size)
    left = (cover.width - side) // 2
    top = (cover.height - side) // 2
    label = cover.crop((left, top, left + side, top + side)).resize((diameter, diameter), RESAMPLE.LANCZOS).convert("RGBA")
    mask = Image.new("L", (diameter, diameter), 0)
    ImageDraw.Draw(mask).ellipse((2, 2, diameter - 2, diameter - 2), fill=255)
    label.putalpha(mask)
    return label


def wrap_text(text: str, draw: ImageDraw.ImageDraw, font: ImageFont.FreeTypeFont, max_width: int) -> list[str]:
    lines: list[str] = []
    for paragraph in text.split("\n"):
        if not paragraph.strip():
            lines.append("")
            continue
        current = ""
        for char in paragraph:
            trial = current + char
            if current and draw.textlength(trial, font=font) > max_width:
                lines.append(current.rstrip())
                current = char.lstrip()
            else:
                current = trial
        if current:
            lines.append(current.rstrip())
    return lines


def draw_shadow_text(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int, int],
    anchor: str = "mm",
) -> None:
    x, y = xy
    draw.text((x + 2, y + 3), text, font=font, fill=(0, 0, 0, 190), anchor=anchor)
    draw.text((x, y), text, font=font, fill=fill, anchor=anchor)


def format_time(seconds: float) -> str:
    total = max(0, int(seconds))
    return f"{total // 60:02d}:{total % 60:02d}"


def rounded_fit_image(image: Image.Image | None, size: tuple[int, int], radius: int) -> Image.Image:
    if image is None:
        result = Image.new("RGBA", size, (28, 38, 58, 255))
    else:
        result = fit_image(image, size).convert("RGBA")
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=radius, fill=255)
    result.putalpha(mask)
    return result


def build_static_layers(
    background: Image.Image,
    cover_image: Image.Image | None,
    label: Image.Image,
    config: dict,
) -> dict:
    """预渲染所有不随帧变化的图层，避免逐帧重复做全屏模糊/缩放/合成。"""
    width, height = background.size
    scale = 0.8
    group_w = max(1, int(width * scale))
    group_h = max(1, int(height * scale))
    offset_x = (width - group_w) // 2
    offset_y = (height - group_h) // 2

    # 底图（不参与整体缩放）
    # 左侧暗色遮罩：右边界用横向渐变淡出到 0，避免出现一条硬边竖线（折痕）
    shade_edge = int(width * 0.56)
    shade_ramp = max(1, int(width * 0.06))
    shade_alpha = Image.new("L", (width, 1), 0)
    shade_px = shade_alpha.load()
    for x in range(width):
        if x <= shade_edge - shade_ramp:
            shade_px[x, 0] = 42
        elif x < shade_edge:
            shade_px[x, 0] = int(42 * (shade_edge - x) / shade_ramp)
        else:
            shade_px[x, 0] = 0
    shade = Image.new("RGBA", (width, height), (4, 8, 18, 0))
    shade.putalpha(shade_alpha.resize((width, height)))
    gradient = Image.new("L", (1, height), 0)
    for y in range(height):
        gradient.putpixel((0, y), int(72 * (y / max(1, height - 1)) ** 2))
    bottom_shade = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    bottom_shade.putalpha(gradient.resize((width, height)))
    base = Image.alpha_composite(background.convert("RGBA"), shade)
    base = Image.alpha_composite(base, bottom_shade)

    card_side = max(120, int(min(height * 0.66, width * 0.36)))
    card_x = int(width * 0.55)
    card_y = int((height - card_side) / 2)
    card_radius = max(10, int(card_side * 0.05))

    disc_radius = int(card_side * 0.60 * float(config.get("vinylScale", 1.0)))
    disc_cx = int(card_x + card_side * 0.56)
    disc_cy = int(card_y + card_side * 0.56)

    # 唱片：黑胶底盘 + 中心封面预先合成为一个整体，逐帧一起旋转
    # （之前黑胶静态、只有被卡片盖住的小圆标在转，导致看不到任何旋转）
    vinyl = make_vinyl_base(disc_radius)
    label_size = int(disc_radius * 0.62)
    label_fit = label.resize((label_size, label_size), RESAMPLE.LANCZOS)
    disc = vinyl.copy()
    disc.alpha_composite(label_fit, ((disc.width - label_size) // 2, (disc.height - label_size) // 2))
    disc_scaled = disc.resize(
        (max(1, int(disc.width * scale)), max(1, int(disc.height * scale))), RESAMPLE.BILINEAR
    )
    disc_pos_scaled = (
        int((disc_cx - disc.width // 2) * scale),
        int((disc_cy - disc.height // 2) * scale),
    )

    # 上层：卡片阴影 + 卡片 + 封面 + 静态文字
    group_top = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    shadow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (card_x + 5, card_y + 12, card_x + card_side + 5, card_y + card_side + 12),
        radius=card_radius,
        fill=(0, 0, 0, 105),
    )
    group_top = Image.alpha_composite(group_top, shadow.filter(ImageFilter.GaussianBlur(28)))
    card_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    ImageDraw.Draw(card_layer).rounded_rectangle(
        (card_x, card_y, card_x + card_side, card_y + card_side),
        radius=card_radius,
        fill=(250, 250, 252, 255),
    )
    group_top = Image.alpha_composite(group_top, card_layer)
    padding = max(4, int(card_side * 0.025))
    cover = rounded_fit_image(
        cover_image,
        (card_side - padding * 2, card_side - padding * 2),
        max(6, int(card_radius * 0.8)),
    )
    group_top.alpha_composite(cover, (card_x + padding, card_y + padding))

    title_font = get_font(max(18, min(int(height * 0.085), int(width * 0.045))), bold=True)
    subtitle_font = get_font(max(14, min(int(height * 0.050), int(width * 0.028))), bold=False)
    meta_font = get_font(max(12, int(height * 0.036)), bold=False)
    left_x = int(width * 0.05)
    top_draw = ImageDraw.Draw(group_top)
    game_title = str(config.get("gameTitle", "")).strip() or "GAME OST"
    track_title = str(config.get("trackTitle", "")).strip()
    draw_shadow_text(top_draw, (left_x, int(height * 0.30)), game_title, title_font, (255, 255, 255, 248), anchor="la")
    if track_title:
        draw_shadow_text(top_draw, (left_x, int(height * 0.41)), track_title, subtitle_font, (245, 248, 252, 225), anchor="la")

    # 整体缩放只做一次
    top_scaled = group_top.resize((group_w, group_h), RESAMPLE.BILINEAR)

    # 动态元素整体集中在左侧区域，单独在一块小画布上绘制，减少逐帧全屏开销
    dyn_box = (
        int(width * 0.04),
        int(height * 0.27),
        int(width * 0.52),
        int(height * 0.92),
    )
    dyn_w = max(1, dyn_box[2] - dyn_box[0])
    dyn_h = max(1, dyn_box[3] - dyn_box[1])
    dyn_pos_scaled = (int(dyn_box[0] * scale), int(dyn_box[1] * scale))
    dyn_w_scaled = max(1, int(dyn_w * scale))
    dyn_h_scaled = max(1, int(dyn_h * scale))

    wave_x0 = left_x
    wave_x1 = int(width * 0.51)
    water_y = int(height * 0.64)
    wave_height = int(height * 0.06)
    wave_bars = max(48, min(120, int(config.get("waveBars", 96))))
    wave_slot = max(2, (wave_x1 - wave_x0) / wave_bars)
    wave_bar_width = max(2, int(wave_slot * 0.5))

    # 镜面倒影与实体波形逐柱对齐：实体柱直接画在 dyn 上，x 从图层原点 0 起算；
    # 倒影图层也必须以 0 为原点、宽度覆盖整个波形带，才能做到同一 x 严格镜像。
    rx0 = 0
    rx1 = wave_x1
    ry = water_y - dyn_box[1]
    refl_width = max(1, rx1 - rx0)
    refl_mask = Image.new("L", (refl_width, wave_height + 1), 0)
    mask_draw = ImageDraw.Draw(refl_mask)
    for row in range(wave_height + 1):
        # 底部保留足够可见度，倒影长度完整显现，不会因渐隐而显得比实体柱短
        alpha = int(54 + 100 * (1 - row / max(1, wave_height)) ** 1.2)
        mask_draw.line((0, row, refl_width, row), fill=alpha)

    glint_height = max(1, int(height * 0.003))
    glint = Image.new("RGBA", (refl_width, glint_height + 1), (0, 0, 0, 0))
    glint_draw = ImageDraw.Draw(glint)
    glint_color = mix_color(hex_to_rgb(config.get("waveColor"), (255, 255, 255)), (255, 255, 255), 0.55)
    for gx in range(refl_width):
        fade = math.sin(math.pi * gx / max(1, refl_width))
        glint_draw.line((gx, 0, gx, glint_height), fill=(*glint_color, int(200 * max(0.0, fade))))

    return {
        "width": width, "height": height, "scale": scale,
        "width_scaled": group_w, "height_scaled": group_h,
        "offset_x": offset_x, "offset_y": offset_y,
        "base": base, "base_rgb": base.convert("RGB"),
        "disc_scaled": disc_scaled, "disc_pos_scaled": disc_pos_scaled,
        "top_scaled": top_scaled,
        "dyn_box": dyn_box, "dyn_w": dyn_w, "dyn_h": dyn_h,
        "dyn_pos_scaled": dyn_pos_scaled, "dyn_w_scaled": dyn_w_scaled, "dyn_h_scaled": dyn_h_scaled,
        "left_x": left_x, "wave_x0": wave_x0, "wave_x1": wave_x1,
        "water_y": water_y, "wave_height": wave_height,
        "wave_bars": wave_bars, "wave_slot": wave_slot, "wave_bar_width": wave_bar_width,
        "rx0": rx0, "rx1": rx1, "ry": ry, "refl_width": refl_width,
        "refl_mask": refl_mask, "glint": glint,
        "meta_font": meta_font,
        "progress_x0": left_x, "progress_x1": int(width * 0.32),
        "progress_y": int(height * 0.565),
        "progress_width": max(2, int(height * 0.004)),
        "thumb_r": max(4, int(height * 0.009)),
        "lyric_y": int(height * 0.79),
    }


def render_reference_frame(
    background: Image.Image,
    cover_image: Image.Image | None,
    label: Image.Image,
    features: np.ndarray,
    lyric_lines: list[LyricLine],
    config: dict,
    frame_index: int,
    time: float,
    static: dict | None = None,
) -> Image.Image:
    if static is None:
        static = build_static_layers(background, cover_image, label, config)

    width, height = static["width"], static["height"]
    accent = hex_to_rgb(config.get("accent"))

    group = Image.new("RGBA", (static["width_scaled"], static["height_scaled"]), (0, 0, 0, 0))
    rotation_period = max(1.0, float(config.get("rotationPeriod", 10)))
    # 整张唱片（黑胶纹路 + 高光弧 + 中心封面）作为一个整体逐帧旋转
    rotated_disc = static["disc_scaled"].rotate(
        (time / rotation_period) * 360.0, resample=RESAMPLE.BILINEAR, expand=False
    )
    group.alpha_composite(rotated_disc, static["disc_pos_scaled"])
    group.alpha_composite(static["top_scaled"])

    box_x0, box_y0 = static["dyn_box"][0], static["dyn_box"][1]
    dyn = Image.new("RGBA", (static["dyn_w"], static["dyn_h"]), (0, 0, 0, 0))
    draw = ImageDraw.Draw(dyn)

    duration = len(features) / max(1, int(config.get("fps", 30)))
    draw_shadow_text(
        draw, (static["left_x"] - box_x0, int(height * 0.485) - box_y0),
        format_time(time), static["meta_font"], (255, 255, 255, 220), anchor="la",
    )

    progress_x0 = static["progress_x0"] - box_x0
    progress_x1 = static["progress_x1"] - box_x0
    progress_y = static["progress_y"] - box_y0
    progress = max(0.0, min(1.0, time / max(0.001, duration)))
    thumb_x = int(progress_x0 + (progress_x1 - progress_x0) * progress)
    draw.line(
        (progress_x0, progress_y, progress_x1, progress_y),
        fill=(255, 255, 255, 85), width=static["progress_width"],
    )
    draw.line(
        (progress_x0, progress_y, thumb_x, progress_y),
        fill=(*accent, 235), width=static["progress_width"],
    )
    thumb_r = static["thumb_r"]
    draw.ellipse(
        (thumb_x - thumb_r, progress_y - thumb_r, thumb_x + thumb_r, progress_y + thumb_r),
        fill=(255, 255, 255, 255),
    )

    values = features[frame_index] if 0 <= frame_index < len(features) else np.zeros(static["wave_bars"])
    wave_color = hex_to_rgb(config.get("waveColor"), (255, 255, 255))
    wave_bars = static["wave_bars"]
    wave_slot = static["wave_slot"]
    wave_bar_width = static["wave_bar_width"]
    wave_height = static["wave_height"]
    rx0 = static["rx0"]
    ry = static["ry"]

    # 水中倒影
    reflection = Image.new("RGBA", (static["refl_width"], wave_height + 1), (0, 0, 0, 0))
    ref_draw = ImageDraw.Draw(reflection)
    ref_color = mix_color(wave_color, (12, 18, 30), 0.28)
    for i in range(wave_bars):
        value = float(values[i]) if i < len(values) else 0.0
        value = max(0.0, min(1.0, value))
        bar_height = max(2, int(value * wave_height))
        # 倒影柱与实体柱严格等高、逐柱镜像，长度完全一致
        ref_h = bar_height
        # 与上方实体柱使用完全相同的 x，保证逐柱镜面对齐（不再加 ripple 横向抖动）
        left = int(i * wave_slot + (wave_slot - wave_bar_width) / 2)
        ref_draw.rounded_rectangle(
            (left, 0, left + wave_bar_width, ref_h),
            radius=wave_bar_width // 2, fill=(*ref_color, 255),
        )
    reflection.putalpha(static["refl_mask"])
    dyn.alpha_composite(reflection, (rx0, ry))
    dyn.alpha_composite(static["glint"], (rx0, ry))
    draw = ImageDraw.Draw(dyn)

    # 水面之上的实体波形
    for i in range(wave_bars):
        value = float(values[i]) if i < len(values) else 0.0
        value = max(0.0, min(1.0, value))
        bar_height = max(2, int(value * wave_height))
        left = int(i * wave_slot + (wave_slot - wave_bar_width) / 2)
        bar_color = mix_color(wave_color, (255, 255, 255), 0.08 + value * 0.22)
        draw.rounded_rectangle(
            (left, ry - bar_height, left + wave_bar_width, ry),
            radius=wave_bar_width // 2, fill=(*bar_color, 240),
        )

    lyric_size = max(13, int(height / 1080 * float(config.get("lyricSize", 52))))
    lyric_font = get_font(lyric_size, bold=True)
    index = current_lyric_index(lyric_lines, time)
    if index >= 0:
        wrapped = wrap_text(lyric_lines[index].text, draw, lyric_font, static["wave_x1"] - static["wave_x0"])[:2]
        line_height = int(lyric_font.size * 1.3) if hasattr(lyric_font, "size") else int(height * 0.065)
        for line_index, line in enumerate(wrapped):
            draw_shadow_text(
                draw, (static["left_x"] - box_x0, static["lyric_y"] - box_y0 + line_index * line_height),
                line, lyric_font, (255, 255, 255, 245), anchor="la",
            )

    dyn_scaled = dyn.resize((static["dyn_w_scaled"], static["dyn_h_scaled"]), RESAMPLE.BILINEAR)
    group.alpha_composite(dyn_scaled, static["dyn_pos_scaled"])

    # 直接在预转换好的 RGB 底图上合成，省掉逐帧全屏 RGBA→RGB 转换（约 6-7ms/帧）
    frame = static["base_rgb"].copy()
    frame.paste(group, (static["offset_x"], static["offset_y"]), group)
    return frame


def render_frame(
    background: Image.Image,
    cover_image: Image.Image | None,
    label: Image.Image,
    features: np.ndarray,
    lyric_lines: list[LyricLine],
    config: dict,
    frame_index: int,
    time: float,
    static: dict | None = None,
) -> Image.Image:
    return render_reference_frame(
        background, cover_image, label, features, lyric_lines, config, frame_index, time, static
    )


def render_video(
    audio_path: Path,
    cover_path: Path | None,
    background_path: Path | None,
    output_path: Path,
    lyric_lines: list[LyricLine],
    config: dict,
    progress=None,
    cancel_event: threading.Event | None = None,
) -> None:
    width = max(320, int(config.get("width", 1920)))
    height = max(240, int(config.get("height", 1080)))
    fps = max(1, min(120, int(config.get("fps", 30))))
    wave_bars = max(48, min(120, int(config.get("waveBars", 96))))

    pcm, sample_rate = decode_mono(audio_path)
    features = compute_spectrum_features(pcm, sample_rate, fps, wave_bars)
    frame_count = features.shape[0]

    background = make_background(
        background_path,
        cover_path,
        (width, height),
        float(config.get("backgroundBlur", 0)),
        float(config.get("darkness", 0.12)),
    )

    label_radius = int(min(height * 0.33, width * 0.24))
    label = make_label(cover_path, label_radius)
    cover_image: Image.Image | None = None
    if cover_path and cover_path.exists():
        try:
            cover_image = Image.open(cover_path).convert("RGB")
        except OSError:
            cover_image = None

    static = build_static_layers(background, cover_image, label, config)

    output_path.parent.mkdir(parents=True, exist_ok=True)

    command = [
        ffmpeg_binary(),
        "-y",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "pipe:0",
        "-i",
        str(audio_path),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-preset",
        str(config.get("preset", "medium")),
        "-crf",
        str(int(config.get("crf", 20))),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        str(config.get("audioBitrate", "192k")),
        "-af",
        "apad",
        "-t",
        f"{frame_count / fps:.3f}",
        "-movflags",
        "+faststart",
        str(output_path),
    ]

    process = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=width * height * 3,
    )
    assert process.stdin is not None
    report_every = max(1, frame_count // 40)

    # PIL 的 resize/composite/paste 会释放 GIL，多线程并行渲染显著提速（实测约 2x）。
    # 采用滑动窗口流水线：渲染始终领先写入窗口大小，使渲染与 FFmpeg 编码重叠进行，
    # 窗口有界（workers*2 帧），内存占用可控且取消响应及时。
    workers = int(os.environ.get("OST_RENDER_WORKERS", "0")) or min(4, max(1, os.cpu_count() or 2))
    workers = max(1, workers)
    window = workers * 2
    frame_pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ost-frame")

    def render_one(frame_index: int):
        return render_frame(
            background=background,
            cover_image=cover_image,
            label=label,
            features=features,
            lyric_lines=lyric_lines,
            config=config,
            frame_index=frame_index,
            time=frame_index / fps,
            static=static,
        ).tobytes()

    try:
        from collections import deque
        pending = deque()
        next_index = 0

        def fill_window():
            nonlocal next_index
            while len(pending) < window and next_index < frame_count:
                pending.append(frame_pool.submit(render_one, next_index))
                next_index += 1

        fill_window()
        written = 0
        while pending:
            if cancel_event is not None and cancel_event.is_set():
                raise RenderCancelled()
            data = pending.popleft().result()  # 按序取；渲染已在后台完成或接近完成
            process.stdin.write(data)
            written += 1
            if progress and written % report_every == 0:
                progress(written / frame_count)
            fill_window()  # 写完一帧立即补一帧渲染，保持流水线充盈
        process.stdin.close()
        stderr = process.stderr.read().decode("utf-8", errors="ignore") if process.stderr else ""
        return_code = process.wait()
        if return_code != 0:
            raise RuntimeError(f"FFmpeg 编码失败（{return_code}）：{stderr[-1200:]}")
        if progress:
            progress(1.0)
    except Exception:
        frame_pool.shutdown(wait=False, cancel_futures=True)
        process.kill()
        process.wait()
        raise
    else:
        frame_pool.shutdown(wait=True)
