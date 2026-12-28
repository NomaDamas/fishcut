#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""GIPHY에서 움짤 후보를 찾아 한 장 시트로 비교하고, 고른 것을 시각 영역 크기 영상으로 받아 출처를 남깁니다.

    uv run scripts/tools/giphy_search.py search <out_dir> "shocked cartoon" "jaw drop"
    uv run scripts/tools/giphy_search.py pick <out_dir>/hits.json shocked_cartoon_1 \\
        <프로젝트 폴더>/media/giphy --key shock --size 1080x900 --seconds 8

키는 환경변수 GIPHY_API_KEY, 저장소 루트 .env, 키체인(`fishcut` 서비스) 순서로 읽고 값을 출력하지 않습니다.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pinned_ffmpeg
from envfile import api_key, missing_message

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[2]
ENV_SH = pinned_ffmpeg.ENV_SH
API = "https://api.giphy.com/v1"


def ffmpeg_hint(reset: bool) -> str:
    """What to run so the two variables point at the pinned build (pinned_ffmpeg.py); this tool is run directly, so env.sh stands in for ./fishcut."""
    return pinned_ffmpeg.hint(reset, ENV_SH)


# Match the export: one RGB -> BT.709 limited conversion, with all four output tags.
COLOR = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
TO_YUV = "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709"


def pinned_ffmpeg_problem() -> str:
    """One line naming each of FFMPEG and FFPROBE that is unset or not a path to an executable file, or "" (pinned_ffmpeg.py)."""
    return pinned_ffmpeg.problem(FFMPEG, FFPROBE, ENV_SH)


def require_pinned_ffmpeg() -> None:
    """Stop before any network or file work when ffmpeg or ffprobe cannot run, so it is not read as "0 hits"."""
    if problem := pinned_ffmpeg_problem():
        raise RuntimeError(problem)


def load_api_key(dotenv: Path = ROOT / ".env") -> str:
    """GIPHY_API_KEY from the environment, the repo-root .env, or the keychain (envfile.find_key). Never printed."""
    key = api_key("GIPHY_API_KEY", dotenv.parent)
    if not key:
        raise RuntimeError(missing_message("GIPHY_API_KEY"))
    return key


def slug(term: str) -> str:
    return re.sub(r"[^0-9a-z]+", "_", term.lower()).strip("_") or "gif"


def hits_from_response(term: str, data: dict) -> list[dict]:
    """One record per result: the label names it on the sheet and in `pick`."""
    hits = []
    for i, g in enumerate(data.get("data", [])):
        images = g.get("images", {})
        original = images.get("original", {}).get("mp4", "")
        preview = images.get("fixed_height", {}).get("mp4") or original
        if not original:
            continue
        hits.append(
            {
                "label": f"{slug(term)}_{i}",
                "search": term,
                "id": g.get("id", ""),
                "title": g.get("title", ""),
                "username": g.get("username", ""),
                "url": g.get("url", ""),
                "rating": g.get("rating", ""),
                "original_mp4": original,
                "preview_mp4": preview,
            }
        )
    return hits


def fetch_json(url: str) -> dict:
    # Errors are reported without the URL: it carries the key.
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"GIPHY API answered {e.code}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"GIPHY API unreachable: {e.reason}") from None


def download(url: str, out: Path) -> None:
    with urllib.request.urlopen(url, timeout=60) as r:
        out.write_bytes(r.read())


def duration(path: Path) -> float:
    out = subprocess.run(
        [
            FFPROBE,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            str(path),
        ],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
    ).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return 0.0


