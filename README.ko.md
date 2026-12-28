<p align="center">
  <img src="apps/web/pwa/fishcut-192.png" alt="" width="72" height="72">
</p>

<h1 align="center">fishcut</h1>

<p align="center">
  <b>에이전트에게 영상 편집을 맡기세요.</b><br>
  숏폼 영상을 만드는 오픈소스 하네스입니다. 에이전트는 명령줄에서 자르고,<br>
  사람은 타임라인에서 고치고, 실행 취소 기록은 하나로 이어집니다.
</p>

<p align="center">
  <a href="#빠른-시작">빠른 시작</a> |
  <a href="https://fishcut.nomadamas.org/">웹사이트</a> |
  <a href="docs/architecture.md">구조</a> |
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/assets/readme-demo.gif" width="100%" alt="fishcut 편집기 화면. 자막을 넣고 사진 여섯 장을 그 사진이 보여 주는 단어에서 잘라 달라고 하자 타임라인에 조각이 놓인다. 사람이 자막 하나를 위로 옮기고, 같은 단축키로 자기 편집과 에이전트의 편집을 차례로 취소했다가 모두 다시 실행한 뒤 재생한다.">
</p>

<p align="center">
  <sub>실제로 한 번에 찍은 화면입니다. 에이전트가 일한 22초는 빨리 감았고, 시계는 실제 시간입니다. <a href="docs/assets/readme-demo.mp4">MP4로 보기</a>. 사진: NASA/JPL-Caltech.</sub>
</p>

첫 편집은 에이전트가 1분 안에 합니다. 마지막 손질은 아직 사람이 해야 합니다. fishcut은 둘을 한 문서에 둡니다. 에이전트의 편집도 편집기의 명령이라서, 열어 보고 고치고 취소할 수 있습니다.

## 빠른 시작

