"""Flies through the stage's door landmark, so only a stage that provides a door can host it."""

from blocks import ease_io, ease_out, prog
from mathutils import Vector
from runtime import camera_path, vlerp


def path(ctx, s, p):
    door = Vector(s.stage.landmarks["door"])
    outside = door + Vector((0, -3.2, -0.08))
    inside = s.view(0.1, 4.3, 0.45)
    t_door = 0.75  # the moment the camera is in the door

    def fn(t):
        pos = vlerp(outside, door, (t / t_door) ** 1.6) if t < t_door else vlerp(door, inside, ease_out(prog(t, t_door, 1.4)))
        return pos, vlerp(s.local(0.1, 0.2, 0), s.local(0, -0.6, 0.3), ease_io(prog(t, 0.6, 1.3)))
    camera_path(fn, lens=s.lens)
