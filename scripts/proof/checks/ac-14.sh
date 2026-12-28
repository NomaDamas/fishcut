#!/usr/bin/env bash
# AC-14 (flow parity): every step of the short-form flow (import, cut, captions, music, export dialog) and of the
# advanced panel stage (STAGE_LABELS in capcut-flow/verdicts.ts, the one stage list) is recorded in
# the local, git-ignored verdict file with both window captures and a verdict of same, fixed or exception, each with
# its evidence; zero `open` steps. A missing verdict file fails (the goal is not done until it exists).
# The checker is scripts/proof/capcut-flow/verdicts.ts; its fields are in scripts/proof/README.md
# ("AC-14 흐름 판정 검사"). FISHCUT_AC14_VERDICTS names another verdict file (default
# <research root>/2026-11-14-capcut-flow/external/verdicts.json; the research root is <repo>/research, else the main
# worktree's research folder), FISHCUT_AC14_STAGES checks only those stages (the committed one-step
# sample: FISHCUT_AC14_VERDICTS=scripts/proof/capcut-flow/sample/verdicts.json FISHCUT_AC14_STAGES=import).
cd "$FISHCUT_PROOF_ROOT" || exit 2
if [ "${FISHCUT_PROOF_FINAL:-0}" = 1 ]; then
    bun scripts/proof/capcut-flow/verdicts.ts --final
else
    bun scripts/proof/capcut-flow/verdicts.ts
fi
