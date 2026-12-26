"""Thin wrapper over `cclay live` (JSON in and out) for building CozyClay scenes and capturing shots
(packages/core/providers/visual/stage3d/README.md). Import it from a project's own scene script; studio.sh starts the studio it talks to.

CCLAY: the cclay command (default: cclay; studio.sh prints the one it installed). CCLAY_WORKSPACE: the editor handle
when more than one studio tab is open. Arguments go through `--args-file` (CozyClay 3.2.3): a long recipe or key list
on the command line hit `Argument list too long` on 3.0.2. First written for research/2026-10-20-cozyclay-visuals/intro-demo.
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import tempfile
from pathlib import Path

CCLAY = shlex.split(os.environ.get("CCLAY", "cclay"))
WORKSPACE = os.environ.get("CCLAY_WORKSPACE", "")


class CozyError(RuntimeError):
    pass


def live(*args: str, check: bool = True, timeout_ms: int | None = None) -> dict:
    cmd = [*CCLAY, "live", *args] + (["--workspace", WORKSPACE] if WORKSPACE else [])
    if timeout_ms:
        cmd += ["--timeout", str(timeout_ms)]
    out = subprocess.run(cmd, capture_output=True, text=True)
    text = out.stdout.strip() or out.stderr.strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise CozyError(f"{' '.join(args[:2])}: not JSON (exit {out.returncode}): {text[:400]}")
    if check and isinstance(data, dict) and data.get("ok") is False:
        raise CozyError(f"{' '.join(args[:2])}: {json.dumps(data.get('error') or data, ensure_ascii=False)[:800]}")
    return data


def _with_file(verb: str, name: str, payload, check: bool = True, timeout_ms: int | None = None, flag: str = "--args-file") -> dict:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(payload, f, ensure_ascii=False)
    try:
        args = [verb, name, flag, f.name] if name else [verb, flag, f.name]
        return live(*args, check=check, timeout_ms=timeout_ms)
    finally:
        Path(f.name).unlink(missing_ok=True)


def run(action: str, args: dict | None = None, check: bool = True, timeout_ms: int | None = None) -> dict:
    return _with_file("run", action, args or {}, check, timeout_ms)


def tool(name: str, args: dict | None = None, check: bool = True) -> dict:
    return _with_file("tool", name, args or {}, check)


def describe() -> dict:
    return live("describe")


def ids_by_name() -> dict[str, str]:
    return {o.get("name"): o["id"] for o in describe()["objects"]}


def arrange(ops: list[dict]) -> list[str]:
    """arrange-objects (at most 100 ops a call); returns the ids of the created or changed objects in order. A create
    op may carry a color: create takes none, so it is set by an update once the id is known."""
    if len(ops) > 100:
        return [i for k in range(0, len(ops), 100) for i in arrange(ops[k:k + 100])]
    colors = [op.get("color") if op.get("op") == "create" else None for op in ops]
    ops = [{k: v for k, v in op.items() if not (op.get("op") == "create" and k == "color")} for op in ops]
    data = _with_file("arrange-objects", "", {"ops": ops}, flag="-f")
    ids = [d["id"] for d in data.get("delta", [])]
    if any(op.get("op") == "create" for op in ops):
        # the receipt's delta lists at most 8 entries, so created ids are looked up by their (unique) names
        by_name = ids_by_name()
        ids = [by_name[op["name"]] if op.get("op") == "create" else op.get("id") for op in ops]
    updates = [{"op": "update", "id": oid, "color": c} for oid, c in zip(ids, colors) if c]
    if updates:
        arrange(updates)
    return ids


def cast(ops: list[dict]) -> list[str]:
    data = _with_file("arrange-characters", "", {"ops": ops}, flag="-f")
    return [d["id"] for d in data.get("delta", [])]


def patch(target: str, values: dict) -> dict:
    return live("patch", "--target", target, "--set", json.dumps(values, ensure_ascii=False))


def obj_set(oid: str, check: bool = True, **fields) -> dict:
    return run("object.set", {"id": oid, "set": fields}, check=check)


def box(name: str, x: float, y: float, z: float, sx: float, sy: float, sz: float, color: str) -> dict:
    """A cube op: y is the bottom face (CozyClay places cubes on their base), scale in metres."""
    return {"op": "create", "source": {"kind": "cube"}, "name": name, "position": {"world": {"x": x, "y": y, "z": z}},
            "scale": {"x": sx, "y": sy, "z": sz}, "color": color}


def text(name: str, value: str, x: float, y: float, z: float, size: float, color: str, rot: float = 0, align: str = "center",
         glow: float = 0) -> str:
    out = run("object.add", {"kind": "text", "name": name, "text": {"value": value, "size": size, "align": align},
                             "placement": {"x": x, "y": y, "z": z, "rot": rot}})
    oid = out["affectedIds"][0]
    arrange([{"op": "update", "id": oid, "color": color}])
    if glow:
        run("object.set", {"id": oid, "set": {"glow": {"color": color, "intensity": glow, "halo": 0}}})
    return oid


def sculpt(name: str, x: float, y: float, z: float, parts: list[dict], rot: float = 0) -> str:
    """object.sculpt: CozyClay places the recipe's bounds (x/z centre, bottom) at the placement."""
    out = run("object.sculpt", {"name": name, "placement": {"x": x, "y": y, "z": z, "rot": rot},
                                "recipe": {"version": 1, "parts": parts}})
    return out["affectedIds"][0]


