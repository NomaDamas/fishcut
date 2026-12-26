"""Encode rendered 3D frames into one clip per cut, and write the per-cut manifest (packages/core/providers/visual/stage3d/README.md).

    python3 clips.py encode <frames dir> <out file> --fps 30 [--alpha]
    python3 clips.py manifest <plan.json> <out dir> --format mp4|webm [--manifest <file>] <shot> ...

`render.sh` calls both. Without `--alpha` the clip is the BT.709 H.264 mp4 the existing projects use; with it the frames
are RGBA PNGs and the clip is a VP9 WebM whose alpha channel survives (`yuva420p`), tagged BT.709 the same way.
The manifest maps each cut to its file so a caller can turn cuts into materials: id, frames, fps, size, file, sha256
and a hash of the cut's recipe (its plan entry plus the frame size, rate and format). Rendering some cuts again
merges into the existing manifest and keeps the other cuts' entries.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

# Set frame metadata before encoding; output options alone can leave these tags unspecified (#321).
TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
FORMATS = {"mp4": False, "webm": True}  # format -> alpha
MANIFEST_VERSION = 1
CUT_ID = re.compile(json.loads((Path(__file__).resolve().parents[1] / "cut-id.json").read_text(encoding="utf-8"))["pattern"])


def check_id(shot: str) -> str:
    """Shot ids become file names: refuse anything but the cut-id.json pattern (no '/', '.', leading '-')."""
    if not isinstance(shot, str) or not CUT_ID.fullmatch(shot):
        raise ValueError(f"shot id {shot!r} does not match cut-id.json")
    return shot


def encode_args(frames: Path, out: Path, fps: int | str, alpha: bool) -> list[str]:
    head = [FFMPEG, "-v", "error", "-y", "-framerate", str(fps), "-i", str(frames / "%04d.png")]
    if not alpha:
        return head + [
            "-vf", "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709",
            "-c:v", "libx264", "-crf", "15", "-preset", "slow", "-pix_fmt", "yuv420p", *TAGS, str(out),
        ]
    return head + [
        "-vf", "format=yuva420p,setparams=color_primaries=bt709:color_trc=bt709",
        "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", "18", "-b:v", "0", "-row-mt", "1",
        "-auto-alt-ref", "0", *TAGS, str(out),
    ]


def encode(frames: Path, out: Path, fps: int | str, alpha: bool) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(encode_args(frames, out, fps, alpha), check=True)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def recipe_hash(plan: dict, shot: dict, fmt: str) -> str:
    recipe = {
        "w": plan["w"], "h": plan["h"], "fps": plan.get("fps", 30), "format": fmt,
        "shot": shot["shot"], "frames": shot["frames"], "cues": shot.get("cues", {}), "opts": shot.get("opts", {}),
    }
    # Unity recipes predate renderer selection. Keep their hashes stable.
    if "renderer" in plan:
        recipe["renderer"] = plan["renderer"]
    return hashlib.sha256(json.dumps(recipe, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def manifest(plan: dict, out: Path, fmt: str, shots: list[str], previous: dict | None = None) -> dict:
    if fmt not in FORMATS:
        raise ValueError(f"unknown format {fmt}")
    by_id = {check_id(s["shot"]): s for s in plan["shots"]}
    fps = plan.get("fps", 30)
    keep = {c["id"]: c for c in (previous or {}).get("cuts", [])}
    for shot in shots:
        s = by_id[check_id(shot)]
        file = out / f"{shot}.{fmt}"
        if not file.is_file():
            raise FileNotFoundError(f"{shot}: {file} was not written")
        keep[shot] = {
            "id": shot, "frames": s["frames"], "fps": fps, "w": plan["w"], "h": plan["h"],
            "file": file.name, "format": fmt, "alpha": FORMATS[fmt],
            "duration": round(s["frames"] / fps, 6), "sha256": sha256(file), "recipe": recipe_hash(plan, s, fmt),
        }
    order = [s["shot"] for s in plan["shots"]]
    cuts = sorted(keep.values(), key=lambda c: order.index(c["id"]) if c["id"] in order else len(order))
    return {"version": MANIFEST_VERSION, "cuts": cuts}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="clips.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("encode")
    e.add_argument("frames", type=Path)
    e.add_argument("out", type=Path)
    e.add_argument("--fps", required=True)
    e.add_argument("--alpha", action="store_true")
    m = sub.add_parser("manifest")
    m.add_argument("plan", type=Path)
    m.add_argument("out", type=Path)
    m.add_argument("--format", choices=list(FORMATS), required=True)
    m.add_argument("--manifest", type=Path, help="default <out>/manifest.json")
    m.add_argument("shots", nargs="+")
    a = ap.parse_args(argv)
    if a.cmd == "encode":
        encode(a.frames, a.out, a.fps, a.alpha)
        return 0
    path = a.manifest or a.out / "manifest.json"
    previous = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None
    data = manifest(json.loads(a.plan.read_text(encoding="utf-8")), a.out, a.format, a.shots, previous)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"manifest -> {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
