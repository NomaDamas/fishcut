#!/usr/bin/env bash
# AC-5: every approved basic-edit feature (e2e/features.json) has at least one command test and one UI test, and
# those tests pass in this run.
#   1. feature table (e2e/feature-table.ts): 0 features missing a side, 0 tag problems
#   2. every test file that holds a `covers(...)` tag runs with FISHCUT_E2E_REQUIRE=1 (a missing Chromium or Electron
#      fails instead of skipping) and must pass with 0 skipped tests in those files
# The last stdout line is the summary.
# proof: heavy
cd "$FISHCUT_PROOF_ROOT" || exit 2
work=${FISHCUT_PROOF_WORK:-$(mktemp -d)}
mkdir -p "$work"

if ! bun scripts/proof/e2e/feature-table.ts >"$work/table.txt" 2>&1; then
    grep -E 'MISSING|^problem' "$work/table.txt" >&2
    echo "FAIL feature table: $(tail -n 1 "$work/table.txt")"
    echo "AC-5: $(tail -n 1 "$work/table.txt")"
    exit 1
fi
echo "PASS feature table: $(tail -n 1 "$work/table.txt")"

files=$(bun scripts/proof/e2e/feature-table.ts --json | jq -r '[.rows[] | (.command + .ui)[] | .file] | unique | .[]')
count=$(printf '%s\n' "$files" | grep -c .)
# shellcheck disable=SC2086
FISHCUT_E2E_REQUIRE=1 bun test $files >"$work/tagged-tests.log" 2>&1
code=$?
pass=$(sed -n 's/^ *\([0-9][0-9]*\) pass$/\1/p' "$work/tagged-tests.log" | tail -n 1)
nfail=$(sed -n 's/^ *\([0-9][0-9]*\) fail$/\1/p' "$work/tagged-tests.log" | tail -n 1)
skip=$(sed -n 's/^ *\([0-9][0-9]*\) skip$/\1/p' "$work/tagged-tests.log" | tail -n 1)
if [ "$code" -ne 0 ] || [ "${skip:-0}" -ne 0 ]; then
    grep -E '^\(fail\)|^\(skip\)|error:' "$work/tagged-tests.log" | head -n 20 >&2
    echo "FAIL tagged tests: exit $code, ${pass:-?} pass, ${nfail:-?} fail, ${skip:-0} skip in $count files"
    echo "AC-5: the tagged tests do not all pass (exit $code, ${nfail:-?} fail, ${skip:-0} skip; log $work/tagged-tests.log)"
    exit 1
fi
echo "PASS tagged tests: ${pass:-?} pass, 0 fail, 0 skip in $count files"
echo "$(tail -n 1 "$work/table.txt"); their $count test files pass (${pass:-?} tests, 0 skipped)"
