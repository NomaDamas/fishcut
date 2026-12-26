"""Build one validated kit cut in Blender, then render in EEVEE or export for Unity.

Order is the contract between kinds: look -> stage -> motion (builds the prop through ctx.spawn) -> camera -> render or export.
Render with ./fishcut 3d render, which checks every cut and draws the labels first.
"""

import argparse
import importlib.util
import json
import sys
from pathlib import Path

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
for flag in ("--shot", "--tex", "--font", "--lib"):
    ap.add_argument(flag, required=True)
target = ap.add_mutually_exclusive_group(required=True)
target.add_argument("--export")
target.add_argument("--eevee", type=Path)
ap.add_argument("--alpha", action="store_true")
ap.add_argument("--stills", nargs="+", type=int)
ap.add_argument("--fps", type=int, default=30)
ap.add_argument("--frames", type=int, required=True)
ap.add_argument("--w", type=int, default=1080)
ap.add_argument("--h", type=int, default=1920)
ap.add_argument("--cues", default="{}")
ap.add_argument("--opts", default="{}")
ARGS = ap.parse_args(argv)
# This interpreter imports kit modules directly from the signed app bundle.
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(Path(ARGS.lib).resolve())]
import blocks  # noqa: E402

blocks.N, blocks.W, blocks.H, blocks.FPS = ARGS.frames, ARGS.w, ARGS.h, ARGS.fps
blocks.TEX, blocks.FONT = Path(ARGS.tex).resolve(), str(Path(ARGS.font).resolve())
import registry  # noqa: E402
import runtime  # noqa: E402

reg = registry.Registry(HERE)
try:
    cut = registry.resolve_cut(reg, json.loads(ARGS.opts))
except registry.KitError as e:
    raise SystemExit(f"cut rejected: {e}") from e


def load(kind, mid):
    spec = importlib.util.spec_from_file_location(f"kit_{kind}_{mid.replace('-', '_')}", reg.folder(kind, mid) / "module.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ctx = runtime.Ctx(cut, reg, load, ARGS.tex)
ctx.look = load("look", cut["look"]).make(ctx, cut["params"]["look"])
ctx.look.world()
ctx.stage = load("stage", cut["stage"]).build(ctx, cut["params"]["stage"])
ctx.look.decor(ctx.stage)
ctx.look.lights(ctx.stage)
subject = load("motion", cut["motion"]).build(ctx, cut["params"]["motion"])
load("camera", cut["camera"]).path(ctx, subject, cut["params"]["camera"])

if ARGS.export:
    import export_unity

    export_unity.export(blocks.N, ARGS.export)
else:
    import bpy

    # blocks.setup already configured EEVEE, the scene camera, lights, colour transform and frame range.
    scene = bpy.context.scene
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = ARGS.alpha
    scene.render.image_settings.color_mode = "RGBA" if ARGS.alpha else "RGB"
    if ARGS.stills:
        for frame in ARGS.stills:
            scene.frame_set(frame)
            scene.render.filepath = str(ARGS.eevee / f"still-{frame:04d}.png")
            bpy.ops.render.render(write_still=True)
    else:
        scene.render.filepath = str(ARGS.eevee / "####")
        bpy.ops.render.render(animation=True)
