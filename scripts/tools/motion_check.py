#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Frame-to-frame motion check of a rendered mp4 (#2299): flips, long stills and spikes. Reads only.

    ./fishcut motion <mp4> [--ss S] [--t T] [--json]

The clip is scaled to ANALYSIS_WIDTH pixels wide (270x480 for 9:16) and read as 8-bit gray. With f(i) the i-th frame of
the range (frame 0 is the first frame at or after --ss):

    d1[i] = mean |f(i+1) - f(i)|      the step from frame i to frame i+1, 0..255
    d2[i] = mean |f(i+2) - f(i)|

and three checks read only these two lists:

- flip: d1[i] > FLIP_STEP_MIN and d2[i] < FLIP_RETURN_RATIO * d1[i]. Frame i+1 jumps away and frame i+2 is back near
  frame i (a picture that goes forth and back).
- still: the longest run of steps with d1 < STILL_STEP_MAX (n steps hold the picture for n / fps seconds). It is flagged
  from STILL_FLAG_SECONDS.
- spike: d1[i] > SPIKE_RATIO * max(SPIKE_FLOOR, mean(d1[i-1], d1[i+1])). One step much larger than both its neighbours.

A finding's `frame` is the step it starts at (d1[frame]); `time_s` is ss + frame / fps in the file. For a flip the odd
frame is frame + 1; a still of `frames` steps holds the picture for frames / fps seconds, from `start_frame`.

The differences come from ffmpeg's `msad` filter (the pinned build, FISHCUT_FFMPEG), so the tool needs no numpy. A hard
cut between two shots is a spike by design: run this per cut asset, or with --ss/--t inside one cut, not on an export.

The numbers came from seven clips (2026-12-17). The tool reports values and flags and nothing else: the exit code is 0
whenever the clip was read, whatever it flags. Exit code 2 = unusable input (no such file, no video, fewer than three
frames in the range) or the pinned ffmpeg is missing.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

# --- defaults: every threshold of the tool, in one place -------------------------------------------------------------
ANALYSIS_WIDTH = 270  # pixels; the height keeps the aspect (480 for 9:16)
FLIP_STEP_MIN = 2.0  # a flip's step must change the picture by more than this (gray levels, 0..255)
FLIP_RETURN_RATIO = 0.5  # and frame i+2 must be this much closer to frame i than frame i+1 is
STILL_STEP_MAX = 0.3  # a step below this does not change the picture
STILL_FLAG_SECONDS = 0.5  # a hold this long is flagged (new in #2299: the script had no flag; 17 frames at 30 fps = 0.57 s was the case)
SPIKE_RATIO = 2.5  # a spike's step is more than this times the mean of its two neighbours
SPIKE_FLOOR = 0.5  # the neighbours' mean counts as at least this, so a near-still clip does not flag every twitch
LINES_PER_CHECK = 10  # findings printed per check in the text output (--json has all)

THRESHOLDS = {
    "analysis_width": ANALYSIS_WIDTH,
    "flip_step_min": FLIP_STEP_MIN,
    "flip_return_ratio": FLIP_RETURN_RATIO,
    "still_step_max": STILL_STEP_MAX,
    "still_flag_seconds": STILL_FLAG_SECONDS,
    "spike_ratio": SPIKE_RATIO,
    "spike_floor": SPIKE_FLOOR,
}


class ToolError(RuntimeError):
    """A user-facing failure: unusable input or a missing pinned tool."""


def tool_detail(text: str) -> str:
    """A short diagnostic from a tool's stderr, without the command's arguments or a long dump."""
    line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return line[:300]


def pinned(name: str) -> str:
    """The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH."""
    value = os.environ.get(name)
    if not value:
        raise ToolError(f"{name} is not set; run this through ./fishcut motion (it sets the pinned ffmpeg)")
    return value


def run(cmd: list[str], cwd: str | None = None) -> bytes:
    try:
        res = subprocess.run(cmd, capture_output=True, check=False, cwd=cwd, stdin=subprocess.DEVNULL)
    except FileNotFoundError as error:
        raise ToolError("the pinned ffmpeg/ffprobe is unavailable; run ./fishcut ffmpeg build") from error
    if res.returncode != 0:
        detail = tool_detail(res.stderr.decode(errors="replace"))
        raise ToolError(f"{Path(cmd[0]).name} failed while reading the video" + (f": {detail}" if detail else ""))
    return res.stdout


