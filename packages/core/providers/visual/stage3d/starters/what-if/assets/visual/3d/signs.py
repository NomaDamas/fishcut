#!/usr/bin/env python3
"""Draw the signs, screens and boards the shots put in the scene, in Korean or (with `en`) English, as images for
shots.py (sign(), panel(), screen() load them from --tex by name).

what-if style starter (packages/core/templates/styles/what-if.json). Blender's Python has no Pillow, so all text is
drawn here first. A sign is a thing in the world (a TV banner, a price tag, a gate board), not a subtitle: do not repeat
a caption sentence, and draw no real company name or logo. The English version of a project keeps the same images,
sizes and layout and swaps the words through EN, so one shots.py serves both languages.

Usage: uv run --no-project --with pillow python signs.py OUT_DIR [en]   (OUT_DIR: this project's assets/visual/3d/tex)
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def _root() -> Path:
    for p in Path(__file__).resolve().parents:
        if (p / "fishcut").is_file() and (p / "packages" / "core" / "library").is_dir():
            return p
    sys.exit("cannot find the Fishcut checkout above this project (a folder with fishcut and packages/core/library/)")


FONTS = _root() / "packages" / "core" / "library" / "fonts"
BOLD, SEMI = FONTS / "Pretendard-ExtraBold.otf", FONTS / "Pretendard-SemiBold.otf"
RED, WHITE, BLACK, YELLOW, BLUE = "#e0403a", "#ffffff", "#1d1d1f", "#ffd84d", "#2f6fd0"
LANG = "ko"
# The English words of each sign; anything not listed (numbers, LIVE) stays as it is.
EN = {
    "속보": "BREAKING",
    "오늘부터 모두가 ~한다": "From today, everyone ~",
    "탑승구": "GATE",
    "서울 -> 괌": "SEOUL -> GUAM",
}


def tr(text: str) -> str:
    return EN.get(text, text) if LANG == "en" else text


def font(size: int, path: Path = BOLD) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(path), size)


def centered(d: ImageDraw.ImageDraw, box, text: str, size: int, fill: str, path: Path = BOLD) -> None:
    """Text centred in box, shrunk until it fits 92% of the width (English runs longer than Korean)."""
    text = tr(text)
    f = font(size, path)
    while d.textlength(text, font=f) > (box[2] - box[0]) * 0.92 and size > 12:
        size -= 2
        f = font(size, path)
    left, top, right, bottom = d.textbbox((0, 0), text, font=f)
    x = box[0] + (box[2] - box[0] - (right - left)) // 2 - left
    y = box[1] + (box[3] - box[1] - (bottom - top)) // 2 - top
    d.text((x, y), text, font=f, fill=fill)


def card(w: int, h: int, bg: str, lines: list[tuple[str, int, str]], border: str | None = None) -> Image.Image:
    """A flat sign: lines of (text, size, colour) stacked in equal bands."""
    img = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(img)
    if border:
        d.rectangle((0, 0, w - 1, h - 1), outline=border, width=max(6, h // 25))
    band = h // len(lines)
    for i, (text, size, color) in enumerate(lines):
        centered(d, (0, i * band, w, (i + 1) * band), text, size, color)
    return img


# ---------------------------------------------------------------- example signs (replace with this episode's)


def breaking() -> Image.Image:
    """A TV news banner: the red tag, then the headline that makes the premise a fact in this world."""
    img = Image.new("RGB", (1600, 900), "#14171c")
    d = ImageDraw.Draw(img)
    d.rectangle((0, 560, 1600, 900), fill=WHITE)
    d.rectangle((0, 560, 420, 900), fill=RED)
    centered(d, (0, 560, 420, 900), "속보", 150, WHITE)
    centered(d, (440, 560, 1580, 900), "오늘부터 모두가 ~한다", 110, BLACK)
    centered(d, (1300, 40, 1580, 140), "LIVE", 70, RED)
    return img


SIGNS = {
    "breaking": breaking,
    "gate": lambda: card(1200, 500, "#24324a", [("탑승구", 120, YELLOW), ("서울 -> 괌", 150, WHITE)]),
}


def main() -> None:
    global LANG
    if len(sys.argv) < 2:
        sys.exit(__doc__.strip().splitlines()[-1])
    out = Path(sys.argv[1])
    LANG = sys.argv[2] if len(sys.argv) > 2 else "ko"
    if LANG not in ("ko", "en"):
        sys.exit(f"language {LANG}: ko or en")
    out.mkdir(parents=True, exist_ok=True)
    for name, make in SIGNS.items():
        make().save(out / f"{name}.png")
    print(f"{len(SIGNS)} signs ({LANG}) -> {out}")


if __name__ == "__main__":
    main()
