#!/usr/bin/env bash
# AC-13 (cleanup): the repository's issues and PRs after the goal, read with `gh` only (no writes):
# open issues = the external list (+ the tracking issue while the result PR is open), every issue closed since the
# goal start has a closing comment, commit or PR, and the only open PR is the goal's (result) PR.
# The list and the repository are in scripts/proof/fixtures/cleanup.json; the rules are in
# scripts/proof/lib/cleanup-check.ts. FISHCUT_AC13_RESULT_BRANCH names the result branch when its PR body does not
# close the tracking issue. FISHCUT_AC13_SNAPSHOT reads a saved `gh` answer instead (for a run without network).
cd "$FISHCUT_PROOF_ROOT" || exit 2
args=(--save "$FISHCUT_PROOF_WORK/gh-snapshot.json")
if [ -n "${FISHCUT_AC13_SNAPSHOT:-}" ]; then args=(--snapshot "$FISHCUT_AC13_SNAPSHOT"); fi
bun scripts/proof/lib/cleanup-check.ts "${args[@]}"
