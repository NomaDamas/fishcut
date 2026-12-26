#!/usr/bin/env bash
# Proof for the editor goals: one line per acceptance criterion.
#   bash scripts/proof.sh            all of AC-1..AC-14
#   bash scripts/proof.sh 1 3 AC-6   only those (a partial run; the Proof is the run without arguments)
# Prints exactly one line per AC on stdout, `PASS AC-n <summary>` or `FAIL AC-n <reason>`, and exits 0 only when
# every AC printed PASS. Everything else (details of a failure, notes) goes to stderr.
# A check is scripts/proof/checks/ac-<n>.sh (bash) or ac-<n>.ts (bun); a missing one is `FAIL AC-n not
# implemented`. The contract is in scripts/proof/README.md. Environment: FISHCUT_PROOF_CHECKS_DIR (other checks),
# FISHCUT_PROOF_CHECK_TIMEOUT (seconds per check once it holds the heavy lock, default 1800, 0 = none),
# FISHCUT_PROOF_LOCK_WAIT_TIMEOUT (seconds a heavy check may wait for the lock, default 7200, 0 = none), FISHCUT_PROOF_KEEP=1 (keep the temp folder),
# FISHCUT_PROOF_HEAVY_LOCK, FISHCUT_DAEMON_CMD, FISHCUT_DAEMON_HEALTH_TIMEOUT (see lib/), FISHCUT_PROOF_HYPERFRAMES_RUNTIME
# (lib/hyperframes-ready.ts), FISHCUT_ADDONS_DIR (the addons the checks and their daemon use; below).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE

FISHCUT_PROOF_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
FISHCUT_PROOF_LIB="$FISHCUT_PROOF_ROOT/scripts/proof/lib"
CHECKS_DIR=${FISHCUT_PROOF_CHECKS_DIR:-$FISHCUT_PROOF_ROOT/scripts/proof/checks}
TIMEOUT=${FISHCUT_PROOF_CHECK_TIMEOUT:-1800}
# Cap on waiting for the heavy lock, in seconds (default 7200, 0 = none). Not part of TIMEOUT.
LOCK_WAIT=${FISHCUT_PROOF_LOCK_WAIT_TIMEOUT:-7200}

. "$FISHCUT_PROOF_LIB/proc.sh"
. "$FISHCUT_PROOF_LIB/heavy.sh"
. "$FISHCUT_PROOF_LIB/daemon.sh"

# Which ACs to run.
acs=""
export FISHCUT_PROOF_FINAL=0
if [ "$#" -eq 0 ]; then
    export FISHCUT_PROOF_FINAL=1
    acs="1 2 3 4 5 6 7 8 9 10 11 12 13 14"
else
    for arg in "$@"; do
        n=$(printf '%s' "$arg" | tr 'A-Z' 'a-z' | sed 's/^ac-//')
        case "$n" in
            [1-9] | 1[0-4]) acs="$acs $n" ;;
            *) echo "proof: unknown AC '$arg' (use 1..14 or AC-1..AC-14)" >&2; exit 2 ;;
        esac
    done
    echo "proof: partial run (AC$acs); the Proof is the run without arguments" >&2
fi

# One temp folder for the whole run. Unix socket paths are short on macOS, so keep the base short.
tmp_base=${TMPDIR:-/tmp}
tmp_base=${tmp_base%/}
if [ "${#tmp_base}" -gt 64 ]; then tmp_base=/tmp; fi
FISHCUT_PROOF_TMP=$(mktemp -d "$tmp_base/proof.XXXXXX") || { echo "proof: cannot create a temp folder" >&2; exit 2; }
export FISHCUT_PROOF_ROOT FISHCUT_PROOF_LIB FISHCUT_PROOF_TMP
# The daemon runs on a temp data folder, but the checks need what this machine installed outside the program folder
# (packages/core/addons: the pinned HyperFrames, the shared audio pack). Name that addons folder once, before the data
# folder is cleared, so the hyperframes preflight, the checks and the daemon all read the same one (read only).
# A program folder without that module (a runner test's minimal copy) has no addons to share.
if [ -z "${FISHCUT_ADDONS_DIR:-}" ] && [ -f "$FISHCUT_PROOF_ROOT/packages/core/addons/index.ts" ]; then
    FISHCUT_ADDONS_DIR=$(cd "$FISHCUT_PROOF_ROOT" && bun -e 'import { addonsDir } from "./packages/core/addons/index.ts"; console.log(addonsDir())') ||
        { echo "proof: cannot name the addons folder (packages/core/addons)" >&2; exit 2; }
