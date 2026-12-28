# 저장소 지도

폴더와 엔진이 하는 일의 maintainer 지도다. 폴더 구조나 스크립트 역할이 바뀌면 이 파일을 고친다. 문서의 지도와 주제별 정본은 [문서 지도](document-map.md), 결정의 날짜와 이유는 [결정 로그](decisions.md)에 있다.

## 폴더 지도

편집기(`apps/`, `packages/`, `scripts/proof`)의 구조는 [구조 문서](architecture.md)에 있다. 렌더러와 공용 도구는 공급자(`packages/core/providers/`)다.

| 위치 | 내용 |
|---|---|
| `packages/core/templates/guides/` | 화면 틀과 대본 스타일의 안내: `frames/canvas`의 디자인과 배치 문서, `styles/dev-demo/refs/approved-*`(대본 퓨샷 원고). what-if의 블록 3D 시작 파일은 `packages/core/providers/visual/stage3d/starters/what-if/`에 있다. 화면 틀과 대본 스타일의 정본은 `packages/core/templates/frames/`, `styles/`의 JSON이다 |
| `packages/core/library/` | 라이브러리: 공용 에셋(효과음과 BGM 색인, 로고, 폰트, 제목 카드 배경). 오디오 파일은 저장소에 없다. 오디오 색인(`packages/core/library/audio/index.jsonl`, 공개본에는 없다)이 있으면 `./fishcut library install`이나 `link`로 데이터 폴더의 애드온에 넣고, 없으면 효과음과 BGM을 `audio_index.py build`로 각각 색인한다. 명령은 `packages/core/library/README.md` |
| `packages/core/addons/` | 애드온: 앱에 넣지 않고 데이터 폴더(`~/.fishcut/addons/<id>/<키>/`)에 설치하는 구성 요소(고정 HyperFrames, 공용 소리 묶음)의 자리와 판 규칙. 정본 `addons.json`을 TypeScript와 Python이 함께 읽는다. 자세한 내용은 그 폴더의 `README.md` |
| `apps/server/` | current 데몬. workspace마다 하나이고 workspace 아래 모든 프로젝트를 발견해 연다. 문서와 실행 취소 기록의 주인, 자동 저장, 작업자 프로세스, 내보내기를 맡는다. 게시와 채널 동기화는 `apps/server/src/publishing/`, 음성과 목소리 관리는 `apps/server/src/speech/`에 있다. API와 작업 종류는 [데몬 안내](../apps/server/README.md) |
| `apps/cli/` | current CLI. 데몬에 core 명령을 보내는 얇은 껍질(`bun apps/cli/main.ts`) |
| `apps/web/` | current 편집기 화면(React, FSD 계층). 데몬이 빌드 결과를 연다 |
| `apps/desktop/` | Electron 시작 창과 프로젝트별 편집 창. 같은 데몬의 웹 앱을 사용한다 |
| `apps/auth-relay/` | 인증 중계 서버(Cloudflare Worker, #1121)의 배포하는 껍질: Worker 진입점, `wrangler.toml`, 배포와 운영 스크립트, 배포 설정 시험. Instagram과 TikTok 내장 앱 클라이언트의 코드를 토큰으로 바꾸고 아무것도 저장하지 않는다. 앱(편집기)과 따로 배포한다. 처리 패키지 `@fishcut/auth-relay-handler`를 패키지 이름으로 가져온다. 자세한 내용은 그 폴더의 `README.md` |
| `packages/auth-relay/` | 인증 중계 서버의 요청 처리 패키지(`handle`과 보안 검사, 그 시험). `apps/auth-relay/`가 가져오고 `packages/core/publishing/test/fake-relay.ts`가 시험에서 그대로 띄운다. `packages/core`에 넣지 않은 것은 `packages/core`가 데스크톱 앱에 실리고 데몬 빌드 표식에 들어가기 때문이다. 외부 의존성이 없다. 동작의 정본은 `apps/auth-relay/README.md`이고 이 폴더의 `README.md`는 위치의 이유만 적는다 |
| `packages/core/` | 핵심: `kernel`(편집기를 모르는 값과 규칙, 다른 core 모듈을 import하지 않는 잎), `document`(영상 문서), `kinds`(에셋 종류 클래스), `commands`(명령), `history`(기록), `planner`(그리기와 오디오 계획), `compositor`(계획을 그리는 코드), `protocol`(데몬과 클라이언트의 메시지), `templates`(화면 틀, 대본 스타일, 글자 서식 프리셋), `review`(검토 목록과 검토 루프), `providers`(음성, 3D, 레퍼런스 분석, HyperFrames 컴포지션 공급자), `project`(프로젝트 묶음, 언어판, 제작 단계 판정), `cuts`(녹화한 영상의 잘라 낼 구간 제안), `publishing`(게시: 채널 연결, 키체인 토큰 금고, 검토와 승인, 업로드, 게시 지표, 글 변경 기록). `test/`는 공용 시료. `apps/`를 import하지 않는다 |
| `packages/core/ffmpeg/`, `scripts/ffmpeg/` | 고정 ffmpeg/ffprobe: 정본 `pin.json`(버전, 소스, sha256, configure 옵션), 소스에서 빌드하는 `build.sh`, 릴리스에 대응 소스를 올리는 `release-source.sh`. 자세한 내용은 `packages/core/ffmpeg/README.md` |
| `scripts/check.sh`, `scripts/proof.sh`, `scripts/proof/` | 정적 검사(biome, tsc, 의존 방향, UI 아이콘, 예시 포스터, 단어장)와 Proof 실행기, AC별 검사, 탐침, 화면 자동화, 합성기 측정. 자세한 내용은 `scripts/proof/README.md` |
| `scripts/premerge.sh` | 코드를 바꾼 PR이 머지 전에 거치는 검사(정적, 저장소, 전체 시험, 종단 시험)를 차례로 돌리는 명령 |
| `scripts/readme-demo/` | README 첫 화면과 사이트 홈의 시연을 찍고 만드는 도구와 재료(격리 작업 공간, 촬영, 판정, 합성). 자세한 내용은 그 폴더의 `README.md` |
| `plugins/fishcut-stage-gates/` | 선택 설치하는 Claude Code 훅 플러그인. 음성 합성, 내보내기, 게시 앞에서 `./fishcut stage hook`으로 제작 단계를 확인하고 프로젝트의 `stages.json`을 직접 고치는 것을 막는다. 정본은 `./fishcut stage`(`apps/cli/README.md`)이고 자세한 내용은 그 폴더의 `README.md` |
| `docs/diagrams/` | 구조 그림 원본과 이미지(`fishcut-versionless-architecture`의 `.mmd`, `.excalidraw`, `.png`, `.svg`). `docs/architecture.md` 머리가 가리킨다. 2026-11-24에 루트 `diagrams/`에서 옮겼다(#1714) |
| `fishcut` | 명령줄 진입점(bash 런처). 저장소 도구(`library pack|usage`, `ffmpeg`, `compare`, `continuity`, `pii`, `motion`, `licenses`, `check`, `export-public`)는 `scripts/tools/fishcut_tools.py`로, 나머지(편집 명령과 `hf`, `3d`, `addons`, `library install|link|check`. 앱의 `fishcut`에도 있다)는 `bun apps/cli/main.ts`로 보낸다. 하위 명령은 `./fishcut --help` |
## 엔진 지도

| 일 | `packages/core/providers/visual/hyperframes/python/` |
|---|---|
| 렌더 | 없음. HyperFrames CLI를 `./fishcut export`가 부른다 |
| 오디오 믹스 | `mix_audio.py` |

Manim 도표(`packages/core/providers/visual/manim/`): 장면은 프로젝트 `manim/scene.py`, 계약은 `packages/core/providers/visual/manim/docs/manim-scenes.md`다.

- 화면 전체(`manim-dark`): Manim 공급자(`packages/core/providers/visual/manim.ts`, 데몬 작업 `manim.render`)가 `prerender.py`로 uv 환경에서 고정 커밋의 ManimGL을 창 없이 돌려 `Main`을 영상 하나로 그리고, 그 영상이 화면 트랙에 놓인다. 자막과 소리는 문서가 얹는다
- 장면은 `kit.py`의 `CueScene`(화면 전체, 큐 시각)을 쓰고, `clock.py`(픽셀 좌표, HyperFrames `core.js`와 같은 식)를 쓴다
- 도표는 3D가 기본이고 2D 평면 그래프를 쓰는 범위는 `packages/core/providers/visual/manim/docs/manim-scenes.md`의 "3D"다. 카메라와 이름표는 `kit.py`의 `camera()`, `face()`

목록 카드(`list-card` 틀): `packages/core/providers/visual/hyperframes/python/list_card.py`가 프로젝트의 `script/list.json`을 읽어 `prepare`에서 화면 글자(`hf/data/list.js`)와 큐 식, 효과음을 쓰고, `video`에서 카드, 훅 컷, 엔딩을 `hf/assets/video/main.mp4`로 굽는다. 배치 숫자의 정본(`LAYOUT`)도 이 파일이다. 카드 에셋은 프로젝트의 `assets/cards/`다.

막대 인물(`packages/core/providers/visual/hyperframes/rig/`, 시험): `fullscreen` 틀의 장면 canvas에 `rig.js`, `rig-props.js`로 그린다. 리그 프리셋 조립은 `packages/core/providers/visual/hyperframes/python/stick_preset.py`, 계약과 측정값은 그 폴더의 `README.md`다. 렌더 엔진이 아니라 장면 코드다. 이름으로 고르는 장면 묶음(리그 프리셋 `stick-figure`: 엔진 하나와 주제 폴더 넷)은 `packages/core/providers/visual/hyperframes/rig/presets/`, 조립은 `packages/core/providers/visual/hyperframes/python/stick_preset.py`, current 렌더는 저장소 도구 `scripts/tools/stick-preset.ts`다.

저장소 도구(`scripts/tools/`, `./fishcut`의 `library pack|usage`, `ffmpeg`, `compare`, `continuity`, `pii`, `motion`, `licenses`, `check`, `export-public`과 손으로 부르는 도구):

- `fishcut_tools.py`: 위 하위 명령의 구현. `compare`는 두 렌더의 영상과 오디오가 정확히 같은지 보고, `--psnr-min`이나 `--ssim-min`을 주면 모든 프레임이 그 값을 만족해야 한다. 해상도, fps, 프레임 수와 오디오는 그때도 같아야 하고, `--json`은 판정 없이 재기만 한다. `continuity`는 `.agents/skills/fishcut/references/continuity-ledger.md`, `check`는 `CONTRIBUTING.md`, `export-public`은 `PUBLIC_EXPORT.md`가 쓰는 법을 갖는다. `licenses`는 `THIRD_PARTY_NOTICES.md`를 잠금 파일, 스크립트 머리말, `packages/core/library/`에서 다시 만든다. 시험은 `scripts/tools/tests/`이고 Python 시험 묶음의 의존성 목록 하나가 `scripts/tools/tests/requirements.txt`다
- `audio_index.py`, `audio_clap.py`: 오디오 색인과 검수 보드. `sound_usage.py`, `local_sounds.py`(`local-sounds.json`): 효과음 사용 메모와 이 기기의 소리 색인. `library_pack.py`: 오디오 묶음 만들기(설치, 링크, 검사는 CLI의 `library install|link|check`, `packages/core/addons/audio-pack.ts`)
- `giphy_search.py`: 움짤 후보 검색과 비교 시트, 고른 움짤 받기와 출처 기록
- `pinned_ffmpeg.py`: 직접 부르는 도구가 고정 빌드의 ffmpeg, ffprobe 환경 변수를 못 찾을 때의 안내 문구 한 곳(`giphy_search.py`, `capture_boxes.py`, `pii_scan.py`가 쓴다)
- `pii_scan.py`: 영상과 이미지의 글자를 macOS Vision(`ocr_lines.swift`, 상자 캡처 `capture_boxes.py`)으로 읽어 이메일, 클라우드 저장소 주소, 계정 ID를 찾는다. `./fishcut pii`가 부른다
- `motion_check.py`: 렌더한 컷 하나의 연속 프레임을 고정 ffmpeg의 `msad` 필터로 견줘 떨림, 긴 정지, 튐을 세고 JSON과 한 줄 요약으로 낸다(의존성 없음, 기준값은 파일 맨 위 한 곳). `./fishcut motion`이 부르고 쓰는 법은 `.agents/skills/fishcut/references/visual-production.md`의 「3D 움직임과 접촉 검수」
- `measure_aac_peak.py`: 믹스나 완성본을 AAC(192k)로 다시 인코딩하고 디코딩해 true peak와 LUFS 변화를 JSON으로 낸다. 후보 체인(`--tp`, `--limiter`, `--chain`)도 같은 입력에서 잰다. 쓰는 법은 `.agents/skills/fishcut/references/audio-mix.md`
- `envfile.py`: `.env`에서 키 하나 읽기와 API 키 찾기(`find_key`, `api_key`: 환경변수, 저장소 루트 `.env`, 키체인(서비스 `fishcut`, 데몬과 같은 곳) 순서). 키 목록 정본은 `api-keys.json`이다. `giphy_search.py`가 쓴다. 키를 읽는 새 스크립트도 이것을 쓰고 새 키는 `api-keys.json`에 더한다
- `stick-preset.ts`, `stick-preset.test.ts`: 리그 프리셋 `stick-figure`의 주제를 조립해(`packages/core/providers/visual/hyperframes/python/stick_preset.py`) 기본 HyperFrames 공급자로 렌더하는 도구(`bun scripts/tools/stick-preset.ts <주제> <out.mp4>`)와 시험. 공급자 등록 묶음(`providers/setup.ts`)을 가져가므로 공급자 폴더 밖에 둔다(#1873). biome, tsc(`scripts/tools/tsconfig.json`), 단위 시험(`bun run test`)이 이 파일을 본다. 렌더 시험은 `scripts/proof/heavy/hf-render-smoke.sh`가 돌린다
- `setup-macos.sh`: 새 Mac의 설치. `install_skill.py`: `fishcut` 스킬을 전역 위치에 링크.

공급자 쪽에 둔 도구:

- `packages/core/providers/visual/hyperframes/`: 고정 HyperFrames CLI(`package.json`, `bun.lock`, `runtime.json`)와 list-card 컴포지션 빌드, 리그 프리셋 조립의 Python(`python/`). `voice_fx.py`(나레이션 목소리 효과, 카탈로그는 `packages/core/providers/speech/voice-fx.json`, 쓰는 법은 `.agents/skills/fishcut/references/audio-mix.md`의 "목소리 효과"), `fit_music.py`(음악 길이 맞춤), `safe_area.py`(안전 영역 사각형 계산)도 여기 있다. 폴더 안내는 그 폴더의 `README.md`
- `packages/core/templates/safe-zones.json`: 플랫폼 안전 영역의 숫자와 출처 정보. 숫자가 적힌 유일한 곳이다. `safe_area.py`, list-card 화면 틀, `fishcut hf check`(`packages/core/providers/visual/hyperframes-command.ts`), `style check`의 자막 상자 검사(`packages/core/templates/subtitle-safe-zone.ts`), 휴대폰과 편집기 미리보기의 플랫폼 화면(`packages/core/templates/safe-zones.ts`), 시험 `tap-skit.test.ts`가 읽는다
- `packages/core/library/fonts/`: Pretendard(OFL). 글자 서식 프리셋이 이름으로 고르고, 시작 컴포지션과 내보내기, 3D 글자가 읽는다
- `packages/core/providers/visual/stage3d/`: 3D 무대 에셋(공급자 `blender-eevee`, `blender-unity`와 3D 무대 검사가 부른다). 블록 3D(`blocks.py`로 Blender에서 짓고 기본으로 EEVEE로 렌더. Unity 경로는 `render.sh`가 담당. what-if 세트와 소품은 `props_whatif.py`), 컷을 데이터로 적는 모듈 `kit/`(`cameras/`, `motions/`, `looks/`, `props/`, `stages/`의 폴더 하나가 모듈 하나, CLI의 `3d`가 PATH의 `python3`로 `kit/cli.py`를 부른다. 앱의 `fishcut`에도 있다), CozyClay(`cozyclay/studio.sh`, `cc.py`, `capture.sh`)와 toon3d(`toon3d/render.py`, three.js 장면을 고정 HyperFrames로 캡처. #738. 칠한 그림체와 복셀 출연진을 데이터로 고르는 모듈은 같은 계약의 `toon3d/kit/`. 출연진의 연속성 장면 검사는 `toon3d/continuity.js`, 겹침과 관절 검사는 `toon3d/overlap.js`와 규칙 기본값 `toon3d/overlap.json`, 두 검사가 함께 쓰는 렌더 없는 실행은 `toon3d/scene_runner.js`. 한 영상에만 쓰는 모듈은 컷 파일의 `"modules"`가 가리키는 프로젝트 폴더에 둔다), 3D 도구가 함께 쓰는 남의 데이터 `third_party/`(Quaternius CC0 앉은 동작과 걷기 클립), 연속성 원장 검사 `continuity.py`(`./fishcut continuity`). 컷별 mp4 또는 투명 배경 WebM을 만든다. 순서와 함정은 그 폴더의 `README.md`
