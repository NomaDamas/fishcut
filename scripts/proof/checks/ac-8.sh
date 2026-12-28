#!/usr/bin/env bash
# AC-8: the default Blender EEVEE provider through the daemon and CLI. Opt in to the legacy Unity path with FISHCUT_AC8_MODEL=blocks-kit.
# 1. `job visual3d.render` on a two-cut kit 3D stage puts one placeholder segment per cut on the timeline at once,
#    then fills each with its own VP9 alpha WebM asset (has_alpha, and the decoded alpha is not all opaque).
# 2. A person trims, moves and turns down the volume of cut 1 (actor human).
# 3. `job visual3d.regenerate_cut` on that segment shows a placeholder in the same segment while it renders, then
#    a new asset lands in the same segment and the trim, move and volume are kept.
# Needs Blender, Python 3, uv and ffmpeg with libvpx-vp9. The last stdout line is the summary.
# proof: heavy daemon
. "$(dirname "${BASH_SOURCE[0]}")/../../ffmpeg/env.sh" # the pinned ffmpeg: FISHCUT_FFMPEG, FISHCUT_FFPROBE
cd "$FISHCUT_PROOF_ROOT" || exit 2
stage3d=packages/core/providers/visual/stage3d/tests/fixtures/3d-alpha/cuts.json
work=$FISHCUT_PROOF_WORK
project=$work/ac8
cli() { bun apps/cli/main.ts --socket "$FISHCUT_DAEMON_SOCKET" --no-start --json "$@"; }
pcli() { cli --project "$project" "$@"; }
die() { echo "$*"; exit 1; }
doc() { pcli show --doc | jq -c '.doc'; }
seg_of() { jq -c --arg id "$2" '[.tracks[].segments[]] | map(select(.id == $id))[0]' <<<"$1"; }
mat_of() { jq -c --arg id "$2" '.assets | map(select(.id == $id))[0]' <<<"$1"; }

command -v blender >/dev/null || die "blender is not on PATH"
case "${FISHCUT_AC8_MODEL:-}" in
    "") model=blocks-eevee; provider=blender-eevee; params='{"cuts":"stage3d.json"}' ;;
    blocks-kit)
        [ -x "/Applications/Unity/Hub/Editor/${UNITY_VERSION:-6000.3.26f1}/Unity.app/Contents/MacOS/Unity" ] || die "Unity is not installed"
        model=blocks-kit; provider=blender-unity; params='{"cuts":"stage3d.json","model":"blocks-kit"}' ;;
    *) die "unsupported FISHCUT_AC8_MODEL" ;;
esac
"$FISHCUT_FFMPEG" -hide_banner -encoders 2>/dev/null | grep -q libvpx-vp9 || die "ffmpeg has no libvpx-vp9"

# Require visible content as well as transparency (the native vp9 decoder drops alpha).
alpha_range() {
    "$FISHCUT_FFMPEG" -hide_banner -c:v libvpx-vp9 -i "$1" -vf alphaextract,signalstats,metadata=print -f null - 2>&1 |
        awk -F= 'BEGIN {min=255; max=0} /lavfi.signalstats.YMIN=/ {if ($NF+0<min) min=$NF+0} /lavfi.signalstats.YMAX=/ {if ($NF+0>max) max=$NF+0} END {print min,max}'
    return "${PIPESTATUS[0]}"
}

# A finished cut asset: a video with alpha whose file is in the project, pinned by its hash, decoded alpha < 255.
check_alpha_asset() {
    local m=$1 file got
    [ "$(jq -r '.kind' <<<"$m")" = video ] || die "asset $(jq -r .id <<<"$m") is $(jq -r .kind <<<"$m"), not video"
    [ "$(jq -r '.props.has_alpha' <<<"$m")" = true ] || die "asset $(jq -r .id <<<"$m") has no alpha"
    jq -e --arg p "$provider" --arg model "$model" '.provenance.provider==$p and .provenance.params.model==$model' <<<"$m" >/dev/null || die "unexpected 3D renderer, expected $provider / $model"
    file=$project/$(jq -r '.source.path' <<<"$m")
    [ -f "$file" ] || die "asset file $file is missing"
    got=$(shasum -a 256 "$file" | cut -d' ' -f1)
    [ "$got" = "$(jq -r '.source.sha256' <<<"$m")" ] || die "asset file $file does not match its sha256"
    local a lo hi
    a=$(alpha_range "$file") || die "could not decode $file"
    read -r lo hi <<<"$a"
    [ "$lo" -lt 255 ] && [ "$hi" -gt 0 ] || die "asset $file has no visible foreground or transparency ($a)"
}

mkdir -p "$project" && cp "$stage3d" "$project/stage3d.json" || exit 2
cli create "$project" --name ac8 >/dev/null || die "create $project failed"

