# Daemon lifecycle for the Proof runner (sourced; needs proc.sh and FISHCUT_PROOF_ROOT, FISHCUT_PROOF_TMP).
#
# proof_daemon_start  starts the daemon on a Unix socket and a free 127.0.0.1 port under $FISHCUT_PROOF_TMP, waits for
#                  GET /health (FISHCUT_DAEMON_HEALTH_TIMEOUT seconds, default 30) and exports
#                  FISHCUT_DAEMON_SOCKET, FISHCUT_DAEMON_PORT, FISHCUT_DAEMON_URL, FISHCUT_DAEMON_HEALTH (the /health body) and
#                  FISHCUT_DAEMON_TOKEN (the per-start token from <data>/daemon.json, empty when the daemon writes none;
#                  send it as `Authorization: Bearer $FISHCUT_DAEMON_TOKEN` to the port).
#                  Returns 1 with FISHCUT_DAEMON_ERROR set when it cannot, after stopping what it started.
#                  The daemon gets FISHCUT_PROJECTS_DIR=$FISHCUT_PROOF_TMP/daemon/projects (#1017, #1129): a
#                  FISHCUT_PROJECTS_DIR inherited from the caller's environment is ignored, so a run never writes
#                  into a real projects folder. Only FISHCUT_DAEMON_PROJECTS_DIR, which e2e/daemon.ts sets from the folder
#                  a test passes in its own `env` (two daemons with their own folders, #1149), replaces that folder.
#                  and FISHCUT_EXIT_WITH_PID (default: this shell's pid), so a killed check leaves no daemon (apps/server/src/parent-watch.ts).
# proof_daemon_stop   stops the daemon and everything below it, removes the socket. Safe to call twice.
#
# FISHCUT_DAEMON_CMD is the start command; {socket}, {port} and {data} are replaced. It runs with the repository
# root as its working directory. The default is the real daemon, apps/server/main.ts (apps/server/README.md):
# it exits 0 on TERM, removes its socket, and answers /health with {build_id, git_sha, started_at, pid, ...}.
FISHCUT_DAEMON_DEFAULT_CMD="bun apps/server/main.ts --socket {socket} --port {port} --data-dir {data}"
FISHCUT_DAEMON_PID=""
FISHCUT_DAEMON_SOCKET=""
FISHCUT_DAEMON_PORT=""
FISHCUT_DAEMON_URL=""
FISHCUT_DAEMON_HEALTH=""
FISHCUT_DAEMON_TOKEN=""
FISHCUT_DAEMON_ERROR=""

proof_free_port() {
    bun -e 'const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); console.log(s.port); s.stop(true);'
}

# The token the real daemon writes into <data>/daemon.json (one `"token": "<hex>"` line); empty when absent.
proof_daemon_token() {
    [ -f "$1" ] || return 0
    sed -n 's/^[[:space:]]*"token":[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$1" | head -n 1
}

proof_daemon_start() {
    FISHCUT_DAEMON_ERROR=""
    [ -n "${FISHCUT_DAEMON_PID:-}" ] && return 0
    local dir="$FISHCUT_PROOF_TMP/daemon" sock port template cmd timeout deadline body tail_log token
    mkdir -p "$dir/data" || { FISHCUT_DAEMON_ERROR="cannot create $dir"; return 1; }
    sock="$dir/daemon.sock"
    # sun_path holds 104 bytes on macOS; leave room.
    if [ "${#sock}" -gt 100 ]; then FISHCUT_DAEMON_ERROR="socket path is too long (${#sock} chars); set TMPDIR to a short folder"; return 1; fi
    port=$(proof_free_port) || { FISHCUT_DAEMON_ERROR="cannot find a free 127.0.0.1 port"; return 1; }
    template=${FISHCUT_DAEMON_CMD:-$FISHCUT_DAEMON_DEFAULT_CMD}
    if [ -z "${FISHCUT_DAEMON_CMD:-}" ] && [ ! -e "$FISHCUT_PROOF_ROOT/apps/server/main.ts" ]; then
        FISHCUT_DAEMON_ERROR="apps/server/main.ts does not exist yet (set FISHCUT_DAEMON_CMD to start another daemon)"
        return 1
    fi
    cmd=${template//\{socket\}/$sock}
    cmd=${cmd//\{port\}/$port}
    cmd=${cmd//\{data\}/$dir/data}
    # A pathless project (#1017) belongs to this run's temporary projects folder (or the test's own, #1149).
    (cd "$FISHCUT_PROOF_ROOT" && FISHCUT_EXIT_WITH_PID=${FISHCUT_EXIT_WITH_PID:-$$} FISHCUT_PROJECTS_DIR="${FISHCUT_DAEMON_PROJECTS_DIR:-$dir/projects}" exec bash -c "exec $cmd") >"$dir/daemon.log" 2>&1 &
    FISHCUT_DAEMON_PID=$!

    timeout=${FISHCUT_DAEMON_HEALTH_TIMEOUT:-30}
    deadline=$(($(date +%s) + timeout))
    while :; do
        if ! kill -0 "$FISHCUT_DAEMON_PID" 2>/dev/null; then
            tail_log=$(tail -n 3 "$dir/daemon.log" 2>/dev/null | tr '\n\t' '  ')
            FISHCUT_DAEMON_ERROR="daemon exited before /health answered: $tail_log"
            FISHCUT_DAEMON_PID=""
            return 1
        fi
        token=$(proof_daemon_token "$dir/data/daemon.json")
        if body=$(curl -fsS --max-time 2 ${token:+-H "Authorization: Bearer $token"} "http://127.0.0.1:$port/health" 2>/dev/null) && [ -n "$body" ]; then
            break
        fi
        if [ "$(date +%s)" -ge "$deadline" ]; then
            FISHCUT_DAEMON_ERROR="/health did not answer within ${timeout}s"
            proof_daemon_stop
            return 1
        fi
        sleep 0.2
    done
    FISHCUT_DAEMON_SOCKET=$sock
    FISHCUT_DAEMON_PORT=$port
    FISHCUT_DAEMON_URL="http://127.0.0.1:$port"
    FISHCUT_DAEMON_HEALTH=$body
    FISHCUT_DAEMON_TOKEN=$token
    export FISHCUT_DAEMON_SOCKET FISHCUT_DAEMON_PORT FISHCUT_DAEMON_URL FISHCUT_DAEMON_HEALTH FISHCUT_DAEMON_TOKEN
    return 0
}

proof_daemon_stop() {
    if [ -n "${FISHCUT_DAEMON_PID:-}" ]; then
        proof_stop_tree "$FISHCUT_DAEMON_PID"
        FISHCUT_DAEMON_PID=""
    fi
    if [ -n "${FISHCUT_DAEMON_SOCKET:-}" ]; then rm -f "$FISHCUT_DAEMON_SOCKET"; fi
    # Unset, not emptied: a later check must not see a stale address.
    unset FISHCUT_DAEMON_SOCKET FISHCUT_DAEMON_PORT FISHCUT_DAEMON_URL FISHCUT_DAEMON_HEALTH FISHCUT_DAEMON_TOKEN
    return 0
}
