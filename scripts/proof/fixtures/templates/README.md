# reference 템플릿 기준 렌더 (AC-9 입력)

v1이 만든 템플릿 12쌍(대본 스타일 11종이 각자의 화면 틀에 올라간 11쌍과, explainer가 기본인 reference 틀 `fullscreen`의 1쌍)의 작은 샘플 프로젝트와 기준 렌더다. v2가 같은 쌍을 CLI만으로 만들었을 때 얼마나 닮는지 재는 기준이다. v1을 지우기 전에 남긴 마지막 기준으로 고정이고, 다음 goal에서 이 폴더와 함께 지운다.

| 파일 | 내용 |
|---|---|
| `manifest.json` | 쌍마다 스타일, 화면 틀, 엔진, 상태(`ok`, `reference-render-failed`), 대본 줄의 시각과 단어 시각(`words`), 제목(`title`), BGM(`bgm`), ffprobe 요약, true peak, mp4 sha256, 표본 프레임 목록 |
| `<쌍>/project/` | reference 프로젝트의 원본(대본, 시각과 정렬 자료, 생성한 그림, 화면 코드). 나레이션은 FLAC |
| `<쌍>/reference/NNNN.png` | 기준 프레임. 고르게 8장, 줄 시작 첫 프레임(`line-start`), 4줄마다 그 직전 프레임(`line-before`) |

## 어떻게 만들었나

