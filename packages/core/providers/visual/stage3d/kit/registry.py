"""The 3D kit's module registry: list, validate and combine modules using only the standard library.

A module is a folder kinds/<id>/ with module.json (data the editor reads directly) and a code file: module.py run inside
Blender, or module.js run in the toon3d page. Each backend has its own kit folder and the same module.json contract.
There is no central list: add a folder and it is listed, delete it and it is gone. This file runs in three places with
no third-party import: the ./fishcut CLI, the tests and Blender's Python (compose.py).
"""

from __future__ import annotations

import ast
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path

KINDS = {"camera": "cameras", "motion": "motions", "look": "looks", "prop": "props", "stage": "stages"}
ENTRY = {"camera": "path", "motion": "build", "look": "make", "prop": "build", "stage": "build"}
# C01: the product default look (docs/decisions.md, #836). One file, read here and by the editor.
_DEFAULTS = json.loads((Path(__file__).resolve().parent / "defaults.json").read_text(encoding="utf-8"))
DEFAULT_LOOK = _DEFAULTS["look"]
DEFAULT_CAMERA = _DEFAULTS["camera"]
ID_RE = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
# The one cut id rule (packages/core/providers/visual/cut-id.json, which the TypeScript side reads too). A copy of the
# kit outside the checkout names the file in FISHCUT_CUT_ID_RULE.
CUT_ID_RULE = Path(os.environ.get("FISHCUT_CUT_ID_RULE") or Path(__file__).resolve().parents[2] / "cut-id.json")
CUT_ID_RE = re.compile(json.loads(CUT_ID_RULE.read_text(encoding="utf-8"))["pattern"])
HEX_RE = re.compile(r"[0-9a-fA-F]{6}")
PARAM_TYPES = {"number", "integer", "boolean", "string", "strings", "enum", "color", "cells", "image", "points", "records"}
MODULE_KEYS = {"id", "kind", "name", "description", "params", "cues", "requires", "provides", "default_stage", "area", "size",
               "sized", "textures"}
REQUIRE_KEYS = {"area", "stage", "motion", "prop", "look", "not_look"}
TEXTURE_STYLES = {"file", "file-hero", "tag", "board", "clock", "screen"}
MAX_FRAMES = 3600
ROOT = Path(__file__).resolve().parent
# A backend is a kit folder, the code file its modules hold and its defaults. Cuts name modules, and the modules say which backend.
BACKENDS = {
    "blender": {"root": ROOT, "code": "module.py", "look": DEFAULT_LOOK, "camera": DEFAULT_CAMERA},
    "toon3d": {"root": ROOT.parent / "toon3d" / "kit", "code": "module.js", "look": "ink", "camera": "hold"},
}


class KitError(ValueError):
    """A bad module, a bad cut or a combination the modules cannot honestly render. The message says which."""


def _param_problems(where: str, name: str, spec) -> list[str]:
    if not isinstance(spec, dict):
        return [f"{where}: param {name} must be an object"]
    out = []
    kind = spec.get("type")
    if kind not in PARAM_TYPES:
        return [f"{where}: param {name} has unknown type {kind!r} (one of {', '.join(sorted(PARAM_TYPES))})"]
    if "default" not in spec:
        return [f"{where}: param {name} has no default"]
    label = spec.get("label")
    if not (isinstance(label, dict) and label.get("ko") and label.get("en")):
        out.append(f"{where}: param {name} needs label.ko and label.en")
    if kind == "enum" and not (isinstance(spec.get("enum"), list) and spec["enum"]):
        out.append(f"{where}: param {name} needs a non-empty enum")
    if kind == "records":
        fields = spec.get("fields")
        if not (isinstance(fields, dict) and fields):
            return [*out, f"{where}: param {name} needs fields"]
        for field, fspec in fields.items():
            if not (isinstance(fspec, dict) and fspec.get("type") in PARAM_TYPES - {"records"} and isinstance(fspec.get("label"), dict) and fspec["label"].get("ko") and fspec["label"].get("en")):
                out.append(f"{where}: param {name} field {field} needs a type and label.ko and label.en")
        if any(p.startswith(f"{where}: param {name} field") for p in out):
            return out
    if kind in ("number", "integer") and "min" in spec and "max" in spec and spec["min"] > spec["max"]:
        out.append(f"{where}: param {name} has min above max")
    bad = _value_problem(spec, spec["default"])
    if bad:
        out.append(f"{where}: param {name} default {bad}")
    return out


