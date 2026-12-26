#!/bin/sh
# Install native tools; private audio is an explicit opt-in, not an editor prerequisite.
set -eu

fishcut_setup_audio=false
for fishcut_setup_arg in "$@"; do
    case "$fishcut_setup_arg" in
        --with-audio) fishcut_setup_audio=true ;;
        --help|-h)
            printf '%s\n' 'Usage: sh scripts/tools/setup-macos.sh [--with-audio]'
            printf '%s\n' 'Install native macOS Apple Silicon tools and check them. Docker and speech models are not installed.'
            printf '%s\n' '--with-audio  Also install GitHub CLI, request login if needed, and install/verify the private audio pack.'
            exit 0 ;;
        *)
            printf 'Unknown option: %s\n' "$fishcut_setup_arg" >&2
            exit 2 ;;
    esac
done

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
    printf '%s\n' '이 설치 스크립트는 macOS Apple Silicon용입니다. 기본 macOS Apple Silicon 네이티브 실행은 README.md를 확인하세요. 다른 호스트의 전체 제작 지원을 뜻하지는 않습니다.' >&2
    exit 2
fi
if ! command -v brew >/dev/null 2>&1; then
    printf '%s\n' 'Homebrew를 먼저 설치한 뒤 다시 실행하세요: https://brew.sh' >&2
    exit 2
fi

fishcut_setup_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
fishcut_setup_caller_path=$PATH
PATH="$(brew --prefix)/bin:$PATH"
export PATH
set --
# ffmpeg/ffprobe are not installed: ./fishcut ffmpeg build makes the pinned ones from source with these (#1114)
for fishcut_setup_tool in cmake meson ninja; do
    command -v "$fishcut_setup_tool" >/dev/null 2>&1 || set -- "$@" "$fishcut_setup_tool"
done
command -v pkg-config >/dev/null 2>&1 || set -- "$@" pkgconf
command -v uv >/dev/null 2>&1 || set -- "$@" uv
python3 -c 'import sys; assert sys.version_info >= (3, 11)' >/dev/null 2>&1 || set -- "$@" python
command -v bun >/dev/null 2>&1 || set -- "$@" oven-sh/bun/bun
if [ "$fishcut_setup_audio" = true ]; then
    command -v gh >/dev/null 2>&1 || set -- "$@" gh
fi
command -v rsvg-convert >/dev/null 2>&1 || set -- "$@" librsvg
if ! python3 -c 'import PIL.features; assert PIL.features.check("raqm")' >/dev/null 2>&1; then
    set -- "$@" python pillow
fi
if [ "$#" -gt 0 ]; then
    brew install "$@"
fi

cd "$fishcut_setup_root"
fishcut_setup_node_range=$(bun -p "require('./apps/desktop/electron/package.json').engines.node")
node_supported() {
    # The next command in the quick start runs node in the caller's shell.
    fishcut_setup_node_version=$(PATH="$fishcut_setup_caller_path" node --version 2>/dev/null) || return 1
    bun -e 'process.exit(Bun.semver.satisfies(process.argv[1], process.argv[2]) ? 0 : 1)' "$fishcut_setup_node_version" "$fishcut_setup_node_range"
}
if ! node_supported; then
    brew install node
    if ! node_supported; then
        printf 'Electron 설치에는 Node.js %s가 필요합니다. 현재 셸의 Node.js 버전은 %s입니다. 셸의 PATH나 Node.js 버전 관리자 설정을 확인하세요.\n' "$fishcut_setup_node_range" "${fishcut_setup_node_version:-없음}" >&2
        exit 1
    fi
fi
./fishcut ffmpeg build
if [ "$fishcut_setup_audio" = true ]; then
    if ! gh auth status --hostname github.com >/dev/null 2>&1; then
        gh auth login --hostname github.com --web --git-protocol https
    fi
    ./fishcut library install
    ./fishcut library check
fi
fishcut_setup_missing=''
fishcut_setup_ffmpeg=$(./fishcut ffmpeg dir)
for fishcut_setup_tool in ffmpeg ffprobe; do
    [ -x "$fishcut_setup_ffmpeg/bin/$fishcut_setup_tool" ] || fishcut_setup_missing="$fishcut_setup_missing $fishcut_setup_tool(./fishcut ffmpeg build)"
done
for fishcut_setup_tool in uv bun python3; do
    command -v "$fishcut_setup_tool" >/dev/null 2>&1 || fishcut_setup_missing="$fishcut_setup_missing $fishcut_setup_tool"
done
# The 3D kit's Python floor (kit/cli.py PYTHON_MIN, #2358): the check installs it through uv and compiles the kit on it.
if command -v uv >/dev/null 2>&1 && command -v bun >/dev/null 2>&1; then
    FISHCUT_PYTHON_FLOOR_INSTALL=1 bun scripts/proof/lib/python-floor-check.ts >/dev/null || fishcut_setup_missing="$fishcut_setup_missing python-floor(uv python install, kit/cli.py PYTHON_MIN)"
fi
if [ -n "$fishcut_setup_missing" ]; then
    printf '빠진 도구:%s\n' "$fishcut_setup_missing" >&2
    exit 1
fi
printf '\n%s\n' '네이티브 도구 설치와 확인 완료. Docker는 필요하지 않습니다. 저장소 파일 검사는 ./fishcut check 입니다.'
printf '%s\n' '새 영상은 ./fishcut create --frame <화면 틀> 로 만들고, ./fishcut web-url 의 주소를 브라우저로 열어 편집합니다.'
if [ "$fishcut_setup_audio" = false ]; then
    printf '%s\n' '비공개 오디오는 설치하지 않았습니다. 필요한 경우 --with-audio로 다시 실행하거나 기존 오디오 폴더를 연결하세요.'
fi
printf '%s\n' '음성은 본인의 설정을 사용하세요. 개인 복제 음성과 유료 API 키는 이 설치에 포함되지 않습니다.'
printf '%s\n' '음성 모델 목록과 준비 상태는 ./fishcut models 로 봅니다. 한국어 음성 모델은 ./fishcut models download supertonic-3 --wait 로 받습니다(415 MB).'