def frame_rate(path: Path) -> float:
    """Frames per second of the first video stream. The times in the report are index / fps, so a clip with a
    variable frame rate (a render is constant) has approximate times."""
    out = run([pinned("FISHCUT_FFPROBE"), "-v", "error", "-select_streams", "v:0", "-show_entries",
               "stream=avg_frame_rate,r_frame_rate", "-of", "json", str(path)])
    streams = json.loads(out).get("streams") or []
    if not streams:
        raise ToolError(f"{path}: no video stream")
    for key in ("avg_frame_rate", "r_frame_rate"):
        try:
            fps = Fraction(streams[0].get(key) or "0")
        except (ValueError, ZeroDivisionError):
            continue
        if fps > 0:
            return float(fps)
    raise ToolError(f"{path}: the video has no frame rate")


def measure(path: Path, ss: float | None, t: float | None) -> tuple[list[float], list[float]]:
    """d1 and d2 of the range, on gray frames ANALYSIS_WIDTH wide. ffmpeg compares the frame list with itself
    shifted by one and by two frames (`msad`, the mean absolute difference, printed as value / 255)."""
    # `setpts=N` numbers the frames 0, 1, 2... so the shifted copies pair frame k with frame k+1, k+2 by index and not by
    # time (a clip with an uneven frame rate pairs the same way); `shortest` stops at the end of the shifted copy.
    graph = (
        f"[0:v]scale={ANALYSIS_WIDTH}:-2,format=gray,setpts=N,split=4[a1][b][a2][c];"
        "[b]trim=start_frame=1,setpts=PTS-STARTPTS[b1];"
        "[c]trim=start_frame=2,setpts=PTS-STARTPTS[c2];"
        "[a1][b1]msad=shortest=1,metadata=print:file=d1.log[o1];"
        "[a2][c2]msad=shortest=1,metadata=print:file=d2.log[o2]"
    )
    cmd = [pinned("FISHCUT_FFMPEG"), "-v", "error", "-xerror", "-nostdin"]
    if ss:
        cmd += ["-ss", f"{ss:.6f}"]
    if t is not None:
        cmd += ["-t", f"{t:.6f}"]
    cmd += ["-i", str(path.resolve()), "-filter_complex", graph]
    for label in ("o1", "o2"):
        cmd += ["-map", f"[{label}]", "-fps_mode", "passthrough", "-f", "null", "-"]
    with tempfile.TemporaryDirectory() as tmp:  # the logs are named relative to it, so no path needs filter escaping
        run(cmd, cwd=tmp)
        lists = []
        for name in ("d1.log", "d2.log"):
            log = Path(tmp) / name
            text = log.read_text() if log.exists() else ""
            lists.append([float(v) * 255 for v in re.findall(r"lavfi\.msad\.msad_avg=([0-9.eE+-]+)", text)])
    return lists[0], lists[1]


def find_flips(d1: list[float], d2: list[float]) -> list[int]:
    return [i for i in range(len(d2)) if d1[i] > FLIP_STEP_MIN and d2[i] < FLIP_RETURN_RATIO * d1[i]]


def find_spikes(d1: list[float]) -> list[int]:
    return [i for i in range(1, len(d1) - 1) if d1[i] > SPIKE_RATIO * max(SPIKE_FLOOR, (d1[i - 1] + d1[i + 1]) / 2)]


def still_runs(d1: list[float]) -> list[tuple[int, int]]:
    """Every run of steps below STILL_STEP_MAX as (first step, last step)."""
    runs, start = [], None
    for i, value in enumerate(d1 + [math.inf]):  # the sentinel closes a run that reaches the end
        if value < STILL_STEP_MAX:
            start = i if start is None else start
        elif start is not None:
            runs.append((start, i - 1))
            start = None
    return runs


