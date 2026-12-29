# 공개본 내보내기

`./fishcut export-public <폴더>`가 이 표를 읽고, HEAD의 추적 파일 중 표에 맞는 것을 뺀 나머지로 공개본을 만듭니다. 공개본은 새 git 이력의 커밋 하나로 시작하므로 이 저장소의 이력은 따라가지 않습니다(#12).

- 경로는 저장소 루트 기준입니다. `/`로 끝나면 그 폴더 전체, `*`는 `/`를 넘지 않는 이름 일부, `**`는 여러 단계의 폴더입니다.
- 규칙마다 이유를 적습니다. 규칙을 바꾸면 `./fishcut export-public <폴더>`로 빠지는 파일 수와 크기를 먼저 확인합니다.

| 경로 | 이유 |
|---|---|
| `research/` | git이 무시하는 로컬 조사 폴더입니다. 강제로 추가해도 공개본에 들어가지 않게 막습니다. 남의 영상 전사, 프레임, 내려받은 메타데이터가 들어 있을 수 있습니다. |
| `projects/` | 옛 체크아웃 안에 남은 로컬 영상 작업 폴더입니다(git이 무시합니다). 강제로 추가해도 공개본에 들어가지 않게 막습니다. 남의 시연 영상 프레임과 화면 속 개인정보가 들어 있을 수 있습니다. |
| `prompts/` | 에이전트 대화 기록입니다. |
| `.gjc/_session-*/` | 로컬 에이전트의 실행 원장과 세션 상태입니다. 개인 경로와 실행 기록을 포함합니다. |
| `.gjc/` | 로컬 에이전트 작업 폴더 전체입니다. `.gitignore`에 있어 추적되지 않지만, 강제로 추가해도 공개본에 들어가지 않게 합니다. |
| `.gstack-redact-allowlist` | 개발 환경의 가림 처리 예외 목록입니다. 공개본에서는 쓰지 않습니다. |
| `**/.run/` | 데스크톱 앱, 편집기 서버, HyperFrames의 로컬 실행 기록과 증거물입니다. 개인 경로와 계정 상태를 포함하며 `.gitignore`에 있습니다. |
| `**/prompts/*.json` | 하위 폴더에 남은 에이전트 대화 기록입니다. |
| `packages/core/templates/guides/*/*/refs/*/` | 남은 승인 원고(`packages/core/templates/guides/styles/dev-demo/refs/approved-*/script.md`, 대본 퓨샷으로 쓰는 원문)입니다. 레퍼런스 영상에서 뽑은 원자료(전사, 프레임 시트, 메타데이터)는 저장소에 두지 않습니다. |
| `docs/private/` | 비공개 저장소에만 두는 문서입니다. 공개 문서와 결정 기록을 고치기 전의 원문, 분석 기록, 대체된 수익 모델을 담습니다(#2568, #2508). |
| `GOAL.md` | goal 작업 중에만 있는 계획 문서입니다(결과 PR이 지웁니다). 개인 체크아웃 경로를 포함합니다. |
| `progress.tsv` | goal 작업 중에만 있는 진행 장부입니다(결과 PR이 지웁니다). 개인 체크아웃 경로를 포함합니다. |
| `goal-evidence/` | goal 실행의 로그, 캡처와 보고서입니다. 개인 체크아웃 경로, 호스트 이름과 실행 기록을 포함합니다. |
| `packages/core/library/audio/index.jsonl` | 효과음 128개 중 126개의 출처를 확인하지 못했습니다(#12). 오디오 파일이 없는 공개본에서는 쓸 수 없는 메타데이터이기도 합니다. |
| `packages/core/library/audio/pack.json` | 비공개 저장소의 오디오 다운로드와 파일 해시입니다. 공개본에 팀 에셋 설치 경로를 포함하지 않습니다. |
| `packages/core/library/audio/board.html` | `packages/core/library/audio/index.jsonl`과 같은 데이터입니다. |
| `packages/core/library/audio/waves/` | `packages/core/library/audio/index.jsonl`의 파형 그림입니다. |
| `packages/core/library/logos/*.svg` | 남의 상표입니다. 받은 곳마다 이용 조건이 다르고(브랜드 가이드, 정부 상징 규정, 운영체제 아이콘), 이 저장소가 다른 사람에게 사용 권리를 줄 수 없습니다. `source.json`은 남겨 쓰는 사람이 직접 받게 합니다. |
| `packages/core/library/logos/*.png` | 위 `*.svg`와 같습니다. |
| `packages/core/library/logos/*.jpg` | 위 `*.svg`와 같습니다. |
| `apps/server/src/claude-code-enabled.json` | 이 파일이 있는 빌드에서만 AI 작업실이 이 컴퓨터의 Claude Code를 실행합니다. 다른 사람에게 주는 빌드(공개본, 릴리스 DMG)에서는 Anthropic의 확인을 받기 전까지 끕니다(#2826). |
| `packages/core/providers/visual/stage3d/kit/examples/variations.json` | 바리에이션 32컷을 옮긴 검증 자료입니다. 특정 영상의 문구, 앱 화면 문구, AutoRAG 마크 좌표가 들어 있습니다. 모듈은 이 파일 없이 돌고, 공개 예시는 같은 폴더의 `combos.json`입니다. |

## 공개본에 남겨 두는 예외

위 표는 공개본에서 **빼는** 규칙입니다. 아래는 공개본에서 `rg -n 'seungwonme|aiden|seungwonan|\.agents/'`에 걸려도 **남겨 두는** 항목입니다(#128). 개인 흔적이 아니라 필요한 고지, 제품 계약, 저장소가 소유한 경로입니다. `export-public`은 이 목록을 읽지 않으므로 표가 아니라 목록으로 둡니다(표의 행은 빼는 규칙으로 읽힙니다). 새 걸림이 나오면 아래 분류 중 하나에 들어가는지 먼저 확인하고, 들어가지 않으면 지우거나 위 표에 규칙을 더합니다.

- **라이선스와 출처 고지** (`seungwonme`): `LICENSE`, `NOTICE`의 저작권자와 `THIRD_PARTY_NOTICES.md`, `fishcut_tools.py`의 고지문 생성(`notices_text`)이 쓰는 같은 출처 문구. 벤더링한 원본의 저장소와 고정 커밋을 밝히는 것이 라이선스 조건이고 지우면 출처가 사라집니다.
- **음성 이름 `aiden`** (`aiden`): 코드와 문서의 계약 값입니다. `packages/core/providers/speech/python/tts.py`의 도움말은 Qwen3-TTS CustomVoice 공식 프리셋 이름이고, `.agents/skills/fishcut/references/voice-and-timing.md`의 프리셋 표가 이를 설명합니다. 대본 스타일 JSON(`packages/core/templates/styles/`)의 `voice.if_registered`와 이를 설명하는 문서도 같은 ID를 적으며, 등록이 없으면 적용되지 않습니다. 이름을 바꾸면 기존 스타일, 프로젝트 문서, 음성 보고서와 맞지 않게 됩니다. 이 ID의 음성 데이터는 저장소에 없고 쓰는 사람이 직접 등록합니다.
- **테스트 픽스처** (`aiden`, `.agents/`): `packages/core/providers/speech/python/tests/`, `scripts/tools/tests/`, `packages/core/providers/visual/stage3d/tests/` 안의 `aiden` 문자열은 위 음성 ID를 검증하는 입력입니다. 계약 값이 남는 한 같이 남습니다. 같은 폴더들과 `.agents/skills/fishcut/tests/`의 `.agents/` 경로도 아래 스킬 경로를 검증하는 입력입니다.
- **저장소 소유 스킬 경로** (`.agents/`): `.agents/skills/fishcut/`은 이 저장소가 가진 `fishcut` 스킬의 정본 폴더입니다. `README.md`, `CONTRIBUTING.md`, `docs/document-map.md`, `docs/production/README.md`, `fishcut`의 테스트 목록, `scripts/tools/install_skill.py`와, 제작 안내를 가리키는 `apps/`, `packages/`의 문서와 주석이 이 경로를 적습니다. 사용자 홈의 개인 스킬 폴더가 아닙니다.
- **이 문서** (`seungwonme`, `aiden`, `.agents/`): 이 예외 목록이 검색어를 그대로 적습니다.

개인 실행 기록(`.gjc/`, `**/.run/`, `prompts/`, `**/prompts/*.json`, `goal-evidence/`, `research/`, `projects/`)은 예외가 아니라 위 표에서 빠지는 대상입니다.

비공개 개발 저장소의 이슈와 PR은 링크 없이 번호만 적습니다(`#2496`). 공개본을 받은 사람은 그 저장소를 열 수 없습니다. 저장소의 이름이 필요하면 이전 개인 저장소 주소가 아니라 `NomaDamas/fishcut-dev`로 적습니다.

export 커밋의 작성자와 커미터는 호출한 사람의 git 설정과 무관하게 `fishcut <noreply@fishcut.invalid>`로 고정됩니다(`fishcut`의 `EXPORT_IDENTITY`).

## 공개본에서 확인하는 것

`./fishcut export-public <폴더> --write`는 공개본을 만든 뒤 아래를 검사하고, 하나라도 걸리면 실패합니다. 걸린 곳은 파일과 줄 번호, 종류만 출력하고 값(이메일, 키 형태 문자열)은 출력하지 않습니다.

`./fishcut check`의 「export contents」가 같은 규칙으로 체크아웃의 파일을 훑습니다. 위 표가 빼는 파일은 보지 않고, 아직 커밋하지 않은 파일은 봅니다. 내보내기는 공개 전에만 돌아서, 걸리는 값을 넣은 변경이 그대로 머지된 일이 세 번 있었습니다(#910, #1207, #2497).

- 개인 홈 폴더 경로(macOS 사용자 폴더 접두어)와 링크 대상.
- 이메일 주소. 예약 도메인(`example`, `test`, `invalid`, `localhost`)은 뺍니다. libvpx와 Opus의 `AUTHORS` 두 파일은 고정한 소스에서 확인한 경로와 SHA-256이 모두 일치할 때 원문의 저자 주소를 보존합니다. 파일이 바뀌면 모든 이메일 주소를 다시 검사합니다. 개인정보 문의 주소는 `apps/web/src/shared/lib/legal.ts` 한 파일의 정해진 값(SHA-256)만 받습니다. 사이트의 처리방침에 이미 공개된 주소입니다(#646). 다른 곳에는 이 상수를 가져다 쓰고, 주소를 바꾸면 `fishcut_tools.py`의 `PUBLISHED_CONTACTS`도 바꿉니다. `logo@2x.png` 같은 그림 파일 이름은 주소로 세지 않습니다.
- 키 형태 문자열(`sk-`, `AIza`, GitHub, Hugging Face, Slack, AWS 키, 개인 키 블록, Bearer 토큰, 키 이름에 숫자가 든 긴 값을 넣은 줄). 시험이 쓰는 `CANARY`(`sk-provider-CANARY-0001`)와 `0123456789abcdef` 표시 값은 뺍니다. 다른 모양의 가짜 값이 필요하면 시험 안에서 조각을 이어 만듭니다.
- 다른 사람의 계정, 채널, 프로필, 게시물, 영상 주소. TikTok, YouTube, Instagram, X, Threads, Reddit, LinkedIn, Freesound, Pexels, Unsplash, Pixabay와 위키미디어 사용자 문서를 봅니다. 남의 주소는 그 사람이 불쾌해할 수 있어 저장소에 남기지 않습니다(#2507, #2611).
    - 시험과 예시에는 지어낸 값만 씁니다: `fixture`, `fake`, `example`, `filler`, `synth`로 시작하는 이름, `someone`, `sample`, `author`, 한 글자를 되풀이하거나 알파벳을 차례로 적은 값(`aaaaaaaaaaa`, `abcdefghijk`). 끝에 숫자를 붙여도 됩니다.
    - 번호로만 된 주소(TikTok 영상, 사진과 소리의 번호)는 지어낸 것인지 알 수 없어 검사하지 못합니다. 시험에는 실제로 없는 큰 번호를 씁니다.
- 비공개 개발 저장소로 가는 주소. 이름만 적은 곳은 걸리지 않습니다.
- 5 MB를 넘는 파일, 공개본 안에서 돌린 `./fishcut check`.

## 공개 저장소에 올리기

공개 저장소(`NomaDamas/fishcut`)의 `main`은 이 저장소의 `main`에서 만든 공개본과 파일이 같습니다. 고칠 것은 이 저장소의 `main`에 먼저 넣고 공개본을 다시 만듭니다. 공개 저장소에서 직접 고친 파일은 다음 공개본이 되돌립니다.

PR을 여는 순간 누구나 받을 수 있고, 지워도 사본이 남습니다. 1과 2는 push하기 전에 끝냅니다.

1. 깨끗한 `main`에서 `./fishcut export-public <빈 폴더> --write`로 공개본을 만듭니다. 그 폴더에서 `bun install --frozen-lockfile`, `bash scripts/check.sh`, `bun run test:portable`, `bash scripts/release-check.sh`를 돌리고, 비밀 값을 찾는 도구(예: gitleaks)로 한 번 더 훑습니다.
2. 앞서 올린 공개본 뒤로 새로 들어온 글, 그림, 소리를 직접 봅니다. 사람의 이름과 얼굴, 실제 채널의 숫자, 직접 한 말은 위 검사가 찾지 못합니다. 볼 것은 공개 저장소의 clone에서 파일로 뽑습니다.

    ```sh
    git fetch origin
    git fetch <공개본 폴더> main
    git diff --no-color -U0 origin/main FETCH_HEAD -- '*.md' | grep '^+' > <문서 파일>
    git diff --no-color -U0 origin/main FETCH_HEAD -- . ':!*.md' | perl -CSD -ne 'print if /^\+\+\+ |^\+.*\p{Hangul}/' > <한글 줄 파일>
    git diff --numstat origin/main FETCH_HEAD | grep '^-'
    wc -l <문서 파일> <한글 줄 파일>
    ```

    첫 파일은 문서에 더해진 줄, 둘째 파일은 그 밖의 파일에 더해진 한글 줄이고, 셋째 명령은 바뀐 그림과 소리를 보여 줍니다. 두 파일을 마지막 줄까지 읽은 뒤에만 push합니다. 나눠 읽을 때는 긴 줄의 뒷부분도 자르지 않고, 읽은 줄 수를 `wc -l`의 수와 맞춥니다.
3. 공개본의 커밋은 공개 저장소의 이력과 이어지지 않습니다. 공개 저장소의 clone에서 공개본의 파일 전체를 `main` 다음 커밋 하나로 만들어 작업 브랜치에 둡니다.

    ```sh
    git fetch origin
    git fetch <공개본 폴더> main
    git branch <작업 브랜치> "$(git commit-tree 'FETCH_HEAD^{tree}' -p origin/main -F <커밋 메시지 파일>)"
    ```

    이미 연 PR에 새 공개본을 올릴 때는 `-p origin/<작업 브랜치>`로 그 위에 커밋을 하나 더 얹습니다. `main`에서 다시 만들면 강제로 push해야 합니다.

4. 그 브랜치를 PR로 올립니다. 커밋 메시지에 이 저장소의 어느 커밋에서 만들었는지 적습니다. 이슈와 PR의 번호는 적지 않습니다. 공개 저장소에서는 다른 글을 가리킵니다. `.github/workflows/`가 바뀐 공개본을 HTTPS로 push하려면 토큰에 `workflow` 권한이 있어야 합니다. `gh`의 기본 로그인에는 없으므로 `gh auth refresh -h github.com -s workflow`로 더하거나, 그 파일만 GitHub 화면에서 같은 브랜치에 커밋합니다.
5. 자동 검사가 실패하면 이 저장소에서 고치고 1부터 다시 합니다. `native`가 러너를 받지 못해 취소된 것은 실패가 아니니 그 작업만 다시 돌립니다(`gh run rerun <실행 번호> --failed`). 이식 시험이 Ubuntu에서만 실패하면 대개 키체인이나 샌드박스처럼 Mac에만 있는 것을 쓰는 새 시험입니다. 그 파일을 `scripts/test-portable.sh`의 목록에 넣습니다. 통과하면 merge commit으로 합친 뒤 `git rev-parse 'origin/main^{tree}'`가 공개본의 것과 같은지 확인합니다.
