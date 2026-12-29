# Fishcut 개발 지침

Fishcut은 숏폼 영상을 만드는 오픈소스 에이전트 하네스다. Fishcut CLI, 도메인 지식, 공급자, 게시가 먼저이고 편집기 화면은 그 위의 선택이다. 편집기는 국제판 CapCut의 평문 초안을 호환한다. 새 기능은 기존 초안의 모양과 왕복 저장을 지키고, 화면과 CLI 양쪽에서 같은 편집을 할 수 있게 만든다. [문서 지도](docs/document-map.md)에서 바꿀 모듈의 정본을 찾는다. 구조와 설계 이유는 [편집기 구조](docs/architecture.md), 결정의 날짜와 근거는 [결정 기록](docs/decisions.md)에 둔다.

## 모듈 경계

- 같은 작업 공간의 화면과 CLI는 데몬 하나를 사용한다. 그 데몬이 열린 문서와 실행 취소 기록을 소유한다. 화면과 CLI는 `packages/core/commands`의 같은 명령을 데몬에 보낸다. 트랙, 조각, 에셋과 정수 마이크로초를 보존하고 모르는 CapCut 필드도 왕복시킨다. Fishcut 확장은 별도 이름공간에 둔다.
- 터미널에서 인자 없이 연 Fishcut과 앱의 AI 작업실은 데몬에 내장된 Pi를 통해 같은 도구와 기록을 쓴다. 프로젝트 없이 대화를 시작하고 `project_create`로 영상을 만든다. 외부 에이전트도 Fishcut 하위 명령과 저장소 스킬을 쓸 수 있다. 모델과 인증은 Pi가 관리하며(Claude 구독만 다르다), Fishcut 전용 MCP 서버는 두지 않는다. 앱은 모델 서비스의 구독 로그인(ChatGPT, GitHub Copilot, Grok, Kimi, Meta)과 API 키 연결을 함께 받는다. Claude 구독 로그인은 Anthropic이 다른 앱에 허용하지 않아 받지 않는다. 대신 모델 목록에서 Claude를 고르면 이 컴퓨터에 설치된 Claude Code를 고치지 않고 실행한다(#2826). 토큰을 읽거나 요청을 고치지 않고, 사람이 보낸 요청에만 답하고, 거절을 다른 모델이나 계정으로 넘기지 않는다. 다른 사람에게 주는 빌드에서는 Anthropic의 확인을 받기 전까지 끈다([데몬 계약](apps/server/README.md)의 「이 컴퓨터의 Claude Code」).
- 미리보기와 내보내기는 같은 planner와 브라우저 합성기를 쓴다. 로컬 창 세션과 공개 Origin의 접근 조건은 [데몬 계약](apps/server/README.md)을 따른다. 정한 원격 설정(포트, 공개 Origin)과 열린 프로젝트 목록은 데이터 폴더에 남아 데몬을 다시 띄워도 이어지고(「다시 띄운 데몬이 이어받는 것」), 다른 프로그램 폴더(다른 체크아웃, 앱)의 CLI는 데몬의 빌드가 달라도 다시 띄우지 않고 경고만 한다([CLI 안내](apps/cli/README.md)의 「빌드가 다른 데몬」).
- CapCut 자원은 사용자의 로컬 캐시에서 읽고, 없는 자원은 지원 안 함으로 보고한다. 암호화된 초안은 열지 않는다. 저장소의 문서와 코드에는 초안을 읽고 쓰는 데 필요한 것(식별자, 칸 대응, 합성 시험 초안)만 두고, 본인 초안에서 센 값과 분석 기록은 공개본에서 빠지는 `docs/private/capcut/`에 적는다. 지원 범위는 [CapCut 모듈](packages/core/capcut/README.md)을 따른다. CapCut 초안의 제자리 쓰기에는 `scripts/capcut-proof`의 AC-5 판정 전까지 새 기능을 더하지 않는다.
- 프로그램이 새로 저장하는 데이터는 기본으로 데이터 폴더(`~/.fishcut`)에 둔다. 저장소, 앱 폴더, 사용자의 초안이나 원본 옆에 새 저장 위치를 만들지 않는다. 사람이 받는 결과물은 `~/Movies/Fishcut/`, 비밀은 키체인에 둔다.
- `packages/core`는 `apps/`를 가져오지 않고, `apps/web`은 FSD의 아래 계층만 가져온다. 기준값은 소유 모듈에 한 번 정의하고 언어 경계를 넘으면 같은 데이터 파일을 읽는다.
- 기본 화면 틀과 대본 스타일, 목소리, 읽기, 믹스 수치의 원본은 이 저장소다. 설치한 Agent Skills는 데이터 폴더의 `skills/`에서 읽는다. 템플릿과 제작 기능은 하나씩 독립 스킬로 나눈다. 새 스킬이 있을 곳은 데이터 폴더의 `skills/<이름>/`(기본 `~/.fishcut/skills/<이름>/`) 하나다. 초안은 `./fishcut skills install`로 넣고, 설치한 뒤에는 그 자리에서 고친다. 스킬을 만드는 절차도 스킬로 둔다. 스킬 하나를 더하려고 이 저장소의 코드, 문서, CI, 시험 목록을 고치지 않는다. 일반 스킬에도 영상 데이터 없이 동작하는 경로를 남긴다. 새 틀에는 스타일을 하나 이상 두고 틀과 스타일의 ID 쌍으로 찾는다. 사용자가 바꾼 틀을 적용한 영상은 문서에 저장한 설정을 먼저 쓴다. 별도 저장소의 Oh my Edits 플러그인은 Fishcut 런타임을 부르지 않고 이 데이터를 복사해 쓰도록 설계했다(복사본과 어긋남 검사는 아직 없다, #2024). 그러므로 도메인 데이터에는 편집기 고유 이름을 새로 섞지 않는다.
- 외부 서비스는 [공급자](packages/core/providers/README.md)로 등록하고 사용자가 고른다. 앱은 외부 서비스 없이 작동해야 한다. Python 공급자는 파일을 받아 파일을 돌려주며 영상 문서를 읽지 않는다. 신호 처리와 곡 인식 예외는 [결정 기록](docs/decisions.md)에 있다.
- 앱(DMG)만 설치한 사람도 체크아웃 사용자와 같은 기능을 쓴다. 앱에 넣지 않는 구성 요소(HyperFrames, 공용 소리 묶음)는 데이터 폴더의 [애드온](packages/core/addons/README.md)으로 설치하고, 체크아웃에서만 되는 경로를 해결책으로 삼지 않는다. 데몬이 소켓에서만 받는 일(키 저장, 게시 연결 해제, Pi 공급자 바꾸기)은 앱 화면이 main에 요청하고 main이 묶은 CLI로 소켓에 보낸다(`apps/desktop/bridge.cjs`). 보안 문제를 앱 화면의 권한을 CLI보다 줄여 풀지 않는다. 앱 사용자가 쓰는 경로를 바꾼 변경은 머지 전에 dir 타깃으로 묶은 앱의 터미널 명령(`bin/fishcut`)과 새 데이터 폴더로 확인한다. 저장소 안의 시험은 개발용 설치본이 있어 앱에서 빠진 기능을 가린다. 데이터 폴더에 남는 파일(설치 이력, 스킬, 설정)을 읽는 변경은 쓰던 데이터 폴더도 읽기 전용으로 확인한다. 새 폴더에는 이전 버전이 남긴 파일이 없어, 오래 쓴 사용자에게만 생기는 문제가 보이지 않는다. 옛 데이터를 읽는 코드를 지우기 전에는 그 코드가 읽는 위치를 코드에서 모두 찾아 옛 데이터를 세고, 지워도 되는지 물을 때 센 위치와 건수를 함께 적는다. 데이터는 공용 색인, 이 컴퓨터에만 있는 묶음, 프로젝트 폴더처럼 여러 곳에 나뉘어 있어, 한 곳만 세면 남은 데이터를 없다고 답하게 된다.
- 휴대폰에서도 앱의 모든 기능을 쓸 수 있게 만든다. 데몬이 지금 휴대폰과 원격 주소에서 거절하는 요청([데몬 계약](apps/server/README.md))은 하나씩 열고, 데몬이 어느 기기가 보냈는지 확인한 요청만 받는다. 확인 없이 열면 다른 기기가 이 컴퓨터의 전체 권한으로 도는 AI 대화에 말을 끼워 넣어 파일과 셸을 쓸 수 있다. 휴대폰에 기능을 열면 앱이 직접 띄운 데몬에 실제 원격 주소로 그 기기가 허용되는지 묻는다(`GET /api/tailnet/device`). 시험은 지어낸 Tailscale을 써서 실제 Tailscale이 답하지 못하는 결함을 가린다(#2920).
- 팔로우 계정의 플랫폼별 조회 조건은 [탐색](packages/core/discovery/README.md), 게시 클라이언트와 토큰 경계는 [게시 연결](packages/core/publishing/README.md), 화면 틀, 대본 스타일, 글자 서식의 데이터 계약은 [템플릿](packages/core/templates/README.md)을 따른다.

## CapCut식 화면

- 편집 동작과 배치는 [화면 형태](apps/web/README.md)를 따른다. CapCut과 다르게 구현할 때는 해당 화면의 정본에 Fishcut의 제약과 차이를 적는다.
- AI의 판단과 제안은 사용자가 말을 거는 대화(AI 작업실, 영상 분석)에서만 한다. 화면에는 잰 숫자와 사용자가 쓴 말을 두고, 묻기 전에 AI가 써 둔 추천, 판정, 해설은 두지 않는다. 미리 써 둔 추천은 결국 정해 둔 글이 되어 쓰이지 않는다. 아쉬운 숫자는 글로 해설하지 않고 색으로 표시한다. 사람이 눌러 시작하는 생성(이미지, 나레이션, 자막)은 화면에 그대로 둔다.
- 새 화면이나 동작의 시안을 보일 때는 모양과 함께 누르면 어디로 가고 무엇을 할 수 있는지도 보이고, 사용자가 고른 뒤 구현한다. 모양만 고르게 하면 누른 뒤의 동작이 기대와 달라 다시 만든다. 시안이 지금 있는 화면을 바꾸면, 없어지는 기능도 코드에서 확인해 함께 적는다. 적지 않으면 사용자는 무엇을 잃는지 모르고 고른다.
- 그림을 만드는 도구나 스킬을 제안할 때는 원하는 느낌을 확인하고 짧은 실물 예시를 계획과 함께 보인다. 글과 표만으로는 결과의 품질을 판단할 수 없어 계획을 여러 번 다시 쓰게 된다.
- 템플릿, 스킬, 에셋처럼 사용자가 늘려 갈 것의 구조를 제안할 때는 새로 더하기, 지우기, 남이 만든 것 받기, 영상 분석으로 만들기를 그 구조로 하나씩 따라가 본 결과를 함께 보인다. 구조 설명만으로는 소스를 고쳐야 늘어나거나 받은 사람에게서 깨지는 빈틈이 드러나지 않아 제안을 여러 번 다시 하게 된다.
- UI 부품은 `apps/web/src/shared/ui`에서 Base UI 위에 만든다. 부품 옆 CSS Modules는 `tokens.css`의 디자인 토큰을 쓴다. 시작 창은 `.mac-window` 값을 쓰고 어두운 화면의 입력 칸에는 테두리를 두지 않는다.
- 아이콘은 `shared/ui/icons.tsx`를 거쳐 Lucide를 우선 사용한다. 없는 그림은 다른 react-icons 세트에서, 브랜드 로고는 Simple Icons에서 고른다. Claude와 Anthropic의 로고는 허락 없이 쓸 수 없어 두지 않고 이름만 글로 적는다(#2826). SVG나 글자 기호로 아이콘을 직접 그리지 않는다.
- `docs/`에는 Fishcut 자체의 개발과 기술을 적는다. Fishcut을 쓰는 사람은 스킬과 하네스로 쓰므로, 영상을 만드는 지침을 새로 더할 때는 `docs/`가 아니라 스킬에 둔다. 제작 절차와 안내의 정본은 `.agents/skills/fishcut/references/`이고, `docs/production/README.md`에는 그 배경과 근거만 둔다.
- 화면 문구, CLI 도움말, 문서, 코드 식별자는 [단어장](docs/glossary.md)을 따른다. 이름을 바꾼 식별자에 옛 이름의 별칭을 두지 않는다.

## 기여와 검증

- 코드, 템플릿, 공용 에셋, 문서는 작업 브랜치의 worktree에서 고친다. 공유 기본 체크아웃은 main에 두고 `git pull --ff-only`로만 갱신한다. 시험과 PR 절차는 [기여 안내](CONTRIBUTING.md)를 따른다.
- 메인테이너는 큰 목표에 `goal-plan`, 개발에 pstack, 브라우저 QA와 배포에 gstack, 요구사항 검토와 도메인 모델링에 mattpocock 스킬을 쓴다. 기여자는 해당 도구 없이도 저장소 검사로 검증할 수 있다.
- 코드를 바꾼 PR은 머지 전 `bash scripts/premerge.sh`(정적 검사, 저장소 검사, 전체 시험, 종단 시험)와 변경에 해당하는 [Proof](scripts/proof/README.md)를 실행한다. 문서만 바꿨으면 `bash scripts/check.sh && ./fishcut check`를 실행한다. 전체 시험이 끝날 때까지 그 체크아웃에서 커밋이나 파일 수정을 하지 않고, 화면 녹화처럼 무거운 작업도 함께 돌리지 않는다. 데몬의 빌드가 도중에 달라지거나 시간이 초과되어 코드와 무관한 실패가 난다. 비공개 저장소에서는 호스팅 작업이 실행되지 않으므로 로컬 검사 결과를 PR에 남긴다. 공개 저장소의 PR 검사와 비용 조건은 [기여 안내](CONTRIBUTING.md)를 따른다.
- 로컬 업데이트는 검증한 PR을 `main`에 머지한 뒤 그 커밋으로 macOS 앱만 빌드한다(electron-builder의 `dir` 타깃). 데몬의 `activity`에 돌던 일(`jobs`, `agent_turns`, `gestures`, `unsaved`)이 없으면 `/Applications/fishcut.app`을 교체한다. 앱 창이 열려 있어도 따로 묻지 않고 창을 닫아 교체한 뒤 다시 연다. 창에 보내지 않은 글은 `activity`가 아직 세지 않는다(#2555). 교체한 뒤 설치본과 실행 데몬의 `git_sha`가 머지한 커밋과 일치하는지 확인한다. 앱에 어떤 변경이 들어 있는지는 답하기 직전에 설치본의 `git_sha`를 읽고 말한다. 다른 세션이 먼저 앱을 올렸을 수 있다. 로컬 업데이트용 DMG나 이전 앱 사본은 남기지 않는다. 복구할 때는 원하는 Git 커밋을 다시 빌드해 설치한다.
- Fishcut은 Apache-2.0이다. FFmpeg와 ffprobe는 [고정 빌드](packages/core/ffmpeg/README.md)를 별도 프로그램으로 실행한다. 릴리스에 GPL 고지와 대응 소스를 함께 제공한다.
- 다른 사람의 계정, 채널, 프로필, 게시물, 영상 주소는 이 저장소의 문서, 데이터, 코드, 시험에 남기지 않는다. 그 사람이 불쾌해할 수 있다. 레퍼런스 영상에서 알아낸 규칙은 주소와 이름 없이 적고, 시험과 예시에는 [지어낸 값](PUBLIC_EXPORT.md#공개본에서-확인하는-것)을 쓴다. 라이선스나 상표가 표기를 요구하는 출처와 앱이 받아 쓰는 자료의 출처 기록은 남긴다.
- 저장소 공개에는 별도 승인이 필요하다. [공개본 기준](PUBLIC_EXPORT.md)에 따라 합성 시험 초안을 쓰고 개인 초안, CapCut 캐시 에셋, 분석 기록과 개인 실행 기록은 배포에서 제외한다. 공개본은 개발자의 개인 스킬, 음성, 비공개 에셋 없이 동작해야 한다.

## Deploy Configuration

- **Platform**: GitHub Actions
- **Production URL**: none. This project distributes a signed macOS arm64 DMG.
- **Deploy workflow**: `.github/workflows/release-dmg.yml`
- **Deploy status command**: `gh run list --workflow release-dmg.yml --limit 1 --json headSha,status,conclusion`
- **Merge method**: merge commit
- **Project type**: desktop app and CLI
- **Post-deploy health check**: `gh release view <tag> --json assets`

### Custom deploy hooks

- **Pre-merge**: `bash scripts/premerge.sh` (documents only: `bash scripts/check.sh && ./fishcut check`)
- **Deploy trigger**: in a public repository, publish a GitHub Release or run `release-dmg.yml` manually for an existing tag outside the `assets-audio-v` namespace
- **Deploy status**: `gh run list --workflow release-dmg.yml --limit 1 --json headSha,status,conclusion`
- **Health check**: `gh release view <tag> --json assets`
