#!/usr/bin/env bash
# Repeat-render variance of the current HyperFrames provider per GPU mode (#883), under the heavy-job lock.
#   bash scripts/proof/heavy/hf-variance.sh [--runs N] [--out DIR] [<composition folder> ...]
# Without folders it measures the fixture composition (packages/core/providers/test/fixtures/caption-card). Give
# other composition folders (a project's hf/, with assets/audio/mix.wav) as arguments; a folder without the mix
# is measured on a temp copy with silence of the composition's length. The provider renders a copy, so the folders
# are read only. Each folder takes the lock on its own, so other heavy jobs can run between samples.
# The 2026-11-09 result (2D canvas and three.js product-stage projects) is in packages/core/providers/README.md.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
cd "$ROOT" || exit 2
. scripts/proof/lib/heavy.sh
opts=() folders=()
while [ $# -gt 0 ]; do
    case "$1" in --runs | --out) opts+=("$1" "$2"); shift 2 ;; *) folders+=("$1"); shift ;; esac
done
tmp=$(mktemp -d "${TMPDIR:-/tmp}/fc-hf-variance-samples.XXXXXX")
trap '/bin/rm -rf -- "$tmp"' EXIT
# A temp copy of a composition folder with a silent mix (the mix is missing there).
with_silence() {
    local folder=$1 name copy seconds
    name=$(basename "$(dirname "$folder")")-$(basename "$folder")
    copy=$tmp/$name/hf
    mkdir -p "$tmp/$name" && /bin/cp -R "$folder" "$copy" || return 1
    if [ ! -f "$copy/assets/audio/mix.wav" ]; then
        seconds=$(grep -o 'data-composition-id="main"[^>]*' "$copy/index.html" | grep -o 'data-duration="[0-9.]*"' | head -n 1 | tr -dc '0-9.')
        mkdir -p "$copy/assets/audio"
        "$FISHCUT_FFMPEG" -v error -f lavfi -i anullsrc=r=48000:cl=stereo -t "${seconds:-1}" "$copy/assets/audio/mix.wav" || return 1
    fi
    printf '%s\n' "$copy"
}
if [ ${#folders[@]} -eq 0 ]; then
    folders=(packages/core/providers/test/fixtures/caption-card)
else
    given=("${folders[@]}") folders=()
    for folder in "${given[@]}"; do
        if [ -f "$folder/assets/audio/mix.wav" ]; then folders+=("$folder"); else folders+=("$(with_silence "$folder")"); fi
    done
fi
code=0
for folder in "${folders[@]}"; do
    cmd=(bun scripts/proof/heavy/hf-variance.ts ${opts[@]+"${opts[@]}"} "$folder")
    if wrapper=$(proof_heavy_wrapper); then
        "$wrapper" "${cmd[@]}" || code=1
    else
        "${cmd[@]}" || code=1
    fi
done
exit "$code"
