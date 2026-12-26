"""A crane: the arm length stays fixed and the camera draws an arc around a pivot in front of the subject."""

import math

from blocks import ease_io, prog
from mathutils import Vector
from runtime import camera_path, lerp


def path(ctx, s, p):
    pivot = s.view(0.3, 8.3, -1.45)
    arm = p["arm"] * s.scale
    away = s.area.away

    def fn(t):
        k = ease_io(prog(t, 0.0, 2.7))
        a = math.radians(lerp(-1, 80, k))
        return pivot + away * (arm * math.cos(a)) + Vector((0, 0, arm * math.sin(a))), s.local(0, 0, lerp(-0.25, 0.1, k))
    camera_path(fn, lens=s.lens)
