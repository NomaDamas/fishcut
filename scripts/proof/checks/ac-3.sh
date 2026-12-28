#!/usr/bin/env bash
# AC-3: build a letterbox + dev-demo short with the CLI only through the daemon, export it with the CLI, then check
# the mp4: ffprobe 1080x1920 with an audio stream, duration within one frame of the document, true peak <= -1 dBTP,
# frames equal to the preview within the measured tolerance (scripts/proof/lib/export-check.ts).
#
# Project, in this order:
#   FISHCUT_AC3_PROJECT          a project folder the daemon can open (already built); FISHCUT_AC3_LABEL names it
#   FISHCUT_AC3_SOURCE=dev-demo  (default) the short built here by fixtures/dev-demo/build.sh: frame letterbox, style
#                           dev-demo, real narration (Supertonic 3 M1 + whisper, #866; DEV_DEMO_TTS=fake with the fake speech
#                           module loaded in the daemon, FISHCUT_PROVIDER_MODULES, for a run without models).
#                           The build ends with `style check`; a failing check fails AC-3
#   FISHCUT_AC3_SOURCE=fixture   the generic fixture (fixtures/ac-3/build-project.sh: a generated clip, an alpha clip,
#                           an image, Korean text, a hot music bed)
# The summary names the project used.
# proof: heavy daemon
cd "$FISHCUT_PROOF_ROOT" || exit 2
export FISHCUT_SOCKET="$FISHCUT_DAEMON_SOCKET"
export FISHCUT_DATA_DIR="$FISHCUT_PROOF_TMP/daemon/data"

project=${FISHCUT_AC3_PROJECT:-}
label=${FISHCUT_AC3_LABEL:-}
source=${FISHCUT_AC3_SOURCE:-dev-demo}
if [ -n "$project" ]; then
    label=${label:-$project}
    bun apps/cli/main.ts --no-start open "$project" >&2 || { echo "the daemon cannot open $project"; exit 1; }
elif [ "$source" = fixture ]; then
    project="$FISHCUT_PROOF_WORK/fixture"
    label=${label:-"fixture (scripts/proof/fixtures/ac-3)"}
    if ! bash scripts/proof/fixtures/ac-3/build-project.sh "$project" 3 >"$FISHCUT_PROOF_WORK/build.log" 2>&1; then
        tail -n 15 "$FISHCUT_PROOF_WORK/build.log" >&2
        echo "building the fixture project with the CLI failed (see stderr)"
        exit 1
    fi
elif [ "$source" = dev-demo ]; then
    project="$FISHCUT_PROOF_WORK/dev-demo"
    tts=${DEV_DEMO_TTS:-real}
    if ! DEV_DEMO_TTS=$tts bash scripts/proof/fixtures/dev-demo/build.sh "$project" >"$FISHCUT_PROOF_WORK/build.log" 2>&1; then
        tail -n 25 "$FISHCUT_PROOF_WORK/build.log" >&2
        echo "building the dev-demo short with the CLI failed or its style check failed (see stderr)"
        exit 1
    fi
    grep -E '^dev-demo:|^style dev-demo' "$FISHCUT_PROOF_WORK/build.log" >&2
    label=${label:-"dev-demo (letterbox + dev-demo, CLI only, $tts TTS, style check PASS)"}
else
    echo "FISHCUT_AC3_SOURCE must be dev-demo or fixture (got $source)"
    exit 2
fi
bun scripts/proof/lib/export-check.ts --project "$project" --work "$FISHCUT_PROOF_WORK/check" --label "$label"
