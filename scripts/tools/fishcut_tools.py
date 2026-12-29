#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""The repository tools that ./fishcut runs besides the Fishcut CLI (apps/cli).

    ./fishcut library pack <output folder> --source <audio folder> --tag <release tag>
    ./fishcut library usage show|add|edit|remove ...
    ./fishcut compare <a.mp4> <b.mp4> [--psnr-min DB] [--ssim-min SCORE]
    ./fishcut compare <a.mp4> <b.mp4> --json   (measures only: frames, SSIM, audio correlation, spectrum, loudness)
    ./fishcut continuity <ledger.json> [--json]
    ./fishcut pii <video|image|folder>... [pii_scan options]
    ./fishcut motion <mp4> [--ss S] [--t T] [--json]   (flips, long stills and spikes between frames of a render)
    ./fishcut ffmpeg build|fetch|id|dir|bundle <out.tar.gz>
    ./fishcut licenses [--refresh]
    ./fishcut check [--suites [--only NAME]]
    ./fishcut export-public <dest> [--write]

Every other ./fishcut command is a Fishcut CLI command (bun apps/cli/main.ts; `./fishcut --help`). ./fishcut sends the
commands above here and everything else to the Fishcut CLI, including `library install|link|check`, `hf` and `3d`: the
shared audio pack's install (packages/core/addons/audio-pack.ts), the pinned HyperFrames CLI (apps/cli/src/hf.ts) and
the 3D kit's command line (apps/cli/src/three-d.ts) are the CLI's own, the same in fishcut.app.
"""
from __future__ import annotations

import argparse

import difflib

import fnmatch

import hashlib
from html.parser import HTMLParser

import importlib

import importlib.util

import json

import math

import os


import re

import shlex

import subprocess
import time

import sys

import tempfile

import tomllib

import urllib.parse

import urllib.request

from concurrent.futures import ThreadPoolExecutor

from pathlib import Path

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[2]

LIBRARY_REL = "packages/core/library"  # the shared library (its README.md); audio index rows are relative to it

AUDIO = ROOT / LIBRARY_REL / "audio"  # index rows name files relative to its parent (audio/sfx/...)

PIN = "2026-09-24T00:00:00Z"


class ToolError(RuntimeError):
    """A user-facing failure from a pinned external tool or malformed output."""


def tool_detail(text: str) -> str:
    """Keep a short diagnostic without leaking command arguments or long tool output."""
    line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    line = re.sub(r"(?i)(token|secret|password|api[_-]?key)=\S+", r"\1=<redacted>", line)
    return line[:300]

def die(msg: str) -> None:
    print(f"fishcut: {msg}", file=sys.stderr)
    sys.exit(2)

def rel(path: Path) -> str:
    try:
        return str(path.relative_to(ROOT))
    except ValueError:
        return str(path)

def child_env() -> dict[str, str]:
    """The caller's environment without the uv environment this CLI itself runs in."""
    env = dict(os.environ)
    venv = env.pop("VIRTUAL_ENV", None)
    if venv:
        env["PATH"] = os.pathsep.join(p for p in env.get("PATH", "").split(os.pathsep) if not p.startswith(venv))
    return env

def kit_problems() -> list[str]:
    """Every module folder of the 3D kit's backends, checked with no Blender or browser (packages/core/providers/visual/stage3d/README.md)."""
    spec = importlib.util.spec_from_file_location("kit_registry", ROOT / "packages/core/providers/visual/stage3d/kit/registry.py")
    registry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(registry)
    return registry.Kit().problems

def cmd_ffmpeg(a: argparse.Namespace) -> int:
    """The pinned ffmpeg build (the pinned build, #1114): scripts/ffmpeg/build.sh does the work."""
    return subprocess.run(["bash", str(ROOT / "scripts/ffmpeg/build.sh"), a.action, *a.args], env=child_env(), check=False).returncode

def run_out(cmd: list[str], env: dict[str, str] | None = None) -> bytes:
    try:
        res = subprocess.run(cmd, capture_output=True, check=False, env=env)
    except FileNotFoundError as error:
        if cmd and cmd[0] in (FFMPEG, FFPROBE):
            raise ToolError("the pinned ffmpeg/ffprobe is unavailable; run ./fishcut ffmpeg build") from error
        raise ToolError(f"required tool is unavailable: {Path(cmd[0]).name if cmd else 'unknown'}") from error
    if res.returncode != 0:
        detail = tool_detail(res.stderr.decode(errors="replace"))
        name = Path(cmd[0]).name if cmd else "external tool"
        raise ToolError(f"{name} failed while processing media" + (f": {detail}" if detail else ""))
    return res.stdout

def video_info(path: Path) -> dict:
    out = run_out([FFPROBE, "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
                   "stream=width,height,r_frame_rate,nb_read_frames", "-of", "json", str(path)])
    s = json.loads(out)["streams"][0]
    return {"size": f"{s['width']}x{s['height']}", "fps": s["r_frame_rate"], "frames": int(s["nb_read_frames"])}

def stream_hash(path: Path, kind: str) -> str | None:
    if kind == "v":
        frames = run_out([FFMPEG, "-v", "error", "-xerror", "-i", str(path), "-map", "0:v", "-f", "framemd5", "-"])
        if not any(line.strip() and not line.lstrip().startswith(b"#") for line in frames.splitlines()):
            raise RuntimeError("Video decoder produced no frame hashes")
        return hashlib.md5(frames).hexdigest()
    audio = json.loads(run_out([FFPROBE, "-v", "error", "-select_streams", "a",
                                "-show_entries", "stream=index", "-of", "json", str(path)]))
    if not audio["streams"]:
        return None
    out = run_out([FFMPEG, "-v", "error", "-xerror", "-i", str(path), "-map", "0:a", "-f", "md5", "-"]).decode().strip()
    if not re.fullmatch(r"MD5=[0-9a-f]{32}", out):
        raise RuntimeError("Audio decoder produced an invalid hash")
    return out.removeprefix("MD5=")

def metric_frames(a: Path, b: Path, metric: str) -> list[float]:
    field_name = {"psnr": "psnr_avg", "ssim": "All"}[metric]
    with tempfile.TemporaryDirectory() as tmp:
        log = Path(tmp) / f"{metric}.log"
        run_out([FFMPEG, "-v", "error", "-xerror", "-i", str(a), "-i", str(b), "-lavfi",
                 f"[0:v][1:v]{metric}=stats_file={log}", "-f", "null", "-"])
        values = []
        for line in log.read_text().splitlines():
            field = next(f for f in line.split() if f.startswith(field_name + ":"))
            values.append(float(field.split(":", 1)[1]))
    return values

def psnr_frames(a: Path, b: Path) -> list[float]:
    return metric_frames(a, b, "psnr")

def ssim_frames(a: Path, b: Path) -> list[float]:
    return metric_frames(a, b, "ssim")

# --- normalisation before SSIM (compare --json) -----------------------------------------------------------------
# CapCut's golden and Fishcut's render may differ in colour range (tv/pc), YCbCr matrix (bt709/bt601) and frame rate
# (29.97/30). Both go to limited-range bt709 yuv420p at the reference frame rate (a's) before the frame pairs are
# compared. Primaries and transfer are read and reported but not resampled (both sides are SDR; they are tags here).
RANGE_NAMES = {"tv": "tv", "mpeg": "tv", "limited": "tv", "pc": "pc", "jpeg": "pc", "full": "pc"}
MATRIX_NAMES = {"bt709": "bt709", "bt470bg": "bt601", "smpte170m": "bt601", "bt601": "bt601",
                "smpte240m": "smpte240m", "bt2020nc": "bt2020", "bt2020_ncl": "bt2020"}

def video_color(path: Path) -> dict:
    """The colour tags of the first video stream, the range and matrix the normaliser will assume for them, and
    which of the two were a guess (untagged: limited range, bt709)."""
    out = run_out([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries",
                   "stream=pix_fmt,color_range,color_space,color_primaries,color_transfer", "-of", "json", str(path)])
    s = json.loads(out)["streams"][0]
    pix_fmt = s.get("pix_fmt") or ""
    rng = RANGE_NAMES.get(s.get("color_range") or "")
    if rng is None and pix_fmt.startswith("yuvj"):
        rng = "pc"
    matrix = MATRIX_NAMES.get(s.get("color_space") or "")
    assumed = [n for n, v in (("range", rng), ("matrix", matrix)) if v is None]
    return {"pix_fmt": pix_fmt, "color_range": s.get("color_range"), "color_space": s.get("color_space"),
            "color_primaries": s.get("color_primaries"), "color_transfer": s.get("color_transfer"),
            "range": rng or "tv", "matrix": matrix or "bt709", "assumed": assumed}

def normalise_chain(color: dict, fps: str) -> str:
    """One input's filters: align time to a's frame grid (each reference time takes the nearest frame at or before it;
    only frames are repeated or dropped, playback speed never changes), then limited-range bt709 yuv420p."""
    # through RGB so the matrix and range are undone at full chroma resolution and done once, the same way for both sides
    to_rgb = (f"scale=in_range={color['range']}:in_color_matrix={color['matrix']}:out_range=pc:"
              "flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp")
    to_ref = "scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p"
    return f"fps={fps}:round=down,{to_rgb},{to_ref}"

def normalised_frame_count(path: Path, fps: str) -> int:
    out = run_out([FFMPEG, "-v", "error", "-i", str(path), "-an", "-vf", f"fps={fps}:round=down", "-f", "framecrc", "-"])
    return sum(1 for line in out.splitlines() if line.strip() and not line.lstrip().startswith(b"#"))

def ssim_frames_normalised(a: Path, b: Path, color_a: dict, color_b: dict, fps: str) -> list[float]:
    with tempfile.TemporaryDirectory() as tmp:
        log = Path(tmp) / "ssim.log"
        graph = (f"[0:v]{normalise_chain(color_a, fps)}[x];[1:v]{normalise_chain(color_b, fps)}[y];"
                 f"[x][y]ssim=stats_file={log}")
        run_out([FFMPEG, "-v", "error", "-xerror", "-i", str(a), "-i", str(b), "-lavfi", graph, "-f", "null", "-"])
        values = []
        for line in log.read_text().splitlines():
            field = next(f for f in line.split() if f.startswith("All:"))
            values.append(float(field.split(":", 1)[1]))
    return values

def metric_floor(values: list[float], metric: str, frames: int) -> float:
    valid = (lambda v: math.isfinite(v) and -1 <= v <= 1) if metric == "ssim" else (
        lambda v: v == math.inf or (math.isfinite(v) and v >= 0))
    if len(values) != frames or not values or not all(valid(v) for v in values):
        raise RuntimeError(f"Invalid or incomplete {metric} metric output: expected {frames} frame values")
    return min(values)

def compare_result(a: argparse.Namespace, result: dict | None = None) -> dict:
    """Measure once, keeping the CLI transcript and only completed measurements (also on failure)."""
    result = {} if result is None else result
    ssim_min = getattr(a, "ssim_min", None)
    if a.psnr_min is not None and (not math.isfinite(a.psnr_min) or a.psnr_min < 0):
        die("--psnr-min must be a finite nonnegative number")
    if ssim_min is not None and (not math.isfinite(ssim_min) or not 0 <= ssim_min <= 1):
        die("--ssim-min must be a finite number from 0 to 1")
    pa, pb = Path(a.a), Path(a.b)
    for p in (pa, pb):
        if not p.is_file():
            die(f"{p}: no such file")
    ia, ib = video_info(pa), video_info(pb)
    print(f"a  {ia['size']} {ia['fps']} {ia['frames']} frames  {pa}")
    print(f"b  {ib['size']} {ib['fps']} {ib['frames']} frames  {pb}")
    ok = True
    if ia["frames"] <= 0 or ib["frames"] <= 0:
        print("frames  EMPTY")
        result.update(frame_match=False, rc=1)
        return result
    if (ia["size"], ia["fps"], ia["frames"]) != (ib["size"], ib["fps"], ib["frames"]):
        print("frames  DIFFERENT")
        result.update(frame_match=False, rc=1)
        return result
    print(f"frames  same ({ia['frames']})")
    result["frame_match"] = True
    aa, ab = stream_hash(pa, "a"), stream_hash(pb, "a")
    result["audio_match"] = aa == ab
    if aa == ab:
        print(f"audio   same ({aa[:12] if aa else 'no audio stream'})")
    else:
        print(f"audio   DIFFERENT ({(aa or 'none')[:12]} vs {(ab or 'none')[:12]})")
        ok = False
    va, vb = stream_hash(pa, "v"), stream_hash(pb, "v")
    result["video_match"] = va == vb
    if va == vb:
        print(f"video   same (framemd5 {va[:12]})")
    else:
        values = psnr_frames(pa, pb)
        finite = [v for v in values if v != float("inf")]
        low = metric_floor(values, "psnr", ia["frames"])
        result["psnr_min_db"] = low if math.isfinite(low) else "inf"
        print(f"video   DIFFERENT in {len(finite)}/{len(values)} frames, min PSNR {low:.2f} dB")
        if a.psnr_min is None and ssim_min is None:
            ok = False
        if a.psnr_min is not None:
            if low < a.psnr_min:
                ok = False
            else:
                print(f"        within --psnr-min {a.psnr_min}")
        if ssim_min is not None:
            similarity = metric_floor(ssim_frames(pa, pb), "ssim", ia["frames"])
            result["ssim_min"] = similarity
            print(f"        min SSIM {similarity:.6f}")
            if similarity < ssim_min:
                ok = False
            else:
                print(f"        within --ssim-min {ssim_min}")
    print("-> MATCH" if ok else "-> MISMATCH")
    result["rc"] = 0 if ok else 1
    return result

def probe_durations(path: Path) -> float | None:
    """Seconds of the file (container), from ffprobe."""
    out = json.loads(run_out([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)]))
    value = out.get("format", {}).get("duration")
    return float(value) if value not in (None, "N/A") else None

