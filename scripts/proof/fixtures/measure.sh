#!/usr/bin/env bash
# Re-measures the tolerance on the ffmpeg sample and rewrites measurements.json (and prints the table).
#   bash scripts/proof/fixtures/measure.sh
# Run it when the ffmpeg build changes or make-sample.sh changes, and commit the new numbers with the reason.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec bun "$here/../lib/tolerance.ts" \
    --cmd "bash $here/make-sample.sh {variant} {out}" --ext mkv \
    --at 0.1,0.5,0.9 --base lossless --equivalent h264 \
    --controls shift-time,shift-px,brightness \
    --out "$here/measurements.json"