def _value_problem(spec: dict, v) -> str | None:
    kind = spec["type"]
    if kind == "number" or kind == "integer":
        if isinstance(v, bool) or not isinstance(v, (int, float)) or (kind == "integer" and not isinstance(v, int)):
            return f"{v!r} is not {'an integer' if kind == 'integer' else 'a number'}"
        if "min" in spec and v < spec["min"]:
            return f"{v} is below the minimum {spec['min']}"
        if "max" in spec and v > spec["max"]:
            return f"{v} is above the maximum {spec['max']}"
    elif kind == "boolean" and not isinstance(v, bool):
        return f"{v!r} is not true or false"
    elif kind == "string" and not isinstance(v, str):
        return f"{v!r} is not text"
    elif kind == "strings" and not (isinstance(v, list) and v and all(isinstance(x, str) and x for x in v)):
        return "must be a non-empty list of non-empty text"
    elif kind == "enum" and v not in spec.get("enum", []):
        return f"{v!r} is not one of {spec.get('enum')}"
    elif kind == "color" and not (isinstance(v, str) and (HEX_RE.fullmatch(v) or (v == "" and spec.get("optional")))):
        return f"{v!r} is not a six-digit hex colour"
    elif kind == "image" and not isinstance(v, str):
        return f"{v!r} is not an image path"
    elif kind == "points" and not (isinstance(v, list) and all(
            isinstance(c, list) and len(c) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in c) for c in v)):
        return "must be a list of [x, y]"
    elif kind == "records":
        if not (isinstance(v, list) and all(isinstance(r, dict) for r in v)):
            return "must be a list of objects"
        fields = spec.get("fields", {})
        for i, rec in enumerate(v):
            for key in rec:
                if key not in fields:
                    return f"row {i} has no field {key!r} (known: {', '.join(sorted(fields))})"
            for key, fspec in fields.items():
                if key not in rec:
                    return f"row {i} is missing the field {key!r}"
                bad = _value_problem(fspec, rec[key])
                if bad:
                    return f"row {i} field {key}: {bad}"
    elif kind == "cells" and not (isinstance(v, list) and v and all(
            isinstance(c, list) and len(c) == 3 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in c) for c in v)):
        return "must be a non-empty list of [x, y, size]"
    return None


