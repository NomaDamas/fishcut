"""The narration clock and page coordinates for ManimGL scenes, without manimlib, so tests can import it.

A whole-frame scene (manim-dark) reads scene and cue times from the project's build/timeline.json and
build/cues.json (the provider writes them from the document's word times). The picture is W x H px and the
ManimGL frame is 8 units tall, so one unit is H / 8 px (240 on the page); px() turns a pixel (from the top left)
into a scene point.
"""

from __future__ import annotations

import json
import math
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

W, H = 1080, 1920
FRAME_HEIGHT = 8  # ManimGL's frame height in units; the width follows the resolution's aspect ratio
UNIT = H / FRAME_HEIGHT  # px per unit
# ManimGL's Text("0") is one unit tall at font size 144 (font_size_for_unit_height). A CSS font of S px has digits
# about 0.72 S tall.
DIGIT_HEIGHT = 0.72
UNIT_FONT_SIZE = 144


def px(x: float, y: float) -> tuple[float, float, float]:
    """A page pixel (x right, y down from the top left) as a scene point (x right, y up from the center)."""
    return ((x - W / 2) / UNIT, (H / 2 - y) / UNIT, 0.0)


def length(d: float) -> float:
    """A length in page pixels as scene units."""
    return d / UNIT


def font_size(css_px: float) -> float:
    """The ManimGL font_size whose digits are as tall as a CSS font of css_px on the page."""
    return css_px * DIGIT_HEIGHT * UNIT_FONT_SIZE / UNIT


# Motion on the clock: the same closed forms as the HyperFrames starter's hf/src/core.js, so a drawn value that
# settles with spring(t, cue) moves like a caption that settles with the same call.
# ManimGL's own animations (Write, ShowCreation, Transform) run through play(); these are for values a frame
# updater reads from t, which keep moving while the next cue's play() runs.


def clamp(x: float, a: float = 0.0, b: float = 1.0) -> float:
    return min(b, max(a, x))


def lerp(a: float, b: float, p: float) -> float:
    return a + (b - a) * p


def prog(t: float, t0: float, d: float) -> float:
    return clamp((t - t0) / d)


def ease_out(p: float) -> float:
    return 1 - (1 - p) ** 3


def ease_in_out(p: float) -> float:
    return 4 * p**3 if p < 0.5 else 1 - (-2 * p + 2) ** 3 / 2


def spring(t: float, t0: float, freq: float = 3, damp: float = 0.6) -> float:
    """Closed-form spring from 0 at t0 toward 1; freq in Hz, damp the damping ratio."""
    x = t - t0
    if x <= 0:
        return 0.0
    w = 2 * math.pi * freq
    if damp < 1:
        wd = w * math.sqrt(1 - damp * damp)
        return 1 - math.exp(-damp * w * x) * (math.cos(wd * x) + (damp * w / wd) * math.sin(wd * x))
    return 1 - math.exp(-w * x) * (1 + w * x)


def kick(t: float, t0: float, freq: float = 2.2, decay: float = 8) -> float:
    """One bounce out from 0 and back."""
    x = t - t0
    if x < 0 or x > 1.5:
        return 0.0
    return math.exp(-x * decay) * math.sin(x * 2 * math.pi * freq)


def fade(t: float, t0: float, d: float = 0.08) -> float:
    return 0.0 if t < t0 else min(1.0, (t - t0) / d)


def ramp(t: float, segs: list[tuple[float, float, float, float]], first: float) -> float:
    """A value that eases to each target over its segment. segs = [(start, end, from, to), ...] in time order."""
    v = first
    for t0, t1, a, b in segs:
        if t >= t0:
            v = lerp(a, b, ease_in_out(prog(t, t0, max(0.3, t1 - t0))))
    return v


class Timeline:
    """The project's clock: duration, fps, scene starts and resolved cue seconds."""

    def __init__(self, project: Path):
        project = Path(project)
        tl = json.loads((project / "build" / "timeline.json").read_text(encoding="utf-8"))
        cues = project / "build" / "cues.json"
        self.duration = float(tl["duration"])
        self.fps = int(tl.get("fps", 30))
        # Older timeline files contain seconds only. Match the provider's nearest-frame rounding.
        self.frames = int(tl["frames"]) if "frames" in tl else max(1, self._nearest_frame(self.duration))
        self.scenes = {s["id"]: (float(s["start"]), float(s["end"])) for s in tl["scenes"]}
        self.cues = json.loads(cues.read_text(encoding="utf-8")) if cues.is_file() else {}

    def _nearest_frame(self, t: float) -> int:
        return int((Decimal(str(t)) * self.fps).to_integral_value(rounding=ROUND_HALF_UP))

    def frame(self, t: float) -> int:
        """The video frame shown at t seconds. Frame 0 is t = 0, the page's first frame."""
        return self.frames if t == self.duration else self._nearest_frame(t)

    def start(self, scene: str) -> float:
        return self.scenes[scene][0] if scene in self.scenes else self.duration

    def end(self, scene: str) -> float:
        return self.scenes[scene][1] if scene in self.scenes else self.duration

    def cue(self, group: str, key: str) -> float:
        try:
            return float(self.cues[group][key])
        except KeyError:
            raise KeyError(f"cue {group}.{key} is not in build/cues.json; add it to the cues of manim.render") from None
