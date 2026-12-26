"""A desk big enough to fill a 9:16 frame from a 3/4 view: the action stays above the caption band, drawers fill what is below."""

import math

from blocks import tex_noise, tex_wallpaper
from mathutils import Vector
from runtime import Area, Stage

YAW, ELEV, DIST, LENS = math.radians(24), math.radians(37), 7.7, 28
X0, X1, Y0, Y1, H = -3.2, 2.15, -1.85, 5.4, 3.6


def build(ctx, p):
    look = ctx.look
    cx, wx = (X0 + X1) / 2, X1 - X0
    cy, dy = (Y0 + Y1) / 2, Y1 - Y0
    look.slab("Floor", (0, 0, -H - 0.05), (60, 60, 0.1), "floor", make=lambda: tex_noise("carpet", ("344151", "2d3846", "3d4a58"), 0.4))
    wall = lambda: tex_wallpaper("95a6bc", "8092a8")
    look.slab("WallBack", (0, Y1 + 0.05, 2), (40, 0.1, 12), "wall", make=wall)
    look.slab("WallLeft", (X0 - 0.05, -4, 2), (0.1, 17, 12), "wall", make=wall)
    look.slab("DeskTop", (cx, cy, -0.05), (wx, dy, 0.1), "top", make=lambda: tex_noise("felt", ("172334", "141f30", "1a2639", "131d2d"), 1.2))
    look.slab("DeskBody", (cx, cy, -H / 2 - 0.05), (wx - 0.1, dy - 0.1, H), "wood", tone="c8a27a")
    look.slab("DeskEdge", (cx, Y0 + 0.02, -0.14), (wx, 0.06, 0.1), "wood", tone="a98560")
    for j, z in enumerate((-0.72, -1.72, -2.72)):
        for k, x in enumerate((-1.85, 0.0, 1.2)):
            look.slab(f"Drawer{j}{k}", (x, Y0 + 0.03, z), (1.75, 0.08, 0.86), "wood", tone="d6b28a")
            look.slab(f"Handle{j}{k}", (x, Y0 - 0.03, z), (0.56, 0.05, 0.07), "metal", tone="6b6e73", rough=0.35)
    tgt = Vector((0.0, 0.5, -0.1))
    pos = tgt + DIST * Vector((math.sin(YAW) * math.cos(ELEV), -math.cos(YAW) * math.cos(ELEV), math.sin(ELEV)))
    area = Area((0.0, 0.5, 0.0), wx, dy, yaw=YAW, front=2.3, floor=-H - 0.05)
    # A steep sun: a file high in the air throws its shadow on the desk, not on the wall.
    return Stage(area, (pos, tgt), LENS, elev=ELEV, scale=1.22, sun_energy=2.4, sun_rot=(22, -6, 14), fill=(0.6, -0.6, 3.4), fill_energy=90, fill_color=(1.0, 0.95, 0.85),
                 wall_y=Y1, floor_z=-H - 0.05, sweep=(-40, 50))