def module_problems(folder: Path, kind: str, backend: str = "blender") -> list[str]:
    """Everything wrong with one module folder. Empty means it is valid. Reads the code file without running it."""
    where = f"{KINDS[kind]}/{folder.name}"
    path = folder / "module.json"
    try:
        m = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return [f"{where}: module.json is missing"]
    except (OSError, ValueError) as e:
        return [f"{where}: module.json does not parse: {e}"]
    if not isinstance(m, dict):
        return [f"{where}: module.json must be an object"]
    out = []
    if not ID_RE.fullmatch(folder.name):
        out.append(f"{where}: folder name must be lowercase words joined by '-'")
    if m.get("id") != folder.name:
        out.append(f"{where}: id {m.get('id')!r} must equal the folder name")
    if m.get("kind") != kind:
        out.append(f"{where}: kind {m.get('kind')!r} must be {kind!r}")
    for key in sorted(set(m) - MODULE_KEYS):
        out.append(f"{where}: unknown key {key!r}")
    for key in ("name", "description"):
        v = m.get(key)
        if not (isinstance(v, dict) and isinstance(v.get("ko"), str) and v["ko"] and isinstance(v.get("en"), str) and v["en"]):
            out.append(f"{where}: {key} needs ko and en text")
    params = m.get("params", {})
    if not isinstance(params, dict):
        out.append(f"{where}: params must be an object")
        params = {}
    for name, spec in params.items():
        out += _param_problems(where, name, spec)
    cues = m.get("cues", {})
    if not isinstance(cues, dict) or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 for v in cues.values()):
        out.append(f"{where}: cues must map names to seconds")
    req = m.get("requires", {})
    if not isinstance(req, dict):
        out.append(f"{where}: requires must be an object")
    else:
        for key in sorted(set(req) - REQUIRE_KEYS):
            out.append(f"{where}: requires has unknown key {key!r}")
        for key in REQUIRE_KEYS & set(req) - {"area"}:
            if not (isinstance(req[key], list) and all(isinstance(x, str) for x in req[key])):
                out.append(f"{where}: requires.{key} must be a list of names")
        if "area" in req and not (isinstance(req["area"], dict) and set(req["area"]) <= {"w", "d"}):
            out.append(f"{where}: requires.area takes w and d")
    if not isinstance(m.get("provides", []), list):
        out.append(f"{where}: provides must be a list of names")
    if kind == "stage" and not (isinstance(m.get("area"), dict) and all(isinstance(m["area"].get(k), (int, float)) for k in "wd")):
        out.append(f"{where}: a stage needs area.w and area.d")
    if kind == "prop" and not (isinstance(m.get("size"), dict) and all(isinstance(m["size"].get(k), (int, float)) and m["size"][k] > 0 for k in "wdh")):
        out.append(f"{where}: a prop needs size.w, size.d and size.h above zero")
    if kind == "motion" and "default_stage" in m and not isinstance(m["default_stage"], str):
        out.append(f"{where}: default_stage must be a stage id")
    for tex in m.get("textures", []) if isinstance(m.get("textures", []), list) else [None]:
        if not (isinstance(tex, dict) and tex.get("style") in TEXTURE_STYLES):
            out.append(f"{where}: textures entries need a style, one of {', '.join(sorted(TEXTURE_STYLES))}")
            continue
        for field, v in tex.items():
            if isinstance(v, str) and v.startswith("$") and v[1:] not in params:
                out.append(f"{where}: texture field {field} refers to the unknown param {v[1:]}")
    code = folder / BACKENDS[backend]["code"]
    if not code.is_file():
        out.append(f"{where}: {code.name} is missing")
    elif code.suffix == ".js":
        # No JavaScript parser here: the page itself proves the rest, and a top-level entry is what the runtime calls.
        if not re.search(rf"^function {ENTRY[kind]}\(", code.read_text(encoding="utf-8"), re.M):
            out.append(f"{where}: {code.name} needs a top-level function {ENTRY[kind]}()")
    else:
        try:
            tree = ast.parse(code.read_text(encoding="utf-8"))
        except (SyntaxError, ValueError) as e:
            out.append(f"{where}: module.py does not parse: {e}")
        else:
            if not any(isinstance(n, ast.FunctionDef) and n.name == ENTRY[kind] for n in tree.body):
                out.append(f"{where}: module.py needs a top-level def {ENTRY[kind]}()")
    return out


