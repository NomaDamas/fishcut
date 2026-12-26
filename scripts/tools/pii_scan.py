#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""영상과 이미지 속 글자를 macOS Vision으로 읽어 개인정보로 보이는 문자열을 찾습니다.

    ./fishcut pii <mp4 or folder>   # a render and the images to commit (./fishcut sets the pinned ffmpeg)
    ./fishcut pii <video|image|folder>... [--out DIR]
        [--start S] [--end S] [--all-frames] [--scale 2] [--allow REGEX]...

- 고칠 것(종료 코드 1): 이메일, 전화번호, 클라우드 저장소 주소(CloudFront, S3 등), 계정 ID(user_id=..., user_...),
  UUID, 글자와 숫자가 섞인 20자 이상 토큰
- 볼 것: 인터넷 주소, @계정. 화면에 일부러 넣은 값은 --allow 정규식으로 뺍니다.
- 영상은 앞에서 읽은 프레임과 거의 같은 프레임(ffmpeg mpdecimate)을 건너뜁니다. --all-frames는 전부 읽습니다.
- 폴더는 git이 커밋할 이미지(추적 중이거나 무시되지 않은 파일)만 읽습니다.
- 높이 약 10px보다 작은 글자는 읽지 못합니다. 작은 글자가 의심되면 --scale 2로 다시 읽습니다.
- 값은 가려서 찍고, 찾은 곳마다 빨간 상자를 그린 조각을 --out/hits/에 둡니다. 읽은 글자 전체는 --out/ocr.txt에
  남습니다. 이름은 정규식으로 찾을 수 없으니 이 파일에서 찾고, 얼굴은 찾지 못하니 프레임을 눈으로 봅니다.
  --out을 주지 않으면 임시 폴더에 씁니다.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

# Like capture_boxes.py, a tool run by hand must not leave imported-module caches in the checkout.
sys.dont_write_bytecode = True
import pinned_ffmpeg

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

OCR_WORKER = Path(__file__).resolve().with_name("ocr_lines.swift")
STILL_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".heic", ".bmp", ".tif", ".tiff"}
FOLDER_EXTS = STILL_EXTS | {".gif"}
TILE_ASPECT = 2  # Vision skips most lines of a page capture taller than this, so those are read in tiles
TILE_OVERLAP = 200

FIX, LOOK = "fix", "look"
DOT = r"[.,]"  # OCR sometimes reads the dot of a small address as a comma
CLOUD_HOSTS = [  # file hosting whose addresses carry account or bucket names
    "cloudfront.net", "amazonaws.com", "googleusercontent.com", "storage.googleapis.com",
    "firebasestorage.googleapis.com", "blob.core.windows.net", "r2.dev", "r2.cloudflarestorage.com",
    "supabase.co", "firebasestorage.app", "digitaloceanspaces.com", "backblazeb2.com", "utfs.io", "ufs.sh",
]
CLOUD = "|".join(DOT.join(map(re.escape, h.split("."))) for h in CLOUD_HOSTS)
PATTERNS = [  # (category, level, regex). Where matches overlap, the earlier category wins.
    ("email", FIX, re.compile(rf"[\w.%+-]+ ?@ ?[A-Za-z0-9-]+(?:{DOT}[A-Za-z0-9-]+)*{DOT}[A-Za-z]{{2,}}")),
    ("cloud-url", FIX, re.compile(rf"(?:https?\S*?//)?(?:[A-Za-z0-9-]+{DOT})*(?:{CLOUD})\S*", re.I)),
    ("account-id", FIX, re.compile(
        r"\b(?:user|account|acct|customer|client|org|owner|member|session|uid)[ _-]?id ?[:=] ?\S{4,}"
        r"|\b(?:user|usr|acct|cus|org|sess|uid)_[A-Za-z0-9]{8,}", re.I)),
    ("phone", FIX, re.compile(
        r"(?<!\d)(?:(?:\+82[ -]?1|01)[016789][ .-]?\d{3,4}[ .-]?\d{4}"
        r"|\+\d{1,3}[ -]?\(?\d{1,4}\)?[ .-]?\d{3,4}[ .-]?\d{3,4})(?!\d)")),
    ("uuid", FIX, re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)),
    ("token", FIX, re.compile(r"(?<![\w@-])[A-Za-z0-9_-]{20,}(?![\w-])")),
    ("url", LOOK, re.compile(
        r"\bhttps?[:;]?//\S+"
        r"|\b(?:[A-Za-z0-9-]+\.)+(?:com|net|org|io|ai|dev|app|co|kr|me|so|gg|tv|ly|xyz|sh|to|cc)\b(?:/\S*)?", re.I)),
    ("handle", LOOK, re.compile(r"(?<![\w.@])@[A-Za-z0-9_]{3,30}\b")),
]


