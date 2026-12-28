#!/usr/bin/env bash
# The commit-time lane of `bun run test` (#2301): the same files minus the slow ones listed in scripts/test-slow.txt.
# It does not replace the full run. Before a merge run `bun run test`.
set -euo pipefail
cd "$(dirname "$0")/.."

ignore=()
while IFS= read -r file; do
    case "$file" in '' | '#'*) continue ;; esac
    if [[ ! -f "$file" ]]; then
        printf 'Stale test path in scripts/test-slow.txt: %s\n' "$file" >&2
        exit 1
    fi
    ignore+=(--path-ignore-patterns="**/$file")
done <scripts/test-slow.txt

exec bun test --parallel="${FISHCUT_TEST_WORKERS:-6}" --timeout=20000 --timings=.cache/test-timings.json \
    --path-ignore-patterns '**/*.e2e.test.*' --path-ignore-patterns '**/dist/**' "${ignore[@]}" \
    ./packages ./apps ./scripts/proof ./scripts/tools
