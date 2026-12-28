#!/usr/bin/env bash
# Real HyperFrames provider smoke (pinned CLI, packages/core/providers/visual/hyperframes/runtime.json) under the heavy-job lock: the
# fixture composition packages/core/providers/test/fixtures/caption-card to an MP4 and an alpha WebM, each read
# back by ffprobe, then the four stick-figure rig preset topics (stick-preset.test.ts).
#   bash scripts/proof/heavy/hf-render-smoke.sh
# Skips with a message when the pinned binary is not installed (`./fishcut addons install hyperframes` installs it into the
# data folder, packages/core/addons; `./fishcut hf -- --version` then prints its version).
set -u
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
cd "$ROOT" || exit 2
. scripts/proof/lib/heavy.sh
cmd=(env FISHCUT_HF_SMOKE=1 bun test packages/core/providers/visual/composition-smoke.test.ts scripts/tools/stick-preset.test.ts --timeout 1800000)
if wrapper=$(proof_heavy_wrapper); then
    exec "$wrapper" "${cmd[@]}"
fi
exec "${cmd[@]}"
