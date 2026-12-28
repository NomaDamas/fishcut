#!/usr/bin/env python3
"""Find when each listed item is spoken inside a narration sentence (for logo pops synced to speech).

TTS gives only sentence timings, so this uses WhisperX forced alignment (`whispermlx`, wav2vec2) for
word start times, then maps each item to its first word.

Measured on nomadamas-tips-01, cheaper routes fail: pauses sit inside words (로또, 코덱스 stop
consonants), and slicing + speech recognition both invents clipped words and drops them, off by up to
0.4s. The alignment matched hand-verified slices within 0.02s.

    item_timings.py --audio narration.wav --timings timings.json --items items.json --out item_timings.json
                    [--align align/narration.json]

`--align` is whispermlx JSON (default <project>/align/<name>.json). When missing it is created with
a pinned whispermlx through uvx (first run installs it, then it is cached):
    uvx --python 3.12 --exclude-newer 2026-08-15T18:31:37Z --from whispermlx==3.13.1 \
        whispermlx narration.wav --language ko --model large-v3-turbo --output_format json -o align

items.json: [{"seg": 4, "parts": ["케이티엑스 시간표", "로또", ...], "keys": ["ktx", "lotto", ...],
              "match": [null, "MIT", ...]}]
- `parts` cover the sentence in order (the last part may be the rest of the sentence).
- `keys` name the visual for each part; defaults to `parts`.
- `match` is the part's first word as the transcript writes it, when that differs from the spoken
  form (엠아이티 -> "MIT", 이십사 -> "24"). Default: the part's first word.
- A part takes the first later word equal to its key; with none, the first later word whose start
  is close to the key (홈택스 -> 홈텍스). So "재부팅" skips an earlier 재부팅하세요 for 재부팅.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
from difflib import SequenceMatcher
from pathlib import Path

MIN_RATIO = 0.5  # 홈택스 vs aligned 홈텍스 = 0.67; 코드 vs 코덱스에서 = 0.29
MAX_IDENTICAL_RUN = 8  # Flag ASR loops, not ordinary two- or three-word repetitions.


class InputError(ValueError):
    """Input cannot safely produce item timings."""


def norm(text: str) -> str:
    return re.sub(r"[^0-9A-Za-z가-힣]", "", text).lower()


def brief(text: str) -> str:
    return repr(text[:80] + ("..." if len(text) > 80 else ""))


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise InputError(
            f"{path}: invalid JSON at line {exc.lineno}, column {exc.colno}"
        ) from exc
    except (OSError, UnicodeError) as exc:
        raise InputError(f"{path}: cannot read UTF-8 JSON ({type(exc).__name__})") from exc
    except (ValueError, RecursionError) as exc:
        raise InputError(f"{path}: invalid JSON ({type(exc).__name__})") from exc


def time_span(data: dict) -> tuple[float, float] | None:
    start, end = data.get("start"), data.get("end")
    for value in (start, end):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        try:
            if not math.isfinite(value) or value < 0:
                return None
        except OverflowError:
            return None
    return (start, end) if end >= start else None


def _finite(value) -> float | None:
    """The value as a float when it is a finite JSON number (not a bool), else None. An int too large
    for a float is what the editor reads as Infinity, so it is not finite here either."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


def validate_item_timing_rows(rows, label: str = "item_timings.json") -> dict[str, dict]:
    """The rows of item_timings.json by key, or an InputError that names the first bad row.

    The one policy for the file (#493):
    - a JSON array of objects;
    - `key`: a nonempty string, unique in the file (a duplicate would resolve differently per reader);
    - `start`: a finite number at or above 0. This and `key` are all a time reference (`item:<key>`) needs,
      so rows that only have these are the legacy shape and stay valid;
    - when present (a null is not absent): `end` a finite number at or above 0 and not before `start`,
      `seg` an integer at or above 0, `text` and `word` strings.
    Other fields are kept as they are. This only reads: it never changes the rows or the file."""
    if not isinstance(rows, list):
        raise InputError(f"{label}: expected a JSON array")
    by_key: dict[str, dict] = {}
    for index, row in enumerate(rows):
        where = f"{label}: item[{index}]"
        if not isinstance(row, dict):
            raise InputError(f"{where} must be an object")
        key = row.get("key")
        if not isinstance(key, str) or not key:
            raise InputError(f"{where}.key must be a nonempty string")
        if key in by_key:
            raise InputError(f"{label}: duplicate item key {key!r}")
        start = _finite(row.get("start"))
        if start is None or start < 0:
            raise InputError(f"{where}.start must be a finite number at or above 0")
        if "end" in row:
            end = _finite(row["end"])
            if end is None or end < 0:
                raise InputError(f"{where}.end must be a finite number at or above 0 when present")
            if end < start:
                raise InputError(f"{where}.end must be at or after start")
        if "seg" in row:
            seg = _finite(row["seg"])
            if seg is None or seg < 0 or not seg.is_integer():
                raise InputError(f"{where}.seg must be an integer at or above 0 when present")
        for field in ("text", "word"):
            if field in row and not isinstance(row[field], str):
                raise InputError(f"{where}.{field} must be a string when present")
        by_key[key] = row
    return by_key


