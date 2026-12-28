"""A very fast move with a dead-precise stop."""

import math

from blocks import PI, prog
from mathutils import Vector
from runtime import camera_path, ease_expo, vlerp


def path(ctx, s, p):
    close = s.near(2.15, 2.15, 0.05)
    aim = s.focus + Vector((0, 0, -0.3 * s.focus_size))
    t0 = p["start"]

    def fn(t):
        k = ease_expo(prog(t, t0, 0.5))
        return vlerp(s.home_pos, close, k) + Vector((0, 0, 0.4 * s.scale * math.sin(k * PI))), vlerp(s.home_tgt, aim, k)
    camera_path(fn, lens=s.lens)
