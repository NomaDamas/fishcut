#!/usr/bin/env python3
"""Render toon3d shots through the pinned HyperFrames CLI: stills for review, or one BT.709 mp4 per shot.

Usage:
  packages/core/providers/visual/stage3d/toon3d/render.py --scene <scene.js> --plan <plan.json> --build <dir> [--tex <dir>]
      (--stills 0.3,0.8 | --out <clips dir>) [--scale 1] [--workers 1] [--gl auto|gpu|software] [shot ...]

Each shot gets its own page under <build>/toon3d/<shot>/. HyperFrames seeks window.__render(t) frame by frame, which is
the same contract as every other HyperFrames page here, so this tool needs no browser driver of its own.

A scene that throws, in setup or on any frame, exits non-zero naming the scene and the error, and leaves no stills or clip of that run.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from html import escape
from pathlib import Path

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[5]
# The fishcut command of this program folder, for `fishcut hf render`: a checkout's ./fishcut, else fishcut.app's
# terminal command bin/fishcut (apps/desktop/terminal/fishcut). Both run the CLI's hf (apps/cli/src/hf.ts).
FISHCUT = ROOT / "fishcut" if (ROOT / "fishcut").is_file() else ROOT / "bin" / "fishcut"
THREE_BUNDLE = ROOT / "packages" / "core" / "templates" / "compositions" / "product-stage" / "assets" / "vendor" / "three.min.js"
FONT_DIR = ROOT / "packages" / "core" / "library" / "fonts"
FONTS = {"Pretendard-Regular.otf": "400", "Pretendard-SemiBold.otf": "600", "Pretendard-ExtraBold.otf": "700 800"}
# Load order matters: each file adds to window.Toon3D what the next one reads.
# The voxel cast (vox*.js) only defines makers; a shot that does not call them draws the same pixels. ual_motion.js and ual_walk.js are
# CC0 clip data from packages/core/providers/visual/stage3d/third_party/quaternius-ual/, copied in under those names before the code that reads them.
SOURCES = ["anim.js", "textures.js", "materials.js", "human.js", "props.js", "toon2d.js", "paint.js", "ink.js", "look.js", "cards.js", "painted_set.js",
           "vox.js", "vox_room.js", "ual_motion.js", "vox_body.js", "vox_cast.js", "ual_walk.js", "vox_walk.js", "stage.js"]
UAL = HERE.parent / "third_party" / "quaternius-ual"
THIRD_PARTY = {"ual_motion.js": UAL / "motion.js", "ual_walk.js": UAL / "walk.js"}
TEXTURE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
SHOT_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
# The same encode as packages/core/providers/visual/stage3d/render.sh, so a clip from either tool composes the same way downstream.
ENCODE = [
    "-vf", "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709",
    "-c:v", "libx264", "-crf", "15", "-preset", "slow", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
]


def is_count(value: object) -> bool:
    """A positive integer. bool is an int in Python, so true would otherwise pass as 1."""
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def duration_attr(frames: int, fps: int) -> str:
    """Seconds for data-duration. HyperFrames rounds seconds*fps to a frame only within 1e-3 and otherwise takes the ceil,
    so a 6-digit float like 10.0667 (302 frames at 30 fps, 302.001 back) became 303 frames. Six decimals keep the error near 1e-5."""
    return f"{frames / fps:.6f}".rstrip("0").rstrip(".")


def load_plan(path: Path) -> dict:
    """Read plan.json and reject what would otherwise fail later inside the browser."""
    plan = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(plan, dict):
        raise ValueError(f"{path}: plan must be an object with w, h, fps and shots")
    for key in ("w", "h", "fps"):
        if not is_count(plan.get(key)):
            raise ValueError(f"{path}: {key} must be a positive integer")
    shots = plan.get("shots")
    if not isinstance(shots, list) or not shots:
        raise ValueError(f"{path}: shots must be a non-empty list")
    seen = set()
    for index, shot in enumerate(shots):
        if not isinstance(shot, dict):
            raise ValueError(f"{path}: shots[{index}] must be an object")
        name = shot.get("shot")
        if not isinstance(name, str) or not SHOT_NAME.match(name):
            raise ValueError(f"{path}: bad shot name {name!r}")
        if name in seen:
            raise ValueError(f"{path}: shot {name!r} appears twice")
        seen.add(name)
        if not is_count(shot.get("frames")):
            raise ValueError(f"{path}: shot {name!r} needs a positive frames count")
        for key in ("cues", "opts"):
            if key in shot and not isinstance(shot[key], dict):
                raise ValueError(f"{path}: shot {name!r}: {key} must be an object")
    return plan


def select_shots(plan: dict, names: list[str]) -> list[dict]:
    if not names:
        return plan["shots"]
    by_name = {s["shot"]: s for s in plan["shots"]}
    missing = [n for n in names if n not in by_name]
    if missing:
        raise ValueError(f"not in the plan: {', '.join(missing)}. The plan has: {', '.join(by_name)}")
    return [by_name[n] for n in names]


def page_html(plan: dict, shot: dict, frames: int | None = None) -> str:
    """The HyperFrames page for one shot. The canvas is the composition: no captions, no audio, no frame.
    frames shortens the composition for stills, where each frame shows one requested time."""
    w, h, duration = plan["w"], plan["h"], duration_attr(frames or shot["frames"], plan["fps"])
    faces = "\n".join(
        f'@font-face{{font-family:"Pretendard";src:url("assets/fonts/{name}") format("opentype");font-weight:{weight}}}'
        for name, weight in FONTS.items()
    )
    scripts = "\n".join(f'<script src="src/{name}"></script>' for name in SOURCES)
    return f"""<!doctype html>
