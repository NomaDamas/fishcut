#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12,<3.15"
# dependencies = ["librosa==0.11.0", "numpy"]
# [tool.uv]
# exclude-newer = "2026-10-20T00:00:00Z"
# ///
"""Fit a local music bed to a video without looping its ending or padding silence.

Long tracks pass through unchanged. Short tracks join matching beat windows,
preserve the ending, and report every seam. No meter or phrase length is assumed.
Both mixers import prepare_music; analysis runs in this script's pinned uv environment.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SR = 22050
HOP = 256
CROSSFADE = 0.04


class MusicFitError(ValueError):
    """The supplied track cannot safely cover the requested music bed."""


# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"


def _tool(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise MusicFitError(f"{name} was not found on PATH")
    return found


def _positive(value: float, name: str, *, zero: bool = False) -> float:
    value = float(value)
    if not math.isfinite(value) or value < 0 or (not zero and value == 0):
        raise MusicFitError(f"{name} must be finite and {'non-negative' if zero else 'positive'}")
    return value


def _decode(source: Path):
    import numpy as np

    raw = subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-i", str(source), "-map", "0:a:0",
         "-vn", "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True, check=True,
    ).stdout
    samples = np.frombuffer(raw, dtype="<f4")
    if len(samples) < 2 or len(samples) % 2 or not np.isfinite(samples).all():
        raise MusicFitError("music has no finite audio samples")
    channels = samples.reshape(-1, 2)
    # Opposite-phase stereo must not cancel into a false silent track.
    return channels[:, int(np.argmax(np.mean(channels.astype(float) ** 2, axis=0)))]


def _levels(y):
    import numpy as np

    size = round(SR * 0.01)
    frames = np.pad(y, (0, (-len(y)) % size)).reshape(-1, size)
    return np.sqrt(np.mean(frames.astype(float) ** 2, axis=1)), size / SR


def _protected(narration: Path | None, duration: float, ranges: list) -> list[list[float]]:
    import numpy as np

    protected = [[0.0, min(0.5, duration)], [max(0.0, duration - 1.5), duration]]
    if not isinstance(ranges, list):
        raise MusicFitError("protected ranges must be a list of [start, end] pairs")
    for pair in ranges:
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            raise MusicFitError("each protected range needs start and end")
        a, b = (_positive(v, "protected time", zero=True) for v in pair)
        if a >= b or b > duration:
            raise MusicFitError("protected ranges must be ordered and inside the video")
        protected.append([a, b])
    if narration is not None:
        energy, step = _levels(_decode(narration))
        if float(energy.max()) <= 1e-6:
            return sorted(protected)  # A silent placeholder denotes a music-only composition.
        quiet = energy < max(float(energy.max()) * 10 ** (-40 / 20), 1e-6)
        boundaries = np.flatnonzero(np.diff(np.r_[False, quiet, False]))
        for a, b in zip(boundaries[::2], boundaries[1::2]):
            if (b - a) * step >= 0.5:
                left, right = max(0.0, a * step - 0.15), min(duration, b * step + 0.15)
                if left < right:
                    protected.append([left, right])
        voice_end = len(energy) * step
        if duration - voice_end >= 0.5:
            protected.append([max(0.0, voice_end - 0.15), duration])
    return sorted(protected)


def _select_loop(beats, chroma, levels, start: float, end: float, duration: float,
                 protected: list, max_tempo: float, min_match: float):
    import numpy as np

    if len(beats) < 6:
        raise MusicFitError("no reliable beat windows; choose a longer or loopable track")
    beat = float(np.median(np.diff(beats)))
    if not math.isfinite(beat) or beat <= 0:
        raise MusicFitError("no reliable beat spacing; choose another track")
    # Compare musical context on both sides, rather than a single matching note.
    context = 8 * beat
    window = max(1, round(context * SR / HOP))
    candidates = []
    for t in beats:
        f = round(float(t) * SR / HOP)
        if float(t) - context < start or float(t) + context > end:
            continue
        if f - window < 0 or f + window > min(chroma.shape[1], len(levels)):
            continue
        value = chroma[:, f - window:f + window].ravel()
        norm = float(np.linalg.norm(value))
        if norm > 1e-9:
            candidates.append((float(t), value / norm, float(levels[f - window:f + window].mean())))
    starts = [start, *[float(t) for t in beats if t > start][:8]]
    best = None
    max_repeats = 16
    for i, (back, a, la) in enumerate(candidates):
        for jump, b, lb in candidates[i + 1:]:
            span = jump - back
            if span < max(0.5, 2 * beat):
                continue
            score = float(a @ b) - 0.05 * abs(la - lb)
            if score < min_match:
                continue
            for first in starts:
                if back - context < first:
                    continue
                for repeats in range(1, max_repeats + 1):
                    tempo = (end - first + repeats * span) / duration
                    if abs(tempo - 1.0) > max_tempo:
                        continue
                    seams = [(jump - first + k * span) / tempo for k in range(repeats)]
                    if any(lo - CROSSFADE <= at <= hi + CROSSFADE
                           for at in seams for lo, hi in protected):
                        continue
                    key = (-repeats, round(score, 2), -round(first - start, 3), -abs(tempo - 1))
                    if best is None or key > best[0]:
                        best = (key, {"start": first, "jump_from": jump, "jump_to": back,
                                      "repeat_count": repeats, "tempo": tempo, "match": score,
                                      "beat_offset": round(span / beat), "seams": seams})
    if best is None:
        raise MusicFitError("no matching seam fits outside speech pauses and ending fade; choose another track")
    return best[1]


def _render(source: Path, output: Path, plan: dict, end: float, duration: float) -> None:
    repeats = plan["repeat_count"]
    if repeats:
        segments = [(plan["start"], plan["jump_from"] + CROSSFADE / 2)]
        segments += [(plan["jump_to"] - CROSSFADE / 2, plan["jump_from"] + CROSSFADE / 2)] * (repeats - 1)
        segments += [(plan["jump_to"] - CROSSFADE / 2, end)]
    else:
        segments = [(plan["start"], end)]
    graph = [f"[0:a]asplit={len(segments)}" + "".join(f"[i{i}]" for i in range(len(segments)))]
    for i, (a, b) in enumerate(segments):
        graph.append(f"[i{i}]atrim=start={a:.8f}:end={b:.8f},asetpts=PTS-STARTPTS[s{i}]")
    last = "s0"
    for i in range(1, len(segments)):
        graph.append(f"[{last}][s{i}]acrossfade=d={CROSSFADE}:c1=qsin:c2=qsin[j{i}]")
        last = f"j{i}"
    fade = "afade=t=in:d=0.25," if plan["start"] > 0 else ""
    graph.append(f"[{last}]atempo={plan['tempo']:.10f},{fade}aresample=48000,"
                 f"aformat=channel_layouts=stereo,apad=whole_dur={duration:.9f},"
                 f"atrim=duration={duration:.9f}[out]")
    subprocess.run([FFMPEG, "-nostdin", "-v", "error", "-y", "-i", str(source),
                    "-filter_complex", ";".join(graph), "-map", "[out]", "-c:a", "pcm_s24le", str(output)],
                   check=True, capture_output=True)


def fit_music(source: Path, duration: float, output: Path, *, start: float = 0,
              narration: Path | None = None, bpm: float | None = None,
              protected_ranges: list | None = None, max_tempo: float = 0.03,
              min_match: float = 0.8) -> dict:
    import numpy as np

    duration = _positive(duration, "duration")
    start = _positive(start, "start", zero=True)
    max_tempo = _positive(max_tempo, "max_tempo", zero=True)
    if max_tempo > 0.1 or not 0 < min_match <= 1:
        raise MusicFitError("max_tempo must be at most 0.1 and min_match in (0, 1]")
    if bpm is not None:
        bpm = _positive(bpm, "bpm")
    source, output = source.resolve(), output.resolve()
    if source == output:
        raise MusicFitError("output must not overwrite the source music")
    if narration is not None and output == narration.resolve():
        raise MusicFitError("output must not overwrite the narration")
    y = _decode(source)
    energy, step = _levels(y)
    active = np.flatnonzero(energy > max(float(energy.max()) * 10 ** (-45 / 20), 1e-6))
    if not len(active):
        raise MusicFitError("music is silent; choose another track")
    end = min(len(y) / SR, (int(active[-1]) + 1) * step)
    if start >= end:
        raise MusicFitError("music start is past its audible ending")
    report = {"source": str(source), "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
              "duration": duration, "requested_start": start, "music_end": end,
              "mode": "unchanged", "path": str(source), "start": start,
              "tempo": 1.0, "seams": [], "protected_ranges": []}
    if end - start + 0.025 >= duration:
        return report

    # A small deficit needs no join when the whole bed fits within the tempo limit.
    protected = []
    if (end - start) / duration >= 1 - max_tempo:
        plan = {"start": start, "repeat_count": 0, "tempo": (end - start) / duration, "seams": []}
    else:
        import librosa

        protected = _protected(narration, duration, [] if protected_ranges is None else protected_ranges)
        _, beats = librosa.beat.beat_track(y=y, sr=SR, hop_length=HOP, start_bpm=bpm or 120, units="time")
        chroma = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=HOP)
        level = librosa.amplitude_to_db(librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0])
        plan = _select_loop(beats, chroma, level, start, end, duration, protected, max_tempo, min_match)
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".music-fit-", suffix=".wav", dir=output.parent)
    os.close(fd)
    try:
        _render(source, Path(temporary), plan, end, duration)
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)
    report.update(plan)
    report.update(mode="phrase-loop" if plan["repeat_count"] else "tempo-fit", path=str(output), start=0.0,
                  source_start=plan["start"], protected_ranges=protected)
    return report


def _atomic_report(path: Path, result: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".music-report-", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(result, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def clear_music_report(workspace: Path) -> None:
    """The current request has no prepared bed; older content-keyed receipts remain available."""
    (workspace / "music-fit.json").unlink(missing_ok=True)


def prepare_music(source: Path, duration: float, workspace: Path, *, start: float = 0,
                  narration: Path | None = None, bpm: float | None = None,
                  protected_ranges: list | None = None) -> dict:
    """Stdlib-only adapter shared by the two mixers; no analysis dependencies leak into them."""
    workspace.mkdir(parents=True, exist_ok=True)
    report = workspace / "music-fit.json"
    if report.resolve() in {source.resolve(), *([narration.resolve()] if narration else [])}:
        raise MusicFitError("workspace report must not overwrite source audio")
    script = Path(__file__).resolve()
    request = {"source": str(source.resolve()), "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
               "narration": str(narration.resolve()) if narration else None,
               "narration_sha256": hashlib.sha256(narration.read_bytes()).hexdigest() if narration else None,
               "duration": duration, "start": start, "bpm": bpm, "protected_ranges": protected_ranges,
               "fitter": hashlib.sha256(script.read_bytes() + script.with_suffix(".py.lock").read_bytes()).hexdigest()}
    key = hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest()
    directory = workspace / "music-fit" / key
    directory.mkdir(parents=True, exist_ok=True)
    own_report = directory / "report.json"
    try:
        cached = json.loads(own_report.read_text(encoding="utf-8"))
        if (cached.get("request") == request and Path(cached["path"]).is_file()
                and cached.get("source_sha256") == request["source_sha256"]):
            _atomic_report(report, cached)
            return cached
    except (OSError, ValueError, KeyError, TypeError):
        pass
    command = [_tool("uv"), "run", "--quiet", "--locked", "--script", str(Path(__file__).resolve()),
               "--source", str(source.resolve()), "--duration", str(duration), "--start", str(start),
               "--output", str(directory / "music.wav"), "--report", str(own_report)]
    if narration is not None:
        command += ["--narration", str(narration.resolve())]
    if bpm is not None:
        command += ["--bpm", str(bpm)]
    if protected_ranges:
        command += ["--protected-ranges", json.dumps(protected_ranges)]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode:
        raise MusicFitError(result.stderr.strip() or "music preparation failed")
    prepared = json.loads(result.stdout)
    if (prepared["source_sha256"] != request["source_sha256"]
            or hashlib.sha256(source.read_bytes()).hexdigest() != request["source_sha256"]):
        raise MusicFitError("source music changed during preparation")
    if narration and hashlib.sha256(narration.read_bytes()).hexdigest() != request["narration_sha256"]:
        raise MusicFitError("narration changed during preparation")
    prepared["request"] = request
    _atomic_report(own_report, prepared)
    _atomic_report(report, prepared)
    return prepared


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--duration", type=float, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--start", type=float, default=0)
    parser.add_argument("--bpm", type=float)
    parser.add_argument("--narration", type=Path)
    parser.add_argument("--protected-ranges", type=json.loads, default=[])
    args = parser.parse_args()
    try:
        source, output, report = args.source.resolve(), args.output.resolve(), args.report.resolve()
        if output in {source, *([args.narration.resolve()] if args.narration else [])}:
            raise MusicFitError("output must not overwrite source music or narration")
        if args.report.resolve() in {args.source.resolve(), args.output.resolve(),
                                     *([args.narration.resolve()] if args.narration else [])}:
            raise MusicFitError("report must be separate from source, narration and output audio")
        if output.is_dir() or report.is_dir():
            raise MusicFitError("output and report must be file paths")
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".music-publish-", dir=output.parent) as temporary:
            staging = Path(temporary)
            result = fit_music(source, args.duration, staging / "music.wav", start=args.start,
                               narration=args.narration, bpm=args.bpm, protected_ranges=args.protected_ranges)
            previous = staging / "previous.wav"
            changed = result["mode"] != "unchanged"
            if changed:
                result["path"] = str(output)
                if output.exists():
                    try:
                        os.link(output, previous)
                    except OSError:
                        shutil.copy2(output, previous)
                os.replace(staging / "music.wav", output)
            try:
                _atomic_report(report, result)
            except OSError:
                if changed:
                    if previous.exists():
                        os.replace(previous, output)
                    else:
                        output.unlink(missing_ok=True)
                raise
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"fit_music: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
