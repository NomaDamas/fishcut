#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Draw the kit's text textures before Blender starts: Blender's Python has no Pillow.

Usage: uv run --script labels.py <list.json> <out dir> <font>
list.json: [{"name": ..., "style": "file"|"file-hero"|"tag"|"board"|"clock"|"screen", ...fields}], from registry.textures_of.
A file already there is kept: the name is a hash of what it shows.
"""

import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BLACK, WHITE, YELLOW, BLUE, GREY = "#1d1d1f", "#ffffff", "#ffd84d", "#2f6fd0", "#8a8f96"
FONT = ""
SEMI = ""


def font(size, path=None):
    return ImageFont.truetype(path or FONT, size)


def centered(d, box, text, size, fill, path=None):
    f = font(size, path)
    while d.textlength(text, font=f) > (box[2] - box[0]) * 0.92 and size > 12:
        size -= 2
        f = font(size, path)
    l, t, r, b = d.textbbox((0, 0), text, font=f)
    d.text((box[0] + (box[2] - box[0] - (r - l)) // 2 - l, box[1] + (box[3] - box[1] - (b - t)) // 2 - t), text, font=f, fill=fill)


def file_icon(text, badge, bg):
    w, h = 420, 520
    img = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(img)
    d.polygon([(w - 110, 0), (w, 0), (w, 110)], fill="#cfd5de")
    d.line((w - 110, 0, w - 110, 110, w, 110), fill="#9aa3b0", width=6)
    d.rectangle((0, 0, w - 1, h - 1), outline="#9aa3b0", width=8)
    d.rounded_rectangle((40, 150, 200, 220), 10, fill=BLUE)
    centered(d, (40, 150, 200, 220), badge, 44, WHITE)
    centered(d, (20, 280, w - 20, 420), text, 96, BLACK)
    return img


def tag(text):
    img = Image.new("RGB", (560, 200), YELLOW)
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 559, 199), outline="#c48a00", width=12)
    centered(d, (0, 0, 560, 200), text, 130, BLACK)
    return img


def scribble(d, x0, y0, x1, rows, gap, color, width=6, seed=1):
    """Handwriting-like wavy lines, no letters."""
    for r in range(rows):
        y = y0 + r * gap
        end = x1 - ((r * 37 + seed * 11) % 5) * (x1 - x0) // 10
        pts = [(x, y + 5 * math.sin(x * 0.09 + r + seed)) for x in range(x0, end, 6)]
        if len(pts) > 1:
            d.line(pts, fill=color, width=width)


def board(text):
    img = Image.new("RGB", (1200, 640), WHITE)
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 1199, 639), outline="#9aa3b0", width=14)
    centered(d, (0, 40, 1200, 260), text, 130, BLUE)
    scribble(d, 160, 330, 1040, 4, 70, "#9aa3b0", 10, 5)
    return img


def clock():
    s = 600
    img = Image.new("RGB", (s, s), "#f6f4ef")
    d = ImageDraw.Draw(img)
    c = s // 2
    for i in range(60):
        a = math.radians(i * 6)
        r0 = c - (60 if i % 5 == 0 else 34)
        d.line((c + r0 * math.sin(a), c - r0 * math.cos(a), c + (c - 18) * math.sin(a), c - (c - 18) * math.cos(a)),
               fill=BLACK, width=16 if i % 5 == 0 else 6)
    for n in (12, 3, 6, 9):
        a = math.radians(n * 30)
        r = c - 115
        centered(d, (c + r * math.sin(a) - 60, c - r * math.cos(a) - 60, c + r * math.sin(a) + 60, c - r * math.cos(a) + 60), str(n), 84, BLACK)
    return img


def screen(lines):
    """A chat app on a laptop: title, question, two answer lines, then two sources (name and place)."""
    title, question, a1, a2, src1, place1, src2, place2 = (list(lines) + [""] * 8)[:8]
    w, h = 1280, 800
    img = Image.new("RGB", (w, h), "#f4f6fa")
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, w, 96), fill="#1f2937")
    d.text((40, 18), title, font=font(56), fill=WHITE)
    d.rounded_rectangle((330, 130, w - 40, 250), 30, fill=BLUE)
    centered(d, (350, 130, w - 60, 250), question, 54, WHITE)
    d.rounded_rectangle((40, 290, w - 200, 560), 30, fill=WHITE, outline="#d5dae2", width=4)
    d.text((80, 320), a1, font=font(56), fill=BLACK)
    d.text((80, 395), a2, font=font(56), fill=BLACK)
    for x, mark in ((80, "[1]"), (230, "[2]")):
        d.rounded_rectangle((x, 480, x + 130, 540), 14, fill=YELLOW)
        centered(d, (x, 480, x + 130, 540), mark, 46, BLACK)
    d.rounded_rectangle((40, 600, 620, 760), 24, fill="#fff6cc", outline="#e6c34a", width=4)
    centered(d, (40, 600, 620, 680), src1, 44, BLACK)
    centered(d, (40, 680, 620, 760), place1, 36, GREY, SEMI)
    d.rounded_rectangle((660, 600, w - 40, 760), 24, fill="#fff6cc", outline="#e6c34a", width=4)
    centered(d, (660, 600, w - 40, 680), src2, 44, BLACK)
    centered(d, (660, 680, w - 40, 760), place2, 36, GREY, SEMI)
    return img


def draw(item):
    style = item["style"]
    if style == "file":
        return file_icon(item["text"], item.get("badge", ""), WHITE)
    if style == "file-hero":
        return file_icon(item["text"], item.get("badge", ""), "#fff3b8")
    if style == "tag":
        return tag(item["text"])
    if style == "board":
        return board(item["text"])
    if style == "clock":
        return clock()
    if style == "screen":
        return screen(item["lines"])
    raise SystemExit(f"unknown texture style {style!r}")


def main():
    global FONT, SEMI
    items = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    FONT = sys.argv[3]
    semi = Path(FONT).with_name("Pretendard-SemiBold.otf")
    SEMI = str(semi) if semi.is_file() else FONT
    drawn = 0
    for item in items:
        path = out / f"{item['name']}.png"
        if not path.exists():
            draw(item).save(path)
            drawn += 1
    print(f"labels: {drawn} drawn, {len(items) - drawn} kept -> {out}")


if __name__ == "__main__":
    main()
