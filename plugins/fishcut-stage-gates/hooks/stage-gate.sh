#!/usr/bin/env bash
# PreToolUse(Bash) of the fishcut-stage-gates plugin. A quick screen first: a command without "fishcut" (or
# apps/cli/main.ts) and a gated word passes at once, without starting bun. Otherwise `fishcut stage hook` reads the
# same input and judges (apps/cli/src/stage.ts). Only its judged block (exit 2) blocks, with the reason on stderr;
# malformed or empty hook input blocks, while no fishcut checkout or an unrelated command remains fail-open.
input=$(cat)
if [ -z "$input" ]; then
    echo "fishcut stage gate: could not read hook input" >&2
    exit 2
fi
case "$input" in
    *fishcut* | *apps/cli/main.ts*) ;;
    *) exit 0 ;;
esac
case "$input" in
    *synthesize* | *export* | *upload*) ;;
    *) exit 0 ;;
esac
. "$(dirname "$0")/fishcut-bin.sh"
bin=$(fishcut_bin "$input") || {
    echo "fishcut stage gate: no fishcut checkout found (set FISHCUT_STAGE_BIN); not checked" >&2
    exit 0
}
printf '%s' "$input" | "$bin" stage hook
code=$?
[ "$code" -eq 2 ] && exit 2
exit 0
