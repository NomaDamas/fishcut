# README와 사이트의 시연 찍기

README 첫 화면의 GIF와 사이트 홈의 영상을 실제 편집에서 만든다. 격리된 작업 공간에서 내장 에이전트에게 편집을 부탁하고, 사람이 고치고, 두 편집을 같은 키로 취소하는 16초다. 편집기 화면이 바뀌면 다시 찍는다.

## 찍는 순서

```bash
scripts/readme-demo/takes.sh 1 5    # 통과하는 회차가 나올 때까지 최대 다섯 번 찍는다
scripts/readme-demo/make.sh 1       # 통과한 회차 1로 README와 사이트의 재료를 만든다
bash -c 'source scripts/readme-demo/env.sh && ./fishcut stop'    # 격리 데몬을 끈다
```

- Chrome, Node, uv, 고정 빌드 FFmpeg(`./fishcut ffmpeg build`)와 이 기기의 Pi 로그인이 필요하다. 회차마다 모델 사용량이 든다. 모델은 `MODEL`, 부탁하는 문장은 `PROMPT`로 바꾼다.
- 파일은 작업 폴더(`README_DEMO_WORK`, 기본은 `$TMPDIR/readme-demo`)에 쌓인다. 한 회차는 1분에서 1분 30초쯤 걸리고 프레임 500 MB에서 750 MB를 남긴다. 다 쓴 작업 폴더는 지운다.
- 사람이 쓰는 작업 공간(`~/.fishcut`, `~/Movies/Fishcut`)과 데몬은 건드리지 않는다. 데몬의 소켓이 작업 폴더 밖이면 찍지 않고 멈춘다. 회차마다 작업 폴더의 `data`를 지우고 새로 만들며, 이 도구가 만들지 않은 `data`가 있으면 멈춘다. 이미 찍은 번호를 주면 덮어쓰지 않고 멈춘다.
- `make.sh`는 회차 폴더만 읽는다. 데몬을 끈 뒤에도, 다른 회차를 찍은 뒤에도 같은 결과를 만든다.

에이전트는 부탁할 때마다 다르게 편집한다. `accept.py`는 컷이 단어의 시작에 있는지, 편집이 둘로 나뉘어 들어왔는지, 되돌리기와 다시 실행이 실제로 되는지를 본다. 사진이 그 단어와 어울리는지는 출력에 나온 단어를 보고 사람이 고른다.

## 장면

| 완성본 | 문구 | 내용 |
|---|---|---|
| 0:00 | Ask for a cut. | 대화 칸에 부탁을 쓰고 보낸다 |
| 0:02 | The agent edits the real timeline. | 자막과 사진이 놓인다. 에이전트가 일한 시간을 빨리 감고, 화면의 시계는 실제 시간이다 |
| 0:05 | Fix anything by hand. | 사람이 미리보기에서 자막을 위로 끈다 |
| 0:08 | One undo history for both of you. | 세 번 취소하고 세 번 다시 실행한다. 누른 키 옆에 그 키가 옮긴 편집을 적는다 |
| 0:11 | Cuts land on the words. | 재생한다 |

장면의 길이와 문구는 `plan.py`에 있다.

## 편집기 화면이 바뀌었을 때

1. `setup.sh`로 작업 공간을 만들고, `bash -c 'source scripts/readme-demo/env.sh && node scripts/readme-demo/look.mjs'`로 자리를 본다. 모델을 쓰지 않는다.
2. `layout.json`을 고친다. `cameras`는 찍은 창의 CSS 픽셀로 적은 중심 두 값과 배율이고, `ruler_row`와 `empty_row`는 타임라인 위 끝에서 눈금 줄과 빈 트랙 줄까지의 거리다.
3. 한 회차를 찍고 `make.sh`로 만들어 장면마다 본다.

알아 둘 것:

- 이 기기의 폴더 경로가 제목 아래와 세부 정보의 「저장 위치」에 보인다. `lib.mjs`의 `HIDE_PATHS`가 둘을 가린다. 경로를 보이는 곳이 늘면 여기에 더한다.
- 속성 패널을 닫으면 9:16 영상의 미리보기가 타임라인 위로 올라가 작아진다. 그래서 열어 두고 찍는다.
- 대화 칸에 포커스가 남으면 `⌘Z`가 편집을 취소하지 않을 수 있다. 되돌리기 전에 빈 트랙 줄을 눌러 푼다.
- 답의 길이나 언어를 정하는 문장을 먼저 보내지 않는다. 대화는 첫 장면부터 읽히는 크기로 보이므로, 부탁과 관계없는 문장이 화면에 남는다(#2530).

## 쓰는 곳에 넣기

| 결과(`out/<회차>/`) | 넣을 곳 |
|---|---|
| `readme-demo.gif`, `readme-demo.mp4` | 이 저장소 `docs/assets/`. GIF는 5 MB를 넘으면 공개본 검사가 거절한다 |
| `agent-cut.mp4`, `agent-cut-poster.png` | `NomaDamas/fishcut-site`의 `assets/film/`(포스터는 WebP) |
| `history-0.png`부터 `history-3.png` | 같은 폴더의 `history-0.webp`부터 `history-3.webp`. 미리보기와 타임라인만 남게 자른다 |

- 두 곳의 재료는 한 회차에서 만든다. 사이트는 그 영상을 "녹화에 나온 프로젝트"라고 적는다.
- 에이전트가 일한 시간과 컷의 시각은 글자로도 적혀 있다. `README.md`, `README.ko.md`, 사이트의 두 언어를 새 회차의 값으로 고친다. 사이트에서 고칠 곳은 그 저장소 `README.md`의 「홈의 시연」에 있다.
- 넣기 전에 `./fishcut pii <파일>`로 이름과 경로가 보이지 않는지 확인한다. 한 번에 하나씩 돌린다.
- 사이트는 머지가 곧 배포다. 완성된 화면을 보이고 승인받은 뒤 머지한다.

## 재료

`project/`는 나레이션과 사진만 있는 시작 상태의 프로젝트다.

- 사진 여섯 장은 NASA가 공개한 것을 9:16으로 잘랐다. 장마다의 출처와 조건은 `THIRD_PARTY_NOTICES.md`의 「README 시연의 사진과 나레이션」에 있다. 시연을 보이는 곳에도 출처를 적고, 사진을 바꾸면 `scripts/tools/fishcut_tools.py`의 그 절을 함께 고친다.
- 나레이션은 Qwen3-TTS CustomVoice의 기본 목소리 `ryan`으로 만들었다. 다른 시험 재료처럼 FLAC으로 둔다.
- `1990`과 `Forty-nine`의 단어 시각은 소리보다 늦다(#2511). 재생 장면은 그 앞에서 끝난다.
