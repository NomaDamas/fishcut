#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["librosa>=0.10", "numpy", "pyloudnorm"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""Build, review, and merge the shared audio index (sound effects and BGM).

Subcommands:
    build  --kind sfx|bgm --src DIR_OR_FILE... --lib LIBRARY
                                     copy into the library, extract features, update index.jsonl
    board  --lib LIBRARY             write audio/board.html for listening review
    add    --kind sfx|bgm --src FILE... --lib LIBRARY [--license L] [--memo M] [--keep-start]
                                     append new sounds with the next free ids; nothing else is renumbered or moved.
                                     The original is kept in LIBRARY/audio/src/<kind>/; a later sfx build passes that
                                     folder with the bundle (--src <bundle> LIBRARY/audio/src/sfx) to keep them
    replace --id SFX_ID --src FILE --lib LIBRARY [--memo M]
                                     swap the audio of one sound effect: same id and path, review fields and usage
                                     notes kept, measured fields and wave redone. The audio pack needs a new tag after
    board  --lib LIBRARY             write audio/board.html for listening review
    merge  --lib LIBRARY --review F  apply review JSON exported from the board

Originals are never modified. Sound effects become normalized wav copies under LIBRARY/audio/sfx/;
BGM files are copied byte-for-byte under LIBRARY/audio/bgm/ (no re-encode). Files are named `nnn_이름`.
A file keeps its id across builds (matched by its source); only files new to the index get the next free numbers,
because projects name sounds by id (`bgm_009`) and a renumbered id silently plays another sound.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

import librosa
import numpy as np
import pyloudnorm as pyln
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

AUDIO_EXT = {".mp3", ".wav", ".m4a", ".mp4", ".aac", ".flac", ".ogg"}
SR = 48000

USE_FOR = [
    "transition",
    "pop",
    "impact",
    "comic",
    "notify",
    "tension",
    "crowd",
    "voice_meme",
    "bed",
    "ui",
]
BGM_USE_FOR = ["playful", "quirky", "upbeat", "calm", "tense", "dramatic", "sad"]
VOCAB = {"sfx": USE_FOR, "bgm": BGM_USE_FOR}
TIERS = ["core", "situational", "never"]

# Filename keywords -> use_for guess. Filenames carry Korean descriptions, so they are the strongest signal.
KEYWORDS = [
    (
        "transition",
        [
            "휙",
            "휘익",
            "쉭",
            "후욱",
            "훅",
            "넘기는",
            "화면전환",
            "뒤로감기",
            "빨리감기",
            "휘리릭",
            "쌩쌩",
            "스핀",
            "바람",
            "스크레치",
        ],
    ),
    (
        "pop",
        [
            "뽁",
            "뿅",
            "팝",
            "띠링",
            "띵",
            "뾰로롱",
            "뾰로로롱",
            "뾰옥",
            "뽀옹",
            "치링",
            "짜잔",
            "딩",
            "ding",
            "블록",
            "물방울",
            "등장",
            "짠",
        ],
    ),
    (
        "impact",
        [
            "boom",
            "폭발",
            "터지는",
            "펀치",
            "깨지는",
            "뚝배기",
            "둥(",
            "큰북",
            "천둥",
            "권총",
            "급브레이크",
        ],
    ),
    (
        "comic",
        [
            "띠용",
            "띠요용",
            "바운스",
            "카툰",
            "방귀",
            "푸직",
            "뚱뚜둥",
            "어이없",
            "뽀욕",
            "뻐꾹",
            "물음표",
            "띠동",
        ],
    ),
    (
        "notify",
        [
            "카톡",
            "삐",
            "알림",
            "캐셔",
            "철컥",
            "찰칵",
            "마우스클릭",
            "클릭",
            "빵빵",
            "문자",
        ],
    ),
    (
        "tension",
        [
            "싸이렌",
            "무서운",
            "공포",
            "째깍",
            "놀라는배경",
            "그런데말입니다",
            "슬픈",
            "사악",
            "귀뚜라미",
        ],
    ),
    ("crowd", ["환호", "웃음", "박수", "예~", "예에", "yeah", "와우"]),
    (
        "voice_meme",
        [
            "닥쳐",
            "왓더퍽",
            "개x끼",
            "노갓",
            "스파르타",
            "nope",
            "아윌비백",
            "머더뻐꺼",
            "이뭔개소리",
            "이건너무한",
            "으악",
            "아아악",
            "뜨헉",
            "헉",
            "허얽",
        ],
    ),
    ("ui", ["타이핑", "키보드", "마우스"]),
]


