#!/usr/bin/env bash
# Builds a letterbox + dev-demo short with the CLI only (through the running daemon), the way an agent would:
#   bash scripts/proof/fixtures/dev-demo/build.sh <project-dir>
# The CLI reaches the daemon at $FISHCUT_SOCKET / $FISHCUT_DATA_DIR. Every edit is a CLI command; nothing
# writes document.json directly. Steps:
#   1. create --frame letterbox (the frame's tracks), script.set (6 lines, title first; text written for this
#      fixture), frame.set_title (top title 2 lines for the whole video, #1012, + the white title card, bound to
#      words; the card chime is bound to the title's first word + 0.6 s, #830), screen pictures bound to their lines, then script.estimate
#      so the plan shows estimated times before any narration (#690)
#   2. speech synthesize (real: the Korean default, Supertonic 3 M1 on ONNX Runtime, #866) and speech align
#      (whisper word times): everything bound to words moves to measured times
#   3. subtitles.build from the aligned words by the style's rules, BGM to the end, then `style check`
# Environment:
#   DEV_DEMO_TTS=real|fake   real (default) uses the local models; fake uses the test providers, which the daemon
#                            must have loaded: FISHCUT_PROVIDER_MODULES=<repo>/packages/core/providers/test/fake-speech.ts
#   DEV_DEMO_CLI             the CLI executable to drive (default `bun apps/cli/main.ts`); AC-11 runs this build
#                            through `./fishcut` to show it drives the current CLI
#   DEV_DEMO_AUDIO_DIR       a packages/core/library/audio folder with index.jsonl (default: this checkout's, then the main
#                            checkout's). A row's file is looked up like the daemon does (libraryAudioFile, packages/core/addons:
#                            the audio-pack addon of the data folder first, then next to the index).
#                            BGM bgm_009 and chime sfx_026 (the letterbox frame's sounds) are copied into the project
#                            (outside the repository; never committed). Without them a quiet generated tone bed
#                            stands in for the BGM and there is no chime; the log says so.
# Exit 0 when the style check passes; the check's report is the last thing printed.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
project=${1:?usage: build.sh <project-dir>}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../../../.." && pwd)
mode=${DEV_DEMO_TTS:-real}
cli_cmd=(bun "$root/apps/cli/main.ts")
if [ -n "${DEV_DEMO_CLI:-}" ]; then cli_cmd=("$DEV_DEMO_CLI"); fi
cli() { "${cli_cmd[@]}" --no-start "$@"; }
pcli() { cli --project "$project" "$@"; }
log() { printf 'dev-demo: %s\n' "$*" >&2; }
sha() { printf '%s' "$1" | shasum -a 256 | cut -c1-64; }
case "$mode" in real | fake) ;; *) echo "DEV_DEMO_TTS must be real or fake" >&2; exit 2 ;; esac

mkdir -p "$project/media/screens" "$project/media/audio"

# ---- the script (dev-demo style): title first, then background, the news, the condition, the closing ----
TITLE_1="터미널 한 줄로"
TITLE_2="쇼츠 만들기"
lines_json=$(jq -n --arg t "$TITLE_1 $TITLE_2" '[
  {id: "l1", text: $t},
  {id: "l2", text: "영상 편집기를 한 번도 열지 않고 터미널 명령 몇 개만으로 세로 쇼츠 한 편을 처음부터 끝까지 다 만들 수 있다는 얘기임"},
  {id: "l3", text: "대본을 넣으면 내 컴퓨터에 깔린 음성 모델이 나레이션을 읽고, 단어마다 시각을 재서 자막이 그 말에 딱 맞춰서 자동으로 붙음"},
  {id: "l4", text: "위에 고정되는 제목 두 줄이랑 흰 제목 카드, 배경 음악까지 같은 명령으로 깔리고 내보내기 한 번이면 세로 영상 파일이 바로 나옴"},
  {id: "l5", text: "대신 처음 한 번은 음성 모델을 내려받아야 해서 시간이 좀 걸리고, 지금은 맥에서 돌리는 걸 기준으로 맞춰져 있다는 점은 알아 두셈"},
  {id: "l6", text: "그리고 편집기 화면에서 고친 것도 같은 기록에 남으니까, 사람이랑 AI가 번갈아 손봐도 실행 취소 한 번으로 깔끔하게 되돌릴 수 있음"}
]')

