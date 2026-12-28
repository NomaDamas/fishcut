"""A rigid mount solved from the last pose: resting on the fallen object, looking across it at the focus."""

from mathutils import Vector
from runtime import camera_matrix, look_matrix


def path(ctx, s, p):
    settled = s.rider(3.0)
    final = look_matrix(s.rider_end - s.area.away * 0.85 + Vector((0, 0, 0.2)), s.focus + Vector((0, 0, -1.09)))  # 12 degrees up: the object stays in the bottom of the frame
    mount = settled.inverted() @ final
    camera_matrix(lambda t: s.rider(t) @ mount, lens=s.lens)