class Registry:
    """One backend's modules under one kit folder. Bad folders are recorded, not loaded, so one cannot hide another."""

    def __init__(self, root: Path = ROOT, backend: str = "blender", extra=()):
        """extra: a project's own module folders, laid out like the kit (stages/, props/, ... each optional). They add modules
        beside the kit's and never replace one: an id the kit already has is a problem. A module folder there joins the
        backend whose code file it holds."""
        self.root = Path(root)
        self.backend = backend
        self.modules: dict[str, dict[str, dict]] = {k: {} for k in KINDS}
        self.paths: dict[str, dict[str, Path]] = {k: {} for k in KINDS}
        self.problems: list[str] = []
        for kind, sub in KINDS.items():
            base = self.root / sub
            if not base.is_dir():
                self.problems.append(f"{sub}/ is missing")
                continue
            for folder in sorted(p for p in base.iterdir() if p.is_dir() and not p.name.startswith((".", "_"))):
                bad = module_problems(folder, kind, backend)
                if bad:
                    self.problems += bad
                else:
                    self.modules[kind][folder.name] = json.loads((folder / "module.json").read_text(encoding="utf-8"))
                    self.paths[kind][folder.name] = folder
        code = BACKENDS[backend]["code"]
        for more in map(Path, extra):
            for kind, sub in KINDS.items():
                base = more / sub
                if not base.is_dir():
                    continue
                for folder in sorted(p for p in base.iterdir() if p.is_dir() and not p.name.startswith((".", "_"))):
                    if not (folder / code).is_file() and any((folder / b["code"]).is_file() for b in BACKENDS.values()):
                        continue  # another backend's module
                    where = f"{more}/{sub}/{folder.name}"
                    if folder.name in self.modules[kind]:
                        self.problems.append(f"{where}: the id is already a kit module ({sub}/{folder.name}); a project module takes an id of its own")
                        continue
                    bad = module_problems(folder, kind, backend)
                    if bad:
                        self.problems += [f"{more}/{b}" for b in bad]
                    else:
                        self.modules[kind][folder.name] = json.loads((folder / "module.json").read_text(encoding="utf-8"))
                        self.paths[kind][folder.name] = folder
        for kind in KINDS:
            names = self.modules[kind]
            if not names:
                self.problems.append(f"{KINDS[kind]}/ has no valid module")
        for mid, m in self.modules["motion"].items():
            st = m.get("default_stage")
            if st and st not in self.modules["stage"]:
                self.problems.append(f"motions/{mid}: default_stage {st!r} is not a stage")
        look, camera = BACKENDS[backend]["look"], BACKENDS[backend]["camera"]
        if look not in self.modules["look"]:
            self.problems.append(f"looks/{look}: the default look is missing")
        if camera not in self.modules["camera"]:
            self.problems.append(f"cameras/{camera}: the default camera is missing")

    def get(self, kind: str, mid: str) -> dict:
        names = self.modules[kind]
        if mid not in names:
            raise KitError(f"unknown {kind} {mid!r} (known: {', '.join(sorted(names)) or 'none'})")
        return names[mid]

    def folder(self, kind: str, mid: str) -> Path:
        return self.paths[kind].get(mid, self.root / KINDS[kind] / mid)

    def listing(self, kind: str | None = None) -> list[dict]:
        return [{**m, "backend": self.backend} for k in KINDS if kind in (None, k) for _, m in sorted(self.modules[k].items())]


def _merge_params(cut_id: str, kind: str, module: dict, given) -> dict:
    schema = module.get("params", {})
    if given is None:
        given = {}
    if not isinstance(given, dict):
        raise KitError(f"cut {cut_id}: params.{kind} must be an object")
    out = {name: spec["default"] for name, spec in schema.items()}
    for name, v in given.items():
        if name not in schema:
            known = ", ".join(sorted(schema)) or "none"
            raise KitError(f"cut {cut_id}: {kind} {module['id']!r} has no param {name!r} (known: {known})")
        bad = _value_problem(schema[name], v)
        if bad:
            raise KitError(f"cut {cut_id}: {kind} {module['id']!r} param {name}: {bad}")
        out[name] = v
    return out


def _check_requires(cut_id: str, reg: Registry, chosen: dict[str, dict]) -> None:
    for kind, m in chosen.items():
        req = m.get("requires", {})
        who = f"{kind} {m['id']!r}"
        for other, field in (("stage", "stage"), ("motion", "motion"), ("prop", "prop")):
            have = set(chosen[other].get("provides", []))
            for need in req.get(field, []):
                if need not in have:
                    offers = sorted(mid for mid, x in reg.modules[other].items() if need in x.get("provides", []))
                    raise KitError(f"cut {cut_id}: {who} needs a {other} that provides {need!r}; {other} {chosen[other]['id']!r} does not "
                                   f"(these do: {', '.join(offers) or 'none'})")
        looks = req.get("look")
        if looks and chosen["look"]["id"] not in looks:
            raise KitError(f"cut {cut_id}: {who} only works with the looks {', '.join(looks)}, not {chosen['look']['id']!r}")
        if chosen["look"]["id"] in req.get("not_look", []):
            raise KitError(f"cut {cut_id}: {who} does not support the look {chosen['look']['id']!r}")
        area = req.get("area")
        if area:
            got = chosen["stage"]["area"]
            if got["w"] < area.get("w", 0) or got["d"] < area.get("d", 0):
                fits = sorted(mid for mid, x in reg.modules["stage"].items() if x["area"]["w"] >= area.get("w", 0) and x["area"]["d"] >= area.get("d", 0))
                raise KitError(f"cut {cut_id}: {who} needs a stage area of at least {area.get('w', 0)} x {area.get('d', 0)}; stage "
                               f"{chosen['stage']['id']!r} offers {got['w']} x {got['d']} (these fit: {', '.join(fits) or 'none'})")


