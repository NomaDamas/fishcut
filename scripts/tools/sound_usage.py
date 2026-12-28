"""Per-sound usage notes: what a person or an agent learned about using a sound effect, kept on its index row.

A row's `usage` is a list of entries:

    {"note": "...", "start": [0.4, 0.5], "by": "person" | "agent", "at": "2026-11-06T15:20:00+09:00", "said": "..."}

- note: when to use the sound and why, in a sentence. Required.
- start: optional, where to start in the file in seconds, as [from, to] (the same number twice for one value). What it
  applies to is in the note. Nothing reads it into a mix: a project starts a sound late by trimming its segment, so a
  note never changes an export.
- by, at: who wrote the entry and when. An agent's note is a guess unless `said` holds the person's exact words.

Everyone can add. An agent changes and removes only agent notes, so a person's decision cannot turn into a guess; a
person can change any note, and the note is then theirs. The tier and review verdicts are not here: they stay person-only.

A sound of this computer's local kit (local_sounds.py) keeps its notes on its manifest row in the same shape: they are
about that file, and the manifest never leaves this computer.

This file owns these rules. `./fishcut library usage` calls it, always as an agent. Only the changed row's line of
index.jsonl is rewritten.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

import local_sounds

NOTE_MAX = 300
BY = ("person", "agent")
START = re.compile(r"\s*(\d+(?:\.\d+)?)\s*(?:[-~]\s*(\d+(?:\.\d+)?)\s*)?")


class UsageError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def entries(row: dict) -> list[dict]:
    """A row's notes. A usage that is not a list reads as none."""
    usage = row.get("usage")
    return usage if isinstance(usage, list) else []


def lines(row: dict) -> list[str]:
    """One readable line per note, for the CLI and `./fishcut library usage show`."""
    out = []
    for e in entries(row):
        who = f"{e.get('by')} {str(e.get('at', ''))[:10]}".strip()
        if e.get("said"):
            who += f', person said "{e["said"]}"'
        start = e.get("start")
        where = f"start {start[0]}-{start[1]}s: " if start and start[0] != start[1] else f"start {start[0]}s: " if start else ""
        out.append(f"[{who}] {where}{e.get('note', '')}")
    return out


def parse_start(value: object, duration: object = None) -> list[float] | None:
    """[from, to] from "0.45", "0.4-0.5", a number or a pair. None or "" is no start."""
    if value is None or value == "":
        return None
    if isinstance(value, str):
        m = START.fullmatch(value)
        pair = [float(m[1]), float(m[2] or m[1])] if m else None
    elif isinstance(value, (list, tuple)) and len(value) == 2:
        pair = list(value)
    else:
        pair = [value, value]
    if (not pair or any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in pair)
            or pair[0] < 0 or pair[0] > pair[1]):
        raise UsageError("INVALID", f"start is seconds into the file, like 0.45 or 0.4-0.5: {value!r}")
    if isinstance(duration, (int, float)) and pair[1] >= duration:
        raise UsageError("INVALID", f"start {pair[1]}s is past the end of the {duration}s sound")
    return [float(pair[0]), float(pair[1])]


def clean_note(note: object) -> str:
    # one line: index.jsonl is split on line breaks, and str.splitlines counts more of them than \\n
    text = " ".join(note.split()) if isinstance(note, str) else ""
    if not text:
        raise UsageError("INVALID", "a note needs text: when to use the sound and why")
    if len(text) > NOTE_MAX:
        raise UsageError("INVALID", f"a note is at most {NOTE_MAX} characters, this one has {len(text)}")
    return text


def _sources(index: Path) -> list[Path]:
    """The files that hold sound rows here: the shared index, then this computer's local manifest."""
    manifest = local_sounds.manifest_path()
    found = [f for f in (index, manifest) if f is not None and f.is_file()]
    if not found:
        raise UsageError("NOT_FOUND", f"no {index}; index your sounds first (packages/core/library/README.md)")
    return found


def _lines(file: Path) -> list[str]:
    return file.read_text(encoding="utf-8").splitlines(keepends=True)