<html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width={w}, height={h}"><meta name="darkreader-lock"><title>{escape(shot["shot"])}</title>
<style>
{faces}
html,body{{margin:0;width:{w}px;height:{h}px;background:#000;overflow:hidden}}
#world{{display:block;width:{w}px;height:{h}px}}
</style>
<script src="assets/vendor/three.min.js"></script>
<script src="data/shot.js"></script>
{scripts}
<script src="scene.js"></script>
</head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="{duration}" data-width="{w}" data-height="{h}">
<div id="stage" class="clip" data-start="0" data-duration="{duration}" data-track-index="0" data-layout-allow-overflow>
<canvas id="world" data-layout-allow-overflow aria-label="{escape(shot["shot"])}"></canvas>
</div></div>
<script>
window.TOON3D_READY().then(() => {{
  // A small seek clock instead of GSAP. It has no totalTime on purpose: HyperFrames seeks a GSAP-shaped timeline twice per
  // frame through totalTime, and a WebGL frame is too expensive to draw twice.
  const {{ fps, stills }} = window.TOON3D;
  const D = stills ? stills.length / fps : window.TOON3D_DURATION; let now = -1; let broken = false;
  const draw = (t) => {{
    // HyperFrames swallows what a seek throws and captures the last picture again, so the error has to reach its log here.
    // Later frames could only repeat the failure, so they stop drawing.
    if (broken) return;
    const at = stills ? stills[Math.min(stills.length - 1, Math.round(t * fps))] : t;
    try {{
      window.__render(at);
    }} catch (err) {{
      broken = true;
      console.error("toon3d render failed at " + at.toFixed(3) + "s: " + ((err && err.message) || String(err)));
    }}
  }};
  const clock = {{
    duration: () => D, time: () => Math.max(0, now), paused: () => true, isActive: () => false,
    pause() {{ return clock; }}, play() {{ return clock; }},
    seek(t) {{
      if (t === undefined) return Math.max(0, now);
      if (t !== now) {{ now = t; draw(t); }}
      return clock;
    }},
    getChildren: () => [], kill() {{}}, eventCallback() {{ return clock; }},
  }};
  window.__timelines = window.__timelines || {{}};
  window.__timelines["main"] = clock;
}}).catch((err) => {{
  // Setup failed (unknown shot, missing texture, font). Without a timeline HyperFrames waits 45 s and then renders black
  // frames. Log the real message (render.py reads it from the log) and register an inert clock so it stops waiting.
  console.error("toon3d setup failed: " + ((err && err.message) || String(err)));
  const failed = {{ duration: () => 1, time: () => 0, paused: () => true, isActive: () => false, pause() {{ return failed; }},
    play() {{ return failed; }}, seek() {{ return failed; }}, getChildren: () => [], kill() {{}}, eventCallback() {{ return failed; }} }};
  window.__timelines = window.__timelines || {{}};
  window.__timelines["main"] = failed;
}});
</script>
</body></html>
"""


def list_textures(tex: Path) -> list[str]:
    """Image files under --tex as paths relative to it, the names a scene passes to tex(). Subfolders count."""
    return sorted(p.relative_to(tex).as_posix() for p in tex.rglob("*") if p.is_file() and p.suffix.lower() in TEXTURE_SUFFIXES)


def page_files(scene: Path, tex: Path | None) -> dict[str, Path]:
    """Every file a shot's page holds besides its own config, by its path in the page: the same for every shot of a run."""
    files = {f"src/{name}": THIRD_PARTY.get(name, HERE / "src" / name) for name in SOURCES}
    files["assets/vendor/three.min.js"] = THREE_BUNDLE
    files.update({f"assets/fonts/{name}": FONT_DIR / name for name in FONTS})
    files["scene.js"] = scene
    files.update({f"tex/{name}": tex / name for name in (list_textures(tex) if tex else [])})
    return files


def stage_shared(store: Path, scene: Path, tex: Path | None) -> Path:
    """Copy the files every shot's page shares once per run, into store. Pages then hard-link them (see link_into)."""
    if store.exists():
        shutil.rmtree(store)
    for rel, src in page_files(scene, tex).items():
        (store / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, store / rel)
    return store


def link_into(page: Path, store: Path) -> None:
    """Hard-link the shared copies into a page: real files, so the page stays self-contained for HyperFrames, without copying
    three.js and the fonts again per shot. A store on another file system falls back to a copy."""
    for src in sorted(p for p in store.rglob("*") if p.is_file()):
        dst = page / src.relative_to(store)
        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(src, dst)
        except OSError:
            shutil.copy2(src, dst)


def write_page(page: Path, plan: dict, shot: dict, scene: Path, tex: Path | None, scale: float, still_times: list[float] | None = None,
               store: Path | None = None) -> None:
    """Rebuild the shot's page folder. HyperFrames owns its copy, so nothing here points back into the project.
    store is the run's shared copy (stage_shared); without one the page gets its own next to it."""
    if page.exists():
        shutil.rmtree(page)
    if store is None:
        store = stage_shared(page.parent / f".{page.name}-shared", scene, tex)
        own = True
    else:
        own = False
    (page / "data").mkdir(parents=True)
    link_into(page, store)
    if own:
        shutil.rmtree(store)
    textures = list_textures(tex) if tex else []
    config = {"shot": shot, "w": plan["w"], "h": plan["h"], "fps": plan["fps"], "scale": scale, "textures": textures, "stills": still_times}
    (page / "data" / "shot.js").write_text(f"window.TOON3D = {json.dumps(config, ensure_ascii=False)};\n", encoding="utf-8")
    (page / "index.html").write_text(page_html(plan, shot, len(still_times) if still_times else None), encoding="utf-8")
    (page / "meta.json").write_text(json.dumps({"id": shot["shot"], "name": shot["shot"]}) + "\n", encoding="utf-8")


def gl_args(mode: str) -> list[str]:
    return {"auto": [], "gpu": ["--browser-gpu"], "software": ["--no-browser-gpu"]}[mode]


def run(cmd: list[str], log: Path) -> None:
    """Run a step, keeping its output in a log and showing the tail only when it fails."""
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("w", encoding="utf-8") as out:
        res = subprocess.run(cmd, stdout=out, stderr=subprocess.STDOUT, check=False)
    if res.returncode:
        tail = log.read_text(encoding="utf-8", errors="replace").splitlines()[-30:]
        sys.exit(f"failed: {' '.join(cmd)}\n" + "\n".join(tail) + f"\nfull log: {log}")


def check_page_errors(log: Path, where: str = "the page", frames: Path | None = None) -> None:
    """HyperFrames keeps going after a page error and exits 0 with black or stale frames, so read the page's own errors from
    the log. The frames of a failed run are removed: they look finished and are not."""
    errors = [line.strip() for line in log.read_text(encoding="utf-8", errors="replace").splitlines()
              if "[Browser:PAGEERROR]" in line or "toon3d setup failed" in line or "toon3d render failed" in line]
    if errors:
        if frames and frames.exists():
            shutil.rmtree(frames)
        sys.exit(f"{where} failed:\n" + "\n".join(errors) + f"\nfull log: {log}")


def still_times(shot: dict, plan: dict, fractions: list[float]) -> list[float]:
    """The shot times of fractions. Stay inside the composition: the last frame starts one frame before the end."""
    duration = shot["frames"] / plan["fps"]
    return [min(f * duration, duration - 1 / plan["fps"]) for f in fractions]


def stills(page: Path, shot: dict, plan: dict, fractions: list[float], build: Path, gl: str, where: str) -> list[Path]:
    """PNG stills at fractions of the shot, in <build>/stills/<shot>/<fraction>.png. They go through `hf render` like a clip,
    because `hf snapshot` drops the page's console: a scene that throws would still exit 0 with a picture."""
    out = build / "stills" / shot["shot"]
    if out.exists():
        shutil.rmtree(out)
    raw = build / "stills" / f".{shot['shot']}-raw"
    if raw.exists():
        shutil.rmtree(raw)
    log = build / "logs" / f"{shot['shot']}-stills.log"
    run([str(FISHCUT), "hf", "render", str(page), "--format", "png-sequence", "-o", str(raw), "-f", str(plan["fps"]),
         "-w", "1", "--quiet", *gl_args(gl)], log)
    check_page_errors(log, where, raw)
    made = sorted(raw.glob("frame_*.png"))
    if len(made) != len(fractions):
        sys.exit(f"expected {len(fractions)} stills in {raw}, found {len(made)}")
    out.mkdir(parents=True)
    done = []
    for src, fraction in zip(made, fractions):
        dst = out / f"{fraction:g}.png"
        src.replace(dst)
        done.append(dst)
    shutil.rmtree(raw)
    return done


def encode_cmd(frames: Path, fps: int, out: Path) -> list[str]:
    return [FFMPEG, "-v", "error", "-y", "-framerate", str(fps), "-i", str(frames), *ENCODE, str(out)]


def clip(page: Path, shot: dict, plan: dict, out: Path, build: Path, workers: int, gl: str, keep_frames: bool, where: str) -> float:
    """Render a shot's frames through HyperFrames and encode the cut. Returns the seconds spent on frames."""
    name = shot["shot"]
    frames = build / "frames" / name
    if frames.exists():
        shutil.rmtree(frames)
    start = time.monotonic()
    run([str(FISHCUT), "hf", "render", str(page), "--format", "png-sequence", "-o", str(frames), "-f", str(plan["fps"]),
         "-w", str(workers), "--quiet", *gl_args(gl)], build / "logs" / f"{name}-render.log")
    spent = time.monotonic() - start
    check_page_errors(build / "logs" / f"{name}-render.log", where, frames)
    made = sorted(frames.glob("frame_*.png"))
    if len(made) != shot["frames"]:
        sys.exit(f"{name}: expected {shot['frames']} frames in {frames}, found {len(made)}")
    out.mkdir(parents=True, exist_ok=True)
    run(encode_cmd(frames / "frame_%06d.png", plan["fps"], out / f"{name}.mp4"), build / "logs" / f"{name}-encode.log")
    if not keep_frames:
        shutil.rmtree(frames)
    return spent


def parse_fractions(value: str) -> list[float]:
    out = [float(x) for x in value.split(",") if x.strip()]
    if not out or any(not 0 <= f <= 1 for f in out):
        raise argparse.ArgumentTypeError("--stills takes fractions of the shot between 0 and 1, like 0.3,0.8")
    return out


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if not argv:
        print(__doc__, file=sys.stderr)
        return 2
    ap = argparse.ArgumentParser(description="Render toon3d shots through HyperFrames.")
    ap.add_argument("--scene", type=Path, required=True, help="per-project scene file (JavaScript)")
    ap.add_argument("--plan", type=Path, required=True, help="plan.json: w, h, fps, shots")
    ap.add_argument("--build", type=Path, required=True, help="working folder, normally <project>/render/3d-build")
    ap.add_argument("--tex", type=Path, help="images the scene reads with tex('<file name>')")
    ap.add_argument("--stills", type=parse_fractions, help="only write PNG stills at these fractions of each shot")
    ap.add_argument("--out", type=Path, help="folder for <shot>.mp4, normally <project>/assets/visual/3d/clips")
    ap.add_argument("--scale", type=float, default=1.0, help="GL buffer scale. 1 is native; below 1 is for quick review only")
    ap.add_argument("--workers", type=int, default=1, help="parallel Chrome workers")
    ap.add_argument("--gl", choices=["auto", "gpu", "software"], default="auto", help="WebGL backend (default: HyperFrames probes)")
    ap.add_argument("--keep-frames", action="store_true", help="keep the PNG frames under <build>/frames")
    ap.add_argument("shots", nargs="*", help="only these shots")
    a = ap.parse_args(argv)
    if bool(a.stills) == bool(a.out):
        ap.error("give exactly one of --stills and --out")
    if a.out and a.scale != 1.0:
        ap.error("--scale is for --stills: a clip is always rendered natively")
    for path in (a.scene, a.plan):
        if not path.is_file():
            ap.error(f"{path} does not exist")
    if a.tex and not a.tex.is_dir():
        ap.error(f"--tex {a.tex} is not a folder")
    if not (math.isfinite(a.scale) and a.scale > 0):
        ap.error("--scale must be a positive number")
    if a.workers < 1:
        ap.error("--workers must be at least 1")
    try:
        plan = load_plan(a.plan)
        chosen = select_shots(plan, a.shots)
    except ValueError as err:
        ap.error(str(err))
    build = a.build.resolve()
    # A shot name cannot start with ".", so the shared copy never meets a shot's page folder.
    store = stage_shared(build / "toon3d" / ".shared", a.scene, a.tex)
    for shot in chosen:
        page = build / "toon3d" / shot["shot"]
        where = f"{a.scene}, shot {shot['shot']},"
        write_page(page, plan, shot, a.scene, a.tex, a.scale, still_times(shot, plan, a.stills) if a.stills else None, store)
        if a.stills:
            for path in stills(page, shot, plan, a.stills, build, a.gl, where):
                print(path)
        else:
            spent = clip(page, shot, plan, a.out.resolve(), build, a.workers, a.gl, a.keep_frames, where)
            print(f"{shot['shot']}: {shot['frames']} frames, {spent:.1f}s, {spent / shot['frames'] * 1000:.0f} ms/frame -> {a.out / (shot['shot'] + '.mp4')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