Apple Silicon Mac과 [Homebrew](https://brew.sh)가 필요합니다.

```sh
git clone https://github.com/NomaDamas/fishcut.git
cd fishcut
sh scripts/tools/setup-macos.sh    # Bun, Node.js, Python, uv와 고정 빌드 ffmpeg
bun install --frozen-lockfile
bun apps/web/build.ts
(cd apps/desktop/electron && bun install --frozen-lockfile && node node_modules/electron/install.js)
./fishcut check
```

프로젝트를 만들고 엽니다.

```sh
./fishcut create --frame letterbox --name my-first-short
./fishcut web-url                  # 출력된 주소를 브라우저에서 엽니다
```

첫 나레이션에는 음성 모델이 필요합니다. 나레이션 단계에서 「모델 받기」를 누르거나 `./fishcut models download supertonic-3 --wait`를 실행하세요(한국어, 415 MB). 다른 모델은 `./fishcut models`가 보여 줍니다. 단어 시각을 처음 잴 때는 그 모델을 따로 받느라 한 번 몇 분이 걸립니다.

`bun apps/desktop/launch.ts`는 같은 편집기를 데스크톱 창으로 엽니다. HyperFrames 화면 틀을 쓰려면 처음 한 번 `./fishcut addons install hyperframes`를 실행합니다.

### 쓰던 에이전트로 만들기

이 폴더에서 에이전트를 켜고 영상을 부탁하세요. Claude Code, Codex, Cursor, Gemini, Pi처럼 셸 명령을 실행할 수 있는 에이전트면 됩니다.

> 이번 릴리스를 소개하는 30초 쇼츠 만들어줘. letterbox 화면으로.

다른 폴더에서나 `fishcut.app`만 설치한 상태에서도 쓰려면 앱 설정의 「외부 에이전트 연결」에서 그 에이전트의 「연결」을 한 번 누르세요. 터미널에서는 `./fishcut external-agents connect claude-code`처럼 실행합니다(`./fishcut external-agents`가 지원하는 에이전트를 보여 줍니다).

에이전트는 [fishcut 스킬](.agents/skills/fishcut/SKILL.md)에서 시작합니다. 전할 메시지를 먼저 제안하고, 사람이 대본을 승인한 뒤에 음성과 편집을 만듭니다. CLI도 이 순서를 지킵니다. `speech synthesize`, `export`, `publish upload`는 필요한 승인이 기록될 때까지 멈춥니다.

Pi를 바탕으로 한 내장 에이전트도 있습니다. 쓸 모델은 앱 설정의 「모델과 연결」에서 연결합니다. ChatGPT, GitHub Copilot, Grok, Kimi, Meta 구독으로 로그인하거나, API 키를 별도 연결로 넣거나, Ollama처럼 내 컴퓨터에서 도는 서버를 고르세요. ChatGPT 구독과 OpenAI API 연결은 함께 둘 수 있습니다. Pi에 이미 설정한 모델도 그대로 나옵니다. Claude 로그인만은 Anthropic이 다른 앱에 허용하지 않아 쓰지 않습니다. 그다음 인자 없이 `./fishcut`을 실행하거나 편집기의 AI 작업실을 여세요.

## 모든 편집은 명령입니다

편집기, CLI, 내장 에이전트가 로컬 데몬 하나에 같은 JSON 명령을 보냅니다.

```sh
P=~/.fishcut/projects/261222-my-first-short    # create가 출력한 경로

./fishcut apply  --project $P \
  '{"type":"text.insert_combo","params":{"combo_id":"combo.headline","at_us":0}}'
./fishcut show   --project $P                  # 리비전과 마지막 편집을 한 쪽
./fishcut undo   --project $P                  # 가장 최근 편집을 취소합니다. 내 것이든 에이전트 것이든
./fishcut stage status --project $P            # 내보내기 전에 아직 승인을 기다리는 것
```

JSON 배열은 묶음입니다. 전부 적용하거나 하나도 적용하지 않고, 실행 취소 기록 한 칸으로 남습니다. `./fishcut commands`가 모든 명령과 매개변수를 보여 줍니다.

`./fishcut export`는 초안을 점검하고 승인한 뒤에 MP4를 만듭니다. 편집기에서는 언제든 내보낼 수 있습니다.

## 할 수 있는 일

- **말에 맞춰 자릅니다.** 나레이션의 단어마다 시각을 재므로 자막과 컷이 말하는 단어에서 시작할 수 있습니다.
- **누가 바꿨는지 남깁니다.** 기록 칸마다 사람, 에이전트, 시스템 가운데 누가 편집했는지 적습니다.
- **틀에서 시작합니다.** 화면 틀은 배치를, 대본 스타일은 글을 정합니다. 둘 다 JSON 파일이고 `./fishcut templates list`로 봅니다.
- **CapCut 초안을 엽니다.** 국제판 CapCut의 평문 초안을 읽고, 모르는 칸은 그대로 보존하고, 그리지 못한 것은 이유를 알립니다. 암호화된 초안은 열지 않습니다. [지원 표](docs/capcut/feature-table.md)를 보세요.
- **레퍼런스를 분석합니다.** 영상을 편집점, 전사, 음악, 효과음으로 나누고 노트를 프로젝트에 남깁니다.
- **공급자를 골라 씁니다.** 로컬 음성은 계정 없이 작동합니다. 유료 음성과 모델은 직접 연결하고, 생성 화면에서 유료 API를 고르면 시작하기 전에 확인을 받습니다.
- **올리는 것은 사람이 정합니다.** YouTube, Instagram, TikTok을 연결합니다. 앱에서는 사람이 마지막 단추를 누르고, CLI에서는 검토한 영상과 설정의 승인 해시가 있어야 올라갑니다.

## 작동 방식

```mermaid
flowchart LR
    you([사람]) --> editor[편집기]
    agent([쓰던 에이전트]) --> cli[CLI]
    editor --> daemon[로컬 데몬 하나]
    cli --> daemon
    pi([내장 에이전트]) --> daemon
    daemon --> doc[(문서 하나<br/>실행 취소 기록 하나)]
    doc --> compositor[합성기 하나]
    compositor --> preview[미리보기]
    compositor --> mp4[MP4]
```

미리보기와 내보내기를 같은 합성기가 그립니다. 프로젝트, 음성, 토큰은 내 Mac에 남고, 편집과 렌더는 외부 서비스 없이 작동합니다. 각 부분은 [구조 문서](docs/architecture.md)에 있습니다.

## 지금 상태

fishcut은 개발 중인 미리보기판입니다.

- Apple Silicon Mac에서 작동합니다.
- 편집기 화면은 한국어이고 CLI 도움말은 영어입니다. 에이전트는 부탁한 언어로 답합니다.
- CapCut 지원 범위는 계속 넓히는 중입니다. 내 Mac의 CapCut 캐시에 없는 자원은 다른 것으로 바꾸지 않고 없다고 알립니다.
- 내려받아 바로 쓰는 앱은 아직 없습니다. 이 소스로 직접 빌드합니다.
- 평소 개발은 비공개 저장소에서 하고, 검토한 사본을 이 저장소에 올립니다. 제품이 자리를 잡으면 개발도 이곳으로 옮깁니다.

## 문서

| 문서 | 내용 |
|---|---|
| [사용 안내](docs/user-guide.md) | 휴대폰 연결, 템플릿, 목소리와 언어, 결과물 위치, 명령 표 |
| [CLI](apps/cli/README.md) | 모든 명령과 옵션 |
| [제작 절차](.agents/skills/fishcut/references/WORKFLOW.md) | 에이전트가 영상을 만드는 순서와 사람을 기다리는 곳 |
| [구조](docs/architecture.md) | 문서, 명령, 기록, planner, 합성기 |
| [CapCut 지원](docs/capcut/feature-table.md) | 열리는 것, 그리는 것, 안 되는 것 |
| [문서 지도](docs/document-map.md) | 어느 문서가 무엇의 정본인지 |

## 기여

[기여 안내](CONTRIBUTING.md)를 먼저 읽어 주세요. PR을 열기 전에 `bash scripts/check.sh && ./fishcut check`를 실행합니다.

## 라이선스

코드와 문서는 [Apache-2.0](LICENSE)입니다.

- 함께 들어 있는 폰트, 아이콘, 로고와 fishcut이 설치하는 패키지, 프로그램, 모델에는 각자의 라이선스가 있습니다. 목록은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있습니다. FFmpeg는 GPL을 따르는 별도 프로그램으로 실행합니다.
- 제품 로고는 각 회사의 상표이고 이 라이선스가 적용되지 않습니다.
- 효과음과 음악 파일은 이 저장소에 없습니다. 영상을 게시하기 전에 파일마다 이용 조건을 확인하세요.

CapCut, YouTube, Instagram, TikTok은 각 소유자의 상표입니다. fishcut은 이들과 제휴하거나 보증받지 않았습니다.
