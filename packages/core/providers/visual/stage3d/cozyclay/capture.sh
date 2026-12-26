#!/usr/bin/env bash
# Capture a running CozyClay studio's shot camera frame by frame and encode an mp4 (packages/core/providers/visual/stage3d/README.md).
# export.shotVideo needs a person's confirmation in the editor, capture does not.
#
# Usage: capture.sh <first-frame> <last-frame> <out.mp4> [workspace-handle]
# CCLAY: the cclay command (default: cclay). FPS: output frame rate (default: 24).
set -euo pipefail

if [ $# -lt 3 ]; then
	echo "usage: $0 <first-frame> <last-frame> <out.mp4> [workspace-handle]" >&2
	exit 2
fi
first=$1
last=$2
out=$3
workspace=${4:-}
cclay=${CCLAY:-cclay}
fps=${FPS:-24}

frames=$(mktemp -d)
cleanup() { [ -n "$frames" ] && [ -d "$frames" ] && /bin/rm -rf -- "$frames"; }
trap cleanup EXIT

# macOS bash 3.2 treats an empty array as unset under `set -u`, so ${ws[@]+...} guards the expansion below.
ws=()
[ -n "$workspace" ] && ws=(--workspace "$workspace")

for f in $(seq "$first" "$last"); do
	$cclay live operate --frame "$f" ${ws[@]+"${ws[@]}"} >/dev/null
	$cclay live capture --framing --out "$frames/$(printf %05d "$f").png" ${ws[@]+"${ws[@]}"} >/dev/null
done

"${FISHCUT_FFMPEG:?the pinned ffmpeg (packages/core/ffmpeg/README.md); run through ./fishcut}" -v error -y -framerate "$fps" -start_number "$first" -i "$frames/%05d.png" \
	-c:v libx264 -pix_fmt yuv420p -crf 18 -movflags +faststart "$out"
echo "$out"
