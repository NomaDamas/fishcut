#!/bin/bash
# 빈 작업 공간에 시작 상태의 프로젝트를 놓고 격리 데몬을 띄운다. 다시 부르면 처음 상태로 돌아간다.
# AI 작업실은 이 기기의 Pi 로그인을 쓴다. 모델을 바꾸려면 MODEL로 준다.
set -euo pipefail
source "$(dirname "$0")/env.sh"
made=$DEMO_WORK/.data-made-by-readme-demo
if [ -e "$DEMO_WORK/data" ] && [ ! -e "$made" ]; then
	echo "이 도구가 만들지 않은 폴더라서 지우지 않는다: $DEMO_WORK/data" >&2
	exit 1
fi
"$DEMO_REPO/fishcut" stop > /dev/null 2>&1 || true
rm -rf "${DEMO_WORK:?}/data"
touch "$made"
mkdir -p "$FISHCUT_PROJECTS_DIR"
cp -R "$DEMO/project" "$DEMO_PROJECT"
"$DEMO_REPO/fishcut" agent default-model "${MODEL:-anthropic/claude-sonnet-5-5}"
"$DEMO_REPO/fishcut" health --json
echo "작업 폴더: $DEMO_WORK"
