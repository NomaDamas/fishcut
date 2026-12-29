# 편집기 구조 (RFC)

- 상태: 결정됨(2026-11-08). 구현은 상위 이슈 #873과 그 하위 이슈(#955, #958, #959, #960, #962, #966, #969, #971, #972, #975, #976, #980, #981, #984, #985)로 했고 모두 닫혔다.
- 이 문서는 편집기를 새로 지으며 무엇을 왜 정했는지와 그 구조를 설명한다. 날짜와 이유는 [결정 로그](decisions/2026-11.md)의 2026-11-08 절에 있다. 지금 따를 모듈 규칙은 각 폴더의 `README.md`가 정본이고 여기서는 다시 쓰지 않는다. 저장소 작업 방식은 [`AGENTS.md`](../AGENTS.md)와 [`CONTRIBUTING.md`](../CONTRIBUTING.md)를 따른다.
- 이 문서가 단일 편집기 RFC(2026-11-06)를 대체한다.
- 구조 그림(Mermaid 원본 [`fishcut-versionless-architecture.mmd`](diagrams/fishcut-versionless-architecture.mmd), 이미지 [`.png`](diagrams/fishcut-versionless-architecture.png), Excalidraw 원본 `.excalidraw`)은 `docs/diagrams/`에 둔다.

## 1. 왜 새로 짓는가

단일 편집기 RFC는 옛 편집기 화면(canonical 문서 편집기)을 제자리에서 키워 post, hf, short를 흡수하려 했다. 2026-11-08에는 사람이 CapCut처럼 쓰는 편집기에 AI를 붙이는 방향을 택했다. 기능을 더할 때마다 큰 공사를 하지 않으려면 모듈 경계가 처음부터 있어야 한다. 옛 편집기의 문서 모델, 저장과 승인 경계, 엔진별 렌더 경로는 이 기준과 맞지 않아서 편집기를 새로 지었다.

## 2. 결정 요약

