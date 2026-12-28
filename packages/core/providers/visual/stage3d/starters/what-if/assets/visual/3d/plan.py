#!/usr/bin/env python3
"""Cut this project's timeline into block-3D shots for packages/core/providers/visual/stage3d/render.sh.

what-if style starter (packages/core/templates/styles/what-if.json), first written for the what-if AutoRAG episode.

One cut per script line by default, starting when the line's speech starts (`speech_start` in build/timeline.json; the
first cut starts at 0 so the opening has picture from frame 0). A split inside a line starts at the caption start of
the word named in CUTS (build/captions.json). Each cut runs to the next cut's start, and the last cut holds through the
`end` scene plus HOLD_EXTRA frames. Cues are seconds from the cut's start, also taken from caption word starts, so a
re-run after the real TTS and alignment moves every cut and cue with the speech.

Usage (from the repository root, P = the project folder):
    python3 $P/assets/visual/3d/plan.py           # writes plan.json next to this file

The plan's `frames` is what render.sh renders (cut length + MARGIN); `cut_frames` is the cut's own length.

The closing logo card (the cta shot): shots.py builds a flat card from the cut's opts.
"""

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJ = HERE.parents[2]
FPS, MARGIN, HOLD_EXTRA = 30, 6, 6
SIZES = {"9:16": (1080, 1920), "16:9": (1920, 1080)}

# (cut, line id, split word index or None, {cue name: word index in that line}, opts)
# A word index counts the line's caption words from 0. Write one row per cut; a line with two scenes gets a second
# row with the word where the second scene starts.
CUTS = [
    ("c01_open", "L1", None, {"look": 1}, {}),
    ("c02_body", "L2", None, {}, {}),
    # The last line: the call to action with the logo card. card (x, y, z) is the card centre, card_w its width in
    # metres; cam is the level camera; card_at pops the card in.
    # ("c99_cta", "L20", None, {}, {"card": [0.35, 0.9, 2.35], "card_w": 1.1, "cam": [-0.1, -3.0, 1.6], "lens": 24,
    #                              "card_at": 1.5,
    #                              "logo": "packages/core/library/logos/<key>.png"}),
]


def size():
    aspect = json.loads((PROJ / "project.json").read_text()).get("aspect", "9:16")
    if aspect not in SIZES:
        sys.exit(f"project.json aspect {aspect}: this plan knows {', '.join(SIZES)}")
    return SIZES[aspect]


def frame(t):
    return int(t * FPS + 0.5)


def build_plan():
    tl = json.loads((PROJ / "build/timeline.json").read_text())
    caps = {c["id"]: [w for g in c["groups"] for w in g["words"]]
            for c in json.loads((PROJ / "build/captions.json").read_text())["lines"]}
    lines = {ln["id"]: ln for ln in tl["lines"]}
    for lid, ln in lines.items():
        if len(caps.get(lid, [])) != len(ln["units"]):
            sys.exit(f"{lid}: {len(caps.get(lid, []))} caption words for {len(ln['units'])} units; check build/captions.json")
    starts = []
    for i, (cut, lid, split, cues, _) in enumerate(CUTS):
        if lid not in lines:
            sys.exit(f"{cut}: no line {lid} in build/timeline.json")
        for k, w in [("split", split), *cues.items()]:
            if w is not None and not 0 <= w < len(caps[lid]):
                sys.exit(f"{cut}: {k} word {w} is outside {lid} (0..{len(caps[lid]) - 1})")
        line = lines[lid]
        t = 0.0 if i == 0 else (line.get("speech_start", line["file_start"]) if split is None else caps[lid][split]["start"])
        starts.append(t)
    bounds = [frame(t) for t in starts] + [frame(tl["duration"]) + HOLD_EXTRA]
    shots = []
    for i, (cut, lid, split, cues, opts) in enumerate(CUTS):
        n = bounds[i + 1] - bounds[i]
        if n <= 0:
            sys.exit(f"{cut}: no frames ({bounds[i]}..{bounds[i + 1]}); check the order of CUTS")
        t0 = bounds[i] / FPS
        cue_s = {k: round(max(0.0, caps[lid][w]["start"] - t0), 3) for k, w in cues.items()}
        shots.append({"shot": cut, "line": lid, "scene": lines[lid]["scene"], "start_frame": bounds[i],
                      "cut_frames": n, "frames": n + MARGIN, "start": round(t0, 3), "end": round(bounds[i + 1] / FPS, 3),
                      "cues": cue_s, "opts": opts})
    w, h = size()
    plan = {"w": w, "h": h, "fps": FPS, "timing_source": tl.get("timing_source", "measured"),
            "total_frames": bounds[-1], "shots": shots}
    out = HERE / "plan.json"
    out.write_text(json.dumps(plan, ensure_ascii=False, indent=1) + "\n")
    lens = sorted(s["cut_frames"] / FPS for s in shots)
    print(f"{len(shots)} cuts, {bounds[-1]} frames ({bounds[-1] / FPS:.2f}s), median {lens[len(lens) // 2]:.2f}s, "
          f"longest {lens[-1]:.2f}s ({plan['timing_source']} timing) -> {out}")
    if lens[-1] > 5:
        print("note: a cut is longer than 5 s; the what-if style asks for 5 s or less in the comic tone, so split it at a word")


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__.split("\n\n")[0]).parse_args()
    build_plan()
