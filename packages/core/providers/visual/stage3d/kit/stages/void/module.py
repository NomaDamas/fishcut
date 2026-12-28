"""The desk's area, view and lights with nothing built: props float on an invisible surface, for transparent cuts."""

import math

from mathutils import Vector
from runtime import Area, Stage

YAW, ELEV, DIST, LENS = math.radians(24), math.radians(37), 7.7, 28
X0, X1, Y0, Y1 = -3.2, 2.15, -1.85, 5.4


def build(ctx, p):
    wx, dy = X1 - X0, Y1 - Y0
    tgt = Vector((0.0, 0.5, -0.1))
    pos = tgt + DIST * Vector((math.sin(YAW) * math.cos(ELEV), -math.cos(YAW) * math.cos(ELEV), math.sin(ELEV)))
    area = Area((0.0, 0.5, 0.0), wx, dy, yaw=YAW, front=2.3, floor=0.0)
    return Stage(area, (pos, tgt), LENS, elev=ELEV, scale=1.22, sun_energy=2.4, sun_rot=(22, -6, 14), fill=(0.6, -0.6, 3.4), fill_energy=90,
                 fill_color=(1.0, 0.95, 0.85), floor_z=0.0, sweep=(-40, 50))
