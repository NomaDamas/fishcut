#!/usr/bin/env bash
# Static layers for the current editor (gate on every row): lint and formatter, types per package, dependency direction, UI icons,
# macro file size, example posters, glossary words.
#   bash scripts/check.sh
# One PASS/FAIL line per check, the tail of the output under a FAIL, exit 1 when any check fails.
# Scope is apps/, packages/, scripts/proof and the TypeScript files of scripts/tools (biome and tsc), and the JavaScript of
# scripts/readme-demo (biome); the Python repository tools (scripts/tools, ./fishcut) have their own checks (./fishcut check).
# The glossary check is the exception: it reads every tracked file its rules name, as Proof AC-12 does.
set -u
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT" || exit 2

# Pinned tools only: the root devDependencies must be installed. bunx would download the latest biome/tsc when they
# are missing and lint with a version the repo does not pin, so fail fast with the install command instead.
BIOME=node_modules/.bin/biome
TSC=node_modules/.bin/tsc
if [ ! -x "$BIOME" ] || [ ! -x "$TSC" ]; then
    echo "FAIL deps root dependencies missing ($BIOME or $TSC not found); run: bun install --frozen-lockfile"
    exit 1
fi

fail=0
check() {
    local name=$1 out code last
    shift
    out=$("$@" 2>&1)
    code=$?
    if [ "$code" -eq 0 ]; then
        last=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -n 1)
        printf 'PASS %s%s\n' "$name" "${last:+: $last}"
    else
        printf 'FAIL %s (exit %s)\n' "$name" "$code"
        printf '%s\n' "$out" | tail -n 25 | sed 's/^/  | /'
        fail=1
    fi
}

paths=""
for d in apps packages scripts/proof scripts/readme-demo scripts/tools; do
    [ -d "$d" ] && paths="$paths $d"
done
# shellcheck disable=SC2086
check "lint biome check$paths" "$BIOME" check $paths

# Each benchmark keeps native test dependencies in its own lockfile.
check "deps benchmark workspaces" bun run deps:bench

for dir in apps/* packages/* scripts/proof scripts/tools scripts/proof/bench/*; do
    [ -f "$dir/tsconfig.json" ] && check "types tsc --noEmit -p $dir" "$TSC" --noEmit -p "$dir"
done

check "deps dependency direction" bun scripts/proof/lib/check-deps.ts
check "ui icons come from react-icons, no hand-drawn svg; btn only from Button" bun scripts/proof/lib/ui-icon-check.ts
# A file with a `with { type: "macro" }` import must stay under Bun's transpiler cache size limit (#2127, #2142).
check "macro files with a macro import stay under the Bun transpiler cache size limit (#2127)" bun scripts/proof/lib/macro-size-check.ts
# The 3D kit and the files it loads compile on the Python floor it promises (#2358; Blender's own Python is that floor).
check "python the 3D kit compiles on its Python floor" bun scripts/proof/lib/python-floor-check.ts
check "posters every script style has a fresh example poster" bun scripts/proof/lib/style-posters.ts --check
# The same command as Proof AC-12 (scripts/proof/checks/ac-12.sh). It runs here too because a PR that skips the
# Proof still runs this script, and a banned word then reaches main unseen.
check "glossary no word docs/glossary.md bans" bun scripts/proof/lib/glossary-check.ts --max 200

exit "$fail"