def run(cmd: list[str]) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def safe_name(name: str) -> str:
    """Readable, shell-friendly file name part: keep Korean and letters, drop quoting hazards."""
    name = re.sub(r"[\s(]+", "_", name)
    name = re.sub(r"[)!~?*\"'`/\\:.,]+", "", name)
    return re.sub(r"_+", "_", name).strip("_-") or "sfx"


def parse_name(path: Path) -> tuple[str, str, int | None]:
    """Return (series, display name, number) from names like '001_뽁.wav' or '16. 허얽!.mp3'."""
    # macOS stores Korean filenames as NFD; keyword matching needs NFC.
    stem = unicodedata.normalize("NFC", path.stem)
    m = re.match(r"^(\d{3})\s*[_.]?\s*(.*)$", stem)
    if m:
        return "a", m.group(2).strip(" _.") or stem, int(m.group(1))
    m = re.match(r"^(\d{1,2})\s*\.\s*(.*)$", stem)
    if m:
        return "b", m.group(2).strip(" _.") or stem, int(m.group(1))
    return "x", stem, None


def guess_use_for(name: str, duration: float) -> list[str]:
    low = name.lower()
    hits = [tag for tag, words in KEYWORDS if any(w.lower() in low for w in words)]
    if duration >= 6 and "bed" not in hits:
        hits.append("bed")
    return hits


def features(wav: Path) -> dict:
    y, sr = librosa.load(wav, sr=SR, mono=True)
    duration = len(y) / sr
    peak = float(np.max(np.abs(y))) or 1e-9
    hop = 256
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0]
    rms_db = librosa.amplitude_to_db(rms, ref=peak)
    times = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=hop)
    loud = np.where(rms_db > -40)[0]
    onset = float(times[loud[0]]) if len(loud) else 0.0
    impact = float(times[int(np.argmax(rms))])
    end = float(times[loud[-1]]) if len(loud) else duration
    lufs = None
    if duration >= 0.4:
        try:
            lufs = round(float(pyln.Meter(sr).integrated_loudness(y)), 1)
        except ValueError:
            lufs = None
    centroid = float(np.mean(librosa.feature.spectral_centroid(y=y, sr=sr)))
    bpm = None
    if duration >= 6:
        tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
        bpm = round(float(np.atleast_1d(tempo)[0]), 1)
    pcm_hash = hashlib.sha1(
        np.round(librosa.resample(y, orig_sr=sr, target_sr=8000), 2).tobytes()
    ).hexdigest()[:12]
    return {
        "duration": round(duration, 3),
        "onset": round(onset, 3),
        "impact": round(impact, 3),
        "tail": round(max(end - impact, 0.0), 3),
        "peak_db": round(float(20 * np.log10(peak)), 1),
        "lufs": lufs,
        "brightness_hz": round(centroid),
        "bpm": bpm,
        "audio_hash": pcm_hash,
    }


def parse_bgm_name(path: Path) -> tuple[str, str]:
    """YouTube Audio Library downloads are named 'Title - Artist.mp3'."""
    stem = unicodedata.normalize("NFC", path.stem)
    title, _, artist = stem.partition(" - ")
    return title.strip(), artist.strip()


def energy_curve(path: Path) -> list[float]:
    """Loudness per second, 0..1, so the board and scene planner can see where a track builds."""
    y, sr = librosa.load(path, sr=22050, mono=True)
    rms = librosa.feature.rms(y=y, frame_length=sr, hop_length=sr)[0]
    top = float(rms.max()) or 1e-9
    return [round(float(v) / top, 2) for v in rms]


def collect(sources: list[Path]) -> list[Path]:
    files: list[Path] = []
    for src in sources:
        if src.is_dir():
            files += [p for p in src.rglob("*") if p.is_file() and p.suffix.lower() in AUDIO_EXT]
        elif src.is_file():
            files.append(src)
        else:
            raise FileNotFoundError(src)
    return files


