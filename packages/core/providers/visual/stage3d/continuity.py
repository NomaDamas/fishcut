#!/usr/bin/env python3
"""Continuity ledger: the world state of a video cut by cut, and the logic check that reads only the ledger.

The ledger is written before any shot is made and read by a person. Its schema is in
.agents/skills/fishcut/references/continuity-ledger.md. This check needs no renderer, so an ffmpeg,
HyperFrames or 3D project can run it alike. A renderer-side check (./fishcut 3d continuity) compares a running scene
with the same ledger, using fold() below so the two never disagree on what the ledger says.

    python3 packages/core/providers/visual/stage3d/continuity.py check <ledger.json> [--json]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SOURCES = {"reference", "user", "script", "inferred"}
ABSENT = "absent"  # the reserved place of a cast member that is nowhere in the scene
CAMERA = "camera"  # the reserved gaze target: the lens
TOP_KEYS = {"version", "fps", "tolerance", "cast", "places", "targets", "initial", "events", "cuts"}
CUT_KEYS = {"id", "beat", "why", "src", "cast", "offscreen", "state", "visible", "gaze", "speakers", "expression"}
EVENT_KEYS = {"id", "cut", "frame", "until", "field", "from", "to", "cause", "visible", "src"}


class Ledger:
    """A parsed ledger and every problem found in it. Problems are sentences a person can act on."""

    def __init__(self, data):
        self.data = data
        self.problems: list[str] = []
        self.fold: dict[str, dict] = {}
        self._check()

    def bad(self, msg: str) -> None:
        self.problems.append(msg)

    def _src(self, where: str, holder) -> None:
        src = holder.get("src") if isinstance(holder, dict) else None
        if src not in SOURCES:
            self.bad(f"{where}: src must be one of {', '.join(sorted(SOURCES))} (got {src!r}). Every fact says where it came from")

    def _names(self, where: str, key: str, items, *, required: bool = True) -> dict:
        if items is None and not required:
            return {}
        if not isinstance(items, dict):
            self.bad(f"{where}: {key} must be an object of names")
            return {}
        for name, v in items.items():
            if not isinstance(v, dict):
                self.bad(f"{where}: {key}.{name} must be an object with src")
                continue
            self._src(f"{where}: {key}.{name}", v)
        return items

    def _check(self) -> None:
        d = self.data
        if not isinstance(d, dict):
            self.bad("the ledger must be a JSON object")
            return
        for key in sorted(k for k in set(d) - TOP_KEYS if not k.startswith("_")):
            self.bad(f"unknown top-level key {key!r} (known: {', '.join(sorted(TOP_KEYS))}; notes start with _)")
        if d.get("version") != 1:
            self.bad(f"version must be 1 (got {d.get('version')!r})")
        if not (isinstance(d.get("fps"), int) and d["fps"] > 0):
            self.bad("fps must be a whole number above zero: event frames count at this rate from each cut's start")
        cast = self._names("ledger", "cast", d.get("cast"))
        places = self._names("ledger", "places", d.get("places"), required=False)
        targets = self._names("ledger", "targets", d.get("targets"), required=False)
        for name in set(cast) & (set(places) | set(targets)):
            self.bad(f"{name} is both a cast member and a place or target: a name means one thing")
        if ABSENT in places or CAMERA in targets or CAMERA in places:
            self.bad(f"{ABSENT!r} and {CAMERA!r} are reserved and are not declared")
        known_places = set(places) | {ABSENT}
        lookable = set(cast) | set(places) | set(targets) | {CAMERA}

        initial = d.get("initial")
        state: dict[str, object] = {}
        if not isinstance(initial, dict):
            self.bad("initial must map entity.field to {v, src}")
            initial = {}
        for field, fact in initial.items():
            if "." not in field:
                self.bad(f"initial.{field}: a state field is entity.field, such as lamp.power")
            if not (isinstance(fact, dict) and "v" in fact):
                self.bad(f"initial.{field}: give the value as {{\"v\": ..., \"src\": ...}}")
                continue
            self._src(f"initial.{field}", fact)
            state[field] = fact["v"]
        self._place_values("initial", {k: v for k, v in state.items()}, known_places, cast)

        cuts = d.get("cuts")
        if not (isinstance(cuts, list) and cuts and all(isinstance(c, dict) for c in cuts)):
            self.bad("cuts must be a non-empty list of objects")
            return
        order = {}
        for i, c in enumerate(cuts):
            cid = c.get("id")
            if not (isinstance(cid, str) and cid):
                self.bad(f"cut #{i + 1}: id must be non-empty text")
                continue
            if cid in order:
                self.bad(f"cut {cid}: the id is used twice")
            order.setdefault(cid, i)

        events = d.get("events", [])
        if not isinstance(events, list):
            self.bad("events must be a list")
            events = []
        by_cut: dict[str, list[dict]] = {}
        seen_ids = set()
        for i, e in enumerate(events):
            where = f"event {e.get('id', '#' + str(i + 1)) if isinstance(e, dict) else '#' + str(i + 1)}"
            if not isinstance(e, dict):
                self.bad(f"{where}: must be an object")
                continue
            for key in sorted(k for k in set(e) - EVENT_KEYS if not k.startswith("_")):
                self.bad(f"{where}: unknown key {key!r}")
            for key in ("id", "cut", "frame", "field", "from", "to", "cause", "visible"):
                if key not in e:
                    self.bad(f"{where}: {key} is missing")
            if e.get("id") in seen_ids:
                self.bad(f"{where}: the id is used twice")
            seen_ids.add(e.get("id"))
            self._src(where, e)
            if not (isinstance(e.get("cause"), str) and e["cause"].strip()):
                self.bad(f"{where}: cause must say what on screen makes the change happen")
            if not isinstance(e.get("visible"), bool):
                self.bad(f"{where}: visible must be true or false (is the cause seen in this cut?)")
            if not (isinstance(e.get("frame"), int) and e["frame"] >= 0):
                self.bad(f"{where}: frame must be a whole number from 0, counted from the cut's start")
            until = e.get("until", e.get("frame"))
            if not (isinstance(until, int) and isinstance(e.get("frame"), int) and until >= e["frame"]):
                self.bad(f"{where}: until must be a whole number at or after frame")
            if e.get("cut") not in order:
                self.bad(f"{where}: cut {e.get('cut')!r} is not a cut of this ledger")
                continue
            if e.get("field") not in state:
                self.bad(f"{where}: field {e.get('field')!r} has no initial value. Every state field starts in initial")
                continue
            by_cut.setdefault(e["cut"], []).append(e)

        for i, c in enumerate(cuts):
            cid = c.get("id")
            if not isinstance(cid, str) or not cid:
                continue
            where = f"cut {cid}"
            for key in sorted(k for k in set(c) - CUT_KEYS if not k.startswith("_")):
                self.bad(f"{where}: unknown key {key!r}")
            self._src(where, c)
            start = dict(state)
            mine = sorted(by_cut.get(cid, []), key=lambda e: (e.get("frame", 0), e.get("id", "")))
            for e in mine:
                if state.get(e["field"]) != e.get("from"):
                    self.bad(f"{where}: event {e['id']} changes {e['field']} from {e.get('from')!r}, but it is {state.get(e['field'])!r} here")
                state[e["field"]] = e.get("to")
            end = dict(state)
            changed = {e["field"] for e in mine}
            self._place_values(where, end, known_places, cast)

            members = self._list(where, "cast", c.get("cast"))
            offscreen = self._list(where, "offscreen", c.get("offscreen", []))
            for who in members + offscreen:
                if who not in cast:
                    self.bad(f"{where}: {who!r} is not in the ledger's cast ({', '.join(sorted(cast)) or 'none'})")
            for who in members:
                if start.get(f"{who}.place") == ABSENT and end.get(f"{who}.place") == ABSENT:
                    self.bad(f"{where}: {who} is in the cast of this cut, but the state puts {who} {ABSENT}")
            for who in set(members) & set(offscreen):
                self.bad(f"{where}: {who} is both in the cast and offscreen")

            st = c.get("state", {})
            if not isinstance(st, dict):
                self.bad(f"{where}: state must map entities to their fields and src")
                st = {}
            for entity, fields in st.items():
                if not isinstance(fields, dict):
                    self.bad(f"{where}: state.{entity} must be an object")
                    continue
                self._src(f"{where}: state.{entity}", fields)
                for name, v in fields.items():
                    if name in ("src", "note") or name.startswith("_"):
                        continue
                    field = f"{entity}.{name}"
                    if field not in start:
                        self.bad(f"{where}: {field} has no initial value. Every state field starts in initial")
                        continue
                    first, last = (v.get("first"), v.get("last")) if isinstance(v, dict) and set(v) == {"first", "last"} else (v, v)
                    if first != start[field]:
                        self.bad(f"{where}: {field} is {first!r} at the start, but the cut before leaves it {start[field]!r}"
                                 f"{self._since(field, cid, cuts, by_cut)}. A state changes only through a named event in the cut where it happens")
                    if last != end[field]:
                        how = "events in this cut leave it" if field in changed else "no event in this cut changes it from"
                        self.bad(f"{where}: {field} is {last!r} at the end, but {how} {end[field]!r}. Name the event that changes it, with its cause")
                    if first != last and field not in changed:
                        self.bad(f"{where}: {field} goes {first!r} -> {last!r} with no event in this cut")

            for name in self._list(where, "visible", c.get("visible", [])):
                if name not in members and name not in lookable - set(cast):
                    self.bad(f"{where}: visible {name!r} is neither in this cut's cast nor a place or target")
            gaze = c.get("gaze", {})
            if not isinstance(gaze, dict):
                self.bad(f"{where}: gaze must map a cast member to {{target, src}}")
                gaze = {}
            for who, g in gaze.items():
                if who not in members:
                    self.bad(f"{where}: gaze of {who!r}, who is not in this cut's cast")
                if not isinstance(g, dict):
                    self.bad(f"{where}: gaze.{who} must be an object with target and src")
                    continue
                self._src(f"{where}: gaze.{who}", g)
                for key in ("target", "first"):
                    if key not in g:
                        continue
                    t = g[key]
                    if t not in lookable:
                        self.bad(f"{where}: {who} looks at {t!r}, which is not a cast member, place, target or camera")
                    elif t == who:
                        self.bad(f"{where}: {who} looks at {who}")
                    elif t in cast and start.get(f"{t}.place") == ABSENT and end.get(f"{t}.place") == ABSENT:
                        self.bad(f"{where}: {who} looks at {t}, who is {ABSENT} in this cut")
                if "target" not in g:
                    self.bad(f"{where}: gaze.{who} needs a target")
            speakers = c.get("speakers", [])
            if not isinstance(speakers, list):
                self.bad(f"{where}: speakers must be a list, even for one speaker or none")
                speakers = []
            for who in speakers:
                if who not in members and who not in offscreen:
                    self.bad(f"{where}: speaker {who!r} is neither in this cut's cast nor listed offscreen")
            if len(set(speakers)) != len(speakers):
                self.bad(f"{where}: a speaker is listed twice")
            expr = c.get("expression", {})
            if not isinstance(expr, dict):
                self.bad(f"{where}: expression must map a cast member to {{v, src}}")
                expr = {}
            for who, x in expr.items():
                if who not in members:
                    self.bad(f"{where}: expression of {who!r}, who is not in this cut's cast")
                if not (isinstance(x, dict) and isinstance(x.get("v"), str)):
                    self.bad(f"{where}: expression.{who} must be {{\"v\": name, \"src\": ...}}")
                    continue
                self._src(f"{where}: expression.{who}", x)
            self.fold[cid] = {"start": start, "end": end, "events": mine}

    def _list(self, where: str, key: str, v) -> list:
        if not (isinstance(v, list) and all(isinstance(x, str) and x for x in v)):
            self.bad(f"{where}: {key} must be a list of names")
            return []
        return v

    def _place_values(self, where: str, state: dict, places: set, cast: dict) -> None:
        for field, v in state.items():
            entity, _, name = field.partition(".")
            if name == "place" and entity in cast and v not in places:
                self.bad(f"{where}: {field} is {v!r}, which is not a declared place")

    def _since(self, field: str, cid: str, cuts: list, by_cut: dict) -> str:
        last = None
        for c in cuts:
            if c.get("id") == cid:
                break
            for e in by_cut.get(c.get("id"), []):
                if e.get("field") == field:
                    last = (e.get("id"), c.get("id"))
        return f" (last changed by event {last[0]} in cut {last[1]})" if last else " (unchanged since initial)"


def load(path: Path) -> Ledger:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        led = Ledger({})
        led.problems = [f"{path}: cannot read the ledger: {e}"]
        return led
    return Ledger(data)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="check a continuity ledger on its own: every change has a named event, every name exists")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("check", help="read the ledger and list its problems; exit 1 if there are any")
    p.add_argument("ledger", type=Path)
    p.add_argument("--json", action="store_true", help="print {problems, cuts} as JSON")
    a = ap.parse_args(argv)
    led = load(a.ledger)
    if a.json:
        print(json.dumps({"problems": led.problems, "cuts": len(led.fold)}, ensure_ascii=False, indent=1))
    else:
        for p in led.problems:
            print(f"FAIL  {p}")
        print(f"{a.ledger}: {len(led.problems)} problems in {len(led.fold)} cuts" if led.problems else f"ok    {a.ledger}: {len(led.fold)} cuts")
    return 1 if led.problems else 0


if __name__ == "__main__":
    sys.exit(main())
