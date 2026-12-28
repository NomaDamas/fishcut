"""The addons (README.md next to this file): the Python side of index.ts, read from the same addons.json.

The HyperFrames provider's Python (gsap_pin.py, mix_audio.py) finds an addon with these functions, the daemon and the
Fishcut CLI (also `fishcut hf`) with index.ts (which also installs, links and checks the audio pack, audio-pack.ts);
addons.test.ts runs both on the same folders and compares. Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path, PurePosixPath

CONTRACT = json.loads((Path(__file__).resolve().parent / "addons.json").read_text(encoding="utf-8"))
ENV = CONTRACT["env"]


def program_cli_name(root: Path) -> str:
    """The default 실행 이름 of the CLI of the program folder `root` (index.ts `programCliName`, #2278).

    `fishcut` in fishcut.app (the 터미널 명령 its menu links onto PATH), `./fishcut` in a checkout. fishcut.app's program folder is
    the one that has a build file (program-root.ts `programBuild`); a checkout has none.
    """
    try:
        body = json.loads((root / CONTRACT["program_build_file"]).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "./fishcut"
    packed = isinstance(body, dict) and isinstance(body.get("git_sha"), str) and isinstance(body.get("bun"), str)
    return "fishcut" if packed else "./fishcut"


def install_command(addon_id: str, root: Path) -> str:
    """The command a "not installed" reason of a provider script names (index.ts `addonInstallCommand`)."""
    return " ".join([program_cli_name(root), *CONTRACT["addons"][addon_id]["install"]])


def addons_dir(env: dict[str, str] | None = None) -> Path:
    """$FISHCUT_ADDONS_DIR, else <data folder>/addons (the data folder: $FISHCUT_DATA_DIR or ~/.fishcut)."""
    env = os.environ if env is None else env
    # absolute without following links, like node's path.resolve in index.ts
    given = (env.get(ENV) or "").strip()
    if given:
        return Path(os.path.abspath(given))
    data = (env.get(CONTRACT["data_dir_env"]) or "").strip()
    root = Path(os.path.abspath(data)) if data else Path.home() / CONTRACT["default_data_dir"]
    return root / CONTRACT["folder"]


def addon_dir(addon_id: str, key: str, env: dict[str, str] | None = None) -> Path:
    return addons_dir(env) / addon_id / key


def pin_dir(addon_id: str, root: Path) -> Path:
    return root / CONTRACT["addons"][addon_id]["pin_dir"]


def pinned_hyperframes_version(pin: Path) -> str | None:
    try:
        version = json.loads((pin / "package.json").read_text(encoding="utf-8")).get("dependencies", {}).get("hyperframes")
    except (OSError, ValueError, AttributeError):
        return None
    return version if isinstance(version, str) and re.fullmatch(r"[0-9A-Za-z.+-]+", version) else None


def hyperframes_key(pin: Path) -> str | None:
    """`<pinned version>-<first 12 hex of sha256(package.json + bun.lock)>`, or None when a pin file is missing."""
    version = pinned_hyperframes_version(pin)
    if not version:
        return None
    digest = hashlib.sha256()
    try:
        for name in CONTRACT["addons"]["hyperframes"]["key_files"]:
            digest.update((pin / name).read_bytes())
    except OSError:
        return None
    return f"{version}-{digest.hexdigest()[:12]}"


def audio_pack_key(audio: Path) -> str | None:
    """`<tag>-<first 12 hex of the pack's sha256>` from the pack.json next to an index, or None without a valid one."""
    try:
        data = json.loads((audio / CONTRACT["addons"]["audio-pack"]["manifest"]).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    tag, sha = (data.get("tag"), data.get("sha256")) if isinstance(data, dict) else (None, None)
    if (not isinstance(tag, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", tag)
            or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha)):
        return None
    return f"{tag}-{sha[:12]}"


def audio_pack_dir(audio: Path, env: dict[str, str] | None = None) -> Path | None:
    """The audio-pack addon folder (sfx/, bgm/) of the pack.json next to an index, or None without one."""
    key = audio_pack_key(audio)
    return addon_dir("audio-pack", key, env) if key else None


def _within(base: Path, rel: str) -> Path | None:
    parts = PurePosixPath(rel).parts
    if not parts or PurePosixPath(rel).is_absolute() or ".." in parts or "\\" in rel or "\0" in rel:
        return None
    return base.joinpath(*parts)


def library_audio_file(audio: Path, rel: str, env: dict[str, str] | None = None) -> Path | None:
    """The file an index row names (`audio/sfx/...`): first in the audio-pack addon, then next to the index."""
    candidates = []
    pack = audio_pack_dir(audio, env) if rel.startswith("audio/") else None
    if pack:
        candidates.append(_within(pack, rel[len("audio/"):]))
    candidates.append(_within(audio.parent, rel))
    return next((c for c in candidates if c is not None and c.is_file()), None)
