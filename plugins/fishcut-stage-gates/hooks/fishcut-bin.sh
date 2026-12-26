#!/usr/bin/env bash
# Sourced by the hook scripts: fishcut_bin <hook input> prints the fishcut launcher of a checkout, or nothing.
# Order: $FISHCUT_STAGE_BIN, the launcher at $CLAUDE_PROJECT_DIR (a session in the checkout), an absolute
# .../fishcut the command itself runs or the checkout its skill entry names (fishcut.py run --repo /abs), then
# fishcut on PATH. A launcher counts only when its checkout has
# apps/cli/main.ts, so another program named fishcut is never run. The plugin's own folder is not used: an
# installed plugin is a copy outside the checkout.
fishcut_bin() {
    local input=$1 candidate
    is_launcher() { [ -n "$1" ] && [ -x "$1" ] && [ -f "$(dirname "$1")/apps/cli/main.ts" ]; }
    for candidate in "${FISHCUT_STAGE_BIN:-}" "${CLAUDE_PROJECT_DIR:+$CLAUDE_PROJECT_DIR/fishcut}"; do
        if is_launcher "$candidate"; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    while IFS= read -r candidate; do
        if is_launcher "$candidate"; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done < <(
        printf '%s' "$input" | grep -oE '/[^"[:space:];&|()]*/fishcut([^-_./[:alnum:]]|$)' | sed -E 's/[^[:alnum:]]$//'
        printf '%s' "$input" | grep -oE -- '--repo[= ]+/[^"[:space:];&|()]+' | sed -E 's/^--repo[= ]+//; s#/*$#/fishcut#'
    )
    candidate=$(command -v fishcut 2>/dev/null || true)
    if is_launcher "$candidate"; then
        printf '%s\n' "$candidate"
        return 0
    fi
    return 1
}