def glow(oid: str, color: str, intensity: float) -> None:
    run("object.set", {"id": oid, "set": {"glow": {"color": color, "intensity": intensity, "halo": 0}}})


def compile_take(character: str, spec: dict, rounds: int = 2) -> dict:
    out = run("motion.compile", {"characterId": character, "install": True, "repair": {"rounds": rounds}, "spec": spec}, check=False)
    o = out.get("output") or {}
    qa = o.get("qa") or {}
    if out.get("ok") is False or not o.get("installed"):
        raise CozyError(f"motion.compile {character}: {json.dumps(out.get('error') or qa, ensure_ascii=False)[:800]}")
    return {"frames": o.get("frames"), "qa": qa.get("total"), "groups": [(g.get("kind"), g.get("message", "")[:120]) for g in qa.get("groups", [])][:6]}


def sample(character: str, bones: list[str], frames: list[int]) -> dict[int, dict[str, list[float]]]:
    """World positions of rig bones at timeline frames (motion.sample), {frame: {bone: [x, y, z]}}."""
    out = run("motion.sample", {"characterId": character, "bones": bones, "frames": list(frames)}, check=False)
    o = out.get("output")
    if not o:
        raise CozyError(f"motion.sample {character}: {json.dumps(out.get('error') or out, ensure_ascii=False)[:400]}")
    return {fr["frame"]: {k: list(v) for k, v in fr["bones"].items()} for fr in o["frames"]}


def new_shot(start: int, end: int) -> str:
    """A shot over [start, end). shot.create keys the current view at the playhead, so the playhead goes to start first
    and the caller's key at start replaces that one (shot.clearKeys is Studio-UI only)."""
    frame(start)
    sid = run("shot.create")["affectedIds"][0]
    run("shot.setRange", {"shotId": sid, "range": {"startFrame": start, "endFrameExclusive": end}})
    return sid


def key_camera(shot: str, frame: int, pos: tuple, look: tuple, mm: float, subject: str = "char-a") -> None:
    """An exact camera key; shot.frame takes exactly one subject even when the framing is exact."""
    run("shot.frame", {"shotId": shot, "subjectIds": [subject], "keyAtFrame": frame,
                       "framing": {"exact": {"position": dict(zip("xyz", pos)), "lookAt": dict(zip("xyz", look)), "focalMm": mm}}})


def frame(f: int) -> None:
    live("operate", "--frame", str(f))


def capture(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    live("capture", "--framing", "--out", str(path))


def capture_frames(a: int, b: int, out_dir: Path, timeout_ms: int = 600_000) -> dict:
    """Timeline frames a..b (inclusive) as shot-camera PNGs `<out_dir>/000042.png`. `--force` empties out_dir's frame
    files first, so a caller that captures in chunks gives every chunk its own folder."""
    out_dir.mkdir(parents=True, exist_ok=True)
    return live("capture", "--frames", f"{a}-{b}", "--out-dir", str(out_dir), "--force", timeout_ms=timeout_ms)


def scene_doc() -> dict:
    """The active scene's saved document (stage, objects, shotDocument)."""
    d = live("describe")
    doc = d["document"]
    active = doc.get("activeSceneId")
    return next(s for s in doc["scenes"] if s["id"] == active)


def shot_ids() -> list[str]:
    return [s["id"] for s in (scene_doc().get("shotDocument") or {}).get("shots", [])]
