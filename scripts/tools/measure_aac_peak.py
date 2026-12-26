#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Measure how far AAC encoding raises the true peak of a mix (#390). Reads only; nothing is uploaded.

    uv run scripts/tools/measure_aac_peak.py MIX.wav
    uv run scripts/tools/measure_aac_peak.py render.mp4 --generations 2 --out peak.json
    uv run scripts/tools/measure_aac_peak.py premix.wav --tp -1.5 --tp -2.0 --limiter -1.6

The input is any audio or video file (first audio stream). Each chain is
decoded to float 48 kHz, measured (pre-AAC), encoded to AAC with the settings of both mixers
(`aac`, 192 kbit/s, 48 kHz), decoded back to float and measured again. `--generations N`
repeats the encode on the previous decode, because the ffmpeg `post` and HyperFrames paths both
encode twice (the mix track, then the final MP4).

Chains: `as-is` always; `--tp DB --lufs I` adds `loudnorm=I=<I>:TP=DB:LRA=11` (I is the script style's
`audio.loudness_lufs`); `--limiter DB` adds
`alimiter=limit=DB`; `--chain NAME=FILTERS` adds any ffmpeg audio filters. Feed candidates the
mix from before loudnorm, otherwise loudnorm runs on an already normalized signal.

Two true-peak numbers are given. `true_peak_dbtp` is ffmpeg `ebur128=peak=true`, which prints one
decimal and is the number the -1 dBFS rule and the HyperFrames mixer guard use. `true_peak_4x_dbtp`
is the peak of a 4x oversampled copy (192 kHz) to 0.001 dB, for deltas smaller than that rounding.
Silence reads as null. JSON goes to stdout (or `--out`); one summary line per chain goes to stderr.

Exit codes: 0 = measured, 2 = unusable input or missing ffmpeg.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

SCHEMA = "fishcut/aac-peak/1"
LOUDNORM = "loudnorm=I={lufs}:TP={tp}:LRA=11"
LIMITER = "alimiter=limit={db}dB:attack=2:release=60:level=disabled"
# The settings of packages/core/providers/visual/hyperframes/python/mix_audio.py and of the export's AAC stages.
SAMPLE_RATE = 48000
BIT_RATE = "192k"
DEFAULT_CEILING = -1.0


class MeasureError(Exception):
    pass


def _pinned(name: str) -> str:
    """The pinned ffmpeg/ffprobe ./fishcut passes (the pinned build, #1114); never looked up on PATH."""
    path = os.environ.get(f"FISHCUT_{name.upper()}")
    if not path:
        raise MeasureError(f"FISHCUT_{name.upper()} is not set; run this through ./fishcut (the pinned build, #1114)")
    return path


