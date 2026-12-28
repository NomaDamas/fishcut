#!/usr/bin/env bash
# Undo env-up.sh: stop the throwaway daemon it started (only that one, found by its data folder), remove its socket
# folder and the state file, and prove that no process of it is left. Report folders (.capcut-proof/<timestamp>/ with
# report.json) and the daemon data stay (git-ignored); delete a folder yourself when you no longer need it.
# Exit 0 clean (also when nothing was up), 1 when a process of the throwaway daemon is still alive.
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT" || exit 2
PROOF_DIRNAME=${CAPCUT_PROOF_DIRNAME:-.capcut-proof}
STATE_FILE="$ROOT/$PROOF_DIRNAME/env.state"

if [ ! -e "$STATE_FILE" ]; then
    echo "env-down: nothing is up (no $STATE_FILE)"
    exit 0
fi
# shellcheck disable=SC1090
. "$STATE_FILE"
case "$DATA_DIR" in
    "$ROOT/$PROOF_DIRNAME/"*) ;;
    *) echo "env-down: refusing a data folder outside .capcut-proof: $DATA_DIR" >&2; exit 2 ;;
esac

# Everything the daemon started (job workers and the export renderer run in their own process groups and carry no
# --data-dir) is found from the daemon's process tree before the daemon goes, so the check below can name them.
alive() { pgrep -f -- "--data-dir $DATA_DIR" 2>/dev/null; }
descendants() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do echo "$c"; descendants "$c"; done; }
tree=""
for d in $(alive); do tree="$tree $d $(descendants "$d")"; done
stragglers() { local p; for p in $tree; do if kill -0 "$p" 2>/dev/null; then echo "$p"; fi; done; }

# graceful stop through the CLI, with the throwaway endpoint only
FISHCUT_DATA_DIR=$DATA_DIR FISHCUT_SOCKET=$SOCKET ./fishcut stop --no-start >/dev/null 2>&1 || true

# the daemon was started with --data-dir <DATA_DIR>; wait for it and its tree to go, then end what is left
for _ in 1 2 3 4 5 6 7 8 9 10; do
    [ -z "$(alive)$(stragglers)" ] && break
    sleep 1
done
pids="$(alive) $(stragglers)"
if [ -n "${pids// /}" ]; then
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null
    sleep 2
    pids="$(alive) $(stragglers)"
    # shellcheck disable=SC2086
    [ -n "${pids// /}" ] && kill -9 $pids 2>/dev/null
    sleep 1
fi

rm -f "$SOCKET"
[ -n "${SOCKET_DIR:-}" ] && [ -d "$SOCKET_DIR" ] && rmdir "$SOCKET_DIR" 2>/dev/null
rm -f "$STATE_FILE"

left="$(alive) $(stragglers)"
left=${left# }
if [ -n "${left// /}" ]; then
    echo "env-down: still running: $left" >&2
    exit 1
fi
echo "env-down: stopped; no process of the throwaway daemon is left ($DATA_DIR)"
