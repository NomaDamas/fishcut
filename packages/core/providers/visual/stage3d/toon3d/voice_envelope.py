#!/usr/bin/env python3
"""A voice envelope for the kit's perform motion: one [seconds, level] point per video frame, level 0 to 1.

    packages/core/providers/visual/stage3d/toon3d/voice_envelope.py <voice.wav> [--fps 30] [--start S] [--end S]

The level is the frame's RMS over the clip's 97th percentile, clipped to 1, so the loudest syllables reach 1 whatever the
recording level. Times count from --start, which is where the cut begins in the recording. Paste the printed list into a
cut as the actor's motion param envelope; a second speaker on the same cut takes its own stem, never the mixed track.
Reads 8, 16, 24 or 32-bit PCM WAV with the standard library only.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import wave
from pathlib import Path


def frame_rms(path: Path, fps: int, start: float = 0.0, end: float | None = None) -> list[float]:
    with wave.open(str(path), "rb") as w:
        rate, width, channels = w.getframerate(), w.getsampwidth(), w.getnchannels()
        raw = w.readframes(w.getnframes())
    if width not in (1, 2, 3, 4):
        raise ValueError(f"{path}: {8 * width}-bit samples are not PCM this reads")
    step = width * channels
    count = len(raw) // step

    def sample(i: int) -> float:
        b = raw[i * step:i * step + width]  # the first channel
        if width == 1:
            return (b[0] - 128) / 128
        v = int.from_bytes(b, "little", signed=True)
        return v / float(1 << (8 * width - 1))

    first = int(start * rate)
    last = count if end is None else min(count, int(end * rate))
    per = rate / fps
    out = []
    f = 0
    while first + int((f + 1) * per) <= last:
        a, b = first + int(f * per), first + int((f + 1) * per)
        out.append(math.sqrt(sum(sample(i) ** 2 for i in range(a, b)) / max(1, b - a)))
        f += 1
    return out


def envelope(rms: list[float], fps: int) -> list[list[float]]:
    if not rms:
        return []
    top = sorted(rms)[min(len(rms) - 1, int(0.97 * (len(rms) - 1)))] or 1.0
    return [[round(i / fps, 4), round(min(1.0, v / top), 3)] for i, v in enumerate(rms)]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="print a voice envelope for the perform motion's envelope param")
    ap.add_argument("wav", type=Path)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--start", type=float, default=0.0, help="seconds into the recording where the cut begins")
    ap.add_argument("--end", type=float, help="seconds into the recording where the cut ends")
    a = ap.parse_args(argv)
    if a.fps <= 0:
        ap.error("--fps must be above zero")
    try:
        pts = envelope(frame_rms(a.wav, a.fps, a.start, a.end), a.fps)
    except (OSError, wave.Error, EOFError, ValueError) as e:
        print(f"{a.wav}: {e}", file=sys.stderr)
        return 2
    print(json.dumps(pts, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