def check_repetition(align: Path, words: list[dict]) -> None:
    token, count, first_time = "", 0, None
    for word in words:
        current = norm(word["word"])
        if not current:  # Punctuation-only/empty words do not interrupt a run.
            continue
        if current != token:
            if count >= MAX_IDENTICAL_RUN:
                break
            token, count, first_time = current, 0, None
        count += 1
        if first_time is None:
            first_time = time_span(word)
    if count >= MAX_IDENTICAL_RUN:
        when = (
            f"first usable word time {first_time[0]:g}-{first_time[1]:g}s"
            if first_time is not None
            else "no usable word time"
        )
        raise InputError(
            f"{align}: suspicious alignment repetition: normalized token {brief(token)} "
            f"repeated {count} consecutive times (threshold {MAX_IDENTICAL_RUN}; {when}). "
            "Preserve the raw alignment; re-align the full narration into a new isolated "
            "review folder and listen to the source before using item timings. "
            "No automatic retry or transcript repair is performed."
        )


def words_of(align: Path) -> list[dict]:
    data = read_json(align)
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        raise InputError(f"{align}: expected an object with a segments array")
    raw_words = []
    for si, segment in enumerate(data["segments"]):
        if not isinstance(segment, dict) or not isinstance(segment.get("words", []), list):
            raise InputError(f"{align}: segments[{si}] must be an object with a words array")
        for wi, word in enumerate(segment.get("words", [])):
            if not isinstance(word, dict) or not isinstance(word.get("word"), str):
                raise InputError(f"{align}: segments[{si}].words[{wi}] needs a word string")
            raw_words.append(word)
    # Inspect the complete transcript before dropping untimed words or matching any items.
    check_repetition(align, raw_words)
    words = []
    for i, word in enumerate(raw_words):
        if "start" not in word:
            continue
        if time_span(word) is None:
            raise InputError(
                f"{align}: flattened word[{i}] needs finite nonnegative start/end times "
                "with end >= start (booleans are not times)"
            )
        words.append(word)
    if not words:
        raise InputError(f"{align}: no words with usable start/end times")
    return words


# The whispermlx build the reference alignments were made with, so word times reproduce.
WHISPERMLX = [
    "uvx",
    "--python",
    "3.12",
    "--exclude-newer",
    "2026-08-15T18:31:37Z",
    "--from",
    "whispermlx==3.13.1",
    "whispermlx",
]


def ensure_align(audio: Path, align: Path, lang: str = "ko") -> None:
    if align.exists():
        return
    align.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            *WHISPERMLX,
            str(audio),
            "--language",
            lang,
            "--model",
            "large-v3-turbo",
            # The default 30 s window made a 68 s narration repeat one word (fact-narration-openai-hf:
            # "The" 223 times, "다루가" 74 times); 15 s windows aligned it with no repeat (#37).
            "--chunk_size",
            "15",
            "--output_format",
            "json",
            "--output_dir",
            str(align.parent),
            "--print_progress",
            "False",
        ],
        check=True,
    )
    made = align.parent / f"{audio.stem}.json"
    if made != align:
        made.rename(align)


