#!/usr/bin/env bash
# PreToolUse(Write|Edit|MultiEdit|NotebookEdit) of the fishcut-stage-gates plugin: a project's stages.json (one
# with document.json beside it) changes only through `fishcut stage start|done|approve`. A quick screen first: an
# input without "stages.json" passes at once. Otherwise `fishcut stage hook` judges; only its exit 2 blocks.
input=$(cat)
case "$input" in
    *stages.json*) ;;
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
