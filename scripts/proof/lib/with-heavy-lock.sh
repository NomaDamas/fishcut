#!/usr/bin/env bash
# Run one heavy job at a time on this machine: a Proof check tagged `heavy`, `bun test` over the current packages, a
# HyperFrames, Blender or Unity render. Two heavy jobs at once starve each other's timing-sensitive tests.
# Usage: with-heavy-lock.sh <command...>
#   FISHCUT_HEAVY_LOCK=<dir>  the lock (default $HOME/.cache/fishcut-heavy.lock). Jobs that share a lock wait for
#                             each other; give parallel goal workers the same value.
# The lock is a directory (mkdir is atomic). A stale lock whose owner pid is gone is removed.
set -u
lock="${FISHCUT_HEAVY_LOCK:-$HOME/.cache/fishcut-heavy.lock}"
mkdir -p "$(dirname "$lock")"
waited=0
while ! mkdir "$lock" 2>/dev/null; do
    owner=$(cat "$lock/pid" 2>/dev/null || echo "")
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
        echo "with-heavy-lock: removing stale lock of pid $owner" >&2
        /bin/rm -rf -- "$lock"
        continue
    fi
    if [ "$waited" -eq 0 ]; then echo "with-heavy-lock: waiting for $lock (pid ${owner:-?}: $(cat "$lock/cmd" 2>/dev/null))" >&2; fi
    sleep 15
    waited=$((waited + 15))
done
echo $$ >"$lock/pid"
printf '%s\n' "$*" >"$lock/cmd"
trap '/bin/rm -rf -- "$lock"' EXIT INT TERM
[ "$waited" -gt 0 ] && echo "with-heavy-lock: acquired after ${waited}s" >&2
"$@"
