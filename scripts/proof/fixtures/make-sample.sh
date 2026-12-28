#!/usr/bin/env bash
# Deterministic sample for the Proof probes: 1 s of ffmpeg's testsrc2 (180x320, 30 fps) and a 440 Hz tone at
# 6.02 dB below full scale (peak 0.5), in Matroska (FLAC audio). Usage: make-sample.sh <variant> <out.mkv>
#   lossless   FFV1, the stand-in for a preview frame
#   h264       libx264 crf 18, the stand-in for an exported mp4 (the committed sample.mkv is this one)
#   controls   h264 with one deliberate break: shift-time (content one frame late), shift-px (content 2 px to
#              the right), brightness (+0.02)
# The same variant twice gives the same bytes on one ffmpeg build (bitexact flags, one thread).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
variant=${1:?usage: make-sample.sh <variant> <out.mkv>}
out=${2:?usage: make-sample.sh <variant> <out.mkv>}

vf="format=yuv420p"
codec=(-c:v libx264 -preset medium -crf 18 -x264-params threads=1)
case "$variant" in
    lossless) codec=(-c:v ffv1 -level 3 -threads 1) ;;
    h264) ;;
    shift-time) vf="tpad=start=1:start_mode=clone,format=yuv420p" ;;
    shift-px) vf="crop=iw-2:ih:0:0,pad=iw+2:ih:2:0:color=black,format=yuv420p" ;;
    brightness) vf="eq=brightness=0.02,format=yuv420p" ;;
    *) echo "unknown variant: $variant" >&2; exit 2 ;;
esac

"$FISHCUT_FFMPEG" -hide_banner -v error -y \
    -f lavfi -i "testsrc2=size=180x320:rate=30:duration=1" \
    -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=1,volume=4,aformat=channel_layouts=mono" \
    -vf "$vf" "${codec[@]}" -pix_fmt yuv420p -frames:v 30 \
    -c:a flac \
    -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -map_metadata -1 -map_chapters -1 \
    "$out"