def has_audio(path: Path) -> bool:
    out = json.loads(run_out([FFPROBE, "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "json", str(path)]))
    return bool(out["streams"])

def audio_channels(path: Path) -> int:
    """Channel count of the file's first audio stream."""
    out = json.loads(run_out([FFPROBE, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels",
                              "-of", "json", str(path)]))
    return int(out["streams"][0]["channels"])

def to_compare_layout(channels: int) -> list[str]:
    """ffmpeg filter args that bring a file to compare_metrics.CHANNELS channels: mono on both at full level (ffmpeg's
    own upmix lowers it by 3 dB, so a mono file would not equal the same sound as stereo), more channels by downmix."""
    import compare_metrics
    if channels == 1:
        return ["-af", "pan=stereo|c0=c0|c1=c0"]
    return [] if channels == compare_metrics.CHANNELS else ["-ac", str(compare_metrics.CHANNELS)]

def decode_channels(path: Path) -> list:
    """The file's audio in the compare layout, one f32 array per channel at compare_metrics.SAMPLE_RATE."""
    import compare_metrics
    raw = run_out([FFMPEG, "-v", "error", "-xerror", "-i", str(path), "-map", "0:a:0", "-vn",
                   *to_compare_layout(audio_channels(path)), "-ar", str(compare_metrics.SAMPLE_RATE), "-f", "f32le", "-"])
    return compare_metrics.split_channels(compare_metrics.decode_f32(raw), compare_metrics.CHANNELS)

def integrated_loudness(path: Path, channel: int | None = None) -> float | None:
    """EBU R128 integrated loudness in LUFS (None for digital silence): the whole file, or one channel of the compare
    layout measured as a mono signal."""
    import compare_metrics
    chain = "ebur128=peak=none"
    if channel is not None:
        layout = to_compare_layout(audio_channels(path))
        up = layout[1] + "," if layout[:1] == ["-af"] else ("aformat=channel_layouts=stereo," if layout else "")
        chain = f"{up}pan=mono|c0=c{channel},{chain}"
    res = subprocess.run([FFMPEG, "-nostats", "-hide_banner", "-i", str(path), "-map", "0:a", "-vn", "-af", chain,
                          "-f", "null", "-"], capture_output=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.decode(errors="replace").strip()[-500:])
    return compare_metrics.parse_ebur128(res.stderr.decode(errors="replace"))

def measure_report(pa: Path, pb: Path) -> dict:
    """Everything `compare --json` measures about two renders; chooses no threshold (formulas: compare_metrics.py).

    A part that cannot be measured says why in its own "error" field; the other parts are still measured."""
    import compare_metrics
    ia, ib = video_info(pa), video_info(pb)
    da, db = probe_durations(pa), probe_durations(pb)
    fps_a, fps_b = ia["fps"], ib["fps"]
    frame = 0.0
    if fps_a.count("/") == 1 and fps_a.split("/")[1] != "0":
        frame = int(fps_a.split("/")[1]) / int(fps_a.split("/")[0])
    report: dict = {"a": str(pa), "b": str(pb), "formulas": "scripts/tools/compare_metrics.py"}
    report["video"] = {
        "a": {**ia, "duration_s": da}, "b": {**ib, "duration_s": db},
        "size_match": ia["size"] == ib["size"], "fps_match": fps_a == fps_b, "frames_match": ia["frames"] == ib["frames"],
        "duration_diff_s": None if da is None or db is None else db - da,
        # the same length to within half a frame of a's frame rate
        "duration_match": da is not None and db is not None and abs(db - da) <= frame / 2,
    }
    try:
        color_a, color_b = video_color(pa), video_color(pb)
        report["normalise"] = {
            "reference": {"fps": fps_a, "range": "tv", "matrix": "bt709", "pix_fmt": "yuv420p"},
            "a": color_a, "b": color_b,
            "frames_a": normalised_frame_count(pa, fps_a), "frames_b": normalised_frame_count(pb, fps_a),
        }
        report["normalise"]["frames_match"] = report["normalise"]["frames_a"] == report["normalise"]["frames_b"]
        report["ssim"] = compare_metrics.ssim_summary(ssim_frames_normalised(pa, pb, color_a, color_b, fps_a))
    except (RuntimeError, ValueError, StopIteration, KeyError, IndexError) as error:
        report["ssim"] = {"error": str(error)[:300]}
    audio: dict = {"present_a": has_audio(pa), "present_b": has_audio(pb), "sample_rate": compare_metrics.SAMPLE_RATE}
    report["audio"] = audio
    if audio["present_a"] and audio["present_b"]:
        audio["layout"] = {"a_channels": audio_channels(pa), "b_channels": audio_channels(pb),
                           "compared_channels": compare_metrics.CHANNELS,
                           "floor_dbfs": compare_metrics.SPECTRAL_FLOOR_DBFS}
        xs, ys = decode_channels(pa), decode_channels(pb)
        n = min(len(xs[0]), len(ys[0]))
        audio["samples"] = {"a": len(xs[0]), "b": len(ys[0]), "compared": n}
        channels = []
        for c, (x, y) in enumerate(zip(xs, ys)):
            la, lb = integrated_loudness(pa, c), integrated_loudness(pb, c)
            channels.append({
                "channel": c, "correlation": compare_metrics.pearson(x, y), **compare_metrics.best_lag(x[:n], y[:n]),
                "spectral": compare_metrics.spectral_distance(x, y),
                # both sides silent in this channel: the same sound, no difference
                "loudness": {"a_lufs": la, "b_lufs": lb,
                             "diff_lu": 0.0 if la is None and lb is None else None if la is None or lb is None else lb - la},
            })
        worst = compare_metrics.worst_channel(channels)
        audio["correlation"] = worst["correlation"]
        audio["best_lag_ms"], audio["correlation_at_best_lag"] = worst["best_lag_ms"], worst["correlation_at_best_lag"]
        audio["spectral"] = worst["spectral"]
        la, lb = integrated_loudness(pa), integrated_loudness(pb)
        audio["loudness"] = {"a_lufs": la, "b_lufs": lb, "diff_lu": worst["diff_lu"]}
        audio["channels"] = channels
    return report

def cmd_compare_json(a: argparse.Namespace) -> int:
    if a.psnr_min is not None or getattr(a, "ssim_min", None) is not None:
        die("--json only measures; it takes no --psnr-min or --ssim-min")
    pa, pb = Path(a.a), Path(a.b)
    for p in (pa, pb):
        if not p.is_file():
            die(f"{p}: no such file")
    print(json.dumps(measure_report(pa, pb), indent=2, allow_nan=False))
    return 0

def cmd_continuity(a: argparse.Namespace) -> int:
    cmd = [sys.executable, str(ROOT / "packages/core/providers/visual/stage3d/continuity.py"), "check", a.ledger, *(["--json"] if a.json else [])]
    return subprocess.run(cmd, env=child_env(), check=False).returncode

def cmd_pii(a: argparse.Namespace) -> int:
    # pii_scan reads the pinned ffmpeg/ffprobe from the environment ./fishcut sets (scripts/ffmpeg/env.sh, #1114)
    args = a.args[1:] if a.args[:1] == ["--"] else a.args
    if not args:
        die("usage: ./fishcut pii <video|image|folder>... [--out DIR] [--start S] [--end S] [--allow REGEX]...")
    return subprocess.run([sys.executable, str(ROOT / "scripts/tools/pii_scan.py"), *args], check=False).returncode

def cmd_motion(a: argparse.Namespace) -> int:
    # motion_check reads the pinned ffmpeg/ffprobe from the environment ./fishcut sets (scripts/ffmpeg/env.sh, #1114)
    args = a.args[1:] if a.args[:1] == ["--"] else a.args
    if not args:
        die("usage: ./fishcut motion <mp4> [--ss S] [--t T] [--json]")
    return subprocess.run([sys.executable, str(ROOT / "scripts/tools/motion_check.py"), *args], check=False).returncode

def cmd_compare(a: argparse.Namespace) -> int:
    if getattr(a, "json", False):
        return cmd_compare_json(a)
    return compare_result(a)["rc"]

def library_row(sid: str) -> dict | None:
    """The packages/core/library/audio/index.jsonl row of a sound id (bgm_034, sfx_128), or None without an index or that id."""
    index = AUDIO / "index.jsonl"
    if not index.is_file():
        return None
    for line in index.read_text(encoding="utf-8").splitlines():
        if line.strip() and (row := json.loads(line)).get("id") == sid:
            return row
    return None

def cmd_library_usage(a: argparse.Namespace) -> int:
    """Read and write the per-sound usage notes. This command writes as an agent; a person writes in the sound notes of the screen."""
    import sound_usage

    index = AUDIO / "index.jsonl"
    try:
        if a.usage_cmd == "show":
            found = sound_usage.show(index, a.ids)
        elif a.usage_cmd == "add":
            found = [sound_usage.add(index, a.id, note=a.note, start=a.start, said=a.said, by="agent")]
        elif a.usage_cmd == "edit":
            found = [sound_usage.edit(index, a.id, a.entry, note=a.note,
                                      start="" if a.no_start else a.start, by="agent")]
        else:
            found = [sound_usage.remove(index, a.id, a.entry, by="agent")]
    except sound_usage.UsageError as error:
        print(f"fishcut: {error}", file=sys.stderr)
        return 1
    if a.usage_cmd == "show" and a.json:
        print(json.dumps(found, ensure_ascii=False, indent=1))
        return 0
    for row in found:
        print(f"{row['id']} {row.get('name', '')}")
        for n, line in enumerate(sound_usage.lines(row), 1):
            print(f"  {n}. {line}")
    return 0

def cmd_library_pack(a: argparse.Namespace) -> int:
    """Maintainer: freeze exactly the indexed audio into a release archive and its pack.json. Installing, linking and
    checking a pack is the Fishcut CLI's own (`fishcut library install|link|check`, packages/core/addons/audio-pack.ts)."""
    import library_pack

    try:
        archive, manifest = library_pack.build(ROOT, Path(a.source), Path(a.dir), a.tag)
    except (library_pack.PackError, OSError, ValueError) as error:
        print(f"fishcut: {error}", file=sys.stderr)
        return 1
    print(f"created {archive}\nmanifest {manifest}")
    return 0

REQUIREMENTS = {"ffmpeg", "uv", "python3-pillow", "bun", "node", "audio-library", "chrome", "gh", "vhs"}

NOTICES = "THIRD_PARTY_NOTICES.md"

LICENSE_ALLOWED = ("MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "Unlicense")

LICENSE_EXCEPTIONS = [
    *(("npm", name, {"BlueOak-1.0.0"},
       "Pi SDK의 파일 검색과 캐시에 쓰입니다. 배포본에 각 패키지의 LICENSE.md를 포함합니다. "
       "[Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0)")
      for name in ("@isaacs/nonrecursive-glob-match", "graceful-fs", "lru-cache", "minimatch")),
    ("npm", "@img/sharp-*", {"LGPL-3.0-or-later"},
     "sharp(Apache-2.0)가 실행 중에 불러오는 libvips 바이너리입니다. HyperFrames와 함께 설치되고, 이 저장소는 고치거나 배포하지 않습니다"),
    ("npm", "mdn-data", {"CC0-1.0"}, "MDN 웹 문서의 데이터입니다. CC0은 저작권을 포기하는 공개 기증입니다"),
    ("npm", "tslib", {"0BSD"}, "BSD 계열이고 저작권 고지 의무도 없습니다"),
    ("pypi", "numpy", {"0BSD", "Zlib", "CC0-1.0"},
     "본체는 BSD-3-Clause이고, 함께 들어 있는 작은 구성요소가 0BSD, Zlib, CC0-1.0입니다. 모두 허용 목록보다 조건이 적습니다"),
    ("pypi", "torch", {"BSL-1.0", "Zlib"}, "본체는 BSD-3-Clause이고, 함께 들어 있는 구성요소가 Boost(BSL-1.0)와 zlib 라이선스입니다. 둘 다 조건이 MIT와 비슷하거나 더 적습니다(2.15.0에서 zlib가 목록에 더해짐)"),
    ("pypi", "pillow", {"MIT-CMU"}, "PIL 라이선스(HPND 계열)입니다. MIT와 같은 수준의 허용 라이선스입니다"),
    ("pypi", "typing-extensions", {"PSF-2.0"},
     "모델 다운로드 도구의 타입 호환 패키지입니다. Python과 같은 PSF-2.0이며 원문 LICENSE를 유지하는 배포를 허용합니다. 4.16.0의 공식 LICENSE를 검토했고 패키지에만 적용합니다"),
    ("pypi", "audioop-lts", {"PSF-2.0"},
     "librosa가 불러 쓰는 Python 오디오 호환 코드입니다. 0.2.2 wheel의 PSF-2.0 LICENSE를 확인했으며 uv가 설치하고 이 저장소는 배포하지 않습니다"),
    ("pypi", "standard-aifc", {"PSF-2.0"},
     "Python에서 분리된 오디오 표준 모듈입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다"),
    ("pypi", "standard-chunk", {"PSF-2.0"},
     "Python에서 분리된 파일 파서입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다"),
    ("pypi", "standard-sunau", {"PSF-2.0"},
     "Python에서 분리된 오디오 표준 모듈입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다"),
    ("pypi", "cffi", {"MIT-0"},
     "오디오 분석 의존성의 C 호출 도구입니다. 2.1.1의 공식 MIT No Attribution LICENSE를 확인했으며 이 패키지에만 적용합니다"),
    ("pypi", "soxr", {"LGPL-2.1-or-later"},
     "librosa의 리샘플러입니다. 1.1.0 wheel의 libsoxr/래퍼 LICENSE를 확인했으며 uv가 설치한 원본을 불러 쓰고 이 저장소는 고치거나 배포하지 않습니다"),
    ("pypi", "scipy", {"BSD-3-Clause-Open-MPI", "GPL-3.0-or-later", "LGPL-2.1-or-later"},
     "음악 분석의 수치 연산 패키지입니다. 1.18.1 wheel의 본체 BSD-3-Clause와 LAPACK, GCC Runtime Library Exception이 붙은 libgfortran, libquadmath 고지를 확인했습니다. 이 저장소는 해당 바이너리를 포함하거나 고치지 않습니다"),
]

UNKNOWN = "확인 필요"

ASSET_SOURCES = {  # path under packages/core/library/ (fnmatch pattern) -> (what and from where, license)
    "fonts/Pretendard-*.otf": ("Pretendard, Kil Hyung-jin (github.com/orioncactus/pretendard)",
                               "OFL-1.1, 원문 `packages/core/library/fonts/OFL.txt`"),
    "animations/title-cards/*/scene.py": ("이 저장소에서 만든 제목 카드 배경의 Blender 장면 코드", "Apache-2.0, 이 저장소"),
    "animations/title-cards/*/plan.json": ("이 저장소에서 만든 제목 카드 배경의 렌더 계획(packages/core/providers/visual/stage3d/render.sh)", "Apache-2.0, 이 저장소"),
    "animations/title-cards/*/*.mp4": ("이 저장소의 scene.py를 Blender로 짓고 Unity로 렌더한 제목 카드 배경", "Apache-2.0, 이 저장소"),
}

LIBRARY_OWN = (  # files under packages/core/library/ (fnmatch) that need no source above: this repository's own text and data
    "README.md", "index.ts", "fonts/OFL.txt", "logos/source.json",  # the guide, its path module, Pretendard's license, the logos' sources
    "audio-sources.ts", "audio-sources.test.ts", "sources.json",  # where to get free sounds, pictures and video (#1224, #1258): names, links, one-line conditions
    "font-sources.ts", "font-sources.test.ts", "font-sources.json",  # the online fonts (#1226): names, links, one-line conditions, no font files
    "starter-sounds.ts", "audio/starter.json",  # 기본 소리 묶음 (#1225): source ids, sha256 and credits of CC0 sounds; no sound file
    "audio/index.jsonl", "audio/pack.json", "audio/board.html", "audio/waves/*.png",  # audio metadata and private pack lock
    "prompts/*.json", "*/prompts/*.json",  # agent prompt logs
)

MIT_TEXT = """Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""

NOT_SHIPPED = [
    ("rsvg-convert (librsvg)", "로고 SVG를 PNG로 바꾸기(`packages/core/templates/guides/frames/canvas/design.md`)", "`brew install librsvg`", "LGPL-2.1-or-later"),
    ("uv", "Python 스크립트 실행과 의존성 설치", "체크아웃에서는 `brew install uv`. 앱에는 들어 있음(위 「uv (uv, uvx)」)", "MIT OR Apache-2.0"),
    ("Python, RAQM-capable Pillow", "list-card 카드, 3D 글자 그림(`list_card.py`, `stage3d/kit/labels.py`)",
     "외부 `PATH`에 직접 준비 (`brew install python pillow`는 설치 예; 실제 빌드는 `./fishcut check`로 확인)", "PSF-2.0, MIT-CMU"),
    ("Bun", "HyperFrames 설치, 아이콘 내보내기", "`brew install oven-sh/bun/bun`", "MIT"),
    ("Node.js", "HyperFrames 실행", "`brew install node`", "MIT"),
    ("whispermlx 3.13.1", "단어 정렬(`packages/core/providers/speech/python/item_timings.py`가 `uvx`로 실행)", "처음 쓸 때 uv가 받음", "BSD-2-Clause"),
    ("shazamio 0.9.0", "배경음악 인식(current `shazamio` 공급자, `packages/core/providers/music/python/shazam_job.py`). 비공식 Shazam 클라이언트라 Apple 공식 ShazamKit 공급자가 들어오면 교체",
     "`uv run --with shazamio==0.9.0`이 처음 쓸 때 받음(저장소에 넣지 않음)",
     "MIT. 하위 의존성은 MIT(shazamio-core, aiohttp-retry), Apache-2.0(aiohttp), BSD-3-Clause(idna), PSF-2.0(aiohappyeyeballs, typing-extensions)"),
    ("yt-dlp", "사용자가 고른 링크 한 편의 내려받기와 분석(`reference.download`, `analyze_ref.py`)", "사용자가 설치", "Unlicense"),
    ("GSAP", "HyperFrames 프로젝트의 애니메이션", "고정 HyperFrames 패키지의 파일을 쓰고, Python 조립기는 없을 때 `gsap.json`이 고정한 jsDelivr 파일을 해시 확인 후 받음",
     "GreenSock 표준 라이선스(https://gsap.com/standard-license). OSI 라이선스가 아님"),
    ("Google Chrome", "페이지 캡처", "`brew install --cask google-chrome`", "Google Chrome 서비스 약관(독점 소프트웨어)"),
    ("GitHub CLI", "저장소와 이슈 조회", "`brew install gh`", "MIT"),
    ("VHS", "터미널 데모 녹화", "`brew install vhs`", "MIT"),
    ("ManimGL(3b1b/manim, 커밋 fafa083)과 PyAV", "Manim 도표(`packages/core/providers/visual/manim/`)",
     "처음 쓸 때 uv가 git 커밋과 PyPI에서 받음", "MIT, PyAV는 BSD-3-Clause"),
]

REMOTE_SERVICES = [  # Services called only with the person's own key; none of their code, sound or models ships.
    ("Inworld TTS", "목소리 목록과 미리듣기, 나레이션 합성(`packages/core/providers/remote/inworld.ts`, #1276)", "https://docs.inworld.ai",
     "유료 API(사용자 키). 문서가 목록과 미리듣기에는 요금이 없고 샘플을 캐시하라고 안내한다(2026-11-16 확인). "
     "받은 샘플은 사용자 기기 캐시에만 두고 저장소와 앱에 넣지 않는다"),
]

NOT_SHIPPED_MODELS = [  # Separately downloaded models; evaluation assets require explicit approval.
    ("mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16, -CustomVoice-bf16, -VoiceDesign-bf16", "로컬 TTS(`tts.py`)",
     "Apache-2.0"),
    ("mlx-community/whisper-large-v3-turbo", "자막과 단어 정렬", "MIT(원본 openai/whisper-large-v3-turbo)"),
    ("kresnik/wav2vec2-large-xlsr-korean", "한국어 단어 정렬(whispermlx)", "Apache-2.0"),
    ("laion/clap-htsat-unfused", "효과음 소리 태그(`audio_clap.py`)", "Apache-2.0"),
    ("Supertone/supertonic-3", "무료 CPU 한국어 TTS, 선택한 기본 목소리 M1. 설정 화면의 `모델 받기`로 명시 승인 후 준비",
     "OpenRAIL-M. AI 생성 사실 표시 등 사용 제한. 모델 라이선스는 실행 코드의 MIT와 별개"),
    ("Systran/faster-whisper-base", "CPU 한국어 전사 검증과 원대본 단어 정렬. 설정 화면의 `모델 받기`로 명시 승인 후 준비",
     "MIT(고정 모델 카드 선언). 실제 사용 시 생성/정렬 검증 필요"),
    ("PekingU/rtdetr_r50vd, google/owlvit-base-patch32", "프리비즈 물체 상자(`scene_detect.py`, `previz_track.py`)",
     "Apache-2.0"),
    ("MediaPipe pose_landmarker_heavy, hand_landmarker, face_landmarker (float16/1, sha256 in previz-rules.json)",
     "프리비즈 사람, 손, 얼굴 추적(`previz_track.py`)", "Apache-2.0(모델 카드: BlazePose GHUM 3D, Hand Tracking, Face Mesh V2)"),
]

NPM_HEAD = "| 패키지 | 버전 | 라이선스 | 비고 |"

NOWHERE = "none"  # lock_packages' platform for a package bun installs on no platform

PY_HEAD = "| 패키지 | 선언 | 라이선스를 본 버전 | 라이선스 | 쓰는 스크립트 |"

PEP723 = re.compile(r"^# /// script$(.*?)^# ///$", re.M | re.S)

PYPI_LICENSE_TEXT = {"MIT": "MIT", "MIT License": "MIT", "ISC": "ISC", "Apache 2.0": "Apache-2.0",
                     "Apache 2.0 License": "Apache-2.0", "Apache-2.0": "Apache-2.0", "BSD-2-Clause": "BSD-2-Clause",
                     "BSD-3-Clause": "BSD-3-Clause", "BSD 3-Clause License": "BSD-3-Clause"}

PYPI_CLASSIFIERS = {  # "BSD License" says neither 2- nor 3-clause, so it is not here
    "License :: OSI Approved :: MIT License": "MIT",
    "License :: OSI Approved :: ISC License (ISCL)": "ISC",
    "License :: OSI Approved :: Apache Software License": "Apache-2.0",
    "License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "License :: OSI Approved :: The Unlicense (Unlicense)": "Unlicense",
    "License :: OSI Approved :: GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
    "License :: OSI Approved :: GNU Lesser General Public License v3 or later (LGPLv3+)": "LGPL-3.0-or-later",
}

def repo_files(root: Path = ROOT, untracked: bool = True) -> list[str]:
    """Files git tracks, and unless untracked is False the ones it would add, without the trees that leave before
    publishing (SKIP_TREES)."""
    others = ["--others", "--exclude-standard"] if untracked else []
    out = run_out(["git", "-C", str(root), "ls-files", "--cached", *others, "-z"])
    return sorted(f for f in set(out.decode().split("\0")) if f and not f.startswith(SKIP_TREES))


GSAP_PIN_REL = "packages/core/providers/visual/hyperframes/gsap.json"


def gsap_notice_label(root: Path, files: list[str]) -> str:
    """The not-shipped GSAP label follows this tree's tracked pin; older exports retain their recorded version."""
    if GSAP_PIN_REL in files:
        pin = json.loads((root / GSAP_PIN_REL).read_text(encoding="utf-8"))
        version = pin.get("version") if isinstance(pin, dict) else None
        if not isinstance(version, str) or not re.fullmatch(r"[0-9][0-9A-Za-z.+-]*", version):
            raise ValueError(f"{GSAP_PIN_REL}: invalid GSAP version")
        return f"GSAP {version}"

    if NOTICES in files:
        old_notice = (root / NOTICES).read_text(encoding="utf-8")
        label = re.search(r"^\| (GSAP [0-9][0-9A-Za-z.+-]*) \|", old_notice, re.MULTILINE)
        if label:
            return label[1]
    return "GSAP"


def lock_key_parts(key: str) -> list[str]:
    """'cliui/string-width' -> ['cliui', 'string-width']. A scoped name keeps its own slash."""
    parts, out = key.split("/"), []
    while parts:
        p = parts.pop(0)
        out.append(f"{p}/{parts.pop(0)}" if p.startswith("@") and parts else p)
    return out

SHIPPED_DEV_DEPENDENCIES = {"apps/desktop/electron/bun.lock": frozenset({"electron"})}

# Workspaces of a bun.lock whose dependencies ship in the app: apps/server, apps/cli and packages/core run from the
# program folder (apps/desktop/stage.ts WORKSPACES) and apps/web is bundled into apps/web/dist. apps/desktop has none
# of its own (Electron comes from apps/desktop/electron/bun.lock). The root "" is always read.
# The web app's icons (#1234): react-icons bundles each set's artwork, so the sets apps/web/src/shared/ui/icons.tsx
# imports, and the brand marks among them, are listed apart from the npm table (which names react-icons itself, MIT).
UI_ICONS = "apps/web/src/shared/ui/icons.tsx"
UI_ICON_SETS = {  # react-icons/<id> -> (set, home, license of its artwork)
    "lu": ("Lucide", "https://lucide.dev",
           "ISC (Lucide Contributors). Feather에서 온 일부 그림은 MIT (Cole Bemis)."),
    "si": ("Simple Icons", "https://simpleicons.org",
           "CC0-1.0. 그림은 각 브랜드의 상표이고 아래 표에 따로 적습니다."),
    "tb": ("Tabler Icons", "https://tabler.io/icons", "MIT (Paweł Kuna)."),
}
UI_BRAND_ICONS = {  # a brand mark's component -> (brand, trademark owner)
    # none of Anthropic's: its marks need its approval first, so the screens write the name (#2826)
    "SiYoutube": ("YouTube", "Google"),
    "SiYoutubeshorts": ("YouTube Shorts", "Google"),
    "SiInstagram": ("Instagram", "Meta"),
    "SiTiktok": ("TikTok", "ByteDance"),
    "SiCursor": ("Cursor", "Anysphere"),
    "SiDeepseek": ("DeepSeek", "DeepSeek"),
    "SiGithubcopilot": ("GitHub Copilot", "GitHub"),
    "SiGooglegemini": ("Gemini", "Google"),
    "SiLmstudio": ("LM Studio", "Element Labs"),
    "SiMeta": ("Meta", "Meta"),
    "SiMistralai": ("Mistral AI", "Mistral AI"),
    "SiMoonshotai": ("Moonshot AI", "Moonshot AI"),
    "SiOllama": ("Ollama", "Ollama"),
    "SiOpencode": ("OpenCode", "Anomaly"),
    "SiOpenrouter": ("OpenRouter", "OpenRouter"),
    "TbBrandOpenai": ("OpenAI", "OpenAI"),
    "SiX": ("X", "X Corp."),
    "SiReddit": ("Reddit", "Reddit"),
    "SiFacebook": ("Facebook", "Meta"),
    "TbBrandLinkedin": ("LinkedIn", "LinkedIn"),
}
# The sets that draw brand marks: the start of such a component's name, and the set as the notice names it.
UI_BRAND_SETS = {"si": ("Si", "Simple Icons (CC0)"), "tb": ("TbBrand", "Tabler Icons (MIT)")}
UI_ICON_IMPORT = re.compile(r'import\s*\{([^}]*)\}\s*from\s*"react-icons/(\w+)"')

SHIPPED_WORKSPACES = {"bun.lock": ("apps/cli", "apps/server", "apps/web", "packages/core")}

def lock_packages(text: str, shipped: frozenset[str] = frozenset(),
                  workspaces: tuple[str, ...] = ()) -> list[tuple[str, str, str]]:
    """(name, version, platform) of each package a bun.lock installs for the root's dependencies and those of the
    named workspaces (workspace packages themselves are not listed). What only
    devDependencies pull in is left out, except the devDependencies named in shipped. platform is the os and cpu the package gets installed on, empty for every
    platform and NOWHERE for none. A package without its own os and cpu goes where the packages pulling it in go."""
    lock = json.loads(re.sub(r",(\s*[}\]])", r"\1", text))  # bun.lock is JSON with trailing commas
    pkgs = lock.get("packages", {})
    fields = ("dependencies", "optionalDependencies", "peerDependencies")

    def info(key: str) -> dict:
        entry = pkgs[key]
        return entry[2] if len(entry) > 2 and isinstance(entry[2], dict) else {}

    def resolve(name: str, parent: str) -> str | None:
        # Node's lookup: the requiring package's own node_modules first, then each folder above it.
        up = lock_key_parts(parent) if parent else []
        while True:
            key = "/".join([*up, name])
            if key in pkgs:
                return key
            if not up:
                return None
            up.pop()

    def where(key: str, parent: tuple | None) -> tuple | None:
        """(os, cpu) the package installs on when the package pulling it in installs on parent; () is any, None is
        nowhere. bun.lock writes "none" for an os or cpu bun installs on no platform it supports."""
        if parent is None:
            return None
        own = []
        for f in ("os", "cpu"):
            v = info(key).get(f, ())
            own.append((v,) if isinstance(v, str) else tuple(v))
        if "none" in own[0] + own[1]:
            return None
        return own[0] or parent[0], own[1] or parent[1]

    def needs(entry: dict) -> list[str]:
        """What a package or workspace pulls in. A peer bun.lock marks in optionalPeers (types such as @types/react,
        csstype under it) is only used when something else already installs it, so it is not followed from here."""
        optional = set(entry.get("optionalPeers", ()))
        return [n for f in fields for n in entry.get(f, {}) if not (f == "peerDependencies" and n in optional)]

    todo = []
    for path in ("", *workspaces):
        ws = lock.get("workspaces", {}).get(path, {})
        todo += [(resolve(n, ""), ((), ())) for n in needs(ws)]
        todo += [(resolve(n, ""), ((), ())) for n in ws.get("devDependencies", {}) if n in shipped]
    seen: dict[str, set] = {}
    while todo:
        key, parent = todo.pop()
        if key is None or "@workspace:" in pkgs[key][0]:
            continue
        here = where(key, parent)
        if here in seen.setdefault(key, set()):
            continue
        seen[key].add(here)
        todo += [(resolve(n, key), here) for n in needs(info(key))]
    out = set()
    for key, places in seen.items():
        name, _, version = pkgs[key][0].rpartition("@")
        if ((), ()) in places:
            platform = ""
        elif places == {None}:
            platform = NOWHERE
        else:
            platform = ", ".join(sorted(" ".join(os_ + cpu) for os_, cpu in places - {None}))
        out.add((name, version, platform))
    return sorted(out)

def script_header(text: str) -> dict:
    """The fields a PEP 723 header declares, or {} without one."""
    m = PEP723.search(text)
    if not m:
        return {}
    body = "\n".join(line[2:] if line.startswith("# ") else line.lstrip("#") for line in m.group(1).splitlines())
    return tomllib.loads(body)

def script_dependencies(text: str) -> list[str]:
    """The dependencies a PEP 723 header declares."""
    return list(script_header(text).get("dependencies", []))

def python_dependencies(root: Path, files: list[str]) -> dict[str, dict[str, set[str]]]:
    """Normalized package name -> the requirement strings that name it and the files that declare it."""
    deps: dict[str, dict[str, set[str]]] = {}
    for f in files:
        p = root / f
        if p.is_symlink() or not p.is_file():
            continue
        if Path(f).name == "pyproject.toml":
            reqs = tomllib.loads(p.read_text(encoding="utf-8")).get("project", {}).get("dependencies", [])
        elif f.endswith(".py.lock"):
            packages = tomllib.loads(p.read_text(encoding="utf-8")).get("package", [])
            reqs = [f"{package['name']}=={package['version']}" for package in packages
                    if package.get("source", {}).get("registry")]
        elif f.endswith(".py") or f == "fishcut":
            reqs = script_dependencies(p.read_text(encoding="utf-8", errors="replace"))
        else:
            continue
        for req in reqs:
            name = re.match(r"[A-Za-z0-9][A-Za-z0-9._-]*", req).group(0)
            d = deps.setdefault(re.sub(r"[-_.]+", "-", name).lower(), {"decl": set(), "files": set()})
            d["decl"].add(req.strip())
            d["files"].add(f)
    for name, dependency in deps.items():
        if (any(f.endswith(".py.lock") for f in dependency["files"])
                and pinned_version(dependency["decl"]) is None):
            raise ValueError(f"{name}: multiple pinned versions in script locks require separate license review; "
                             "the notice cannot reuse a license from one version")
    return deps

def pinned_version(decl: set[str]) -> str | None:
    pins = {m.group(1) for r in decl if (m := re.search(r"==\s*([\w.+-]+)", r))}
    return pins.pop() if len(pins) == 1 else None

def notice_cache(text: str) -> dict:
    """License lookups already in a notice: ('npm', name, version) -> license, ('pypi', name) -> (version, license).
    Rows still marked UNKNOWN are left out, so the next ./fishcut licenses asks again."""
    cache, head = {}, None
    for line in text.splitlines():
        if line in (NPM_HEAD, PY_HEAD):
            head = line
        elif not line.startswith("|"):
            head = None
        elif line.startswith("| `") and head:
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            name = cells[0].strip("`")
            if head == NPM_HEAD and cells[2] != UNKNOWN:
                cache[("npm", name, cells[1])] = cells[2]
            elif head == PY_HEAD and cells[3] != UNKNOWN:
                cache[("pypi", name)] = (cells[2], cells[3])
    return cache

def license_exception(kind: str, name: str) -> tuple[set[str], str]:
    for k, pattern, extra, why in LICENSE_EXCEPTIONS:
        if k == kind and fnmatch.fnmatchcase(name, pattern):
            return extra, why
    return set(), ""

def license_ok(expr: str, extra: set[str] = frozenset()) -> bool:
    """SPDX: 'A OR B' passes when either does and 'A AND B' when both do. 'A WITH exception' counts as A, since an
    exception only adds permissions. With parentheses every license named must pass, so a misread grouping lets
    nothing through."""
    ok = set(LICENSE_ALLOWED) | extra
    expr = re.sub(r"\s+WITH\s+\S+", "", expr.strip())
    if not expr:
        return False
    if "(" in expr or ")" in expr:
        return all(x in ok for x in re.split(r"\s+(?:AND|OR)\s+", expr.replace("(", " ").replace(")", " ").strip()))
    return any(all(x in ok for x in re.split(r"\s+AND\s+", alt)) for alt in re.split(r"\s+OR\s+", expr))

def md_table(head: str, rows: list[list[str]]) -> list[str]:
    cols = head.count("|") - 1
    return [head, "|" + "---|" * cols, *("| " + " | ".join(c.replace("|", "\\|") for c in r) + " |" for r in rows)]

FFMPEG_PIN = "packages/core/ffmpeg/pin.json"
FFMPEG_LICENSES = "packages/core/ffmpeg/licenses"


def bundled_ffmpeg_notice(root: Path, files: list[str]) -> list[str]:
    """The notice of the pinned ffmpeg/ffprobe fishcut.app carries (#1114): every source from pin.json, where each
    license text is, and the GPL text itself (the license of the build as a whole)."""
    if FFMPEG_PIN not in files:
        return []
    pin = json.loads((root / FFMPEG_PIN).read_text(encoding="utf-8"))
    rows = []
    for src in [pin["ffmpeg"], *pin["libraries"]]:
        texts = ", ".join(f"`{FFMPEG_LICENSES}/{src['name']}/{Path(f).name}`" for f in src["license_files"])
        rows.append([src["name"], src["version"], src["license"], src["url"], texts])
    gpl = f"{FFMPEG_LICENSES}/FFmpeg/COPYING.GPLv2"
    out = ["## 앱에 함께 넣는 프로그램", "",
           "### FFmpeg (ffmpeg, ffprobe)", "",
           "`fishcut.app`은 저장소의 스크립트(`scripts/ffmpeg/build.sh`)가 고정한 소스로 빌드한 `ffmpeg`, `ffprobe`를 "
           "`Contents/Resources/fishcut/ffmpeg/bin/`에 함께 넣고, 개발도 같은 빌드를 씁니다(#1114). 아래 라이브러리를 정적으로 "
           "연결하며 libx264와 libx265가 GPL이라 이 구성(`--enable-gpl`) 전체의 라이선스는 GNU GPL 2.0 이상입니다. "
           "Fishcut은 이 두 프로그램을 별도 프로그램(명령줄, 파이프)으로만 부르고 libav*를 Fishcut 코드에 연결하지 않습니다.", "",
           f"- 버전, 소스 주소, sha256, configure 옵션의 정본은 `{FFMPEG_PIN}`입니다.",
           "- 릴리스마다 대응 소스 묶음(모든 소스 tarball, 빌드 스크립트, `pin.json`)과 빌드 스크립트를 함께 올립니다(`scripts/ffmpeg/release-source.sh`).",
           f"- 각 소스의 라이선스 원문은 `{FFMPEG_LICENSES}/`에 있고, 앱에는 `Contents/Resources/fishcut/ffmpeg/licenses/`로 들어갑니다.",
           "- H.264, HEVC, AAC 코덱의 특허 라이선스는 유료 배포 전에 확인합니다(`docs/decisions.md` 2026-11-13의 열린 것).", "",
           *md_table("| 소스 | 버전 | 라이선스 | 소스 주소 | 원문 |", rows), ""]
    if gpl in files:
        out += ["### GNU General Public License 2.0 전문", "",
                f"`{gpl}`(FFmpeg 소스의 `COPYING.GPLv2`)와 같은 글입니다.", "",
                "```text", *(root / gpl).read_text(encoding="utf-8").rstrip("\n").split("\n"), "```", ""]
    return out


UV_PIN = "apps/desktop/uv.json"


def bundled_uv_notice(root: Path, files: list[str]) -> list[str]:
    """The notice of the uv release fishcut.app carries (#2809), from its pin. Its license texts and the list of the
    packages linked into it are in the release file, and stage.ts puts them beside the programs."""
    if UV_PIN not in files:
        return []
    pin = json.loads((root / UV_PIN).read_text(encoding="utf-8"))
    return ["### uv (uv, uvx)", "",
            f"`fishcut.app`은 uv {pin['version']} 공식 배포 파일의 `uv`, `uvx`를 고치지 않고 `Contents/Resources/fishcut/uv/libexec/`에 "
            f"함께 넣습니다(#2809). 라이선스는 {pin['license']}입니다. 저장소에는 들어 있지 않고, 앱을 묶을 때 받습니다.", "",
            f"- 버전, 배포 파일 주소, sha256의 정본은 `{UV_PIN}`입니다. 배포 파일: {pin['url']}",
            "- 라이선스 원문과 uv에 연결된 Rust 패키지의 목록(이름, 버전, 라이선스, 소스 주소)은 배포 파일에 든 것을 "
            "`Contents/Resources/fishcut/uv/licenses/`에 그대로 넣습니다.",
            f"- 소스: https://github.com/astral-sh/uv/tree/{pin['version']}", ""]


def notices_text(root: Path, cache: dict,
                 files: list[str] | None = None) -> tuple[str, list[tuple], list[tuple], list[str]]:
    """THIRD_PARTY_NOTICES.md for the tree at root, with licenses from cache only (no network). files are the
    repository's files, by default the ones git tracks at root.
    Returns (text, lookups cache lacks, (kind, name, version, license) per dependency, files with no known source)."""
    # Tracked files only (#12): a file nobody has added is not part of the repository yet.
    files = repo_files(root, untracked=False) if files is None else files
    files = [f for f in files if not f.startswith(SKIP_TREES) and (root / f).is_file()]
    missing, deps, unsourced = [], [], []
    out = [
        "# 제3자 고지",
        "",
        "별도 고지가 있는 원본을 제외한 이 저장소의 코드와 문서는 Apache-2.0 라이선스입니다(`LICENSE`). 이 파일은 저장소에 함께 들어 있는 남의 자료와, "
        "실행할 때 설치하거나 부르는 남의 패키지, 프로그램, 모델의 라이선스를 적습니다.",
        "",
        "- 이 파일은 `./fishcut licenses`가 만듭니다. 의존성이나 `packages/core/library/`의 자료를 바꾸면 이 명령을 다시 돌립니다. "
        "이미 적힌 라이선스는 다시 묻지 않고, 새 패키지만 npm과 PyPI에 묻습니다.",
        "- 레지스트리에 라이선스가 없어 `확인 필요`로 남은 패키지는 패키지 안의 LICENSE를 확인하고 그 칸을 "
        "SPDX 이름으로 고치면 됩니다. 다음 `./fishcut licenses`도 그 값을 그대로 씁니다.",
        "- `./fishcut check`는 네트워크 없이 이 파일이 지금 저장소와 같은지, 의존성 라이선스가 허용 목록 안인지 확인합니다.",
        "- 의존성 허용 목록: " + ", ".join(LICENSE_ALLOWED) + ". 목록 밖이지만 검토해 받아들인 "
        "것은 맨 아래 \"허용 목록 밖\"에 이유와 함께 있습니다.",
        "",
        "## 저장소에 들어 있는 자료",
        "",
    ]
    if "packages/core/providers/speech/python/supertonic.py" in files:
        out += ["### Supertonic 실행 코드", "",
                "`packages/core/providers/speech/python/supertonic.py`는 Supertone Inc.의 MIT 코드입니다. "
                "고정 원본: https://github.com/supertone-oss-archive/supertonic/blob/1e9799e964ea4c0dad7cde993b65c3c813a7b373/py/helper.py . "
                "원문 라이선스는 `packages/core/providers/speech/python/SUPERTONIC-CODE-LICENSE`에 보존합니다. "
                "별도로 받는 모델 가중치의 OpenRAIL-M과 구분합니다.", ""]
    if "packages/core/providers/visual/hyperframes/rig/LICENSE" in files:
        out += ["### 막대 인물 리그 코드", "",
                "`packages/core/providers/visual/hyperframes/rig/`의 `rig.js`, `rig-props.js`는 claude-animation-skills의 stick-figure 스킬 코드를 "
                "옮겨 고친 것입니다(MIT). 원문 라이선스는 같은 폴더의 `LICENSE`에 보존하고, "
                "stick-figure 프리셋 조립(`stick_preset.py`)이 컴포지션에 `engine-LICENSE.txt`로 함께 복사합니다.", ""]
    if "packages/core/providers/visual/stage3d/toon3d/LICENSE" in files:
        out += ["### toon3d 엔진 코드", "",
                "`packages/core/providers/visual/stage3d/toon3d/src/`는 claude-animation-skills의 MIT 코드를 고쳐 포함합니다. "
                "고정 원본: https://github.com/artemnovitckii/claude-animation-skills/tree/5dbea55c23aa6a5c93dc3cfb5583840513b56b94 . "
                "칠한 그림체(`ink.js`, `look.js`, `cards.js`, `toon2d.js`)는 claude-animated-shorts의 MIT 코드를 고쳐 포함합니다. "
                "고정 원본: https://github.com/mromidev/claude-animated-shorts/tree/e3b817b6afc6cd413466d43f11ba31209e034bbf . "
                "원문 라이선스는 `packages/core/providers/visual/stage3d/toon3d/LICENSE`에 보존합니다. three.js는 새로 넣지 않고 "
                "`packages/core/templates/compositions/product-stage/assets/vendor/three.min.js`(r181, MIT, 같은 폴더 `THREE-LICENSE.txt`)를 씁니다.", ""]
    if "packages/core/providers/visual/stage3d/third_party/quaternius-ual/LICENSE.txt" in files:
        out += ["### Quaternius 동작 클립", "",
                "`packages/core/providers/visual/stage3d/third_party/quaternius-ual/motion.js`와 `walk.js`는 Quaternius Universal Animation Library(Standard, v3.0)의 "
                "세 클립에서 관절 값만 옮긴 데이터입니다(CC0 1.0). 출처: https://quaternius.itch.io/universal-animation-library . "
                "원문 라이선스는 같은 폴더의 `LICENSE.txt`, 고른 범위와 원본 zip의 SHA-256은 `SOURCE.md`에 있습니다.", ""]
    if "apps/server/test/fixtures/fonts/OFL.txt" in files:
        out += ["### 시험용 글꼴", "",
                "`apps/server/test/fixtures/fonts/GowunDodumSubset.ttf`, `.woff`, `.woff2`는 고운돋움(Gowun Dodum, "
                "Copyright 2021 The Gowun Dodum Project Authors, github.com/google/fonts `ofl/gowundodum`)에서 시험 글자만 남긴 "
                "부분 집합입니다. SIL Open Font License 1.1이고 예약 글꼴 이름이 없습니다. 원문은 같은 폴더의 `OFL.txt`입니다. "
                "시험에만 쓰고 앱에 넣지 않습니다.", ""]
    if "packages/core/templates/compositions/list-card/hf/assets/fonts/SourceSerif4-Regular.otf" in files:
        out += ["### list-card 화면 틀의 글꼴", "",
                "`packages/core/templates/compositions/list-card/hf/assets/fonts/`의 글꼴은 원본 파일을 바꾸지 않고 포함하며 "
                "Fishcut CLI의 `create --frame`이 새 프로젝트로 복사합니다. 둘 다 SIL Open Font License 1.1이고 예약 글꼴 이름이 있어 "
                "고친 판에는 원래 이름을 쓰지 않습니다.", "",
                *md_table("| 파일 | 출처 | 라이선스 |", [
                    ["`SourceSerif4-Regular.otf`, `SourceSerif4-It.otf`",
                     "Source Serif 4, Adobe (github.com/adobe-fonts/source-serif, release 브랜치 `OTF/`)",
                     "OFL-1.1, 예약 글꼴 이름 \u2018Source\u2019. 원문 `LICENSE-SourceSerif4.md`"],
                    ["`NanumMyeongjo-ExtraBold.ttf`",
                     "나눔명조, NAVER (github.com/google/fonts `ofl/nanummyeongjo`)",
                     "OFL-1.1, 예약 글꼴 이름 Nanum 등. 원문 `OFL-NanumMyeongjo.txt`"],
                ]), ""]
    if "scripts/readme-demo/project/document.json" in files:
        out += ["### README 시연의 사진과 나레이션", "",
                "`scripts/readme-demo/project/media/imported/`의 사진 여섯 장은 NASA가 공개한 사진을 9:16으로 자른 것입니다. 조건은 "
                "NASA Images and Media Usage Guidelines(https://www.nasa.gov/nasa-brand-center/images-and-media/)입니다. 출처를 적고 쓰며, "
                "NASA가 Fishcut을 보증하지 않습니다. 같은 사진이 README의 시연(`docs/assets/readme-demo.gif`, `docs/assets/readme-demo.mp4`)에 "
                "나옵니다. 나레이션 `media/speech/narration.flac`은 이 저장소에서 쓴 문장을 Qwen3-TTS의 기본 목소리로 합성한 것입니다. "
                "앱에는 넣지 않습니다.", "",
                *md_table("| 파일 | 출처 | 저작 표시 |", [
                    [f"`{name}.jpg`", f"https://images.nasa.gov/details/{nasa_id}", credit] for name, nasa_id, credit in (
                        ("voyager-model", "PIA14111", "NASA/JPL-Caltech"),
                        ("deep-space-antenna", "PIA25136", "NASA/JPL-Caltech"),
                        ("voyager-1-launch-1977", "PIA21747", "NASA/JPL-Caltech/KSC"),
                        ("jupiter-great-red-spot", "PIA01384", "NASA/JPL"),
                        ("pale-blue-dot-1990", "PIA23645", "NASA/JPL-Caltech"),
                        ("voyager-interstellar", "PIA17462", "NASA/JPL-Caltech"),
                    )]), ""]
    in_lib = [f.removeprefix(f"{LIBRARY_REL}/") for f in files if f.startswith(f"{LIBRARY_REL}/")]
    # Every other file under the library needs a source: ASSET_SOURCES or packages/core/library/logos/source.json.
    lib = [f for f in in_lib if not any(fnmatch.fnmatchcase(f, pattern) for pattern in LIBRARY_OWN)]

    rows = []
    for f in lib:
        if f.startswith("logos/"):
            continue
        hit = next((v for pattern, v in ASSET_SOURCES.items() if fnmatch.fnmatchcase(f, pattern)), None)
        if hit is None:
            unsourced.append(f"{LIBRARY_REL}/{f}")
        rows.append([f"`{LIBRARY_REL}/{f}`", *(hit or (UNKNOWN, UNKNOWN))])
    out += ["### 폰트, 모션 미리보기 자료와 그 밖의 파일", "", *md_table("| 파일 | 출처 | 라이선스 |", rows), ""]

    logo_files = sorted(f for f in lib if f.startswith("logos/"))
    source = {}
    if "logos/source.json" in in_lib:
        source = json.loads((root / LIBRARY_REL / "logos/source.json").read_text(encoding="utf-8"))
    by_file = {}  # file name -> (brand, where it came from, note)
    for entry in source.values():
        url = entry.get("page_url") or entry.get("source_url", "")
        by_file[entry["file"]] = (entry["brand"], url, entry.get("license_note", ""))
        for extra, extra_url in entry.get("extra_files", {}).items():
            by_file[extra] = (entry["brand"], extra_url, f"`{entry['file']}`와 같은 항목의 다른 파일")
        for derived, record in entry.get("derived_files", {}).items():
            original = record.get("source_file", "")
            expected = record.get("source_sha256", "")
            treatment = record.get("treatment", "")
            if (not original or original != entry["file"] or Path(original).name != original
                    or not derived or Path(derived).name != derived or derived in by_file
                    or not re.fullmatch(r"[0-9a-f]{64}", expected) or not treatment):
                continue
            source_file = root / LIBRARY_REL / "logos" / original
            try:
                if (source_file.is_symlink() or not source_file.is_file()
                        or hashlib.sha256(source_file.read_bytes()).hexdigest() != expected):
                    continue
            except OSError:
                continue
            note = f"`{original}`의 파생 파일. {treatment} {entry.get('license_note', '')}"
            by_file[derived] = (entry["brand"], url, note)
    rows = []
    for f in logo_files:
        name = f.removeprefix("logos/")
        if name not in by_file:
            unsourced.append(f"{LIBRARY_REL}/{f}")
        rows.append([f"`{LIBRARY_REL}/{f}`", *by_file.get(name, (UNKNOWN, UNKNOWN, UNKNOWN))])
    out += ["### 로고(상표)", ""]
    if rows:
        out += ["로고는 각 회사의 상표이고, 이 저장소의 Apache-2.0 라이선스는 로고에 적용되지 않습니다. 영상에서 그 제품이나 "
                "서비스를 가리킬 때만 씁니다. 받은 날짜와 원본 주소는 `packages/core/library/logos/source.json`에 있습니다.", "",
                *md_table("| 파일 | 상표 | 받은 곳 | 메모 |", rows), ""]
    else:
        out += ["로고 파일은 들어 있지 않습니다. `packages/core/library/logos/source.json`이 있으면 거기 적힌 곳에서 받습니다.", ""]

    if UI_ICONS in files:
        sets: dict[str, set[str]] = {}
        for names, set_id in UI_ICON_IMPORT.findall((root / UI_ICONS).read_text(encoding="utf-8")):
            sets.setdefault(set_id, set()).update(n.strip() for n in names.split(",") if n.strip())
        rows, brands = [], []
        for set_id in sorted(sets):
            if set_id not in UI_ICON_SETS:
                unsourced.append(f"{UI_ICONS} imports react-icons/{set_id} (UI_ICON_SETS)")
            name, home, lic = UI_ICON_SETS.get(set_id, (UNKNOWN, UNKNOWN, UNKNOWN))
            rows.append([name, f"`react-icons/{set_id}`", home, lic])
        for set_id, (prefix, drawn_by) in UI_BRAND_SETS.items():
            for icon in sorted(n for n in sets.get(set_id, ()) if n.startswith(prefix)):
                if icon not in UI_BRAND_ICONS:
                    unsourced.append(f"{UI_ICONS} imports {icon} (UI_BRAND_ICONS)")
                brand, owner = UI_BRAND_ICONS.get(icon, (UNKNOWN, UNKNOWN))
                brands.append([f"`{icon}`", brand, UI_ICON_SETS[set_id][1],
                               f"Trademark of {owner.removesuffix('.')}. {drawn_by} SVG via react-icons. Identification use only."])
        out += ["### 화면 아이콘 그림", "",
                f"웹 화면의 아이콘은 npm 패키지 `react-icons`(MIT)가 묶어 오는 아이콘 세트의 그림입니다. "
                f"`{UI_ICONS}`가 가져오는 세트와 그 그림의 라이선스입니다.", "",
                *md_table("| 세트 | 가져오는 곳 | 원본 | 그림 라이선스 |", rows), ""]
        if brands:
            out += ["브랜드 로고 아이콘은 각 회사의 상표이고, 이 저장소의 Apache-2.0 라이선스는 로고에 적용되지 않습니다. "
                    "화면에서 그 서비스나 에이전트를 가리킬 때만 씁니다.", "",
                    *md_table("| 아이콘 | 상표 | 받은 곳 | 메모 |", brands), ""]

    out += ["### 오디오", ""]
    if "audio/index.jsonl" in in_lib:
        out += ["효과음과 BGM 파일은 저장소에 들어 있지 않습니다. `packages/core/library/audio/index.jsonl`과 파형 그림"
                "(`packages/core/library/audio/waves/`)은 연결한 오디오 폴더에서 뽑은 메타데이터이고, 파일마다 `license` 칸이 있습니다. "
                "`unknown`은 출처를 확인하지 못한 것입니다.", ""]
    else:
        out += ["효과음과 BGM 파일과 그 메타데이터는 들어 있지 않습니다. 색인이 없으므로 연결하지 말고, 이용 조건을 확인한 "
                "효과음 폴더와 BGM 폴더를 `audio_index.py build`로 각각 색인합니다(`README.md`의 시작하기 3).", ""]

    out += ["## 설치해서 쓰는 패키지", "", "저장소에 들어 있지 않고, 처음 쓸 때 bun과 uv가 설치합니다.", ""]
    for lock in sorted(f for f in files if Path(f).name == "bun.lock"):
        rows = []
        shipped = SHIPPED_DEV_DEPENDENCIES.get(lock, frozenset())
        for name, version, where in lock_packages((root / lock).read_text(encoding="utf-8"), shipped,
                                                     SHIPPED_WORKSPACES.get(lock, ())):
            lic = cache.get(("npm", name, version))
            if lic is None:
                missing.append(("npm", name, version))
            deps.append(("npm", name, version, lic or UNKNOWN))
            rows.append([f"`{name}`", version, lic or UNKNOWN,
                         "설치되지 않음" if where == NOWHERE else f"{where} 전용" if where else ""])
        out += [f"### npm: `{lock}`", "",
                "`bun install --frozen-lockfile`이 이 잠금 파일대로 설치합니다. 개발할 때만 쓰는 `devDependencies`는 "
                "적지 않습니다. 비고에 플랫폼이 있는 패키지는 그 플랫폼에서만 설치되고, `설치되지 않음`은 bun이 지원하지 않는 "
                "플랫폼용이라 어디에도 설치되지 않는 패키지입니다.",
                *([f"`{'`, `'.join(sorted(shipped))}`은 빌드 도구가 `devDependencies`에만 받지만 "
                   "앱이 실행하고 배포하는 패키지라 적습니다."] if shipped else []),
                "", *md_table(NPM_HEAD, rows), ""]

    rows = []
    for name, d in sorted(python_dependencies(root, files).items()):
        version, lic = cache.get(("pypi", name), (None, None))
        pin = pinned_version(d["decl"])
        if lic is None or (pin and version != pin):
            missing.append(("pypi", name, pin))
            version, lic = pin or UNKNOWN, None
        deps.append(("pypi", name, version, lic or UNKNOWN))
        rows.append([f"`{name}`", ", ".join(f"`{r}`" for r in sorted(d["decl"])), version, lic or UNKNOWN,
                     ", ".join(f"`{f}`" for f in sorted(d["files"]))])
    out += ["### Python: 스크립트 머리말(PEP 723)과 잠금 파일", "",
            "`uv run`이 스크립트를 실행할 때 설치합니다. 직접 선언한 패키지와 `.py.lock`에 고정된 하위 의존성을 적습니다. "
            "잠금 파일이 없는 스크립트의 "
            "하위 의존성은 이 표에 포함하지 않습니다. 버전을 정하지 않은 패키지는 `exclude-newer` "
            f"날짜({PIN[:10]}) 전에 올라온 가장 높은 버전에서 라이선스를 봤습니다.", "", *md_table(PY_HEAD, rows), ""]

    out += bundled_ffmpeg_notice(root, files)
    out += bundled_uv_notice(root, files)
    out += ["## 배포하지 않고 부르는 프로그램과 모델", "",
            "이 저장소는 아래 프로그램과 모델을 포함하거나 배포하지 않습니다. 사용자가 설치하거나 스크립트가 처음 쓸 때 "
            "받고, 저장소 스크립트는 따로 실행합니다.", "",
            *md_table(
                "| 이름 | 쓰는 곳 | 받는 방법 | 라이선스 |",
                [
                    [gsap_notice_label(root, files), *r[1:]]
                    if r[0] == "GSAP"
                    else list(r)
                    for r in NOT_SHIPPED
                ],
            ), "",
            *md_table("| 모델(Hugging Face, MediaPipe) | 쓰는 곳 | 라이선스 |", [[f"`{m}`", use, lic] for m, use, lic in NOT_SHIPPED_MODELS]),
            ""]

    out += ["## 사용자 키로 부르는 원격 서비스", "",
            "이 저장소는 아래 서비스의 코드, 소리, 모델을 포함하거나 배포하지 않습니다. 사용자가 자기 키를 연결했을 때만 "
            "부르고, 이용 조건은 그 서비스와 사용자 사이의 약관을 따릅니다.", "",
            *md_table("| 서비스 | 쓰는 곳 | 공식 문서 | 조건 |", [list(r) for r in REMOTE_SERVICES]), ""]

    rows = []
    for kind, pattern, extra, why in LICENSE_EXCEPTIONS:
        hits = [(n, v, lic) for k, n, v, lic in deps if k == kind and fnmatch.fnmatchcase(n, pattern)
                and lic != UNKNOWN and not license_ok(lic) and license_ok(lic, extra)]
        if hits:
            used = sorted({x for _, _, lic in hits for x in extra if x in re.split(r"[\s()]+", lic)})
            rows.append([", ".join(f"`{n}` {v}" for n, v, _ in hits), ", ".join(used), why])
    out += ["## 허용 목록 밖", "",
            *(md_table("| 패키지 | 허용 목록 밖 라이선스 | 받아들인 이유 |", rows) if rows else ["없습니다."])]
    return "\n".join(out) + "\n", missing, deps, unsourced

def license_problems(deps: list[tuple]) -> list[str]:
    problems = []
    for kind, name, version, lic in deps:
        if lic != UNKNOWN and not license_ok(lic, license_exception(kind, name)[0]):
            problems.append(f"{kind} {name} {version}: {lic} is outside the allowed licenses; "
                            "drop the package or add a reviewed LICENSE_EXCEPTIONS entry in fishcut_tools.py")
    return problems

def notices_problems(root: Path = ROOT) -> list[str]:
    """Whether THIRD_PARTY_NOTICES.md matches the tree, with no network: the notice is rebuilt from its own
    license column and compared, so a new package, a changed lock or a new library file all show up."""
    path = root / NOTICES
    if not path.is_file():
        return [f"{NOTICES} is missing; run ./fishcut licenses"]
    text = path.read_text(encoding="utf-8")
    want, missing, deps, unsourced = notices_text(root, notice_cache(text))
    problems = [f"{f}: no known source; add it to ASSET_SOURCES in fishcut_tools.py "
                "(logos: packages/core/library/logos/source.json; this repository's own files: LIBRARY_OWN)" for f in unsourced]
    if missing:
        names = ", ".join(f"{k} {n}" for k, n, _ in missing[:5])
        problems.append(f"{NOTICES} has no license for {len(missing)} packages ({names}); run ./fishcut licenses")
    elif want != text:
        diff = [line for line in difflib.unified_diff(text.splitlines(), want.splitlines(), lineterm="", n=0)
                if line[:1] in "+-" and line[:3] not in ("+++", "---")]
        problems.append(f"{NOTICES} is stale ({diff[0][:100] if diff else 'whitespace'}); run ./fishcut licenses")
    return problems + license_problems(deps)

def npm_license(name: str, version: str) -> str | None:
    url = f"https://registry.npmjs.org/{urllib.parse.quote(name, safe='@')}/{urllib.parse.quote(version)}"
    with urllib.request.urlopen(url, timeout=30) as r:
        meta = json.load(r)
    lic = meta.get("license") or meta.get("licenses")
    if isinstance(lic, dict):
        lic = lic.get("type")
    if isinstance(lic, list):  # the old form: [{"type": "MIT"}, {"type": "Apache-2.0"}]
        lic = " OR ".join(x.get("type", "") if isinstance(x, dict) else str(x) for x in lic)
    return lic or None

def version_key(version: str) -> tuple:
    """Order of the final releases pypi_license compares, without the packaging library: the release numbers
    (1.10 after 1.9, 1.0 equal to 1), then .postN."""
    m = re.match(r"(\d+(?:\.\d+)*)(?:\.?post(\d+))?", version)
    nums = [int(x) for x in m.group(1).split(".")] if m else [0]
    while len(nums) > 1 and nums[-1] == 0:
        nums.pop()
    return tuple(nums), int(m.group(2) or 0) if m else 0

def pypi_license(name: str, pin: str | None) -> tuple[str, str] | None:
    """(version, SPDX license) of the release uv would pick under the PIN date, or of the pinned version. uv takes the
    highest version among the releases uploaded before the date, which is not always the last one uploaded (a fix
    for an old line can come after a new major)."""
    version = pin
    if version is None:
        with urllib.request.urlopen(f"https://pypi.org/pypi/{name}/json", timeout=60) as r:
            releases = json.load(r)["releases"]
        uploaded = {v: min(f["upload_time_iso_8601"] for f in fs) for v, fs in releases.items()
                    if fs and not all(f.get("yanked") for f in fs) and not re.search(r"\d(a|b|rc)\d*$|dev", v)}
        version = max((v for v, t in uploaded.items() if t < PIN), key=version_key, default=None)
        if version is None:
            return None
    with urllib.request.urlopen(f"https://pypi.org/pypi/{name}/{version}/json", timeout=60) as r:
        info = json.load(r)["info"]
    lic = info.get("license_expression") or PYPI_LICENSE_TEXT.get((info.get("license") or "").strip())
    lic = lic or classifier_license(info.get("classifiers", []))
    return (version, lic) if lic else None

def classifier_license(classifiers: list[str]) -> str | None:
    """The SPDX id the trove classifiers name, or None unless every license classifier maps to that one id: a
    package that lists MIT next to GPLv3 is not MIT. The bare 'License :: OSI Approved' names no license."""
    named = {PYPI_CLASSIFIERS.get(c) for c in classifiers
             if c.startswith("License ::") and c != "License :: OSI Approved"}
    return named.pop() if len(named) == 1 and None not in named else None

def cmd_licenses(a: argparse.Namespace) -> int:
    path = ROOT / NOTICES
    old = path.read_text(encoding="utf-8") if path.is_file() else ""
    known = notice_cache(old)
    cache = {} if a.refresh else dict(known)
    text, missing, deps, unsourced = notices_text(ROOT, cache)
    failed = []
    if missing:
        print(f"asking npm and PyPI for {len(missing)} licenses", flush=True)

        def lookup(key: tuple) -> tuple[tuple, object]:
            cache_key = key if key[0] == "npm" else key[:2]
            try:
                return cache_key, npm_license(key[1], key[2]) if key[0] == "npm" else pypi_license(key[1], key[2])
            except (OSError, ValueError, KeyError) as e:
                print(f"  {key[0]} {key[1]}: {e}", file=sys.stderr)
                return cache_key, None

        with ThreadPoolExecutor(8) as pool:
            found = dict(pool.map(lookup, missing))
        # A failed lookup or a registry without a license keeps what the notice had, a hand-filled row included.
        cache |= {k: v or known[k] for k, v in found.items() if v or k in known}
        failed = [k for k, v in found.items() if not v]
        text, missing, deps, unsourced = notices_text(ROOT, cache)
    path.write_text(text, encoding="utf-8")
    npm, py = sum(d[0] == "npm" for d in deps), sum(d[0] == "pypi" for d in deps)
    print(f"{NOTICES} {'unchanged' if text == old else 'written'}: {npm} npm and {py} Python packages")
    if failed:  # an unchanged notice after failed lookups confirms nothing
        kept = sum(k in known for k in failed)
        print(f"  {len(failed)} of {len(found)} lookups failed or found no license; "
              f"{kept} kept the notice's earlier value")
    problems = [f"{f}: no known source" for f in unsourced] + license_problems(deps)
    problems += [f"{k} {n}: license not found; check the package and fill in its row" for k, n, _ in missing]
    for p in problems:
        print(f"  {p}")
    return 1 if problems or failed else 0

FORBIDDEN = ["/Users/", "~/.agents", "agents-env", "aside-browser", ".shorts/", "skills/shared/",  # forbidden-list
             # folders, skills and tools only the maintainer has: say what to do, not which of them does it (#1399)
             "~/Dev/", "Dev/1-project", "Dev/2-area", "Dev/3-tool",  # forbidden-list
             "html-explainer", "agent-team", "herdr", "session-history", "camoufox",  # forbidden-list
             "apple-stt", "aside guide"]  # forbidden-list

# What a person follows to make a video. The sound index is not in the public export, so an id of it points at nothing
# there: these name a sound by its name (audio-mix.md). Data the code looks up (frames, starters) keeps its ids.
SOUND_GUIDES = (".agents/skills/", "packages/core/templates/guides/", "packages/core/templates/styles/")
SOUND_ID = re.compile(r"\b(?:sfx|bgm)_\d{3}\b")

SKIP_TREES = ("research/", "projects/")
# the goal's own scaffold: dated records that the result PR drops
GOAL_RECORDS = ("GOAL.md", "progress.tsv")

ALLOWED = [  # (file, text on the line) where a forbidden word belongs
    ("scripts/tools/fishcut_tools.py", "forbidden-list"),  # this check
    ("apps/cli/README.md", "`~/.agents/skills`"),  # forbidden-list: the skill folder external agents share (#2591)
    # a transcript must not claim a tool that did not make it
    ("packages/core/providers/reference/python/tests/test_analyze_ref.py", "not in transcript"),
]


# Maintainer-only build/relay operations are not application runtime dependencies.
# Like ALLOWED, each exception names a file and line context; unlike a whole-line
# exemption, it permits only this tool name, so personal paths remain findings.
OPERATION_TOOL = "agents-env"  # forbidden-list
OPERATION_ALLOWED = [
    ("apps/auth-relay/test/deploy.test.ts", f'"{OPERATION_TOOL}",'),  # isolated command stub
    ("apps/desktop/README.md", "`built-in-apps.json`(#1120"),
    ("docs/private/decisions/2026-11.md", "- Cloudflare 인증은 사용자가"),
    ("docs/private/auth-relay.md", "- 차단 목록(단어장"),
    ("docs/private/auth-relay.md", "- 주간 사용량 요약:"),
    ("docs/private/auth-relay.md", "사용자의 Cloudflare 계정과"),
    ("docs/private/auth-relay.md", "- Cloudflare 인증은 사용자가"),
    ("docs/private/auth-relay.md", "- 중계 서버의 값은"),
    ("docs/private/auth-relay.md", "- 두 범위가 다 필요한 명령은"),
    ("docs/private/auth-relay.md", "bash apps/auth-relay/scripts/deploy.sh check"),
    ("docs/private/auth-relay.md", "3. Cloudflare 쪽 주소당 제한:"),
    ("apps/auth-relay/scripts/cloudflare.ts", "// (CLOUDFLARE_EMAIL and CLOUDFLARE_API_KEY,"),
    ("apps/auth-relay/scripts/cloudflare.ts", "export const MISSING ="),
    ("apps/auth-relay/scripts/deploy.sh", "#   - the Cloudflare account key"),
    ("apps/auth-relay/scripts/deploy.sh", "never written here): META_APP_ID"),
    ("apps/auth-relay/scripts/deploy.sh", "wrangler() {"),
    ("apps/auth-relay/scripts/deploy.sh", "global=$("),
    ("apps/auth-relay/scripts/deploy.sh", "local_names=$("),
    ("apps/auth-relay/scripts/deploy.sh", 'if grep -qx "$n"'),
    ("apps/auth-relay/scripts/deploy.sh", '(cd "$ENV_DIR" &&'),
    ("apps/auth-relay/scripts/usage.ts", "CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/usage.ts"),
    ("apps/auth-relay/scripts/usage.ts", "FISHCUT_RELAY_STATE_KEY -- bun <worktree>/apps/auth-relay/scripts/usage.ts"),
    ("apps/auth-relay/scripts/usage.ts", 'out: "FISHCUT_RELAY_STATE_KEY is missing'),
    ("apps/auth-relay/scripts/waf.ts", "CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/waf.ts"),
    ("apps/auth-relay/scripts/wrangler.ts", "CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/wrangler.ts"),
]

def forbidden_problems() -> list[str]:
    problems = []
    for f in repo_files():
        if re.search(r"(^|/)prompts/[^/]+\.json(?:\.tmp)?$", f) or f in GOAL_RECORDS or f.startswith("goal-evidence/"):
            continue
        p = ROOT / f
        if p.is_symlink() or not p.is_file():
            continue
        data = p.read_bytes()
        if b"\0" in data[:8192]:
            continue
        for n, line in enumerate(data.decode("utf-8", "replace").splitlines(), 1):
            hits = [w for w in FORBIDDEN if w in line and not (
                w == OPERATION_TOOL and any(f == path and text in line for path, text in OPERATION_ALLOWED)
            )]
            if f.startswith(SOUND_GUIDES):
                hits += SOUND_ID.findall(line)
            if hits and not any(f == path and text in line for path, text in ALLOWED):
                problems.append(f"{f}:{n}: {', '.join(hits)}")
    return problems

# What stays in this repository: the originals behind public documents, and analysis notes (#2568).
PRIVATE_DOCS = "docs/private/"

DOC_RECORDS = ("prompts/", "goal-evidence/", "GOAL.md", "docs/decisions.md", "docs/decisions/", PRIVATE_DOCS)

DOC_LINK = re.compile(r"!?\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\)")

DOC_CODE = re.compile(r"`([^`\n]+)`")

DOC_PATH = re.compile(r"(?:packages|engines|templates|library|\.agents)/[\w@./-]+")

DOC_ABSENT = re.compile(r"(?:^|/)(?:dist|\.run|node_modules|refs)(?:/|$)|^packages/core/library/(?:audio|logos)(?:/|$)")

DOC_OLD_LAYOUT = re.compile(r"library/formats/|\.agents/skills/shorts-quality-pipeline/|templates/(?:<engine>|ffmpeg|hyperframes)/"
                            r"|(?:^|[\s(])editor/|engines/common/docs/production|docs/production/(?:WORKFLOW\.md|references)|engines/manim|tools/architecture")

DOC_ALLOWED: list[tuple[str, str]] = []  # (file, text on the line) where an old layout is named on purpose

DOC_FENCE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
DOC_SHELL = {"sh", "bash", "zsh", "shell", "console"}
DOC_SCRIPT = re.compile(
    r"^\s*(?:\$\s+)?(?:bun(?: run)?|node|bash|sh|python3?|uv run(?: --script)?)\s+"
    r"(?:\./)?((?:apps|packages|plugins|scripts)/[\w./-]+\.(?:[cm]?[jt]sx?|py|sh))(?=\s|$)"
)


def doc_lines(path: Path):
    """Yield prose (None) and fenced examples. Check shell paths only while the example stays at the root."""
    fence, language = "", None
    for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        mark = DOC_FENCE.match(line)
        if mark and not fence:
            fence = mark[1]
            language = mark[2].strip().split(maxsplit=1)[0].lower() if mark[2].strip() else ""
        elif mark and mark[1].startswith(fence) and not mark[2].strip():
            fence, language = "", None
        else:
            if language in DOC_SHELL and re.match(r"^\s*(?:\$\s+)?(?:cd|pushd|popd)(?:\s|$)", line):
                language = ""  # The remaining paths in this example have a different or unknown base.
            yield n, line, language


class DocAnchors(HTMLParser):
    """Collect rendered heading text and explicit anchors. HTMLParser omits comments and decodes entities."""
    heading_tags = {"h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self):
        super().__init__()
        self.explicit: set[str] = set()
        self.headings: set[str] = set()
        self.title: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        self.explicit.update(value for name, value in attrs
                             if value and (name == "id" or (tag == "a" and name == "name")))
        if tag in self.heading_tags:
            self.title = []

    def handle_data(self, data):
        if self.title is not None:
            self.title.append(data)

    def handle_endtag(self, tag):
        if self.title is None or tag not in self.heading_tags:
            return
        slug = re.sub(r"[^\w -]", "", "".join(self.title).lower()).replace(" ", "-")
        key, suffix = slug, 0
        while key in self.headings:
            suffix += 1
            key = f"{slug}-{suffix}"
        self.headings.add(key)
        self.title = None


def doc_anchors(path: Path) -> set[str]:
    # Use the repository's existing Bun Markdown parser. Its built-in heading IDs drop Korean,
    # so derive GitHub fragments from the rendered characters, including text inside code spans.
    render = "process.stdout.write(Bun.markdown.html(await Bun.file(process.argv[1]).text()))"
    parser = DocAnchors()
    parser.feed(run_out(["bun", "-e", render, str(path.resolve())]).decode("utf-8"))
    parser.close()
    return parser.explicit | parser.headings


def doc_link_problems(root: Path = ROOT, files: list[str] | None = None) -> list[str]:
    """Check local links, Markdown fragments, code paths and literal script invocations in shell examples."""
    files = repo_files(root) if files is None else files
    known = set(files)
    for f in files:
        known.update(str(d) for d in Path(f).parents)
    anchors: dict[str, set[str]] = {}
    problems = []
    for f in files:
        if not f.endswith(".md") or f.startswith(DOC_RECORDS) or (root / f).is_symlink() or not (root / f).is_file():
            continue
        for n, line, language in doc_lines(root / f):
            if language is not None:
                if language in DOC_SHELL:
                    script = DOC_SCRIPT.match(line)
                    if script and script[1] not in known and not DOC_ABSENT.search(script[1]):
                        problems.append(f"{f}:{n}: no such script {script[1]}")
                continue
            for m in DOC_LINK.finditer(DOC_CODE.sub("", line)):
                target, _, fragment = m.group(1).partition("#")
                target = urllib.parse.unquote(target.split("?", 1)[0])
                if re.match(r"[A-Za-z][A-Za-z0-9+.-]*:|//", target):
                    continue
                path = os.path.normpath(os.path.join(os.path.dirname(f), target)) if target else f
                if target.startswith("/"):
                    path = os.path.normpath(target.lstrip("/"))
                if path.startswith(SKIP_TREES) or DOC_ABSENT.search(path) or path == ".":
                    continue
                if path not in known:
                    problems.append(f"{f}:{n}: broken link {m.group(1)}")
                elif fragment and path.endswith(".md") and not (root / path).is_symlink() and (root / path).is_file():
                    if path not in anchors:
                        anchors[path] = doc_anchors(root / path)
                    if urllib.parse.unquote(fragment) not in anchors[path]:
                        problems.append(f"{f}:{n}: no such anchor {m.group(1)}")
            for m in DOC_CODE.finditer(line):
                code = m.group(1)
                if DOC_OLD_LAYOUT.search(code):
                    if not any(f == path and text in line for path, text in DOC_ALLOWED):
                        problems.append(f"{f}:{n}: old layout `{code}`")
                elif (DOC_PATH.fullmatch(code) and not DOC_ABSENT.search(code) and f != POLICY  # the policy names what the export leaves out
                        and code.rstrip("/") not in known):
                    problems.append(f"{f}:{n}: no such path `{code}`")
    return problems

DOC_MAP = "docs/document-map.md"

# A line that names a file the public export leaves out says so with one of these words (#1136).
OMIT_MARKS = ("공개본", "공개 export")

def omitted_on_line(line: str) -> bool:
    return any(w in line for w in OMIT_MARKS)

# The map skips records, user work, symlinks, and generated or quoted text in template references.
DOC_MAP_EXEMPT = re.compile(r"templates/guides/styles/[^/]+/refs/|(?:^|/)node_modules/|(?:^|/)vendor/|(?:^|/)fixtures/")


def doc_map_problems(root: Path = ROOT, files: list[str] | None = None) -> list[str]:
    """Every Markdown file is in docs/document-map.md: by its path, or by a path with <placeholder> parts (one name
    each) that names it. A document nobody listed has no owner and nothing checks it (#992)."""
    files = repo_files(root, untracked=False) if files is None else files
    map_file = root / DOC_MAP
    if not map_file.is_file():
        return [f"{DOC_MAP}: no document map"]
    text = map_file.read_text(encoding="utf-8")
    listed = set(re.findall(r"`([^`\n]+\.md)`", text)) | set(re.findall(r"\]\(([^)\s#]+\.md)", text))
    patterns = [re.compile(re.sub(r"<[^>]+>", "[^/]+", re.escape(x)) + r"\Z") for x in listed if "<" in x]
    present = set(files)
    problems = []
    for n, line in enumerate(text.splitlines(), 1):  # a listed path with no file: a typo, or a document that left
        for x in dict.fromkeys(re.findall(r"`([^`\n]+\.md)`", line) + re.findall(r"\]\(([^)\s#]+\.md)", line)):
            if "/" in x and not re.search(r"[<*]", x) and x not in present and not x.startswith(SKIP_TREES) \
                    and not DOC_MAP_EXEMPT.search(x) and not omitted_on_line(line):
                problems.append(f"{DOC_MAP}:{n}: lists {x}, which is not in the repository")
    for f in files:
        if (not f.endswith(".md") or f.startswith(SKIP_TREES) or f.startswith(DOC_RECORDS) or f == "progress.tsv"
                or DOC_MAP_EXEMPT.search(f) or (root / f).is_symlink() or not (root / f).is_file()):
            continue
        if f in listed or any(p.match(f) for p in patterns) or f in text:
            continue
        problems.append(f"{f}: not in {DOC_MAP}")
    return problems


DECISION_LOGS = ("docs/decisions.md", "docs/decisions/")

# The logs go public and hold decisions with their reasons. What a person said word for word, and how the work went,
# stay in the issue or the pull request (#2508).
DECISION_RECORDS = (
    ("a quotation", re.compile(r'["\u201c\u201d]')),
    ("a quoted request", re.compile(r"사용자 (?:결정|요청|지시|원문|말)\s*\(|원문\s*[:)]")),
    ("a work record", re.compile(r"\bgoal [\w-]+ 행 \d+|\b\d[\d,]* (?:pass|passed|skip|skipped)\b")),
)


def decision_log_problems(root: Path = ROOT, files: list[str] | None = None) -> list[str]:
    """Lines of the decision logs that carry someone's words or a work record instead of the decision."""
    files = repo_files(root) if files is None else files
    problems = []
    for f in files:
        if not f.endswith(".md") or not f.startswith(DECISION_LOGS) or (root / f).is_symlink() or not (root / f).is_file():
            continue
        for n, line, language in doc_lines(root / f):
            if language is None:
                prose = DOC_CODE.sub("", line)
                problems += [f"{f}:{n}: {what}; write the decision and its reason, and leave this in the issue"
                             for what, pattern in DECISION_RECORDS if pattern.search(prose)]
    return problems


POLICY = "PUBLIC_EXPORT.md"

EXPORT_REF = re.compile(r"[\w@.-]+(?:/[\w@.*-]+)+")

def export_reference_problems(root: Path = ROOT, files: list[str] | None = None) -> list[str]:
    """Retained Markdown that names a file PUBLIC_EXPORT.md leaves out, in a link or inline code, without saying on
    that line that the public export lacks it (#1136). It matches the paths against the policy's rules, not against
    the files on disk, so the checkout (which has the file) and the export (which has not) get the same answer.
    A folder is not a file: a name ending in '/' is left alone. Not read: the policy itself, which lists what it
    omits, NOTICES, which the export rewrites without the files it leaves out, and the paths in SKIP_TREES, local
    folders git never tracks (doc_link_problems leaves those links alone too)."""
    policy = root / POLICY
    if not policy.is_file():
        return []
    rules = [rx for _, _, rx in export_rules(policy.read_text(encoding="utf-8"))]
    left_out = lambda path: any(rx.match(path) for rx in rules)  # noqa: E731
    files = repo_files(root, untracked=False) if files is None else files
    problems = []
    for f in files:
        if (not f.endswith(".md") or f in (POLICY, NOTICES) or left_out(f) or (root / f).is_symlink()
                or not (root / f).is_file()):
            continue
        fenced = False
        for n, line in enumerate((root / f).read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if line.lstrip().startswith(("```", "~~~")):
                fenced = not fenced
                continue
            if fenced or omitted_on_line(line):
                continue
            refs = [urllib.parse.unquote(re.split(r"[#?]", m.group(1))[0]) for m in DOC_LINK.finditer(DOC_CODE.sub("", line))]
            refs = [os.path.normpath(r[1:] if r.startswith("/") else os.path.join(os.path.dirname(f), r))
                    for r in refs if r and not re.match(r"[A-Za-z][A-Za-z0-9+.-]*:", r)]
            refs += [m.group(1) for m in DOC_CODE.finditer(line) if EXPORT_REF.fullmatch(m.group(1))]
            for ref in dict.fromkeys(refs):
                if left_out(ref) and not ref.startswith(SKIP_TREES):
                    problems.append(f"{f}:{n}: names {ref}, which the public export leaves out, with no word on the line saying so")
    return problems

TABLE_SEPARATOR = re.compile(r"\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?")

MUST_LEAVE_OUT = (*(f"{tree}a.md" for tree in (*SKIP_TREES, PRIVATE_DOCS)), "prompts/a.json", "packages/a/prompts/a.json")

LARGE_FILE = 5_000_000

# These upstream author lists carry their contributors' public attribution addresses.
# Verified byte for byte against the source tarballs pinned in packages/core/ffmpeg/pin.json.
UPSTREAM_AUTHOR_LISTS = {
    "packages/core/ffmpeg/licenses/libvpx/AUTHORS": "8a98b560e5314713550e6d3ba2d8acf3ef54dfc870fc448bef08a7c57648a0bd",
    "packages/core/ffmpeg/licenses/opus/AUTHORS": "f9fd849e652219ce98e008303370b352d37663d0ffb27b8dc514ad93c9c7438b",
}

# The address people write to about their data. The app has to show it and the site's privacy policy publishes it (#646),
# so this file, and no other, may hold exactly this address (SHA-256). Another address, or this one elsewhere, is a finding.
PUBLISHED_CONTACTS = {
    "apps/web/src/shared/lib/legal.ts": "a01fbbce59807b51cd18f8d62f369ddc47d55e4658d6aa82674bc77e20f18cf6",
}

# This and the key name below start only where a run of their characters starts. From every character of it, one long
# line (embedded data) takes time that grows with the square of its length: ten minutes for a million characters.
EMAIL = re.compile(r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")

# `logo@2x.png` is a picture for a dense screen; no top-level domain is called png, jpg, webp, gif or svg.
SCALED_PICTURE = re.compile(r"[^@]+@[1-9]x\.(?:png|jpe?g|webp|gif|svg)", re.I)

RESERVED_EMAIL = re.compile(r"@(?:[A-Za-z0-9-]+\.)*(?:example(?:\.com|\.net|\.org)?|test|invalid|localhost)$", re.I)

# The exact forms of the tests' placeholder secrets (packages/core/publishing/test/fake-platform-server.ts and the
# sequential sample): the whole value must have the form, so a word inside a real-looking value exempts nothing.
FAKE_SECRET = re.compile(r"(?:(?:[a-z0-9]+-)+CANARY-[0-9]{4}|igusertokenCANARY[0-9]+|(?:0123456789abcdef)+)")

KEY_LIKE = [  # (kind, pattern). A hit prints its file, line and kind only, never the string.
    ("OpenAI or Anthropic key", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}")),
    ("GitHub token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})")),
    ("Hugging Face token", re.compile(r"\bhf_[A-Za-z0-9]{30,}")),
    ("Slack token", re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}")),
    ("AWS access key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("bearer token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]{20,}")),
    ("value set for a key name", re.compile(r"(?i)(?<![\w-])[\w-]*(?:api[-_]?key|secret|token(?!i[sz])|password)[\w-]*['\"]?\s*[:=]\s*"
                                            r"['\"]?(?=[A-Za-z/+_.-]*[0-9])(?P<val>[A-Za-z0-9/+_.-]{20,})")),  # X-API-KEY: ..., api_key = "..."; a real key has a digit
]

# Somebody's account, channel, profile, post or video on the sites Fishcut takes references and media from (#2507,
# #2611). Each group holds the part that says whose. YouTube and Instagram ids have a known length, so a shorter word in a
# test is none. A number (a TikTok video, a stock photo) looks the same made up or real, so the check cannot see it.
OWN_PAGES = r"(?:about|accounts|api|developer|direct|embed|explore|hashtag|home|i|intent|legal|oauth|privacy|search|settings|share|tos|web)"
ACCOUNT_ADDRESS = re.compile(rf"""(?<![A-Za-z0-9-])(?:
    (?:vm|vt)\.tiktok\.com/([\w.]+) | tiktok\.com/(?:@|t/)([\w.]+)
  | youtube\.com/(?:@|c/|user/)([\w.-]+) | youtube\.com/channel/UC([\w-]{{22}})(?![\w-])
  | (?:youtube(?:-nocookie)?\.com/(?:(?:shorts|live|embed|v)/|watch\?(?:[^\s"'#]*&)?v=)|youtu\.be/|ytimg\.com/vi(?:_webp)?/)
    ([\w-]{{11}})(?![\w-])
  | instagram\.com/(?:p|reels?|tv)/([\w-]{{10,}})
  | (?<!\.)(?:www\.)?instagram\.com/(?:stories/)?(?!(?:p|reels?|tv|stories|{OWN_PAGES})(?![\w.]))([\w.]+)
  | (?<!\.)(?:www\.|mobile\.)?(?:x|twitter)\.com/(?!{OWN_PAGES}(?!\w))(\w+)
  | threads\.(?:com|net)/@([\w.]+) | reddit\.com/(?:u(?:ser)?/|r/\w+/comments/)([\w-]+) | linkedin\.com/(?:in|posts)/([\w%-]+)
  | freesound\.org/people/([\w.%-]+) | (?:pexels|unsplash)\.com/@([\w.-]+) | pixabay\.com/users/([\w.-]+?)(?:-\d+)?(?![\w.-])
  | wiki[mp]edia\.org/(?:wiki/|w/index\.php\?title=)User(?:_talk)?:([^\s"'&?/<>\\]+)
)""", re.I | re.X | re.A)
ADDRESS_ENDS = (".com/", ".org/", ".net/", ".be/")  # one of them is in every address above; most lines have none
MADE_UP_NAME = re.compile(r"author|sample|someone|(?:example|fake|filler|fixture|synth)[\w.%-]*", re.I | re.A)

def made_up(name: str) -> bool:
    """Whether an account name or a post id is one that tests and examples may use: a word above, or, any digits at its
    end aside, one character repeated or a run of the alphabet."""
    name = name.rstrip(".").lower()
    letters = re.sub(r"[\d_-]+$", "", name)
    return bool(MADE_UP_NAME.fullmatch(name)) or len(set(letters)) < 2 or (len(letters) > 2 and letters in "abcdefghijklmnopqrstuvwxyz")

def names_somebody(line: str) -> bool:
    """Whether the line has the address of an account or a post that is not made up."""
    return any(end in line.lower() for end in ADDRESS_ENDS) and any(not made_up(m[m.lastindex]) for m in ACCOUNT_ADDRESS.finditer(line))

# An address in the private development repository. No reader of the public copy can open it, so an issue or a pull request
# there is written as its number alone (#2496). The bare name passes: addons.json and CONTRIBUTING.md need it.
PRIVATE_REPOSITORY = re.compile(r"github\.com[/:]NomaDamas/fishcut-dev(?![\w-])", re.I)

def path_regex(pattern: str) -> str:
    """A PUBLIC_EXPORT.md path as a regex over paths from the repository root: 'dir/' is that folder and all
    below it, '*' part of one name, '**/' any number of folders (none included), '**' anything."""
    out = "".join({"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*"}.get(t) or re.escape(t)
                  for t in re.split(r"(\*\*/|\*\*|\*)", pattern))
    return out + (".*" if pattern.endswith("/") else "") + r"\Z"

def table_cells(line: str) -> list[str]:
    """Cells of a Markdown table row, outer pipes optional; an escaped pipe stays in its cell."""
    body = line.strip().removeprefix("|")
    body = body[:-1] if body.endswith("|") and not body.endswith("\\|") else body
    return [c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", body)]

def table_separator(line: str) -> bool:
    return "|" in line and bool(TABLE_SEPARATOR.fullmatch(line.strip()))

def export_rules(text: str) -> list[tuple[str, str, re.Pattern]]:
    """(path, reason, regex) of each body row of the table in PUBLIC_EXPORT.md, in order. A row is any line that
    starts with '|' or follows the separator before a blank line. One that does not read as one backticked path and
    a reason stops the export, so a typo cannot drop a rule without a word."""
    rules, lines, in_table = [], text.splitlines(), False
    for n, line in enumerate(lines, 1):
        if table_separator(line) or not line.strip():
            in_table = table_separator(line)
            continue
        if not (in_table or line.lstrip().startswith("|")):
            continue
        if n < len(lines) and table_separator(lines[n]):
            continue  # the header row, right above the separator
        cells = table_cells(line)
        m = re.fullmatch(r"`([^`]+)`", cells[0]) if len(cells) == 2 and cells[1] else None
        if not m:
            die(f"{POLICY}:{n}: a rule is one row | `path` | reason |, one path and a reason: {line.strip()}")
        rules.append((m.group(1), cells[1], re.compile(path_regex(m.group(1)))))
    return rules

def validated_export_rules(text: str) -> list[tuple[str, str, re.Pattern]]:
    rules = export_rules(text)
    for probe in MUST_LEAVE_OUT:
        if not any(rx.match(probe) for _, _, rx in rules):
            die(f"{POLICY} has no rule that leaves out {probe}; research/, projects/, docs/private/ and prompt logs never go public")
    return rules

def head_files(root: Path | None = None) -> list[tuple[str, str, str, int]]:
    """(path, mode, blob id, size) of every file in HEAD."""
    files = []
    for entry in run_out(["git", "-C", str(root or ROOT), "ls-tree", "-r", "-l", "-z", "HEAD"]).decode().split("\0"):
        if entry:
            meta, path = entry.split("\t", 1)
            mode, kind, blob, size = meta.split()
            if kind != "blob":
                die(f"HEAD has a {kind} at {path}; export-public copies files only")
            files.append((path, mode, blob, int(size)))
    return files

def export_plan(rules: list[tuple], files: list[tuple]) -> tuple[list[tuple], dict[str, list[tuple]]]:
    """(files to copy, rule path -> files it leaves out). The first rule a path matches takes it."""
    keep, out = [], {path: [] for path, _, _ in rules}
    for f in files:
        hit = next((path for path, _, rx in rules if rx.match(f[0])), None)
        (out[hit] if hit else keep).append(f)
    return keep, out

def export_target(dest: Path, path: str) -> Path:
    """Where a HEAD path goes under dest, its folder made. Stops on a path that would leave dest or reach its .git
    ('..', an absolute path, a link on the way; on macOS names that differ only in case are one name) and on a name
    another path already took."""
    if path.startswith("/") or any(p in ("", ".", "..") or p.lower() == ".git" for p in path.split("/")):
        die(f"HEAD has a path export-public does not write: {path}")
    target = dest / path
    if not target.parent.resolve().is_relative_to(dest.resolve()):
        die(f"{path} would be written outside {dest} through a link; stopped")
    if target.exists() or target.is_symlink():
        die(f"{path} names a file already written (paths that differ only in case are one file here); stopped")
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        die(f"cannot make the folder for {path}: {e}")
    return target

def write_blobs(dest: Path, files: list[tuple]) -> None:
    """Write each file's HEAD content under dest, keeping executables and symlinks. The links come last, so no file
    is written through one."""
    batch = subprocess.run(["git", "-C", str(ROOT), "cat-file", "--batch"], capture_output=True, check=True,
                           input="".join(f"{blob}\n" for _, _, blob, _ in files).encode()).stdout
    pos, links = 0, []
    for path, mode, blob, size in files:
        eol = batch.index(b"\n", pos)
        if batch[pos:eol].split()[0].decode() != blob:
            die(f"git cat-file returned something else for {path}")
        data, pos = batch[eol + 1:eol + 1 + size], eol + 2 + size
        if mode == "120000":
            links.append((path, os.fsdecode(data)))
            continue
        target = export_target(dest, path)
        target.write_bytes(data)
        target.chmod(0o755 if mode == "100755" else 0o644)
    for path, link in links:
        export_target(dest, path).symlink_to(link)

def export_findings(root: Path, files: list[tuple]) -> dict[str, list[str]]:
    """What to look at in the export before publishing it."""
    found = {"personal paths": [], "email addresses": [], "key-like strings": [], "people's accounts and posts": [],
             "links to the private repository": [], f"files over {LARGE_FILE // 1_000_000} MB": []}
    for path, mode, _, size in files:
        if size > LARGE_FILE:
            found[f"files over {LARGE_FILE // 1_000_000} MB"].append(f"{path}: {size / 1e6:.1f} MB")
        if mode == "120000":
            if "/Users/" in os.readlink(root / path):  # forbidden-list
                found["personal paths"].append(f"{path} (link target)")
            continue
        data = (root / path).read_bytes()
        author_digest = UPSTREAM_AUTHOR_LISTS.get(path)
        if author_digest is None and b"\0" in data[:8192]:
            continue
        original_authors = author_digest is not None and hashlib.sha256(data).hexdigest() == author_digest
        for n, line in enumerate(data.decode("utf-8", "replace").splitlines(), 1):
            if "/Users/" in line and not any(path == f and text in line for f, text in ALLOWED):  # forbidden-list
                found["personal paths"].append(f"{path}:{n}")
            if not original_authors:
                found["email addresses"] += [f"{path}:{n}: email address" for m in EMAIL.findall(line)
                                             if not (RESERVED_EMAIL.search(m) or SCALED_PICTURE.fullmatch(m)
                                                     or hashlib.sha256(m.encode()).hexdigest() == PUBLISHED_CONTACTS.get(path))]
            # Only a value of the exact placeholder form is exempt (the value group where the pattern has one, else the
            # whole match); the key name or any other text on the line exempts nothing.
            found["key-like strings"] += [f"{path}:{n}: {kind}" for kind, rx in KEY_LIKE
                                          if any(not FAKE_SECRET.fullmatch(m.groupdict().get("val") or m.group(0))
                                                 for m in rx.finditer(line))]
            if names_somebody(line):
                found["people's accounts and posts"].append(f"{path}:{n}: address of an account or a post")
            if PRIVATE_REPOSITORY.search(line):
                found["links to the private repository"].append(f"{path}:{n}")
    return found

def export_content_problems(root: Path = ROOT) -> list[str]:
    """What export_findings would stop the export on, in the files here that PUBLIC_EXPORT.md keeps. The export runs
    only before publishing, so without this the change that adds such a value passes (#910, #1207, #2497). It reads
    the files on disk, the ones git would add included, so it answers before the commit; the export reads HEAD."""
    policy = root / POLICY
    if not policy.is_file():
        return []
    rules = [rx for _, _, rx in export_rules(policy.read_text(encoding="utf-8"))]
    files = []
    for path in repo_files(root):
        p = root / path
        if any(rx.match(path) for rx in rules):
            continue
        if p.is_symlink():
            files.append((path, "120000", "", 0))
        elif p.is_file():
            files.append((path, "100644", "", p.stat().st_size))
    return [f"{hit} [{name}]" for name, hits in export_findings(root, files).items() for hit in hits]

def inside(path: Path, root: Path) -> bool:
    """Whether path is root or below it. Each existing folder on the way up is compared by identity, so another
    spelling of the checkout (other case, through a link) still counts as the checkout."""
    return any(p.exists() and os.path.samefile(p, root) for p in (path, *path.parents))

def worktrees() -> list[Path]:
    """The main checkout and each linked worktree of this repository that is on disk."""
    out = run_out(["git", "-C", str(ROOT), "worktree", "list", "--porcelain", "-z"]).decode()
    return [p for line in out.split("\0") if line.startswith("worktree ")
            if (p := Path(line.removeprefix("worktree "))).exists()]

EXPORT_IDENTITY = ("fishcut", "noreply@fishcut.invalid")  # .invalid is reserved (RFC 2606), no one's address

def export_env() -> dict[str, str]:
    """Environment for git in the export and for its ./fishcut check: none of the caller's GIT_* variables (an absolute
    GIT_DIR, as inside a git hook, points the commit at this repository) and no global or system git config (hooks,
    templates, signing). The author and committer are EXPORT_IDENTITY, never the caller's own."""
    env = {k: v for k, v in child_env().items() if not k.startswith("GIT_")}
    env |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    name, email = EXPORT_IDENTITY
    for role in ("AUTHOR", "COMMITTER"):
        env |= {f"GIT_{role}_NAME": name, f"GIT_{role}_EMAIL": email}
    return env

def export_test(dest: Path, env: dict[str, str]) -> tuple[bool, list[str]]:
    """The export's own ./fishcut check, run from its folder."""
    res = subprocess.run([str(dest / "fishcut"), "check"], cwd=dest, capture_output=True, text=True,
                         env=env, check=False)
    return res.returncode == 0, (res.stdout + res.stderr).strip().splitlines()

def cmd_export_public(a: argparse.Namespace) -> int:
    if not (ROOT / POLICY).is_file():
        die(f"no {POLICY} at the repository root")
    rules = validated_export_rules((ROOT / POLICY).read_text(encoding="utf-8"))
    head = run_out(["git", "-C", str(ROOT), "rev-parse", "HEAD"]).decode().strip()
    keep, out = export_plan(rules, head_files())
    gone = [f for fs in out.values() for f in fs]
    print(f"HEAD {head[:7]}: leave out {len(gone)} files ({sum(f[3] for f in gone) / 1e6:.1f} MB) by {POLICY}")
    for path, fs in out.items():
        print(f"  {len(fs):5d} {sum(f[3] for f in fs) / 1e6:7.1f} MB  {path}" + ("" if fs else "  (matches nothing)"))
    groups: dict[str, list[tuple]] = {}
    for f in keep:
        groups.setdefault(f[0].split("/")[0] + ("/" if "/" in f[0] else ""), []).append(f)
    print(f"copy {len(keep)} files ({sum(f[3] for f in keep) / 1e6:.1f} MB)")
    for top, fs in sorted(groups.items()):
        print(f"  {len(fs):5d} {sum(f[3] for f in fs) / 1e6:7.1f} MB  {top}")
    dest = Path(a.dest).expanduser().resolve()
    if not a.write:
        print(f"nothing written; add --write to export into {dest}")
        return 0
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        die(f"{dest} is not an empty folder")
    for tree in (ROOT, *worktrees()):  # the main checkout included, when this is a linked worktree
        if inside(dest, tree):
            die(f"{dest} is inside {tree}, a checkout of this repository; export somewhere else")
    if run_out(["git", "-C", str(ROOT), "status", "--porcelain", "--", POLICY]).strip():
        die(f"{POLICY} differs from HEAD; commit it first so the export carries the rules it was made with")
    env = export_env()
    dest.mkdir(parents=True, exist_ok=True)
    write_blobs(dest, keep)
    git = ["git", "-C", str(dest)]
    run_out([*git, "init", "-q", "-b", "main"], env)
    run_out([*git, "add", "-A", "-f"], env)  # -f: some tracked files match .gitignore
    if (dest / NOTICES).is_file():  # it lists library files, and some of them stayed behind
        text = notices_text(dest, notice_cache((dest / NOTICES).read_text(encoding="utf-8")), [f[0] for f in keep])[0]
        (dest / NOTICES).write_text(text, encoding="utf-8")
        run_out([*git, "add", NOTICES], env)
    run_out([*git, "commit", "-q", "-m", "chore: 공개본 첫 커밋",
             "-m", f"원본 저장소의 {head}에서 ./fishcut export-public으로 만들었습니다."], env)
    commit = run_out([*git, "log", "-1", "--format=%h by %an <%ae>"], env).decode().strip()
    print(f"wrote {dest}: one commit {commit} on main, no remote")
    failed = []
    for name, hits in export_findings(dest, keep).items():
        print(f"{'FAIL' if hits else 'ok':4}  {name}" + (f": {len(hits)}" if hits else ""))
        for h in hits[:30]:
            print(f"      {h}")
        if hits:
            failed.append(name)
    ok, lines = export_test(dest, env)
    print(f"{'ok' if ok else 'FAIL':4}  ./fishcut check in the export: {lines[-1] if lines else ''}")
    for line in ([] if ok else lines[:-1]):
        print(f"      {line}")
    if not ok:
        failed.append("./fishcut check")
    print(f"{'FAIL' if failed else 'ok':4}  export: " + (
        f"{', '.join(failed)}; fix them here, then export again into an empty folder" if failed else
        f"{len(keep)} files ({sum(f[3] for f in keep) / 1e6:.1f} MB) ready to look over"))
    return 1 if failed else 0

# Same date as the exclude-newer pin of the inline scripts, so test environments resolve alike.
TEST_REQUIREMENTS = "scripts/tools/tests/requirements.txt"  # the one list of the suites' Python dependencies

SUITES = [  # (name, python arguments): the skill's, tools' and providers' own tests, each run with TEST_REQUIREMENTS
    ("fishcut skill", ["-m", "unittest", "discover", "-s", ".agents/skills/fishcut/tests", "-p", "test_fishcut.py"]),
    ("scripts/tools", ["-m", "pytest", "-q", "scripts/tools/tests"]),
    ("scripts/capcut-proof", ["-m", "pytest", "-q", "scripts/capcut-proof/tests"]),
    ("providers/visual/stage3d", ["-m", "pytest", "-q", "packages/core/providers/visual/stage3d/tests"]),
    ("providers/speech", ["-m", "pytest", "-q", "packages/core/providers/speech/python/tests"]),
    ("providers/reference", ["-m", "pytest", "-q", "packages/core/providers/reference/python/tests"]),
    ("providers/visual/hyperframes", ["-m", "pytest", "-q", "packages/core/providers/visual/hyperframes/python/tests"]),
    ("packages/core/providers/visual/manim", ["-m", "pytest", "-q", "packages/core/providers/visual/manim/tests"]),
]


def stage_start(name: str) -> float:
    """One line before a stage runs, flushed, so a log cut off by a time limit still says where it stopped."""
    print(f"start {name}", flush=True)
    return time.monotonic()


def stage_end(name: str, started: float, ok: bool, detail: str = "") -> None:
    print(f"{'ok' if ok else 'FAIL':4}  {name} ({time.monotonic() - started:.1f}s)" + (f": {detail}" if detail else ""), flush=True)


def cmd_check(a: argparse.Namespace) -> int:
    """Run the static repository checks, then the requested Python suites."""
    suites = SUITES if a.suites else []
    if a.only is not None:
        if not a.suites:
            die("--only requires --suites")
        suites = [(name, args) for name, args in SUITES if a.only and a.only in name]
        if not suites:
            die(f"no suite matches --only {a.only!r}. Available suites: {', '.join(name for name, _ in SUITES)}")
    failed: list[str] = []
    static = (
        ("forbidden words", forbidden_problems),
        ("document links", doc_link_problems),
        ("document map", doc_map_problems),
        ("decision log", decision_log_problems),
        ("export references", export_reference_problems),
        ("export contents", export_content_problems),
        ("3d modules", kit_problems),
        ("third-party notices", notices_problems),
    )
    for name, run in static:
        started = stage_start(name)
        problems = run()
        if problems:
            failed.append(name)
        stage_end(name, started, not problems, f"{len(problems)} problems" if problems else "")
        for p in problems[:30]:
            print(f"      {p}")
    for name, args in suites:
        started = stage_start(name)
        cmd = ["uv", "run", "-q", "--no-project", "--exclude-newer", PIN, "--with-requirements", TEST_REQUIREMENTS,
               "python", *args]
        res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, env=child_env(), check=False)
        lines = (res.stdout + res.stderr).strip().splitlines()
        stage_end(name, started, res.returncode == 0, lines[-1] if lines else "")
        if res.returncode:
            failed.append(name)
            for line in lines[-15:]:
                print(f"      {line}")
    print(f"{'FAIL' if failed else 'ok':4}  total: " + (", ".join(failed) if failed else "all checks passed"))
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="fishcut", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("ffmpeg", help="build the pinned ffmpeg/ffprobe from source, or bundle its source (packages/core/ffmpeg)")
    p.add_argument("action", choices=["build", "fetch", "id", "dir", "bundle"])
    p.add_argument("args", nargs="*", help="bundle: the .tar.gz to write")
    p.set_defaults(func=cmd_ffmpeg)

    p = sub.add_parser("library", help="make a shared audio pack, and the per-sound usage notes (install, link and check are "
                                       "the Fishcut CLI's: ./fishcut library install|link|check)")
    lib = p.add_subparsers(dest="library_cmd", required=True)
    q = lib.add_parser("pack", help="maintainer: create an archive and manifest from exactly the indexed audio")
    q.add_argument("dir", help="output folder for the archive and pack.json; existing outputs are preserved")
    q.add_argument("--source", required=True, help="existing audio folder containing sfx/ and bgm/")
    q.add_argument("--tag", required=True, help="private GitHub release tag to pin in pack.json")
    q.set_defaults(func=cmd_library_pack)

    q = lib.add_parser("usage", help="per-sound usage notes: what a person or agent learned about using a sound")
    use = q.add_subparsers(dest="usage_cmd", required=True)
    u = use.add_parser("show", help="print the notes of these sounds, or of every sound that has any")
    u.add_argument("ids", nargs="*", help="sound ids, such as sfx_128")
    u.add_argument("--json", action="store_true")
    u.set_defaults(func=cmd_library_usage)
    u = use.add_parser("add", help="add a note as an agent")
    u.add_argument("id")
    u.add_argument("--note", required=True, help="when to use the sound and why, in a sentence")
    u.add_argument("--start", help="where to start in the file, in seconds: 0.45 or 0.4-0.5. The note says when")
    u.add_argument("--said", help="the person's exact words when the note passes on what they decided")
    u.set_defaults(func=cmd_library_usage)
    u = use.add_parser("edit", help="change one of the agent's notes; a person's note is left as it is")
    u.add_argument("id")
    u.add_argument("--entry", type=int, required=True, help="note number from show")
    u.add_argument("--note")
    u.add_argument("--start")
    u.add_argument("--no-start", action="store_true", help="remove the note's start")
    u.set_defaults(func=cmd_library_usage)
    u = use.add_parser("remove", help="remove one of the agent's notes; a person's note is left as it is")
    u.add_argument("id")
    u.add_argument("--entry", type=int, required=True, help="note number from show")
    u.set_defaults(func=cmd_library_usage)

    p = sub.add_parser("compare", help="check that two renders match: frames, video framemd5, audio md5")
    p.add_argument("a")
    p.add_argument("b")
    p.add_argument("--psnr-min", type=float, help="accept a video difference if every frame stays above this PSNR")
    p.add_argument("--ssim-min", type=float, help="accept a video difference if every frame stays above this SSIM (0..1); all supplied limits must pass")
    p.add_argument("--json", action="store_true", help="measure only and print one JSON report: video shape, frame SSIM (mean, 5th percentile, worst frames), audio correlation, spectral distance, integrated loudness; no thresholds")
    p.set_defaults(func=cmd_compare)

    p = sub.add_parser("pii", add_help=False, help="find personal data in rendered videos and images to commit (scripts/tools/pii_scan.py with the pinned ffmpeg)")
    p.add_argument("args", nargs=argparse.REMAINDER)
    p.set_defaults(func=cmd_pii)

    p = sub.add_parser("motion", add_help=False, help="flips, long stills and spikes between the frames of a render (scripts/tools/motion_check.py with the pinned ffmpeg)")
    p.add_argument("args", nargs=argparse.REMAINDER)
    p.set_defaults(func=cmd_motion)

    p = sub.add_parser("continuity", help="check a continuity ledger on its own: named events for every state change, and every name it uses exists")
    p.add_argument("ledger", help="the ledger JSON (.agents/skills/fishcut/references/continuity-ledger.md)")
    p.add_argument("--json", action="store_true", help="print the problems as JSON")
    p.set_defaults(func=cmd_continuity)

    p = sub.add_parser("licenses", help=f"write {NOTICES} from the lock files, script headers and packages/core/library/")
    p.add_argument("--refresh", action="store_true", help="ask npm and PyPI again for every package")
    p.set_defaults(func=cmd_licenses)

    p = sub.add_parser("export-public", help=f"copy HEAD without what {POLICY} leaves out into a new repository")
    p.add_argument("dest", help="empty folder for the export (made if missing)")
    p.add_argument("--write", action="store_true", help="copy, git init and commit; without it only the plan prints")
    p.set_defaults(func=cmd_export_public)

    p = sub.add_parser("check", help="static checks of the repository files: forbidden words, document links, what the public export would stop on, 3d modules, notices")
    p.add_argument("--only", help="with --suites: run only the suites whose name contains this text")
    p.add_argument("--suites", action="store_true", help="also run the skill's, tools' and providers' own test suites (pytest; slow)")
    p.set_defaults(func=cmd_check)

    argv = sys.argv[1:]
    # `motion` hands everything to its own parser, options first included (`motion --json x.mp4`).
    a = ap.parse_args([argv[0], "--", *argv[1:]] if argv[:1] == ["motion"] else argv)
    try:
        return a.func(a)
    except ToolError as error:
        print(f"fishcut: {error}", file=sys.stderr)
        return 2
    except (json.JSONDecodeError, KeyError, IndexError, ValueError) as error:
        print(f"fishcut: could not read the command result: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
