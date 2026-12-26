"""An arc around the subject's centre. The stage gives the arc (Stage.sweep), since only it knows where its walls are."""

import math

from blocks import ease_out
from runtime import camera_path, lerp


def path(ctx, s, p):
    a0, a1 = s.stage.sweep

    def fn(t):
        a = math.radians(lerp(a0, a1, ease_out(t / 3.0) * 0.35 + (t / 3.0) * 0.65))
        return s.view(p["radius"] * math.sin(a), p["radius"] * math.cos(a), p["lift"]), s.center
    camera_path(fn, lens=s.lens)