def src_label(path: Path, sources: list[Path]) -> str:
    """Where a file came from without this machine's prefix: <source folder name>/<relative path>."""
    for root in sources:
        if root.is_dir() and path.is_relative_to(root):
            return str(Path(root.name) / path.relative_to(root))
    return path.name


def stage(path: Path, kind_dir: Path, tmp_name: str, kind: str, keep_start: bool = False) -> tuple[str, str, Path]:
    """Copy one source into kind_dir under a temporary name: sfx as a trimmed 48 kHz wav, bgm byte for byte.
    keep_start keeps an sfx's quiet start (a riser swells out of it; trimming changes its length and timing)."""
    if kind == "sfx":
        _, name, _ = parse_name(path)
        tmp = kind_dir / f"{tmp_name}.wav"
        trim = [] if keep_start else ["-af", "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.005"]
        run([FFMPEG, "-nostdin", "-y", "-v", "error", "-i", str(path), "-vn", *trim,
             "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le", str(tmp)])
        return name, "", tmp
    name, artist = parse_bgm_name(path)
    tmp = kind_dir / f"{tmp_name}{path.suffix.lower()}"
    shutil.copy2(path, tmp)
    return name, artist, tmp


def draw_wave(audio: Path, wave_dir: Path, sid: str) -> Path:
    wave = wave_dir / f"{sid}.png"
    run([FFMPEG, "-nostdin", "-y", "-v", "error", "-i", str(audio),
         "-filter_complex", "showwavespic=s=600x80:colors=#4f8cff:split_channels=0",
         "-frames:v", "1", str(wave)])
    return wave


def place(item: dict, sid: str, lib: Path, kind: str, src: str, old: dict) -> dict:
    """Rename a staged file to `nnn_이름`, draw its wave and return its index row (review fields kept from `old`)."""
    kind_dir, wave_dir = lib / "audio" / kind, lib / "audio" / "waves"
    name, feat = item["name"], item["feat"]
    out = kind_dir / review_folder({**old, "kind": kind}) / f"{sid.split('_')[1]}_{safe_name(name)}{item['tmp'].suffix}"
    out.parent.mkdir(parents=True, exist_ok=True)
    item["tmp"].rename(out)
    wave = draw_wave(out, wave_dir, sid)
    row = {
        "id": sid,
        "kind": kind,
        "name": name,
        "src": src,
        "dup_srcs": item.get("dup_srcs", []),
        "path": str(out.relative_to(lib)),
        "wave": str(wave.relative_to(lib)),
        **feat,
        "use_for_auto": guess_use_for(name, feat["duration"]) if kind == "sfx" else [],
    }
    if kind == "bgm":
        row["artist"] = item["artist"]
        row["energy"] = energy_curve(out)
        # First second where the track reaches half of its peak loudness; skip quiet intros in a 30s short.
        row["suggested_start"] = next((i for i, v in enumerate(row["energy"]) if v >= 0.5), 0)
        row.setdefault("license", "youtube_audio_library")
    for key in ("tier", "use_for", "memo", "reviewed", "clap_tags", "clap_use_for", "license", "keep_start", "usage"):
        if key in old and not (key == "license" and old[key] == "unknown"):
            row[key] = old[key]
    row.setdefault("license", "unknown")
    row.setdefault("reviewed", False)
    print(f"{out.name}\t{feat['duration']:.2f}s", file=sys.stderr)
    return row


def id_number(sid: str) -> int:
    return int(sid.rsplit("_", 1)[1])


def write_index(index_path: Path, rows: list[dict]) -> None:
    order = {"sfx": 0, "bgm": 1}
    rows = sorted(rows, key=lambda r: (order.get(r.get("kind", "sfx"), 9), r["id"]))
    index_path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")


