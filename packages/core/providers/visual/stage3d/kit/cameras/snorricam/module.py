"""No body rig exists, so the hero's rig and the camera share one rotation: the hero stays fixed on screen."""

import math

from mathutils import Euler, Matrix
from runtime import anim, camera_matrix, look_matrix


def path(ctx, s, p):
    yaw = s.area.yaw
    g = p["sway"]

    def rot(t):
        return (g * 0.05 * math.sin(t * 2.3 + 0.6), g * 0.14 * math.sin(t * 2.9), yaw + g * 0.16 * math.sin(t * 2.1 + 1.0))

    anim(s.hero_rig, lambda t: {"loc": s.hero_loc(t), "rot": rot(t)})
    fs = s.focus_size
    local = look_matrix((0, -2.9 * fs, 0.12 * fs), (0, 0, -0.28 * fs))
    camera_matrix(lambda t: Matrix.Translation(s.hero_loc(t)) @ Euler(rot(t), "XYZ").to_matrix().to_4x4() @ local, lens=s.lens)
