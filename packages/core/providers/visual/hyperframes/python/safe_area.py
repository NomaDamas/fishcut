"""The platform safe zones for review tools, read from safe-zones.json (never part of a video).

`packages/core/templates/safe-zones.json` is the only place the numbers are written. This module holds no platform
numbers.

A rectangle is (left, top, right, bottom). `platform_rect` gives one platform's community
recommendation and `common_rect` the area inside all of them (the same rule as the editor's
`safeZoneBounds()`). These are editing recommendations, not a platform guarantee.

`list_card.py` hands the instagram rectangle to the list-card page. `fishcut hf check` warns about text below the
common rectangle with its own TypeScript reader of the same file (packages/core/providers/visual/hyperframes-command.ts).

Only 9:16 frames get a rectangle, scaled by width over the canvas width. Any other shape (16:9
`fullscreen --aspect 16:9`, a letterboxed or square clip) returns None, because a phone UI does
not cover those and a scaled portrait rectangle would be wrong there.
"""

from __future__ import annotations

import json
from pathlib import Path

ZONES = json.loads((Path(__file__).resolve().parents[4] / "templates" / "safe-zones.json").read_text(encoding="utf-8"))
PORTRAIT_SIZE = (ZONES["canvas"]["width"], ZONES["canvas"]["height"])
PLATFORMS = tuple(ZONES["community"]["platforms"])
ALL = "all"
CHOICES = (ALL, *PLATFORMS)
ASPECT_TOLERANCE = ZONES["canvas"]["aspectTolerance"]  # relative; 720x1280 and 1080x1920 are exact, 1080x1918 still counts

Rect = tuple[float, float, float, float]


def is_portrait(width: int, height: int) -> bool:
    if width <= 0 or height <= 0:
        return False
    expected = PORTRAIT_SIZE[1] / PORTRAIT_SIZE[0]
    return abs(height / width - expected) <= expected * ASPECT_TOLERANCE


def platform_rect(platform: str) -> Rect:
    """One platform's safe zone on the canvas. Unknown names raise ValueError."""
    if platform not in PLATFORMS:
        raise ValueError(f"unknown safe-zone platform {platform!r}; use one of {', '.join(CHOICES)}")
    margins = ZONES["community"]["platforms"][platform]["margins"]
    return (margins["left"], margins["top"],
            PORTRAIT_SIZE[0] - margins["right"], PORTRAIT_SIZE[1] - margins["bottom"])


def common_rect() -> Rect:
    """The area inside every platform's safe zone, by the same rule as safeZoneBounds() in the editor."""
    rects = [platform_rect(platform) for platform in PLATFORMS]
    left, top = max(r[0] for r in rects), max(r[1] for r in rects)
    return left, top, max(left, min(r[2] for r in rects)), max(top, min(r[3] for r in rects))


def zone_rect(which: str = ALL) -> Rect:
    return common_rect() if which == ALL else platform_rect(which)


def safe_rect(width: int, height: int, which: str = ALL) -> Rect | None:
    """`which` in a width x height frame's own pixels, or None to skip a frame that is not 9:16."""
    rect = zone_rect(which)
    if not is_portrait(width, height):
        return None
    k = width / PORTRAIT_SIZE[0]
    return tuple(value * k for value in rect)  # type: ignore[return-value]


def sheet_box(rect: Rect, x: int, y: int) -> tuple[int, int, int, int]:
    """The box a review sheet outlines for `rect` in a cell placed at (x, y), for PIL's inclusive rectangle: rounded to whole
    pixels with the right and bottom edges excluded, the same pixels as ffmpeg's `drawbox` with w = right - left, so every
    sheet tool draws the zone on the same pixels."""
    left, top, right, bottom = (round(value) for value in rect)
    return x + left, y + top, x + right - 1, y + bottom - 1


def clip_rect(width: int, height: int, left: int = 0, top: int = 0) -> Rect:
    """The common rectangle in the pixels of a width x height clip placed at (left, top) of the frame, kept to the clip.

    A clip covers only part of the frame, so an edge outside the clip does not limit it."""
    x0, y0, x1, y1 = common_rect()
    return (min(width, max(0, x0 - left)), min(height, max(0, y0 - top)),
            min(width, max(0, x1 - left)), min(height, max(0, y1 - top)))


def report(which: str, width: int, height: int) -> dict:
    """What a tool's JSON says it drew: the rectangle in source pixels, or None when the frame was skipped."""
    rect = safe_rect(width, height, which)
    return {"safe_area": list(rect) if rect else None, "safe_area_platform": which}