def make_sheet(hits: list[dict], out: Path, cols: int = 6) -> None:
    from PIL import Image, ImageDraw

    w, h = 300, 236
    rows = max(1, math.ceil(len(hits) / cols))
    sheet = Image.new("RGB", (w * cols, h * rows), "white")
    d = ImageDraw.Draw(sheet)
    for n, hit in enumerate(hits):
        x, y = (n % cols) * w, (n // cols) * h
        im = Image.open(hit["preview_png"]).convert("RGB")
        im.thumbnail((w - 6, h - 44))
        sheet.paste(im, (x + 3, y + 3))
        d.text((x + 4, y + h - 40), hit["label"], fill="red")
        d.text(
            (x + 4, y + h - 26),
            f"{hit['username'] or '-'} | {hit['loop_sec']:.1f}s",
            fill="black",
        )
        d.text((x + 4, y + h - 13), hit["title"][:44], fill="#555555")
    sheet.save(out, quality=85)


def search(out_dir: Path, terms: list[str], kind: str, limit: int, rating: str) -> Path:
    require_pinned_ffmpeg()
    key = load_api_key()
    prev = out_dir / "prev"
    prev.mkdir(parents=True, exist_ok=True)
    hits = []
    for term in terms:
        q = urllib.parse.urlencode(
            {"api_key": key, "q": term, "limit": limit, "rating": rating}
        )
        for hit in hits_from_response(term, fetch_json(f"{API}/{kind}/search?{q}")):
            mp4, png = prev / f"{hit['label']}.mp4", prev / f"{hit['label']}.png"
            try:
                download(hit["preview_mp4"], mp4)
                hit["loop_sec"] = duration(mp4)
                subprocess.run(
                    [
                        FFMPEG,
                        "-nostdin",
                        "-v",
                        "error",
                        "-y",
                        "-ss",
                        str(hit["loop_sec"] / 2),
                        "-i",
                        str(mp4),
                        "-frames:v",
                        "1",
                        str(png),
                    ],
                    stdin=subprocess.DEVNULL,
                    check=True,
                )
            except (OSError, urllib.error.URLError, subprocess.CalledProcessError) as e:
                print(f"skip {hit['label']}: {type(e).__name__}", file=sys.stderr)
                continue
            hit["preview_png"] = str(png)
            hits.append(hit)
    (out_dir / "hits.json").write_text(
        json.dumps(hits, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    sheet = out_dir / "sheet.jpg"
    if hits:
        make_sheet(hits, sheet)
    print(f"{len(hits)} hits -> {sheet if hits else out_dir / 'hits.json'}")
    return sheet


def loop_count(seconds: float, loop_sec: float) -> int:
    """Extra plays (`-stream_loop`) so a short loop lasts `seconds`."""
    if loop_sec <= 0:
        return 0
    return max(0, math.ceil(seconds / loop_sec) - 1)


def upsert_source(path: Path, record: dict) -> list[dict]:
    rows = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
    rows = [r for r in rows if r.get("key") != record["key"]] + [record]
    path.write_text(
        json.dumps(rows, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    return rows


def fit_filter(w: int, h: int, bg: str) -> str:
    """Fit the clip inside w x h. 'blur' fills the empty bands with a blurred cover crop of the same clip."""
    # Decode with the source matrix/range, not the output tags. Untagged YUV uses
    # FFmpeg/libswscale's BT.601 limited convention; RGB is full range. Full chroma
    # interpolation and accurate rounding avoid the fast YUV -> RGB path's bias.
    decode = (
        ":flags=bicubic+full_chroma_int+accurate_rnd"
        ":in_color_matrix=auto:in_range=auto:out_range=full"
    )
    if bg == "blur":
        # boxblur needs planar RGB. All three planes are full-sized, so the
        # kernel is bounded by the canvas, not by subsampled YUV chroma. Keep
        # the intended radius 40, strictly below half the smallest dimension.
        radius = min(40, (min(w, h) - 1) // 2)
        return (
            "[0:v]fps=30,split[a][b];"
            f"[a]scale={w}:{h}:force_original_aspect_ratio=increase{decode},"
            f"format=rgb24,format=gbrp,crop={w}:{h},boxblur={radius}:4,format=rgb24[bg];"
            f"[b]scale={w}:{h}:force_original_aspect_ratio=decrease{decode},format=rgb24[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2:format=rgb,{TO_YUV}"
        )
    # Compose in RGB, then let COLOR and TO_YUV convert once to BT.709 limited.
    return (
        f"[0:v]fps=30,scale={w}:{h}:force_original_aspect_ratio=decrease{decode},format=rgb24,"
        f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color={bg},{TO_YUV}"
    )


def fill_label(bg: str) -> str:
    return "같은 움짤을 흐리게 깐 여백" if bg == "blur" else f"{bg} 여백"


def pick(
    hits_json: Path,
    label: str,
    dest: Path,
    key: str,
    size: str,
    seconds: float,
    bg: str,
) -> Path:
    require_pinned_ffmpeg()
    hit = next(
        (
            h
            for h in json.loads(hits_json.read_text(encoding="utf-8"))
            if h["label"] == label
        ),
        None,
    )
    if hit is None:
        raise SystemExit(f"no hit labeled {label} in {hits_json}")
    w, h = (int(v) for v in size.lower().split("x"))
    dest.mkdir(parents=True, exist_ok=True)
    raw, out = dest / f"{key}_raw.mp4", dest / f"gif_{key}.mp4"
    download(hit["original_mp4"], raw)
    loop_sec = duration(raw)
    loops = loop_count(seconds, loop_sec)
    subprocess.run(
        [
            FFMPEG,
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-stream_loop",
            str(loops),
            "-i",
            str(raw),
            "-filter_complex",
            fit_filter(w, h, bg),
            "-an",
            "-t",
            str(seconds),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            *COLOR,
            "-movflags",
            "+faststart",
            str(out),
        ],
        stdin=subprocess.DEVNULL,
        check=True,
    )
    upsert_source(
        dest / "source.json",
        {
            "key": key,
            "id": hit["id"],
            "title": hit["title"],
            "username": hit["username"],
            "url": hit["url"],
            "rating": hit["rating"],
            "search": hit["search"],
            "loop_sec": round(loop_sec, 3),
            "downloaded": datetime.date.today().isoformat(),
            "edit": f"-stream_loop {loops}, fps=30, {w}x{h}에 맞춰 {fill_label(bg)}, 소리 없음, {seconds:g}초",
        },
    )
    print(f"{out}\nsource: {dest / 'source.json'}")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("search", help="후보를 받아 hits.json과 sheet.jpg를 만든다")
    s.add_argument("out_dir", type=Path)
    s.add_argument("terms", nargs="+", help="영어 검색어. 문장마다 2개쯤")
    s.add_argument(
        "--kind",
        choices=["gifs", "stickers"],
        default="gifs",
        help="UI 요소(좋아요 버튼 등)는 stickers",
    )
    s.add_argument("--limit", type=int, default=8)
    s.add_argument("--rating", default="g")
    p = sub.add_parser(
        "pick",
        help="고른 후보를 시각 영역 크기 영상으로 받고 source.json에 출처를 남긴다",
    )
    p.add_argument("hits", type=Path, help="search가 만든 hits.json")
    p.add_argument("label", help="시트에 빨간 글씨로 적힌 라벨")
    p.add_argument("dest", type=Path, help="<프로젝트 폴더>/media/giphy")
    p.add_argument(
        "--key", required=True, help="파일 이름. gif_<key>.mp4가 된다"
    )
    p.add_argument("--size", default="1080x900", help="시각 영역 크기")
    p.add_argument("--seconds", type=float, default=8.0)
    p.add_argument(
        "--bg",
        default="blur",
        help="비율이 다를 때 빈 곳을 채우는 방법. blur는 같은 움짤을 꽉 채워 흐리게 깔고, 색 이름이나 #rrggbb는 그 색으로 채운다",
    )
    a = ap.parse_args()
    try:
        if a.cmd == "search":
            search(a.out_dir, a.terms, a.kind, a.limit, a.rating)
        else:
            pick(a.hits, a.label, a.dest, a.key, a.size, a.seconds, a.bg)
    except RuntimeError as e:
        raise SystemExit(str(e)) from None


if __name__ == "__main__":
    main()
