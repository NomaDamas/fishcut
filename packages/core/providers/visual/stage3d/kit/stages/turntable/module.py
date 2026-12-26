"""A turntable on a plinth: everything spawned on it hangs from the disc, so it turns with it."""

import math

from blocks import PI, ease_out, empty, tex_noise, tex_wallpaper
from runtime import Area, Stage, anim


def build(ctx, p):
    look = ctx.look
    look.slab("Floor", (0, 0, -0.05), (40, 40, 0.1), "floor", make=lambda: tex_noise("carpet", ("344151", "2d3846", "3d4a58"), 0.4))
    look.slab("WallBack", (0, 3.5, 4.5), (40, 0.1, 9), "wall", make=lambda: tex_wallpaper("d0d8e2", "bcc6d2"))
    look.slab("Plinth", (0, 0, 0.4), (2.5, 2.5, 0.8), "wood", tone="c8a27a")
    table = empty("Turn", (0, 0, 0.8))
    look.cyl("Disc", (0, 0, 0.05), 1.15, 0.1, "f6f4ef", verts=48, parent=table)
    for a in range(12):
        look.box(f"Tick{a}", (1.05 * math.cos(a * PI / 6), 1.05 * math.sin(a * PI / 6), 0.105), (0.12, 0.05, 0.01), "2f6fd0", rot=(0, 0, a * PI / 6), parent=table)
    turns = p["turns"]
    anim(table, lambda t: {"rot": (0, 0, -2 * PI * turns * (1 - ease_out(min(t / 2.9, 1.0))))})
    area = Area((0, 0, 0.1), 2.3, 2.3, mount=table, floor=-0.9, world_origin=(0, 0, 0.9))
    return Stage(area, ((0.0, -5.7, 2.4), (0, 0, 1.15)), 24, elev=math.atan2(1.25, 5.7), sun_energy=2.2, sun_rot=(50, -10, -30), fill=(-1.2, -3.0, 3.0), fill_energy=60,
                 fill_color=(1.0, 0.95, 0.88), wall_y=3.44, floor_z=0.0)
