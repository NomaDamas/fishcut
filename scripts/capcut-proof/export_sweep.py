#!/usr/bin/env python3
"""Import every draft of the CapCut snapshot and export each one at low resolution (goal capcut-render, #1350).

    FISHCUT_CAPCUT_SNAPSHOT_DIR=<snapshot root> python3 -I scripts/capcut-proof/export_sweep.py \
        --out <report dir outside the repo> [--as-of 2026-11-17] [--resolution 480p] [--window-s 20] \
        [--full-under-s 90] [--timeout-s 900] [--only <draft> ...]

Per draft: `./fishcut capcut import` (read only on the snapshot) into a throwaway project folder, a fixed window
trim of a long draft (a draft shorter than --full-under-s is exported whole; a longer one is cut to --window-s
seconds that start where its first drawn 조각 starts, so the sweep time stays bounded), then `./fishcut export`
through a throwaway daemon. A draft whose media is missing on this Mac still exports (the 조각 draws nothing); an
export that completes counts as ok, a CapCut resource missing from the cache is reported by `capcut resources`
as not-supported, not as a failure.

Rules
- Never touches ~/.fishcut or ~/Movies/Fishcut: the daemon gets FISHCUT_DATA_DIR, FISHCUT_PROJECTS_DIR and FISHCUT_OUTPUT_DIR
  under a short temp folder (macOS socket paths are 104 bytes at most), stopped and removed at the end.
- The snapshot is only read. The report (sweep.json, sweep.md) goes to --out, which must be outside this repository
  (drafts are the user's data and never go into git).
- Exit 0 only when every draft imported and exported (an empty draft is skipped: the daemon refuses to export it).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FISHCUT = str(REPO / "fishcut")
DEFAULT_RESOLUTION = "480p"
DEFAULT_WINDOW_S = 20.0
DEFAULT_FULL_UNDER_S = 90.0
DEFAULT_TIMEOUT_S = 900.0
US = 1_000_000


def doc_duration_us(doc: dict) -> int:
    return max((s["at_us"] + s["duration_us"] for t in doc.get("tracks", []) for s in t.get("segments", [])), default=0)


def first_drawn_us(doc: dict) -> int:
    """Start of the earliest 조각 that draws something (not a CapCut 조각 whose media is missing here)."""
    starts = [s["at_us"] for t in doc.get("tracks", []) for s in t.get("segments", []) if s.get("kind") != "capcut"]
    return min(starts, default=0)


def trim_window(doc: dict, start_us: int, length_us: int) -> dict:
    """Cut the document to [start_us, start_us + length_us) and move it to time 0. Pure: returns a new document."""
    end_us = start_us + length_us
    out = json.loads(json.dumps(doc))
    for track in out.get("tracks", []):
        kept = []
        for seg in track.get("segments", []):
            at, dur = seg["at_us"], seg["duration_us"]
            if at + dur <= start_us or at >= end_us:
                continue
            ratio = 1.0
            src = seg.get("source")
            if src and dur > 0:
                ratio = (src["out_us"] - src["in_us"]) / dur
            cut_front = max(0, start_us - at)
            cut_back = max(0, at + dur - end_us)
            new_dur = dur - cut_front - cut_back
            if src:
                src["in_us"] = src["in_us"] + round(cut_front * ratio)
                src["out_us"] = src["in_us"] + round(new_dur * ratio)
            seg["at_us"] = max(at, start_us) - start_us
            seg["duration_us"] = new_dur
            kept.append(seg)
        track["segments"] = kept
    return out


def plan_window(doc: dict, window_s: float, full_under_s: float) -> tuple[int, int] | None:
    """None: export the whole draft. Otherwise (start_us, length_us)."""
    total = doc_duration_us(doc)
    if total <= full_under_s * US:
        return None
    return first_drawn_us(doc), int(window_s * US)


def run(argv: list[str], env: dict, timeout: float) -> subprocess.CompletedProcess:
    return subprocess.run(argv, env=env, capture_output=True, text=True, timeout=timeout, cwd=REPO)


def sweep_one(name: str, draft: Path, work: Path, env: dict, args: argparse.Namespace) -> dict:
    row: dict = {"draft": name, "import_ok": False, "export_ok": False, "window": "full", "error": "", "seconds": 0.0, "out_bytes": 0}
    project = work / "p"
    t0 = time.monotonic()
    try:
        imp = run([FISHCUT, "capcut", "import", str(draft), "--out", str(project)], env, 120)
        if imp.returncode != 0:
            row["error"] = (imp.stderr or imp.stdout).strip()[-400:]
            return row
        row["import_ok"] = True
        row["import_summary"] = imp.stdout.strip().splitlines()[0] if imp.stdout.strip() else ""
        doc_path = project / "document.json"
        doc = json.loads(doc_path.read_text(encoding="utf-8"))
        row["duration_s"] = round(doc_duration_us(doc) / US, 1)
        if not any(t.get("segments") for t in doc.get("tracks", [])):
            # an empty draft has nothing to export: the daemon refuses it on purpose (empty_document)
            row["skipped"] = "empty draft"
            return row
        plan = plan_window(doc, args.window_s, args.full_under_s)
        if plan:
            doc_path.write_text(json.dumps(trim_window(doc, *plan), ensure_ascii=False), encoding="utf-8")
            row["window"] = f"{plan[0] / US:.1f}s+{plan[1] / US:.0f}s"
        exp = run([FISHCUT, "--project", str(project), "export", "--skip-stage-check", "--resolution", args.resolution, "--out", "exports/sweep.mp4", "--wait"], env, args.timeout_s)
        out = project / "exports" / "sweep.mp4"
        if exp.returncode == 0 and out.exists() and out.stat().st_size > 0:
            row["export_ok"] = True
            row["out_bytes"] = out.stat().st_size
        else:
            row["error"] = (exp.stderr or exp.stdout).strip()[-600:] or f"export exit {exp.returncode}"
    except subprocess.TimeoutExpired as e:
        row["error"] = f"timeout after {e.timeout:.0f}s"
        run([FISHCUT, "stop"], env, 60)
    finally:
        row["seconds"] = round(time.monotonic() - t0, 1)
    return row


def passed(r: dict) -> bool:
    return r["import_ok"] and (r["export_ok"] or bool(r.get("skipped")))


def state(r: dict) -> str:
    return r.get("skipped") or ("ok" if r["export_ok"] else "FAIL")


def report_md(rows: list[dict], args: argparse.Namespace) -> str:
    lines = [
        f"# CapCut export sweep ({args.resolution}, full under {args.full_under_s:.0f}s, else a {args.window_s:.0f}s window)",
        "",
        "| draft | import | export | window | seconds | error |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        err = r["error"].replace("|", "/").replace("\n", " ")[:200]
        lines.append(f"| {r['draft']} | {'ok' if r['import_ok'] else 'FAIL'} | {'ok' if r['export_ok'] else 'FAIL'} | {r['window']} | {r['seconds']} | {err} |")
    ok = sum(1 for r in rows if passed(r))
    empty = sum(1 for r in rows if r.get("skipped"))
    lines += ["", f"{ok} of {len(rows)} drafts imported and exported ({empty} empty drafts have nothing to export)."]
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--snapshot-dir", default=os.environ.get("FISHCUT_CAPCUT_SNAPSHOT_DIR"))
    ap.add_argument("--as-of", default=None, help="snapshot folder name (default: the newest)")
    ap.add_argument("--out", required=True, help="report folder, outside the repository")
    ap.add_argument("--resolution", default=DEFAULT_RESOLUTION)
    ap.add_argument("--window-s", type=float, default=DEFAULT_WINDOW_S)
    ap.add_argument("--full-under-s", type=float, default=DEFAULT_FULL_UNDER_S)
    ap.add_argument("--timeout-s", type=float, default=DEFAULT_TIMEOUT_S)
    ap.add_argument("--only", nargs="*", default=[])
    args = ap.parse_args()
    if not args.snapshot_dir:
        sys.exit("set FISHCUT_CAPCUT_SNAPSHOT_DIR or --snapshot-dir")
    out = Path(args.out).expanduser().resolve()
    if REPO in out.parents or out == REPO:
        sys.exit("--out must be outside the repository")
    root = Path(args.snapshot_dir).expanduser()
    as_of = args.as_of or sorted(p.name for p in root.iterdir() if (p / "drafts").is_dir())[-1]
    drafts = sorted(p for p in (root / as_of / "drafts").iterdir() if (p / "draft_info.json").is_file())
    if args.only:
        drafts = [d for d in drafts if d.name in args.only]
    tmp = Path(tempfile.mkdtemp(prefix="fcsw-", dir="/tmp"))
    env = dict(os.environ, FISHCUT_DATA_DIR=str(tmp / "d"), FISHCUT_PROJECTS_DIR=str(tmp / "pr"), FISHCUT_OUTPUT_DIR=str(tmp / "results"))
    rows: list[dict] = []
    try:
        for i, d in enumerate(drafts):
            work = tmp / f"w{i}"
            work.mkdir()
            row = sweep_one(d.name, d, work, env, args)
            rows.append(row)
            print(f"{'ok  ' if passed(row) else 'FAIL'} {row['draft']} {row['window']} {row['seconds']}s {row['error'][:120]}", flush=True)
            shutil.rmtree(work, ignore_errors=True)
    finally:
        run([FISHCUT, "stop"], env, 60)
        shutil.rmtree(tmp, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    (out / "sweep.json").write_text(json.dumps({"as_of": as_of, "resolution": args.resolution, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "sweep.md").write_text(report_md(rows, args), encoding="utf-8")
    return 0 if rows and all(passed(r) for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
