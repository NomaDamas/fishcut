"""Making a versioned private audio pack (`./fishcut library pack`, maintainers): the release archive of exactly the
indexed audio and its pack.json. Installing, linking and checking a pack is the Fishcut CLI's own
(`fishcut library install|link|check`, packages/core/addons/audio-pack.ts, in fishcut.app and a checkout); it reads the
pack.json this file writes. The schema and repository a pack.json names come from packages/core/addons/addons.json,
which both read."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path, PurePosixPath


MANIFEST = Path("packages/core/library/audio/pack.json")
_PACK = json.loads((Path(__file__).resolve().parents[2] / "packages/core/addons/addons.json").read_text(encoding="utf-8"))["addons"]["audio-pack"]
SCHEMA = _PACK["pack_schema"]
REPOSITORY = _PACK["repository"]


class PackError(ValueError):
    """An invalid index, tag or source folder, or an output folder that already holds a pack."""


def digest(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def audio_path(value: object) -> str:
    if not isinstance(value, str) or "\\" in value or ":" in value or "\0" in value:
        raise PackError("Invalid audio pack path")
    parts = PurePosixPath(value).parts
    if len(parts) < 2 or parts[0] not in {"sfx", "bgm"} or ".." in parts or str(PurePosixPath(value)) != value:
        raise PackError(f"Invalid audio pack path: {value}")
    return value


def index_entries(root: Path) -> dict[str, tuple[str, str]]:
    index = root / "packages/core/library/audio/index.jsonl"
    if not index.is_file():
        raise PackError("No packages/core/library/audio/index.jsonl. Public exports use their own sounds; see packages/core/library/README.md")
    entries = {}
    for line in index.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict):
            raise PackError("Audio index contains an invalid entry")
        name, path = row.get("id"), row.get("path", "")
        if (not isinstance(name, str) or not name or name in entries
                or not isinstance(path, str) or not path.startswith("audio/")):
            raise PackError("Audio index contains an invalid or duplicate entry")
        entries[name] = (audio_path(path.removeprefix("audio/")), row.get("license", "unknown"))
    if not entries or len({p for p, _ in entries.values()}) != len(entries):
        raise PackError("Audio index is empty or contains duplicate paths")
    return entries


def build(root: Path, source: Path, destination: Path, tag: str) -> tuple[Path, Path]:
    """Freeze exactly the indexed audio, with no original-source folder, keys or project media."""
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", tag):
        raise PackError("Invalid release tag")
    entries = index_entries(root)
    source = source.expanduser().resolve()
    absent = [path for path, _ in entries.values() if not (source / path).is_file()]
    if absent:
        raise PackError(f"Source is missing {len(absent)} indexed files: {', '.join(absent[:3])}")
    destination.mkdir(parents=True, exist_ok=True)
    archive, lock = destination / f"shorts-{tag}.tar.gz", destination / "pack.json"
    if archive.exists() or lock.exists():
        raise PackError("Pack output already exists; choose an empty output folder")
    files = []
    with archive.open("xb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode="w", format=tarfile.PAX_FORMAT) as tar:
            for name, (path, license_name) in sorted(entries.items()):
                payload = (source / path).read_bytes()
                entry = tarfile.TarInfo(path)
                entry.size, entry.mode = len(payload), 0o644
                tar.addfile(entry, io.BytesIO(payload))
                files.append(dict(id=name, path=path, byteLength=len(payload),
                                  sha256=hashlib.sha256(payload).hexdigest(), license=license_name))
    data = dict(schema=SCHEMA, repository=REPOSITORY, tag=tag, asset=archive.name,
                sha256=digest(archive), byteLength=archive.stat().st_size, files=files)
    lock.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return archive, lock