def rows_of(words: list[dict], timings: Path, items: Path) -> list[dict]:
    data = read_json(timings)
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        raise InputError(f"{timings}: expected an object with a segments array")
    segs = data["segments"]
    specs = read_json(items)
    if not isinstance(specs, list):
        raise InputError(f"{items}: expected an array of item specifications")
    rows = []
    for i, spec in enumerate(specs):
        where = f"{items}: item[{i}]"
        if not isinstance(spec, dict):
            raise InputError(f"{where} must be an object")
        seg = spec.get("seg")
        if isinstance(seg, bool) or not isinstance(seg, int) or not 0 <= seg < len(segs):
            raise InputError(f"{where}: seg must index an existing timings segment")
        s = segs[spec["seg"]]
        if not isinstance(s, dict) or time_span(s) is None:
            raise InputError(
                f"{timings}: segments[{seg}] needs finite nonnegative start/end times "
                "with end >= start (booleans are not times)"
            )
        parts = spec.get("parts")
        if not isinstance(parts, list) or any(not isinstance(p, str) for p in parts):
            raise InputError(f"{where}: parts must be an array of strings")
        keys = spec.get("keys", parts)
        match = spec.get("match")
        if match is None or match == []:
            match = [None] * len(parts)
        if not isinstance(keys, list) or not isinstance(match, list):
            raise InputError(f"{where}: keys and match must be arrays")
        if any(m is not None and not isinstance(m, str) for m in match):
            raise InputError(f"{where}: match entries must be strings or null")
        if not len(keys) == len(match) == len(parts):
            raise InputError(f"{where}: keys/match/parts lengths differ")
        # a word belongs to the sentence its midpoint falls in; TTS and aligner onsets differ by ~0.2s
        ws = [w for w in words if s["start"] <= (w["start"] + w["end"]) / 2 < s["end"]]
        starts, idx = [], -1
        for p, m in zip(parts, match):
            if not m and not p.split():
                raise InputError(f"{where}: an empty part needs a nonempty match string")
            key = norm(m or p.split()[0])
            if idx < 0:  # the sentence's first part starts at its first aligned word
                hit = 0 if ws else None
            else:
                cands = [
                    (
                        j,
                        SequenceMatcher(
                            None, norm(w["word"])[: len(key) + 1], key
                        ).ratio(),
                    )
                    for j, w in enumerate(ws)
                    if j > idx
                ]
                good = [j for j, r in cands if r >= MIN_RATIO]
                # the prefix ratio also takes a longer word that starts the same way: in
                # "꼭 재부팅하세요 재부팅 전에는" the part "재부팅 전에는" hit 재부팅하세요 (#663).
                # A word equal to the key is the part's own word, so it wins over an earlier near one.
                exact = [j for j in good if norm(ws[j]["word"]) == key]
                hit = exact[0] if exact else good[0] if good else None
            if hit is None:
                preview = ", ".join(brief(w["word"]) for w in ws[:8])
                if len(ws) > 8:
                    preview += ", ..."
                raise InputError(
                    f"{where}, seg {spec['seg']}: no aligned word for {brief(p)}; "
                    f"add `match`. words (up to 8): {preview}"
                )
            idx = hit
            starts.append((ws[hit]["start"], ws[hit]["word"]))
        for i, (p, k) in enumerate(zip(parts, keys)):
            st, word = starts[i]
            en = starts[i + 1][0] if i + 1 < len(parts) else s["end"]
            rows.append(
                {
                    "seg": spec["seg"],
                    "text": p,
                    "key": k,
                    "start": round(st, 3),
                    "end": round(en, 3),
                    "word": word,
                }
            )
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--audio", type=Path, required=True)
    ap.add_argument("--timings", type=Path, required=True)
    ap.add_argument("--items", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--align", type=Path)
    ap.add_argument("--lang", default="ko", help="narration language for alignment")
    a = ap.parse_args()

    align = a.align or a.audio.parent.parent.parent / "align" / f"{a.audio.stem}.json"
    try:
        ensure_align(a.audio, align, a.lang)
        words = words_of(align)
        rows = rows_of(words, a.timings, a.items)
        try:
            output = json.dumps(rows, ensure_ascii=False, indent=1).encode("utf-8")
        except (UnicodeError, ValueError, RecursionError) as exc:
            raise InputError(
                f"{a.out}: cannot serialize item timings ({type(exc).__name__})"
            ) from exc
        a.out.write_bytes(output)
    except (InputError, OSError) as exc:
        ap.exit(2, f"{ap.prog}: error: {exc}\n")
    for r in rows:
        print(
            f"{r['start']:7.2f}-{r['end']:6.2f} {r['key']}: {r['text']} (aligned: {r['word']})"
        )


if __name__ == "__main__":
    main()
