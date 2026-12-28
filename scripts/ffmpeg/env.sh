# Sourced (`. scripts/ffmpeg/env.sh`) by the shell entry points that run ffmpeg or ffprobe or start programs that do
# (./fishcut's repository tools, the Proof, fixtures): sets FISHCUT_FFMPEG, FISHCUT_FFPROBE and the pinned build's bin
# folder first on PATH, from packages/core/ffmpeg/index.ts, when the caller has not set them already. Shell callers
# then run "$FISHCUT_FFMPEG" and "$FISHCUT_FFPROBE", never a bare ffmpeg (packages/core/ffmpeg/README.md, #1114).
if [ -z "${FISHCUT_FFMPEG:-}" ] || [ -z "${FISHCUT_FFPROBE:-}" ]; then
    fishcut_ffmpeg_env=$(bun "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." && pwd)/packages/core/ffmpeg/index.ts") || return 1 2>/dev/null || exit 1
    eval "$fishcut_ffmpeg_env"
    unset fishcut_ffmpeg_env
fi
