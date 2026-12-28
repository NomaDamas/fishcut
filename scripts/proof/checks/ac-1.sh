#!/usr/bin/env bash
# AC-1: `bun test packages/core` passes, and it covers document, commands, history and planner.
# The last stdout line is the summary the runner prints.
cd "$FISHCUT_PROOF_ROOT" || exit 2

log="$FISHCUT_PROOF_WORK/bun-test.log"
bun test packages/core >"$log" 2>&1
code=$?
pass=$(sed -n 's/^ *\([0-9][0-9]*\) pass$/\1/p' "$log" | tail -n 1)
nofail=$(sed -n 's/^ *\([0-9][0-9]*\) fail$/\1/p' "$log" | tail -n 1)
if [ "$code" -ne 0 ]; then
    tail -n 20 "$log" >&2
    echo "bun test packages/core failed (exit $code, ${nofail:-?} fail, ${pass:-?} pass)"
    exit 1
fi

# The AC names four areas; a package with only a smoke test must not pass it.
missing=""
for area in document commands history planner; do
    if ! find packages/core -path '*/node_modules' -prune -o -type f -name '*.test.ts' -print |
        grep -Eq "(^|/)${area}([/.-]|\$)"; then
        missing="$missing $area"
    fi
done
if [ -n "$missing" ]; then
    echo "bun test packages/core passes (${pass:-?} pass) but no test file covers:$missing"
    exit 1
fi
echo "bun test packages/core: ${pass:-?} pass, ${nofail:-0} fail; document, commands, history, planner covered"
