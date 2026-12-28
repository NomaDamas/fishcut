#!/usr/bin/env bash
# Fake `hyperframes` binary for tests of the HyperFrames provider (named by a runtime file, see fake-hyperframes.ts).
# `render <dir> -o <out> ... --format mp4|webm`: appends {argv, pwd, telemetry, skills, gemini} as one JSON line to
# $FISHCUT_FAKE_HF_CALLS when set, writes .hyperframes/ into <dir> as the real CLI does, prints @hf-progress lines
# and encodes 6 frames at 30 fps, 64x96 (H.264, or VP9 with alpha for webm). FISHCUT_FAKE_HF_DELAY_MS holds the run.
set -e
out="" ext=mp4
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
    case "${args[$i]}" in -o) out=${args[$((i + 1))]} ;; --format) ext=${args[$((i + 1))]} ;; esac
done
if [ -n "${FISHCUT_FAKE_HF_CALLS:-}" ]; then
    jq -nc --arg pwd "$PWD" '{argv: $ARGS.positional, pwd: $pwd, telemetry: env.HYPERFRAMES_NO_TELEMETRY,
        skills: env.HYPERFRAMES_SKIP_SKILLS, gemini: env.GEMINI_API_KEY}' --args -- "$@" >>"$FISHCUT_FAKE_HF_CALLS"
fi
mkdir -p "$2/.hyperframes" && echo '{}' >"$2/.hyperframes/video-state.json"
echo '@hf-progress {"code":"capture","done":3,"total":6,"pct":50}'
echo 'fake hyperframes log line'
if [ -n "${FISHCUT_FAKE_HF_DELAY_MS:-}" ]; then sleep "$(echo "$FISHCUT_FAKE_HF_DELAY_MS / 1000" | bc -l)"; fi
if [ "$ext" = webm ]; then
    "$FISHCUT_FFMPEG" -v error -y -f lavfi -i color=c=black:s=64x96:r=30 -frames:v 6 \
        -vf "format=rgba,geq=r=200:g=60:b=40:a='if(lt(X,32),255,0)'" -c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 "$out"
else
    "$FISHCUT_FFMPEG" -v error -y -f lavfi -i color=c=navy:s=64x96:r=30 -frames:v 6 -c:v libx264 -pix_fmt yuv420p "$out"
fi
echo '@hf-progress {"code":"assemble","done":3,"total":3,"pct":100}'