def _change(index: Path, sid: str, change) -> dict:
    """Apply change(row) to one row and write that line only, whole, so a stop in the middle leaves the old file."""
    files = _sources(index)
    for file in files:
        text = _lines(file)
        for i, line in enumerate(text):
            if not line.strip():
                continue
            row = json.loads(line)
            if row.get("id") != sid:
                continue
            if row.get("usage") is not None and not isinstance(row["usage"], list):
                raise UsageError("INVALID", f"{sid} in {file} has a usage that is not a list of notes. Writing would lose "
                                 "it: make it a list first (packages/core/library/README.md)")
            change(row)
            if not row.get("usage"):
                row.pop("usage", None)
            text[i] = json.dumps(row, ensure_ascii=False) + "\n"
            tmp = file.with_name(f".{file.name}.{os.getpid()}.tmp")
            tmp.write_text("".join(text), encoding="utf-8")
            tmp.replace(file)
            return row
    raise UsageError("NOT_FOUND", f"{sid} is not in {' or '.join(map(str, files))}")


def _pick(row: dict, entry: int, by: str, expect_at: str | None) -> dict:
    notes = entries(row)
    if isinstance(entry, bool) or not 1 <= entry <= len(notes):
        raise UsageError("NOT_FOUND", f"{row['id']} has no note {entry}; it has {len(notes)}")
    note = notes[entry - 1]
    if expect_at is not None and note.get("at") != expect_at:
        raise UsageError("CONFLICT", f"note {entry} of {row['id']} changed since it was read; read it again")
    if by == "agent" and note.get("by") == "person":
        raise UsageError("FORBIDDEN", f"note {entry} of {row['id']} is a person's; an agent does not change it")
    return note


def _now(now: str | None) -> str:
    return now or time.strftime("%Y-%m-%dT%H:%M:%S%z")


def _check_by(by: str) -> None:
    if by not in BY:
        raise UsageError("INVALID", f"by is one of {', '.join(BY)}: {by!r}")


def add(index: Path, sid: str, *, note: str, start: object = None, said: str | None = None, by: str,
        now: str | None = None) -> dict:
    _check_by(by)
    text = clean_note(note)

    def change(row: dict) -> None:
        entry = {"note": text}
        if (where := parse_start(start, row.get("duration"))) is not None:
            entry["start"] = where
        entry |= {"by": by, "at": _now(now)}
        if said:
            entry["said"] = " ".join(said.split())
        row["usage"] = [*entries(row), entry]

    return _change(index, sid, change)


def edit(index: Path, sid: str, entry: int, *, note: str | None = None, start: object = None, by: str,
         expect_at: str | None = None, now: str | None = None) -> dict:
    """Change one note. start None keeps it and "" removes it. The note now is the editor's: by and at follow, and a
    person's edit drops `said`, since their own words are in the note now."""
    _check_by(by)
    if note is None and start is None:
        raise UsageError("INVALID", "nothing to change: give a note or a start")

    def change(row: dict) -> None:
        old = _pick(row, entry, by, expect_at)
        new = {"note": old.get("note") if note is None else clean_note(note)}
        where = old.get("start") if start is None else parse_start(start, row.get("duration"))
        if where is not None:
            new["start"] = where
        new |= {"by": by, "at": _now(now)}
        if by == "agent" and old.get("said"):
            new["said"] = old["said"]
        row["usage"][entry - 1] = new

    return _change(index, sid, change)


def remove(index: Path, sid: str, entry: int, *, by: str, expect_at: str | None = None) -> dict:
    _check_by(by)

    def change(row: dict) -> None:
        _pick(row, entry, by, expect_at)
        del row["usage"][entry - 1]

    return _change(index, sid, change)


def show(index: Path, ids: list[str] | None = None) -> list[dict]:
    """{id, name, kind, duration, usage} of these sounds, or of every sound that has notes, local ones included."""
    rows = [json.loads(line) for file in _sources(index) for line in _lines(file) if line.strip()]
    if ids:
        by_id = {r.get("id"): r for r in rows}
        if missing := [sid for sid in ids if sid not in by_id]:
            raise UsageError("NOT_FOUND", f"not in {index}: {', '.join(missing)}")
        rows = [by_id[sid] for sid in ids]
    else:
        rows = [r for r in rows if entries(r)]
    return [{k: r.get(k) for k in ("id", "name", "kind", "duration")} | {"usage": entries(r)} for r in rows]

