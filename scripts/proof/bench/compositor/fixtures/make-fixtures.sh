#!/usr/bin/env bash
# Builds the compositor bench fixtures (committed; rerun only to change them). Deterministic: bitexact, one thread.
#   bash scripts/proof/bench/compositor/fixtures/make-fixtures.sh
# clip-{a,b,c,d}.mp4  540x960 (one quarter of 1080x1920), 30 fps, 2 s, H.264 High without B-frames, a keyframe every
#                     15 frames, BT.709 limited range tagged. testsrc2 (moving parts + frame counter) in four hues.
# overlay.webm        540x540, 30 fps, 2 s, VP9 with alpha (yuva420p): a moving soft disc and a half-transparent bar.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../../../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
cd "$(dirname "${BASH_SOURCE[0]}")"
common=(-hide_banner -v error -y -threads 1 -fflags +bitexact -flags:v +bitexact)
i=0
for name in a b c d; do
    hue=$((i * 90))
    "$FISHCUT_FFMPEG" "${common[@]}" -f lavfi -i "testsrc2=size=540x960:rate=30:duration=2,hue=h=$hue,format=yuv420p" \
        -c:v libx264 -preset medium -crf 30 -bf 0 -g 15 -keyint_min 15 -sc_threshold 0 -x264-params threads=1 \
        -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv \
        -movflags +faststart -map_metadata -1 "clip-$name.mp4"
    i=$((i + 1))
done
# Disc of radius 150 moving left to right with a soft edge, plus a bar of alpha 0.5 at the bottom.
"$FISHCUT_FFMPEG" "${common[@]}" -f lavfi -i "color=c=black@0:size=540x540:rate=30:duration=2,format=rgba,geq=\
r='if(lt(Y,440),255,40)':g='if(lt(Y,440),200*X/W,200)':b='if(lt(Y,440),40,255)':\
a='if(gte(Y,440),if(lt(Y,500),128,0),clip((150-hypot(X-(120+300*T/2),Y-220))*12,0,255))'" \
    -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 34 -g 15 -row-mt 0 -threads 1 -auto-alt-ref 0 \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -map_metadata -1 overlay.webm
ls -l clip-*.mp4 overlay.webm
