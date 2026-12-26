"""Shared props and sets of the what-if shorts, built from packages/core/providers/visual/stage3d/blocks.py primitives only.

The mosquito what-if (projects/what-if-mosquito-fat, ko and en) first wrote these inside its shots.py. A shots.py in
Blender imports this file after it has set blocks.N, W, H, TEX and FONT (packages/core/providers/visual/stage3d/README.md) and hands over
its per-shot generator once:

    import props_whatif
    props_whatif.rng = rng  # tree() draws its leaf colours from it, so every shot keeps its own sequence

Camera framing is not here: each project fits its camera sensor itself. Helpers that add objects keep the creation
order and the random draws of the original, so a shot exports the same scene as before the move.

The AutoRAG what-if (projects/what-if-autorag, #845) added the jet with a door (airplane, parked_jet), and the boarding
stairs and stair truck that run along its side up to that door (boarding_stairs). The suitcase a person rolls or
carries is blocks.suitcase.
"""

import math
import random

from blocks import (
    HAIR,
    PI,
    SKIN,
    Vector,
    box,
    clamp01,
    cone,
    cyl,
    drive,
    ease_io,
    empty,
    face_image,
    hexc,
    material,
    pixel_image,
    plane,
    point,
    rng,  # the fallback sequence; a shots.py replaces props_whatif.rng with its per-shot one
    sign,
    solid,
    sun,
    tex_floor_wood,
    tex_noise,
    tex_tile,
    tex_wall_stone,
    tex_wallpaper,
)

# ---------------------------------------------------------------- mosquitoes


def mosquito(name, scale=1.0, belly=None):
    """Blocks for body and legs, translucent wings. Head toward +Y. belly='fat' gives a full yellow abdomen."""
    bug = empty(name)
    m_bug = solid("2b2b2e", rough=0.5)
    m_wing = solid("f2f6ff", rough=0.2, alpha=0.45)
    parts = [
        box(f"{name}Body", (0, 0, 0), (0.025, 0.09, 0.025), m_bug),
        box(f"{name}Head", (0, 0.055, 0.005), (0.02, 0.02, 0.02), m_bug),
        box(f"{name}Nose", (0, 0.09, -0.005), (0.004, 0.05, 0.004), m_bug),
    ]
    if belly == "fat":
        parts.append(box(f"{name}Belly", (0, -0.03, -0.004), (0.042, 0.06, 0.04), solid("ffd84d", rough=0.4)))
    for side in (-1, 1):
        for k, dy in enumerate((-0.02, 0.0, 0.02)):
            parts.append(box(f"{name}Leg{side}{k}", (side * 0.035, dy, -0.02), (0.05, 0.004, 0.004), m_bug, rot=(0, side * 0.6, 0)))
    wings = [plane(f"{name}Wing{side}", (side * 0.035, -0.01, 0.018), (0.06, 0.03), m_wing) for side in (-1, 1)]
    for p in parts + wings:
        p.parent = bug
    for w, side in zip(wings, (-1, 1)):
        drive(w, "rotation_euler", 1, f"{side} * 0.7 * sin(frame * 2.6)")
    bug.scale = (scale,) * 3
    return bug


def swarm(n, center, radius, scale=1.0, belly=None, height=0.3, speed=0.06, seed=1):
    """Mosquitoes orbiting a point with drivers, so a swarm costs no keyframes."""
    r = random.Random(seed)
    cx, cy, cz = center
    for i in range(n):
        b = mosquito(f"Sw{i}", scale, belly)
        rad = radius * r.uniform(0.5, 1.0)
        w = speed * r.uniform(0.7, 1.3) * r.choice((-1, 1))
        ph = r.uniform(0, 2 * PI)
        hz = r.uniform(-height, height)
        drive(b, "location", 0, f"{cx} + {rad:.3f} * cos(frame * {w:.4f} + {ph:.3f})")
        drive(b, "location", 1, f"{cy} + {rad:.3f} * sin(frame * {w:.4f} + {ph:.3f})")
        drive(b, "location", 2, f"{cz + hz:.3f} + {0.25 * height:.3f} * sin(frame * {3 * abs(w):.4f} + {ph:.3f})")
        heading = "0" if w < 0 else "pi"
        drive(b, "rotation_euler", 2, f"frame * {w:.4f} + {ph:.3f} + {heading}")


# ---------------------------------------------------------------- sets

