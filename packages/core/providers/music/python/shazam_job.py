#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""File-in/file-out music recognition job for the provider `shazamio`.

    uv run --with shazamio==0.9.0 --script shazam_job.py <request.json> <result.json>

request: {"file": absolute audio or video path, "segments": [{"start_us": int, "duration_us": int}]}
result:  {"matches": [{"start_us", "duration_us", "matched": bool, "title"?, "artist"?, "url"?, "isrc"?,
                       "provider_track_id"?}]}            one per requested segment, in order
         {"error": {"code": "network" | "rate_limited", "message": str}}   the service could not answer (retryable)

Each segment is cut with ffmpeg into a mono 44.1 kHz wav (video is dropped) and sent to Shazam through the
unofficial client shazamio, which is not part of the script header: the provider adds it with `--with` so the
version is pinned in one place (providers/music/shazamio.ts). No match is a normal answer. Plain fields only.
Progress: one JSON line per segment on stdout.
"""
import asyncio
import json
import subprocess
import sys
import tempfile
from pathlib import Path
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

try:
    import aiohttp
    from aiohttp_retry import ExponentialRetry
    from shazamio import HTTPClient, RateLimited, Shazam, SignatureError
except ImportError:
    sys.exit("[shazam_job] shazamio is missing: run through `uv run --with shazamio==0.9.0`")

# Shazam answers "no match" for windows of 15 s or more and its clients send 12 s.
MAX_SECONDS = 12.0
CALL_TIMEOUT_S = 60
ATTEMPTS = 3  # shazamio's own default retries 20 times with waits up to a minute


def cut(src, seg, out):
    """The segment as a wav. False when the segment starts after the end of the file."""
    start = seg["start_us"] / 1e6
    length = min(seg["duration_us"] / 1e6, MAX_SECONDS)
    proc = subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-ss", f"{start:.6f}", "-t", f"{length:.6f}", "-i", src,
         "-vn", "-ac", "1", "-ar", "44100", str(out)],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        sys.exit(f"[shazam_job] ffmpeg could not read {src}: {proc.stderr.strip().splitlines()[-1:]}")
    # a 44-byte header and nothing after it: the segment is past the end of the file
    return out.stat().st_size > 1024


def track_of(answer, seg):
    track = answer.get("track")
    if not track or not track.get("title"):
        return {**seg, "matched": False}
    url = track.get("url") or (track.get("share") or {}).get("href")
    found = {
        **seg, "matched": True,
        "title": track["title"],
        "artist": track.get("subtitle"),
        "url": url,
        "isrc": track.get("isrc"),
        "provider_track_id": track.get("key"),
    }
    return {k: v for k, v in found.items() if v not in (None, "")}


async def recognize(request):
    client = HTTPClient(retry_options=ExponentialRetry(attempts=ATTEMPTS, max_timeout=10,
                                                       statuses={500, 502, 503, 504, 429}))
    matches = []
    try:
        shazam = Shazam(http_client=client)
        with tempfile.TemporaryDirectory(prefix="shazam-") as tmp:
            for i, seg in enumerate(request["segments"]):
                seg = {"start_us": seg["start_us"], "duration_us": seg["duration_us"]}
                wav = Path(tmp) / f"{i}.wav"
                if not cut(request["file"], seg, wav):
                    matches.append({**seg, "matched": False})
                else:
                    try:
                        answer = await asyncio.wait_for(shazam.recognize(str(wav)), CALL_TIMEOUT_S)
                    except SignatureError:
                        # too short or too quiet to fingerprint: nothing to match, not a failure
                        answer = {}
                    matches.append(track_of(answer, seg))
                print(json.dumps({"progress": (i + 1) / len(request["segments"]),
                                  "message": f"segment {i + 1}/{len(request['segments'])}"}), flush=True)
    finally:
        await client.close()
    return {"matches": matches}


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    request = json.loads(request_path.read_text(encoding="utf-8"))
    try:
        result = asyncio.run(recognize(request))
    except RateLimited as exc:
        result = {"error": {"code": "rate_limited", "message": str(exc)}}
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as exc:
        result = {"error": {"code": "network", "message": f"{type(exc).__name__}: {exc}"}}
    result_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
