"""Local sounds: effects that may not be redistributed, kept outside every checkout.

One optional manifest (JSON Lines) per computer lists them. Its default is ~/.fishcut/library/sfx-local/manifest.jsonl
(under $FISHCUT_HOME when that is set), and FISHCUT_LOCAL_SOUNDS names another file (an empty value turns the index off). A row's `path` is relative to
the folder of the manifest and `sha256` pins the file. The names and defaults live in local-sounds.json.

These sounds are never part of packages/core/library/audio/index.jsonl, pack.json, a release pack or a public export.
Only the usage notes (sound_usage.py, `./fishcut library usage`) read them. Library check/pack/merge and every BGM
consumer keep reading the shared index alone. Without the manifest nothing changes.
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from collections.abc import Iterable, Mapping
from pathlib import Path

CONFIG = json.loads((Path(__file__).with_name("local-sounds.json")).read_text(encoding="utf-8"))
ENV = CONFIG["env"]
_verified: dict[tuple[str, int, int], str] = {}


class LocalSoundError(ValueError):
    """A local sound manifest or file that cannot be used. The message names the sound id."""


def manifest_path(env: Mapping[str, str] | None = None) -> Path | None:
    """The manifest this computer uses, or None when it is turned off (empty env value)."""
    env = os.environ if env is None else env
    if ENV in env:
        return Path(env[ENV]).expanduser() if env[ENV] else None
    # the workspace root (#875) moves with FISHCUT_HOME; the kit lives in its library/ folder
    home = Path(env[CONFIG["homeEnv"]]).expanduser() if env.get(CONFIG["homeEnv"]) else Path.home() / CONFIG["home"]
    return home / CONFIG["default"]


def outside_temp(env: Mapping[str, str] | None = None) -> str | None:
    """Why a test with this environment would reach a kit outside the temp folders, or None. An unset value is the
    real kit, so it counts; an empty one turns the index off. Test runs fail on this: a test never touches the real kit."""
    env = os.environ if env is None else env
    path = manifest_path(env)
    if path is None:
        return None
    if ENV not in env and not env.get(CONFIG["homeEnv"]) and env.get("HOME"):  # a child whose home is given
        path = Path(env["HOME"]) / CONFIG["home"] / CONFIG["default"]
    full = os.path.abspath(path)
    if any(full.startswith(root.rstrip("/") + "/") for root in (*CONFIG["tempRoots"], tempfile.gettempdir())):
        return None
    how = "is not set, which means the real kit" if ENV not in env else "is set outside the temp folders"
    return f"{ENV} {how} ({full}). Tests set it to empty or to a temp file."


def _sha256(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def load(shared_ids: Iterable[str] = (), env: Mapping[str, str] | None = None) -> dict[str, dict]:
    """The local rows by id, `path` made absolute and `local` set. Empty without a manifest.
    An id that the shared index has too is an error: a local sound never shadows a shared one."""
    manifest = manifest_path(env)
    if manifest is None or not manifest.is_file():
        return {}
    kit = manifest.parent.resolve()
    shared = set(shared_ids)
    rows: dict[str, dict] = {}
    for number, line in enumerate(manifest.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise LocalSoundError(f"{manifest}:{number}: not JSON ({exc.msg})") from exc
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
            raise LocalSoundError(f"{manifest}:{number}: a row needs an id")
        sid = row["id"]
        for key in CONFIG["required"]:
            if not isinstance(row.get(key), str) or not row[key]:
                raise LocalSoundError(f"local sound {sid}: {manifest}:{number} has no {key}")
        if sid in shared or sid in rows:
            what = "the shared library index" if sid in shared else "the same manifest"
            raise LocalSoundError(f"local sound id {sid} is also in {what}; a local sound never shadows another (rename it in {manifest})")
        file = (kit / row["path"]).resolve()
        if not file.is_relative_to(kit):
            raise LocalSoundError(f"local sound {sid}: path {row['path']!r} leaves the kit folder")
        rows[sid] = {**row, "kind": CONFIG["kind"], "path": str(file), "local": True}
    return rows


def verified_path(row: Mapping) -> Path:
    """The file of a local row after checking it is there and has the manifest's sha256."""
    sid, file = row["id"], Path(row["path"])
    try:
        stat = file.stat()
    except OSError:
        raise LocalSoundError(f"local sound {sid}: file {file} is missing; restore it in the kit or fix its path in the manifest") from None
    key = (str(file), stat.st_mtime_ns, stat.st_size)
    if _verified.get(key) != row["sha256"]:
        if _sha256(file) != row["sha256"]:
            raise LocalSoundError(f"local sound {sid}: {file} does not match the sha256 in its manifest; restore the file or fix the manifest")
        _verified[key] = row["sha256"]
    return file


def unavailable(sid: str, shared_ids: Iterable[str] = (), env: Mapping[str, str] | None = None) -> str | None:
    """A line for a sound id that is in no index, or None when this computer has no local sound index: then the
    caller's own message (the shared index does not have it) is all there is, as it was before local sounds."""
    manifest = manifest_path(env)
    if manifest is None or not manifest.is_file():
        return None
    return f"sound {sid} is in neither the shared index nor {manifest}"


def sfx_rows(shared: Mapping[str, dict], env: Mapping[str, str] | None = None) -> dict[str, dict]:
    """The shared rows plus the local ones, for consumers that play sound effects. A new dict: `shared` is untouched."""
    return {**shared, **load(shared, env)}
