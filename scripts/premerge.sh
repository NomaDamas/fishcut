#!/usr/bin/env bash
# Everything a code change runs before its merge, in one command (#2546).
#   bash scripts/premerge.sh          static checks, repository checks, every test, the changed test files as Ubuntu runs
#                                     them, every end-to-end test
#   bash scripts/premerge.sh 4 AC-9   the same, and these Proof ACs (CONTRIBUTING.md says which a change needs)
# One PASS/FAIL line per step, then the commit they hold for. Exit 1 when a step failed, 2 when it did not start:
# uncommitted files, an unfinished merge, an origin/main that is not merged in, or no Electron in this checkout. Do not
# commit or edit in this checkout while it runs, and start no other heavy work: a daemon's build changes or a test times
# out, and a step fails for a reason that is not the code.
# A NOTE line is work these steps cannot do: a change that goes into the app is still to be checked in a packed app.
# A commit that passed also gets a line in premerge-passed (the commit, the time, the Proof ACs), in the git folder that
# every worktree of this clone shares. Who merges a PR can see there whether its commits went through these steps.
# Environment: FISHCUT_E2E_WORKERS (end-to-end files at a time, default 2), FISHCUT_TEST_WORKERS (bun run test),
# FISHCUT_HEAVY_LOCK (scripts/proof/lib/with-heavy-lock.sh: the end-to-end steps take turns with other sessions).
# On macOS it does not start either where the login keychain cannot be read: the shell of an ended login session or of SSH.
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2

stop() {
    printf 'premerge: %s\n' "$1" >&2
    exit 2
}
# The key and publishing tests write to the login keychain. Without it they fail, after the turns before them were waited for.
if command -v security >/dev/null && ! keychain=$(security show-keychain-info 2>&1); then
    stop "the login keychain cannot be read (${keychain##*: }); run it from a terminal opened after the last login to this Mac"
fi
[ -z "$(git ls-files --unmerged)" ] || stop "a merge has conflicts left: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"
[ -z "$(git status --porcelain)" ] || stop "uncommitted files; commit them first, the result holds for one commit"
git fetch -q origin main || stop "could not read origin/main"
git merge-base --is-ancestor origin/main HEAD || stop "origin/main is not merged in; merge it first"
# A new worktree has no Electron of its own: the export tests fail and the window tests are skipped, minutes into the run.
electron=$(bun -e 'const { locateElectron } = await import("./apps/desktop/electron/locations.ts");
const found = locateElectron(process.cwd());
if (!found.ok) { console.log(`${found.reason}; install it: ${found.fix}`); process.exit(1); }') || stop "$electron"

head=$(git rev-parse HEAD)
tmp=${TMPDIR:-/tmp}
logs=$(mktemp -d "${tmp%/}/fishcut-premerge.XXXXXX") || stop "cannot create a folder for the logs"
printf 'premerge: %s, logs in %s\n' "$(git rev-parse --short HEAD)" "$logs"

failed=0
step() {
    local name=$1 start=$SECONDS code
    shift
    "$@" >"$logs/$name.log" 2>&1
    code=$?
    if [ "$code" -eq 0 ]; then
        printf 'PASS %s (%ss)\n' "$name" "$((SECONDS - start))"
        return
    fi
    failed=1
    printf 'FAIL %s (exit %s, %ss): %s\n' "$name" "$code" "$((SECONDS - start))" "$logs/$name.log"
    # the failed lines of the checks (FAIL ...) and of the tests ((fail) ...), else the end of the log
    grep -E '^(FAIL |\(fail\) )' "$logs/$name.log" | head -n 20 | sed 's/^/  | /' | grep . || tail -n 15 "$logs/$name.log" | sed 's/^/  | /'
}

# ui-system-ax measures how fast the screen answers a key. Other work only makes that slower, so it runs by itself, before
# this run has loaded the machine, and a result over the limit is measured again: a real slowdown is over it three times.
alone=apps/web/test/ui-system-ax.e2e.test.ts
e2e=()
while IFS= read -r file; do
    [ "$file" = "$alone" ] || e2e+=("./$file")
done < <(git ls-files 'apps/*/test/*.e2e.test.*' 'scripts/proof/tests/*.e2e.test.*')
turn=(bash scripts/proof/lib/with-heavy-lock.sh env FISHCUT_E2E_REQUIRE=1 bun test --timeout=180000)

ui_speed() {
    local try
    for try in 1 2 3; do
        "${turn[@]}" "./$alone" && return 0
        echo "premerge: try $try of 3 failed"
    done
    return 1
}

[ ! -f "$alone" ] || step ui-speed ui_speed
step static bash scripts/check.sh
step repository ./fishcut check
step tests bun run test
# The steps above have the pinned FFmpeg. The Ubuntu check of the public repository has none (#2918).
step portable bash scripts/test-portable.sh --changed
[ "${#e2e[@]}" -eq 0 ] || step e2e "${turn[@]}" --parallel="${FISHCUT_E2E_WORKERS:-2}" "${e2e[@]}"
[ "$#" -eq 0 ] || step proof bash scripts/proof.sh "$@"

if [ "$(git rev-parse HEAD)" != "$head" ] || [ -n "$(git status --porcelain)" ]; then
    echo "FAIL checkout changed while the steps ran; the results hold for no commit"
    failed=1
fi
git fetch -q origin main && ! git merge-base --is-ancestor origin/main "$head" &&
    echo "NOTE origin/main moved on; merge it and check again what the two changes share"
# The tests run in a checkout, whose development installs hide what the app lacks (AGENTS.md, 모듈 경계).
git diff --quiet "origin/main...$head" -- apps packages package.json bun.lock ':(exclude)*.md' ':(exclude,glob)**/test/**' ':(exclude,glob)**/*.test.*' ||
    echo "NOTE this change goes into the app; before the merge, check it with bin/fishcut of a packed app (dir target) and a new data folder"
if [ "$failed" -eq 0 ]; then
    record=$(git rev-parse --git-common-dir)/premerge-passed
    printf '%s\n' "$head $(date -u +%Y-%m-%dT%H:%M:%SZ)${*:+ $*}" >>"$record" || echo "NOTE could not write $record"
    printf 'PASS premerge for %s\n' "$head"
fi
exit "$failed"
