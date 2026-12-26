#!/usr/bin/env bash
# The Proof of goal reference-remake. Starts the throwaway daemon (data and projects folders under
# .remake-proof/<timestamp>/, never ~/.fishcut or ~/Movies/Fishcut), runs the checks, and stops the daemon at exit.
#   bash scripts/remake-proof/run.sh [--ac N]... [--ref R1] [--calibrate] [--skip-proof] [--json]
#   REMAKE_STUB=1  build a stub draft from the analysis record instead of running the remake command (README.md)
#   FISHCUT_REMAKE_REFS_DIR, FISHCUT_REMAKE_ANALYSIS_DIR, FISHCUT_REMAKE_BUNDLE_<ID>  where the media and analyses are
# One `PASS AC-n ...` or `FAIL AC-n ...` line per item; exit 0 only when every requested item passes.
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT" || exit 2
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
export CAPCUT_PROOF_DIRNAME=.remake-proof CAPCUT_PROOF_STAMP="$STAMP"

cleanup() {
    bash "$ROOT/scripts/capcut-proof/env-down.sh" >&2 || echo "run.sh: env-down reported a leftover process" >&2
}
trap cleanup EXIT
trap 'exit 130' INT TERM

bash "$ROOT/scripts/capcut-proof/env-up.sh" >&2 || { echo "run.sh: the throwaway daemon did not come up" >&2; exit 2; }
# shellcheck disable=SC1090
. "$ROOT/.remake-proof/$STAMP/env.sh"
bun "$ROOT/apps/cli/src/remake-proof/main.ts" --run-dir "$ROOT/.remake-proof/$STAMP" "$@"
