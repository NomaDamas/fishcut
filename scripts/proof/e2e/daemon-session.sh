#!/usr/bin/env bash
# Runs the Proof runner's daemon helper (lib/daemon.sh) for a TypeScript caller (e2e/daemon.ts), so a standalone
# e2e run starts and stops the daemon exactly the way scripts/proof.sh does.
#
# Env in: FISHCUT_PROOF_ROOT, FISHCUT_PROOF_LIB, FISHCUT_PROOF_TMP, and optionally FISHCUT_DAEMON_CMD, FISHCUT_DAEMON_HEALTH_TIMEOUT,
# FISHCUT_DAEMON_PROJECTS_DIR (the test's own projects folder, lib/daemon.sh).
# stdout: one line, `READY <url> <socket> <port> <base64 of the /health body> <token or ->` or `ERROR <reason>`.
# The daemon stays up until this script's stdin closes (the caller ended or died) or it gets TERM/INT.
set -u
. "$FISHCUT_PROOF_LIB/proc.sh"
. "$FISHCUT_PROOF_LIB/daemon.sh"

finish() {
    local code=$?
    trap - EXIT INT TERM
    proof_daemon_stop
    exit "$code"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

if ! proof_daemon_start; then
    printf 'ERROR %s\n' "$(printf '%s' "$FISHCUT_DAEMON_ERROR" | tr '\n\t' '  ')"
    exit 1
fi
health_b64=$(printf '%s' "$FISHCUT_DAEMON_HEALTH" | base64 | tr -d '\n')
printf 'READY %s %s %s %s %s\n' "$FISHCUT_DAEMON_URL" "$FISHCUT_DAEMON_SOCKET" "$FISHCUT_DAEMON_PORT" "$health_b64" "${FISHCUT_DAEMON_TOKEN:--}"

# `cat` in the background, `wait` for it: bash runs the TERM trap while it waits, but not while a foreground
# command runs. `<&0` keeps stdin, which a background job of a non-interactive shell would lose.
cat <&0 >/dev/null &
wait "$!"
