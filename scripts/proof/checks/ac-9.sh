#!/usr/bin/env bash
# AC-9 (templates): the current catalog (`templates list`) lists the frames and script styles of fixtures/template-catalog.json, and for
# every frame x script style pair of the reference reference manifest (fixtures/templates/manifest.json, captured in row 0)
# a project built with the CLI alone from the pair's lines and narration exports an mp4 that passes ffprobe
# (1080x1920, audio, one frame), true peak <= -1 dBTP and the style check, whose export twice and broken exports pass
# the goal current tolerance method, and whose stable frames (>= 3 frames from any change) match the reference reference within
# the limits of fixtures/template-tolerance.json (scripts/proof/lib/template-check.ts).
# FISHCUT_AC9_JOBS pairs run at a time (default 2); FISHCUT_AC9_ONLY=<id,id> checks some pairs (a partial run);
# FISHCUT_AC9_MANIFEST reads another manifest.
# proof: heavy daemon hyperframes
cd "$FISHCUT_PROOF_ROOT" || exit 2
export FISHCUT_SOCKET="$FISHCUT_DAEMON_SOCKET"
export FISHCUT_DATA_DIR="$FISHCUT_PROOF_TMP/daemon/data"
args=(--work "$FISHCUT_PROOF_WORK")
if [ "${FISHCUT_PROOF_FINAL:-0}" != 1 ]; then
    if [ -n "${FISHCUT_AC9_MANIFEST:-}" ]; then args+=(--manifest "$FISHCUT_AC9_MANIFEST"); fi
    if [ -n "${FISHCUT_AC9_ONLY:-}" ]; then args+=(--only "$FISHCUT_AC9_ONLY"); fi
fi
bun scripts/proof/lib/template-check.ts "${args[@]}"