# ---- media: screen pictures (generated) and the library sounds (copied, if this machine has them) ----
bun "$here/make-screens.ts" "$project/media/screens" >&2
# a checkout keeps packages/core/library/audio/index.jsonl but not the sound files (the audio-pack addon in the data folder, or
# git-ignored sfx/ and bgm/ next to the index): look in each candidate
audio_dirs=()
if [ -n "${DEV_DEMO_AUDIO_DIR:-}" ]; then
    audio_dirs=("$DEV_DEMO_AUDIO_DIR")
else
    audio_dirs=("$root/packages/core/library/audio" "$(git -C "$root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/../packages/core/library/audio")
fi
library_file() { # id -> absolute file of the first candidate that has it, or empty
    local dir rel file
    for dir in "${audio_dirs[@]}"; do
        [ -f "$dir/index.jsonl" ] || continue
        rel=$(jq -r --arg id "$1" 'select(.id == $id) | .path' "$dir/index.jsonl" | head -n 1)
        [ -n "$rel" ] || continue
        file=$(bun -e 'import { libraryAudioFile } from "'"$root"'/packages/core/addons/index.ts"; console.log(libraryAudioFile(process.argv[1], process.argv[2]) ?? "")' "$dir" "$rel")
        if [ -n "$file" ]; then
            printf '%s' "$file"
            return 0
        fi
    done
    return 0
}
bgm_id=$(jq -r '.audio.bgm.library_id' "$root/packages/core/templates/frames/letterbox.json")
sfx_id=$(jq -r '.audio.card_sfx.library_id' "$root/packages/core/templates/frames/letterbox.json")
under_db=$(jq -r '.audio.bgm.under_db' "$root/packages/core/templates/frames/letterbox.json")
bgm_src=$(library_file "$bgm_id")
sfx_src=$(library_file "$sfx_id")
if [ -n "$bgm_src" ]; then
    bgm_file="media/audio/bgm.${bgm_src##*.}"
    cp -c "$bgm_src" "$project/$bgm_file" 2>/dev/null || cp "$bgm_src" "$project/$bgm_file"
    log "BGM $bgm_id from $bgm_src"
else
    bgm_file="media/audio/bgm-tone.wav"
    "$FISHCUT_FFMPEG" -hide_banner -v error -y -f lavfi \
        -i "aevalsrc=0.05*sin(2*PI*220*t)+0.04*sin(2*PI*277.18*t)+0.04*sin(2*PI*329.63*t):s=48000:d=90:c=stereo" \
        -af "tremolo=f=0.5:d=0.4" "$project/$bgm_file"
    log "BGM $bgm_id is not on this machine: a quiet generated tone bed stands in"
fi
sfx_file=""
if [ -n "$sfx_src" ]; then
    sfx_file="media/audio/card-sfx.${sfx_src##*.}"
    cp -c "$sfx_src" "$project/$sfx_file" 2>/dev/null || cp "$sfx_src" "$project/$sfx_file"
    log "card chime $sfx_id from $sfx_src"
else
    log "card chime $sfx_id is not on this machine: no chime"
fi

# ---- 1. project from the frame, script, title + card, screen pictures (planned timing) ----
cli create "$project" --name dev-demo-cli --frame letterbox --style dev-demo >&2
pcli apply --label "대본" "$(jq -n --argjson l "$lines_json" '[{type: "script.set", params: {lines: $l}}]')" >&2

placeholder() { # id track for_kind label -> segment.add of a placeholder the media.probe job fills
    jq -n --arg id "$1" --arg track "$2" --arg kind "$3" --arg label "$4" --arg hash "$(sha "$1")" \
        '{type: "segment.add", params: {track_id: $track, id: ("seg_" + $id), at_us: 0, duration_us: 1000000,
          asset: {id: ("asset_" + $id), kind: "placeholder", props: {for_kind: $kind, label: $label},
                     provenance: {provider: "import", recipe_hash: $hash}}}}'
}
media=(bgm:trk_bgm:audio:"$bgm_file")
[ -n "$sfx_file" ] && media+=(card_sfx:trk_sfx:audio:"$sfx_file")
for n in 2 3 4 5 6; do media+=("screen_l$n:trk_screen:image:media/screens/s$n.png"); done
batch="[]"
i=0
for entry in "${media[@]}"; do
    IFS=: read -r id track kind file <<<"$entry"
    cmd=$(placeholder "$id" "$track" "$kind" "$file")
    # placeholders sit one after another until they are bound to words
    batch=$(jq --argjson c "$cmd" --argjson at $((i * 1000000)) '. + [($c | .params.at_us = $at)]' <<<"$batch")
    i=$((i + 1))
