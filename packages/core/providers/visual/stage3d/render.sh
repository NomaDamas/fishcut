#!/usr/bin/env bash
# Build each shot of a plan in Blender, render it in Unity and encode one clip per shot (packages/core/providers/visual/stage3d/README.md).
# Usage: packages/core/providers/visual/stage3d/render.sh --shots <shots.py> --plan <plan.json> --build <dir> --out <clips dir>
#            [--tex <dir>] [--font <otf>] [--stills 0.3,0.8] [--alpha] [--manifest <file>] [shot ...]
#   plan.json: {"w": 1080, "h": 900, "fps": 30, "shots": [{"shot": "desk", "frames": 75, "cues": {}, "opts": {}}]}
#   shots.py runs inside Blender with: --shot --frames --w --h --cues --opts --tex --font --lib --export (see README)
#   --stills writes <build>/stills/<shot>/still-NNNN.png at those fractions of each shot and encodes nothing.
#   --alpha renders a transparent background (RGBA PNG) and encodes <out>/<shot>.webm (VP9 with alpha) for mp4.
#   --manifest writes the per-cut manifest (clips.py); with --alpha it defaults to <out>/manifest.json.
# Paths may be relative to the current folder. The throwaway Unity project is <build>/unity/ShotsUnity, made on first
# use (UNITY_VERSION picks the editor, default 6000.3.26f1); logs are in <build>/logs.
set -euo pipefail
lib="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$lib/../../../../.." && pwd)"
shots="" plan="" build="" out="" tex="" font="$root/packages/core/library/fonts/Pretendard-ExtraBold.otf" stills="" alpha="" manifest=""
while [ $# -gt 0 ]; do
    case "$1" in
        --shots) shots="$2"; shift 2 ;;
        --plan) plan="$2"; shift 2 ;;
        --build) build="$2"; shift 2 ;;
        --out) out="$2"; shift 2 ;;
        --tex) tex="$2"; shift 2 ;;
        --font) font="$2"; shift 2 ;;
        --stills) stills="$2"; shift 2 ;;
        --alpha) alpha=1; shift ;;
        --manifest) manifest="$2"; shift 2 ;;
        --) shift; break ;;
        -*) echo "unknown option $1" >&2; exit 2 ;;
        *) break ;;
    esac
done
[ -n "$shots" ] && [ -n "$plan" ] && [ -n "$build" ] && { [ -n "$out" ] || [ -n "$stills" ]; } || {
    sed -n '2,12p' "$0" >&2; exit 2; }
abs() { mkdir -p "$1" && (cd "$1" && pwd); }
shots="$(cd "$(dirname "$shots")" && pwd)/$(basename "$shots")"
plan="$(cd "$(dirname "$plan")" && pwd)/$(basename "$plan")"
font="$(cd "$(dirname "$font")" && pwd)/$(basename "$font")"
# Shot ids become folder and file names (and rm -rf targets): every one must match cut-id.json.
python3 - "$lib/../cut-id.json" "$plan" "$@" <<'PY' || exit 2
import json, re, sys
rule = re.compile(json.load(open(sys.argv[1]))["pattern"])
bad = [s for s in [x["shot"] for x in json.load(open(sys.argv[2]))["shots"]] + sys.argv[3:] if not isinstance(s, str) or not rule.fullmatch(s)]
if bad:
    sys.exit(f"shot ids must match {rule.pattern} (cut-id.json): {', '.join(map(repr, bad))}")
PY
build="$(abs "$build")"
tex="$(abs "${tex:-$build/tex}")"
version="${UNITY_VERSION:-6000.3.26f1}"
unity="/Applications/Unity/Hub/Editor/$version/Unity.app/Contents/MacOS/Unity"
project="$build/unity/ShotsUnity"
logs="$build/logs"
command -v blender >/dev/null || { echo "blender is not on PATH (brew install --cask blender)" >&2; exit 1; }
[ -x "$unity" ] || { echo "Unity $version is not installed at $unity (Unity Hub)" >&2; exit 1; }
mkdir -p "$logs" "$build/scenes"
read -r W H FPS < <(python3 -c "import json, sys; p=json.load(open(sys.argv[1])); print(p['w'], p['h'], p.get('fps', 30))" "$plan")

