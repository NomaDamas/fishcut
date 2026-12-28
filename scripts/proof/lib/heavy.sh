# Heavy-job wrapper lookup for the Proof runner (sourced).
#
# A check tagged `heavy` (see scripts/proof/README.md) runs under a lock wrapper so two heavy jobs never
# run at the same time on this machine. The wrapper is a script that takes the command as its arguments.
#   FISHCUT_PROOF_HEAVY_LOCK=<path>  use that wrapper
#   FISHCUT_PROOF_HEAVY_LOCK=        run heavy checks without a wrapper
#   (unset)                     use scripts/proof/lib/with-heavy-lock.sh (its lock is FISHCUT_HEAVY_LOCK,
#                               default $HOME/.cache/fishcut-heavy.lock)
FISHCUT_HEAVY_LOCK_DEFAULT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/with-heavy-lock.sh"

# Prints the wrapper path and returns 0, or returns 1 when there is none.
proof_heavy_wrapper() {
    local w
    if [ "${FISHCUT_PROOF_HEAVY_LOCK+set}" = set ]; then w=$FISHCUT_PROOF_HEAVY_LOCK; else w=$FISHCUT_HEAVY_LOCK_DEFAULT; fi
    [ -n "$w" ] && [ -x "$w" ] || return 1
    printf '%s\n' "$w"
}
