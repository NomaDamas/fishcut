"""From the home view to a close view of the focus, starting around the motion's reveal moment."""

from blocks import ease_io, prog
from mathutils import Vector
from runtime import camera_path, vlerp


def path(ctx, s, p):
    close = s.near(0, p["distance"], 0)
    aim = s.focus + Vector((0, 0, -0.28 * s.focus_size))
    t0 = s.moment("reveal", 1.1) - 0.05

    def fn(t):
        k = ease_io(prog(t, t0, p["duration"]))
        return vlerp(s.home_pos, close, k), vlerp(s.home_tgt, aim, k)
    camera_path(fn, lens=s.lens)
