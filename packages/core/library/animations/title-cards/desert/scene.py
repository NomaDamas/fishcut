"""Night-desert background for the v1 FFmpeg title_card.py (git history): faceted dunes, a block camel walking the near crest, one star that
flares at opts.flare (0.6 s, when title_card.py grows the title and the chime plays).

Built with the shared block 3D tools (packages/core/providers/visual/stage3d/README.md: Blender builds and bakes, Unity renders).
From the repository root:

    D=packages/core/library/animations/title-cards/desert
    packages/core/providers/visual/stage3d/render.sh --shots $D/scene.py --plan $D/plan.json --build $D/build --out $D

The clip is 4 s, longer than any title card.
"""

import argparse
import json
import math
import random
import sys

argv = sys.argv[sys.argv.index("--") + 1 :]
ap = argparse.ArgumentParser()
ap.add_argument("--shot", default="desert")
ap.add_argument("--frames", type=int, default=120)
ap.add_argument("--w", type=int, default=1080)
ap.add_argument("--h", type=int, default=900)
ap.add_argument("--cues", default="{}")
ap.add_argument("--opts", default="{}")
ap.add_argument("--tex", default="")
ap.add_argument("--font", default="")
ap.add_argument("--lib", required=True, help="packages/core/providers/visual/stage3d")
ap.add_argument("--export", required=True)
A = ap.parse_args(argv)
A.flare = float(json.loads(A.opts).get("flare", 0.6))
sys.path.insert(0, A.lib)
import blocks  # noqa: E402

blocks.N, blocks.W, blocks.H = A.frames, A.w, A.h
import bmesh  # noqa: E402
import bpy  # noqa: E402
from blocks import *  # noqa: E402,F403

SKY = "0d1322"
SAND = "dcb07c"
SAND_DARK = "b48a5e"
INK = "1c1714"
STAR = "fff1d6"


def dune(name, loc, r, sx, sy, sz, mat, seg=12, rings=6, rz=0.0):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=r)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.scale = (sx, sy, sz)
    o.rotation_euler = (0, 0, rz)
    me.materials.append(mat)
    return o


def camel(name, loc, s=1.0):
    """A block camel facing -X (walking left). Returns root and the four leg pivots."""
    m = solid(INK, rough=0.9)
    root = empty(name, loc)
    box(f"{name}Body", (0, 0, 1.0 * s), (1.0 * s, 0.4 * s, 0.4 * s), m, parent=root)
    box(f"{name}Hump", (0.05 * s, 0, 1.3 * s), (0.56 * s, 0.34 * s, 0.26 * s), m, parent=root)
    box(f"{name}HumpTop", (0.05 * s, 0, 1.47 * s), (0.3 * s, 0.26 * s, 0.12 * s), m, parent=root)
    box(f"{name}Neck", (-0.6 * s, 0, 1.08 * s), (0.34 * s, 0.2 * s, 0.18 * s), m, rot=(0, math.radians(35), 0), parent=root)
    box(f"{name}Neck2", (-0.74 * s, 0, 1.36 * s), (0.16 * s, 0.18 * s, 0.5 * s), m, parent=root)
    box(f"{name}Head", (-0.86 * s, 0, 1.6 * s), (0.36 * s, 0.18 * s, 0.17 * s), m, parent=root)
    box(f"{name}Tail", (0.54 * s, 0, 0.92 * s), (0.05 * s, 0.05 * s, 0.28 * s), m, parent=root)
    legs = []
    for i, (x, y) in enumerate(((-0.36, -0.12), (-0.36, 0.12), (0.36, -0.12), (0.36, 0.12))):
        hip = empty(f"{name}Hip{i}", (x * s, y * s, 0.85 * s), root)
        box(f"{name}Leg{i}", (0, 0, -0.42 * s), (0.1 * s, 0.1 * s, 0.84 * s), m, parent=hip)
        legs.append(hip)
    return root, legs


