#!/usr/bin/env python3
"""Write the manifest of the CapCut golden exports and check them against the test set (goal capcut-render, row 7).

    python3 -I scripts/capcut-proof/testset/golden-manifest.py --golden <folder with <tag>.mp4> [--drafts <CapCut draft folder>]
    # env: FISHCUT_CAPCUT_GOLDEN_DIR, FISHCUT_CAPCUT_DRAFTS, FISHCUT_CAPCUT_APP. Output: <golden>/manifest.json.

The user exports each test draft from CapCut as <tag>.mp4 (see docs/capcut/test-set.md); the agent runs this afterwards.
For every tag of testset.json (except the ones testset.json does not compare) it records the file's sha256, ffprobe
facts, the expected canvas size, fps and length, the installed CapCut version and build, and the sha256 and saving app
version of the draft `fishcut-test-<tag>` it was exported from (read only). It exits 1 and names every missing file or
mismatch: a missing golden is never skipped. The pinned ffprobe is used (scripts/ffmpeg/env.sh). Never writes into the
CapCut folder; the golden files and the manifest stay in the git-ignored research folder.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SPEC = Path(__file__).resolve().parent / "testset.json"
DEFAULT_DRAFTS = "~/Movies/CapCut/User Data/Projects/com.lveditor.draft"
DEFAULT_APP = "/Applications/CapCut.app"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def pinned_ffprobe() -> str:
    r = subprocess.run(["bash", "-c", '. scripts/ffmpeg/env.sh && printf "%s" "$FISHCUT_FFPROBE"'], cwd=ROOT, text=True, capture_output=True)
    if r.returncode != 0 or not os.access(r.stdout, os.X_OK):
        sys.exit("the pinned ffprobe is missing; run ./fishcut ffmpeg fetch")
    return r.stdout


def probe(ffprobe: str, path: Path) -> dict:
    r = subprocess.run([ffprobe, "-v", "error", "-count_frames", "-show_format", "-show_streams", "-of", "json", str(path)], text=True, capture_output=True)
    if r.returncode != 0:
        return {"error": r.stderr.strip()[-200:]}
    j = json.loads(r.stdout)
    v = next((s for s in j["streams"] if s["codec_type"] == "video"), {})
    a = next((s for s in j["streams"] if s["codec_type"] == "audio"), {})
    num, den = (v.get("avg_frame_rate") or "0/1").split("/")
    return {
        "width": v.get("width"), "height": v.get("height"), "fps": round(int(num) / int(den), 3) if int(den) else 0,
        "frames": int(v.get("nb_read_frames") or v.get("nb_frames") or 0), "seconds": round(float(j["format"].get("duration", 0)), 3),
        "video_codec": v.get("codec_name"), "pix_fmt": v.get("pix_fmt"), "color_space": v.get("color_space"), "video_bit_rate": v.get("bit_rate"),
        "audio_codec": a.get("codec_name"), "sample_rate": a.get("sample_rate"), "channels": a.get("channels"), "audio_bit_rate": a.get("bit_rate"),
        "tags": {**(j["format"].get("tags") or {}), **{f"video.{k}": x for k, x in (v.get("tags") or {}).items()}},
    }


def provenance(pr: dict) -> dict:
    """Where the file came from, as far as its container says. AC-2 refuses a golden that names Fishcut as its maker."""
    tags = {k: str(x) for k, x in (pr.get("tags") or {}).items()}
    return {"tags": tags, "made_by_fishcut": any("fishcut" in x.lower() for x in tags.values())}


def draft_facts(drafts: Path, name: str) -> dict:
    p = drafts / name / "draft_info.json"
    if not p.is_file():
        return {"error": "draft not found in the CapCut folder"}
    j = json.loads(p.read_bytes())
    return {"sha256": sha256(p), "saved_by": (j.get("last_modified_platform") or {}).get("app_version"), "new_version": j.get("new_version"), "duration_us": j.get("duration")}


def build(golden: Path, drafts: Path, app: Path) -> tuple[dict, list[str]]:
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    ffprobe = pinned_ffprobe()
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    problems: list[str] = []
    entries = []
    by_tag = {d["tag"]: d for d in spec["drafts"]}
    for tag in spec["compare_with_golden"]:
        d = by_tag[tag]
        mp4 = golden / f"{tag}.mp4"
        e: dict = {"tag": tag, "draft": d["name"], "expected": {"width": d["canvas"]["w"], "height": d["canvas"]["h"], "fps": d["fps"], "seconds": d["seconds"]}}
        if not mp4.is_file():
            problems.append(f"{tag}: missing golden {mp4.name}")
            entries.append(e)
            continue
        e.update(file=mp4.name, bytes=mp4.stat().st_size, sha256=sha256(mp4), probe=probe(ffprobe, mp4), draft_facts=draft_facts(drafts, d["name"]))
        e["provenance"] = provenance(e["probe"]) if "error" not in e["probe"] else {"tags": {}, "made_by_fishcut": True}
        wav = golden / f"{tag}.wav"
        if wav.is_file():
            e["audio_file"] = {"file": wav.name, "bytes": wav.stat().st_size, "sha256": sha256(wav)}
        pr = e["probe"]
        if "error" in pr:
            problems.append(f"{tag}: ffprobe failed: {pr['error']}")
        else:
            exp = e["expected"]
            if (pr["width"], pr["height"]) != (exp["width"], exp["height"]):
                problems.append(f"{tag}: size {pr['width']}x{pr['height']}, expected {exp['width']}x{exp['height']}")
            if abs(pr["fps"] - exp["fps"]) > 0.01:
                problems.append(f"{tag}: fps {pr['fps']}, expected {exp['fps']}")
            if abs(pr["seconds"] - exp["seconds"]) > 1.0:
                problems.append(f"{tag}: length {pr['seconds']} s, the test draft is {exp['seconds']} s long")
            if not pr.get("audio_codec"):
                problems.append(f"{tag}: the export has no audio track")
        if "error" in e["draft_facts"]:
            problems.append(f"{tag}: {e['draft_facts']['error']}")
        if e["provenance"]["made_by_fishcut"]:
            problems.append(f"{tag}: the file names Fishcut as its maker; a golden must be exported by CapCut")
        e["problems"] = [p.split(": ", 1)[1] for p in problems if p.startswith(f"{tag}: ")]
        entries.append(e)
    manifest = {"capcut": {"version": info.get("CFBundleShortVersionString"), "build": info.get("CFBundleVersion")}, "export_settings": spec["golden_export"], "goldens": entries}
    return manifest, problems


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--golden", default=os.environ.get("FISHCUT_CAPCUT_GOLDEN_DIR"))
    ap.add_argument("--drafts", default=os.environ.get("FISHCUT_CAPCUT_DRAFTS", DEFAULT_DRAFTS))
    ap.add_argument("--app", default=os.environ.get("FISHCUT_CAPCUT_APP", DEFAULT_APP))
    a = ap.parse_args()
    if not a.golden:
        ap.error("--golden or FISHCUT_CAPCUT_GOLDEN_DIR is required")
    golden = Path(os.path.expanduser(a.golden))
    if ROOT in golden.resolve().parents:
        sys.exit("the golden folder is inside the repository; goldens are never committed")
    golden.mkdir(parents=True, exist_ok=True)
    manifest, problems = build(golden, Path(os.path.expanduser(a.drafts)), Path(a.app))
    (golden / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    for p in problems:
        print("FAIL", p)
    print(f"{len(manifest['goldens']) - sum(1 for g in manifest['goldens'] if 'file' not in g)} of {len(manifest['goldens'])} goldens found, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