def build(sources: list[Path], lib: Path, kind: str = "sfx") -> None:
    kind_dir = lib / "audio" / kind
    # build empties kind_dir. After `./fishcut library link` it is a link to someone's own sound folder, and emptying
    # it deletes those files for good (#12), so a linked library is refused before anything changes.
    for p in (lib, lib / "audio", kind_dir):
        if p.is_symlink():
            raise SystemExit(f"{p} is a link to {p.readlink()}; build empties {kind_dir} and would delete the files "
                             f"there. Build into a library whose audio/{kind} is a real folder: remove the link (the "
                             f"files it points to stay) and pass that folder as --src")
    wave_dir = lib / "audio" / "waves"
    kind_dir.mkdir(parents=True, exist_ok=True)
    wave_dir.mkdir(parents=True, exist_ok=True)
    index_path = lib / "audio" / "index.jsonl"
    previous, others, known = {}, [], []
    if index_path.exists():
        for line in index_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                row = json.loads(line)
                if row.get("kind", "sfx") == kind:
                    previous[row["src"]] = row
                    previous.setdefault(Path(row["src"]).name, row)
                    known.append(id_number(row["id"]))
                else:
                    others.append(row)

    if kind == "sfx":
        series_order = {"a": 0, "b": 1, "x": 2}
        files = sorted(collect(sources),
                       key=lambda p: (series_order[parse_name(p)[0]], parse_name(p)[2] or 0, p.name))
    else:
        files = sorted(collect(sources), key=lambda p: parse_bgm_name(p)[0].lower())
    inside = [p for p in files if p.resolve().is_relative_to(kind_dir.resolve())]
    if inside:
        raise SystemExit(f"sources must live outside {kind_dir} (it is cleared on build): {inside[0]}")
    for stale in [p for p in kind_dir.rglob("*") if p.is_file()] + list(wave_dir.glob(f"{kind}_*.png")):
        stale.unlink()

    # Pass 1: stage every source and fingerprint it, so duplicates get no number.
    items, first_by_hash = [], {}
    for i, path in enumerate(files):
        known_row = previous.get(src_label(path, sources)) or previous.get(str(path)) or previous.get(path.name, {})
        name, artist, tmp = stage(path, kind_dir, f"_tmp_{i:04d}", kind, known_row.get("keep_start", False))
        feat = features(tmp)
        dup = first_by_hash.get(feat["audio_hash"])
        if dup is not None:
            dup.setdefault("dup_srcs", []).append(src_label(path, sources))
            tmp.unlink()
            continue
        item = {"path": path, "name": name, "artist": artist, "tmp": tmp, "feat": feat}
        first_by_hash[feat["audio_hash"]] = item
        items.append(item)

    # Pass 2: a source already in the index keeps its id; new ones get numbers after the highest id ever indexed.
    olds = [previous.get(src_label(it["path"], sources)) or previous.get(str(it["path"])) or previous.get(it["path"].name, {})
            for it in items]
    kept = {id_number(o["id"]) for o in olds if o.get("id")}
    nxt = max(known, default=0) + 1
    rows, taken = [], set()
    for item, old in zip(items, olds):
        if old.get("id") and old["id"] not in taken:
            sid = old["id"]
        else:
            old = {}
            while nxt in kept:
                nxt += 1
            sid, nxt = f"{kind}_{nxt:03d}", nxt + 1
        taken.add(sid)
        rows.append(place(item, sid, lib, kind, src_label(item["path"], sources), old))
    print(f"skipped {len(files) - len(items)} duplicate sources", file=sys.stderr)

    write_index(index_path, others + rows)
    print(f"wrote {len(rows)} {kind} rows -> {index_path}")


