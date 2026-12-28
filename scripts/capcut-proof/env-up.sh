#!/usr/bin/env bash
# Environment for the capcut-render Proof (goal capcut-render): install check, the pinned ffmpeg, and a throwaway daemon
# whose data folder and projects folder live under .capcut-proof/<timestamp>/ (git-ignored). It never starts, stops or
# reads ~/.fishcut or ~/Movies/Fishcut.
#   bash scripts/capcut-proof/env-up.sh        prints the folder and the variables; `. <folder>/env.sh` loads them
# Ready when `./fishcut health` answers with this checkout's build within FISHCUT_CAPCUT_PROOF_READY_TIMEOUT seconds
# (default 30). Exit 0 up, 1 not ready (what it started is stopped again), 2 refused. env-down.sh undoes it.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
# the report folder name; scripts/remake-proof/run.sh sets CAPCUT_PROOF_DIRNAME=.remake-proof and CAPCUT_PROOF_STAMP so the
# daemon data and the report share one folder. Defaults keep the capcut Proof as it was.
PROOF_DIRNAME=${CAPCUT_PROOF_DIRNAME:-.capcut-proof}
STATE_FILE="$ROOT/$PROOF_DIRNAME/env.state"
READY_TIMEOUT=${FISHCUT_CAPCUT_PROOF_READY_TIMEOUT:-30}

die() { echo "env-up: $*" >&2; exit "${2:-2}"; }

[ -e "$STATE_FILE" ] && die "an environment is already up ($STATE_FILE); run bash scripts/capcut-proof/env-down.sh first"

# 1. install check: the lockfile install is the same one the other layers need (a no-op when current)
command -v bun >/dev/null || die "bun not found"
command -v uv >/dev/null || die "uv not found"
bun install --frozen-lockfile >&2 || die "bun install --frozen-lockfile failed" 1

# 2. the pinned ffmpeg (packages/core/ffmpeg/README.md): never a bare ffmpeg
. "$ROOT/scripts/ffmpeg/env.sh"
[ -x "${FISHCUT_FFMPEG:-}" ] && [ -x "${FISHCUT_FFPROBE:-}" ] || die "the pinned ffmpeg is missing; run ./fishcut ffmpeg fetch (or build)" 1
"$FISHCUT_FFMPEG" -hide_banner -version >/dev/null 2>&1 || die "the pinned ffmpeg does not run: $FISHCUT_FFMPEG" 1

# 3. a throwaway run folder; the Unix socket path holds at most 104 bytes on macOS, so the socket lives in a short temp folder
STAMP=${CAPCUT_PROOF_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}
RUN_DIR="$ROOT/$PROOF_DIRNAME/$STAMP"
DATA_DIR="$RUN_DIR/daemon-data"
PROJECTS_DIR="$RUN_DIR/projects"
OUTPUT_DIR="$RUN_DIR/results"
tmp_base=${TMPDIR:-/tmp}
tmp_base=${tmp_base%/}
[ "${#tmp_base}" -gt 40 ] && tmp_base=/tmp
SOCKET_DIR=$(mktemp -d "$tmp_base/${PROOF_DIRNAME#.}.XXXXXX")
SOCKET="$SOCKET_DIR/daemon.sock"
mkdir -p "$DATA_DIR" "$PROJECTS_DIR" "$OUTPUT_DIR"

# the real folders are never used, whatever the caller's environment says: compared as physical paths without case
# (symlinks, `..`, doubled slashes and APFS's case folding must not slip past)
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
inside_user_folder() {
    local p f
    p=$(lower "$(cd "$1" && pwd -P)")
    for f in "$HOME/.fishcut" "$HOME/Movies/Fishcut"; do
        f=$(lower "$(cd "$f" 2>/dev/null && pwd -P || printf '%s' "$f")")
        if [ "$p" = "$f" ]; then return 0; fi
        case "$p" in "$f"/*) return 0 ;; esac
    done
    return 1
}
for folder in "$DATA_DIR" "$PROJECTS_DIR" "$OUTPUT_DIR" "$SOCKET_DIR"; do
    if inside_user_folder "$folder"; then die "refusing a path inside the user's Fishcut folders: $folder"; fi
done

cat > "$RUN_DIR/env.sh" <<ENV
export FISHCUT_DATA_DIR='$DATA_DIR'
export FISHCUT_PROJECTS_DIR='$PROJECTS_DIR'
export FISHCUT_OUTPUT_DIR='$OUTPUT_DIR'
export FISHCUT_SOCKET='$SOCKET'
export FISHCUT_FFMPEG='$FISHCUT_FFMPEG'
export FISHCUT_FFPROBE='$FISHCUT_FFPROBE'
unset FISHCUT_KEEP_DAEMON
ENV
{
    echo "RUN_DIR='$RUN_DIR'"
    echo "DATA_DIR='$DATA_DIR'"
    echo "SOCKET='$SOCKET'"
    echo "SOCKET_DIR='$SOCKET_DIR'"
} > "$STATE_FILE"

# 4. start the daemon (the CLI starts it) and wait until it answers with this checkout's build
# shellcheck disable=SC1090
. "$RUN_DIR/env.sh"
want=$(bun -e "import {buildIdentity} from './apps/server/src/build.ts'; console.log(buildIdentity().git_sha)")
deadline=$((SECONDS + READY_TIMEOUT))
health=""
while [ "$SECONDS" -lt "$deadline" ]; do
    if health=$(./fishcut health --json 2>/dev/null); then
        break
    fi
    health=""
    sleep 1
done
if [ -z "$health" ]; then
    echo "env-up: ./fishcut health gave no answer within ${READY_TIMEOUT}s (log: $DATA_DIR/daemon.log)" >&2
    bash "$ROOT/scripts/capcut-proof/env-down.sh" >&2 || true
    exit 1
fi
build_id=$(printf '%s' "$health" | bun -e 'const h = JSON.parse(await Bun.stdin.text()); console.log(h.build_id)')
case "$build_id" in
    "${want:0:12}"*) ;;
    *)
        echo "env-up: the daemon build is $build_id, this checkout is git $want" >&2
        bash "$ROOT/scripts/capcut-proof/env-down.sh" >&2 || true
        exit 1
        ;;
esac

echo "env-up: ready, daemon build $build_id (git $want)"
echo "  run folder  $RUN_DIR"
echo "  data folder $DATA_DIR"
echo "  projects    $PROJECTS_DIR"
echo "  socket      $SOCKET"
echo "  load it     . $RUN_DIR/env.sh"