def _cut_id(cut: dict) -> str:
    cut_id = cut.get("id")
    if not (isinstance(cut_id, str) and CUT_ID_RE.fullmatch(cut_id)):
        raise KitError(f"cut id {cut_id!r} must be 1-64 letters, digits, '-' and '_', not starting with '-'")
    return cut_id


def _cut_frames(cut_id: str, cut: dict) -> int:
    frames = cut.get("frames")
    if isinstance(frames, bool) or not isinstance(frames, int) or not 1 <= frames <= MAX_FRAMES:
        raise KitError(f"cut {cut_id}: frames must be an integer from 1 to {MAX_FRAMES}, got {frames!r}")
    return frames


def _cut_params(cut_id: str, cut: dict) -> dict:
    given = cut.get("params", {})
    if not isinstance(given, dict):
        raise KitError(f"cut {cut_id}: params must be an object keyed by kind")
    return given


def _merged_params(cut_id: str, defaults, kind: str, module: dict, own) -> dict:
    """The params of one module of a cut: the file-wide defaults it has a param for, then the cut's own, then its own rules."""
    base = (defaults or {}).get("params", {})
    merged = {k: v for k, v in (base.get(kind) or {}).items() if k in module.get("params", {})}  # file-wide defaults only touch modules that have them
    merged.update(own or {})
    return _merge_params(cut_id, kind, module, merged)


def _check_cues(who: str, cues, schema=None, motion_id: str = "") -> None:
    """`cues` maps names to seconds from the cut start; given a motion's cue `schema`, every name must be one of its cues."""
    if not isinstance(cues, dict):
        raise KitError(f"{who}: cues must map names to seconds")
    for name, v in cues.items():
        if schema is not None and name not in schema:
            raise KitError(f"{who}: motion {motion_id!r} has no cue {name!r} (known: {', '.join(sorted(schema)) or 'none'})")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
            raise KitError(f"{who}: cue {name} must be seconds from the cut start, got {v!r}")


def resolve_cut(reg: Registry, cut, defaults=None) -> dict:
    """One cut from cuts.json -> the same cut with every id, param and cue filled in, or KitError saying what is wrong."""
    if not isinstance(cut, dict):
        raise KitError("a cut must be an object")
    if reg.backend == "toon3d":
        return _resolve_actors_cut(reg, cut, defaults)
    known = {"id", "frames", "prop", "motion", "camera", "look", "stage", "params", "cues", "seed"}
    cut_id = _cut_id(cut)
    for key in sorted(set(cut) - known):
        raise KitError(f"cut {cut_id}: unknown key {key!r}")
    frames = _cut_frames(cut_id, cut)
    seed = cut.get("seed", 0)
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise KitError(f"cut {cut_id}: seed must be an integer")
    for key in ("prop", "motion"):
        if not cut.get(key):
            raise KitError(f"cut {cut_id}: {key} is required")
    motion = reg.get("motion", cut["motion"])
    stage_id = cut.get("stage") or motion.get("default_stage")
    if not stage_id:
        raise KitError(f"cut {cut_id}: motion {motion['id']!r} has no default stage, so stage is required")
    chosen = {"prop": reg.get("prop", cut["prop"]), "motion": motion, "camera": reg.get("camera", cut.get("camera") or DEFAULT_CAMERA),
              "look": reg.get("look", cut.get("look") or DEFAULT_LOOK), "stage": reg.get("stage", stage_id)}
    _check_requires(cut_id, reg, chosen)
    given = _cut_params(cut_id, cut)
    for key in sorted(set(given) - set(KINDS)):
        raise KitError(f"cut {cut_id}: params has an unknown kind {key!r} (one of {', '.join(KINDS)})")
    params = {kind: _merged_params(cut_id, defaults, kind, m, given.get(kind)) for kind, m in chosen.items()}
    cues = cut.get("cues", {})
    _check_cues(f"cut {cut_id}", cues, motion.get("cues", {}), motion["id"])
    return {"id": cut_id, "frames": frames, "seed": seed, "prop": chosen["prop"]["id"], "motion": motion["id"], "camera": chosen["camera"]["id"],
            "look": chosen["look"]["id"], "stage": stage_id, "params": params, "cues": cues}


