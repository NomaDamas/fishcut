#!/usr/bin/env python3
"""Copy the CapCut drafts of this Mac into a hashed, read-only-sourced snapshot for the capcut-proof harness.

    python3 -I scripts/capcut-proof/snapshot.py --as-of 2026-11-17 --out-root <dir outside the repo>
    # env alternatives: FISHCUT_CAPCUT_SNAPSHOT_DIR (out root), FISHCUT_CAPCUT_DRAFTS (source), FISHCUT_CAPCUT_APP

Result: <out-root>/<as_of>/drafts/<folder>/... and <out-root>/<as_of>/manifest.json.

Rules
- The CapCut folder is only read. Nothing is written into it. The out root must be outside the source and
  outside this repository (drafts are the user's data and never go into git).
- An existing <as_of> is refused, never overwritten. The copy is staged in <as_of>.partial and renamed at the end.
- A folder is a draft when it holds draft_info.json. Other folders (cloud cache, recycle bin) are listed under
  non_drafts and not copied.
- Copied: every regular file of a draft that a round trip reads or writes: JSON and settings files at any depth
  (draft_info.json and its .bak, Timelines/**, draft_meta_info.json, draft_virtual_store.json, key_value.json,
  timeline_layout.json, attachment_*.json, draft_settings, draft.extra, template*.tmp, the subdraft/ JSON).
  Size limit per file: 64 MiB.
- Skipped (counted by extension in the manifest): media and caches (jpg, png, dovi, aac, wav, mp4 ...),
  crypto_key_store.dat* (key material), .locked, symlinks, and the folders matting, smart_crop, Resources,
  qr_upload, adjust_mask, audio_record, textReading, video, materials. The draft JSON points at these only as
  external files; AC-1 compares JSON, not media.
- manifest.json: as_of, installed CapCut version and build, source path (home as ~), per draft the
  last_modified_platform.app_version, new_version, timeline file and sha256 + bytes per copied file.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import plistlib
import re
import shutil
import sys
from pathlib import Path

HOME = str(Path.home())
DEFAULT_SOURCE = "~/Movies/CapCut/User Data/Projects/com.lveditor.draft"
DEFAULT_APP = "/Applications/CapCut.app"
SKIP_DIRS = {"matting", "smart_crop", "Resources", "qr_upload", "adjust_mask", "audio_record", "textReading", "video", "materials"}
COPY_NAMES = {"draft_settings", "draft.extra"}
COPY_SUFFIXES = (".json", ".json.bak")
MAX_BYTES = 64 * 1024 * 1024
AS_OF = re.compile(r"^\d{4}-\d{2}-\d{2}(-[A-Za-z0-9]+)?$")
REPO = Path(__file__).resolve().parents[2]


def wanted(name: str) -> bool:
    if name in COPY_NAMES or name.endswith(COPY_SUFFIXES):
        return True
    return name.startswith("template") and name.endswith(".tmp")


def installed_version(app: str = DEFAULT_APP) -> dict:
    plist = Path(app) / "Contents" / "Info.plist"
    with open(plist, "rb") as f:
        info = plistlib.load(f)
    return {"version": info.get("CFBundleShortVersionString", ""), "build": info.get("CFBundleVersion", "")}


def version_key(v: str) -> tuple:
    return tuple(int(p) if p.isdigit() else 0 for p in re.split(r"[.]", v or "0"))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def tilde(p: str) -> str:
    return "~" + p[len(HOME):] if p.startswith(HOME) else p


def is_inside(child: Path, parent: Path) -> bool:
    c, p = child.resolve(), parent.resolve()
    return c == p or p in c.parents


def read_versions(draft: Path) -> dict:
    out = {"last_modified_app_version": None, "creator_app_version": None, "new_version": None, "version": None}
    try:
        j = json.loads((draft / "draft_info.json").read_bytes())
    except (OSError, ValueError):
        return out
    out["last_modified_app_version"] = (j.get("last_modified_platform") or {}).get("app_version")
    out["creator_app_version"] = (j.get("platform") or {}).get("app_version")
    out["new_version"] = j.get("new_version")
    out["version"] = j.get("version")
    return out


def copy_draft(src: Path, dst: Path) -> dict:
    files: dict[str, dict] = {}
    skipped: dict[str, int] = {}
    skipped_bytes = 0
    for root, dirs, names in os.walk(src, followlinks=False):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not os.path.islink(os.path.join(root, d)))
        for name in sorted(names):
            p = Path(root) / name
            rel = p.relative_to(src).as_posix()
            if p.is_symlink() or not p.is_file():
                skipped["(symlink/special)"] = skipped.get("(symlink/special)", 0) + 1
                continue
            size = p.stat().st_size
            if wanted(name) and size <= MAX_BYTES:
                target = dst / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(p, target)
                digest = sha256(target)
                if digest != sha256(p):
                    raise RuntimeError(f"copy changed bytes: {rel}")
                files[rel] = {"sha256": digest, "bytes": size}
            else:
                ext = p.suffix.lower() or name
                skipped[ext] = skipped.get(ext, 0) + 1
                skipped_bytes += size
    return {"files": files, "skipped_by_ext": dict(sorted(skipped.items())), "skipped_bytes": skipped_bytes}


def build(source: Path, out_root: Path, as_of: str, app: str) -> dict:
    if not AS_OF.match(as_of):
        raise SystemExit(f"as_of must look like 2026-11-17 (optional -suffix), got {as_of!r}")
    if not source.is_dir():
        raise SystemExit(f"source is not a folder: {source}")
    if is_inside(out_root, REPO):
        raise SystemExit(f"out root is inside the repository, drafts never go into git: {out_root}")
    if is_inside(out_root, source) or is_inside(source, out_root):
        raise SystemExit("out root and source must not contain each other")
    final = out_root / as_of
    stage = out_root / (as_of + ".partial")
    if final.exists():
        raise SystemExit(f"refusing to overwrite existing snapshot: {final}")
    if stage.exists():
        raise SystemExit(f"stale staging folder, remove it by hand: {stage}")
    app_info = installed_version(app)
    drafts, non_drafts = [], []
    (stage / "drafts").mkdir(parents=True)
    try:
        for entry in sorted(source.iterdir(), key=lambda p: p.name):
            if not entry.is_dir() or entry.is_symlink():
                continue
            if not (entry / "draft_info.json").is_file():
                non_drafts.append(entry.name)
                continue
            copied = copy_draft(entry, stage / "drafts" / entry.name)
            drafts.append({"folder": entry.name, **read_versions(entry), **copied})
        manifest = {
            "as_of": as_of,
            "created_at": datetime.datetime.now().isoformat(timespec="seconds"),
            "installed_capcut": app_info,
            "source": tilde(str(source)),
            "non_drafts": non_drafts,
            "draft_count": len(drafts),
            "total_files": sum(len(d["files"]) for d in drafts),
            "total_bytes": sum(f["bytes"] for d in drafts for f in d["files"].values()),
            "last_modified_versions": histogram(d["last_modified_app_version"] for d in drafts),
            "drafts": drafts,
        }
        (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        stage.rename(final)
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    return manifest


def histogram(values) -> dict:
    h: dict[str, int] = {}
    for v in values:
        h[str(v)] = h.get(str(v), 0) + 1
    return dict(sorted(h.items(), key=lambda kv: version_key(kv[0])))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--as-of", default=datetime.date.today().isoformat())
    ap.add_argument("--out-root", default=os.environ.get("FISHCUT_CAPCUT_SNAPSHOT_DIR"))
    ap.add_argument("--source", default=os.environ.get("FISHCUT_CAPCUT_DRAFTS", DEFAULT_SOURCE))
    ap.add_argument("--app", default=os.environ.get("FISHCUT_CAPCUT_APP", DEFAULT_APP))
    a = ap.parse_args(argv)
    if not a.out_root:
        ap.error("--out-root or FISHCUT_CAPCUT_SNAPSHOT_DIR is required (a folder outside the repository)")
    m = build(Path(os.path.expanduser(a.source)), Path(os.path.expanduser(a.out_root)), a.as_of, a.app)
    print(f"snapshot {m['as_of']}: {m['draft_count']} drafts, {m['total_files']} files, {m['total_bytes']} bytes, CapCut {m['installed_capcut']['version']} ({m['installed_capcut']['build']})")
    print("last_modified app_version:", json.dumps(m["last_modified_versions"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
