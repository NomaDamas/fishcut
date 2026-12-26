#!/bin/bash
# 통과한 회차로 README와 사이트의 재료를 만든다. 쓰는 법: make.sh <회차 번호>. 결과는 작업 폴더의 out/<회차 번호>/에 쓴다.
# 회차 폴더만 읽는다. 데몬과 모델은 쓰지 않는다.
set -euo pipefail
source "$(dirname "$0")/env.sh"
source "$DEMO_REPO/scripts/ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
take=$DEMO_WORK/takes/$1
out=$DEMO_WORK/out/$1
mkdir -p "$out"
cp "$take"/history-[0-3].png "$out"
for kind in readme site; do python3 -I "$DEMO/plan.py" "$take" "$out/$kind.json" "$kind"; done
pids=()
uv run -q "$DEMO/compose.py" "$out/readme.json" "$out/readme-master.mp4" & pids+=($!)
uv run -q "$DEMO/compose.py" "$out/site.json" "$out/site-master.mp4" & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
encode() { "$FISHCUT_FFMPEG" -v error -y -i "$1" -an -c:v libx264 -preset slow -crf "$3" -pix_fmt yuv420p -movflags +faststart "$2"; }
frames="fps=12.5,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p]"
dither="paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle"
pids=()
"$FISHCUT_FFMPEG" -v error -y -i "$out/readme-master.mp4" -filter_complex "$frames;[b][p]$dither" -loop 0 "$out/readme-demo.gif" & pids+=($!)
encode "$out/readme-master.mp4" "$out/readme-demo.mp4" 24 & pids+=($!)
encode "$out/site-master.mp4" "$out/agent-cut.mp4" 25 & pids+=($!)
"$FISHCUT_FFMPEG" -v error -y -ss 5.2 -i "$out/site-master.mp4" -frames:v 1 "$out/agent-cut-poster.png" & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
ls -l "$out"
