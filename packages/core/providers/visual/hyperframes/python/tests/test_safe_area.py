"""The platform safe zones: one JSON file, the same rectangles in Python and TypeScript, 9:16 frames only.

The caption band of `fishcut hf check` is TypeScript now (packages/core/providers/visual/hyperframes-command.test.ts).
"""

import os
import re
import shutil
from pathlib import Path

import pytest
import safe_area

ROOT = Path(__file__).resolve().parents[7]
BUN = pytest.mark.skipif(not shutil.which("bun"), reason="Bun required for cross-language parity")

# The second and third standards this file replaced (#839). Each must not come back as a safe-zone value.
RETIRED = {
    "constant": r"PORTRAIT_SAFE",
    "rig box": r"""\bx0["']?\s*[:=]\s*100\s*,\s*["']?x1["']?\s*[:=]\s*980\b""",
    "paired names": r"\bx0\s*,\s*x1\s*=\s*100\s*,\s*980\b",
    "rectangle": r"[(\[]\s*100\s*,\s*220\s*,\s*980\s*,\s*1500\s*[)\]]",
    "x range": r"\bx\s*100\s*[~-]\s*980\b",
    "y range": r"\by\s*220\s*[~-]\s*1500\b",
    "measured band": r"\by0=\.766\b",
    "measured bottom": r"콘텐츠 하단 1470",
    "measured column": r"x 905부터",
    "measured source": r"Greencom",
    "stage box": r"x 84~996, y 220~1470",
}
SCANNED_DIRS = ("engines", "templates", "apps", "packages", "scripts/tools")
SCANNED_SUFFIXES = {".py", ".js", ".ts", ".tsx", ".md", ".css", ".json", ".html", ".sh", ".txt"}
SKIPPED_DIRS = {"node_modules", "__pycache__", ".venv", "vendor", "dist"}


def retired_hits(text):
    return sorted(name for name, pattern in RETIRED.items() if re.search(pattern, text, re.IGNORECASE))


def zones(top_bottom_left_right):
    return {
        "canvas": {"width": 1080, "height": 1920},
        "community": {"platforms": {
            name: {"margins": dict(zip(("top", "bottom", "left", "right"), margins))}
            for name, margins in top_bottom_left_right.items()
        }},
    }


@pytest.fixture
def made_up_zones(monkeypatch):
    """Numbers that are not the real ones: the rules are tested here, the real numbers only in the JSON file."""
    monkeypatch.setattr(safe_area, "ZONES", zones({"a": (10, 20, 30, 40), "b": (50, 60, 70, 80)}))
    monkeypatch.setattr(safe_area, "PLATFORMS", ("a", "b"))


def test_a_platform_rectangle_is_the_canvas_less_its_margins(made_up_zones):
    assert safe_area.platform_rect("a") == (30, 10, 1040, 1900)
    assert safe_area.platform_rect("b") == (70, 50, 1000, 1860)


def test_the_common_rectangle_is_inside_every_platform(made_up_zones):
    assert safe_area.common_rect() == (70, 50, 1000, 1860)
    assert safe_area.zone_rect("all") == safe_area.common_rect()
    assert safe_area.zone_rect("a") == safe_area.platform_rect("a")


def test_the_common_rectangle_collapses_instead_of_inverting(monkeypatch):
    """safeZoneBounds() clamps width and height at 0 when the platforms do not overlap."""
    monkeypatch.setattr(safe_area, "ZONES", zones({"a": (0, 0, 900, 0), "b": (0, 0, 0, 900)}))
    monkeypatch.setattr(safe_area, "PLATFORMS", ("a", "b"))
    left, _, right, _ = safe_area.common_rect()
    assert left == right == 900


def test_a_clip_rect_is_the_common_rectangle_where_the_clip_sits(made_up_zones):
    # the common rectangle is (70, 50, 1000, 1860)
    assert safe_area.clip_rect(1080, 1920) == (70, 50, 1000, 1860)
    assert safe_area.clip_rect(1080, 900, 0, 600) == (70, 0, 1000, 900)  # both vertical edges are outside the clip
    assert safe_area.clip_rect(1080, 900, 0, 1200) == (70, 0, 1000, 660)  # the bottom edge is inside it
    assert safe_area.clip_rect(840, 840, 120, 400) == (0, 0, 840, 840)
    assert safe_area.clip_rect(800, 840, 300, 0) == (0, 50, 700, 840)  # the right edge is inside it


def test_other_9_16_sizes_scale_by_width(made_up_zones):
    assert safe_area.safe_rect(540, 960, "a") == (15, 5, 520, 950)
    assert safe_area.safe_rect(720, 1280, "a") == pytest.approx((20, 20 / 3, 2080 / 3, 3800 / 3))
    assert safe_area.safe_rect(540, 960) == safe_area.safe_rect(540, 960, "all") == (35, 25, 500, 930)


