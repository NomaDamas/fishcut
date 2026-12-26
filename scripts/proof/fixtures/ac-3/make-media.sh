#!/usr/bin/env bash
# Media for the AC-3 fixture project (generated, not committed). Deterministic: bitexact, one thread.
#   bash scripts/proof/fixtures/ac-3/make-media.sh <project>/media [seconds]
# clip.mp4      540x960, 30 fps, H.264 High without B-frames, keyframe every 15 frames, BT.709 tagged; testsrc2
#               (moving parts + frame counter) with a 440 Hz tone at -12 dBFS (the video's own sound)
# overlay.webm  540x540, 30 fps, VP9 with alpha (yuva420p): a moving soft disc and a half-transparent bar
# badge.png     320x320 RGBA still with a transparent corner
# music.wav     hot stereo bed: 997 Hz + 11,987 Hz sines, true peak above 0 dBTP before the mix (the limiter
#               and the post-AAC pass must bring the export under -1 dBTP)
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
out=${1:?usage: make-media.sh <media-dir> [seconds]}
dur=${2:-3}
mkdir -p "$out"
common=(-hide_banner -v error -y -threads 1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact)
meta=(-map_metadata -1)
"$FISHCUT_FFMPEG" "${common[@]}" -f lavfi -i "testsrc2=size=540x960:rate=30:duration=$dur,format=yuv420p" \
    -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=$dur,volume=-12dB" \
    -c:v libx264 -preset medium -crf 26 -bf 0 -g 15 -keyint_min 15 -sc_threshold 0 -x264-params threads=1 \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv \
    -c:a aac -b:a 128k -movflags +faststart "${meta[@]}" "$out/clip.mp4"
"$FISHCUT_FFMPEG" "${common[@]}" -f lavfi -i "color=c=black@0:size=540x540:rate=30:duration=$dur,format=rgba,geq=\
r='if(lt(Y,440),255,40)':g='if(lt(Y,440),200*X/W,200)':b='if(lt(Y,440),40,255)':\
a='if(gte(Y,440),if(lt(Y,500),128,0),clip((150-hypot(X-(120+300*T/$dur),Y-220))*12,0,255))'" \
    -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 34 -g 15 -row-mt 0 -auto-alt-ref 0 \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv "${meta[@]}" "$out/overlay.webm"
"$FISHCUT_FFMPEG" "${common[@]}" -f lavfi -i "color=c=0x2266ff@1:size=320x320,format=rgba,geq=\
r='if(lt(X+Y,120),0,40+X/2)':g='if(lt(X+Y,120),0,120)':b='255':a='if(lt(X+Y,120),0,255)'" \
    -frames:v 1 "${meta[@]}" "$out/badge.png"
"$FISHCUT_FFMPEG" "${common[@]}" \
    -f lavfi -i "aevalsrc=0.85*sin(2*PI*997*t)+0.45*sin(2*PI*11987*t):s=48000:d=$dur:c=stereo" \
    -c:a pcm_f32le "${meta[@]}" "$out/music.wav"