| 주제 | 결정 |
|---|---|
| 제품 | 숏폼 제작을 위한 오픈소스 에이전트 하네스. CLI, 도메인 지식, 공급자, 게시가 먼저이며 사람은 선택적으로 CapCut 호환 편집기를 쓴다. 편집기와 에이전트는 같은 명령과 기록을 사용한다([결정 로그](decisions/2026-11.md) 2026-11-26) |
| 영상 문서 | 문서 하나. CapCut 초안 구조(문서 -> 트랙 -> 조각 -> 에셋). 시간은 정수 마이크로초, 위치는 -10..10, 레이어는 정수이고 겹치면 거절, 프로젝트 UUID, 조각 시각에 추정/실측 표시. CapCut 초안을 잃지 않고 담는다: 코어가 모델로 갖지 않는 CapCut 값은 층마다 `capcut` 칸에 그대로, Fishcut 고유 정보는 초안 쪽 `fishcut` 이름공간에 둔다(#1298, [document](../packages/core/document/README.md)의 "CapCut 초안과의 대응"). CapCut 복합 조각은 평탄화하지 않고 중첩 타임라인(에셋 종류 `compound`의 `timeline`)으로 담아 왕복하고, planner가 안쪽 타임라인을 바깥 조각 아래에 그린다(#1368, 같은 README의 "복합 조각"). 옛 형식 변환기는 두지 않는다 |
| 에셋 종류 | 종류마다 클래스 하나를 레지스트리에 등록한다(열린-닫힌). 검사기와 명령 층은 종류를 더해도 바뀌지 않는다 |
| 편집 | 문서를 바꾸는 길은 명령 하나(`{type, params}`)다. 화면과 CLI가 같은 명령을 보내고, 결과로 바뀐 노드 id를 돌려받는다. AI 묶음은 계획 단계 없이 원자적으로 검사해 바로 적용하고 `--dry-run`을 둔다 |
| 기록 | 실행 취소 기록 하나를 사람, AI, 시스템이 같이 쓴다. CapCut식 스냅샷, 끌기 하나 = 한 칸, AI 한 턴 = 한 칸, amend, 중첩 트랜잭션, 늦게 끝난 작업 결과는 지난 스냅샷에 써 넣는다. 작업 공간에 속한 프로젝트와 CapCut 초안 프로젝트는 아래 6절에 따라 기록을 저장한다 |
| 저장, 승인 | 편집 내용은 자동 저장한다. 대본, 초안과 게시물의 제작 승인은 별도로 기록한다([프로젝트 계약](../packages/core/project/README.md), [게시 계약](../packages/core/publishing/README.md)) |
| planner | 문서를 프레임별 그리기 계획, 오디오 계획, 미리 읽기 목록으로 옮긴다. 키프레임, 효과, 글자 배치(HarfBuzz WASM)를 여기서 계산하고 미리보기와 내보내기가 같은 계획을 쓴다 |
| 합성기 | 하나. 브라우저(Electron Chromium의 WebCodecs + Canvas2D)를 측정으로 골랐다. 알파는 VP9 알파 WebM, 미리보기 = 내보내기 허용치는 PSNR 30dB |
| 데몬 | 작업 공간마다 하나(`apps/server`). CLI는 Unix 소켓(0600)으로, 화면은 기본 `127.0.0.1` 포트로 같은 문서를 편집한다. `FISHCUT_PUBLIC_URL`과 Tailscale Serve를 설정하면 휴대폰에서도 같은 데몬에 접속한다. 여러 프로젝트를 함께 열고 무거운 작업은 별도 프로세스에서 실행한다. Docker는 쓰지 않는다 |
| 공급자 | 능력은 인터페이스, 공급자는 클래스, 모델은 데이터. 공급자 선택은 사용자 몫이다 |
| Python | 영상 문서를 읽지 않는다. 파일을 받아 파일을 돌려주는 공급자 구현이고 모델에 묶인 부분(mlx-audio TTS와 whisper, bpy, manimlib, CLAP)만 남는다. 예외는 곡 인식의 `shazamio` shim(임시, 2026-11-10 결정. ShazamKit 공급자가 들어오면 끝난다)과 원곡의 구간 찾기(파일만 주고받는 신호 처리, #1428) |
| 템플릿 | 데이터 3단계: 화면 틀(시간 없는 배치), 대본 스타일(내용 규칙), 글자 서식 프리셋(모양)(9절) |
| 화면 기술 | React + Electron + bun. 폴더는 `apps/{web,desktop,cli,server}` + `packages/core`, `apps/web`은 FSD 계층 |

열린 영상 문서와 편집 기록은 데몬이 소유한다(#1481). 제작 단계의 상태 파일 `stages.json`은 CLI가 관리한다([프로젝트 안내](../packages/core/project/README.md)). `capcut import --out`과 `capcut render`는 아직 어느 데몬도 열 수 없는 새 폴더에 프로젝트를 만든 뒤 데몬에 연다(render는 닫은 뒤 지운다). 초안 프로젝트의 `document.json`, `link.json`, 저장한 기록, 편집 잠금(`edit.lock`), 백업(`backups/`)은 데몬만 쓰고 지운다(`POST /api/capcut/draft-project`, 기록에 들어가지 않는 표지 쓰기는 `POST /api/capcut/draft-cover`(#1516), `apps/server/README.md`).

## 3. 모듈 지도

```mermaid
flowchart TB
    person[사람] --> web[Web 편집기<br/>apps/web]
    agent[AI 에이전트] --> cli[CLI<br/>apps/cli]
    person --> desktop[Desktop 창<br/>apps/desktop]

    web --> daemon[작업 공간마다 하나의 데몬<br/>apps/server]
    desktop --> daemon
    cli --> daemon
    daemon --> pi[Pi AgentSession · 프로젝트 대화]
    pi --> model[Pi ModelRuntime · 모델과 인증]
    pi -->|Fishcut 편집 명령| history

    daemon --> document[(영상 문서<br/>project/document.json)]
    daemon --> history[(실행 취소 기록)]
    daemon --> planner[Planner<br/>packages/core/planner]
    templates[(템플릿 JSON)] --> planner
    planner --> compositor[합성기<br/>Electron Chromium]
    compositor --> rendered[미리보기와 MP4 내보내기]

    daemon --> providers[공급자<br/>음성 · HyperFrames · Manim · 3D]
    providers --> writeback[작업 결과 writeBack]
    writeback --> document
    daemon --> publishing[게시 연결과 지표]
```

- import 방향은 위에서 아래다. `packages/core`는 `apps/`를 import하지 않는다. `apps/web`은 FSD 계층(app > pages > widgets > features > entities > shared)에서 아래 계층만 import한다. `bash scripts/check.sh`의 의존 방향 검사가 어기면 실패한다. 같은 검사가 앱은 다른 앱을 import하지 않고(빌드 도구와 설치 폴더 `apps/desktop/electron/`만 예외), 제품 코드는 `scripts/`를 import하지 않고, 웹이 값으로 import하는 core 모듈은 `node:`를 import하지 않게 지키고, 커널(`packages/core/kernel`)은 다른 core 모듈을 import하지 않게 지킨다. core 안에서는 공급자와 게시의 편집기 의존, 공급자 레지스트리의 import, 문서와 CapCut 사이, 템플릿과 명령 사이의 방향도 검사한다. core의 최상위 모듈 사이에는 런타임 순환이 없어야 한다. `providers/cost.ts`가 `speech/readings.ts`를 가져오는 한 줄은 그 파일이 다른 것을 가져오지 않는 잎이라 둔다(#1872). 규칙과 예외는 [Proof 안내](../scripts/proof/README.md)의 의존 방향 표에 있다.
- 편집 규칙은 `packages/core`에만 있다. CLI, 화면, 데몬은 규칙을 갖지 않고 명령을 나르고 결과를 보인다.
- 모듈별 정본: [kernel](../packages/core/kernel/README.md), [document](../packages/core/document/README.md), [commands](../packages/core/commands/README.md), [history](../packages/core/history/README.md), [planner](../packages/core/planner/README.md), [providers](../packages/core/providers/README.md), [project](../packages/core/project/README.md), [cuts](../packages/core/cuts/README.md), [server](../apps/server/README.md), [cli](../apps/cli/README.md), [web](../apps/web/README.md), [desktop](../apps/desktop/README.md).

## 4. 영상 문서, 명령, 기록

- 문서는 평범한 JSON 하나(`<프로젝트>/document.json`)다. 화면 상태(선택, 확대, 재생 위치)는 문서에 없고 모르는 칸은 거절한다. 예외는 CapCut 칸 `capcut`의 안 하나이고, 명령은 그 칸을 읽지도 바꾸지도 않고 노드와 함께 나른다. 길이는 저장하지 않고 계산한다.
- 옛 편집기에서 개념만 가져왔다: 바인딩, overrides, 단어에 붙는 시각, sha256으로 가리키는 에셋, 시간 없는 화면 틀. 칸 이름과 모양은 새로 정했고 옛 문서를 바꾸는 변환기는 없다.
- 명령 실행은 순수 함수다. 묶음은 차례로 적용한 뒤 결과를 한 번 검사하고, 하나라도 틀리면 묶음 전체를 거절한다. 오류는 위치, 경로, 코드를 가진 기계가 읽는 형식이고 데몬은 다시 시도할지와 다음 명령을 덧붙인다(#683).
- 기록 한 칸은 불변 스냅샷 두 개(`before`, `after`)다. CLI의 `--group`(AI 한 턴)이 같은 묶음은 화면의 실행 취소 한 번으로 함께 되돌아간다.

## 5. planner와 합성기

- planner는 순수 TS이고 같은 입력에 같은 계획을 낸다(`hashPlan`). 합성기는 그 계획을 그린다. 그리기와 픽셀 효과가 공유하는 Canvas2D 인터페이스와 변환 함수는 `packages/core/compositor/canvas.ts`에 있다.
- 배속 조각을 시각 `c`에서 나눌 때 원본 시각을 정수 마이크로초로 반올림하면, 그 경계 양쪽을 따로 계산하는 것만으로는 원래 프레임을 복원할 수 없다. Fishcut은 필요한 조각에 원래의 시간 변환을 보관한다. 원래 오프셋이 `o`라면 오른쪽 조각에서 시각 `t-c`를 그릴 때도 같은 변환에 `(o+c)+(t-c)=o+t`를 넣는다. 미리보기와 내보내기가 같은 프레임을 고르는 근거다. 저장 형식은 [영상 문서](../packages/core/document/README.md), 계산 규칙은 [planner](../packages/core/planner/README.md)에 있다.
- 합성기 후보 둘(브라우저, Skia 네이티브)을 AC-2 기준으로 쟀다. 브라우저는 모든 항목을 통과했고 Skia는 30fps 재생(늦은 프레임 6/120)과 한글 글자 일치(0.79px)에서 떨어졌다. 숫자와 측정 방법은 [`scripts/proof/bench/compositor/RESULTS.md`](../scripts/proof/bench/compositor/RESULTS.md)에 있다.
- Rust 렌더 엔진은 `native/render-engine`의 persistent cache와 worker protocol부터 도입한다(#2558). Rust cache key는 document revision, `hashPlan` 결과, frame, source fingerprint, draw size, renderer version을 포함한다. cache miss의 rasterizer와 decoder는 후속 단계에서 붙이고, 한글 glyph와 색상 parity는 Chromium fallback으로 보존한다. 기준과 측정 방법은 [`docs/rust-render-engine.md`](rust-render-engine.md)에 있다.
- 믹스는 하나이고 true peak -1 dBFS 리미터를 건다(#390).

## 6. 데몬

- 기본 작업 공간은 `~/.fishcut`이다. 일반 영상의 문서는 `~/.fishcut/projects/<프로젝트>/document.json`, 공유 에셋은 `~/.fishcut/assets/objects/<sha256>`에 둔다. 데몬 상태, 캐시, 작업 임시 파일도 작업 공간에 속한다. 결과물은 `~/Movies/Fishcut/<프로젝트>/`에 둔다. `renders/`에는 내보낸 영상, 별도 오디오 파일과 프로젝트 묶음, `covers/`에는 커버, `publish/`에는 외부에서 가져온 게시용 파일을 보관한다.
- 데몬 하나가 `<작업 공간>/workspace.lock`을 잡고 시작한다. 지정한 프로젝트 폴더 바로 아래의 `document.json`을 찾아 프로젝트별로 열기 때문에 CLI와 여러 창이 같은 프로젝트 목록, 문서와 실행 취소 기록을 쓴다. 문서는 기록이 확정될 때마다 원자적으로 저장한다. 작업 공간의 프로젝트 폴더 아래에 있는 프로젝트와 CapCut 초안 프로젝트는 실행 취소와 다시 실행 기록을 프로젝트의 `.fishcut/history.json`에 저장한다.
- 공유 저장소는 관리 대상 프로젝트에 가져온 미디어와 묶음, 언어판에서 복원한 에셋을 파일 내용의 SHA-256으로 식별한다. 같은 파일시스템에서 하드 링크를 쓸 수 있으면 동일한 바이트를 한 번만 보관한다. 문서는 프로젝트 안의 상대 경로(`root: project`)를 가리킨다.
- 기본 화면 주소는 localhost다. Tailscale Serve와 `FISHCUT_PUBLIC_URL`을 설정한 경우 휴대폰은 해당 Origin의 `/`를 직접 연다. 로컬 브라우저 시작 키와 창 세션, 원격 Origin 검사는 `apps/server/README.md`의 「보안」에 있다. 원격 설정과 열린 프로젝트는 데이터 폴더에 남아 데몬을 다시 띄워도 이어진다(같은 README의 「다시 띄운 데몬이 이어받는 것」). 빌드 id(#755)와 에셋 디코드 캐시(#499)는 데몬이 관리한다.

## 7. 공급자

- 공급자는 데몬의 작업자 프로세스에서만 돌고 문서를 보지 않는다. 결과를 문서에 넣는 일은 데몬이 명령과 기록의 `writeBack`으로 한다.
- 능력과 공급자의 목록, 모델, 파일 규약은 [providers](../packages/core/providers/README.md)가 정본이다. 음성, 이미지와 영상 생성, 소리와 사진 검색, 곡 인식, 원곡 찾기, 레퍼런스 분석, 3D 무대, HyperFrames 컴포지션, Manim 도식이 같은 틀로 등록된다.
- 화면을 그리는 공급자(3D 무대, HyperFrames 컴포지션, Manim 도식)는 자리 표시 조각을 먼저 놓고 클립이 나오면 `writeBack`으로 채운다. 3D 무대의 컷이나 컴포지션을 다시 만들면 사람이 바꾼 위치, 다듬기, 음량을 지킨 채 같은 조각에 들어간다. 단일 편집기 RFC의 HyperFrames 정책(서브컴포지션, SDK 임베드, Save 때 굽기)은 쓰지 않는다. 옛 HyperFrames 프로젝트는 렌더한 mp4를 에셋으로 연다.
- 곡 인식(#1084)은 결과만 돌려주고 문서와 기록은 바꾸지 않는다. 비공식 클라이언트 `shazamio`의 한계와 Apple 공식 ShazamKit으로 바꾸는 방법은 같은 README의 「곡 인식」에 있다.
- 레퍼런스 분석(#904)의 편집점과 전사는 데몬이 레퍼런스의 시각에 둔 노트로 넣는다. 레퍼런스는 트랙에 놓이지 않는 에셋이라 내보내는 영상에 들어가지 않는다. reflab(PR #914)의 독립 서버와 화면은 가져오지 않았다(2026-11-09 결정).

## 8. 화면

AI 작업실은 데몬의 Pi 세션이다. 모델이 Claude인 대화에는 Pi 대신 이 컴퓨터의 Claude Code가 답하고, 기록, 권한 질문, Fishcut 도구는 같다(#2826). 웹과 CLI가 같은 대화 기록을 읽고, 편집은 다른 길과 같은 명령과 실행 취소 기록을 쓴다. 대화의 저장과 모델 선택은 [server](../apps/server/README.md), 시작 화면과 편집기에서 여닫는 자리는 [web](../apps/web/README.md)의 "AI 작업실"이 정본이다.

- 화면은 데몬이 여는 React 앱 하나이고 브라우저 탭과 데스크톱 창이 같은 페이지를 쓴다. 페이지는 문서를 고치지 않고 명령을 보낸 뒤 데몬의 알림으로 다시 읽는다.
- 화면 형태는 2026-11-06 결정 #878을 잇는다(#989). 영상 라이브러리는 사이드바 바탕 위 본문 카드와 모든 영상 보기를 제공하고, 타임라인 편집기는 통합 툴바(마지막 편집과 접기 단추 포함), 왼쪽 패널, 캔버스와 재생 막대, 인스펙터 폼, 타임라인이다. 디자인 토큰은 `apps/web`의 토큰 파일 하나다(#770, #775, #724, #804, #634). #878이 고른 것 가운데 타임라인 프레임 미리보기는 들어갔고, 왼쪽 영역은 가로 도구 탭(#1146), 단어에 붙는 끌기는 #947이다. 자세한 배치는 [web](../apps/web/README.md)의 "화면 형태"다.
- 타임라인은 CapCut식 구조인 메인 트랙 하나(자석) + 겹침 트랙이고, 가져온 파일은 미디어 보관함에 모인다(#1094). 왼쪽 영역은 CapCut식 가로 도구 탭이고(#1146, 2026-11-14) 미디어, 오디오, 글자, 자막을 앞에 둔다. 이유와 고른 선택, 지금 규칙의 정본은 [편집기 구조 RFC](editor-structure.md)가 가리킨다.
- 승인한 기본 편집 목록과 그 시험 표의 정본은 [`scripts/proof/e2e/features.json`](../scripts/proof/e2e/features.json)이다. 기능마다 명령 시험과 화면 시험이 하나 이상 있어야 한다(AC-5).

## 9. 템플릿: 화면 틀, 대본 스타일, 글자 서식

화면 틀과 대본 스타일은 데이터 세 단계로 나뉜다. 사람이 읽을 안내는 `packages/core/templates/guides/`에 있다. 템플릿은 화면 틀과 대본 스타일의 묶음이고(`docs/glossary.md`), 글자 서식은 그 틀이 쓰는 모양이다.

| 단계 | 가지는 것 | 누가 읽는가 |
|---|---|---|
| 화면 틀(frame) | 시간 없는 배치: 트랙과 그 역할, 캔버스 픽셀 영역, 제목 카드, 기본 소리 | 새 프로젝트를 만드는 명령, planner, 화면 |
| 대본 스타일(style) | 내용 규칙: 구조, 수치 한도, 말투, 에셋, 검수 목록 | AI(대본과 편집), 대본 스타일 검사 |
| 글자 서식 프리셋 | 모양: 글꼴, 크기, 색, 상자. 명령으로 조각에 입힌다 | 화면, 명령 |

세 단계는 JSON 데이터가 정본이고 명령, 검사, 화면, CLI가 같은 모듈로 읽는다. 위치는 `packages/core/templates/`의 `frames/<id>.json`, `styles/<id>.json`, `text-styles/<id>.json`이고, 칸, 명령(`frame.apply`, `frame.set_title`, `subtitles.build`), 대본 스타일 검사(`checkStyle`, CLI `style check`)는 `packages/core/templates/README.md`가 정본이다(#984). 모양은 기존 기본값을 그대로 쓰기로 정했다.

세 단계 밖에 그림체 프리셋(`image-styles/<id>.json`)이 있다. 생성 이미지의 겉모습만 정하는 영어 프롬프트 조각이라 화면 틀이나 대본 스타일과 묶이지 않고, 템플릿이 아니다. 칸과 조립은 `packages/core/templates/README.md`가 정본이다(#1612).

CLI와 편집기는 기본 레지스트리 목록에 데몬이 확인한 사용자 스킬의 `assets/frames/`, `assets/styles/`, `assets/text-styles/`를 합친다. 스킬의 이름과 설명만 있으면 대화에서 쓸 수 있다. 적용한 사용자 템플릿의 값은 문서의 `template_snapshot`에 남는다. Proof의 `scripts/proof/fixtures/template-catalog.json`은 AC-9에서 계속 지원해야 하는 항목을 기록한다. 처음 옮긴 것은 `letterbox` 화면 틀과 `dev-demo`다.



## 11. 초기 RFC의 범위 밖

- 초기 범위 밖이던 노트 화면(#680), 레퍼런스 분석/패널과 링크 내려받기(`reference.download`, yt-dlp, #904)는 구현됐다. 내려받기는 [공급자 안내](../packages/core/providers/README.md), 프로젝트 밖의 후보 검색/가져오기/저장(#1211)은 [레퍼런스 탐색 안내](../packages/core/discovery/README.md)가 정본이다. 탐색과 후보 연결은 다운로드를 실행하지 않는다.
- 템플릿 만들기와 적용, 대표 영상, 바이럴 엔진.
- 휴대폰에서의 게시와 세밀한 속성 편집. 초기 범위 밖이던 생성과 새 영상은 휴대폰의 AI 작업실에서 한다(#2091, #2520). 실행 취소 기록의 디스크 저장은 6절과 [기록 계약](../packages/core/history/README.md)을 따른다.
- 단어에 붙는 끌기, 접근성, 장면 썸네일, 여러 개 선택, 스냅, 전환 효과(#947).

## 12. 검사

정적 검사(`bash scripts/check.sh`), 기본 시험(`bun run test`), Proof(`bash scripts/proof.sh`)가 무엇을 보는지는 [기여 안내](../CONTRIBUTING.md#시험)의 표에 있다. 실행기와 AC별 검사, 허용치 측정은 [`scripts/proof/README.md`](../scripts/proof/README.md)가 정본이다. 저장소 파일 검사(`./fishcut check`, `--suites`는 공급자의 pytest까지)도 통과해야 한다.