@pytest.mark.parametrize(("left", "top", "expected"), [
    (0, 0, (20, 20, 20, 20)),
    (1000, 1860, (0, 0, 0, 0)),
    (1001, 51, (0, 0, 0, 20)),
    (71, 1861, (0, 0, 20, 0)),
])
def test_disjoint_clip_rect_collapses_to_the_nearest_clip_edge(made_up_zones, left, top, expected):
    assert safe_area.clip_rect(20, 20, left, top) == expected



def test_rounding_of_a_thumbnail_height_still_counts_as_9_16():
    assert safe_area.safe_rect(80, 142) is not None  # 142/80 is a rounded 16/9
    assert safe_area.safe_rect(216, 384, "tiktok") is not None


# 6d5a64d0b: reports preserve the platform and explicitly record every skipped frame aspect as null.
@pytest.mark.parametrize("side", [30, 80, 144, 720, 1080])
@pytest.mark.parametrize("aspect", [(1, 1), (16, 9), (4, 5)])
def test_skipped_frame_aspects_are_reported_at_any_scale(side, aspect):
    for platform in safe_area.CHOICES:
        assert safe_area.report(platform, side * aspect[0], side * aspect[1]) == {
            "safe_area": None, "safe_area_platform": platform,
        }


def test_non_portrait_frames_get_no_rectangle():
    assert safe_area.safe_rect(1920, 1080) is None  # fullscreen --aspect 16:9
    assert safe_area.safe_rect(1080, 1080) is None
    assert safe_area.safe_rect(1080, 1350, "youtube") is None  # 4:5
    assert safe_area.safe_rect(1080, 2400) is None  # taller than 9:16, a scaled rectangle would be wrong
    assert safe_area.safe_rect(0, 1920) is None
    assert safe_area.safe_rect(1080, 0) is None


def test_an_unknown_platform_is_an_error_even_on_a_frame_that_would_be_skipped():
    with pytest.raises(ValueError, match="use one of all, youtube, instagram, tiktok"):
        safe_area.safe_rect(1920, 1080, "vimeo")


def test_the_report_says_what_was_asked_and_what_was_drawn():
    assert safe_area.report("tiktok", 1080, 1920) == {
        "safe_area": list(safe_area.platform_rect("tiktok")), "safe_area_platform": "tiktok"}
    assert safe_area.report("all", 1920, 1080) == {"safe_area": None, "safe_area_platform": "all"}


# d403b5030: converting an exclusive safe rectangle to a PIL box keeps exactly its pixels at every sheet offset.
@pytest.mark.parametrize("scale", [0.125, 0.25, 0.5, 1, 2])
@pytest.mark.parametrize("tile", range(6))
def test_sheet_box_preserves_rounded_pixel_extent_at_any_cell(scale, tile):
    rect = safe_area.safe_rect(round(1080 * scale), round(1920 * scale))
    x, y = (tile % 3) * 540, (tile // 3) * 960
    left, top, right, bottom = safe_area.sheet_box(rect, x, y)
    assert (left, top) == (x + round(rect[0]), y + round(rect[1]))
    assert right - left + 1 == round(rect[2]) - round(rect[0])
    assert bottom - top + 1 == round(rect[3]) - round(rect[1])


@BUN
def test_retired_standards_do_not_come_back():
    """The numbers live in safe-zones.json. A frame's own placement numbers are not safe-zone values and stay."""
    found = []
    for scanned in SCANNED_DIRS:
        for folder, dirs, names in os.walk(ROOT / scanned):
            dirs[:] = [name for name in dirs if name not in SKIPPED_DIRS]
            for name in names:
                path = Path(folder) / name
                if path.suffix not in SCANNED_SUFFIXES or path == Path(__file__):
                    continue
                hits = retired_hits(path.read_text(encoding="utf-8", errors="replace"))
                if hits:
                    found.append(f"{path.relative_to(ROOT).as_posix()}: {', '.join(hits)}")
    assert not found, "These restate a retired safe-zone standard. Point to packages/core/templates/safe-zones.json:\n" + "\n".join(found)


@pytest.mark.parametrize("text", [
    "const SAFE = { x0: 100, x1: 980, y0: 220, y1: 1500 };",
    'room = {"x0": 100, "x1": 980, "y0": 250}',
    "X0, X1 = 100, 980",
    "PORTRAIT_SAFE = (100, 220, 980, 1500)",
    "[100, 220, 980, 1500]",
    "글자는 x 100~980 안에 둔다",
    "x 100-980, y 220-1500",
    '--caption-zone "x0=0;y0=.766;x1=1;y1=1"',
    "콘텐츠 하단 1470px",
])
def test_the_scan_catches_every_form_of_the_old_numbers(text):
    assert retired_hits(text)


@pytest.mark.parametrize("text", [
    '"area": [0, 160, 1080, 1470]',  # letterbox's expanded visual area
    "자막 y 1250~1470",  # fullscreen's caption band
    "카드 840x1000(top 460, left 120)",
    "max-width: 980px; width: 100px;",
    "y 1500 아래가 비어 있다",
    "36.766667",
])
def test_the_scan_leaves_unrelated_numbers_alone(text):
    assert not retired_hits(text)


def test_the_platform_choices():
    assert safe_area.CHOICES == ("all", "youtube", "instagram", "tiktok")