fi
if [ -n "${FISHCUT_ADDONS_DIR:-}" ]; then export FISHCUT_ADDONS_DIR; fi
# Clear an enclosing run's Fishcut endpoint before checks spawn their own fixtures.
# Daemon checks receive this runner's FISHCUT_DAEMON_* exports. e2e/daemon.ts can set a projects folder for its own daemon.
unset FISHCUT_SOCKET FISHCUT_DATA_DIR FISHCUT_PROJECTS_DIR FISHCUT_DAEMON_PROJECTS_DIR FISHCUT_OUTPUT_DIR

CHECK_PID=""
WATCHDOG_PID=""
cleanup() {
    local code=$?
    trap - EXIT INT TERM
    if [ -n "$WATCHDOG_PID" ]; then proof_stop_tree "$WATCHDOG_PID"; fi
    if [ -n "$CHECK_PID" ]; then proof_stop_tree "$CHECK_PID"; fi
    proof_daemon_stop || true
    if [ "${FISHCUT_PROOF_KEEP:-0}" = 1 ]; then
        echo "proof: kept $FISHCUT_PROOF_TMP" >&2
    else
        case "$FISHCUT_PROOF_TMP" in
            */proof.??????) rm -rf -- "$FISHCUT_PROOF_TMP" ;;
        esac
    fi
    exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$FISHCUT_PROOF_TMP/logs" || exit 2
printf 'proof: run=%s logs=%s/logs\n' "$FISHCUT_PROOF_TMP" "$FISHCUT_PROOF_TMP" >&2

one_line() {
    tr '\t\r\n' '   ' | sed 's/  */ /g; s/^ //; s/ $//' | cut -c1-300
}

last_line() {
    grep -v '^[[:space:]]*$' "$1" 2>/dev/null | tail -n 1
}

# Words after `# proof:` (or `// proof:`) in the check file.
check_tags() {
    sed -n -E 's/^(#|\/\/)[[:space:]]*proof:[[:space:]]*//p' "$1" | tr '\n' ' '
}

fail=0
progress() { printf 'proof: run=%s AC-%s %s\n' "$FISHCUT_PROOF_TMP" "$1" "$2" >&2; }
pass_line() { printf 'PASS AC-%s %s\n' "$1" "$2"; progress "$1" passed; }
fail_line() { printf 'FAIL AC-%s %s\n' "$1" "$2"; progress "$1" failed; fail=1; }

