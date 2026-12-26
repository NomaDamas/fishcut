"""Render a project's ManimGL scenes into videos. The `manimgl` provider (manim-cli.ts, daemon job `manim.render`) runs it
on a work folder that holds manim/ and the clock files; run it alone to look at a diagram.

    python3 packages/core/providers/visual/manim/prerender.py --project <folder> [--force] [--video-dir DIR] [--resolution WxH]

Reads manim/ (scene.py and the data files it loads), build/timeline.json and build/cues.json (the same clock as the
captions and sounds), runs ManimGL headless from a pinned commit in a uv environment, and writes:
    hf/assets/manim/main.mp4   the whole frame (Main), exactly as many frames as the timeline
    hf/index.html              data-start and data-duration of <video id="vmanim-main">
    build/manim/stamp.json     a hash of every input of Main; while it matches, Main is not rendered again
--video-dir puts the videos elsewhere and leaves the page and stamps alone (repeat renders for comparison); --resolution applies to Main only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from clock import H, W, Timeline  # noqa: E402

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

# ManimGL is 3Blue1Brown's own Manim (https://github.com/3b1b/manim). Its last PyPI release (1.7.2) is from 2024-12,
# so it is pinned to a commit. That commit imports PyAV without declaring it.
MANIMGL_COMMIT = "fafa083a4fb274bba9cabde0b6e2f50ba6da0622"
PACKAGES = [f"manimgl @ git+https://github.com/3b1b/manim@{MANIMGL_COMMIT}", "av"]
PYTHON = "3.12"
# Same date as the exclude-newer pin of the other uv environments (shorts PIN).
PIN = "2026-09-24T00:00:00Z"
VERSION = f"manimgl {MANIMGL_COMMIT[:7]}, python {PYTHON}, deps {PIN}"
# Files that decide the frames and their encoding, this one included, so a new encode setting re-renders.
KIT = [HERE / "kit.py", HERE / "clock.py", HERE / "manim.yml", Path(__file__).resolve()]
# Encoded once more after ManimGL; HyperFrames decodes these frames again, so keep the loss small.
CRF = "12"
SCENE_CLASS = "Main"
VIDEO_ID = "vmanim-main"


def inputs(project: Path) -> list[Path]:
    scene_files = sorted(p for p in (project / "manim").rglob("*") if p.is_file() and "__pycache__" not in p.parts)
    clock = [project / "build" / "timeline.json", project / "build" / "cues.json"]
    return [*KIT, *scene_files, *[p for p in clock if p.is_file()]]


def digest(project: Path, version: str = VERSION) -> str:
    h = hashlib.sha256(version.encode())
    for p in inputs(project):
        h.update(str(p.relative_to(project) if p.is_relative_to(project) else p.name).encode())
        h.update(p.read_bytes())
    return h.hexdigest()


def manim_command(project: Path, out_dir: Path, fps: int, resolution: str = f"{W}x{H}",
                  scene: str = SCENE_CLASS) -> list[str]:
    cmd = ["uv", "run", "-q", "--no-project", "--python", PYTHON, "--exclude-newer", PIN]
    for p in PACKAGES:
        cmd += ["--with", p]
    return cmd + ["manimgl", str(project / "manim" / "scene.py"), scene, "-w", "-r", resolution,
                  "--fps", str(fps), "--video_dir", str(out_dir), "--file_name", "raw",
                  "--config_file", str(HERE / "manim.yml")]


def encode_command(raw: Path, out: Path, fps: int, frames: int) -> list[str]:
    """Re-encode to exactly `frames` frames: a short render holds its last frame, a long one is cut."""
    return [FFMPEG, "-nostdin", "-v", "error", "-y", "-i", str(raw),
            "-vf", f"tpad=stop_mode=clone:stop={frames}", "-frames:v", str(frames), "-an",
            "-c:v", "libx264", "-preset", "slow", "-crf", CRF, "-pix_fmt", "yuv420p",
            # A keyframe every second: HyperFrames seeks the video on every frame and freezes on sparse keyframes.
            "-g", str(fps), "-keyint_min", str(fps), "-movflags", "+faststart", str(out)]


def count_frames(video: Path) -> int:
    res = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-count_packets",
                          "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(video)],
                         capture_output=True, text=True, check=True)
    return int(res.stdout.strip() or 0)


def set_attrs(tag: str, attrs: dict[str, str]) -> str:
    """A start tag with these attributes set, added at its end when missing."""
    for name, value in attrs.items():
        if re.search(rf'\s{name}="[^"]*"', tag):
            tag = re.sub(rf'(\s){name}="[^"]*"', rf'\g<1>{name}="{value}"', tag)
        else:
            tag = tag[:-1].rstrip("/").rstrip() + f' {name}="{value}">'
    return tag


def main_video(html: str) -> re.Match | None:
    return re.search(r'<video\b[^>]*\bid="' + VIDEO_ID + r'"[^>]*>', html)


def sync_video(html: str, duration: float) -> tuple[str, bool]:
    """Set data-start="0" and data-duration on <video id="vmanim-main">. Returns the page and whether it has one."""
    m = main_video(html)
    if not m:
        return html, False
    tag = set_attrs(m.group(0), {"data-start": "0", "data-duration": f"{duration:g}"})
    return html[: m.start()] + tag + html[m.end() :], True


def sync_page(project: Path, duration: float) -> None:
    page = project / "hf" / "index.html"
    if not page.is_file():
        return
    html, found = sync_video(page.read_text(encoding="utf-8"), duration)
    page.write_text(html, encoding="utf-8")
    if not found:
        print(f'WARN: hf/index.html has no <video id="{VIDEO_ID}">; the scene renders but the page does not play it')


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", required=True, type=Path)
    ap.add_argument("--force", action="store_true", help="render even when the stamp says nothing changed")
    ap.add_argument("--video-dir", type=Path, help="write the video here instead of hf/assets/manim (no page data)")
    ap.add_argument("--resolution", default=f"{W}x{H}", help="WxH, a smaller size for tests and quick looks (needs --video-dir)")
    a = ap.parse_args()
    project = a.project.resolve()
    if not (project / "manim" / "scene.py").is_file():
        sys.exit(f"prerender: {project}/manim/scene.py not found")
    if not (project / "build" / "timeline.json").is_file():
        sys.exit("prerender: build/timeline.json not found; the manim.render job writes it first")
    if not shutil.which("uv"):
        sys.exit("prerender: uv not found. brew install uv, then ./fishcut check")
    if a.resolution != f"{W}x{H}" and not a.video_dir:
        sys.exit("prerender: --resolution other than the page size needs --video-dir; the page plays 1080x1920")
    tl = Timeline(project)
    return render_main(project, a, tl)


def render_main(project: Path, a: argparse.Namespace, tl: Timeline) -> int:
    """Draw Main (CueScene), the whole frame, into hf/assets/manim/main.mp4 unless its stamp matches."""
    stamp_path = project / "build" / "manim" / "stamp.json"
    videos = a.video_dir.resolve() if a.video_dir else project / "hf" / "assets" / "manim"
    key = digest(project)
    if not (a.force or a.video_dir):
        stamp = json.loads(stamp_path.read_text(encoding="utf-8")) if stamp_path.is_file() else {}
        if stamp.get("inputs") == key and (videos / "main.mp4").is_file():
            sync_page(project, tl.duration)
            print(f"manim up to date ({tl.frames} frames, {VERSION})")
            return 0
    work = project / "build" / "manim" / "work"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    cmd = manim_command(project, work, tl.fps, a.resolution)
    print("$ " + " ".join(cmd), flush=True)
    env = os.environ | {"FISHCUT_PROJECT": str(project),
                        "PYTHONPATH": os.pathsep.join(filter(None, [str(HERE), os.environ.get("PYTHONPATH")]))}
    # ManimGL writes its caches under the working directory; keep them in build/
    res = subprocess.run(cmd, cwd=work, env=env, capture_output=True, text=True, check=False)
    late = [line for line in (res.stdout + res.stderr).splitlines() if line.startswith("WARN: cue")]
    for line in late:
        print(line)
    raw = work / "raw.mp4"
    if res.returncode or not raw.is_file():
        tail = "\n".join((res.stdout + res.stderr).strip().splitlines()[-25:])
        sys.exit(f"prerender: manimgl exited {res.returncode}\n{tail}")
    rendered = count_frames(raw)
    videos.mkdir(parents=True, exist_ok=True)
    subprocess.run(encode_command(raw, videos / "main.mp4", tl.fps, tl.frames), check=True)
    note = "" if rendered == tl.frames else f" (scene rendered {rendered}; {'held' if rendered < tl.frames else 'cut'})"
    print(f"manim main: {a.resolution}, {tl.frames} frames{note} -> {videos / 'main.mp4'}")
    if not a.video_dir:
        sync_page(project, tl.duration)
        stamp_path.write_text(json.dumps({"inputs": key, "version": VERSION, "frames": tl.frames}, indent=1) + "\n",
                              encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