done
pcli apply --label "에셋 자리 넣기" "$batch" >&2
for entry in "${media[@]}"; do
    IFS=: read -r id track kind file <<<"$entry"
    pcli job media.probe --wait --params "$(jq -n --arg id "asset_$id" --arg p "$file" '{placeholder_id: $id, path: $p}')" >&2
done

screen=$(jq -r '.regions.screen | "\(.y) \(.h)"' "$root/packages/core/templates/frames/letterbox.json")
read -r sy sh <<<"$screen"
screen_y=$(awk -v y="$sy" -v h="$sh" 'BEGIN { printf "%.6f", (y + h / 2) / 1920 * 2 - 1 }')
tail_us=$(jq -r '.title.tail_us' "$root/packages/core/templates/frames/letterbox.json")
sfx_param=()
[ -n "$sfx_file" ] && sfx_param=(--arg sfx seg_card_sfx)
bind=$(jq -n --arg t1 "$TITLE_1" --arg t2 "$TITLE_2" --argjson y "$screen_y" --argjson tail "$tail_us" \
    --argjson l "$lines_json" ${sfx_param[@]+"${sfx_param[@]}"} '
  ($l | map(.id)) as $ids |
  [{type: "frame.set_title", params: ({frame: "letterbox", style: "dev-demo", lines: [$t1, $t2]}
      + (if $ARGS.named.sfx then {sfx_segment_id: $ARGS.named.sfx} else {} end))}]
  + [range(1; $ids | length) as $i |
      {type: "segment.set_transform", params: {segment_id: ("seg_screen_" + $ids[$i]), props: {y: $y}}},
      {type: "segment.set_anchors", params: {segment_id: ("seg_screen_" + $ids[$i]),
        start: {word_id: ($ids[$i] + ".w1"), edge: "start"},
        end: (if $i + 1 < ($ids | length)
              then {word_id: ($ids[$i + 1] + ".w1"), edge: "start"}
              else {word_id: ($l[-1].id + ".w" + ($l[-1].text | split(" ") | length | tostring)), edge: "end", offset_us: $tail}
              end)}}]
  + [{type: "script.estimate", params: {language: "ko", rate: 8.5}}]')
pcli apply --label "제목, 카드, 화면 자료를 대본에 묶기" "$bind" >&2
log "planned (estimated) layout before narration:"
pcli style check --style dev-demo >&2 || true

# ---- 2. narration: synthesize, then align (word times -> everything bound follows) ----
if [ "$mode" = real ]; then
    synth='{"track_id":"trk_narration","at_us":0,"language":"ko","rate":8.5}'
    align_model=()
else
    synth='{"track_id":"trk_narration","at_us":0,"language":"ko","rate":8.5,"model":"fake-tts-model","voice":"x"}'
    align_model=(--arg model fake-align-model)
fi
t0=$(date +%s)
out=$(pcli speech synthesize --skip-stage-check --params "$synth" --wait --json) || { echo "$out" >&2; exit 1; }
narration=$(jq -r '.job.result.segment_id' <<<"$out")
log "narration $narration synthesized ($mode) in $(($(date +%s) - t0))s: $(jq -c '.job.result | {duration_us, estimated_us, tempo, synthesized}' <<<"$out")"
t0=$(date +%s)
out=$(pcli speech align --params "$(jq -n --arg s "$narration" ${align_model[@]+"${align_model[@]}"} '{segment_id: $s} + (if $ARGS.named.model then {model: $ARGS.named.model} else {} end)')" --wait --json) ||
    { echo "$out" >&2; exit 1; }
log "aligned in $(($(date +%s) - t0))s: $(jq -c '.job.result | {words, matched_ratio, flags: (.flags | length)}' <<<"$out")"

# ---- 3. subtitles from the aligned words, BGM under everything, check ----
pcli apply --label "자막" '[{"type":"subtitles.build","params":{"frame":"letterbox","style":"dev-demo"}}]' >&2
doc=$(pcli show --doc --json)
end_us=$(jq '[.doc.tracks[].segments[] | .at_us + .duration_us] | max' <<<"$doc")
volume=$(awk -v d="$under_db" 'BEGIN { printf "%.4f", 10 ^ (-d / 20) }')
pcli apply --label "배경 음악을 영상 끝까지" "$(jq -n --argjson end "$end_us" --argjson v "$volume" '[
  {type: "segment.move", params: {segment_id: "seg_bgm", at_us: 0}},
  {type: "segment.set_source", params: {segment_id: "seg_bgm", in_us: 0, out_us: $end}},
  {type: "segment.set_audio", params: {segment_id: "seg_bgm", props: {volume: $v, fade_out_us: 1000000}}}
]')" >&2
pcli show >&2
pcli style check --style dev-demo
