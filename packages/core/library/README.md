# Fishcut 공용 라이브러리

모든 쇼츠 프로젝트가 공유하는 에셋의 정본 위치다. 데몬(`apps/server/src/library.ts`)은 화면 틀과 문서가 id(`sfx_026`, `bgm_009`)로 가리키는 소리를 이 폴더의 색인에서 찾아 준다. 한 프로젝트에서만 쓰는 에셋은 그 프로젝트 폴더에 둔다.

오디오 파일은 Git에 넣지 않고, 같은 비공개 저장소의 Release에서 전달한다. 새 클론과 앱(DMG)은 아래 명령으로 효과음 128개와 BGM 34개(YouTube 오디오 보관함 17곡, 생성 곡 17곡)를 설치할 수 있다. 체크아웃은 `./fishcut library ...`, 앱은 터미널 명령(단어장)으로 `fishcut library ...`를 쓴다. 둘 다 같은 CLI 구현(`packages/core/addons/audio-pack.ts`, #2265)이 bun으로 돌고 Python은 쓰지 않는다. Release에서 내려받을 때만 이 저장소를 읽을 수 있는 계정으로 로그인한 GitHub CLI(`gh auth login`)가 필요하다. 파일은 클론이 아니라 데이터 폴더의 애드온(단어장, `packages/core/addons/README.md`) `~/.fishcut/addons/audio-pack/<tag>-<sha256 앞 12자>/`에 설치하므로, 같은 데이터 폴더를 쓰는 앱(DMG)과 다른 체크아웃도 같은 파일을 찾는다. 색인(`audio/index.jsonl`)과 고정 판(`audio/pack.json`)은 이 폴더에 남는다.

네이티브 도구 설치는 이 비공개 오디오를 자동으로 받지 않는다. 도구와 오디오를 함께 준비하려면 `sh scripts/tools/setup-macos.sh --with-audio`를 명시한다. 아래 오디오 설치 명령과 같은 검사를 사용하며, 기본 도구 설치에는 GitHub 로그인이 필요하지 않다.

```sh
./fishcut library install
./fishcut library check
```

`audio/pack.json`에 고정한 Release와 압축 파일을 받고, 전체 압축 파일과 오디오 파일마다 크기와 SHA-256을 검사한다. 압축 파일은 `pack.json`이 적은 일반 파일만 받고(이름과 크기를 쓰기 전에 대조한다), 링크와 그 밖의 항목이 있으면 설치하지 않는다. 검증을 마친 파일은 애드온 자리 옆의 임시 폴더에서 한 번에 그 자리로 옮긴다. 재실행은 이미 검증된 파일을 재사용한다. 이 클론의 `audio/sfx`, `audio/bgm`에 이미 고정 판과 같은 파일이 있으면(애드온 전의 설치) 내려받지 않고 데이터 폴더로 복사한다. 그 자리에 다른 파일이나 사용자가 연결한 불완전한 폴더가 있으면 그대로 보존하고 중단한다. `check`는 네트워크 요청 없이 데몬이 찾는 순서(애드온, 그다음 이 클론)로 손상과 누락을 확인한다. 세 명령 모두 `--data-dir <폴더>`로 다른 데이터 폴더를 고르고(기본 `$FISHCUT_DATA_DIR` 또는 `~/.fishcut`) 데몬을 띄우지 않는다. `fishcut addons install audio-pack`은 `library install`과 같다.

지금은 `pack.json`이 고정한 Release `assets-audio-v6`이 비공개 저장소에 없어(#1668) 내려받기가 "release not found"로 실패한다. 그 답은 원인과 함께 내려받기 없이 넣는 두 길을 알린다: 파일이 든 폴더를 `library link <폴더>`로 연결하거나, 압축 파일 사본을 `library install --archive <파일>`로 설치한다.

이미 받은 파일이 든 폴더(풀어 둔 묶음, 다른 클론의 오디오 폴더)는 연결할 수 있다. 데이터 폴더의 애드온 자리에 그 폴더의 `sfx/`, `bgm/`(, `src/`)로 가는 링크를 만들고, 앱과 모든 체크아웃이 그 링크로 읽는다. 이미 설치한 묶음이 있으면 바꾸지 않는다. `pack.json`이 없는 공개본의 체크아웃에서는 예전처럼 이 클론의 `audio/`에 링크를 건다. 앱의 프로그램 폴더(서명된 앱)에는 링크를 걸지 않고 거절한다:

```sh
./fishcut library link <sfx/와 bgm/이 든 오디오 폴더>
```

애드온 전의 설치(이 클론의 `audio/sfx`, `audio/bgm` 링크와 `audio/.packs/`)도 데몬이 계속 읽지만 애드온이 먼저다. 옮기려면 `./fishcut library install`(검증된 파일 복사) 또는 `./fishcut library link <그 링크가 가리키던 폴더>`를 실행하고, 그 뒤 클론의 링크와 `.packs/`는 지워도 된다. 남겨 두면 빌드 스탬프가 그 파일을 세어 같은 커밋의 앱과 다른 빌드로 보인다(`apps/desktop/README.md`의 `build.json`). 음원을 고치는 관리자 도구(`audio_index.py`, `audio_clap.py`)는 이 클론의 `audio/` 아래 실제 파일에서 동작하므로, 그 작업에는 파일을 클론에 둔다.

오프라인 환경에서는 이 저장소의 [Release](https://github.com/NomaDamas/fishcut-dev/releases/tag/assets-audio-v6)에서 `shorts-assets-audio-v6.tar.gz`를 먼저 받은 뒤 `./fishcut library install --archive <받은 파일>`로 같은 검사를 거쳐 설치할 수 있다. 색인과 묶음 버전이 다르면 설치하지 않는다. 음성, 계정 정보, 원본 `src/`와 프로젝트별 자료는 이 묶음에 들어 있지 않다. 기존 색인의 `license` 표기를 그대로 유지하며, `unknown` 항목은 출처가 확인된 것으로 바꾸지 않는다. 비공개 전달은 영상 게시나 외부 재배포 권리의 확인을 대신하지 않는다.

공개 export에는 비공개 묶음과 색인이 없다(로컬 효과음 키트도 없다). 그 경우에는 이용 조건을 확인한 효과음 폴더와 BGM 폴더를 각각 색인한다. 원본은 그대로 두고 `audio/` 아래에 사본을 만든다:

```sh
uv run scripts/tools/audio_index.py build --kind sfx --src <효과음 폴더> --lib packages/core/library
uv run scripts/tools/audio_index.py build --kind bgm --src <BGM 폴더> --lib packages/core/library
```

관리자는 체크아웃에서 `./fishcut library pack <빈 출력 폴더> --source <sfx/와 bgm/이 든 폴더> --tag <새 Release 태그>`로 색인에 있는 파일만 묶을 수 있다(저장소 도구 `scripts/tools/library_pack.py`. 앱에는 없다). `pack.json`이 적는 `schema`와 `repository`는 설치 쪽과 같은 데이터 파일 `packages/core/addons/addons.json`에서 읽는다. 결과의 `pack.json`을 이 저장소의 `packages/core/library/audio/pack.json`(공개본에는 없다)으로 검토해 반영하고, 같은 이름의 압축 파일을 해당 비공개 Release에 첨부한다. 새 버전은 새 태그로 만들며 기존 Release 파일을 덮어쓰지 않는다.

## 구조

```text
packages/core/library/
    index.ts               # 이 폴더의 경로(LIBRARY_DIR, LIBRARY_FONTS, LIBRARY_AUDIO)를 내보내는 core 모듈
    audio-sources.ts       # sources.json을 읽는 모듈 (브라우저에서도 읽는다)
    starter-sounds.ts      # starter.json을 검사해 읽는 모듈 (STARTER_SOUNDS, readStarterSounds)
    audio/
        index.jsonl        # 오디오 메타데이터 정본 (한 줄 = 한 파일)
        pack.json          # 비공개 Release 버전, 압축 파일과 각 오디오의 크기/SHA-256
        sources.json       # 무료 소리 받는 곳 목록 (#1224)
        starter.json       # 기본 소리 묶음의 고정 목록: 검색 출처, id, sha256, 라이선스, 제목/작가/주소 (#1225)
        .packs/            # 애드온 전에 이 클론에서 받은 검증된 오디오 (Git 무시, 지금은 데이터 폴더의 audio-pack 애드온)
        board.html         # 듣고 검수하는 보드
        sfx/               # 효과음 정규화 사본 `nnn_이름.wav` (검수 후 sfx/<용도>/로 이동)
        bgm/               # BGM 번호 사본 `nnn_제목.mp3` (재인코딩 없음, build 때 비우고 다시 만든다)
        src/bgm/           # BGM 원본 보관 (원래 파일명). build 입력
        waves/             # 파형 이미지 `<id>.png`
    logos/                 # 공식 로고 `<key>.svg|png` + 출처 source.json
    fonts/                 # Pretendard (자막, 숫자 렌더용)
    animations/
        title-cards/       # letterbox 제목 카드 배경. <이름>/scene.py(만드는 코드)와 <이름>.mp4
```

## 효과음

- 원본: 저장소 밖의 효과음 묶음 폴더(`효과음_120가지`). `build --src`로 읽기만 하고 수정, 이동하지 않는다
- 사본: 48kHz 스테레오 wav, 앞 무음 제거. 같은 소리 원본은 하나만 번호를 받고 나머지는 `dup_srcs`에 기록
- 번호: 원본 `001_`~`120_` 체계를 먼저, `1.`~`20.` 체계를 이어서 `001`부터 순서대로 부여
- 효과음은 균등하게 쓰지 않는다. `tier`가 `core`(자주 씀)인 것을 먼저 고르고, `situational`(필요할 때만)은 해당 이벤트가 있을 때만, `never`는 쓰지 않는다
- 검수 결과를 라이브러리에 반영하는 것은 아래 `merge`가 한다. 반영한 뒤 `index.jsonl`을 커밋한다
- 영상 이벤트에 맞추는 기준점은 `impact`(가장 센 지점, 초)다
- `sfx_128` Cinematic trailer riser는 Mixkit 효과음 790이고 what-if 스타일의 오프닝 라이저 기본값이다(#845, `packages/core/providers/visual/stage3d/starters/what-if/script/sfx.json`). 사용자가 공식 다운로드의 앞 0.08초를 자르고 10ms 페이드인한 파일이 원본이고(#890), 라이브러리 사본은 다른 효과음과 같은 48kHz 스테레오 wav다. 그 원본 해시는 `memo`에 있다. 원래 묶음 v5까지는 Mixkit 미리듣기 파일 2.575초였다. 남은 조용한 앞부분은 파일에서 더 자르지 않는다(`keep_start: true`). 영상 맨 앞에서 건너뛸 길이는 프로젝트의 `skip`이고 근거는 이 소리의 `usage`다
- 효과음마다 사람과 에이전트가 함께 쓰는 사용 메모(`usage`)가 있다. 언제 어떻게 쓰면 좋은지 한 문장과, 파일 몇 초부터 쓰면 좋은지(`start`)를 남긴다. 효과음을 고르기 전에 읽는다(`./fishcut library usage show`, `./fishcut library`의 `usage`). `tier`와 검수 판정은 그대로 사람 전용이고, `usage`는 그와 별개다
  - 쓰기: `./fishcut library usage add|edit|remove`로 쓴다. 편집기 화면에는 메모 편집이 아직 없다. 규칙의 정본은 `scripts/tools/sound_usage.py`다
  - 누가 썼는지: 줄마다 `by`(`person`, `agent`)와 `at`이 남는다. CLI는 언제나 `agent`로 쓴다. 사람이 대화로 정한 것을 에이전트가 옮길 때는 그 말 그대로를 `--said`로 남긴다. `said` 없는 `agent` 줄은 AI의 추측이다
  - 에이전트는 `agent` 줄만 고치고 지운다. `person` 줄은 사람이 쓴 메모이고 CLI는 고치지 않는다
  - 로컬 효과음(아래 절)도 같다. 메모는 그 소리의 `manifest.jsonl` 줄에 남고 공용 색인에는 들어가지 않는다
  - 목록이 아닌 `usage`는 메모 없음으로 읽고, 그 줄에 쓰기를 거절해 적힌 말을 잃지 않는다(#2681)
  - 메모만으로는 렌더가 바뀌지 않는다. 믹서는 `usage`를 읽지 않는다. 프로젝트에서 늦게 시작하려면 편집기에서 그 조각의 앞을 다듬는다
  - 메모를 고치면 `index.jsonl`만 바뀐다. 커밋해야 다른 체크아웃도 같은 메모를 본다. 오디오 묶음의 새 태그는 필요 없다(`pack.json`은 id, 경로, 라이선스, 파일 해시만 대조한다)
- `mixkit_sfx_free`: Mixkit Sound Effects Free License. 상업, 비상업 영상에 무료이고 출처 표기가 필요 없다. 소리만 따로 재배포하거나(스톡, 도구나 템플릿에 담아, 원본 파일과 함께) 권리 관리 서비스(Content ID 등)에 등록할 수 없다(2026-11-05 확인). 그래서 공개본과 공개 템플릿에는 파일이 들어가지 않고, 시작 파일은 라이브러리 id만 가리킨다
- 효과음 하나를 더할 때는 `add --kind sfx`를 쓴다. 원본은 `audio/src/sfx/`에 남으므로, 묶음 폴더에서 효과음을 다시 `build`할 때는 `--src <효과음 묶음 폴더> packages/core/library/audio/src/sfx`로 함께 준다. 빼면 더한 효과음이 색인에서 빠진다

## 로컬 효과음 (재배포할 수 없는 소리)

영상에 넣어 게시할 수는 있지만 도구, 템플릿, 소리 묶음으로 재배포할 수 없는 효과음은 공용 색인(`audio/index.jsonl`), `pack.json`, 비공개 Release 묶음, 공개 export에 넣지 않는다. 이 컴퓨터의 키트 폴더에 두고 그 `manifest.jsonl`로 색인한다. 체크아웃과 worktree가 모두 같은 키트를 쓴다(#887).

- 위치: 기본 `~/.fishcut/library/sfx-local/manifest.jsonl`. `FISHCUT_HOME`이 있으면 그 폴더의 `library` 아래 `sfx-local/`, `FISHCUT_LOCAL_SOUNDS`에 파일 경로를 주면 그 파일, 빈 값이면 끈다. 이름과 기본값은 `scripts/tools/local-sounds.json`이 정본이고 `local_sounds.py`가 읽는다
- 파일이 없으면 아무것도 달라지지 않는다. 공개본 사용자는 새로 준비할 것이 없다
- 줄 하나의 필수 칸은 `id`, `path`(매니페스트 폴더 기준 상대 경로), `sha256`이다. `kind`는 `sfx`로 취급하고 `impact`, `lufs`, `duration`, `tier`, `use_for`, `memo`, `reviewed`는 공용 색인의 같은 이름과 뜻이 같다
- 공용 `sfx_NNN`과 겹치는 id는 오류다. 로컬 소리가 공용 소리를 가리지 못한다
- 읽는 곳은 사용 메모(`./fishcut library usage`, `sound_usage.py`), 효과음 맞춤(`reference sfx`, `localKitSource`: 매니페스트의 sha256이 맞는 파일을 읽기만 하고 키트 밖으로 복사하지 않는다, #1429), `capcut link`(`packages/core/capcut/draft-sounds.ts`가 `sha256`과 `source_sha256`으로 초안의 소리가 이 키트의 어느 항목인지 알아보고 프로젝트의 소리 기록에 남긴다, #1533)다. `library check/pack/install/link`, `audio_index.py`(build, add, merge, board), `audio_clap.py`와 BGM을 읽는 곳은 공용 색인만 본다
- 문서는 공용 색인의 소리만 id로 가리킨다. 로컬 소리를 영상에 쓰려면 그 파일을 프로젝트로 가져온다. 예외는 기록이다: 초안 연결의 소리 기록(`draft_links`)은 로컬 소리의 id(`mix_2903`)를 출처 기록으로 적는다. 가리키는 것이 아니라 어디서 왔는지의 사실이라 키트가 없는 컴퓨터에서도 읽힌다

## BGM

- 출처: `bgm_001`~`bgm_017`은 YouTube 오디오 보관함 별표 목록. 받은 파일은 `audio/src/bgm/`에 원래 이름으로 복사해 보존한다(다운로드 폴더는 수명이 짧다)
- 생성 곡: `bgm_018`~`bgm_025`는 메인테이너의 Mac에서 로컬 Stable Audio 3 Medium(MLX)으로 만든 무보컬 곡이다. 파일 이름은 `제목 - Stable Audio 3.mp3`, `license`는 `stable_audio_3_community`, 프롬프트와 seed는 `memo`에 있다. 영어 REA 편의 후보 10곡 가운데 사용자가 고른 8곡이다(2026-10-21 결정)
- 긴 생성 곡: `bgm_026`~`bgm_033`은 2026-10-22의 120초 후보 15곡 중 사용자가 선호한 8곡이다. 사용자 판정과 원본 해시(저장소 밖 연구 기록)에 선호 8곡과 제외 7곡을 기록했다. 같은 로컬 모델의 원본 WAV를 보존하고, 약 -18 LUFS로 청취한 48kHz WAV에서 320kbps MP3를 만들었다. 프롬프트, seed와 입력/출력 해시를 보존하며 `bpm`은 측정값, `requested_bpm`은 생성 요청값이다. CS 설명 영상에 쓸 후보로 `situational`에 두며, 특정 영상의 BGM이나 전체 영상의 기본값은 바꾸지 않는다.
- `bgm_034` Marimba Office는 what-if AutoRAG 편(2026-11-05)에서 고른 생성 곡(`gen_01`)이고 what-if 스타일의 기본 곡이다(`packages/core/templates/styles/what-if.json`의 기본 소리, #845). 같은 로컬 모델의 96초 원본 WAV에서 320kbps MP3를 만들었다. 프롬프트, seed와 원본 해시는 `memo`에 있다. 약 4.25초(2마디)마다 짧은 쉼이 있고 54.0~55.5초에 1.5초 쉼이 있어 스타일은 1.3초부터 깐다
- `stable_audio_3_community`: Stability AI Community License. 사용 주체와 관계사의 연 매출이 미화 100만 달러 미만이면 상업 이용이 무료이고, 상업 이용 전에 Stability AI에 등록해야 한다. 게시 전 확인 기록은 저장소 밖 연구 기록에 있다. `bgm_034`를 포함해 이 저장소는 2026-11-05 기준 등록 여부를 확인하지 않았다
- 새 곡은 `add`로 넣는다. 기존 id를 그대로 두고 다음 번호를 붙이며, 원본은 `audio/src/bgm/`에 복사한다. 연결한 폴더에서도 쓸 수 있다. `build`도 이제 색인에 있던 곡의 id를 유지하고 새 곡에만 다음 번호를 준다(예전에는 제목 순으로 다시 매겨 `bgm_009` 같은 id가 다른 곡을 가리킬 수 있었다)
- id는 `bgm_001` 형식, 효과음은 `sfx_001` 형식이다
- 곡마다 음량이 최대 13dB 다르다(-10.4에서 -23.6 LUFS). 믹스할 때 고정 볼륨 대신 `lufs` 값으로 맞춘다
- 인트로가 조용한 곡이 있다. `suggested_start`(곡이 최대 음량의 절반에 처음 닿는 초)부터 깔면 30초 쇼츠에서 조용한 구간을 건너뛴다
- `energy`는 초당 상대 음량(0에서 1) 곡선이다. 반전 지점에 곡의 고조 구간을 맞출 때 쓴다
- `license`는 `youtube_audio_library`로 기록한다. 저작자 표시가 필요한 곡(예: Kevin MacLeod 곡)은 보관함에서 표시 요구 여부를 확인한다
- CLAP 분위기 태그는 `bgm_001`~`bgm_017`에서 거의 전부 "코믹"으로 나와 구분력이 없다. 분위기(`use_for`)는 검수로 정한다

## 제목 카드 배경

- `animations/title-cards/desert/desert.mp4`: letterbox 제목 카드의 밤 사막 배경(1080x900, 4초). 밤 사막, 블록 낙타, 0.6초에 한 번 빛나는 별. letterbox는 흰 카드로 고정했으므로 이 배경은 다른 형식이나 한 편에서 따로 고를 때 쓴다
- 만드는 법은 `scene.py` 머리말이다. 공용 3D 도구(`packages/core/providers/visual/stage3d/README.md`)로 Blender에서 짓고 Unity로 렌더한다. 영상은 작고(약 0.25MB) Blender와 Unity가 없는 클론에서도 쓰도록 이 파일만 Git에 넣는다(`.gitignore`의 예외)

## 명령

저장소 루트에서 실행한다. 오디오 스크립트는 `scripts/tools/`에 있다.

```sh
# 효과음 사용 메모 (에이전트로 기록)
./fishcut library usage show [<id>...] [--json]
./fishcut library usage add <id> --note "<언제, 왜>" [--start 0.4-0.5] [--said "<사람이 한 말 그대로>"]
./fishcut library usage edit <id> --entry <번호> [--note "<글>"] [--start 0.45 | --no-start]
./fishcut library usage remove <id> --entry <번호>
# 전처리 (검수 결과는 유지하고 다시 계산)
uv run scripts/tools/audio_index.py build --kind sfx --src <효과음 묶음 폴더> packages/core/library/audio/src/sfx --lib packages/core/library  # add로 더한 효과음 포함
uv run scripts/tools/audio_index.py build --kind bgm --src packages/core/library/audio/src/bgm --lib packages/core/library  # 전체 다시 계산, 기존 id 유지
# 새 곡 더하기 (기존 id와 파일은 그대로, 연결한 폴더에서도 동작)
uv run scripts/tools/audio_index.py add --kind bgm --src "<제목> - <만든 곳>.mp3" --lib packages/core/library --license <키> --memo "<출처, 프롬프트>"
# 효과음 하나 더하기 (라이저처럼 조용한 앞부분이 소리의 일부면 --keep-start)
uv run scripts/tools/audio_index.py add --kind sfx --src "<이름>.wav" --lib packages/core/library --license <키> --memo "<출처>" [--keep-start]
# 효과음 하나의 소리만 바꾸기 (id, 경로, 검수, 사용 메모는 유지. 연결한 폴더는 거절한다. 뒤에 새 태그로 library pack)
uv run scripts/tools/audio_index.py replace --id <sfx id> --src "<새 파일>" --lib packages/core/library [--memo "<출처>"]
# 소리 기반 태그 (CLAP)
uv run scripts/tools/audio_clap.py --lib packages/core/library
# 검수 보드 재생성
uv run scripts/tools/audio_index.py board --lib packages/core/library
# 보드에서 저장한 review.json 반영 (tier, use_for 확정 후 sfx/<용도>/로 이동)
uv run scripts/tools/audio_index.py merge --lib packages/core/library --review <보드에서 저장한 review.json>
# merge 뒤 바뀐 index.jsonl은 바로 커밋한다. 파일이 옮겨져서 커밋 전 목록은 다른 체크아웃에서 옛 경로를 가리킨다
```

## index 필드

| 필드                                      | 뜻                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`, `path`                      | 번호, 원래 이름, 라이브러리 사본 경로                                                                                                       |
| `src`, `dup_srcs`                         | 원본 위치(`--src` 폴더 이름부터의 상대 경로), 같은 소리의 다른 원본                                                                         |
| `duration`, `onset`, `impact`, `tail`     | 길이, 소리 시작, 가장 센 지점, 임팩트 후 꼬리 (초)                                                                                          |
| `lufs`, `peak_db`, `brightness_hz`, `bpm` | 라우드니스, 피크, 음색 밝기, 템포(6초 이상만)                                                                                               |
| `use_for_auto`                            | 파일명 키워드로 추정한 용도                                                                                                                 |
| `clap_tags`, `clap_use_for`               | CLAP이 소리로 추정한 묘사와 용도 (용도 정확도는 낮음)                                                                                       |
| `tier`, `use_for`, `memo`, `reviewed`     | 사람 검수 결과 (정본)                                                                                                                       |
| `keep_start`                              | 효과음: 앞 무음을 자르지 않음. 다시 `build`해도 유지                                                                                        |
| `usage`                                   | 사용 메모 목록. 줄마다 `note`, 선택 `start`(파일에서 쓸 초 `[부터, 까지]`), `by`(`person`, `agent`), `at`, 선택 `said`(사람이 한 말 그대로) |

## 무료 소리, 사진, 영상 받는 곳(#1224, #1258)

`sources.json`이 무료 소리, 사진, 영상을 구하는 곳의 목록이다(이름, 공식 링크, 담는 것 `media`(`audio`, `image`, `video`), 한 줄 조건, 검색 출처는 `provider`, `key_required`, `key_signup_url`, `key_name`). 소리 쪽은 `audioSourcesOf`, 사진과 영상 쪽은 `visualSourcesOf`가 고른다. 조건은 공식 약관 페이지에서 확인한 것만 적고 확인하지 못한 것은 「조건은 사이트에서 확인」이라 쓴다. 오디오 도구의 「받는 곳」과 설정 화면의 「무료 소리」가 이 파일을 읽는다(`apps/web/README.md`). 파일을 바꿀 때는 `audio-sources.test.ts`가 항목의 빈 칸, https 링크, 담는 것, 키 이름을 검사한다. 받는 파일의 라이선스는 이 목록이 아니라 허용 라이선스 표(`packages/core/document/source-record.ts`의 `ALLOWED_LICENSES`)가 정한다.

`font-sources.json`이 온라인 글꼴(단어장)의 목록이다: 기존 워터마크 도구의 눈누 49종과 Google Fonts 52종. 항목마다 이름, 글꼴 이름(`family`), 공급자, 분류, 인기 순위(2026-08-11에 잰 값), 굵기, 공식 페이지, 한 줄 조건이 있고 눈누는 글꼴 파일 주소 하나(`file`)가 더 있다. 눈누 항목의 굵기는 그 파일의 OS/2 `usWeightClass`를 100 단위로 반올림한 값이고, Google Fonts의 굵기는 공식 메타데이터의 굵기 목록이다. Google Fonts의 조건은 그 글꼴의 라이선스(google/fonts 저장소의 `ofl/`, `apache/` 폴더), 눈누의 조건은 글꼴 페이지 「라이선스 요약표」의 영상 칸이다(49종 모두 사용 가능, 2026-11-15 확인). 글자 속성의 글꼴 목록, CLI `fonts`, 데몬의 `fonts/import`가 `@fishcut/core/library/font-sources`로 읽고, 데몬은 받을 주소를 이 목록에서만 정한다. 파일을 바꿀 때는 `font-sources.test.ts`가 수, 빈 칸, https 링크, 굵기, 호스트를 검사한다.

## 기본 소리 묶음(#1225)

`audio/starter.json`은 새 기기가 한 번 받을 수 있는 CC0 효과음과 음악의 고정 목록이다(단어장 「기본 소리 묶음」). 저장소와 앱에는 소리 파일이 없고, 항목마다 검색 출처(`openverse`), 그 id(`source_id`), 사이트(`via`), `sha256`, 크기, 길이, 라이선스(`CC0-1.0`만), 제목, 작가, 원본 페이지만 적는다. 데몬 작업 `library.install_starter`가 항목을 검색 출처에서 다시 읽고 sha256이 같은 파일만 데이터 폴더의 내 라이브러리(`<data>/library/audio/`, 이 폴더와 같은 색인 모양)에 둔다(`apps/server/README.md`의 「기본 소리 묶음」). 오디오 도구가 처음 한 번 묻고, 빈 라이브러리 목록에서 나중에 받을 수 있다(`apps/web/README.md`).

화면 틀이 적은 소리(`bgm_009`, `sfx_026` 같은 id)의 파일이 없는 기기에서는 `default_for`를 적은 항목이 대신한다: `bgm`은 배경 음악, `card_sfx`는 제목 카드의 효과음이다(단어장 「기본 소리」, #2812). 자리마다 한 항목만 적고, 다른 소리로 바꾸려면 그 칸을 그 소리의 줄로 옮긴다. 음악은 영상 끝까지 되풀이되므로 처음과 끝이 이어지는 곡을 고른다. 지금의 두 소리는 사람이 들어 보고 정한 것이 아니다(`docs/decisions.md`의 2026-12-24 「잠정」).

- 항목은 Openverse의 CC0 결과 중 Freesound에서 오지 않은 것(지금은 `wikimedia_audio`)만 둔다. Commons에 다시 올린 Freesound 소리(제목이 Freesound 번호로 시작하거나 Commons 출처 칸이 freesound.org인 것)도 넣지 않는다(`packages/core/providers/README.md`의 Freesound 규칙).
- 무엇을 넣을지는 취향 판단이라 사람이 고른다. 항목을 빼려면 그 줄을 지운다. 새 항목은 실제 파일의 sha256과 크기를 적는다. `starter-sounds.ts`가 id 모양(`starter_<sfx|bgm>_<이름>`), 라이선스, `via`, sha256 모양, `default_for`의 짝과 겹침을 검사하고 `apps/server/test/starter-sounds.test.ts`가 저장소 목록을 읽는다.
