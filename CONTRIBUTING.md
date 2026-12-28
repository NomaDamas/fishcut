# 기여 안내

공개 [Fishcut](https://github.com/NomaDamas/fishcut)과 비공개 개발 저장소 [fishcut-dev](https://github.com/NomaDamas/fishcut-dev)의 기여 안내입니다. `fishcut` 스킬 정본은 `.agents/skills/fishcut/`, 제작 절차는 `.agents/skills/fishcut/references/WORKFLOW.md`, 설치 안내는 `README.md`에 있습니다. 공개본의 제외 범위는 `PUBLIC_EXPORT.md`를 따릅니다. 어떤 문서가 무엇의 정본인지는 [문서 지도](docs/document-map.md), 결정의 날짜와 이유는 [결정 로그](docs/decisions.md)에 있습니다. 문서를 더하거나 옮기면 문서 지도를 같이 고칩니다. 새 사용자의 깨끗한 HOME과 공개 체크아웃을 기준으로 검증하고 개발자의 개인 스킬, 음성, 비공개 에셋을 필수로 만들지 않습니다.

## 준비

1. macOS Apple Silicon에서 동작합니다. `sh scripts/tools/setup-macos.sh`로 필요한 CLI 도구를 설치합니다. 공용 오디오가 필요한 경우에만 `--with-audio`를 붙입니다.
2. 루트 `package.json`의 `packageManager`가 CI에서 사용하는 Bun 버전입니다. `bun --version`으로 로컬 버전을 확인하고, 저장소 루트에서 `bun install --frozen-lockfile`로 워크스페이스 의존성을 설치합니다.
3. 브라우저 화면은 체크아웃에서 데몬을 띄우면 `apps/web/dist`에 자동으로 빌드됩니다(데몬의 빌드와 다를 때만, #2152). 화면 코드만 고쳐 다시 보려면 `bun apps/web/build.ts`로 직접 빌드합니다. 시험이 띄우는 데몬은 자동 빌드를 하지 않습니다(`FISHCUT_WEB_SYNC=off`, `scripts/test-preload.ts`).
4. [빠른 시작](README.ko.md#빠른-시작)의 Electron 설치 명령을 새 worktree에서 한 번 실행합니다. 고정 HyperFrames는 데이터 폴더의 애드온이라 이 기기에서 한 번 `./fishcut addons install hyperframes`로 설치하면 모든 worktree와 앱이 같이 씁니다(`./fishcut addons`로 확인). Electron 폴더의 잠금 파일에는 데스크톱 패키징 도구도 들어 있습니다. 브라우저 시험에는 `bun run playwright install chromium`으로 이 체크아웃의 Playwright에 맞는 Chromium을 설치합니다. 전체 Proof의 AC-9 준비 조건은 [Proof 안내](scripts/proof/README.md)에 있습니다.
5. `./fishcut check`를 실행해 저장소 파일을 검사합니다. 검사 항목은 아래 시험 표에 있습니다. 필요한 시스템 도구가 빠졌으면 `sh scripts/tools/setup-macos.sh`로 설치합니다.
6. 화면 틀(레터박스, 전체 화면 등)이 적은 BGM과 효과음은 공용 오디오 묶음에 있습니다. 비공개 저장소는 `./fishcut library install`로 데이터 폴더(`~/.fishcut/addons/audio-pack/`)에 받고 `./fishcut library check`로 검사합니다. 한 번 설치하면 모든 worktree와 앱이 같이 씁니다. 공개 export에는 이 묶음과 색인이 없습니다. 이때는 기본 소리 묶음의 소리를 키 없이 한 번 받아 대신 넣으므로 준비할 것이 없습니다(`./fishcut starter-sounds`). 본인의 효과음과 BGM을 쓰려면 `packages/core/library/README.md`의 명령대로 각각 색인합니다. 자기 색인이 이미 있고 오디오를 외부 폴더에 보관한다면 `./fishcut library link <폴더>`로 연결할 수 있습니다.

## 시험

편집기(`apps/`, `packages/`)는 루트 `package.json`의 bun workspace입니다. 실행기, AC별 검사, 허용치 측정은 [Proof 안내](scripts/proof/README.md)가 정본입니다. 코드를 바꾼 PR은 머지 전에 `bash scripts/premerge.sh`를 돌립니다. 아래 표의 정적 검사, 저장소 파일 검사, 기본 시험, 이식 시험(바꾼 시험 파일만), 종단 시험을 차례로 돌리고 단계마다 PASS나 FAIL 한 줄을 씁니다. 미커밋 변경이나 충돌이 있거나 `origin/main`이 합쳐져 있지 않으면 시작하지 않습니다. 변경에 필요한 Proof는 번호를 붙입니다(`bash scripts/premerge.sh 4 5`). 작업 중에는 아래에서 필요한 것만 돌립니다.

| 무엇 | 명령 |
|---|---|
| 정적 검사(biome, 패키지별 tsc, 의존 방향, UI 아이콘, 매크로 파일 크기, 예시 포스터, 단어장) | `bash scripts/check.sh` |
| 저장소 파일 검사(금지어, 문서 링크와 지도, 공개본 제외 파일 참조, 공개본에 넣지 않는 값([이메일, 키 형태 문자열 등](PUBLIC_EXPORT.md#공개본에서-확인하는-것)), 3D 모듈, 제3자 고지) | `./fishcut check` |
| 릴리스 확인(새 clone과 빈 data 폴더에서 `./fishcut`만으로 letterbox + dev-demo 내보내기, 데몬 재시작 뒤 같은 문서 해시. 공개 후보에서도 한 번 더) | `bash scripts/release-check.sh <체크아웃> [로그]` (설치 뒤, 임시 data 폴더, 가짜 음성, 업로드 없음) |
| 이식 시험. PR의 Ubuntu 검사가 미디어 도구 없이 실행하는 코어, 웹, 릴레이, CLI 및 데몬 시험. Mac에서도 고정 FFmpeg를 감추고 돌립니다 | `bun run test:portable` |
| macOS 기본 시험. 앱, 패키지, Proof 실행기, 저장소 도구 전반과 네이티브 미디어 시험. 컴포지터 시험은 자체 잠금 파일로 준비합니다 | `bun run test` |
| 영역별 시험. 터미널 로그에 `core`, `server`, `web`, `cli`, `desktop`, `auth-relay`, `proof-tools`, `e2e`, `native` 카테고리를 따로 표시합니다 | `bun run test:categories` 또는 `bun run test:categories -- --cloud` |
| 커밋 전 빠른 묶음. `bun run test`에서 `scripts/test-slow.txt`의 느린 파일(직렬 8초 이상 25개)만 뺍니다. 머지 전에는 위 전체를 한 번 돌립니다 | `bun run test:fast` |
| 종단 시험. Chromium, Electron, 고정 FFmpeg가 필요한 화면 및 CLI 시나리오 | `FISHCUT_E2E_REQUIRE=1 bun run test:e2e` |
| 엔진의 Python 시험(pytest, 느림). 단계마다 `start <이름>`과 `ok/FAIL <이름> (<초>s)` 줄을 바로 출력합니다. 한 단계만: `--only stage3d`. 의존성은 한 곳 `scripts/tools/tests/requirements.txt` | `./fishcut check --suites` |
| Proof(AC별 한 줄씩, 데몬을 임시 소켓과 빈 포트로 띄움) | `bash scripts/proof.sh` |

공개 저장소의 PR에서는 표준 Ubuntu 러너가 Actions 설정과 저장소 파일을 검사하고, 공개본 내보내기와 이식 시험을 실행합니다. 표준 macOS 러너는 기본 시험과 저장소 도구의 Python 시험을 실행합니다. GitHub의 Mac이 모자라면 macOS 검사(`native`)가 15분을 기다리다 시작하지 못하고 취소됩니다(`The job was not acquired by Runner`). 보낸 코드 때문이 아니며 메인테이너가 다시 돌립니다. 수동 실행에서는 **Run the Apple Silicon tests as well**로 macOS 검사를 선택합니다. 비공개 저장소에서는 GitHub 호스팅 러너를 시작하지 않습니다. 기여자는 위 표의 명령을 로컬에서 실행하고 PR에 결과를 남깁니다.

키와 게시 시험은 macOS 로그인 키체인에 시험용 항목을 쓰고 지웁니다. `premerge.sh`는 키체인을 읽지 못하면 시작하지 않습니다. 로그아웃하기 전에 열어 둔 터미널이나 SSH로 연 셸이 그렇습니다. 마지막으로 로그인한 뒤에 연 터미널에서 다시 돌립니다.

`.e2e.test.*`는 종단 시험에, `.native.test.*`는 네이티브 도구가 필요한 기본 시험에 둡니다. Ubuntu 검사에는 고정 FFmpeg도 키체인도 없습니다. 그런 것을 쓰는 시험은 이름을 `.native.test.*`로 짓거나 `scripts/test-portable.sh`의 목록에 넣습니다.

`bun run test`는 파일을 6개 작업 프로세스로 나눠 돌립니다(`FISHCUT_TEST_WORKERS`로 바꿈, 시간 초과 20초). 코어가 적은 Mac에서 브라우저나 Electron 창을 여는 시험이 시간 초과로 실패하면 `FISHCUT_TEST_WORKERS=2`로 다시 돌립니다. 코어가 3개인 GitHub의 macOS 검사도 2개로 돌립니다. 기기마다 `.cache/test-timings.json`(Git 제외)이 있으면 느린 파일부터 시작합니다(없으면 그냥 돕니다. `bun run test --update-timings`가 만듭니다). 파일끼리 임시 폴더, 포트, 프로세스를 나누지 않는 시험을 더하면 병렬에서만 실패합니다. 새 시험은 자기 임시 폴더와 빈 포트를 쓰고, 시간 초과가 필요하면 시험마다 직접 정합니다. 느린 파일 목록(`scripts/test-slow.txt`)은 가끔 다시 잽니다. 시험은 근거가 있을 때만 지웁니다(#2301). 값만 다른 반복은 특정 버그를 겨냥한 것일 수 있습니다.

- 렌더러나 공용 도구를 고쳤으면 기존 프로젝트를 `./fishcut export`로 새 파일에 내보내고 이전 결과와 `./fishcut compare`로 비교합니다. 결과가 바뀌면 의도한 변화인지 PR 본문에 적습니다.
- 스킬과 설치기를 고쳤으면 `python3 -m unittest discover -s .agents/skills/fishcut/tests -v`로 깨끗한 HOME, 링크, 이동한 체크아웃과 충돌 시 기존 파일 보존을 검사합니다. 실사용 전역 링크는 테스트에서 변경하지 않습니다.
- 보이스 클로닝 테스트는 합성 신호와 격리된 음성 저장소를 사용합니다. 타인의 녹음이나 실제 마이크를 자동 수집하지 않고 등록/실제 합성/사람 청취를 서로 다른 검증으로 기록합니다.

### 변경 종류별 검증

무엇을 고쳤는지에 따라 돌릴 층과 PR 본문에 남길 검증 기록이 다릅니다. 고친 파일의 focused 테스트부터 돌린 뒤 표의 층을 더합니다. 여러 행에 걸치면 모두 돌립니다.

| 변경 종류 | 테스트 층 | fixture와 oracle | 검증 기록 |
|---|---|---|---|
| 편집기(`apps/`, `packages/`)와 검사 도구(`scripts/proof/`) | [정적 검사](scripts/check.sh), 단위 시험, [Proof](scripts/proof.sh) | `packages/core/test/fixtures`, `scripts/proof/fixtures`, 허용치는 같은 입력 두 번과 깨뜨린 대조로 잰 값 | 명령의 결과와 AC별 PASS/FAIL 줄 |
| API 응답, CLI 출력, 화면의 `data-testid` | 바꾼 경로, 명령, 이름을 `git grep -l`로 찾아 나온 종단 시험을 모두 돌립니다. `FISHCUT_E2E_REQUIRE=1 bun test --isolate <파일>`. `bun run test`에는 종단 시험이 없고 Proof AC-5는 기능 표에 있는 파일만 돌려, 나머지 파일이 깨진 채 머지된 일이 있습니다(#2527) | 실패한 파일은 `origin/main`에서 단독으로 다시 돌려 이 변경 탓인지 가립니다 | 돌린 파일과 통과, 실패 수. `main`에서도 실패하면 그 이슈 번호 |
| 데스크톱 앱(`apps/desktop/`) | [빠른 시작](README.ko.md#빠른-시작)의 Electron 설치 뒤 `FISHCUT_E2E_REQUIRE=1 bun test apps/desktop/test`. 이 값이 있으면 Electron이 없을 때 Electron 시험이 건너뛰지 않고 실패합니다. Electron 시험 없이 머지해 창이 열리지 않는 앱이 설치된 일이 있습니다(#2369) | 실제 `main.cjs`와 preload로 띄운 숨은 창. 시험마다 임시 데몬과 데이터 폴더를 씁니다 | 시험 결과(통과, 실패 수. 건너뜀 0) |
| 공급자의 Python과 저장소 도구(`packages/core/providers/`, `scripts/tools/`, `fishcut`) | `./fishcut check --suites`(pytest 포함), 기존 프로젝트를 새 파일로 다시 내보냄 | 이전 렌더 결과. HyperFrames는 같은 입력을 GPU 모드마다 10회 이상 반복 렌더해 최소 PSNR을 먼저 잽니다(#883, `scripts/proof/heavy/hf-variance.sh`) | `./fishcut compare` 결과(MATCH/MISMATCH, 허용치를 줬다면 PSNR/SSIM)와 결과가 바뀐 의도 |
| 템플릿(`packages/core/templates/`) | `bun test packages/core/templates`, Proof AC-9 | `packages/core/templates/compositions/`, `scripts/proof/fixtures/templates` | 시험 결과와 AC-9 줄 |
| 문서 | `./fishcut check`의 document links, document map, decision log | [문서 지도](docs/document-map.md) | 검사 결과. 문서를 더하거나 옮기면 문서 지도도 고칩니다 |
| 스킬과 설치기(`.agents/skills/fishcut/`) | `python3 -m unittest discover -s .agents/skills/fishcut/tests -v` | 깨끗한 HOME과 임시 체크아웃 | unittest 결과 |
| 음성 생성과 정렬 경로 | 합성 신호의 단위 테스트. 실제 공급자 canary는 아직 없습니다(#234) | fixture의 신호는 공급자 증거가 아닙니다 | 유료 호출은 승인 뒤에만 합니다 |

## 의존성과 남의 자료

- 의존성은 이 저장소의 Apache-2.0과 함께 배포할 수 있는 MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, MPL-2.0, Unlicense 라이선스만 씁니다. AGPL이나 GPL 코드는 복사하지 않습니다. 다른 프로젝트의 설계를 참고했다면 무엇을 참고했는지 PR 본문에 적습니다.
- `bun.lock`이나 스크립트 머리말(PEP 723)의 의존성을 바꾸면 `./fishcut licenses`로 `THIRD_PARTY_NOTICES.md`를 다시 만듭니다. 허용 목록 밖의 라이선스가 나오면 그 패키지를 빼거나, 받아들일 이유를 PR 본문에 적고 `scripts/tools/fishcut_tools.py`의 `LICENSE_EXCEPTIONS`에 더합니다.
- 스크립트 머리말에서 패키지 날짜(`exclude-newer`)를 고정하면 Python도 위쪽까지 정합니다(예: `>=3.11,<3.15`). Python이 없는 컴퓨터에서는 uv가 가장 새 Python을 받는데, 그 날짜의 패키지에는 나중에 나온 Python용 배포가 없을 수 있습니다.
- `packages/core/library/`에 폰트, 아이콘, 그림, 로고를 더하면 출처를 함께 적습니다. 로고는 `packages/core/library/logos/source.json`에, 나머지는 `fishcut_tools.py`의 `ASSET_SOURCES`에 적고 `./fishcut licenses`를 돌립니다.
- 남의 코드를 가져왔다면 그 파일 머리에 출처와 라이선스를 적고 PR 본문에 알립니다.

## 브랜치와 PR

- `main`에 바로 push하지 않습니다. `main`에서 `type/설명` 브랜치(예: `feat/story-layout`, `fix/caption-timing`)를 만들고 PR로 보냅니다. type은 `feat`, `fix`, `docs`, `refactor`, `test`, `chore` 중 하나입니다.
- 커밋 메시지는 `type(범위): 설명` 형식입니다(예: `fix(render): 문장 가운데 숫자 시각 보정`).
- 주제가 다르면 PR을 나눕니다. 아직 머지되지 않은 PR 위에 쌓을 때는 PR의 base를 그 브랜치로 잡습니다.
- 공개 저장소에 보낸 PR은 그 자리에서 합치지 않습니다. 메인테이너가 비공개 개발 저장소에 옮겨 같은 검사를 하고 다음 공개본에 담습니다. 공개 저장소의 `main`은 개발 저장소에서 만든 공개본이라, 그 자리에서 합친 변경은 다음 공개본이 되돌리기 때문입니다([공개 저장소에 올리기](PUBLIC_EXPORT.md#공개-저장소에-올리기)). 그 공개본의 커밋에는 PR을 보낸 사람을 함께 만든 사람(`Co-authored-by`)으로 적고, PR에는 담긴 커밋을 알린 뒤 닫습니다.
- PR 본문에는 무엇을 왜 바꿨는지, 어떻게 검증했는지(실행한 명령과 결과), 리뷰어가 봐야 할 곳을 적습니다. 관련 이슈는 `Closes #N`으로 잇습니다.

## 기여물의 라이선스

PR로 보낸 코드와 문서는 이 저장소와 같은 Apache-2.0 라이선스(`LICENSE`)로 배포되는 데 동의한 것으로 봅니다. 바깥 기여에 CLA를 받을지는 아직 정하지 않았습니다(`docs/decisions/2026-11.md` 2026-11-13). 남의 자료를 넣을 때는 그 자료의 라이선스가 이렇게 배포되는 것을 허용하는지 먼저 확인합니다.

## 커밋하지 않는 것

- 오디오 파일: 효과음, BGM, 나레이션. 공개 export에는 개인 오디오 색인(`packages/core/library/audio/index.jsonl`)과 파형도 포함하지 않습니다. 사용자 오디오와 색인은 로컬에서 관리합니다. `.gitignore`가 wav, mp3 같은 미디어 파일을 막습니다.
- API 키는 앱 설정의 API 키에서 등록하거나 환경변수로 전달합니다. 지원하는 키 이름은 `./fishcut keys`로 확인합니다. GIPHY 검색 도구는 저장소 루트의 `.env`도 읽습니다. 이 파일은 Git에서 제외하며 키 값을 이슈, PR, 로그, 문서에 붙이지 않습니다.
- 남의 영상과 화면: 레퍼런스 영상 파일, 그 프레임과 전사, 화면 캡처, 다른 사람의 얼굴, 이름, 계정, 이메일이 보이는 화면, 남의 계정, 채널, 게시물, 영상 주소(플랫폼을 가리지 않습니다). 시험과 예시에는 [지어낸 값](PUBLIC_EXPORT.md#공개본에서-확인하는-것)을 씁니다.
- 출처를 모르는 폰트, 아이콘, 그림, 로고.