BX, BY = 0.6, 1.25  # the bed's centre; the sleeper's head lies at HEAD
HEAD = Vector((BX, BY + 0.72, 0.85))


def bedroom(night=True, mood="sleep", net=False, lamp_on=False):
    m_wood = material("bedwood", pixel_image("bedwood", 16, 16, lambda x, y: hexc("efe6d6") if y % 4 else hexc("d9cdb7")), box_scale=0.35)
    m_sheet = solid("f6f4ef")
    m_blanket = material("blanket", pixel_image("blanket", 16, 16, lambda x, y: hexc("5b8fd6") if (x // 2 + y // 2) % 2 else hexc("4a7cc2")), box_scale=0.4)
    box("Floor", (0, 0, -0.05), (6, 6, 0.1), tex_floor_wood())
    m_wall = tex_wall_stone()
    box("WallBack", (0, 2.55, 2.0), (6, 0.1, 4), m_wall)
    box("WallLeft", (-2.55, 0, 2.0), (0.1, 6, 4), m_wall)
    box("Rug", (-0.7, -0.4, 0.01), (1.4, 1.0, 0.02), material("rug", pixel_image("rug", 8, 8, lambda x, y: hexc("c94f5a") if (x + y) % 3 else hexc("e06a72")), box_scale=0.6))
    box("Shelf", (-2.25, 1.2, 0.5), (0.5, 0.9, 1.0), m_wood)
    # Window on the back wall: the night sky or the morning.
    glass = solid("1b2a55" if night else "bfe3ff", emit=0.6 if night else 1.2)
    plane("Glass", (-1.0, 2.49, 2.1), (1.2, 1.1), glass, rot=(PI / 2, 0, 0))
    for dx, dz, sx, sz in ((0, 0.6, 1.36, 0.1), (0, -0.6, 1.36, 0.1), (-0.65, 0, 0.1, 1.3), (0.65, 0, 0.1, 1.3), (0, 0, 0.06, 1.2)):
        box("Frame", (-1.0 + dx, 2.47, 2.1 + dz), (sx, 0.08, sz), solid("f6f4ef"))
    if night:
        box("Moon", (-1.3, 2.485, 2.35), (0.16, 0.01, 0.16), solid("fff3c4", emit=3.0))
    # Bed along Y, head end at the back wall.
    box("BedFrame", (BX, BY, 0.2), (1.3, 2.3, 0.4), m_wood)
    box("Mattress", (BX, BY, 0.45), (1.2, 2.2, 0.12), m_sheet)
    box("Headboard", (BX, BY + 1.12, 0.6), (1.3, 0.12, 0.8), m_wood)
    box("Pillow", (BX, BY + 0.78, 0.56), (0.8, 0.42, 0.14), m_sheet)
    box("Blanket", (BX, BY - 0.27, 0.56), (1.24, 1.45, 0.14), m_blanket)
    # Bedside table and lamp on the sleeper's left (-X).
    box("Nightstand", (BX - 1.0, BY + 0.85, 0.3), (0.5, 0.45, 0.6), m_wood)
    box("LampBase", (BX - 1.0, BY + 0.85, 0.66), (0.14, 0.14, 0.12), solid("2b2b2e"))
    box("LampPole", (BX - 1.0, BY + 0.85, 0.82), (0.04, 0.04, 0.24), solid("2b2b2e"))
    box("LampShade", (BX - 1.0, BY + 0.85, 1.0), (0.3, 0.3, 0.22), solid("ffe9a8", emit=2.5 if lamp_on else 0.0))
    # Sleeper on the back: head on the pillow, face up.
    skin = solid(SKIN["light"])
    box("SHead", HEAD, (0.42, 0.42, 0.42), skin)
    box("SHairBack", HEAD + Vector((0, 0.17, 0.0)), (0.44, 0.1, 0.44), solid(HAIR["black"]))
    plane("SFace", HEAD + Vector((0, 0, 0.2105)), (0.42, 0.42), material("sface", face_image("sface", SKIN["light"], HAIR["black"], mood)))
    box("SShoulders", (BX, BY + 0.32, 0.6), (0.62, 0.36, 0.12), solid("e0574f"))
    box("SArmOut", (BX + 0.48, BY + 0.05, 0.66), (0.16, 0.6, 0.14), skin)
    box("SSleeve", (BX + 0.48, BY + 0.38, 0.66), (0.18, 0.2, 0.16), solid("e0574f"))
    # The left arm hangs off a shoulder pivot so it can reach for the lamp.
    shoulder = empty("SShoulderL", (BX - 0.36, BY + 0.38, 0.66))
    box("SSleeveL", (0, -0.08, 0), (0.18, 0.2, 0.16), solid("e0574f"), parent=shoulder)
    box("SArmL", (0, -0.38, 0), (0.16, 0.5, 0.14), skin, parent=shoulder)
    if net:
        m_net = solid("ffffff", alpha=0.15, rough=0.3)
        box("Net", (BX, BY, 1.25), (1.6, 2.6, 1.6), m_net)
        for dx in (-0.8, 0.8):
            for dy in (-1.3, 1.3):
                box("NetPole", (BX + dx, BY + dy, 1.25), (0.03, 0.03, 1.6), solid("f6f4ef"))
    if night:
        setup_light_night()
    else:
        sun(2.4, (50, -15, -35))
    return shoulder


def setup_light_night():
    sun(1.4, (55, -10, -150), color=(0.7, 0.8, 1.0))
    point((-1.0, 1.8, 2.4), 60, (0.6, 0.7, 1.0), 0.5)
    point((1.6, -1.0, 2.6), 80, (0.75, 0.8, 1.0), 1.0)


def living_room():
    box("Floor", (0, 0, -0.05), (7, 7, 0.1), tex_floor_wood())
    m_wall = tex_wallpaper()
    box("WallBack", (0, 2.55, 2.0), (7, 0.1, 4), m_wall)
    box("WallLeft", (-3.05, 0, 2.0), (0.1, 7, 4), m_wall)
    box("TVStand", (0, 2.25, 0.3), (2.2, 0.5, 0.6), solid("6b4a2e"))
    box("TV", (0, 2.42, 1.85), (1.9, 0.08, 1.1), solid("1d1d1f"))
    sign("tv_news", 1.76, (0, 2.37, 1.85), emit=1.0, backing=None)
    box("Plant", (1.6, 2.2, 0.45), (0.3, 0.3, 0.9), solid("3f8f4a"))
    box("Pot", (1.6, 2.2, 0.15), (0.34, 0.34, 0.3), solid("c8823f"))
    # Sofa facing the TV.
    m_sofa = solid("7b8fa6")
    box("SofaSeat", (0, -0.6, 0.25), (2.0, 0.8, 0.5), m_sofa)
    box("SofaBack", (0, -1.05, 0.65), (2.0, 0.2, 0.9), m_sofa)
    for dx in (-1.05, 1.05):
        box("SofaArm", (dx, -0.65, 0.4), (0.2, 0.9, 0.8), m_sofa)


def outdoor(ground="grass", size=80):
    colors = {
        "grass": ("6fbf4a", "62b141", "7ccb55", "58a33a"),
        "savanna": ("c9b45a", "bfa94f", "d4c06a", "a99a48", "8fa64a"),
        "snow": ("f7f9fc", "eef2f7", "ffffff", "e4eaf2"),
        "asphalt": ("6b6e73", "62656a", "73767b", "5a5d62"),
    }[ground]
    box("Ground", (0, 0, -0.05), (size, size, 0.1), tex_noise(ground, colors, 0.35))


def tree(loc, kind="round", h=2.2):
    x, y, z = loc
    box("Trunk", (x, y, z + h / 2), (0.25, 0.25, h), solid("7a5230"))
    if kind == "round":
        for dx, dy, dz, s in ((0, 0, h + 0.3, 1.3), (0.4, 0.2, h - 0.1, 0.8), (-0.4, -0.1, h, 0.9)):
            box("Leaves", (x + dx, y + dy, z + dz), (s, s, s), solid(rng.choice(("3f8f4a", "4aa356", "37803f"))))
    elif kind == "acacia":
        box("Canopy", (x, y, z + h + 0.1), (2.6, 2.2, 0.35), solid("5f8f3a"))
        box("Canopy2", (x + 0.3, y, z + h + 0.38), (1.8, 1.6, 0.25), solid("6fa044"))
    elif kind == "bare":
        for dx, dz, rot in ((0.35, h * 0.75, -0.7), (-0.3, h * 0.85, 0.6), (0.15, h * 0.95, -0.3)):
            box("Branch", (x + dx, y, z + dz), (0.1, 0.1, 0.8), solid("7a5230"), rot=(0, rot, 0))


def hut(loc, r=1.0):
    x, y, z = loc
    cyl("HutWall", (x, y, z + 0.7), r, 1.4, solid("b5835a"), verts=8)
    cone("HutRoof", (x, y, z + 1.85), r * 1.3, 1.0, solid("d9b56a"), verts=8)
    box("HutDoor", (x, y - r * 0.93, z + 0.5), (0.45, 0.1, 0.9), solid("5a3a22"))


def airport():
    box("Floor", (0, 0, -0.05), (16, 12, 0.1), tex_tile("eef0f3", "cdd2d9", 0.18))
    box("WallBack", (0, 4, 3.0), (16, 0.1, 6), solid("f2f4f7"))
    for i in range(5):
        plane("Glass", (-6 + i * 3, 3.94, 2.2), (2.6, 3.2), solid("a9d8ff", emit=1.0), rot=(PI / 2, 0, 0))
    box("Plane", (2, 6, 1.6), (9, 1.6, 1.4), solid("ffffff"))
    box("Tail", (-2.2, 6, 2.8), (1.2, 0.3, 1.6), solid("2f6fd0"))


def savanna(sky_sunset=False):
    outdoor("savanna", 120)
    for x, y in ((-5, 9), (6, 12), (-10, 16), (11, 18)):
        tree((x, y, 0), "acacia", 2.6)
    for x, y in ((-2.8, 5.5), (2.2, 6.5), (5.5, 4.5)):
        hut((x, y, 0))
    for x in range(-30, 31, 8):
        box("Hill", (x, 45, 1.5), (9, 4, 3 + (x % 3)), solid("b8a26a" if not sky_sunset else "8c5a3c"))


# ---------------------------------------------------------------- planes and boarding

DOOR_X, DOOR_Z = 1.45, -0.22  # the front door's centre x and its sill height, in airplane units


def airplane(name, loc, scale=1.0, tail="2f6fd0", rz=0.0, gear=False):
    """A blocky jet along +X (nose at +X): a rounded body section, nose and tail cones, cockpit glass, swept wings with
    winglets, engines with dark intakes, a row of windows, a front door on both sides (DOOR_X, sill at DOOR_Z) and,
    with gear=True, landing gear to stand on the ground. Returns the root empty."""
    g = empty(name, loc)
    w = solid("f6f7f9", rough=0.35)
    t = solid(tail)
    grey, dark = solid("c9ced6"), solid("24324a")
    parts = [
        box(f"{name}Body", (0, 0, 0), (3.6, 0.62, 0.5), w),
        box(f"{name}BodyR", (0, 0, 0), (3.6, 0.5, 0.62), w),
        box(f"{name}Nose", (1.98, 0, -0.02), (0.38, 0.54, 0.46), w),
        box(f"{name}NoseTip", (2.24, 0, -0.05), (0.18, 0.38, 0.32), w),
        box(f"{name}Cockpit", (2.02, 0, 0.11), (0.2, 0.555, 0.1), dark),
        box(f"{name}Tail", (-2.02, 0, 0.05), (0.46, 0.5, 0.46), w),
        box(f"{name}TailTip", (-2.36, 0, 0.13), (0.26, 0.3, 0.28), w),
        box(f"{name}Fin", (-2.12, 0, 0.66), (0.62, 0.07, 0.82), t, rot=(0, -0.38, 0)),
        box(f"{name}Stripe", (0.1, 0, -0.06), (3.8, 0.634, 0.06), t),
        box(f"{name}Belly", (0, 0, -0.27), (3.2, 0.36, 0.06), grey),
    ]
    for side in (-1, 1):
        parts.append(box(f"{name}Wing", (-0.15, side * 1.15, -0.18), (0.95, 2.0, 0.07), w, rot=(0, 0, side * 0.42)))
        parts.append(box(f"{name}Winglet", (-0.62, side * 2.12, -0.04), (0.32, 0.06, 0.3), t))
        parts.append(box(f"{name}Stab", (-2.2, side * 0.42, 0.18), (0.38, 0.62, 0.05), w, rot=(0, 0, side * 0.42)))
        parts.append(box(f"{name}Engine", (0.32, side * 0.98, -0.38), (0.62, 0.3, 0.3), grey))
        parts.append(box(f"{name}Intake", (0.64, side * 0.98, -0.38), (0.04, 0.22, 0.22), dark))
    for i in range(11):
        parts.append(box(f"{name}Win", (-1.45 + i * 0.27, 0, 0.12), (0.12, 0.636, 0.1), dark))
    parts.append(box(f"{name}Door", (DOOR_X, 0, DOOR_Z + 0.21), (0.17, 0.638, 0.42), dark))
    parts.append(box(f"{name}DoorFrame", (DOOR_X, 0, DOOR_Z + 0.21), (0.23, 0.6365, 0.48), grey))
    if gear:
        for gx, gy in ((1.7, 0.0), (0.0, -0.45), (0.0, 0.45)):
            parts.append(box(f"{name}Strut", (gx, gy, -0.47), (0.06, 0.06, 0.34), grey))
            parts.append(box(f"{name}Wheel", (gx, gy, -0.66), (0.2, 0.12, 0.2), solid("2b2b2e")))
    for p in parts:
        p.parent = g
    g.rotation_euler = (0, 0, rz)
    g.scale = (scale,) * 3
    return g


def parked_jet(door_x, y=4.0, z=2.25, scale=3.6, tail="2f6fd0"):
    """A jet on its gear whose door is at world x = door_x. Returns (root, y of its -Y fuselage side, the sill height)
    for boarding_stairs."""
    jet = airplane("Jet", (door_x - DOOR_X * scale, y, z), scale, tail=tail, gear=True)
    return jet, y - 0.31 * scale, z + DOOR_Z * scale


def rail(name, p0, p1, w, mat):
    """A square bar from p0 to p1 (a handrail, a beam). Returns its pivot at p0."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    piv = empty(name, p0)
    piv.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    box(f"{name}Bar", (0, 0, d.length / 2), (w, w, d.length), mat, parent=piv)
    return piv


def boarding_stairs(door_x, y, sill, steps=6, run=0.3, width=1.0, truck="3d7dd8"):
    """Stairs on a stair truck that run along the -Y side of a parked jet and rise toward its door (-X) to a landing
    at the sill, with handrails. door_x is the door's world x, y the stairs' centre line (about 0.55 off the fuselage
    side), sill the door's height (parked_jet gives both).

    Returns {"foot": x in front of the bottom step, "landing": x where the landing starts, "z": fn(x) -> the height a
    walker stands at, eased from step to step}: a climber's root walks x from foot to landing at z(x)."""
    rise, x_land = sill / steps, door_x + 0.6
    x_foot = x_land + steps * run
    m_step, m_rail, m_frame = solid("dfe3e8"), solid("8a8f96"), solid("f0f1f3")
    for k in range(steps):
        x = x_foot - (k + 0.5) * run
        box("Step", (x, y, rise * (k + 1) - 0.04), (run + 0.02, width, 0.08), m_step)
        box("Riser", (x_foot - k * run - 0.02, y, rise * (k + 0.5)), (0.04, width, rise), m_frame)
    box("Landing", ((door_x - 0.5 + x_land) / 2, y + 0.05, sill - 0.04), (x_land - door_x + 0.5, width + 0.1, 0.08), m_step)
    for side in (-1, 1):
        ry = y + side * (width / 2 + 0.02)
        rail(f"Rail{side}", (x_foot, ry, 0.95), (x_land, ry, sill + 0.95), 0.05, m_rail)
        if side < 0:
            rail("RailTop", (x_land, ry, sill + 0.95), (door_x - 0.5, ry, sill + 0.95), 0.05, m_rail)
        for k in range(0, steps + 1, 2):
            box(f"Post{side}", (x_foot - k * run, ry, rise * k + 0.47), (0.04, 0.04, 0.95), m_rail)
    box("TruckBase", ((x_foot + door_x - 0.5) / 2, y, 0.32), (x_foot - door_x + 0.9, width + 0.3, 0.3), solid(truck))
    for wx in (door_x - 0.2, x_foot):
        for wy in (-1, 1):
            box("TruckWheel", (wx, y + wy * (width / 2 + 0.05), 0.17), (0.34, 0.14, 0.34), solid("2b2b2e"))

    def z(x):
        k = (x_foot - x) / run
        if k <= 0:
            return 0.0
        if k >= steps:
            return sill
        i = math.floor(k)
        return rise * (i + ease_io(clamp01((k - i - 0.45) / 0.45)))

    return {"foot": x_foot, "landing": x_land, "z": z}