setup(SKY, 1.0)
sand, sand_dark = solid(SAND, rough=1.0), solid(SAND_DARK, rough=1.0)
# far ridge to near dunes; the near ones sit low so the middle of the card stays sky for the title text
dune("DuneFar", (2.5, 14, -2.7), 6.0, 2.2, 1.0, 0.55, sand_dark, seg=16, rings=8)
dune("DuneFar2", (-7, 15, -2.6), 6.0, 1.8, 1.0, 0.5, sand_dark, seg=16, rings=8)
dune("DuneMid", (-3.2, 7, -2.2), 4.5, 1.6, 1.0, 0.6, sand, seg=14, rings=7, rz=0.2)
dune("DuneNear", (3.4, 3.6, -2.9), 4.0, 1.9, 1.0, 0.82, sand, seg=14, rings=7, rz=-0.15)
dune("DuneFront", (-3.5, 2.4, -3.3), 4.0, 2.0, 1.0, 0.85, sand_dark, seg=14, rings=7)

# sky backdrop: navy overhead, a warm glow just above the dunes (the key visual's horizon)
NAVY, WARM = hexc(SKY), hexc("6a4631")


def sky_px(x, y):
    t = y / 63
    k = clamp01((t - 0.27) / 0.3)
    k = k * k * (3 - 2 * k)
    return tuple(w * (1 - k) + n * k for w, n in zip(WARM, NAVY))


plane("SkyBack", (0, 30, 8), (95, 40), material("sky", pixel_image("sky", 4, 64, sky_px), emit=1.0, closest=False, rough=1.0),
      rot=(math.pi / 2, 0, 0))

# camel on the near crest, walking left
crest_z = -2.9 + 4.0 * 0.82
cam_root, legs = camel("Camel", (3.0, 3.6, crest_z - 0.05), s=0.6)
x0 = 3.3
anim(cam_root, lambda t: {"loc": (x0 - 0.22 * t, 3.6, crest_z - 0.05 + 0.012 * math.sin(2 * math.pi * 1.6 * t))})
for i, hip in enumerate(legs):
    ph = 0 if i in (0, 3) else math.pi
    anim(hip, lambda t, ph=ph: {"rot": (0, 0.32 * math.sin(2 * math.pi * 0.8 * t + ph), 0)})

# the star: a core and two crossed spikes that flare once on the title pop
STAR_POS = (-0.6, 16, 11.0)
m_star = solid(STAR, emit=6.0)
core = box("StarCore", STAR_POS, (0.16, 0.16, 0.16), m_star, rot=(0, math.radians(45), 0))
spikes = []
for name, size in (("SpikeV", (0.07, 0.07, 1.7)), ("SpikeH", (1.3, 0.07, 0.07))):
    spikes.append(box(name, STAR_POS, size, m_star))


def flare(t):
    base = 0.55 + 0.05 * math.sin(2 * math.pi * 2.2 * t)
    if t < A.flare:
        return base
    burst = math.exp(-5.5 * (t - A.flare))
    return base + 0.9 * burst * min(1.0, (t - A.flare) * 25 + 0.2)


anim(core, lambda t: {"scl": 0.8 + 0.6 * (flare(t) - 0.5), "rot": (0, math.radians(45) + 0.6 * t, 0)})
for sp in spikes:
    anim(sp, lambda t: {"scl": (flare(t), 1, flare(t))})

# a few faint background stars
R = random.Random(7)
m_dim = solid("c9d4ff", emit=2.5)
for i in range(26):
    x, z = R.uniform(-11, 11), R.uniform(5.0, 13.0)
    if abs(x - STAR_POS[0]) < 1.4 and abs(z - STAR_POS[2]) < 1.4:
        continue
    s = R.uniform(0.04, 0.08)
    st = box(f"Dot{i}", (x, 18, z), (s, s, s), m_dim)
    ph = R.uniform(0, 6.28)
    anim(st, lambda t, ph=ph: {"scl": 0.7 + 0.3 * math.sin(3.0 * t + ph)})

sun(1.2, rot=(78, 0, 150), color=(0.62, 0.7, 1.0))  # cool moonlight from behind, rims the crests
sun(1.3, rot=(72, 0, -20), color=(1.0, 0.8, 0.58))  # warm low fill on the sand faces
camera([(0, (0.0, -6.2, 1.55), (0, 8, 3.3)), (1, (0.0, -5.6, 1.6), (0, 8, 3.35))], lens=30)

import export_unity  # noqa: E402

export_unity.export(A.frames, A.export)