def token_like(s: str) -> bool:
    """A long run of letters and digits, like an ID or a key, rather than a hyphenated slug."""
    digits = sum(c.isdigit() for c in s)
    letters = sum(c.isalpha() for c in s)
    return digits >= 4 and letters >= 4 and max(len(p) for p in re.split(r"[-_]", s)) >= 12


def id_like(s: str) -> bool:
    """The part after `user_` or `user_id=` has a digit, as generated IDs do and names in code do not."""
    return any(c.isdigit() for c in re.split(r"[:=_]", s, maxsplit=1)[-1])


CHECKS = {"token": token_like, "account-id": id_like}


def union(boxes):
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def find_hits(line: dict) -> list[tuple[str, str, str, tuple]]:
    """(category, level, value, box) for each match in one OCR line. The box covers the words of the match."""
    text, spans = "", []
    for word, *box in line.get("words") or [[line["text"], *line["box"]]]:
        if text:
            text += " "
        spans.append((len(text), len(text) + len(word), tuple(box)))
        text += word
    hits, taken = [], []
    for category, level, rx in PATTERNS:
        for m in rx.finditer(text):
            s, e = m.span()
            if any(s < te and ts < e for ts, te in taken):
                continue
            if category in CHECKS and not CHECKS[category](m.group(0)):
                continue
            taken.append((s, e))
            hits.append((category, level, m.group(0), union([b for ws, we, b in spans if ws < e and s < we])))
    return hits


def mask(category: str, value: str) -> str:
    """What the report prints: enough to tell findings apart, not the value."""
    v = re.sub(r"\s+", "", value)
    if category in ("url", "handle"):
        return v if len(v) <= 80 else v[:77] + "..."
    if category == "email":
        local, _, domain = v.partition("@")
        tld = re.search(rf"{DOT}[A-Za-z]+$", domain)
        return f"{local[:2]}***@{domain[:2]}***{tld.group(0) if tld else ''}"
    if category == "cloud-url":
        host = re.search(CLOUD, v, re.I)
        if not host:
            return "***"
        return ("***." if host.start() else "") + host.group(0) + ("/***" if "/" in v[host.end():] else "")
    return f"{v[:4]}*** ({len(v)} chars)"