def _run(args: list[str]) -> str:
    """Run ffmpeg and return its stderr, where the measuring filters print."""
    res = subprocess.run(
        [_pinned("ffmpeg"), "-hide_banner", "-nostats", "-nostdin", *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode:
        tail = res.stderr.strip().splitlines()[-1:] or ["no output"]
        raise MeasureError(f"ffmpeg failed: {tail[0]}")
    return res.stderr


def _number(text: str) -> float | None:
    """A printed level as a float; -inf (digital silence) is null so the JSON stays valid."""
    value = float(text)
    return None if value in (float("inf"), float("-inf")) else value


def _find(pattern: str, text: str, what: str) -> float | None:
    match = re.search(pattern, text)
    if not match:
        raise MeasureError(f"ffmpeg printed no {what}")
    return _number(match.group(1))


def _rounded(value: float | None, digits: int) -> float | None:
    return None if value is None else round(value, digits)


def measure(path: Path) -> dict:
    """Integrated loudness, LRA, true peak (ebur128, 0.1 dB), sample peak and 4x true peak (0.001 dB)."""
    summary = _run(
        ["-i", str(path), "-vn", "-map", "0:a:0",
         "-af", "ebur128=peak=true,astats=measure_perchannel=none:measure_overall=Peak_level",
         "-f", "null", "-"]
    )
    tail = summary[summary.rfind("Summary:"):]
    if "Summary:" not in summary:
        raise MeasureError("ffmpeg printed no ebur128 summary")
    integrated = _find(r"I:\s+(-?[\d.]+|-?inf) LUFS", tail, "integrated loudness")
    lra = _find(r"LRA:\s+(-?[\d.]+|-?inf) LU", tail, "loudness range")
    true_peak = _find(r"Peak:\s+(-?[\d.]+|-?inf) dBFS", tail, "true peak")
    sample_peak = _find(r"Peak level dB:\s+(-?[\d.]+|-?inf)", summary, "sample peak")
    oversampled = _run(
        ["-i", str(path), "-vn", "-map", "0:a:0",
         "-af", "aresample=192000,astats=measure_perchannel=none:measure_overall=Peak_level",
         "-f", "null", "-"]
    )
    peak_4x = _find(r"Peak level dB:\s+(-?[\d.]+|-?inf)", oversampled, "4x peak")
    return {
        "integrated_lufs": integrated,
        "lra_lu": lra,
        "true_peak_dbtp": true_peak,
        "true_peak_4x_dbtp": _rounded(peak_4x, 3),
        "sample_peak_dbfs": _rounded(sample_peak, 3),
    }


def duration(path: Path) -> float:
    res = subprocess.run(
        [_pinned("ffprobe"), "-v", "error", "-select_streams", "a:0", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        return round(float(res.stdout.strip()), 3)
    except ValueError:
        raise MeasureError(f"{path}: no audio stream") from None


def render_chain(src: Path, filters: str | None, dst: Path) -> None:
    """The chain's output as 32-bit float at 48 kHz: what the mixer feeds the AAC encoder."""
    chain = f"{filters},aresample={SAMPLE_RATE}" if filters else f"aresample={SAMPLE_RATE}"
    _run(["-y", "-i", str(src), "-vn", "-map", "0:a:0", "-af", chain, "-c:a", "pcm_f32le", str(dst)])


def aac_roundtrip(src: Path, work: Path, tag: str) -> Path:
    """Encode src as the mixers do (aac, 192k, 48 kHz) and decode it back to float."""
    encoded = work / f"{tag}.m4a"
    decoded = work / f"{tag}-decoded.wav"
    _run(["-y", "-i", str(src), "-ar", str(SAMPLE_RATE), "-c:a", "aac", "-b:a", BIT_RATE, str(encoded)])
    _run(["-y", "-i", str(encoded), "-c:a", "pcm_f32le", str(decoded)])
    return decoded


def delta(after: float | None, before: float | None) -> float | None:
    return None if after is None or before is None else round(after - before, 3)


def measure_chain(src: Path, name: str, filters: str | None, generations: int, ceiling: float,
                  work: Path) -> dict:
    stage = work / f"{name}-pre.wav"
    render_chain(src, filters, stage)
    pre = measure(stage)
    steps = []
    current = stage
    for number in range(1, generations + 1):
        current = aac_roundtrip(current, work, f"{name}-g{number}")
        after = measure(current)
        steps.append(
            {
                "generation": number,
                **after,
                "delta_true_peak_db": delta(after["true_peak_dbtp"], pre["true_peak_dbtp"]),
                "delta_true_peak_4x_db": delta(after["true_peak_4x_dbtp"], pre["true_peak_4x_dbtp"]),
                "delta_integrated_lu": delta(after["integrated_lufs"], pre["integrated_lufs"]),
            }
        )
    final = steps[-1]
    final_peak = final["true_peak_4x_dbtp"]
    return {
        "name": name,
        "filter": filters,
        "pre_aac": pre,
        "generations": steps,
        "final_true_peak_dbtp": final["true_peak_dbtp"],
        "final_true_peak_4x_dbtp": final_peak,
        "exceeds_ceiling": final_peak is not None and final_peak > ceiling,
    }


def chains_from(args: argparse.Namespace) -> list[tuple[str, str | None]]:
    chains: list[tuple[str, str | None]] = [("as-is", None)]
    if args.tp and args.lufs is None:
        raise MeasureError("--tp needs --lufs, the script style's audio.loudness_lufs (#1391)")
    for tp in args.tp:
        chains.append((f"loudnorm-tp{tp:g}", LOUDNORM.format(lufs=f"{args.lufs:g}", tp=f"{tp:g}")))
    for db in args.limiter:
        chains.append((f"alimiter{db:g}", LIMITER.format(db=f"{db:g}")))
    for spec in args.chain:
        name, sep, filters = spec.partition("=")
        if not sep or not name or not filters:
            raise MeasureError(f"--chain wants NAME=FILTERS, got {spec!r}")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", name):
            raise MeasureError(f"--chain name {name!r} may hold letters, digits and _ . - only")
        chains.append((name, filters))
    names = [name for name, _ in chains]
    if len(set(names)) != len(names):
        raise MeasureError("two chains have the same name")
    return chains


def summary_line(chain: dict, ceiling: float) -> str:
    def fmt(value: float | None) -> str:
        return "silent" if value is None else f"{value:+.2f}"

    pre = chain["pre_aac"]
    loudness = "silent" if pre["integrated_lufs"] is None else f"{pre['integrated_lufs']:.1f} LUFS"
    steps = ", ".join(
        f"AAC x{step['generation']} {fmt(step['true_peak_4x_dbtp'])} ({fmt(step['delta_true_peak_4x_db'])} dB)"
        for step in chain["generations"]
    )
    verdict = "over" if chain["exceeds_ceiling"] else "within"
    return (
        f"{chain['name']}: {loudness}, pre-AAC {fmt(pre['true_peak_4x_dbtp'])}, {steps} dBTP,"
        f" {verdict} {ceiling:g} dBTP"
    )


def run(args: argparse.Namespace) -> dict:
    src = Path(args.input).expanduser().resolve()
    if not src.is_file():
        raise MeasureError(f"{src}: no such file")
    if args.generations < 1:
        raise MeasureError("--generations must be 1 or more")
    chains = chains_from(args)
    seconds = duration(src)
    version = subprocess.run(
        [_pinned("ffmpeg"), "-version"], capture_output=True, text=True, check=False
    ).stdout.splitlines()[0]
    with tempfile.TemporaryDirectory(prefix="aac-peak-") as folder:
        work = Path(folder)
        results = [
            measure_chain(src, name, filters, args.generations, args.ceiling, work)
            for name, filters in chains
        ]
    return {
        "schema": SCHEMA,
        "input": str(src),
        "duration_s": seconds,
        "ceiling_dbtp": args.ceiling,
        "encoder": {
            "codec": "aac",
            "bit_rate": BIT_RATE,
            "sample_rate": SAMPLE_RATE,
            "generations": args.generations,
            "ffmpeg": version,
        },
        "chains": results,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Measure the true-peak change of an AAC round trip.")
    ap.add_argument("input", help="audio or video file")
    ap.add_argument("--generations", type=int, default=2,
                    help="AAC encodes in a row; the mixers encode twice (mix track, final MP4)")
    ap.add_argument("--tp", type=float, action="append", default=[], metavar="DB",
                    help="candidate: loudnorm=I=<--lufs>:TP=DB:LRA=11 before AAC (repeatable, needs --lufs)")
    ap.add_argument("--lufs", type=float, metavar="LUFS",
                    help="the loudness --tp aims at: the script style's audio.loudness_lufs")
    ap.add_argument("--limiter", type=float, action="append", default=[], metavar="DB",
                    help="candidate: alimiter limit=DB before AAC (repeatable)")
    ap.add_argument("--chain", action="append", default=[], metavar="NAME=FILTERS",
                    help="candidate: any ffmpeg audio filters before AAC (repeatable)")
    ap.add_argument("--ceiling", type=float, default=DEFAULT_CEILING,
                    help="true-peak ceiling in dBTP for exceeds_ceiling (default -1.0)")
    ap.add_argument("--out", help="write the JSON here instead of stdout")
    a = ap.parse_args(argv)
    try:
        report = run(a)
    except MeasureError as exc:
        print(f"measure_aac_peak: {exc}", file=sys.stderr)
        return 2
    text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if a.out:
        Path(a.out).expanduser().parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).expanduser().write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    for chain in report["chains"]:
        print(summary_line(chain, a.ceiling), file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