def add(files: list[Path], lib: Path, kind: str, license: str | None = None, memo: str = "",
        keep_start: bool = False) -> None:
    """Append files to the index with the next free ids. Unlike build it empties nothing, so it also works on a
    library linked with `./fishcut library link`. The original goes to audio/src/<kind>/ so a later build keeps it."""
    kind_dir, src_dir = lib / "audio" / kind, lib / "audio" / "src" / kind
    (lib / "audio" / "waves").mkdir(parents=True, exist_ok=True)
    kind_dir.mkdir(parents=True, exist_ok=True)
    src_dir.mkdir(parents=True, exist_ok=True)
    index_path = lib / "audio" / "index.jsonl"
    rows = load_index(lib) if index_path.exists() else []
    hashes = {r.get("audio_hash"): r["id"] for r in rows if r.get("kind", "sfx") == kind}
    srcs = {r["src"] for r in rows if r.get("kind", "sfx") == kind}
    nxt = max((id_number(r["id"]) for r in rows if r.get("kind", "sfx") == kind), default=0) + 1
    added = 0
    for i, path in enumerate(files):
        if not path.is_file():
            raise FileNotFoundError(path)
        src = f"{kind}/{unicodedata.normalize('NFC', path.name)}"
        if src in srcs:
            raise SystemExit(f"{src} is already in the index; give the new file another name")
        name, artist, tmp = stage(path, kind_dir, f"_add_{i:04d}", kind, keep_start)
        feat = features(tmp)
        if feat["audio_hash"] in hashes:
            tmp.unlink()
            print(f"skip {path.name}: the same sound is {hashes[feat['audio_hash']]}", file=sys.stderr)
            continue
        kept = src_dir / path.name
        if not kept.exists():
            shutil.copy2(path, kept)
        sid = f"{kind}_{nxt:03d}"
        nxt += 1
        old = {"license": license} if license else {}
        if memo:
            old["memo"] = memo
        if keep_start and kind == "sfx":
            old["keep_start"] = True
        row = place({"name": name, "artist": artist, "tmp": tmp, "feat": feat}, sid, lib, kind, src, old)
        rows.append(row)
        hashes[feat["audio_hash"]] = sid
        srcs.add(src)
        added += 1
    write_index(index_path, rows)
    print(f"added {added} {kind} rows -> {index_path}")


def replace(sid: str, path: Path, lib: Path, memo: str | None = None) -> None:
    """Swap the audio of one sound effect in place. Projects name sounds by id and the review and usage notes are about
    this sound, so all of that stays; what was measured on the old audio is measured again. A linked folder is refused:
    it may be a verified pack cache or someone's own sounds."""
    kind_dir, src_dir = lib / "audio" / "sfx", lib / "audio" / "src" / "sfx"
    for p in (lib, lib / "audio", kind_dir):
        if p.is_symlink():
            raise SystemExit(f"{p} is a link to {p.readlink()}; replace rewrites a file there. Copy the sounds into a "
                             f"real folder first (the pack cache stays verified)")
    if not path.is_file():
        raise FileNotFoundError(path)
    index_path = lib / "audio" / "index.jsonl"
    rows = load_index(lib)
    row = next((r for r in rows if r["id"] == sid), None)
    if row is None or row.get("kind", "sfx") != "sfx":
        raise SystemExit(f"{sid} is not a sound effect in the index")
    if not (lib / row["path"]).is_file():
        raise SystemExit(f"{lib / row['path']} is not here to replace; install the audio into a real folder first")
    _, _, tmp = stage(path, kind_dir, "_replace", "sfx", row.get("keep_start", False))
    feat = features(tmp)
    same = next((r["id"] for r in rows if r is not row and r.get("kind", "sfx") == "sfx"
                 and r.get("audio_hash") == feat["audio_hash"]), None)
    if same:
        tmp.unlink()
        raise SystemExit(f"{path.name} is the same sound as {same}")
    # a later build reads the original under the name in `src`; the one it replaces is kept beside it, not as audio
    src_dir.mkdir(parents=True, exist_ok=True)
    kept = src_dir / Path(row["src"]).name
    if kept.exists() and kept.read_bytes() != path.read_bytes():
        kept.rename(kept.with_name(f"{kept.name}.replaced-{hashlib.sha256(kept.read_bytes()).hexdigest()[:8]}"))
    shutil.copy2(path, kept)
    tmp.replace(lib / row["path"])
    draw_wave(lib / row["path"], lib / "audio" / "waves", sid)
    row.update(feat)
    if memo is not None:
        row["memo"] = memo
    write_index(index_path, rows)
    print(f"replaced {sid} ({feat['duration']:.3f}s) -> {index_path}. The audio pack needs a new tag (packages/core/library/README.md)")


def review_folder(row: dict) -> str:
    """Folder under audio/<kind>/: reviewed files go to <primary use_for>/, unreviewed stay at the root."""
    if row.get("tier") not in TIERS:
        return ""
    if row["tier"] == "never":
        return "never"
    return (row.get("use_for") or ["unsorted"])[0]