def tiles(w: int, h: int) -> list[tuple[int, int, int, int]]:
    """(y0, y1, keep_from, keep_to) row bands. Overlapping bands keep a line only where its middle falls."""
    if w <= 0 or h <= 0:
        raise ValueError("image dimensions must be positive")
    tile = TILE_ASPECT * w
    overlap = min(TILE_OVERLAP, tile // 2)
    if h <= tile:
        return [(0, h, 0, h)]
    bands, y0 = [], 0
    while True:
        y1 = min(h, y0 + tile)
        bands.append((y0, y1, y0 + overlap // 2 if y0 else 0,
                      y1 - (overlap - overlap // 2) if y1 < h else h))
        if y1 == h:
            return bands
        y0 = y1 - overlap


class Vision:
    """Swift workers that read gray frames with macOS Vision, one frame at a time each."""

    def __init__(self, workers: int):
        self.idle: queue.Queue = queue.Queue()
        self.procs = [
            subprocess.Popen(["swift", str(OCR_WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            for _ in range(workers)
        ]
        for p in self.procs:
            self.idle.put(p)

    def read(self, gray: bytes, w: int, h: int) -> list[dict]:
        lines = []
        for y0, y1, keep_from, keep_to in tiles(w, h):
            for line in self._read(gray[y0 * w : y1 * w], w, y1 - y0):
                line["box"] = [line["box"][0], line["box"][1] + y0, line["box"][2], line["box"][3] + y0]
                line["words"] = [[t, x0, a + y0, x1, b + y0] for t, x0, a, x1, b in line["words"]]
                if keep_from <= (line["box"][1] + line["box"][3]) / 2 < keep_to:
                    lines.append(line)
        return lines

    def _read(self, gray: bytes, w: int, h: int) -> list[dict]:
        p = self.idle.get()
        try:
            p.stdin.write(b"%d %d\n" % (w, h) + gray)
            p.stdin.flush()
            out = p.stdout.readline()
        except OSError:  # the worker is gone
            out = b""
        finally:
            self.idle.put(p)
        if not out:
            raise RuntimeError(f"the OCR worker stopped; run `swift {OCR_WORKER}` to see why")
        result = json.loads(out)
        if result.get("error"):
            raise RuntimeError(f"OCR failed on a {w}x{h} frame: {result['error']}")
        return result["lines"]

    def close(self):
        for p in self.procs:
            if p.stdin:
                p.stdin.close()
        for p in self.procs:
            p.wait()


@dataclass
class Hit:
    category: str
    level: str
    value: str
    box: tuple  # source pixels


@dataclass
class Frame:
    pos: int  # order among the frames read from one input
    time: float | None  # seconds into the input; None for a still image
    text: str
    hits: list[Hit]
    allowed: int = 0


@dataclass
class Run:
    """One finding: text that looks personal in about the same place over consecutive frames read."""

    source: str
    level: str  # fix if any of its text is a fix category
    start: float | None
    end: float | None
    box: tuple  # everything it covered, source pixels
    kinds: list[str] = field(default_factory=list)
    values: dict = field(default_factory=dict)  # level -> masked values
    frames: int = 0
    last: tuple = ()  # (pos, box) in the latest frame read with it
    shot: tuple = ()  # (time, box) of the frame where it covers the most, for the picture
    image: str | None = None

    def shown_values(self) -> list[str]:
        return self.values.get(self.level, [])  # a fix finding never prints the address around it


ORDER = [c for c, _, _ in PATTERNS]


def area(b) -> int:
    return (b[2] - b[0]) * (b[3] - b[1])


def near(a, b) -> bool:
    """Whether box b is where box a was, give or take the motion between two frames read."""
    h = a[3] - a[1]
    px, py = max(40, 2 * h), max(12, h)
    return a[0] - px <= b[2] and b[0] <= a[2] + px and a[1] - py <= b[3] and b[1] <= a[3] + py


def group_runs(source: str, frames: list[Frame], end: float | None) -> list[Run]:
    """Hits in about the same place over consecutive frames read make one finding, whatever their kind:
    an address typed out letter by letter reads as a url, then an id, then a cloud url. A frame skipped
    as a near duplicate shows what the frame read before it shows, so a finding lasts from the first
    frame read with it to the next frame read without it."""
    runs, live = [], []
    for fr in sorted(frames, key=lambda f: f.pos):
        touched = []
        for hit in fr.hits:
            run = next((r for r in live if near(r.last[1], hit.box)), None)
            if run is None:
                run = Run(source, hit.level, fr.time, None, hit.box)
                live.append(run)
                runs.append(run)
            if run.last and run.last[0] == fr.pos:
                run.last = (fr.pos, union([run.last[1], hit.box]))
            else:
                run.last = (fr.pos, hit.box)
                run.frames += 1
                touched.append(run)
            run.box = union([run.box, hit.box])
            run.level = FIX if FIX in (run.level, hit.level) else hit.level
            if hit.category not in run.kinds:
                run.kinds = sorted(run.kinds + [hit.category], key=ORDER.index)
            bucket = run.values.setdefault(hit.level, [])
            if (shown := mask(hit.category, hit.value)) not in bucket and len(bucket) < 3:
                bucket.append(shown)
        for run in touched:
            if not run.shot or area(run.last[1]) > area(run.shot[1]):
                run.shot = (fr.time, run.last[1])
        for r in [r for r in live if r.last[0] != fr.pos]:
            r.end = fr.time
            live.remove(r)
    for r in live:
        r.end = end
    return merge_runs(runs)


def merge_runs(runs: list[Run], gap: float = 0.5) -> list[Run]:
    """Join findings of one video with the same values when one starts within `gap` seconds of the
    last one's end, as moving text drifts from one place to the next. Findings to look at also join
    while they overlap; findings to fix that overlap stay apart, as each place needs its own mask."""
    out: list[Run] = []
    for r in sorted(runs, key=lambda r: (r.start is None, r.start or 0.0)):
        prev = next((p for p in reversed(out) if r.start is not None and p.start is not None
                     and p.level == r.level and p.shown_values() == r.shown_values()
                     and (p.end is None or r.start - p.end <= gap)
                     and (r.level != FIX or p.end is None or r.start >= p.end)), None)
        if prev is None:
            out.append(r)
            continue
        prev.end = None if None in (prev.end, r.end) else max(prev.end, r.end)
        prev.box = union([prev.box, r.box])
        prev.frames += r.frames
        prev.kinds = sorted(set(prev.kinds) | set(r.kinds), key=ORDER.index)
        if area(r.shot[1]) > area(prev.shot[1]):
            prev.shot = r.shot
    return out


def span(r: Run) -> str:
    if r.start is None:
        return ""
    return f"{r.start:.2f}-" + ("" if r.end is None else f"{r.end:.2f}") + "s"


def committable_images(folder: Path) -> list[Path]:
    """Images under `folder` that git would commit: tracked, or untracked and not ignored."""
    res = subprocess.run(["git", "-C", str(folder), "ls-files", "-co", "--exclude-standard", "-z", "--", "."],
                         capture_output=True, stdin=subprocess.DEVNULL, check=False)
    if res.returncode == 0:
        names = [folder / n for n in res.stdout.decode().split("\0") if n]
    else:
        names = list(folder.rglob("*"))
    return sorted(p for p in names if p.suffix.lower() in FOLDER_EXTS and p.is_file())


def probe(path: Path) -> tuple[int, int, float | None]:
    res = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height:format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, stdin=subprocess.DEVNULL, check=False)
    info = json.loads(res.stdout or "{}") if res.returncode == 0 else {}
    if not info.get("streams"):
        raise RuntimeError(f"{path}: no picture ({res.stderr.strip() or 'ffprobe found no video stream'})")
    s, duration = info["streams"][0], info.get("format", {}).get("duration")
    return int(s["width"]), int(s["height"]), float(duration) if duration not in (None, "N/A") else None


def scan(path: Path, label: str, a, vision: Vision, pool: ThreadPoolExecutor) -> tuple[list[Frame], float | None]:
    """Read the frames of one input. Frames stream from ffmpeg as raw gray pixels, so nothing goes to disk."""
    w, h, duration = probe(path)
    still = path.suffix.lower() in STILL_EXTS
    sw, sh = max(3, round(w * a.scale)), max(3, round(h * a.scale))
    vf = ([] if still or a.all_frames else ["mpdecimate"]) + ["showinfo", f"scale={sw}:{sh}:flags=lanczos", "format=gray"]
    cmd = [FFMPEG, "-nostdin", "-hide_banner", "-nostats"]
    if not still:
        cmd += (["-ss", str(a.start)] if a.start is not None else []) + (["-to", str(a.end)] if a.end is not None else [])
    cmd += ["-i", str(path), "-map", "0:v:0", "-vf", ",".join(vf), "-fps_mode", "vfr",
            "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    times, errors = [], []

    def drain():
        for raw in proc.stderr:
            line = raw.decode("utf-8", "replace").strip()
            if m := re.search(r"\bn:\s*\d+\s.*?\bpts_time:\s*(-?[\d.]+(?:e-?\d+)?)", line):
                times.append(float(m.group(1)))
            elif line:
                errors[:] = (errors + [line])[-4:]

    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    gate = threading.Semaphore(2 * a.jobs)  # frames waiting for OCR, so memory stays bounded
    futures = []

    def read_frame(pos: int, gray: bytes) -> Frame:
        try:
            lines = vision.read(gray, sw, sh)
        finally:
            gate.release()
        hits, allowed = [], 0
        for line in lines:
            for category, level, value, box in find_hits(line):
                if any(rx.search(value) for rx in a.allow):
                    allowed += 1
                    continue
                hits.append(Hit(category, level, value, tuple(round(v / a.scale) for v in box)))
        return Frame(pos, None, "\n".join(line["text"] for line in lines), hits, allowed)

    while len(gray := proc.stdout.read(sw * sh)) == sw * sh:
        gate.acquire()
        futures.append(pool.submit(read_frame, len(futures), gray))
    proc.wait()
    reader.join()
    if proc.returncode:
        raise RuntimeError(f"{label}: ffmpeg failed: {' | '.join(errors)}")
    frames = [f.result() for f in futures]
    if not still and len(times) != len(frames):
        raise RuntimeError(f"{label}: {len(frames)} frames but {len(times)} times from ffmpeg showinfo")
    offset = 0.0 if still or a.start is None else a.start
    for fr in frames:
        fr.time = None if still else offset + times[fr.pos]
    return frames, None if still else (a.end if a.end is not None else duration)


def draw(path: Path, still: bool, run: Run, out: Path) -> None:
    """The frame where a finding covers the most, at source resolution, cut around a red box."""
    t, (x0, y0, x1, y1) = run.shot
    w, h, _ = probe(path)
    m = max(80, 2 * (y1 - y0))
    cx0, cy0, cx1, cy1 = max(0, x0 - m), max(0, y0 - m), min(w, x1 + m), min(h, y1 + m)
    seek = [] if still else ["-ss", f"{max(0.0, t - 0.001):.3f}"]
    subprocess.run([FFMPEG, "-nostdin", "-v", "error", "-y", *seek, "-i", str(path), "-frames:v", "1", "-vf",
                    f"crop={cx1 - cx0}:{cy1 - cy0}:{cx0}:{cy0},format=rgb24,"
                    f"drawbox=x={x0 - cx0 - 4}:y={y0 - cy0 - 4}:w={x1 - x0 + 8}:h={y1 - y0 + 8}:color=red:t=3",
                    str(out)], stdin=subprocess.DEVNULL, capture_output=True, check=False)
    run.image = str(out) if out.exists() else None


def shown(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+", help="videos, images, or folders (images git would commit)")
    ap.add_argument("--out", help="folder for ocr.txt, report.json and hits/ (default: a new temporary folder)")
    ap.add_argument("--start", type=float, help="first second of the videos to read")
    ap.add_argument("--end", type=float, help="last second of the videos to read")
    ap.add_argument("--all-frames", action="store_true", help="read every frame, not only the frames that change")
    ap.add_argument("--scale", type=float, default=1.0, help="enlarge frames before reading (2 for small text)")
    ap.add_argument("--allow", action="append", default=[], metavar="REGEX", help="leave out matching values")
    ap.add_argument("--jobs", type=int, default=min(8, os.cpu_count() or 4), help="OCR workers (default 8)")
    a = ap.parse_args(argv)
    a.allow = [re.compile(x) for x in a.allow]
    if sys.platform != "darwin":
        print("pii_scan: reads text with macOS Vision, so it runs on macOS only", file=sys.stderr)
        return 2
    if problem := pinned_ffmpeg.problem(FFMPEG, FFPROBE):
        print(f"pii_scan: {problem}", file=sys.stderr)
        return 2
    if not shutil.which("swift"):
        print("pii_scan: swift not found; xcode-select --install", file=sys.stderr)
        return 2
    inputs = []
    for p in map(Path, a.paths):
        if not p.exists():
            print(f"pii_scan: no such file or folder: {p}", file=sys.stderr)
            return 2
        inputs += committable_images(p) if p.is_dir() else [p]
    out = Path(a.out) if a.out else Path(tempfile.mkdtemp(prefix="pii_scan_"))
    hits_dir = out / "hits"
    hits_dir.mkdir(parents=True, exist_ok=True)
    for old in hits_dir.glob("[0-9][0-9]*-*.png"):  # pictures of an earlier run into the same --out
        old.unlink()

    vision = Vision(a.jobs)
    runs, report, allowed, dump, failed = [], [], 0, [], []
    try:
        with ThreadPoolExecutor(a.jobs) as pool:
            for path in inputs:
                label = shown(path)
                try:
                    frames, end = scan(path, label, a, vision, pool)
                except RuntimeError as e:
                    failed.append(label)
                    print(f"pii_scan: {e}", file=sys.stderr)
                    continue
                allowed += sum(f.allowed for f in frames)
                report.append({"path": label, "still": path.suffix.lower() in STILL_EXTS, "frames_read": len(frames)})
                previous = None
                for fr in frames:
                    if fr.text and fr.text != previous:
                        dump.append(f"== {label}" + ("" if fr.time is None else f" {fr.time:.2f}s") + f"\n{fr.text}\n")
                    previous = fr.text
                found = group_runs(label, frames, end)
                for run in found:
                    n = len(runs) + 1
                    runs.append(run)
                    draw(path, path.suffix.lower() in STILL_EXTS, run, hits_dir / f"{n:02d}-{run.kinds[0]}.png")
    finally:
        vision.close()

    (out / "ocr.txt").write_text("\n".join(dump), encoding="utf-8")
    runs.sort(key=lambda r: (r.level != FIX, r.source, r.start or 0))
    rows = [{"source": r.source, "level": r.level, "kinds": r.kinds, "start": r.start, "end": r.end,
             "frames": r.frames, "box": r.box, "values": r.shown_values(), "image": r.image} for r in runs]
    (out / "report.json").write_text(json.dumps({"inputs": report, "allowed": allowed, "findings": rows},
                                                ensure_ascii=False, indent=1), encoding="utf-8")
    fix = [r for r in runs if r.level == FIX]
    for r in fix:  # each with its place, so it can be masked
        when = f" {span(r)} ({r.frames} frames)" if r.start is not None else ""
        print(f"fix   {', '.join(r.kinds)}: {', '.join(r.shown_values())}")
        print(f"      {r.source}{when} box ({r.box[0]},{r.box[1]})-({r.box[2]},{r.box[3]})")
        if r.image:
            print(f"      {shown(Path(r.image))}")
    look: dict[str, dict[str, list[str]]] = {}  # value -> source -> time spans
    for r in runs:
        if r.level != FIX:
            look.setdefault(", ".join(r.shown_values()), {}).setdefault(r.source, []).append(span(r))
    for value, sources in look.items():
        print(f"look  {value}: " + "; ".join(" ".join([src, *filter(None, spans)]) for src, spans in sources.items()))
    videos = ", ".join(f"{x['path']} {x['frames_read']} frames" for x in report if not x["still"])
    stills = sum(x["still"] for x in report)
    print(f"{len(fix)} to fix, {len(look)} to look at, {allowed} left out by --allow. "
          f"Read {videos + ', ' if videos else ''}{stills} images.")
    print(f"Pictures: {shown(hits_dir)}/  OCR text: {shown(out / 'ocr.txt')} (search it for names). "
          "Faces are not detected; look at the frames.")
    if failed:
        print(f"Not read: {', '.join(failed)}", file=sys.stderr)
        return 2
    return 1 if fix else 0


if __name__ == "__main__":
    sys.exit(main())