- 기준 렌더는 각자의 대본 스타일 `style check` 규칙을 지킨다. 길이는 스타일 `style.json`의 범위 안(범위 숫자는 거기에만 있다), BGM은 스타일이 깔라고 한 쌍에 라이브러리 곡, 제목은 스타일이 정한 대로 `title`에 둔다. 대본은 이 고정물을 위해 새로 쓴 문장이고 그림은 단색 화면이다. 전체 화면 틀의 배경 영상은 `fullscreen-source.json`의 ffmpeg `gradients`로 만든다(`*.mp4`는 Git이 무시하므로 커밋하지 않는다). seed를 고정했으므로 다시 만들어도 같은 그림이고, AC-9의 current 빌드도 같은 파일로 같은 영상을 만든다(row 15, #411. 그 전 기준은 seed가 없어 다시 만들 수 없었다). 내려받은 에셋이나 유료 API는 없다.
- `words`는 reference 정렬(whisper, HyperFrames는 재전사 자막)의 단어 시각을 대본 어절 수에 맞게 다시 자른 것이다. v2가 새로 정렬하지 않고 그대로 쓸 수 있다.
- `bgm.path`는 라이브러리(`packages/core/library/`) 기준 경로(`packages/core/library/audio/index.jsonl`의 `path`, 이 색인은 공개본에 없다)다. 오디오는 Git이 무시하므로 저장소에 없다. `bgm_034`(what-if, hey-claude의 기본 곡)는 이 기기의 라이브러리 오디오 폴더에 mp3가 없어 `bgm_009`, `bgm_020`을 썼다. `diagram`은 스타일 기본인 `mix_audio.py` 합성 bed라 `bgm`이 없다.

| 쌍 | 길이(s) |
|---|---|
| `dev-demo--letterbox` | 34.5 |
| `fact-narration--letterbox` | 44.3 |
| `post-story--letterbox` | 27.4 |
| `twist-tale--letterbox` | 27.5 |
| `tips--post-app` | 41.7 |
| `explainer--canvas`, `explainer--fullscreen` | 32, 35 |
| `hey-claude--fullscreen` | 35.5 |
| `what-if--fullscreen` | 63 |
| `diagram--manim-dark` | 38 |
| `motion-graphics--product-stage` | 15 |
| `top-list--list-card` | 27.5 |

- 나레이션은 로컬 Qwen3-TTS 프리셋 음성(한국어 `sohee`, 영어 `ryan`)이다. ffmpeg 쌍은 합성, whisper 정렬로, HyperFrames 쌍은 합성, 박자 배치, 재전사 자막, 큐, 믹스로 만들었다. whisper가 대본과 다르게 들은 줄이 있으면 다시 합성한다. 이는 자동 확인이고 사람이 들어서 확인한 것이 아니다.
- 프로젝트는 `./fishcut new <스타일> <쌍>`으로 시작했고 렌더는 `./fishcut render <쌍> --out <파일>`이다. `--out`을 주면 `~/Movies/Fishcut` 내보내기를 건너뛴다.
- 쌍마다 렌더기를 직접 부르지 않았고, HyperFrames는 `./fishcut render`가 `./fishcut hf` 규칙으로 부른다.
- 나레이션은 `*.flac`도 Git이 무시하므로 `.gitignore`에 이 폴더만 허용하는 줄을 더했다. 복원할 때 ffmpeg로 WAV로 되돌린다.
- 기준 프레임은 540x960(`scale: 0.5`)이다. 1080x1920 PNG로 두면 폴더가 40 MB를 넘는다. mp4는 커밋하지 않고 sha256만 `manifest.json`에 둔다.

- letterbox의 `fact-narration`, `post-story`, `twist-tale`(#1040에서 다시 만듦)은 대본 스타일의 그림 기준도 지킨다. 그림은 움직임 없이(reference 기본 `static`) 두고, 3초(twist-tale 2.5초)를 넘는 줄에는 그 줄의 한 단어부터 둘째 그림(`s<N>b.png`, `seg:N+<초>`, 초는 그 단어의 정렬 시작)을 놓는다. twist-tale은 첫 줄 안 0.36~0.74초의 쉼(0.38초)을 나레이션에서 잘라 내고 뒤의 시각을 그만큼 당겼다. 첫 줄의 단어 시각은 whisper가 앞 소리를 "어..."로 잘못 들어 소리 크기로 다시 적었다(어제 0.02, 있었던 0.39, 황당한 1.12, 일 1.57초). 그래서 제목 카드가 둘째 줄 첫 단어 + 0.4초인 2.3초에 끝나 첫 화면 변화 2.5초 이내를 지킨다. 대본 줄과 나머지 나레이션은 그대로다.

- `tap-skit--fullscreen-top-text`는 기준 렌더가 아니다. 기준을 담은 뒤(2026-11-23, #1635)에 만든 대본 스타일의 시료 쌍이라 `status`가 `sample`이고 `reference`, 프로젝트 폴더, 기준 프레임이 없다. `sample`이 대역 화면 그림(ffmpeg `gradients`, seed 고정)과 길이, 위 고정 글(지어낸 문장)을 적고, 예시 포스터(`style-posters.ts --render`)만 이 쌍을 쓴다. AC-9의 기준 비교는 돌리지 않는다.

## 다시 만들기

이 폴더를 만든 스크립트(`lib/`)와 쌍 목록(`pairs.tsv`)은 reference CLI, 저장소 루트 `projects/`, reference `FRAME.md`와 `STYLE.md`가 있어야 돌았고 Proof는 부르지 않아서 지웠다(#947, git 이력). 12쌍의 기준(`manifest.json`, 각 쌍의 `project/`, 기준 프레임과 시각)은 다시 만들지 않는 고정 기록이다.

## 알려진 한계

- `top-list--list-card`: 목소리는 스타일 기본(Supertonic 3)이 아니라 로컬 Qwen3-TTS `sohee`다(`project.json`의 `voice`). 목록 10개(이름은 널리 쓰는 명령줄 도구, 설명은 이 고정물을 위해 새로 쓴 문장), 카드는 단색 그림이고 카드 영상(`hf/assets/video/main.mp4`)은 row 0의 capture가 `list_card.py video`로 구웠다. `manifest.json`의 `title`은 `script/list.json`의 제목(`{n}`은 항목 수), `lines[].words`는 reference 재전사 자막의 단어 시각이다. 이름 읽기(`units`의 둘째 값)는 whisper가 영어 이름을 다르게 적는 줄이 있어 합성을 여러 번(`NARRATE_TRIES=14`) 다시 한 끝에 자동 확인을 통과한 것이다(사람이 들은 확인 아님).
- `tips--post-app`: reference `tips`는 에디터의 저장 템플릿(사람이 Save한 문서)이 있어야 `./fishcut new tips`로 시작하고 `render_document.py`로 그린다. 이 기기에는 그 문서가 없어서 같은 화면 틀(`post-app`)을 파일 방식 프로젝트(`scenes.json`)로 그렸다. 틀의 모양은 같지만 렌더 경로가 다르다.
- `motion-graphics--product-stage`: 스타터가 음악과 효과음만 있는 15초 영상이라 나레이션이 없다(`narration: null`, `lines: []`).
- `hey-claude--fullscreen`: 화자별 합성 도구가 아직 없어서(STYLE.md 4절) 화자 하나의 영어 나레이션이다.
- `what-if--fullscreen`, `hey-claude--fullscreen`, `explainer--fullscreen`: 원본 영상은 생성한 그라데이션이라 복셀 출연진이나 3D 무대가 아니다.
- `explainer--fullscreen`(row 15, #411): `./fishcut new explainer --frame fullscreen`으로 시작하고 대본, 나레이션, 정렬 자료(`script/lines.json`, `build/`)는 `explainer--canvas-dark`(화면 틀 canvas-dark와 함께 #2178에서 지운 쌍)의 것을 그대로 썼다(같은 대본 스타일과 언어라 새로 합성하지 않았다). 큐는 fullscreen 시작 파일의 빈 큐이고 `resolve_cues.py`가 `hf/data/timeline.js`를 다시 썼다. BGM은 explainer의 `bgm_018`이다.
- `diagram--manim-dark`: 스타터 Manim 장면(99%를 100번 곱한 3D 곡면)을 그대로 쓰고 영어 라벨만 고쳤다.
- 같은 입력의 두 번 렌더가 바이트까지 같다는 것은 `dev-demo--letterbox`(ffmpeg)와 `explainer--canvas-dark`(HyperFrames, `projects/<쌍>/`를 지우고 이 폴더에서만 복원한 렌더. 이 쌍은 #2178에서 지웠다)로 확인했다(mp4 sha256과 기준 프레임이 모두 같다). 나머지 쌍은 확인하지 않았다.