# 1. Render the 3D stage: placeholders first, one segment per cut.
start=$(date +%s)
job=$(pcli job visual3d.render --params "$params") || die "visual3d.render was refused: $job"
job_id=$(jq -r '.job.id' <<<"$job")
d=$(doc)
cuts=$(jq '.cuts | length' "$stage3d")
placeholders=$(jq '[.tracks[].segments[] as $s | .assets[] | select(.id == $s.asset_id and .kind == "placeholder")] | length' <<<"$d")
[ "$placeholders" -eq "$cuts" ] || die "expected $cuts placeholder segments right after the job started, saw $placeholders"
done_job=$(cli job-status "$job_id" --wait) || die "job-status failed: $done_job"
[ "$(jq -r '.job.status' <<<"$done_job")" = done ] || die "visual3d.render $(jq -r '.job.status' <<<"$done_job"): $(jq -r '.job.error' <<<"$done_job")"
render_s=$(($(date +%s) - start))
d=$(doc)
segs=$(jq -c '[.tracks[].segments[]]' <<<"$d")
[ "$(jq 'length' <<<"$segs")" -eq "$cuts" ] || die "expected $cuts segments, saw $(jq 'length' <<<"$segs")"
for mid in $(jq -r '.[].asset_id' <<<"$segs"); do check_alpha_asset "$(mat_of "$d" "$mid")"; done
[ "$(jq '[.assets[] | select(.kind == "placeholder")] | length' <<<"$d")" -eq 0 ] || die "placeholders left after the render"

# 2. A person edits cut 1: trim the end, move it, turn the volume down.
seg=$(jq -r '.[0].id' <<<"$segs")
at=$(jq -r '.[0].at_us' <<<"$segs")
dur=$(jq -r '.[0].duration_us' <<<"$segs")
new_end=$((at + dur * 3 / 4))
new_at=$((at + 20000))
edits=$(jq -nc --arg s "$seg" --argjson end "$new_end" --argjson at "$new_at" '[
    {type: "segment.trim", params: {segment_id: $s, edge: "end", to_us: $end}},
    {type: "segment.move", params: {segment_id: $s, at_us: $at}},
    {type: "segment.set_audio", params: {segment_id: $s, props: {volume: 0.4}}}]')
pcli apply "$edits" --actor human --label "trim, move, volume" >/dev/null || die "the human edits were refused"
before=$(seg_of "$(doc)" "$seg")
old_mat=$(jq -r '.asset_id' <<<"$before")

# 3. Regenerate cut 1 alone: a placeholder in the same segment while it renders, then the new asset.
job=$(pcli job visual3d.regenerate_cut --params "$(jq -nc --arg s "$seg" '{segment_id: $s}')") || die "regenerate_cut was refused: $job"
job_id=$(jq -r '.job.id' <<<"$job")
d=$(doc)
during=$(seg_of "$d" "$seg")
[ "$(jq -r '.kind' <<<"$(mat_of "$d" "$(jq -r .asset_id <<<"$during")")")" = placeholder ] ||
    die "segment $seg shows no placeholder while the cut renders"
done_job=$(cli job-status "$job_id" --wait) || die "job-status failed: $done_job"
[ "$(jq -r '.job.status' <<<"$done_job")" = done ] || die "regenerate_cut $(jq -r '.job.status' <<<"$done_job"): $(jq -r '.job.error' <<<"$done_job")"
d=$(doc)
after=$(seg_of "$d" "$seg")
[ "$after" != null ] || die "segment $seg is gone after the regenerate"
new_mat=$(jq -r '.asset_id' <<<"$after")
[ "$new_mat" != "$old_mat" ] || die "segment $seg still points at the old asset"
check_alpha_asset "$(mat_of "$d" "$new_mat")"
for field in at_us duration_us source props.volume; do
    a=$(jq -c ".$field" <<<"$before")
    b=$(jq -c ".$field" <<<"$after")
    [ "$a" = "$b" ] || die "regenerate changed $field of $seg: $a -> $b"
done
[ "$(jq -c '.at_us, .duration_us, .props.volume' <<<"$after" | tr '\n' ' ')" = "$new_at $((new_end - at)) 0.4 " ] ||
    die "the human edits did not land: $(jq -c '{at_us, duration_us, volume: .props.volume}' <<<"$after")"
other=$(jq -r '.[1].asset_id' <<<"$segs")
[ "$(jq -r '.[1].asset_id' <<<"$(jq -c '[.tracks[].segments[]]' <<<"$d")")" = "$other" ] || die "regenerating cut 1 touched cut 2"
echo "$provider: $cuts cuts as alpha WebM segments (render ${render_s}s); cut 1 regenerated into the same segment keeping trim, move and volume 0.4"