run_check() {
    local n=$1 file="" interp tags prefix wrapper out err log_dir code watchdog timed_out summary reason lock_marker lock_waited
    if [ -f "$CHECKS_DIR/ac-$n.sh" ]; then file="$CHECKS_DIR/ac-$n.sh"; interp=bash
    elif [ -f "$CHECKS_DIR/ac-$n.ts" ]; then file="$CHECKS_DIR/ac-$n.ts"; interp=bun
    fi
    if [ -z "$file" ]; then fail_line "$n" "not implemented"; return; fi

    tags=" $(check_tags "$file") "
    # A check that needs the pinned HyperFrames fails at once with the install command, before the lock and the daemon.
    case "$tags" in
        *" hyperframes "*)
            if ! reason=$(cd "$FISHCUT_PROOF_ROOT" && bun "$FISHCUT_PROOF_LIB/hyperframes-ready.ts" 2>&1 </dev/null); then
                fail_line "$n" "$(printf '%s' "$reason" | one_line)"; return
            fi
            ;;
    esac
    prefix=""
    case "$tags" in
        *" heavy "*) if wrapper=$(proof_heavy_wrapper); then prefix=$wrapper; fi ;;
    esac
    case "$tags" in
        *" daemon "*)
            if ! proof_daemon_start; then fail_line "$n" "daemon did not start: $FISHCUT_DAEMON_ERROR"; return; fi
            ;;
    esac

    log_dir="$FISHCUT_PROOF_TMP/logs"
    out="$log_dir/ac-$n.out"
    err="$log_dir/ac-$n.err"
    mkdir -p "$FISHCUT_PROOF_TMP/work/ac-$n"
    export FISHCUT_PROOF_AC=$n FISHCUT_PROOF_WORK="$FISHCUT_PROOF_TMP/work/ac-$n"

    # Under the heavy lock the check starts through a small starter that creates $lock_marker the moment the
    # wrapper has granted the lock; the timeout is armed from then on, the lock wait has its own cap.
    lock_marker=""
    lock_waited="$FISHCUT_PROOF_TMP/logs/ac-$n.lockwait"
    if [ -n "$prefix" ]; then
        lock_marker="$FISHCUT_PROOF_TMP/logs/ac-$n.locked"
        progress "$n" "waiting-for-lock work=$FISHCUT_PROOF_WORK"
        # Keep progress on the runner's stderr, separate from the check's error log.
        # Announce acquisition inside the wrapper even when both watchdogs are disabled.
        # The wrapper records its argv on a single line.
        local starter='touch "$1" || exit 1; printf "%s\n" "$2" >&3; shift 2; exec "$@" 3>&-'
        (cd "$FISHCUT_PROOF_ROOT" && exec "$prefix" bash -c "$starter" proof-start "$lock_marker" \
            "proof: run=$FISHCUT_PROOF_TMP AC-$n running work=$FISHCUT_PROOF_WORK" "$interp" "$file") >"$out" 3>&2 2>"$err" </dev/null &
    else
        progress "$n" "running work=$FISHCUT_PROOF_WORK"
        (cd "$FISHCUT_PROOF_ROOT" && exec "$interp" "$file") >"$out" 2>"$err" </dev/null &
    fi
    CHECK_PID=$!

    watchdog=""
    timed_out="$FISHCUT_PROOF_TMP/logs/ac-$n.timeout"
    if [ "$TIMEOUT" -gt 0 ] 2>/dev/null || { [ -n "$lock_marker" ] && [ "$LOCK_WAIT" -gt 0 ] 2>/dev/null; }; then
        (
            if [ -n "$lock_marker" ]; then
                w=0
                while [ ! -e "$lock_marker" ]; do
                    if [ "$LOCK_WAIT" -gt 0 ] && [ "$w" -ge "$LOCK_WAIT" ]; then
                        echo "$w" >"$lock_waited"; proof_stop_tree "$CHECK_PID"; exit 0
                    fi
                    sleep 1; w=$((w + 1))
                done
            fi
            # Only a sleep that ran to its end is a timeout: proof_stop_tree stops this watchdog's sleep before the
            # watchdog itself, and under load the watchdog ran on and marked a check that had already finished (#2301).
            if [ "$TIMEOUT" -gt 0 ] && sleep "$TIMEOUT"; then : >"$timed_out"; proof_stop_tree "$CHECK_PID"; fi
        ) >/dev/null 2>&1 &
        watchdog=$!
        WATCHDOG_PID=$watchdog
    fi
    wait "$CHECK_PID"
    code=$?
    if [ -n "$watchdog" ]; then
        proof_stop_tree "$watchdog"
        WATCHDOG_PID=""
    fi
    CHECK_PID=""

    if [ -f "$lock_waited" ]; then
        reason="waited $(cat "$lock_waited")s for the heavy lock"
    elif [ -f "$timed_out" ]; then
        reason="timed out after ${TIMEOUT}s"
    elif [ "$code" -ne 0 ]; then
        reason=$(last_line "$out")
        [ -n "$reason" ] || reason=$(last_line "$err")
        [ -n "$reason" ] || reason="exit code $code"
    fi

    if [ -f "$lock_waited" ] || [ -f "$timed_out" ] || [ "$code" -ne 0 ]; then
        fail_line "$n" "$(printf '%s' "$reason" | one_line)"
        {
            echo "proof: AC-$n details (exit $code; FISHCUT_PROOF_KEEP=1 keeps the logs)"
            tail -n 15 "$out" 2>/dev/null | sed 's/^/  | /'
            tail -n 15 "$err" 2>/dev/null | sed 's/^/  ! /'
        } >&2
    else
        summary=$(last_line "$out" | one_line)
        pass_line "$n" "${summary:-ok}"
    fi
}

for n in $acs; do
    run_check "$n"
done

exit "$fail"
