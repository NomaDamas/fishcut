#!/usr/bin/env bash
# Builds the AC-3 fixture project with the CLI only (through the running daemon), the way an agent would:
#   bash scripts/proof/fixtures/ac-3/build-project.sh <project-dir> [seconds]
# The CLI reaches the daemon at $FISHCUT_SOCKET / $FISHCUT_DATA_DIR (the Proof runner's daemon in AC-3).
# Document (1080x1920, 30 fps, <seconds> long, default 3):
#   layer 0  clip.mp4 full frame (its own 440 Hz sound at volume 0.5)
#   layer 1  badge.png, top right, turning 90 degrees with keyframes over the middle two thirds
#   layer 2  overlay.webm (VP9 alpha) in the middle
#   layer 3  Korean caption, glyphs rising in, outline
#   audio    music.wav (hot: above 0 dBTP) at volume 1.5 with a 0.5 s fade-out
# Every asset goes in as a placeholder and is filled by the media.probe job (sha256 + metadata).
set -euo pipefail
project=${1:?usage: build-project.sh <project-dir> [seconds]}
seconds=${2:-3}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../../../.." && pwd)
cli() { bun "$root/apps/cli/main.ts" --no-start "$@"; }
us=$((seconds * 1000000))
badge_at=$((us / 6))
badge_us=$((us * 2 / 3))

bash "$here/make-media.sh" "$project/media" "$seconds" >&2
cli create "$project" --name ac-3-fixture >&2

placeholder() { # id track at duration for_kind label
    printf '{"type":"segment.add","params":{"track_id":"%s","id":"seg_%s","at_us":%s,"duration_us":%s,"asset":{"id":"asset_%s","kind":"placeholder","props":{"for_kind":"%s","label":"%s"},"provenance":{"provider":"import","recipe_hash":"%s"}}}}' \
        "$2" "$1" "$3" "$4" "$1" "$5" "$6" "$(printf '%s' "$1" | shasum -a 256 | cut -c1-64)"
}
cli --project "$project" apply --label "fixture tracks" "[
  {\"type\":\"track.add\",\"params\":{\"id\":\"trk_clip\",\"type\":\"visual\",\"layer\":0}},
  {\"type\":\"track.add\",\"params\":{\"id\":\"trk_badge\",\"type\":\"visual\",\"layer\":1}},
  {\"type\":\"track.add\",\"params\":{\"id\":\"trk_overlay\",\"type\":\"visual\",\"layer\":2}},
  {\"type\":\"track.add\",\"params\":{\"id\":\"trk_text\",\"type\":\"visual\",\"layer\":3}},
  {\"type\":\"track.add\",\"params\":{\"id\":\"trk_music\",\"type\":\"audio\"}},
  $(placeholder clip trk_clip 0 "$us" video clip.mp4),
  $(placeholder badge trk_badge "$badge_at" "$badge_us" image badge.png),
  $(placeholder overlay trk_overlay 0 "$us" video overlay.webm),
  $(placeholder music trk_music 0 "$us" audio music.wav)
]" >&2
for pair in clip:clip.mp4 badge:badge.png overlay:overlay.webm music:music.wav; do
    id=${pair%%:*}
    file=${pair#*:}
    cli --project "$project" job media.probe --wait \
        --params "{\"placeholder_id\":\"asset_$id\",\"path\":\"media/$file\"}" >&2
done
cli --project "$project" apply --label "fixture look" "[
  {\"type\":\"segment.set_audio\",\"params\":{\"segment_id\":\"seg_clip\",\"props\":{\"volume\":0.5}}},
  {\"type\":\"segment.set_audio\",\"params\":{\"segment_id\":\"seg_music\",\"props\":{\"volume\":1.5,\"fade_out_us\":500000}}},
  {\"type\":\"segment.set_transform\",\"params\":{\"segment_id\":\"seg_badge\",\"props\":{\"x\":0.55,\"y\":-0.62,\"scale_x\":0.25,\"scale_y\":0.25}}},
  {\"type\":\"keyframe.set\",\"params\":{\"segment_id\":\"seg_badge\",\"prop\":\"rotation\",\"at_us\":0,\"value\":0}},
  {\"type\":\"keyframe.set\",\"params\":{\"segment_id\":\"seg_badge\",\"prop\":\"rotation\",\"at_us\":$badge_us,\"value\":90}},
  {\"type\":\"segment.set_transform\",\"params\":{\"segment_id\":\"seg_overlay\",\"props\":{\"scale_x\":0.5,\"scale_y\":0.5}}},
  {\"type\":\"segment.add\",\"params\":{\"track_id\":\"trk_text\",\"id\":\"seg_caption\",\"at_us\":300000,\"duration_us\":$((us - 300000)),
    \"props\":{\"y\":0.62,\"text_in\":\"rise\",\"text_in_stagger_us\":40000,\"text_in_duration_us\":300000,\"text_in_rise\":0.4},
    \"asset\":{\"id\":\"asset_caption\",\"kind\":\"text\",\"props\":{\"text\":\"같은 계획으로 그린 미리보기와 내보내기, 한글 줄바꿈 확인\",
      \"font_family\":\"Pretendard\",\"font_weight\":800,\"font_size\":72,\"line_height\":1.25,\"letter_spacing\":-0.01,
      \"stroke_color\":\"#000000\",\"stroke_width\":6,\"max_width\":0.8}}}}
]" >&2
cli --project "$project" show >&2
