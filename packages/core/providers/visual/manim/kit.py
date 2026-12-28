"""What a project's ManimGL scene (<project>/manim/scene.py) imports: `from kit import *`.

prerender.py runs the scene with this folder on PYTHONPATH and FISHCUT_PROJECT set to the project.
- Main(CueScene) draws the whole frame of a manim-dark project. CueScene runs on the narration clock
  (clock.Timeline): at(t) waits until the frame of t, so the next play() starts on its word, and the video ends on
  the timeline's last frame without the scene counting.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from manimlib import *  # noqa: F403  the scene file gets manimlib through this module
from manimlib import Scene

from math import radians as _radians, sin as _sin  # after manimlib, which exports names that would hide these

import clock  # noqa: F401  the scene file gets `clock` through this module too

from clock import (  # noqa: E402, F401
    UNIT, W, H, Timeline, clamp, ease_in_out, ease_out, fade, font_size, kick, length, lerp, prog, px, ramp,
    spring,
)

PROJECT = Path(os.environ.get("FISHCUT_PROJECT", "."))


def data(name: str):
    """A JSON file from the project's manim/ folder (inputs there are part of the prerender stamp)."""
    return json.loads((PROJECT / "manim" / name).read_text(encoding="utf-8"))


def redraw(func) -> Group:
    """A group rebuilt from func() on every frame. Use it instead of always_redraw for parts whose shape changes
    (new text, more points): always_redraw morphs the old mobject into the new one with become(), which pads both
    to the same family, so a family that changes size keeps growing and every frame gets slower.

    The group is the kind func() returns: a VGroup for lines and text, a Group when it also holds surfaces or glow
    dots (VGroup refuses anything that is not a VMobject)."""
    first = func()
    g = type(first)(*first.submobjects)
    g.add_updater(lambda m: m.set_submobjects(list(func().submobjects)))
    return g


def camera(scene, keys, sway: float = 2.0):
    """Ease the 3D camera between keys (seconds, theta, phi, look-at point, frame height), plus a slow sway of `sway`
    degrees. The frame's updater reads scene.now(), never dt, so two renders give the same frames. Returns
    cam(t) -> (theta, phi, look-at, height), so labels can turn to the same theta (face())."""

    def cam(t):
        th, ph, ctr, ht = keys[0][1:]
        for (t0, *k0), (t1, *k1) in zip(keys, keys[1:]):
            if t >= t0:
                e = ease_in_out(prog(t, t0, max(0.3, t1 - t0)))
                th, ph, ht = lerp(k0[0], k1[0], e), lerp(k0[1], k1[1], e), lerp(k0[3], k1[3], e)
                ctr = tuple(lerp(u, v, e) for u, v in zip(k0[2], k1[2]))
        return th + sway * _sin(0.4 * t), ph, np.array(ctr, dtype=float), ht

    scene.frame.add_updater(lambda f: f.reorient(*(lambda th, ph, c, h: (th, ph, 0, c, h))(*cam(scene.now()))))
    return cam


def face(mob, theta: float):
    """Stand a label up and turn it to a camera at `theta` (text is drawn flat in the xy plane)."""
    mob.rotate(PI / 2, RIGHT)
    mob.rotate(_radians(theta), OUT)
    return mob


class CueScene(Scene):
    """A Scene whose frames line up with the page: frame n of the video is t = n / fps on the HyperFrames clock."""

    def setup(self):
        super().setup()
        self.tl = Timeline(PROJECT)
        self.fps = self.tl.fps
        self.frames_out = 0

    def emit_frame(self):
        if not self.skip_animations:
            self.frames_out += 1
        super().emit_frame()

    def now(self) -> float:
        """The time of the frame about to be drawn, for redraw() and add_updater() parts that follow the clock."""
        return self.frames_out / self.fps

    def cue(self, group: str, key: str) -> float:
        return self.tl.cue(group, key)

    def at(self, t: float) -> None:
        """Wait until the frame of t. A cue already passed (the last play ran long) is reported, not waited for."""
        n = self.tl.frame(t) - self.frames_out
        if n < 0:
            print(f"WARN: cue at {t:.2f}s starts {-n} frame(s) late; shorten the play before it")
        elif n > 0:
            # ManimGL emits one frame per 1/fps step below the duration; half a frame short gives exactly n
            self.wait((n - 0.5) / self.fps)

    def play_at(self, t: float, *animations, **kwargs) -> None:
        self.at(t)
        self.play(*animations, **kwargs)

    def finish(self) -> None:
        """Hold the last picture to the end of the timeline. prerender.py also pads or cuts to the exact count."""
        self.at(self.tl.duration)