def _merge_refs(cut_id: str, who: str, module: dict, params: dict, earlier: list[str]) -> None:
    """A param marked "ref": "actor" names an actor listed before this one, because the earlier one updates first on every frame."""
    for name, spec in module.get("params", {}).items():
        if spec.get("ref") == "actor" and params[name] and params[name] not in earlier:
            raise KitError(f"cut {cut_id}: {who} param {name}: no earlier actor {params[name]!r} (earlier: {', '.join(earlier) or 'none'})")


def _resolve_actors_cut(reg: Registry, cut: dict, defaults) -> dict:
    """A toon3d cut: one look, stage and camera, and a list of actors, each a prop and the motion that drives it.
    A painted shot has several things moving at once, so the single prop and motion of a Blender cut become a list."""
    known = {"id", "frames", "look", "stage", "camera", "actors", "params", "cues"}
    cut_id = _cut_id(cut)
    if "prop" in cut or "motion" in cut:
        raise KitError(f"cut {cut_id}: a toon3d cut lists prop and motion under actors")
    for key in sorted(set(cut) - known):
        raise KitError(f"cut {cut_id}: unknown key {key!r}")
    frames = _cut_frames(cut_id, cut)
    if not cut.get("stage"):
        raise KitError(f"cut {cut_id}: stage is required")
    actors = cut.get("actors")
    if not (isinstance(actors, list) and actors):
        raise KitError(f"cut {cut_id}: actors must be a non-empty list of {{prop, motion}}")
    shared = {"camera": reg.get("camera", cut.get("camera") or BACKENDS[reg.backend]["camera"]),
              "look": reg.get("look", cut.get("look") or BACKENDS[reg.backend]["look"]), "stage": reg.get("stage", cut["stage"])}
    given = _cut_params(cut_id, cut)
    for key in sorted(set(given) - set(shared)):
        raise KitError(f"cut {cut_id}: params has an unknown kind {key!r} here (one of {', '.join(shared)}; a prop or motion takes its params under its actor)")
    params = {kind: _merged_params(cut_id, defaults, kind, m, given.get(kind)) for kind, m in shared.items()}
    cues = cut.get("cues", {})
    _check_cues(f"cut {cut_id}", cues)
    out, seen, taken = [], [], set(shared["camera"].get("cues", {}))
    for i, actor in enumerate(actors):
        if not isinstance(actor, dict):
            raise KitError(f"cut {cut_id}: actors[{i}] must be an object")
        for key in sorted(set(actor) - {"id", "prop", "motion", "params", "cues"}):
            raise KitError(f"cut {cut_id}: actors[{i}] has an unknown key {key!r}")
        aid = actor.get("id", f"actor-{i}")
        if not (isinstance(aid, str) and CUT_ID_RE.fullmatch(aid)):
            raise KitError(f"cut {cut_id}: actors[{i}] id {aid!r} must be 1-64 letters, digits, '-' and '_', not starting with '-'")
        if aid in seen:
            raise KitError(f"cut {cut_id}: the actor id {aid!r} is used twice")
        for key in ("prop", "motion"):
            if not actor.get(key):
                raise KitError(f"cut {cut_id}: actor {aid}: {key} is required")
        chosen = {"prop": reg.get("prop", actor["prop"]), "motion": reg.get("motion", actor["motion"]), **shared}
        _check_requires(f"{cut_id} actor {aid}", reg, chosen)
        own = actor.get("params", {})
        if not isinstance(own, dict):
            raise KitError(f"cut {cut_id}: actor {aid}: params must be an object keyed by kind")
        for key in sorted(set(own) - {"prop", "motion"}):
            raise KitError(f"cut {cut_id}: actor {aid}: params has an unknown kind {key!r} (one of prop, motion)")
        p = {kind: _merged_params(cut_id, defaults, kind, chosen[kind], own.get(kind)) for kind in ("prop", "motion")}
        _merge_refs(cut_id, f"actor {aid} motion {actor['motion']!r}", chosen["motion"], p["motion"], seen)
        schema = chosen["motion"].get("cues", {})
        taken |= set(schema)
        mine = actor.get("cues", {})
        _check_cues(f"cut {cut_id}: actor {aid}", mine, schema, actor["motion"])
        filled = {name: mine.get(name, cues.get(name, dflt)) for name, dflt in schema.items()}
        out.append({"id": aid, "prop": actor["prop"], "motion": actor["motion"], "params": p, "cues": filled})
        seen.append(aid)
    for name in cues:
        if name not in taken:
            raise KitError(f"cut {cut_id}: no module here takes the cue {name!r} (they take: {', '.join(sorted(taken)) or 'none'})")
    camera_cues = {name: cues.get(name, dflt) for name, dflt in shared["camera"].get("cues", {}).items()}
    return {"id": cut_id, "frames": frames, "backend": reg.backend, "look": shared["look"]["id"], "stage": shared["stage"]["id"],
            "camera": shared["camera"]["id"], "params": params, "camera_cues": camera_cues, "actors": out}


