# 고정 ffmpeg

`fishcut.app`이 함께 싣고 개발도 같이 쓰는 ffmpeg와 ffprobe다(#1114, 결정은 `docs/decisions/2026-11.md` 2026-11-13 「고정한 ffmpeg를 앱에 넣고 개발에도 같은 것을 쓴다」). 저장소의 스크립트가 고정한 소스에서 macOS arm64용으로 만든다. libx264와 libx265를 연결하므로 빌드는 GPL(`--enable-gpl`, GPL-2.0-or-later)이다.

## 파일

| 파일 | 내용 |
|---|---|
| `pin.json` | 정본. FFmpeg와 연결하는 라이브러리 하나하나의 버전, 소스 주소, sha256, configure 옵션, 라이선스 파일, 넣은 이유. `verified`는 고정할 때 sha256을 공식 출처와 어떻게 맞춰 봤는지다 |
| `licenses/` | 각 소스의 라이선스 원문(빌드 폴더의 `licenses/`와 같은 파일, `licenses.test.ts`가 맞춰 본다). `./fishcut licenses`가 `THIRD_PARTY_NOTICES.md`의 "앱에 함께 넣는 프로그램"을 `pin.json`과 이 폴더로 만들고 GPL 2.0 전문을 싣는다. `pin.json`의 라이선스 파일을 바꾸면 빌드한 뒤 `licenses/`를 빌드 폴더의 것으로 바꾼다 |
| `audio.ts` | 고정 ffmpeg로 소리를 다루는 한 곳: 파일을 PCM으로 읽기(`decodePcm`, `decodeAudioSources`)와 `ebur128` 측정(`measureFile`, `measureBlocks`가 통합 음량, 음량 범위, true peak, 최대 순간 음량을 한 번에 읽고, `parseEbur128`이 그 출력을 읽는다). 내보내기(`apps/server/src/export/audio.ts`)와 `capcut loudness`(`apps/cli`)가 같이 쓴다. 다른 곳에 같은 읽기나 측정을 다시 쓰지 않는다. 이 파일의 `runCapture`(프로그램 하나를 돌려 종료 코드, 표준 출력, 오류 글을 받는다)는 소리 밖에서도 데몬의 ffmpeg와 ffprobe 실행이 같이 쓴다: 내보내기의 `apps/server/src/export/ffmpeg.ts`와 표지, 파생 미디어, 미디어 캐시, 조각 미디어 작업(#1973) |
| `rotation.ts` | 영상 파일의 표시 행렬이 요구하는 돌림(`displayRotation`)과 보이는 크기(`shownSize`)를 ffprobe 화면 스트림에서 읽는 한 곳. 휴대폰 클립은 3840x2160으로 저장하고 행렬이 세우며, CapCut은 보이는 2160x3840을 적는다(#1882). 서버의 미디어 측정(`apps/server/src/media-cache.ts`)과 `capcut asset add`, `capcut insert`(`apps/cli`)가 같이 쓴다. 다른 곳에 같은 규칙을 다시 쓰지 않는다 |
| `scripts/ffmpeg/build.sh` | 빌드 스크립트. `pin.json`만 읽고, 라이브러리는 모두 정적 연결해 두 프로그램이 macOS 시스템 라이브러리와 프레임워크만 쓴다(빌드 끝에 `otool -L`로 확인) |

`./fishcut ffmpeg <하위 명령>`이 `scripts/ffmpeg/build.sh`를 부른다.

| 명령 | 하는 일 |
|---|---|
| `./fishcut ffmpeg build` | 소스를 받고(없을 때만) 빌드한다. 같은 빌드 id가 이미 있으면 아무것도 하지 않고 폴더만 알린다. 이 기기(MacBook Pro M5 Pro, 18코어)에서 약 2분 |
| `./fishcut ffmpeg fetch` | 고정한 소스를 소스마다 새 빈 폴더에 받고 sha256을 맞춰 본다. 다르면 멈춘다 |
| `./fishcut ffmpeg id`, `dir` | 빌드 id(`<ffmpeg 버전>-<pin.json + build.sh의 sha256 앞 12자리>`)와 그 빌드 폴더 |
| `./fishcut ffmpeg bundle <파일.tar.gz>` | 대응 소스 묶음(모든 소스 tarball, `build.sh`, `pin.json`, 다시 빌드하는 법). 릴리스에 올리는 것은 `scripts/ffmpeg/release-source.sh` |

- 받은 소스와 빌드는 체크아웃 밖 `$FISHCUT_FFMPEG_CACHE`(기본 `~/.cache/fishcut/ffmpeg`)의 `sources/`, `builds/<빌드 id>/`에 둔다. 같은 기기의 worktree가 빌드 하나를 같이 쓴다. 빌드는 매번 새로 만드는 비공개 폴더(`mktemp -d`, 이름은 무작위, 권한 700, 빌드하는 사람 소유)에서 하고 스크립트가 끝나면 지운다. 같은 기기의 다른 사용자가 그 폴더를 먼저 만들거나 심볼릭 링크로 다른 곳을 가리키게 해서 빌드를 바꾸거나 지우는 곳을 돌릴 수 없게 하려는 것이다. 폴더가 본인 소유, 권한 700, 심볼릭 링크 아님이 아니면 멈춘다.
- 빌드 폴더: `bin/ffmpeg`, `bin/ffprobe`, `licenses/<소스 이름>/`(각 소스의 라이선스 전문), `build-info.json`(빌드 id, 소스와 sha256, 컴파일러, SDK), `buildconf.txt`(`ffmpeg -buildconf`), `version.txt`(`ffmpeg -version`).
- 빌드 도구: Xcode(clang, macOS SDK), make, cmake, meson, ninja, pkg-config. 앞의 넷은 Homebrew(`brew install cmake meson ninja pkgconf`). 스크립트는 아무것도 설치하지 않고 없으면 이름을 알리며 멈춘다. pkg-config는 빌드 폴더의 라이브러리만 보게 하고(`PKG_CONFIG_LIBDIR`) Homebrew의 라이브러리를 연결하지 않는다.
- 무작위 빌드 경로는 프로그램에 들어가지 않는다. 라이브러리는 `-ffile-prefix-map=<빌드 폴더>=/fishcut-ffmpeg`로 경로를 바꾸고, FFmpeg은 configure 줄(`ffmpeg -version`이 그대로 보여 준다)에 빌드 폴더 경로 없이 상대 경로(`../../../prefix`)만 준다. 그래서 같은 소스와 같은 Xcode면 같은 프로그램이 나온다(2026-11-15 이 기기에서 서로 다른 비공개 폴더와 캐시 폴더로 두 번 빌드해 `ffmpeg`, `ffprobe`의 sha256이 같았다). 컴파일러와 SDK 버전은 `build-info.json`에 남는다.

## 부르는 쪽

어느 호출부도 ffmpeg와 ffprobe를 PATH에서 찾지 않는다. `callers.test.ts`(`bun test packages/core`, Proof AC-1)가 추적하는 코드 파일을 모두 읽어, 명령 자리에 맨 이름 `ffmpeg`, `ffprobe`가 있으면(argv 첫 칸, `which`, `onPath`, 셸의 명령 자리, 대체값) 실패한다. 찾는 규칙은 `path-callers.ts`다.

| 호출부 | 쓰는 것 |
|---|---|
| TypeScript, JavaScript(데몬, 내보내기, CLI, 공급자, 시험, Proof) | `index.ts`의 `FFMPEG`, `FFPROBE`. 공급자의 `available()`은 `ffmpegMissing()` |
| 프로그램이 따로 도는 곳(내보내기 Electron 페이지, 합성기 측정 페이지) | 작업 파일의 `ffmpeg` 칸(데몬이 `FFMPEG`를 적는다) |
| Python 공급자와 저장소 도구 | 환경 변수 `FISHCUT_FFMPEG`, `FISHCUT_FFPROBE`(없으면 그 이름을 담은 문자열이라 실행이 그 이유로 실패한다. 직접 실행하는 `scripts/tools/giphy_search.py`, `capture_boxes.py`, `pii_scan.py`는 일을 시작하기 전에 두 값을 확인하고 어느 값이 없는지 또는 어느 경로에 파일이 없는지와 읽을 `scripts/ffmpeg/env.sh`를 한 줄로 알리고 멈춘다. 문구는 `scripts/tools/pinned_ffmpeg.py` 한 곳에 있다) |
| 셸 스크립트 | `"$FISHCUT_FFMPEG"`, `"$FISHCUT_FFPROBE"`. 스스로 도는 스크립트는 `scripts/ffmpeg/env.sh`를 읽는다 |
| 남의 프로그램(HyperFrames, ManimGL, demucs, whisper) | 환경의 PATH 맨 앞에 붙은 빌드의 `bin` 폴더. yt-dlp는 `--ffmpeg-location` |

환경은 `ffmpegEnv()`가 만든다. 데몬(`apps/server/main.ts`)과 `bun test`(`scripts/test-preload.ts`)는 시작할 때 자기 환경에 넣고(`useFfmpegEnv`), `LocalProvider`는 프로그램마다 넣는다. `./fishcut`의 저장소 도구와 Proof(`scripts/proof.sh`)는 `scripts/ffmpeg/env.sh`로 넣는다. 빌드가 없으면 `ffmpegMissing()`이 `./fishcut ffmpeg build`를 알린다.

## 들어간 것

| 소스 | 버전 | 라이선스 | 쓰는 곳 |
|---|---|---|---|
| FFmpeg | 9.0.2 | GPL-2.0-or-later(이 구성) | 모든 영상, 소리 처리 |
| x264 | stable `b35605ac` | GPL-2.0-or-later | H.264 인코딩 |
| x265 | 4.3 (8비트) | GPL-2.0-or-later | HEVC 인코딩 |
| libvpx | 1.17.0 | BSD-3-Clause | VP9 알파 인코딩과 디코딩 |
| opus | 1.6.1 | BSD-3-Clause | WebM의 Opus 소리 |
| dav1d | 1.5.4 | BSD-2-Clause | AV1 디코딩 |
| LAME | 4.0 | LGPL-2.0-or-later | MP3 인코딩 |

macOS 쪽은 VideoToolbox(`hevc_videotoolbox`, HEVC 알파), AudioToolbox, Secure Transport(https 입력), zlib, bzip2, iconv를 켠다. 그 밖의 자동 감지는 끈다(`--disable-autodetect`). 무엇을 왜 넣었는지는 `pin.json`의 `why`다.

## 고정 빌드 바꾸기

1. `pin.json`의 버전, 주소, sha256(공식 출처의 서명이나 체크섬으로 확인하고 `verified`에 적는다), 옵션을 고친다.
    - 주소는 macOS의 `curl`로 받아지는 것만 쓴다. 받아 둔 소스가 있으면 내려받지 않으므로 빈 캐시로 확인한다: `FISHCUT_FFMPEG_CACHE=<빈 폴더> ./fishcut ffmpeg fetch`. 인증서를 새 인증 기관의 것으로 바꾼 서버는 브라우저와 Linux에서는 열려도 Mac의 `curl`에서는 막힐 수 있다(#2917).
2. `./fishcut ffmpeg build`로 빌드한다. `pin.json`이나 `build.sh`가 바뀌면 빌드 id가 바뀌어 새 폴더에 빌드한다.
3. Proof(`bash scripts/proof.sh`)가 새 빌드로 통과한 뒤에만 머지한다(`docs/decisions/2026-11.md` 2026-11-13).

## 앱

`apps/desktop/stage.ts`가 이 체크아웃의 빌드 폴더를 프로그램 폴더의 `ffmpeg/`(앱의 `Contents/Resources/fishcut/ffmpeg/`)로 복사하고, 빌드가 없으면 `./fishcut ffmpeg build`를 알리며 멈춘다. `build/adhoc-sign.cjs`가 `ffmpeg`, `ffprobe`를 따로 ad-hoc 서명한 뒤 앱 전체를 서명하고 둘 다 `codesign --verify --strict`로 확인한다. 앱 안에서는 `PROGRAM_ROOT/ffmpeg`가 있으므로 캐시를 보지 않는다.

## 의무

- FFmpeg는 별도 프로그램(명령줄, 파이프)으로만 부른다. Fishcut 코드에 libav*를 연결하지 않는다.
- 앱과 `THIRD_PARTY_NOTICES.md`에 GPL 전문과 연결한 코덱의 고지를 함께 낸다.
- 릴리스마다 대응 소스 묶음과 빌드 스크립트를 함께 올린다(`scripts/ffmpeg/release-source.sh`).
- 열린 것: H.264/AAC 코덱 특허 라이선스는 유료 배포 전에 확인한다(`docs/decisions/2026-11.md` 2026-11-13).
