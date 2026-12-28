"""A dolly back on one straight line: the aim never changes, only the distance."""

from blocks import ease_io, prog
from mathutils import Vector
from runtime import camera_path


def path(ctx, s, p):
    d = (s.home_tgt - s.home_pos).normalized()
    near_aim = s.home_tgt + Vector((0, 0, -0.52 * s.scale))  # low aim: what sits on the surface starts above the captions
    start = near_aim - d * (p["start"] * s.scale)

    def fn(t):
        k = ease_io(prog(t, 0.25, 2.3))
        pos = start - d * (p["travel"] * s.scale * k)
        return pos, pos + d
    camera_path(fn, lens=s.lens)
