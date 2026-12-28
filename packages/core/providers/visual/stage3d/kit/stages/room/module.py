"""The room of the camera set: its extras stand outside the home view, for the cameras that move to find them."""

import math

from blocks import PI, empty, image, material, tex_noise, tex_wallpaper
from runtime import Area, Stage


def wall_clock(ctx, name, loc, r, h, m, tex):
    look = ctx.look
    x, y, z = loc
    look.slab(f"{name}Frame", (x, y + 0.02, z), (2.2 * r, 0.04, 2.2 * r), "trim", tone="2b2b2e")
    look.plate(f"{name}Face", (x, y - 0.001, z), (2 * r, 2 * r), material(f"{name}face", image(tex), closest=False, emit=0.15, rough=0.6), rot=(PI / 2, 0, 0))
    hp, mp = empty(f"{name}H", (x, y - 0.008, z)), empty(f"{name}M", (x, y - 0.014, z))
    look.slab(f"{name}HourHand", (0, 0, r * 0.24), (0.05 * r / 0.3, 0.006, r * 0.52), "trim", tone="1d1d1f", parent=hp)
    look.slab(f"{name}MinHand", (0, 0, r * 0.36), (0.03 * r / 0.3, 0.006, r * 0.8), "trim", tone="1d1d1f", parent=mp)
    hp.rotation_euler = (0, math.radians((h % 12 + m / 60) * 30), 0)
    mp.rotation_euler = (0, math.radians(m * 6), 0)


def build(ctx, p):
    look = ctx.look
    look.slab("Floor", (0, 0, -0.05), (40, 40, 0.1), "floor", make=lambda: tex_noise("carpet", ("344151", "2d3846", "3d4a58"), 0.4))
    wall = lambda: tex_wallpaper("d0d8e2", "bcc6d2")
    look.slab("WallBack", (0, 3.5, 4.5), (40, 0.1, 9), "wall", make=wall)
    for x in (-9, 9):
        look.slab(f"WallSide{x}", (x, -3, 3), (0.1, 13, 6), "wall", make=wall)
    look.table(0, 0.2, 0.75, 3.4, 1.4, 1.5, 0.7)
    # Outside the home view; what the moving cameras discover.
    look.slab("Glass", (-6.2, 3.44, 2.8), (2.2, 0.001, 2.0), "glass", tone="bfe3ff", emit=1.1)
    for j, (dx, dz, sx, sz) in enumerate(((0, 1.05, 2.36, 0.12), (0, -1.05, 2.36, 0.12), (-1.15, 0, 0.12, 2.2), (1.15, 0, 0.12, 2.2), (0, 0, 0.08, 2.0))):
        look.slab(f"Frame{j}", (-6.2 + dx, 3.4, 2.8 + dz), (sx, 0.08, sz), "decor", tone="f6f4ef")
    look.slab("Pot", (3.3, 2.9, 0.25), (0.5, 0.5, 0.5), "decor", tone="c8823f")
    look.slab("Plant", (3.3, 2.9, 0.95), (0.65, 0.65, 0.9), "decor", tone="3f8f4a")
    look.slab("Plant2", (3.3, 2.9, 1.55), (0.4, 0.4, 0.4), "decor", tone="4aa356")
    wall_clock(ctx, "Clock", (-3.15, 3.43, 3.2), 0.32, 9, 0, ctx.tex("clock"))
    look.sign("Board", ctx.tex("board", text=p["board_text"]), 3.4, (-8.92, -2.0, 2.4), rz=PI / 2, emit=0.3, backing="9aa3b0")
    # A partition with a door: behind every view except a camera that starts outside it.
    gate_x, door_w, door_h, wall_h, gate_y = 0.15, 1.2, 2.6, 3.6, -9.5
    part = lambda: tex_wallpaper("adb8c6", "9ca8b7")
    look.slab("PartL", (gate_x - door_w / 2 - 10, gate_y, wall_h / 2), (20, 0.25, wall_h), "wall", make=part)
    look.slab("PartR", (gate_x + door_w / 2 + 10, gate_y, wall_h / 2), (20, 0.25, wall_h), "wall", make=part)
    look.slab("PartTop", (gate_x, gate_y, (door_h + wall_h) / 2), (door_w, 0.25, wall_h - door_h), "wall", make=part)
    for side in (-1, 1):
        look.slab(f"Trim{side}", (gate_x + side * (door_w / 2 + 0.06), gate_y - 0.02, door_h / 2), (0.12, 0.32, door_h), "trim", tone="2b2f36")
    look.slab("TrimTop", (gate_x, gate_y - 0.02, door_h + 0.06), (door_w + 0.24, 0.32, 0.12), "trim", tone="2b2f36")
    area = Area((0, 0.2, 0.75), 3.4, 1.4, front=0.7, floor=-0.75)
    return Stage(area, ((0.2, -6.1, 2.2), (0, 0.2, 1.62)), 24, sun_energy=2.2, sun_rot=(50, -10, -30), fill=(0, -1.2, 2.4), fill_energy=80, wall_y=3.44, floor_z=0.0,
                 landmarks={"door": (gate_x, gate_y, 1.8), "aside": (-8.92, -2.0, 2.4)})