def image_slots(reg: Registry, cut: dict) -> list[tuple[dict, str, str]]:
    """Every non-empty image param of a resolved toon3d cut, as (params dict, param name, path), so a caller can check and replace them."""
    found = []
    for kind in ("look", "stage", "camera"):
        for name, spec in reg.get(kind, cut[kind]).get("params", {}).items():
            if spec["type"] == "image" and cut["params"][kind][name]:
                found.append((cut["params"][kind], name, cut["params"][kind][name]))
    for actor in cut["actors"]:
        for kind in ("prop", "motion"):
            for name, spec in reg.get(kind, actor[kind]).get("params", {}).items():
                if spec["type"] == "image" and actor["params"][kind][name]:
                    found.append((actor["params"][kind], name, actor["params"][kind][name]))
    return found


class Kit:
    """Every backend's registry together: one listing, and the check that a cut's modules all come from one backend."""

    def __init__(self, roots: dict[str, Path] | None = None, extra=()):
        roots = roots or {}
        extra = [Path(p) for p in extra]
        self.registries = {name: Registry(roots.get(name, spec["root"]), name, extra) for name, spec in BACKENDS.items()}
        self.problems = [p if name == "blender" else f"{name}: {p}" for name, reg in self.registries.items() for p in reg.problems]
        codes = [b["code"] for b in BACKENDS.values()]
        for more in extra:
            for sub in KINDS.values():
                base = more / sub
                for folder in sorted(p for p in base.iterdir() if p.is_dir() and not p.name.startswith((".", "_"))) if base.is_dir() else []:
                    if not any((folder / c).is_file() for c in codes):
                        self.problems.append(f"{more}/{sub}/{folder.name}: no module code ({' or '.join(codes)})")
        owner: dict[tuple[str, str], str] = {}
        for name, reg in self.registries.items():
            for kind in KINDS:
                for mid in reg.modules[kind]:
                    if (kind, mid) in owner:
                        self.problems.append(f"{name}: {KINDS[kind]}/{mid}: the id is already used by the {owner[(kind, mid)]} backend, and a cut names modules by id alone")
                    owner[(kind, mid)] = name
        self.owner = owner

    def listing(self, kind: str | None = None, backend: str | None = None) -> list[dict]:
        return [m for name, reg in self.registries.items() if backend in (None, name) for m in reg.listing(kind)]

    def backend_of(self, cut) -> str:
        """The one backend a cut's modules belong to. A cut that names nothing known stays with blender, whose errors name what is unknown."""
        if not isinstance(cut, dict):
            raise KitError("a cut must be an object")
        named = [(k, cut[k]) for k in ("prop", "motion", "camera", "look", "stage") if isinstance(cut.get(k), str)]
        actors = cut.get("actors")
        if isinstance(actors, list):
            named += [(k, a[k]) for a in actors if isinstance(a, dict) for k in ("prop", "motion") if isinstance(a.get(k), str)]
        found: dict[str, tuple[str, str]] = {}
        for kind, mid in named:
            if (kind, mid) in self.owner:
                found.setdefault(self.owner[(kind, mid)], (kind, mid))
        if len(found) > 1:
            parts = ", ".join(f"{kind} {mid!r} is {name}" for name, (kind, mid) in found.items())
            raise KitError(f"cut {cut.get('id')}: its modules come from two backends: {parts}. A cut uses one backend ({cli_command('3d list --backend <name>')})")
        return next(iter(found), "blender")

    def resolve_file(self, data) -> dict:
        """cuts.json -> resolved, for the one backend all its cuts use. Render tools differ, so a file does not mix backends."""
        if not isinstance(data, dict) or not isinstance(data.get("cuts"), list) or not data["cuts"]:
            raise KitError('a cuts file must be an object with a non-empty "cuts" list')
        by_cut = {i: self.backend_of(c) for i, c in enumerate(data["cuts"])}
        names = sorted(set(by_cut.values()))
        if len(names) > 1:
            first = {b: next(i for i, n in by_cut.items() if n == b) for b in names}
            parts = ", ".join(f"cut {data['cuts'][i].get('id')} is {b}" for b, i in first.items())
            raise KitError(f"cuts file: {parts}. Write one file per backend")
        return {**resolve_file(self.registries[names[0]], data), "backend": names[0]}