def analyse(d1: list[float], d2: list[float], fps: float, ss: float) -> dict:
    """The report of one range. `frame` of a finding is the step it starts at (d1[frame]); times are absolute in the
    file: ss + frame / fps."""
    def at(frame: int) -> float:
        return round(ss + frame / fps, 3)

    def hold(first: int, last: int) -> dict:
        steps = last - first + 1
        return {"frames": steps, "start_frame": first, "end_frame": last, "time_s": at(first),
                "duration_s": round(steps / fps, 3)}

    flips = [{"frame": i, "time_s": at(i), "d1": round(d1[i], 3), "d2": round(d2[i], 3)} for i in find_flips(d1, d2)]
    spikes = [{"frame": i, "time_s": at(i), "d1": round(d1[i], 3), "around": round((d1[i - 1] + d1[i + 1]) / 2, 3)}
              for i in find_spikes(d1)]
    runs = still_runs(d1)
    longest = None
    for first, last in runs:  # the first of equal runs wins, as the script's strict `>` did
        if longest is None or last - first > longest[1] - longest[0]:
            longest = (first, last)
    held = [hold(first, last) for first, last in runs if (last - first + 1) / fps >= STILL_FLAG_SECONDS]
    peak = max(range(len(d1)), key=d1.__getitem__)
    report = {
        "fps": round(fps, 3),
        "frames": len(d1) + 1,
        "range": {"ss": ss},
        "d1": {"mean": round(sum(d1) / len(d1), 3), "max": round(d1[peak], 3), "max_frame": peak},
        "flip": {"flagged": bool(flips), "count": len(flips), "items": flips},
        "still": {"flagged": bool(held), "longest": hold(*longest) if longest else None, "runs": held},
        "spike": {"flagged": bool(spikes), "count": len(spikes), "items": spikes},
        "thresholds": THRESHOLDS,
    }
    report["flags"] = [name for name in ("flip", "still", "spike") if report[name]["flagged"]]
    return report


NAMES = {"flip": "떨림", "still": "정지", "spike": "튐"}


def summary_line(name: str, report: dict) -> str:
    longest = report["still"]["longest"]
    still = f"{longest['frames']}프레임 {longest['duration_s']:.2f}초" if longest else "0프레임 0.00초"
    verdict = "확인할 것: " + ", ".join(NAMES[flag] for flag in report["flags"]) if report["flags"] else "표시 없음"
    return (f"{name}: {report['frames']}프레임 {report['fps']:g}fps, 떨림 {report['flip']['count']}, "
            f"튐 {report['spike']['count']}, 가장 긴 정지 {still} -> {verdict}")


def detail_lines(report: dict) -> list[str]:
    lines = []
    for flag, label in (("flip", "떨림"), ("spike", "튐")):
        items = report[flag]["items"]
        for item in items[:LINES_PER_CHECK]:
            extra = f"d1={item['d1']:.2f} d2={item['d2']:.2f}" if flag == "flip" else \
                f"d1={item['d1']:.2f} 앞뒤 평균={item['around']:.2f}"
            lines.append(f"  {label} {item['frame']}프레임 {item['time_s']:.2f}초 {extra}")
        if len(items) > LINES_PER_CHECK:
            lines.append(f"  {label} 외 {len(items) - LINES_PER_CHECK}개(--json에 모두 있다)")
    for item in report["still"]["runs"][:LINES_PER_CHECK]:
        lines.append(f"  정지 {item['frames']}프레임 {item['duration_s']:.2f}초, {item['start_frame']}프레임 "
                     f"{item['time_s']:.2f}초부터")
    if len(report["still"]["runs"]) > LINES_PER_CHECK:
        lines.append(f"  정지 외 {len(report['still']['runs']) - LINES_PER_CHECK}개(--json에 모두 있다)")
    return lines


def check_clip(path: Path, ss: float | None, t: float | None) -> dict:
    if not path.is_file():
        raise ToolError(f"{path}: no such file")
    fps = frame_rate(path)
    d1, d2 = measure(path, ss, t)
    if not d2:
        raise ToolError(f"{path}: fewer than three frames in the range" + (" (is --ss past the end?)" if ss else ""))
    report = analyse(d1, d2, fps, ss or 0.0)
    report["range"]["t"] = t
    return {"file": str(path), "summary": summary_line(path.name, report), "flags": report.pop("flags"), **report}


def number(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        raise argparse.ArgumentTypeError("must be a finite number")
    return value


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="fishcut motion", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mp4", help="a rendered video (a 3D cut, a moving page capture cut)")
    ap.add_argument("--ss", type=number, help="start at this second (the times in the report stay the file's)")
    ap.add_argument("--t", type=number, help="read this many seconds")
    ap.add_argument("--json", action="store_true", help="print one JSON report instead of the summary line")
    a = ap.parse_args(argv)
    if (a.ss is not None and a.ss < 0) or (a.t is not None and a.t <= 0):
        ap.error("--ss must be 0 or more and --t more than 0")
    try:
        report = check_clip(Path(a.mp4), a.ss, a.t)
    except (ToolError, json.JSONDecodeError) as error:
        print(f"fishcut: {error}", file=sys.stderr)
        return 2
    if a.json:
        print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
    else:
        print("\n".join([report["summary"], *detail_lines(report)]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
