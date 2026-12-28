"""The block-3D shots of this what-if project, one shot per Blender run, baked for Unity. packages/core/providers/visual/stage3d/render.sh
calls (see packages/core/providers/visual/stage3d/README.md):

    blender -b --factory-startup -noaudio --python-exit-code 1 -P shots.py -- \
        --shot c01_open --frames 96 --w 1080 --h 1920 --cues '{"look": 0.8}' --opts '{}' \
        --tex assets/visual/3d/tex --font <Pretendard-ExtraBold.otf> --lib packages/core/providers/visual/stage3d --export <build>/scenes/c01_open

what-if style starter (packages/core/templates/styles/what-if.json), from the what-if AutoRAG episode. plan.py makes one cut
per script line, and the cues are seconds from the cut start. People (printed heads, six moods, face_swap), lights,
the camera and per-frame animation come from blocks.py; the jet, boarding stairs and other what-if sets from
props_whatif.py; signs and screens are the images signs.py draws into --tex. Replace the example shots with this
episode's shots and keep a shot's name equal to its row in plan.py.

Layout rule (the fullscreen frame, packages/core/templates/frames/fullscreen.json): captions sit at y 1250-1470 of 1920, so faces, signs and key
objects stay above y 1250. A named person keeps one outfit from the first shot to the last.
"""

import argparse
import json
import math
import random
import sys
from pathlib import Path

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--shot", required=True)
ap.add_argument("--frames", type=int, required=True)
ap.add_argument("--w", type=int, default=1080)
ap.add_argument("--h", type=int, default=1920)
ap.add_argument("--cues", default="{}")
ap.add_argument("--opts", default="{}")
ap.add_argument("--tex", required=True, help="the sign images of signs.py")
ap.add_argument("--font", required=True)
ap.add_argument("--lib", required=True, help="packages/core/providers/visual/stage3d: blocks.py, props_whatif.py and export_unity.py")
ap.add_argument("--export", required=True)
ARGS = ap.parse_args(argv)
sys.path.insert(0, str(Path(ARGS.lib).resolve()))
import blocks  # noqa: E402

blocks.N, blocks.W, blocks.H = ARGS.frames, ARGS.w, ARGS.h
blocks.TEX, blocks.FONT = Path(ARGS.tex).resolve(), str(Path(ARGS.font).resolve())
from blocks import *  # noqa: E402,F403
import props_whatif  # noqa: E402
from props_whatif import boarding_stairs, parked_jet  # noqa: E402

C = json.loads(ARGS.cues)
O = json.loads(ARGS.opts)
T = N / FPS  # shot length in seconds (with the render margin)
REPO = Path(ARGS.lib).resolve().parents[2]
rng = random.Random(ARGS.shot)
props_whatif.rng = rng  # tree() draws its leaf colours from this shot's sequence
_camera = camera


def cue(name, default=0.0):
    return float(C.get(name, default))


def camera(keys, lens=24):
    """blocks.camera with the sensor fitted to the frame height, so a vertical 1080x1920 frame keeps its framing."""
    cam = _camera(keys, lens)
    cam.data.sensor_fit = "VERTICAL"
    return cam


def cam2(a, at, b, bt, lens=24):
    """A camera that moves from a (looking at at) to b (looking at bt) over the shot."""
    return camera([(0, a, at), (1, b, bt)], lens)


def pop(obj, t0, s=1.0):
    """Hidden until t0, then springs to size s."""
    anim(obj, lambda t: {"scl": max(TINY, s * spring(t, t0)) if t >= t0 else TINY})


# ---------------------------------------------------------------- example shots (replace with this episode's)


def c01_open():  # the breaking news on the wall behind her; her face turns to shock on the cue
    setup("eef1f5", 0.9)
    box("Floor", (0, 0, -0.05), (12, 12, 0.1), tex_noise("carpet", ("7d8a99", "74818f", "86939f"), 0.4))
    box("WallBack", (0, 2.55, 2.0), (12, 0.1, 4), tex_wallpaper("eef0f2", "e3e7eb"))
    sign("breaking", 1.6, (-0.3, 2.48, 2.2), emit=0.5)
    box("Desk", (0.5, 0.9, 0.725), (1.4, 0.7, 0.05), solid("c8a27a"))
    for dx in (-0.65, 0.65):
        box("DeskLeg", (0.5 + dx, 0.9, 0.35), (0.05, 0.6, 0.7), solid("6b6e73"))
    p = person("Minji", (0.5, 0.3, 0), 0.3, skin="light", hair="black", shirt="ff7f50", mood="open", lashes=True)
    idle(p, 0.4)
    face_swap(p, "shock", cue("look", 1.0))
    sun(2.2, (55, -10, -30))
    cam2((0.3, -2.4, 1.7), (0.1, 1.2, 1.6), (0.3, -2.1, 1.68), (0.1, 1.2, 1.6), lens=24)