def load_index(lib: Path) -> list[dict]:
    path = lib / "audio" / "index.jsonl"
    return [
        json.loads(l)
        for l in path.read_text(encoding="utf-8").splitlines()
        if l.strip()
    ]


def board(lib: Path) -> None:
    rows = load_index(lib)
    data = json.dumps(rows, ensure_ascii=False).replace("</", "<\\/")
    page = BOARD_TEMPLATE.replace("__DATA__", data).replace("__USE_FOR__", json.dumps(VOCAB))
    out = lib / "audio" / "board.html"
    out.write_text(page, encoding="utf-8")
    print(out)


def merge(lib: Path, review: Path) -> None:
    rows = load_index(lib)
    decisions = json.loads(review.read_text(encoding="utf-8"))
    by_id = {r["id"]: r for r in rows}
    changed = 0
    for sid, d in decisions.items():
        row = by_id.get(sid)
        if row is None:
            print(f"skip unknown id {sid}", file=sys.stderr)
            continue
        if d.get("tier") not in TIERS:
            continue
        row["tier"] = d["tier"]
        row["use_for"] = [u for u in d.get("use_for", []) if u in VOCAB[row.get("kind", "sfx")]]
        row["memo"] = d.get("memo", "")
        row["reviewed"] = True
        cur = lib / row["path"]
        dest = lib / "audio" / row.get("kind", "sfx") / review_folder(row) / cur.name
        if cur != dest and cur.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(cur, dest)
            row["path"] = str(dest.relative_to(lib))
        changed += 1
    (lib / "audio" / "index.jsonl").write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows),
        encoding="utf-8",
    )
    print(f"merged {changed} reviewed rows")


