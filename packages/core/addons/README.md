# 애드온

애드온(단어장)은 앱에 넣지 않고 데이터 폴더에 따로 설치하는 구성 요소다(#2236, #2238). 앱(DMG)만 설치한 사람도 같은 명령으로 설치하고, 앱과 체크아웃이 같은 설치본을 찾고, 앱을 업데이트해도 남는다. 고정한 판(pin)은 프로그램 폴더에 그대로 두고 설치본만 데이터 폴더에 둔다. 규칙의 정본은 `addons.json`이고, TypeScript(`index.ts`, 데몬과 CLI)와 Python(`addons.py`, HyperFrames 공급자의 `gsap_pin.py`와 `mix_audio.py`가 부른다)이 같은 파일을 읽는다. `addons.test.ts`가 두 쪽에 같은 폴더를 주고 답을 비교한다. 애드온마다 설치 명령(`install`)은 CLI 인자로만 적고, CLI가 자기가 불린 이름(`fishcut`, `./fishcut`, `bun apps/cli/main.ts`, #2248)을 앞에 붙여 알린다. 데몬의 이유 문장은 터미널 명령 `fishcut`을 쓴다.

## 자리

한 애드온의 한 판은 `<애드온 폴더>/<id>/<키>/`에 있다. 애드온 폴더는 `FISHCUT_ADDONS_DIR`, 없으면 `<데이터 폴더>/addons`이고, 데이터 폴더는 `FISHCUT_DATA_DIR`, 없으면 `~/.fishcut`이다(`packages/core/data-folder.ts`). 키는 고정한 판을 가리켜, 다른 판을 고정한 체크아웃(다른 브랜치)은 옆 자리에 설치하고 서로 덮어쓰지 않는다. `fishcut addons`가 이 데이터 폴더의 애드온과 설치 여부를 보이고(`--json`, `--data-dir`), 데몬 없이 돈다.

| id | 키 | 자리에 있는 것 | 설치 | 찾는 순서 | 설치 여부 |
|---|---|---|---|---|---|
| `hyperframes` | `<package.json이 고정한 hyperframes 판>-<sha256(package.json + bun.lock)의 앞 12자>`, 예 `0.9.16-e7c62ae31a33` | 고정 파일의 사본(`package.json`, `bun.lock`)과 `node_modules/`(약 100 MB) | `fishcut addons install hyperframes`(앱과 체크아웃 모두, 데몬 없이, 처음 한 번 네트워크). `fishcut hf`는 설치본이 없으면 설치하지 않고 이 명령을 알린다 | 애드온, 그다음 체크아웃의 개발용 설치본(`packages/core/providers/visual/hyperframes/node_modules`, 아래) | `hyperframesMissing`(실행 파일, 설치된 `hyperframes` 판, GSAP 바이트) |
| `audio-pack` | `<pack.json의 tag>-<pack.json sha256의 앞 12자>`, 예 `assets-audio-v6-4d7fb63323c2` | `sfx/`, `bgm/`: 설치한 실제 파일, 또는 `library link`가 사람의 폴더로 건 링크. 색인(`index.jsonl`)은 프로그램 폴더에 남는다 | `fishcut library install [--archive <파일>]`(비공개 Release는 gh 로그인, `addons install audio-pack`과 같다) 또는 `fishcut library link <폴더>`. 앱과 체크아웃 모두, 데몬 없이, Python 없이(`audio-pack.ts`, #2265). 지금은 Release가 없어 내려받기가 실패한다(#1668) | 색인 한 줄의 파일마다 애드온, 그다음 색인 옆(`libraryAudioFile`) | `audioPackMissing`(파일과 크기), `fishcut library check`(SHA-256) |

- 설치 여부를 묻는 함수는 애드온마다 하나이고, 이유는 한 줄로 설치할 자리와 설치 명령을 말한다. 공급자, 데몬의 컴포지션 작업, `fishcut addons`, Proof의 `hyperframes` 표시, 라이브러리 목록이 같은 함수를 부른다.
- 함수는 부를 때 환경 변수를 읽는다. 데몬은 import가 끝난 뒤 `FISHCUT_DATA_DIR`를 자기 데이터 폴더로 정하고(`apps/server/main.ts`), 작업자와 공급자 프로그램은 그 환경을 물려받는다. 그래서 데몬, 작업자, `composition-cli.ts`가 같은 애드온 폴더를 본다.
- 안내하는 명령의 이름은 읽는 쪽이 정한다(#2278). CLI는 자기가 불린 이름(`cliCommand`, 단어장 「실행 이름」)을 쓴다. 데몬, 화면, 공급자 스크립트는 CLI가 어떤 이름으로 불렸는지 모르므로 자기 프로그램 폴더의 기본 실행 이름을 쓴다: 앱(빌드 파일 `build.json`이 있는 프로그램 폴더)은 `fishcut`, 체크아웃은 `./fishcut`이다(`programCliName`, Python은 `addons.py`의 `program_cli_name`, 둘 다 `addons.json`의 `program_build_file`을 읽는다). 앱의 `fishcut`은 앱 메뉴 「터미널 명령 설치…」(`terminal_menu_install`)가 PATH에 만들어야 하므로, 앱의 데몬이 사람에게 보이는 안내(`cliAdvice`, `GET /api/library/audio`의 `install`)는 이 메뉴도 함께 알린다. `hyperframesMissing`과 `audioPackMissing`의 기본 이름도 이 규칙이라 Proof와 시험은 체크아웃에서 `./fishcut ...`을 낸다.
- 공개본에는 `pack.json`이 없어 `audio-pack`이 없다. 공개본 사용자는 자기 소리를 색인한다(`packages/core/library/README.md`).

## 공용 소리 묶음 설치

`audio-pack.ts`가 `library install`, `link`, `check`의 하나뿐인 구현이다(#2265). 앱의 CLI와 체크아웃의 `./fishcut`이 같은 코드를 부르고, 체크아웃의 Python 도구에는 묶음을 만드는 `library pack`(`scripts/tools/library_pack.py`)만 남는다. `pack.json`이 적어야 하는 `schema`, 내려받을 저장소와 옛 이름은 이 폴더의 `addons.json`에 있고 두 쪽이 같이 읽는다.

- `pack.json`의 모든 칸을 검사하고, 파일 목록이 색인(`index.jsonl`)의 id, 경로, 라이선스와 같아야 한다(`readPackManifest`).
- 설치 원천은 `--archive` 파일, 없으면 체크아웃 색인 옆의 검증된 옛 파일(복사, 네트워크 없음), 없으면 gh로 받은 Release다. Release는 옛 이름을 적은 `pack.json`이라도 비공개 개발 저장소에서만, gh가 비공개로 볼 때만 받는다. Release가 없으면 "release not found"를 원인으로 알리고, CLI가 `library link`와 `--archive`를 덧붙인다.
- 압축 파일은 크기와 SHA-256을 먼저 맞추고 스트림으로 읽는다. 일반 파일만, `pack.json`이 적은 이름마다 한 번, 적은 크기로 받고 그 밖(경로 탈출, 심볼릭 링크, 하드 링크, 중복, 다른 크기)은 쓰기 전에 거절한다. PAX 머리(긴 이름, 한글 이름)를 읽는다. 다 쓴 뒤 파일마다 SHA-256을 맞춘다.
- 애드온 자리 옆 새 임시 폴더(`.install-*`)에서 풀고 한 번에 옮긴다. 그 자리에 무엇이 있으면 바꾸지 않는다: 완전하면 그대로 쓰고, 불완전하거나 사람의 링크면 알리고 남긴다. 같은 판을 동시에 설치해 먼저 옮긴 완전한 폴더는 그대로 쓴다.
- `link`는 사람의 폴더의 `sfx/`, `bgm/`, `src/`로 링크를 걸고, 파일이 든 실제 폴더는 바꾸지 않는다. `pack.json`이 없는 체크아웃은 색인 옆에 걸고, 앱의 프로그램 폴더(`programBuild`)에는 걸지 않는다.
- 시험: `audio-pack.test.ts`(설치, 동시 설치, 압축 공격, `pack.json`, 내려받기 경로, 링크, `library_pack.py`가 만든 압축 파일 설치), `apps/cli/test/library.test.ts`(CLI의 출력과 종료 코드).

## HyperFrames 설치

`installHyperFrames`(`packages/core/providers/visual/hyperframes-install.ts`)가 고정 파일을 애드온 자리 옆의 새 임시 폴더(`.install-<키>-*`)에 복사하고, 지금 도는 bun(앱은 `bin/bun`. Finder로 연 앱의 PATH에는 bun이 없다)으로 `bun install --frozen-lockfile`를 돌린다. 실행 파일, 설치된 판, GSAP 바이트를 확인한 뒤 한 번에 `<키>`로 옮긴다. 프로그램 폴더 안에서는 아무것도 돌리지 않는다(앱에서는 서명된 앱이다). 이미 있으면 다시 설치하지 않는다. 그 자리에 판이 맞지 않는 폴더가 있으면 그대로 두고 알린다. 같은 판을 동시에 설치하면 먼저 옮긴 폴더를 쓰고 나중 것은 임시 폴더를 지운다. HyperFrames 실행 파일은 `#!/usr/bin/env node`라 렌더와 `fishcut hf`에는 PATH에 node가 있어야 한다(앱이 띄운 데몬의 PATH는 `apps/desktop/program.cjs`가 Homebrew 경로를 더하고, 터미널의 `fishcut hf`는 그 터미널의 PATH를 쓴다).

## 체크아웃의 개발용 설치본

HyperFrames는 애드온 다음에 체크아웃의 `node_modules`(고정 파일 옆)도 찾는다. 임시 데이터 폴더로 데몬을 띄우는 시험(`apps/cli/test/hyperframes-frames.e2e.test.ts`, `apps/web/test/hyperframes-frame.e2e.test.ts`)이 그 자리에 `bun install --frozen-lockfile`로 설치해 쓰기 때문이다. 설치된 `hyperframes` 판이 `package.json`과 다르면(판을 올리기 전의 설치본) 찾지 않는다. 앱에는 이 자리가 없다. `fishcut hf`(`apps/cli/src/hf.ts`)도 같은 순서로 찾고 어느 자리에도 설치하지 않는다.

## 시험과 Proof

- `FISHCUT_ADDONS_DIR`는 애드온 폴더만 바꾼다. Proof(`scripts/proof.sh`)는 데이터 폴더를 비우기 전에 이 값을 정해 내보내므로, 임시 데이터 폴더로 뜬 Proof의 데몬, `hyperframes` 사전 검사, AC-3의 `dev-demo` 빌드, AC-9의 템플릿 검사가 이 기기의 같은 애드온을 읽는다(읽기만).
- 저장소 도구의 Python 시험(`scripts/tools/tests/conftest.py`)은 이 값을 임시 폴더로 정해 이 기기의 애드온을 읽거나 쓰지 않는다.

## 옛 설치본

- HyperFrames: 체크아웃의 `node_modules`는 개발용으로 계속 찾는다. 앱이 쓰려면 `fishcut addons install hyperframes`를 한 번 실행한다. 그 뒤 체크아웃의 `node_modules`와 `.run/`은 지워도 된다.
- 공용 소리 묶음: 예전 `library install`과 `library link`는 체크아웃의 `packages/core/library/audio/sfx`, `bgm`에 링크를 걸었다(`.packs/<sha256>` 또는 사람의 폴더). 데몬은 그 파일도 계속 읽지만 애드온이 먼저다. 체크아웃의 파일이 고정 판과 맞으면 `./fishcut library install`이 내려받지 않고 데이터 폴더로 복사한다. 사람의 폴더는 `./fishcut library link <폴더>`로 데이터 폴더에 건다. 그 뒤 체크아웃의 링크와 `.packs/`는 지워도 된다. 체크아웃에 파일이 남아 있으면 빌드 스탬프가 그 파일을 세어 같은 커밋의 앱과 다른 빌드로 보인다(`apps/desktop/README.md`의 `build.json`).
