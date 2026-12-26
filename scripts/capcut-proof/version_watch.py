#!/usr/bin/env python3
"""Tell whether the installed CapCut needs a new draft snapshot.

    python3 -I scripts/capcut-proof/version_watch.py --out-root <snapshot root> [--drafts <CapCut draft folder>]

Prints the installed CapCut version and the app_version histogram of the newest snapshot (the newest
folder under the out root that holds a manifest.json). Exit 1 with "new snapshot needed" when
- there is no snapshot, or
- the installed version is newer than every last_modified app_version in the newest manifest AND a draft
  saved by the installed version exists in the live CapCut draft folder.
Otherwise exit 0 and print the reason (installed version already seen, or no draft saved by it yet).
The live draft folder is only read. Env: FISHCUT_CAPCUT_SNAPSHOT_DIR, FISHCUT_CAPCUT_DRAFTS, FISHCUT_CAPCUT_APP.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import snapshot  # noqa: E402


def newest_manifest(out_root: Path) -> dict | None:
    best = None
    if out_root.is_dir():
        for d in sorted(out_root.iterdir()):
            if d.is_dir() and (d / "manifest.json").is_file() and not d.name.endswith(".partial"):
                best = d
    return json.loads((best / "manifest.json").read_text(encoding="utf-8")) if best else None


def live_saved_by(source: Path, version: str) -> list[str]:
    found = []
    if source.is_dir():
        for d in sorted(source.iterdir()):
            if d.is_dir() and (d / "draft_info.json").is_file():
                if snapshot.read_versions(d)["last_modified_app_version"] == version:
                    found.append(d.name)
    return found


def decide(installed: str, manifest: dict | None, saved_live: list[str]) -> tuple[bool, str]:
    if manifest is None:
        return True, "new snapshot needed: no snapshot exists"
    seen = [d["last_modified_app_version"] for d in manifest["drafts"] if d.get("last_modified_app_version")]
    newest_seen = max(seen, key=snapshot.version_key) if seen else "0"
    if snapshot.version_key(installed) <= snapshot.version_key(newest_seen):
        return False, f"ok: installed {installed} is not newer than the newest saved version in snapshot {manifest['as_of']} ({newest_seen})"
    if not saved_live:
        return False, f"ok: installed {installed} is newer than snapshot {manifest['as_of']} ({newest_seen}) but no draft is saved by it yet"
    return True, f"new snapshot needed: installed {installed} is newer than snapshot {manifest['as_of']} ({newest_seen}) and {len(saved_live)} draft(s) were saved by it"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-root", default=os.environ.get("FISHCUT_CAPCUT_SNAPSHOT_DIR"))
    ap.add_argument("--drafts", default=os.environ.get("FISHCUT_CAPCUT_DRAFTS", snapshot.DEFAULT_SOURCE))
    ap.add_argument("--app", default=os.environ.get("FISHCUT_CAPCUT_APP", snapshot.DEFAULT_APP))
    a = ap.parse_args(argv)
    if not a.out_root:
        ap.error("--out-root or FISHCUT_CAPCUT_SNAPSHOT_DIR is required")
    inst = snapshot.installed_version(a.app)
    manifest = newest_manifest(Path(os.path.expanduser(a.out_root)))
    print(f"installed CapCut: {inst['version']} (build {inst['build']})")
    if manifest:
        print(f"newest snapshot: {manifest['as_of']} (CapCut {manifest['installed_capcut']['version']}), last_modified versions: {json.dumps(manifest['last_modified_versions'])}")
    saved = live_saved_by(Path(os.path.expanduser(a.drafts)), inst["version"])
    needed, reason = decide(inst["version"], manifest, saved)
    print(f"live drafts saved by {inst['version']}: {len(saved)}")
    print(reason)
    return 1 if needed else 0


if __name__ == "__main__":
    sys.exit(main())
