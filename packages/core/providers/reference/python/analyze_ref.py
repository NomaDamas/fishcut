#!/usr/bin/env python3
"""Download and measure one reference short for the analysis layer of docs/glossary.md (analysis only, never reused in output).

    analyze_ref.py --out <folder>/refs [--lang auto|ko|en] URL [URL ...]

Per video it writes refs/<id>/:
    meta.json        title, channel, views, duration, upload date
    video.mp4        research copy (<=720p)
    subs.srt         supplementary captions (manual first, auto second; ko/en when --lang auto)
    stt.whispermlx.json  validated ASR segments and provenance (existing stt.json is read-only)
    transcript.md    transcript lines with timestamps and ASR/cache provenance
    cuts.json        scene cut times and cut lengths
    stats.json       cut count, cut length distribution, syllables per second (first line start to last line end, pauses included), first-cut length
    sheet.jpg        one frame per cut (mid-cut), 6 columns
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

# the pinned transcriber command lives with the speech provider
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "speech" / "python"))
from item_timings import WHISPERMLX  # noqa: E402
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

SCENE = 0.15  # scene score on the lower 62% of the frame, where visuals change under a fixed caption/header
COUNT_FIELDS = ("view_count", "like_count", "comment_count", "channel_follower_count")
ASR_MODEL = "large-v3-turbo"
ASR_PACKAGE = WHISPERMLX[WHISPERMLX.index("--from") + 1]
# The pinned pyannote VAD uses 61.9375ms windows and reports their centres, rounded
# to milliseconds. Its last window can extend past the decoded audio by half a window.
ASR_END_SLACK = math.ceil((0.0619375 / 2 + 0.0005) * 1000) / 1000


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True)


def fetch_metadata(url: str, *, korean: bool = False) -> dict:
    label = "Korean metadata" if korean else "default metadata"
    cmd = ["yt-dlp", "--skip-download", "--dump-json", "--no-warnings"]
    if korean:
        cmd.extend(["--extractor-args", "youtube:lang=ko"])
    cmd.append(url)
    try:
        r = run(cmd)
    except OSError as exc:
        raise RuntimeError(f"yt-dlp {label} could not run: {exc}") from exc
    if r.returncode:
        raise RuntimeError(f"yt-dlp {label} failed (exit {r.returncode}): {r.stderr.strip()}")
    try:
        info = json.loads(r.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"yt-dlp {label} returned invalid JSON") from exc
    if not isinstance(info, dict) or info.get("_type", "video") != "video":
        raise RuntimeError(f"yt-dlp {label} must describe one video")
    expected_id = video_id(url)
    if info.get("id") != expected_id:
        raise RuntimeError(
            f"yt-dlp {label} identity mismatch: expected {expected_id!r}, got {info.get('id')!r}"
        )
    if not isinstance(info.get("title"), str) or not info["title"].strip():
        raise RuntimeError(f"yt-dlp {label} has an invalid title")
    for key in ("channel", "channel_id", "uploader", "description", "upload_date"):
        if info.get(key) is not None and not isinstance(info[key], str):
            raise RuntimeError(f"yt-dlp {label} has an invalid {key}")
    for key in COUNT_FIELDS:
        value = info.get(key)
        if value is not None and (type(value) is not int or value < 0):
            raise RuntimeError(f"yt-dlp {label} has an invalid {key}: expected a nonnegative integer or null")
    duration = info.get("duration")
    if duration is not None and (
        type(duration) not in (int, float) or not math.isfinite(duration) or duration < 0
    ):
        raise RuntimeError(f"yt-dlp {label} has an invalid duration")
    tags = info.get("tags")
    if tags is not None and (
        not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags)
    ):
        raise RuntimeError(f"yt-dlp {label} has invalid tags")
    return info


def download(url: str, d: Path, lang: str = "ko") -> dict:
    if not (d / "meta.json").exists():
        host = urlsplit(url).hostname or ""
        youtube = host == "youtube.com" or host.endswith(".youtube.com")
        info = fetch_metadata(url, korean=youtube)
        if youtube:
            # Korean labels can turn 4천 into 4 or hide likes in yt-dlp's count parser.
            # Keep localized text, but take every count (including null) from the default locale.
            counts = fetch_metadata(url)
            if (
                info.get("channel_id") is not None
                and counts.get("channel_id") is not None
                and info["channel_id"] != counts["channel_id"]
            ):
                raise RuntimeError("yt-dlp default metadata channel identity mismatch")
            info.update({key: counts.get(key) for key in COUNT_FIELDS})
        keep = [
            "id",
            "title",
            "channel",
            "channel_id",
            "view_count",
            "like_count",
            "comment_count",
            "duration",
            "upload_date",
            "channel_follower_count",
            "uploader",
            "description",
            "tags",
        ]
        temporary = tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=d, prefix=".meta-", suffix=".json", delete=False
        )
        try:
            with temporary:
                json.dump(
                    {k: info.get(k) for k in keep}, temporary,
                    ensure_ascii=False, indent=1, allow_nan=False,
                )
            Path(temporary.name).replace(d / "meta.json")
        finally:
            Path(temporary.name).unlink(missing_ok=True)
    if not (d / "video.mp4").exists():
        run(
            [
                "yt-dlp",
                "--no-warnings",
                "-f",
                # Vertical sources without a 720-high rendition (Instagram reels start at 720x1280) fall back to width.
                "bv*[height<=720]+ba/b[height<=720]/bv*[width<=720]+ba/b[width<=720]",
                "--merge-output-format",
                "mp4",
                "-o",
                str(d / "video.%(ext)s"),
                url,
            ]
        )
    if not (d / "subs.srt").exists():
        for flag in ("--write-subs", "--write-auto-subs"):
            run(
                [
                    "yt-dlp",
                    "--no-warnings",
                    "--skip-download",
                    flag,
                    "--sub-langs",
                    "ko,en" if lang == "auto" else lang,
                    "--convert-subs",
                    "srt",
                    "-o",
                    str(d / "subs.%(ext)s"),
                    url,
                ]
            )
            found = sorted(d.glob("subs*.srt"))
            if found:
                found[0].rename(d / "subs.srt")
                (d / "subs_kind.txt").write_text(
                    "manual" if flag == "--write-subs" else "auto", encoding="utf-8"
                )
                break
    return json.loads((d / "meta.json").read_text(encoding="utf-8"))


def cuts(video: Path, duration: float) -> list[float]:
    r = run(
        [
            FFMPEG,
            "-nostdin",
            "-i",
            str(video),
            "-vf", f"crop=iw:ih*0.62:0:ih*0.30,select='gt(scene,{SCENE})',showinfo",
            "-an",
            "-f",
            "null",
            "-",
        ]
    )
    times = [float(t) for t in re.findall(r"pts_time:([\d.]+)", r.stderr)]
    pts = [0.0] + [t for t in times if t > 0.2] + [duration]
    merged = [pts[0]]
    for t in pts[1:]:
        if t - merged[-1] >= 0.15:  # ignore flicker
            merged.append(t)
    return merged


def sheet(video: Path, times: list[float], out: Path, cols: int = 6) -> None:
    """One frame per timestamp, tiled. Frames are grabbed one by one so the sheet never silently drops."""
    tmp = out.parent / "_frames"
    tmp.mkdir(exist_ok=True)
    for i, t in enumerate(times):
        run([FFMPEG, "-nostdin", "-y", "-v", "error", "-ss", f"{t:.3f}", "-i", str(video), "-frames:v", "1",
             "-vf", "scale=180:320:force_original_aspect_ratio=decrease,pad=180:320:(ow-iw)/2:(oh-ih)/2",
             str(tmp / f"{i:03d}.png")])
    rows = max(1, -(-len(times) // cols))
    run([FFMPEG, "-nostdin", "-y", "-v", "error", "-framerate", "1", "-i", str(tmp / "%03d.png"),
         "-vf", f"tile={cols}x{rows}:padding=4:color=white", "-frames:v", "1", str(out)])
    for f in tmp.glob("*.png"):
        f.unlink()
    tmp.rmdir()


def transcript_lines(
    rows: object, duration: float, source: str, end_slack: float = 0.01
) -> list[tuple[float, float, str]]:
    """Reject incomplete transcripts before publishing a cache or using its timestamps."""
    if not isinstance(rows, list) or not rows:
        raise RuntimeError(f"{source} has no transcript segments")
    lines = []
    previous_end = 0.0
    for index, row in enumerate(rows):
        if not isinstance(row, (list, tuple)) or len(row) != 3:
            raise RuntimeError(f"{source} has an invalid segment {index + 1}")
        start, end, text = row
        if (
            any(type(t) not in (int, float) or not math.isfinite(t) for t in (start, end))
            or start < previous_end or end <= start or end > duration + end_slack
        ):
            raise RuntimeError(f"{source} has invalid timestamps in segment {index + 1}")
        if not isinstance(text, str) or not text.strip():
            raise RuntimeError(f"{source} has invalid text in segment {index + 1}")
        # VAD timestamps are rounded to milliseconds; historical caches use hundredths.
        end = min(end, duration)
        if end <= start:
            raise RuntimeError(f"{source} has invalid timestamps in segment {index + 1}")
        lines.append((start, end, re.sub(r"\s+", " ", text).strip()))
        previous_end = end
    return lines


def transcribe(
    video: Path, d: Path, duration: float, lang: str = "auto"
) -> tuple[list[tuple[float, float, str]], str]:
    """Use whole-audio whispermlx segments; never rewrite historical stt.json files."""
    if lang not in ("auto", "ko", "en"):
        raise ValueError("transcription language must be auto, ko or en")
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
        raise ValueError("transcription duration must be finite and positive")
    # A historical cache takes precedence even if a newer cache exists; corruption is an error.
    historical = (d / "stt.json").exists()
    cache = d / ("stt.json" if historical else "stt.whispermlx.json")
    if cache.exists():
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RuntimeError(f"cannot read valid JSON from {cache.name}; cache left unchanged") from None
        if historical:
            slack = 0.01
            # The old writer used whole-second website metadata for its final end.
            # Accept that specific rounding only when the unchanged metadata confirms it.
            try:
                old_duration = json.loads((d / "meta.json").read_text(encoding="utf-8")).get("duration")
                last = data[-1] if isinstance(data, list) and data else None
                last_end = last[1] if isinstance(last, (list, tuple)) and len(last) == 3 else None
                if (
                    type(old_duration) in (int, float) and math.isfinite(old_duration)
                    and old_duration == math.ceil(duration) and 0 < old_duration - duration < 1
                    and type(last_end) in (int, float) and last_end == old_duration
                ):
                    slack = old_duration - duration
            except (OSError, ValueError, AttributeError):
                pass  # Missing/invalid metadata never relaxes transcript validation.
            return transcript_lines(data, duration, cache.name, slack), (
                "cached historical stt.json (original ASR/language not recorded; not retranscribed)"
            )
        if (
            not isinstance(data, dict) or data.get("command") != WHISPERMLX
            or data.get("model") != ASR_MODEL or data.get("language") not in ("auto", "ko", "en")
        ):
            raise RuntimeError("stt.whispermlx.json has invalid ASR provenance; cache left unchanged")
        if lang != "auto" and data["language"] != lang:
            raise RuntimeError(
                "stt.whispermlx.json language differs from --lang; use a new --out directory to retranscribe"
            )
        lines = transcript_lines(data.get("lines"), duration, cache.name)
        return lines, (
            f"cached {ASR_PACKAGE} {ASR_MODEL} (stt.whispermlx.json; language={data['language']}; whole-audio segments)"
        )

    with tempfile.TemporaryDirectory(dir=d, prefix=".stt-") as temporary:
        work = Path(temporary)
        cmd = [
            *WHISPERMLX, str(video), "--model", ASR_MODEL,
            "--no_align", "--output_format", "json", "--output_dir", str(work),
            "--print_progress", "False", "--verbose", "False",
        ]
        if lang != "auto":
            cmd.extend(["--language", lang])
        try:
            result = run(cmd)
        except (OSError, UnicodeError):
            raise RuntimeError("whispermlx could not run; install uv and ffmpeg and retry") from None
        if result.returncode:
            raise RuntimeError(f"whispermlx transcription failed (exit {result.returncode}); no cache written")
        output = work / f"{video.stem}.json"
        if not output.is_file():
            raise RuntimeError("whispermlx produced no JSON output; no cache written")
        try:
            data = json.loads(output.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RuntimeError("whispermlx produced unreadable or invalid JSON; no cache written") from None
        if (
            not isinstance(data, dict) or not isinstance(data.get("segments"), list)
            or any(not isinstance(segment, dict) for segment in data["segments"])
        ):
            raise RuntimeError("whispermlx JSON has invalid segments; no cache written")
        lines = transcript_lines(
            [[s.get("start"), s.get("end"), s.get("text")] for s in data["segments"]],
            duration, "whispermlx", ASR_END_SLACK,
        )
        # 3.13.1 detects language when omitted, but its CLI overwrites output.language with en.
        # Record the requested mode, not that unreliable detected-language field.
        staged = work / "stt.whispermlx.json"
        with staged.open("w", encoding="utf-8") as handle:
            json.dump(
                {"command": WHISPERMLX, "model": ASR_MODEL, "language": lang, "lines": lines},
                handle, ensure_ascii=False, indent=1, allow_nan=False,
            )
        staged.replace(cache)
    return lines, f"new {ASR_PACKAGE} {ASR_MODEL} transcription (language={lang}; whole-audio segments)"


def video_id(url: str) -> str:
    # YouTube Shorts and watch URLs, or Instagram reel and post URLs (/reel/, /reels/, /p/, optionally after a handle).
    m = re.search(r"(?:shorts/|v=)([\w-]{11})", url) or re.search(
        r"instagram\.com/(?:[\w.]+/)?(?:reels?|p)/([\w-]+)", url
    )
    if not m:
        raise SystemExit(f"unsupported URL: {url}")
    return m.group(1)


def probe_duration(video: Path) -> float:
    try:
        r = run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(video)])
    except (OSError, UnicodeError):
        raise RuntimeError("ffprobe could not read reference duration; check ffmpeg installation and video.mp4") from None
    if r.returncode:
        raise RuntimeError(f"ffprobe reference duration failed (exit {r.returncode})")
    try:
        duration = float(r.stdout.strip())
    except ValueError:
        raise RuntimeError("ffprobe returned an invalid reference duration") from None
    if not math.isfinite(duration) or duration <= 0:
        raise RuntimeError("ffprobe returned an invalid reference duration")
    return duration


def analyze(url: str, root: Path, lang: str = "auto") -> dict:
    vid = video_id(url)
    d = root / vid
    d.mkdir(parents=True, exist_ok=True)
    meta = download(url, d, lang)
    # Metadata durations may be rounded or absent; validate ASR against the actual media.
    dur = probe_duration(d / "video.mp4")
    # Instagram reels may omit channel and view count in yt-dlp's metadata.
    channel = meta["channel"] or meta.get("uploader") or "?"
    views = f"{meta['view_count']:,}" if meta["view_count"] is not None else "알 수 없음"
    lines, transcript_source = transcribe(d / "video.mp4", d, dur, lang)
    (d / "transcript.md").write_text(
        f"# {meta['title']}\n\n- 채널: {channel}\n- 조회수: {views}\n- 길이: {dur:.0f}초\n"
        f"- 전사: {transcript_source} (교정 전, 보조 자막은 subs.srt)\n\n## 원문\n\n"
        + "\n".join(f"- `{s:05.2f}` {t}" for s, _, t in lines) + "\n", encoding="utf-8")
    bounds = cuts(d / "video.mp4", dur)
    lens = [round(b - a, 2) for a, b in zip(bounds, bounds[1:])]
    (d / "cuts.json").write_text(json.dumps({"bounds": bounds, "lengths": lens}, indent=1), encoding="utf-8")
    sheet(d / "video.mp4", [(a + b) / 2 for a, b in zip(bounds, bounds[1:])], d / "sheet_cuts.jpg")
    sheet(d / "video.mp4", [t + 0.5 for t in range(int(dur))], d / "sheet_1s.jpg", cols=10)
    text = " ".join(t for _, _, t in lines)
    syll = len(re.findall(r"[가-힣]", text))
    speech = (lines[-1][1] - lines[0][0]) if lines else 0
    srt = sorted(lens)
    stats = {
        "duration": dur,
        "transcript_source": transcript_source,
        "cuts": len(lens),
        "cut_len_median": statistics.median(lens) if lens else None,
        "cut_len_p25_p75": [srt[len(srt) // 4], srt[3 * len(srt) // 4]] if lens else None,
        "first_cut_len": lens[0] if lens else None,
        "hangul_syllables": syll,
        "syllables_per_sec": round(syll / speech, 2) if speech else None,
        "first_line": lines[0][2][:60] if lines else None,
    }
    (d / "stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"id": vid, "title": meta["title"], **stats}


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument(
        "--lang", choices=("auto", "ko", "en"), default="auto",
        help="reference speech language (default: auto-detect); existing transcripts are not overwritten",
    )
    ap.add_argument("urls", nargs="+")
    a = ap.parse_args()
    for url in a.urls:
        s = analyze(url, a.out.expanduser(), a.lang)
        print(json.dumps(s, ensure_ascii=False), file=sys.stderr)


if __name__ == "__main__":
    main()
