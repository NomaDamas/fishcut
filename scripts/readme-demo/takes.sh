#!/bin/bash
# 판정을 통과하는 회차가 나올 때까지 찍는다. 쓰는 법: takes.sh <처음 번호> <마지막 번호>
# 회차마다 Pi 로그인의 모델 사용량이 든다. 한 회차는 1분에서 1분 30초쯤 걸리고 프레임 500 MB에서 750 MB를 남긴다.
set -euo pipefail
source "$(dirname "$0")/env.sh"
PROMPT=${PROMPT:-Add captions, then cut to each NASA photo on the word it shows.}
for n in $(seq "$1" "$2"); do
	take=$DEMO_WORK/takes/$n
	if [ -e "$take" ]; then
		echo "이미 찍은 회차라 덮어쓰지 않는다. 다른 번호를 쓴다: $take" >&2
		exit 1
	fi
	"$DEMO/setup.sh" > /dev/null
	node "$DEMO/film.mjs" "$take" "$PROMPT" || { echo "$n 촬영 실패"; continue; }
	if python3 -I "$DEMO/accept.py" "$take"; then
		node "$DEMO/stills.mjs" "$take"
		echo "$take"
		exit 0
	fi
done
exit 1
