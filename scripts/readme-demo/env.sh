# 시연을 찍는 격리 작업 공간의 환경. bash에서 `source scripts/readme-demo/env.sh`로 읽는다.
# 사람이 쓰는 작업 공간(~/.fishcut, ~/Movies/Fishcut)과 데몬은 건드리지 않는다.
DEMO=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEMO_REPO=$(cd "$DEMO/../.." && pwd)
DEMO_WORK=${README_DEMO_WORK:-${TMPDIR:-/tmp}/readme-demo}
mkdir -p "$DEMO_WORK/takes" "$DEMO_WORK/out"
DEMO_WORK=$(cd "$DEMO_WORK" && pwd -P)
export DEMO DEMO_REPO DEMO_WORK
export DEMO_FOLDER=261222-one-light-day
export FISHCUT_DATA_DIR=$DEMO_WORK/data
export FISHCUT_PROJECTS_DIR=$DEMO_WORK/data/projects
export FISHCUT_OUTPUT_DIR=$DEMO_WORK/exports
export FISHCUT_ADDONS_DIR=${FISHCUT_ADDONS_DIR:-$HOME/.fishcut/addons}
export FISHCUT_PUBLIC_URL='' FISHCUT_HOST=127.0.0.1
export DEMO_PROJECT=$FISHCUT_PROJECTS_DIR/$DEMO_FOLDER
unset FISHCUT_PORT FISHCUT_SOCKET FISHCUT_TURN
