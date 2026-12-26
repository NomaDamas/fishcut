# Process helpers for the Proof runner (sourced). Bash 3.2 compatible: macOS ships 3.2.

# Every descendant pid of $1, deepest last.
proof_descendants() {
    local child
    for child in $(pgrep -P "$1" 2>/dev/null); do
        echo "$child"
        proof_descendants "$child"
    done
}

# Stop $1 and everything below it: TERM, wait up to 5 s, then KILL what is still alive.
# The pids are listed before the first signal, so a child that outlives its parent is still found.
proof_stop_tree() {
    local root=$1 all pid i=0 alive
    [ -n "$root" ] || return 0
    all="$(proof_descendants "$root") $root"
    for pid in $all; do kill -TERM "$pid" 2>/dev/null; done
    while [ "$i" -lt 50 ]; do
        alive=0
        for pid in $all; do kill -0 "$pid" 2>/dev/null && alive=1; done
        [ "$alive" -eq 0 ] && break
        sleep 0.1
        i=$((i + 1))
    done
    for pid in $all; do
        if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null; fi
    done
    wait "$root" 2>/dev/null
    return 0
}