BOARD_TEMPLATE = r"""<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>오디오 검수 보드</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--fg:#1d1d1f;--mute:#6b6b70;--line:#e3e3e0;--acc:#2f6fef;--core:#1f9d55;--sit:#c98a00;--never:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--card:#1e1e21;--fg:#ececef;--mute:#9a9aa2;--line:#303035}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
header h1{font-size:16px;margin:0 12px 0 0}
button,select,input{font:inherit;color:inherit}
.btn{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:6px 10px;cursor:pointer}
.btn.primary{background:var(--acc);border-color:var(--acc);color:#fff}
.stat{color:var(--mute)}
main{padding:12px 16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:6px}
.card.focus{outline:2px solid var(--acc)}
.card[data-tier=core]{border-left:4px solid var(--core)}.card[data-tier=situational]{border-left:4px solid var(--sit)}.card[data-tier=never]{border-left:4px solid var(--never);opacity:.6}
.top{display:flex;gap:8px;align-items:center}
.play{width:34px;height:34px;border-radius:50%;border:none;background:var(--acc);color:#fff;cursor:pointer;flex:none}
.name{font-weight:600}.meta{color:var(--mute);font-size:12px}
.wave{width:100%;height:40px;object-fit:fill;border-radius:4px;background:#0001}
.row{display:flex;flex-wrap:wrap;gap:4px}
.chip{border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:12px;cursor:pointer;background:transparent}
.chip.on{background:var(--acc);border-color:var(--acc);color:#fff}
.tier.on[data-v=core]{background:var(--core);border-color:var(--core)}.tier.on[data-v=situational]{background:var(--sit);border-color:var(--sit)}.tier.on[data-v=never]{background:var(--never);border-color:var(--never)}
.memo{border:1px solid var(--line);border-radius:6px;padding:4px 6px;background:transparent}
.dup{color:var(--never);font-size:12px}
.help{color:var(--mute);font-size:12px;width:100%}
</style></head><body>
<header>
<h1>오디오 검수</h1>
<select id="kind" class="btn"><option value="all">효과음 + BGM</option><option value="sfx">효과음</option><option value="bgm">BGM</option></select>
<select id="filter" class="btn"><option value="all">전체</option><option value="todo">미검수</option><option value="core">자주 씀</option><option value="situational">필요할 때만</option><option value="never">안 씀</option></select>
<span class="stat" id="stat"></span>
<button class="btn primary" id="export">review.json 저장</button>
<button class="btn" id="copy">JSON 복사</button>
<div class="help">단축키: 방향키 이동, Space 재생/정지, 1 자주 씀, 2 필요할 때만, 3 안 씀. 입력은 이 브라우저에 자동 저장되고, 끝나면 review.json을 저장해 알려주세요.</div>
</header>
<main id="grid"></main>
<script>
const DATA = __DATA__;
const USE_FOR = __USE_FOR__;
const LABEL = {transition:"전환",pop:"등장/팝",impact:"충격/반전",comic:"코믹",notify:"알림/UI음",tension:"긴장/분위기",crowd:"환호/웃음",voice_meme:"음성 밈",bed:"배경 깔기",ui:"타이핑/클릭",playful:"장난/경쾌",quirky:"엉뚱/코믹",upbeat:"신남",calm:"잔잔",tense:"긴장",dramatic:"드라마틱",sad:"슬픔"};
const TIER = {core:"자주 씀",situational:"필요할 때만",never:"안 씀"};
const KEY = "sfx-review";
let state = {};
try { state = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) {}
for (const r of DATA) {
  if (!state[r.id]) state[r.id] = {tier: r.tier || "", use_for: r.use_for || (r.use_for_auto && r.use_for_auto.length ? r.use_for_auto : (r.clap_use_for ? [r.clap_use_for] : [])), memo: r.memo || ""};
}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} stat(); };
const audio = new Audio();
let focus = 0;
function stat(){ const done = DATA.filter(r=>state[r.id].tier).length; document.getElementById("stat").textContent = `${done} / ${DATA.length} 검수`; }
function render(){
  const f = document.getElementById("filter").value;
  const grid = document.getElementById("grid"); grid.innerHTML = "";
  DATA.forEach((r,i)=>{
    const s = state[r.id];
    const k = document.getElementById("kind").value;
    if (k!=="all" && r.kind!==k) return;
    if (f==="todo" && s.tier) return;
    if (["core","situational","never"].includes(f) && s.tier!==f) return;
    const c = document.createElement("div"); c.className="card"; c.dataset.id=r.id; c.dataset.i=i; c.dataset.tier=s.tier;
    c.innerHTML = `<div class="top"><button class="play" title="재생">&#9654;</button><div><div class="name"></div><div class="meta">${r.id}${r.artist?` | ${r.artist}`:""} | ${r.kind==="bgm"?fmt(r.duration):r.duration+"s"}${r.kind==="sfx"?` | 임팩트 ${r.impact}s`:""}${r.lufs!=null?` | ${r.lufs} LUFS`:""}${r.bpm?` | ${r.bpm} BPM`:""}</div></div></div>
      <img class="wave" loading="lazy" src="${r.wave.replace(/^audio\//,"")}" alt="">
      ${r.dup_srcs&&r.dup_srcs.length?`<div class="dup">같은 소리 원본 ${r.dup_srcs.length}개 더 있음</div>`:""}
      <div class="row tiers">${Object.entries(TIER).map(([k,v])=>`<button class="chip tier ${s.tier===k?"on":""}" data-v="${k}">${v}</button>`).join("")}</div>
      <div class="row uses">${USE_FOR[r.kind||"sfx"].map(u=>`<button class="chip use ${s.use_for.includes(u)?"on":""}" data-v="${u}">${LABEL[u]||u}</button>`).join("")}</div>
      ${r.clap_tags?`<div class="meta">CLAP: ${r.clap_tags.join(", ")}</div>`:""}
      <input class="memo" placeholder="메모 (예: 반전 직전에만)">`;
    c.querySelector(".name").textContent = r.name;
    c.querySelector(".memo").value = s.memo;
    c.querySelector(".play").onclick = ()=>play(r);
    c.querySelectorAll(".tier").forEach(b=>b.onclick=()=>{ s.tier = s.tier===b.dataset.v?"":b.dataset.v; save(); render(); });
    c.querySelectorAll(".use").forEach(b=>b.onclick=()=>{ const v=b.dataset.v; s.use_for = s.use_for.includes(v)? s.use_for.filter(x=>x!==v): [...s.use_for,v]; b.classList.toggle("on"); save(); });
    c.querySelector(".memo").oninput = e=>{ s.memo=e.target.value; save(); };
    c.onclick = ()=>setFocus(i, false);
    grid.appendChild(c);
  });
  setFocus(focus, false);
}
function fmt(sec){ return Math.floor(sec/60)+":"+String(Math.round(sec%60)).padStart(2,"0"); }
function play(r){ audio.pause(); audio.src = r.path.replace(/^audio\//,""); audio.currentTime=0; audio.play(); }
function cards(){ return [...document.querySelectorAll(".card")]; }
function setFocus(i, scroll=true){
  const cs = cards(); if (!cs.length) return;
  let idx = cs.findIndex(c=>+c.dataset.i===i); if (idx<0) idx=0;
  cs.forEach(c=>c.classList.remove("focus")); cs[idx].classList.add("focus"); focus=+cs[idx].dataset.i;
  if (scroll) cs[idx].scrollIntoView({block:"nearest"});
}
document.addEventListener("keydown", e=>{
  if (e.target.tagName==="INPUT") return;
  const cs = cards(); const idx = cs.findIndex(c=>+c.dataset.i===focus);
  const cols = Math.max(1, Math.round(document.getElementById("grid").clientWidth / 350));
  const move = d=>{ const n = cs[Math.min(cs.length-1, Math.max(0, idx+d))]; if (n){ setFocus(+n.dataset.i); play(DATA[+n.dataset.i]); } };
  if (e.key==="ArrowRight") move(1); else if (e.key==="ArrowLeft") move(-1);
  else if (e.key==="ArrowDown") move(cols); else if (e.key==="ArrowUp") move(-cols);
  else if (e.key===" ") { e.preventDefault(); if (!audio.paused) audio.pause(); else play(DATA[focus]); }
  else if (["1","2","3"].includes(e.key)) { state[DATA[focus].id].tier = ["core","situational","never"][+e.key-1]; save(); render(); move(1); }
  else return;
  e.preventDefault();
});
const payload = ()=>JSON.stringify(state, null, 1);
document.getElementById("export").onclick = ()=>{ const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob([payload()],{type:"application/json"})); a.download="review.json"; a.click(); };
document.getElementById("copy").onclick = ()=>navigator.clipboard.writeText(payload());
document.getElementById("filter").onchange = render;
document.getElementById("kind").onchange = render;
stat(); render();
</script></body></html>
"""


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--kind", choices=["sfx", "bgm"], default="sfx")
    b.add_argument("--src", type=Path, nargs="+", required=True)
    b.add_argument("--lib", type=Path, required=True)
    ad = sub.add_parser("add")
    # originals go to audio/src/<kind>/. bgm builds read that folder back; an sfx build must list it after the bundle
    ad.add_argument("--kind", choices=["sfx", "bgm"], default="bgm")
    ad.add_argument("--src", type=Path, nargs="+", required=True)
    ad.add_argument("--lib", type=Path, required=True)
    ad.add_argument("--license", help="license key written to each new row, e.g. stable_audio_3_community")
    ad.add_argument("--memo", default="", help="note written to each new row")
    ad.add_argument("--keep-start", action="store_true",
                    help="sfx: keep the quiet start instead of trimming it (risers); later builds keep it too")
    re_ = sub.add_parser("replace")
    re_.add_argument("--id", required=True, help="the sound effect whose audio changes, e.g. sfx_128")
    re_.add_argument("--src", type=Path, required=True)
    re_.add_argument("--lib", type=Path, required=True)
    re_.add_argument("--memo", help="new note for the row; without it the note stays")
    bo = sub.add_parser("board")
    bo.add_argument("--lib", type=Path, required=True)
    m = sub.add_parser("merge")
    m.add_argument("--lib", type=Path, required=True)
    m.add_argument("--review", type=Path, required=True)
    a = ap.parse_args()
    if a.cmd == "build":
        build([p.expanduser() for p in a.src], a.lib.expanduser(), a.kind)
    elif a.cmd == "add":
        add([p.expanduser() for p in a.src], a.lib.expanduser(), a.kind, a.license, a.memo, a.keep_start)
    elif a.cmd == "replace":
        replace(a.id, a.src.expanduser(), a.lib.expanduser(), a.memo)
    elif a.cmd == "board":
        board(a.lib.expanduser())
    else:
        merge(a.lib.expanduser(), a.review.expanduser())


if __name__ == "__main__":
    main()
