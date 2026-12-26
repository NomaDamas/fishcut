"""Handheld wobble and a kick at the motion's impact moment: real position, aim and roll, no post effect."""

import math

from mathutils import Vector
from runtime import camera_path


def path(ctx, s, p):
    hit = s.moment("impact", 1.4)
    g = p["strength"] * s.scale

    def fn(t):
        hand = Vector((math.sin(t * 2.1) + 0.5 * math.sin(t * 5.3 + 1), 0.4 * math.sin(t * 1.7 + 2), math.sin(t * 2.9 + 3) + 0.4 * math.sin(t * 6.1)))
        q = t - hit
        k = math.exp(-4.6 * q) if q >= 0 else 0.0
        kick = Vector((0.3 * math.sin(q * 37), 0.2 * math.sin(q * 29 + 1), 0.26 * math.sin(q * 43 + 2))) * k
        aim = Vector((0.1 * math.sin(q * 31 + 0.5), 0, 0.14 * math.sin(q * 35 + 1.5))) * k
        roll = 0.06 * k * math.sin(q * 33) + 0.006 * math.sin(t * 2.3)
        return s.home_pos + (hand * 0.022 + kick) * g, s.home_tgt + (hand * 0.012 + aim) * g, roll
    camera_path(fn, lens=s.lens)