def resolve_file(reg: Registry, data) -> dict:
    """cuts.json -> {"w", "h", "fps", "cuts": [resolved...]}. Every cut is checked before anything renders."""
    if not isinstance(data, dict) or not isinstance(data.get("cuts"), list) or not data["cuts"]:
        raise KitError('a cuts file must be an object with a non-empty "cuts" list')
    for key in sorted(set(data) - {"w", "h", "fps", "cuts", "defaults", "modules"}):
        raise KitError(f"cuts file: unknown key {key!r}")
    size = {"w": data.get("w", 1080), "h": data.get("h", 1920), "fps": data.get("fps", 30)}
    for key, v in size.items():
        if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
            raise KitError(f"cuts file: {key} must be a positive integer, got {v!r}")
    defaults = data.get("defaults", {})
    if not isinstance(defaults, dict) or set(defaults) - {"params"}:
        raise KitError('cuts file: defaults may only hold "params"')
    cuts, seen = [], set()
    for cut in data["cuts"]:
        r = resolve_cut(reg, cut, defaults)
        if r["id"] in seen:
            raise KitError(f"cut {r['id']}: the id is used twice")
        seen.add(r["id"])
        cuts.append(r)
    return {**size, "cuts": cuts}


def cli_command(args: str) -> str:
    """`args` as a command of this program folder's CLI, for the errors a person reads: `fishcut` in fishcut.app, `./fishcut`
    in a checkout (packages/core/addons/addons.py `program_cli_name`, the same rule as the daemon's, #2278). A kit copied out of a
    program folder has no addons.py and says `./fishcut`. Runs in Blender's Python too, so only the standard library."""
    name = "./fishcut"
    try:
        root = Path(__file__).resolve().parents[6]
        spec = importlib.util.spec_from_file_location("fishcut_addons", root / "packages" / "core" / "addons" / "addons.py")
        if spec and spec.loader and (root / "packages" / "core" / "addons" / "addons.py").is_file():
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            name = module.program_cli_name(root)
    except (IndexError, OSError, ValueError, KeyError, ImportError, SyntaxError):
        pass
    return f"{name} {args}"


def texture_name(style: str, **fields) -> str:
    """The file name (without .png) of a drawn texture. Host (labels.py) and Blender (runtime.py) both call this."""
    key = json.dumps([style, fields], ensure_ascii=False, sort_keys=True)
    return f"lbl-{style}-{hashlib.sha1(key.encode('utf-8')).hexdigest()[:12]}"


def textures_of(reg: Registry, cut: dict) -> list[dict]:
    """What labels.py must draw for one resolved cut, from each module's "textures" data."""
    out = []
    for kind in KINDS:
        m = reg.get(kind, cut[kind])
        params = cut["params"][kind]
        for tex in m.get("textures", []):
            fields = {k: (params[v[1:]] if isinstance(v, str) and v.startswith("$") else v) for k, v in tex.items() if k != "style"}
            if "text" in fields and isinstance(fields["text"], list):
                texts = fields.pop("text")
            elif "text" in fields:
                texts = [fields.pop("text")]
            else:
                texts = [None]
            for text in texts:
                if text == "":
                    continue  # an empty label means the module draws no label at all
                f = dict(fields) if text is None else {**fields, "text": text}
                out.append({"name": texture_name(tex["style"], **f), "style": tex["style"], **f})
    return out