# 1. Blender builds each shot and bakes it to scene.json (four at a time). The loop reads from process substitution,
#    not a pipe, so its background jobs belong to this shell and `wait` really waits for them before Unity starts.
built=()
while IFS=$'\t' read -r shot frames cues opts; do
    if [ $# -gt 0 ] && [[ " $* " != *" $shot "* ]]; then continue; fi
    while [ "$(jobs -rp | wc -l)" -ge 4 ]; do sleep 0.3; done
    /bin/rm -rf -- "${build:?}/scenes/$shot"
    blender -b --factory-startup -noaudio --python-exit-code 1 -P "$shots" -- --shot "$shot" --frames "$frames" \
        --w "$W" --h "$H" --cues "$cues" --opts "$opts" --tex "$tex" --font "$font" --lib "$lib" \
        --export "$build/scenes/$shot" > "$logs/export-$shot.log" 2>&1 &
    built+=("$shot")
done < <(python3 -c "
import json, sys
for s in json.load(open(sys.argv[1]))['shots']:
    print(s['shot'], s['frames'], json.dumps(s.get('cues', {})), json.dumps(s.get('opts', {}), ensure_ascii=False), sep='\t')
" "$plan")
wait
[ ${#built[@]} -gt 0 ] || { echo "no shot of $plan matches: $*" >&2; exit 1; }
for shot in "${built[@]}"; do
    grep -q '^exported' "$logs/export-$shot.log" || { echo "$shot export FAIL ($logs/export-$shot.log)" >&2; exit 1; }
    grep -h '^exported' "$logs/export-$shot.log" | sed "s|^|$shot |; s| -> .*||"
done

# 2. Unity project, linear colour space set once.
if [ ! -d "$project/Assets" ]; then
    "$unity" -batchmode -quit -createProject "$project" -logFile "$logs/unity-create.log"
fi
mkdir -p "$project/Assets/Editor"
cp "$lib/unity/ShotsUnity.cs" "$project/Assets/Editor/ShotsUnity.cs"
if ! grep -q 'm_ActiveColorSpace: 1' "$project/ProjectSettings/ProjectSettings.asset"; then
    "$unity" -batchmode -quit -projectPath "$project" -executeMethod ShotsUnity.Setup -logFile "$logs/unity-setup.log"
fi

# 3. Render.
frames_dir="$build/frames"
[ -n "$stills" ] && frames_dir="$build/stills"
for shot in "${built[@]}"; do /bin/rm -rf -- "${frames_dir:?}/$shot"; done  # no stale frames from a longer earlier run
args=(-scenes "$build/scenes" -out "$frames_dir" -outw "$W" -outh "$H" -only "$(IFS=,; echo "${built[*]}")")
[ -n "$stills" ] && args+=(-stills "$stills")
[ -n "$alpha" ] && args+=(-alpha 1)
start=$SECONDS
"$unity" -batchmode -quit -projectPath "$project" -executeMethod ShotsUnity.Run "${args[@]}" -logFile "$logs/unity-run.log" || {
    grep -h -m5 'error\|Exception' "$logs/unity-run.log" >&2; exit 1; }
grep -h '\[shots\]' "$logs/unity-run.log"
echo "unity render $((SECONDS - start))s"
if [ -n "$stills" ]; then echo "stills -> $frames_dir"; exit 0; fi

# 4. Encode in BT.709 like the export (#321), including frame primaries and transfer tags (clips.py).
#    --alpha keeps the transparent background: VP9 WebM with yuva420p in place of H.264 mp4.
mkdir -p "$out"
out="$(cd "$out" && pwd)"
fmt=mp4 encode=()
[ -n "$alpha" ] && fmt=webm encode=(--alpha)
for shot in "${built[@]}"; do
    python3 "$lib/clips.py" encode "$frames_dir/$shot" "$out/$shot.$fmt" --fps "$FPS" ${encode[@]+"${encode[@]}"}
done
[ -n "$alpha" ] && [ -z "$manifest" ] && manifest="$out/manifest.json"
[ -z "$manifest" ] || python3 "$lib/clips.py" manifest "$plan" "$out" --format "$fmt" --manifest "$manifest" "${built[@]}"
echo "clips -> $out"
