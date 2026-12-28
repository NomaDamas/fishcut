"""High overhead to just in front of the subject. No airframe wobble."""

from blocks import ease_io, ease_out, prog
from runtime import camera_path, lerp, vlerp


def path(ctx, s, p):
    def fn(t):
        k = prog(t, 0.0, 2.2)
        e1, e2 = ease_io(k), ease_out(k)
        pos = s.view(lerp(0.1, 0.2, e1), lerp(1.6, 5.4, e1), lerp(p["height"], 0.8, e2))
        return pos, vlerp(s.local(0, 0.2, -0.65), s.local(0, -0.2, 0.2), e1)
    camera_path(fn, lens=s.lens)
