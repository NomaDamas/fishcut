#!/usr/bin/env bash
# Real TTS + alignment smoke (Supertonic 3, the Korean default, and Qwen3-TTS on mlx-audio; whispermlx) under the
# heavy-job lock.
#   bash scripts/proof/heavy/speech-smoke.sh
# Skips with a message when the model weights are not in the local Hugging Face cache. Prints the runtimes.
set -u
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
cd "$ROOT" || exit 2
. scripts/proof/lib/heavy.sh
cmd=(env FISHCUT_SPEECH_SMOKE=1 bun test packages/core/providers/speech/speech-smoke.test.ts --timeout 600000)
if wrapper=$(proof_heavy_wrapper); then
    exec "$wrapper" "${cmd[@]}"
fi
exec "${cmd[@]}"