def c02_body():  # travellers with suitcases climb the stairs into a parked jet
    setup("8fd3ff", 1.0)
    box("Apron", (0, 6, -0.05), (90, 80, 0.1), solid("6b7077"))
    door_x = 1.2
    _, side_y, sill = parked_jet(door_x)
    y = side_y - 0.55
    stairs = boarding_stairs(door_x, y, sill)
    sign("gate", 1.8, (door_x + 0.25, y - 0.1, sill + 2.15), rz=0.35, emit=0.5, backing="24324a")
    speed = 0.42
    for i, (a, b, skin) in enumerate(((stairs["foot"] - 0.15, stairs["landing"] + 0.1, "tan"),
                                       (stairs["foot"] + 0.9, stairs["foot"] - 0.75, "dark"))):
        p = person(f"G{i}", (0, 0, 0), 0.0, skin=skin, hair=("black", "brown")[i], shirt=("2a9d8f", "f0b542")[i],
                   mood=("joy", "smile")[i])
        case = suitcase(p, ("e0403a", "3d7dd8")[i])
        case.location.z += 0.22  # lifted a little on the stairs
        walk(p, speed)
        for j, knee in enumerate(p["knees"]):
            sgn = 1 if j else -1
            anim(knee, lambda t, sgn=sgn: {"rot": (0.9 * max(0.0, -sgn * math.sin((t * FPS + 1) * speed)), 0, 0)})
        anim(p["root"], lambda t, a=a, b=b: {"loc": (a + (b - a) * t / T, y, stairs["z"](a + (b - a) * t / T)),
                                             "rot": (0, 0, -PI / 2)})
    sun(2.6, (48, -8, 40))
    eye, at = Vector((door_x + 10.5, y - 7.0, 3.6)), Vector((door_x + 2.0, y + 0.6, 0.75))
    cam2(tuple(eye), tuple(at), tuple(eye + Vector((-0.5, 0.45, -0.1))), tuple(at), lens=27)


def logo_card(name, loc, width, logo):
    """The original logo file on a flat card facing -Y, unaltered: the plane's UVs cover the whole image."""
    img = bpy.data.images.load(str(REPO / logo if not Path(logo).is_absolute() else logo), check_existing=True)
    g = empty(name, loc)
    box(f"{name}Back", (0, 0.016, 0), (width + 0.06, 0.03, width + 0.06), solid("e8e2d0"), parent=g)
    plane(f"{name}Face", (0, 0, 0), (width, width), material(f"{name}m", img, closest=False, emit=0.0, rough=1.0),
          rot=(PI / 2, 0, 0), parent=g)
    return g


def c99_cta():  # the closing line: the logo card pops up beside the hero
    """Card, camera and times come from plan.json opts (plan.py CUTS). The camera stays level and still so the card
    face is an exact rectangle."""
    setup("8fd3ff", 1.0)
    box("Sand", (0, 0, -0.05), (120, 120, 0.1), tex_noise("sand", ("f1dcae", "ead39f", "f6e4bb", "e3cb94"), 0.35))
    p = person("Minji", (-0.72, 0.35, 0), 0.3, skin="light", hair="black", shirt="ff7f50", mood="smile", lashes=True)
    idle(p, 0.4)
    c, w = Vector(O["card"]), O["card_w"]
    card = logo_card("Logo", tuple(c), w, O["logo"])
    anim(card, lambda t: {"scl": TINY if t < O["card_at"] else 0.85 + 0.15 * ease_out(prog(t, O["card_at"], 0.25))})
    for dx in (-0.42, 0.42):
        box("CardPost", (c.x + dx, c.y + 0.05, (c.z - w / 2) / 2), (0.09, 0.09, c.z - w / 2), solid("6b4a2e"))
    sun(2.8, (50, -10, -30), color=(1.0, 0.96, 0.88))
    eye = Vector(O["cam"])
    camera([(0, tuple(eye), (eye.x, c.y + 2, eye.z)), (1, tuple(eye), (eye.x, c.y + 2, eye.z))], lens=O["lens"])


SHOTS = {name: fn for name, fn in globals().items() if name[:1] == "c" and name[1:3].isdigit() and "_" in name}
if ARGS.shot not in SHOTS:
    sys.exit(f"no shot {ARGS.shot}; shots.py has {', '.join(SHOTS)}")
SHOTS[ARGS.shot]()
import export_unity  # noqa: E402

export_unity.export(N, ARGS.export)
