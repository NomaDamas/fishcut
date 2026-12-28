# current Proof 실행기

current(`apps/*`, `packages/*`)의 Proof(goal current의 Proof B, goal current-finish의 Proof C)와 정적 검사를 돌리는 도구다. `scripts/tools/`와 `./fishcut`은 건드리지 않는다. AC-9..AC-13은 v1을 current로 옮기고 지운 결과를 보므로 저장소 상태를 읽는다(쓰지 않는다).

| 하는 일 | 명령 |
|---|---|
| Proof: AC-1..AC-14를 한 줄씩 | `bash scripts/proof.sh` (일부만: `bash scripts/proof.sh 1 AC-3 13`) |
| 정적 검사: biome, 패키지별 tsc, 의존 방향, UI 아이콘, 예시 포스터, 단어장 | `bash scripts/check.sh` |
| 이 도구 자체의 시험 | `bun run test:proof` |
| 의존 방향만 | `bun scripts/proof/lib/check-deps.ts [--root <폴더>]` |

## Proof 실행기

`scripts/proof.sh`는 `scripts/proof/checks/ac-<n>.sh`(bash) 또는 `ac-<n>.ts`(bun)를 AC마다 하나씩 돌리고 stdout에 AC당 한 줄만 쓴다.

- `PASS AC-n <요약>`: 검사가 0으로 끝났다. 요약은 검사가 stdout에 마지막으로 쓴 줄이다.
- `FAIL AC-n <이유>`: 검사가 0이 아니게 끝났다. 이유는 stdout의 마지막 줄, 없으면 stderr의 마지막 줄, 없으면 `exit code N`이다. 시간 초과는 `timed out after Ns`다.
- `FAIL AC-n not implemented`: 검사 파일이 없다.
- 14줄이 모두 PASS일 때만 종료 코드 0이다. 인자로 AC를 고르면 부분 실행이라 stderr에 알리고, 정식 Proof는 인자 없는 실행이다.
- 실패한 검사의 마지막 15줄은 stderr에 나온다. 그 외 stderr 출력은 모두 자세한 내용이다.

여러 실행이 같은 검사를 돌릴 때는 시작 직후 stderr에 출력되는 `run=` 경로로 구분한다. `logs=` 폴더의 `ac-<번호>.out`, `ac-<번호>.err`가 그 실행의 검사 출력이다. `waiting-for-lock`은 잠금을 요청한 상태다. 해당 실행에서 `running`이 나온 뒤에만 그 줄의 `work=` 경로에서 진행 상황을 읽는다. 예를 들어 AC-5의 시험 기록은 그 경로의 `tagged-tests.log`다. 다른 실행의 임시 폴더에서 같은 이름의 파일을 찾지 않는다. `passed`와 `failed`는 검사별 종료 상태다. 최종 판정은 같은 실행의 stdout과 종료 코드로 확인한다. 종료 후에도 경로를 보존하려면 시작 전에 `FISHCUT_PROOF_KEEP=1`을 지정한다.

검사 파일이 받는 것:

| 환경 변수 | 뜻 |
|---|---|
| `FISHCUT_PROOF_ROOT`, `FISHCUT_PROOF_LIB` | 저장소 루트, `scripts/proof/lib`. 검사는 루트에서 돈다 |
| `FISHCUT_PROOF_TMP`, `FISHCUT_PROOF_WORK` | 이번 실행의 임시 폴더, 이 AC 전용 작업 폴더 |
| `FISHCUT_PROOF_AC` | AC 번호 |
| `FISHCUT_DAEMON_URL`, `FISHCUT_DAEMON_SOCKET`, `FISHCUT_DAEMON_PORT`, `FISHCUT_DAEMON_HEALTH`, `FISHCUT_DAEMON_TOKEN` | `daemon` 표시가 있을 때만. `HEALTH`는 `/health` 응답 본문(빌드 id). `TOKEN`은 실제 데몬이 시작마다 뽑아 `<data>/daemon.json`(0600)에 쓴 토큰이고, 포트로 보내는 요청은 모두 `Authorization: Bearer $FISHCUT_DAEMON_TOKEN`을 붙여야 한다(없으면 401). 토큰을 쓰지 않는 가짜 데몬에서는 빈 값 |

검사 파일 머리의 주석(`# proof: heavy daemon`, ts는 `// proof: ...`)으로 필요한 것을 알린다.

- `heavy`: 무거운 작업 잠금 래퍼로 감싸서 돌린다. 래퍼는 `FISHCUT_PROOF_HEAVY_LOCK`이 가리키는 스크립트다. 값이 비어 있으면 감싸지 않는다. 설정하지 않으면 저장소의 `lib/with-heavy-lock.sh`를 쓴다(`lib/heavy.sh`). 이 래퍼의 잠금은 `FISHCUT_HEAVY_LOCK`이 가리키는 폴더이고 기본은 `$HOME/.cache/fishcut-heavy.lock`이다. 같은 잠금을 쓰는 무거운 작업끼리 차례를 기다리므로, 함께 도는 작업자에게는 같은 값을 준다. 다른 무거운 명령도 `bash scripts/proof/lib/with-heavy-lock.sh <명령>`으로 감싼다. 래퍼가 잠금을 잡고 검사를 시작시키는 순간에 검사 제한 시간이 재기 시작하므로, 잠금을 기다린 시간은 `FISHCUT_PROOF_CHECK_TIMEOUT`에 들어가지 않는다. 잠금 대기는 따로 `FISHCUT_PROOF_LOCK_WAIT_TIMEOUT`초(기본 7200, 0은 제한 없음)까지만 기다리고, 넘으면 검사를 멈추고 `FAIL AC-n waited Ns for the heavy lock`을 낸다.
- `daemon`: 첫 `daemon` 검사 전에 데몬을 시작한다. 임시 폴더 안의 Unix 소켓과 빈 `127.0.0.1` 포트로 띄우고 `GET /health`를 30초(`FISHCUT_DAEMON_HEALTH_TIMEOUT`) 기다린다. 실패하면 그 검사는 `FAIL AC-n daemon did not start: <이유>`가 된다. 데몬은 실행 끝까지 한 대를 쓴다. 표시가 없는 검사에는 데몬을 띄우지 않는다.
  - 시작 명령은 `FISHCUT_DAEMON_CMD`(`{socket}`, `{port}`, `{data}`를 치환, 저장소 루트에서 실행)이다. 기본값은 실제 데몬 `bun apps/server/main.ts --socket {socket} --port {port} --data-dir {data}`(`apps/server/README.md`)이고, `/health`는 `build_id`(git sha 앞 12자리 + 시작 시각 ms)를 담은 JSON이다. `apps/server/main.ts`가 없는 체크아웃에서는 그 이유를 적고 실패한다. 기본 명령으로 실제 데몬이 뜨는지는 `tests/server-daemon.test.ts`가 본다.
- `hyperframes`: 고정 HyperFrames가 설치돼 있어야 하는 검사(AC-9). 잠금과 데몬보다 먼저 `lib/hyperframes-ready.ts`가 HyperFrames 공급자의 설치 검사(`hyperframesMissing`, `runtime.json`의 실행 파일과 그것이 담은 GSAP)를 부르고, 없으면 검사를 돌리지 않고 `FAIL AC-n <그 한 줄>`을 낸다. 그 줄은 설치 폴더, 빠진 파일, 설치 명령 `./fishcut addons install hyperframes`를 담는다(Proof는 체크아웃에서 돌므로 프로그램 폴더의 실행 이름이 `./fishcut`이다, #2278). 설치 명령의 정본은 공급자의 `HYPERFRAMES_INSTALL_HINT`(`packages/core/addons/addons.json`의 설치 인자 앞에 프로그램 폴더의 실행 이름을 붙인 것)이고, 새 체크아웃의 준비 단계는 `README.md`의 설치 절이다. 설치본은 데이터 폴더의 애드온이므로 `scripts/proof.sh`는 `FISHCUT_DATA_DIR`를 비우기 전에 이 기기의 애드온 폴더를 `FISHCUT_ADDONS_DIR`로 정해 두고, 검사와 임시 데이터 폴더의 데몬이 같은 설치본을 찾는다. `FISHCUT_PROOF_HYPERFRAMES_RUNTIME`은 다른 `runtime.json`을 검사한다(실행기 시험).

종료 때(정상, 실패, INT, TERM 모두) 실행 중인 검사, 데몬과 그 자식 프로세스를 TERM, 5초 뒤 KILL로 멈추고 임시 폴더를 지운다. `FISHCUT_PROOF_KEEP=1`이면 폴더를 남기고 경로를 stderr에 적는다. 검사 하나는 `FISHCUT_PROOF_CHECK_TIMEOUT`초(기본 1800, 0은 제한 없음, `heavy` 검사는 잠금을 잡은 뒤부터 잰다)를 넘기면 자식까지 멈춘다. 이 제한을 재는 감시 프로세스(`sleep` 포함)는 검사가 끝나면(통과, 실패, INT, TERM 모두) 함께 멈추므로 실행이 끝난 뒤 남지 않는다. 임시 폴더 기준 경로는 소켓 경로 한도(104바이트) 때문에 짧아야 하므로 `TMPDIR`가 64자를 넘으면 `/tmp`를 쓴다.

현재 `checks/`에는 `ac-1.sh`부터 `ac-14.sh`까지 있다(AC-14는 아래 "AC-14 흐름 판정 검사", AC-4, AC-5는 아래 "AC-4, AC-5 검사", AC-7은 "AC-7 화면만으로 쇼츠"). AC-1은 `bun test packages/core` 통과에 더해 document, commands, history, planner 각각을 다루는 시험 파일이 있어야 통과한다(스모크 시험 하나로 통과하지 못하게). AC-2는 합성기 측정(`bench/compositor/bench.ts --picked`)을 고른 후보로 돌리고 재생, 탐색, 미리보기 = 내보내기, 한글, 알파 숫자를 한 줄로 낸다(`heavy`, 약 30초, 결과와 방법은 `bench/compositor/RESULTS.md`). AC-3은 아래 "AC-3 내보내기 검사", AC-6은 아래 "AC-6 데몬과 CLI 경계 검사"다. AC-9..AC-13은 아래 "AC-9 템플릿 검사"부터 "AC-13 정리 검사"까지다. AC-8은 데몬과 CLI만으로 3D 공급자 시나리오를 돈다(`heavy daemon`, Blender EEVEE, python3, uv, libvpx-vp9가 있는 ffmpeg 필요. 기존 Unity 경로는 `FISHCUT_AC8_MODEL=blocks-kit bash scripts/proof.sh 8`로 별도 검증). 두 컷 kit 장면(`packages/core/providers/visual/stage3d/tests/fixtures/3d-alpha/cuts.json`)으로 `visual3d.render`를 부르고 시작 직후 컷마다 자리 표시 조각이 있는지, 끝난 뒤 컷마다 알파 video 에셋(파일 sha256, libvpx로 디코드한 알파 최솟값 < 255, 최댓값 > 0, 선택된 모델과 공급자)인지 본다. 컷 1을 사람으로 다듬고, 옮기고, 음량 0.4로 바꾼 뒤 `visual3d.regenerate_cut`이 렌더하는 동안 같은 조각에 자리 표시가 보이는지, 끝난 뒤 같은 조각에 새 에셋이 들어가고 편집이 남았는지, 컷 2는 그대로인지 본다. 검사 파일이 없는 AC는 `not implemented`다.

### AC-3 내보내기 검사

`checks/ac-3.sh`(`heavy daemon`, 실제 음성으로 약 2분)는 실행기가 띄운 데몬에 CLI만으로 붙어(`FISHCUT_SOCKET`, `--no-start`) 프로젝트 하나를 만들고 검사한다(`lib/export-check.ts`).

- 프로젝트(기본): letterbox + dev-demo 쇼츠를 CLI만으로 만든다(`fixtures/dev-demo/build.sh`). `create --frame letterbox`, 6줄 대본(제목이 첫 줄, 이 시료용으로 쓴 글), `frame.set_title`(위 제목 2줄, 흰 제목 카드, 카드 효과음을 단어에 묶음, #830), 화면 그림 5장(`make-screens.ts`가 Playwright Chromium과 저장소 Pretendard로 그린 1080x900 PNG)을 줄에 묶고 `script.estimate`(계획 시각), `speech synthesize`(한국어 기본 모델과 목소리: Supertonic 3 `M1`, #866, 속도 8.5)와 `speech align`(whisper), `subtitles.build`, BGM을 끝까지 깔고 `style check`가 통과해야 한다. 실패하면 AC-3 실패다. BGM `bgm_009`와 효과음 `sfx_026`은 이 체크아웃이나 주 체크아웃의 `packages/core/library/audio`(git 무시)에 있으면 프로젝트 안으로 복사하고(저장소에는 넣지 않는다), 없으면 조용한 합성음 BGM을 쓰고 효과음 없이 만들며 로그에 남긴다. `DEV_DEMO_TTS=fake`는 모델 없이 가짜 음성 공급자로 만든다(데몬에 `FISHCUT_PROVIDER_MODULES=<저장소>/packages/core/providers/test/fake-speech.ts`가 실려 있어야 한다. 실행기 데몬은 실행기의 환경을 물려받는다).
- `FISHCUT_AC3_SOURCE=fixture`: 예전 시료 프로젝트(`fixtures/ac-3/build-project.sh`: `make-media.sh`가 만든 H.264 클립과 그 소리, VP9 알파 클립, PNG, 한글 글자(rise 효과, 외곽선), 0 dBTP를 넘는 음악. 모든 에셋은 자리 표시 + `media.probe`로 넣는다).
- `FISHCUT_AC3_PROJECT`: 이미 만든 프로젝트 폴더(데몬이 열 수 있어야 한다)와 요약에 쓸 이름 `FISHCUT_AC3_LABEL`. 요약 줄 맨 앞에 어느 프로젝트를 썼는지 적는다.
- 검사: CLI `export --wait`로 두 번 내보내고, ffprobe(1080x1920, 오디오 스트림, 컨테이너/영상/소리 길이가 문서 길이와 한 프레임 안), true peak(ffmpeg ebur128, 두 파일 모두 -1 dBTP 이하), 미리보기와 프레임 비교.
- 미리보기 비교 범위: [내보내기 검사기](lib/export-check.ts)는 [서버 렌더러](../../apps/server/src/export/render.ts)를 `preview` 모드(화면 `<canvas>`, 디코드 미리 읽기 4)로 두 번 실행해 받은 무손실 FFV1과 데몬 내보내기를 비교한다. 이 경로는 같은 `Planner`와 `drawPlan`을 쓰지만, 제품 웹 편집기의 캔버스 픽셀을 직접 읽어 내보내기와 비교하는 검사는 아니다. 제품 웹 미리보기는 [FrameRenderer](../../apps/web/src/shared/lib/compositor/frame-renderer.ts)가 맡고, 별도의 [웹 편집기 시나리오](../../apps/web/test/editor-scenario.ts)를 [웹 종단 시험](../../apps/web/test/editor.e2e.test.ts)에서 실행한다. 그 시험은 시료의 재생/탐색 프레임 계획 해시가 core Planner와 같은지, 캔버스 픽셀이 ffmpeg로 디코드한 원본 프레임과 허용치 안에서 같고 앞뒤 프레임은 허용치 밖인지 검사한다. 이 근거만으로 제품 웹 캔버스와 내보내기의 직접 픽셀 일치를 판정하지 않는다.
- 허용치는 H1 방법(`tolerance.ts`)으로 그 자리에서 잰다. 미리보기 두 번, 데몬 내보내기 두 번, 미리보기 대 내보내기가 잡음이고, 깨뜨린 내보내기(한 프레임 늦음, 2px 이동, 알파 에셋이 있으면 알파 버림. 같은 `exportVideo`에 `faults`를 준 것)가 허용치 밖이어야 한다. 잰 허용치는 AC-2가 잰 미리보기 = 내보내기 허용치(PSNR 30dB, `bench/compositor/RESULTS.md`)보다 느슨하면 안 된다(`MIN_PSNR_FLOOR_DB`). 깨진 내보내기가 자기 허용치를 스스로 낮추지 못하게 하려는 바닥이다. 비교 시각은 문서 전체에 고르게 퍼진 프레임 가운데 6곳과, 보이는 조각이 들어오는 곳(컷, 자막이 바뀌는 곳) 가운데 고르게 고른 6곳의 직전 프레임과 첫 프레임이다(`changeTimes`). 컷 사이에 화면이 멈춰 있는 쇼츠는 고르게 퍼진 프레임만으로는 한 프레임 어긋난 내보내기를 가려내지 못한다(dev-demo 쇼츠에서 대조 '한 프레임 늦음'이 허용치 안에 들어왔다). 이 대조(`late_frames: 1`)는 프레임 k 자리에 k + 1을 그리므로 바뀌기 직전 프레임에서 드러난다.
- 시료 측정(2026-11-08, ffmpeg 9.0.2, Electron 45.0.0):

| 쌍 | 최소 PSNR (dB) | 최소 SSIM | 평균 절대차 최대 | 허용치 안 |
|---|---|---|---|---|
| 미리보기 두 번 | 100 | 1 | 0 | 예 |
| 내보내기 두 번 | 100 | 1 | 0 | 예 |
| 미리보기 대 내보내기 | 34.42 | 0.9978 | 1.906 | 예 |
| 대조: 한 프레임 늦음 | 18.54 | 0.9543 | 6.571 | 아니오 |
| 대조: 2px 이동 | 20.8 | 0.943 | 5.291 | 아니오 |
| 대조: 알파 버림 | 12.87 | 0.925 | 15.842 | 아니오 |

허용치: PSNR >= 32dB, SSIM >= 0.994, 평균 절대차 <= 2.44. true peak -1.5 dBTP(PCM 믹스 -1.8, 첫 AAC -0.6 -> 이득 -0.7에서 -0.8 -> 이득 -1.2에서 -1.5), 길이 차이 0프레임.

dev-demo 쇼츠 측정(2026-11-08, MacBook Pro M5 Pro, 실제 Qwen3-TTS + whisper): 만들기 54초(합성 38초, 정렬 14초, 단어 107개 일치율 0.99), 문서 32.02초, `style check` 통과(첫 그림 변화 2.06초, 최장 그림 유지 7.18초, 자막 24개 평균 1.19초). AC-3: 길이 차이 0.341프레임, true peak -4.2 dBTP(이득 조정 없음), 미리보기 대 내보내기 최소 PSNR 40.89dB, 허용치 PSNR >= 38dB, SSIM >= 0.996, 평균 절대차 <= 1.47, 대조 2/2 거절(알파 에셋이 없어 알파 대조는 없다). 한국어 기본이 Supertonic 3 `M1`로 바뀐 뒤(2026-11-10, #866): 문서 32.32초, 길이 차이 0.539프레임, true peak -5.9 dBTP, 미리보기 대 내보내기 최소 PSNR 40.85dB, 허용치 평균 절대차 <= 1.49, `style check` 통과.

`heavy/`에는 AC 검사가 아닌 무거운 단독 실행이 있다. `heavy/speech-smoke.sh`는 실제 Supertonic 3 `M1`(한국어 기본, #866. 이름은 이 영상의 읽기로 정한다, #2193)과 Qwen3-TTS가 각각 한국어 두 줄을 합성하고 whispermlx가 정렬한다(무거운 작업 잠금 아래, 가중치가 없으면 이유를 적고 건너뜀). 2026-11-08 이 기기에서 합성 12.3초, 정렬 12.2초, 단어 대응 100%였다(Qwen3-TTS). 2026-11-09 Supertonic 3 `M1`은 "Claude Code와 Codex API 3만원" 포함 두 줄에 합성 3.5초, 정렬 8.5초, 단어 대응 86%였다(MacBook Pro). `heavy/hf-render-smoke.sh`는 실제 고정 HyperFrames로 시료 컴포지션을 MP4와 알파 WebM으로 렌더하고 ffprobe로 읽는다(각 약 6초). `heavy/hf-variance.sh`는 HyperFrames 공급자의 GPU 모드별 반복 렌더 차이를 잰다(#883, 시료마다 잠금을 따로 잡는다). 폴더를 주지 않으면 시험용 컴포지션 `caption-card` 하나를 잰다.

### AC-6 데몬과 CLI 경계 검사

`checks/ac-6.sh`는 실행기가 임시 데몬을 띄운 뒤 `apps/cli/test/cli-daemon.e2e.test.ts`를 실행한다. CLI가 데몬에 연결해 프로젝트를 만들고, 편집 명령과 실행 취소를 적용하고, 프로젝트를 다시 열 수 있는지 확인한다. 테스트는 실행기의 임시 데이터 폴더와 소켓만 사용한다.

### AC-9 템플릿 검사

`checks/ac-9.sh`(`heavy daemon hyperframes`) -> `lib/template-check.ts`. 실행기가 띄운 데몬에 CLI만으로 붙는다.

1. 목록: CLI `templates list --json`(단어장의 말로 화면 틀 `frames`와 대본 스타일 `styles`를 낸다)이 `fixtures/template-catalog.json`의 화면 틀 7종과 대본 스타일 11종(v1의 7종, 10종에 #998의 list-card, top-list)을 모두 내야 한다. 두 목록은 이 데이터 파일 하나에만 있다. 파일 경로가 아니라 CLI로 읽는다. 답에 `frames`와 `styles` 목록이 없으면 실패다(옛 키 이름은 읽지 않는다, #1020). 대본 스타일마다 적은 틀(`frames`)이 목록의 쌍이다.
2. 기준 목록: `fixtures/templates/manifest.json`(row 0이 v1로 렌더해 담은 기준, 경로는 그 폴더 기준). 모든 쌍이 `ok`여야 하고(`reference-render-failed`는 그 쌍 이름으로 실패), 데이터 파일의 틀과 대본 스타일이 모두 어느 쌍에 쓰여야 하며, 기준 목록의 쌍과 CLI 목록의 쌍이 같아야 한다. `status`가 `sample`인 쌍(기준을 담은 뒤에 만든 대본 스타일 `tap-skit`)은 `reference` 대신 `sample`을 갖고 기준과 견주지 않는다. 예시 포스터만 쓰는 쌍이라 3~5와 요약의 `<total>`에서 빠지고(`buildSamplePair`가 포스터 렌더 때 CLI만으로 만든다), `sample`이 없으면 이 목록 검사가 그 쌍 이름으로 실패한다.
3. 쌍마다 새 current 프로젝트를 CLI만으로 만든다(`buildPair`): `create --frame`, `script.set`(쌍의 대본 줄), 쌍의 나레이션 파일을 틀의 나레이션 트랙에(자리 표시 + `media.probe`, 그다음 `segment.set_source`로 파일 길이 전체. `media.probe`는 조각 길이를 제안하지 않아 자리 표시의 1초가 남는다, row 54), 쌍에 `bgm`이 있으면 그 곡, 틀에 카드 효과음(`audio.card_sfx`)이 있으면 그 소리(나레이션처럼 파일 길이 전체), 쌍의 reference 화면 그림(`<쌍>/project/scenes.json`의 `seg:<줄>` image 사건)을 화면 영역에, 틀에 제목 트랙이 있으면 `frame.set_title`(쌍의 `title`, 없으면 첫 줄을 반으로 나눔)과 화면 그림의 단어 닻(그 줄 첫 단어부터 다음 그림 줄 첫 단어까지, 마지막은 끝 단어 + `title.tail_us`), 그다음 `script.set_word_times`(쌍의 `words`, 없으면 줄의 시작과 끝을 단어 길이로 나눔), `subtitles.build`, BGM을 끝까지(1초 페이드), 쌍의 reference 프로젝트에 `manim/scene.py`가 있으면(`diagram--manim-dark`) 그 폴더를 current 프로젝트에 복사하고 reference 큐(`script/cues.json`의 `L1:99%` 꼴, `referenceCueAnchor`)를 단어 닻으로 바꿔 `manim.render`를 틀의 화면 트랙에 0초부터 영상 끝까지 부른다(실제 ManimGL). 단어 시각은 닻을 건 뒤에 넣는다(닻 먼저 순서도 그대로 동작한다). `segment.set_anchors`는 묶는 순간 잰 단어 시각이 있으면 조각을 바로 옮기고(#1043), 단어에 시각이 아직 없으면 묶기만 해서 묶인 화면 그림이 자리 표시 시각에 남는다(`packages/core/templates/README.md` "대본 스타일 검사").
    - HyperFrames 화면 틀(`composition`이 있는 틀: canvas, product-stage, #947 row 13): `create --frame`이 작업 `composition.start`로 `hf/`를 시작했는지 보고, 그 위에 쌍의 reference 컴포지션(`<쌍>/project/hf`)을 덮어쓴다. current로 옮기면서 자막(`window.TL.captions.lines`)을 비우고 믹스 `<audio id="mix">`를 빼고, 틀의 프레임 수가 30이 아니면 루트에 `data-fps`를 붙인다(`currentComposition`). 그다음 `job composition.render --wait`로 화면 트랙에 클립 하나를 놓는다. 화면 그림, 제목은 없다. 대본 줄이 없는 쌍(motion-graphics)은 `script.set`, 단어 시각, 자막을 건너뛰고, 자막 트랙이 없는 틀(product-stage)은 자막을 건너뛴다. 나레이션이 없는 쌍(`narration: null`)은 나레이션 파일을 놓지 않는다.
    - fullscreen(컴포지션이 없는 틀, row 15 #411): 쌍의 reference 컴포지션(`<쌍>/project/hf`)을 current 프로젝트의 `hf/`로 복사하고, 시작 파일이 가져왔을 글꼴(Pretendard)과 고정 버전 GSAP을 넣는다(`compositionAssets`). 화면 영상 `hf/assets/video/main.mp4`는 reference 기준을 만들 때와 같은 `fixtures/templates/fullscreen-source.json`(seed를 고정한 ffmpeg `gradients`)으로 만든다(`fullscreenSource`). 그다음은 위 HyperFrames 화면 틀과 같다(`currentComposition`, `composition.render`).
    - 화면 틀에 `composition.tool`이 있으면(`list-card`) `buildCompositionPair`가 만든다. 제목, 자막, 화면 그림은 없고 대본, 나레이션, BGM, 단어 시각까지는 같다. 그다음 쌍의 reference 입력 파일(`<쌍>/project/script/list.json`, `script/lines.json`, `assets/cards/`, 틀의 `composition.inputs`)을 프로젝트에 두고 `job composition.build`, 효과음 파일(`hf/assets/audio/sfx.wav`)을 `trk_sfx`에 놓고 `job composition.render`(화면 트랙, 0초)를 돌린다. 나레이션과 효과음은 파일 길이만큼 재생한다. 이 틀의 대본 스타일 검사는 길이, 컴포지션 클립, 나레이션, BGM이다.
    - 소리는 라이브러리 기준 경로다. `bgm.path`(`packages/core/library/audio/index.jsonl`의 `path`, 이 색인은 공개본에 없다)와 카드 효과음 id를 이 체크아웃의 `packages/core/library/audio`, 그다음 주 체크아웃의 같은 폴더(git이 무시하는 소리 파일, 읽기만)에서 찾는다(AC-3의 `build.sh`와 같은 순서). BGM 파일이 없으면 AC-3처럼 조용한 합성음을 깔고 로그에 남긴다. 효과음이 없으면 빼고 로그에 남긴다.
4. 두 번 내보내고(`export --wait`) ffprobe(1080x1920, 오디오, 컨테이너/영상/소리 길이가 문서 길이와 한 프레임 안), true peak -1 dBTP 이하, 대본 스타일 검사(`style check --style <스타일>`)가 통과해야 한다.
    - 나레이션이 들리는지(`lib/audible-span.ts`, row 54): 첫 내보내기와 쌍의 나레이션 파일을 mono 16kHz로 풀고, 나레이션 앞 10초에서 찾은 시차 하나(+-`audio.max_lag_ms`, 100ms)로 맞춘 뒤 `audio.window_s`(0.25초) 창으로 자른다. 나레이션 RMS가 `audio.speech_floor_db`(-40dBFS) 이상인 창(말하는 창)마다 두 파형의 상관 제곱 r²(나레이션이 current 에너지에서 차지하는 몫, 음량과 무관)이 `audio.min_r2` 이상이면 들린다. 들리지 않는 첫 발화 창부터 마지막 발화 창까지 경과한 시간이 `audio.max_quiet_run_s`(2초)를 넘으면 실패다. 두 창 사이의 쉼은 경과 시간에 포함하고, 앞뒤의 쉼은 제외한다. 발화가 들리는 창에서 구간이 끝난다. 이 값들도 `fixtures/template-tolerance.json`의 `audio` 한 곳에만 있다. 나레이션이 없는 쌍(motion-graphics, 음악과 효과음만)은 보지 않는다. 음량 비교로는 가리지 못한다: `fact-narration--letterbox`의 BGM은 나레이션보다 3-8dB만 낮아, 1초 뒤 나레이션이 빠진 내보내기도 끝까지 나레이션의 12dB 안에 있었다. ffprobe의 소리 길이 검사도 끝까지 이어지는 BGM으로 통과했다.
5. 프레임은 두 질문으로 나눠 본다(GOAL.md 결정 "AC-9 reference comparison"). 프레임은 시각마다 프레임 번호(`round(t x fps)`, row 0이 `select=eq(n,k)`로 고른 프레임)를 한 번의 디코드로 뽑아 기준 PNG 크기로 줄이고(`reference.scale`, lanczos, row 0과 같다) 무손실 띠 영상(FFV1, k번째 프레임이 k초)으로 묶어 비교한다. current 문서가 기준 시각보다 짧으면 그 시각은 비교하지 못하므로 길이 차이로 실패한다.
    1. current 잡음(goal current 방법, `tolerance.ts`): current 내보내기 두 번이 같은 입력 두 번이고, 깨뜨린 내보내기(한 프레임 늦음, 2px 이동. AC-3과 같은 `exportVideo`의 `faults`)가 허용치 밖이어야 한다. 시각은 아래 안정 프레임과 current 문서의 변화 앞뒤 프레임(`changeFrames`, 6곳)이다. 한 프레임 늦은 내보내기는 화면이 멈춘 안정 프레임에서는 같아 보이므로 변화 앞뒤가 있어야 드러난다. 잰 허용치가 AC-3의 바닥(`MIN_PSNR_FLOOR_DB` 30dB)보다 느슨하면 실패다. PSNR 바닥은 여기에만 쓴다.
    2. reference 배치 일치(안정 프레임만): 기준 목록의 시각 가운데 모든 변화 시각에서 `guard_frames`(3) 프레임 이상 떨어지고 움직이는 구간 밖인 것만 비교한다. 변화 시각은 current 문서의 보이는 visual 조각 시작과 끝(컷, 제목 카드 끝, 자막 덩어리 경계, 화면 교체), 쌍의 줄 시작과 끝, 줄의 첫 단어 시작과 끝 단어 끝, reference 제목 카드 끝(`<쌍>/project/assets/visual/title_card.json`의 `dur`)이다. 움직이는 구간은 키프레임이 있는 조각(제목 카드)의 구간이다. 움직임의 세부는 프레임으로 맞추지 않는다. reference 기준 대 current 내보내기(두 번 모두)의 최악 프레임이 평균 절대 차이 `reference.max_mean_abs` 이하, SSIM `reference.min_ssim` 이상이어야 한다. PSNR은 보지 않는다(reference 대 current는 안정 프레임에서도 16dB 안팎). 깨뜨린 대조는 다른 대본 스타일의 reference 기준(같은 화면 틀의 쌍이 있으면 그 쌍, 시각마다 가장 가까운 기준 프레임)이고 이 한계 밖이어야 한다. 안정 프레임이 `min_stable_frames`(3)보다 적으면 판정하지 못하므로 실패다. 이 값들(`guard_frames`, `min_stable_frames`, `reference.max_mean_abs`, `reference.min_ssim`)은 `fixtures/template-tolerance.json` 한 곳에만 있다.

쌍은 `FISHCUT_AC9_JOBS`개(기본 2)씩 따로 폴더에서 돌고, 쌍마다 걸린 시간을 stderr에 적는다. `FISHCUT_AC9_ONLY=<id,...>`는 일부 쌍만(부분 실행), `FISHCUT_AC9_MANIFEST`는 다른 기준 목록이다. 최종 Proof에서는 두 변수를 무시하고 정본 목록의 모든 기준 렌더 쌍을 검사한다. 요약 줄은 `<n>/<total> pairs ok`, 실패하면 첫 실패 이유(목록 문제가 먼저)다.

reference 한계를 정한 측정(`dev-demo--letterbox`, 2026-11-10, 이 기기, ffmpeg 9.0.2). PSNR은 reference 대 current가 안정 프레임에서도 최소 16.3dB라(자막 묶음 경계, reference 그림의 움직임) 쓰지 않는다. 평균 절대 차이와 SSIM은 reference 대 current와 다른 스타일 사이에 간격이 있다.

| 비교 | 프레임 | 최소 PSNR (dB) | 최소 SSIM | 평균 SSIM | 평균 절대차 평균 | 평균 절대차 최대 | reference 한계 안 |
|---|---|---|---|---|---|---|---|
| reference 대 current, 안정 프레임(6.47, 10.77, 15.1, 23.73, 28.03, 32.37초) | 6 | 16.30 | 0.9055 | 0.9387 | 4.41 | 8.25 | 예 |
| reference 대 current, 나머지 기준 프레임(줄 시작, 직전, 카드) | 16 | 3.61 | 0.5319 | 0.8649 | 20.95 | 113.45 | 비교하지 않음 |
| 대조: reference 대 `fact-narration--letterbox` reference(같은 틀, AC-9가 쓰는 대조) | 6 | 13.30 | 0.8088 | 0.8180 | 17.20 | 18.64 | 아니오 |
| 대조: reference 대 `post-story--letterbox` reference | 6 | 12.81 | 0.7916 | 0.8087 | 17.83 | 19.39 | 아니오 |
| 대조: reference 대 `twist-tale--letterbox` reference | 6 | 13.25 | 0.7445 | 0.7591 | 22.00 | 23.74 | 아니오 |
| 대조: reference 대 다른 틀의 reference 7쌍 | 6 | 2.11~12.62 | 0.0563~0.4893 | | | 24.35~171.52 | 아니오 |
| 참고: reference 대 한 프레임 늦은 current | 6 | 16.30 | 0.9055 | 0.9387 | 4.41 | 8.25 | 예(current 잡음에서 거절) |
| 참고: reference 대 2px 이동한 current | 6 | 16.01 | 0.8942 | 0.9241 | 5.20 | 8.83 | 예(current 잡음에서 거절) |

current는 같은 쌍을 위 `buildPair`로 만든 것이다(reference 나레이션 FLAC, reference 단어 시각 104어절, 그림 11장, BGM `bgm_009`, 카드 효과음 `sfx_026`). 안정 프레임에서 남는 차이는 자막 덩어리 경계(v1은 "끝에서 천천히 줄어들어요", current는 "깔리고 끝에서". 끊는 규칙이 다르고 reference 경계는 기준 목록에 없다)와 reference 화면 그림의 천천히 커지는 움직임(`kb_in`)이다. 배치, 글꼴, 제목, 자막 상자는 같다. 한 프레임 늦은 current와 2px 이동한 current는 안정 프레임에서 reference 한계 안이라, 이 둘은 reference 비교가 아니라 current 잡음(위 5.1)에서 거절된다.

#1040에서 옮긴 쌍(2026-11-10, 이 기기, 같은 방법). 모두 reference 대 current 최악값이 위 dev-demo보다 작아서 한계는 그대로다. fact-narration, post-story, twist-tale은 화면 기준을 지키게 다시 만든 기준이다(`fixtures/templates/README.md`).

| 쌍 | 안정 프레임 | reference 대 current 평균 절대차 최대 | reference 대 current SSIM 최소 | 대조(다른 스타일) 평균 절대차 / SSIM | reference 한계 안 |
|---|---|---|---|---|---|
| `tips--post-app` | 5 | 6.288 | 0.9305 | 170.52 / 0.0561 (`dev-demo--letterbox`) | 예, 대조는 아니오 |
| `fact-narration--letterbox` | 6 | 2.684 | 0.9648 | 19.699 / 0.8014 (`dev-demo--letterbox`) | 예, 대조는 아니오 |
| `post-story--letterbox` | 6 | 2.311 | 0.9703 | 18.719 / 0.7948 | 예, 대조는 아니오 |
| `twist-tale--letterbox` | 5 | 2.327 | 0.9685 | 23.967 / 0.7433 | 예, 대조는 아니오 |

#947 row 13에서 옮긴 HyperFrames 쌍(2026-11-10, 이 기기, 같은 방법, 같은 한계). 컴포지션은 쌍마다 한 번 렌더하고 그 클립을 두 번 내보내므로, current 잡음(내보내기 두 번)에는 HyperFrames 렌더의 흔들림이 들어가지 않는다. 그래서 row 11이 메모한 "HyperFrames 렌더 10회 이상의 최소 PSNR" 한계는 이 검사에 쓰지 않는다(row 11은 2D software 렌더에서 최소 55dB를 쟀다). 렌더가 흔들려도 reference 비교는 위 평균 절대차와 SSIM 한계로 본다.

| 쌍 | 안정 프레임 | reference 대 current 평균 절대차 최대 | reference 대 current SSIM 최소 | 대조(다른 스타일) 평균 절대차 / SSIM | current 잡음: 한 프레임 늦음 / 2px 이동 PSNR | reference 한계 안 |
|---|---|---|---|---|---|---|
| `explainer--canvas` | 6 | 4.676 | 0.9525 | 154.524 / 0.2321 (`dev-demo--letterbox`) | 19.67 / 22.79 dB, 둘 다 밖 | 예, 대조는 아니오 |
| `motion-graphics--product-stage` | 8 | 0.293 | 0.9945 | 27.166 / 0.2253 (`dev-demo--letterbox`) | 29.44 / 23.63 dB, 둘 다 밖 | 예, 대조는 아니오 |

explainer 쌍에 남는 차이는 자막이다(v1은 말하는 단어를 강조하고 끊는 자리가 대본의 `breaks`다. current는 한 색 글자와 `subtitles.build`의 덩어리). product-stage는 자막이 없어 v1과 거의 같다. 길이는 canvas 32초, product-stage 15초이고, 쌍마다 만들기, 렌더, 내보내기 두 번, 비교까지 95~170초다.

한계: 평균 절대차 최대 <= 13, SSIM 최소 >= 0.85. reference 대 current 최악값(8.25, 0.9055)과 가장 가까운 다른 스타일 대조(평균 절대차는 `fact-narration` 18.64, SSIM은 `post-story` 0.7916)의 가운데를 반올림했다. row 0이 1080x1920 원본 크기에서 잰 값(reference 대 current SSIM 최소 0.928)으로 고른 후보 0.9는, AC-9가 비교하는 기준 크기(0.5배)에서는 current 최악값과 0.0055밖에 떨어지지 않고, 2px 이동만으로도 그 아래로 내려간다(0.8942). 그래서 기준 크기에서 다시 잰 값으로 정했다. 한 쌍만 잰 값이므로 다른 쌍이 옮겨지면 같은 방법으로 다시 재서 이 표와 데이터 파일을 함께 고친다.

실제 쌍의 current 잡음(같은 실행): 내보내기 두 번 PSNR 100dB(같은 바이트), 한 프레임 늦음 6.51dB / SSIM 0.7135 / 평균 절대차 65.84, 2px 이동 23.64dB / 0.9613 / 2.267로 둘 다 허용치(PSNR >= 98dB) 밖이다. 만들기, 내보내기 두 번, 대조 둘, 비교까지 약 45초다.

나레이션 한계를 정한 측정(2026-11-10, 이 기기, ffmpeg 9.0.2). "고치기 전"은 row 54 수정 전 goal 커밋 af070091에 이 검사만 얹은 것이고 문서의 나레이션 조각이 1초다. "고친 뒤"는 나레이션이 파일 길이 전체다. 내보내기 두 번은 같은 값이다.

| 쌍 | 말하는 창 | r² 최소 | r² 중앙값 | 0.05 미만 창 | 가장 긴 들리지 않는 구간 | 판정 |
|---|---|---|---|---|---|---|
| `fact-narration--letterbox` 고치기 전 | 162 | 0 | 0.000 | 158 | 42.5초(1초부터) | 실패 |
| `tips--post-app` 고치기 전 | 153 | 0 | 재지 않음 | 149 | 39.75초(1초부터) | 실패 |
| `fact-narration--letterbox` 고친 뒤 | 162 | 0.084 | 0.694 | 0 | 0초 | 통과 |
| `tips--post-app` 고친 뒤 | 153 | 0.086 | 0.757 | 0 | 0초 | 통과 |

나레이션이 빠진 창의 r²는 최대 0.023(`fact-narration--letterbox` 고치기 전, 1.25초 뒤 157창, 중앙값 0.0004), 나레이션이 있는 창은 최소 0.084다. 한계 0.05는 둘 사이(기하 평균 0.044를 올림)다. 한계 0.3으로 재면 고친 뒤에도 조용한 말 끝(-28..-38dBFS)이 BGM에 묻힌 창 14-16개가 걸렸다(가장 긴 구간 0.75초). 시차는 두 쌍 모두 0ms다. 검사는 쌍마다 약 0.5초다. `tests/audible-span.test.ts`가 합성음으로 1초에서 끊긴 나레이션(무음 뒤, 같은 크기의 BGM 아래 둘 다 실패), 조용한 BGM 아래, 3dB 낮은, 30ms 늦은 나레이션(통과)을 확인한다.

fullscreen 쌍(2026-11-10, row 15 #411, 이 기기, ffmpeg 9.0.2, `FISHCUT_AC9_ONLY=what-if--fullscreen,hey-claude--fullscreen,explainer--fullscreen`). 안정 프레임 6곳(explainer는 8곳), 내보내기 두 번이 같은 바이트(PSNR 100dB), 깨뜨린 내보내기 둘이 허용치 밖이다. 나레이션은 what-if 2/212창, hey-claude 0/116창, explainer 0/111창이 r² 0.05 아래이고 가장 긴 구간은 0.25초다. 걸린 시간은 여러 번 돈 범위다(잠금 대기 제외, 다른 작업과 겹치면 길어진다). 10여 번 가운데 두 번 `composition.render`가 렌더 중간(14%, 36%)에 실패했고 다시 돌리면 통과했다. 작업의 오류 글을 남기지 않아 원인은 모른다. 지금은 실패한 작업의 `error`를 요약 줄에 옮긴다.

| 쌍 | reference 대 current 평균 절대차 최대 | reference 대 current SSIM 최소 | 대조(다른 스타일) | 한 프레임 늦음 | 2px 이동 | 걸린 시간 |
|---|---|---|---|---|---|---|
| `what-if--fullscreen` | 6.043 | 0.9322 | `hey-claude--fullscreen` 30.405 / 0.7758, 밖 | 21dB / 0.9471 | 27.04dB / 0.975 | 182-240초 |
| `hey-claude--fullscreen` | 4.25 | 0.9524 | `what-if--fullscreen` 18.808 / 0.8445, 밖 | 22.75dB / 0.9592 | 28.26dB / 0.9781 | 124-255초 |
| `explainer--fullscreen` | 5.576 | 0.9371 | `hey-claude--fullscreen` 18.108 / 0.8527, 밖 | 19.7dB / 0.9411 | 25.73dB / 0.9717 | 120초 |

current 잡음 측정(시료 `fixtures/make-sample.sh`, 시각 0.1/0.3667/0.5/0.9초, 기준 크기 0.5배, ffmpeg 9.0.2). 같은 입력의 내보내기 두 번은 같은 바이트라 허용치가 PSNR >= 98dB, SSIM >= 0.997, 평균 절대차 <= 0.05가 되고, 두 대조가 밖이다. 둘째 내보내기가 한 프레임 늦으면 허용치가 바닥 30dB보다 느슨해져 실패한다(`tests/template-check.test.ts`가 매번 확인하고, 두 번 재서 숫자가 같은지도 본다).

| 쌍 | 최소 PSNR (dB) | 최소 SSIM | 평균 절대차 최대 | 허용치 안 |
|---|---|---|---|---|
| 내보내기 두 번 | 100 | 1 | 0 | 예 |
| 대조: 한 프레임 늦음 | 20.58 | 0.905 | 4.749 | 아니오 |
| 대조: 2px 이동 | 16.86 | 0.5796 | 13.71 | 아니오 |
| 깨진 내보내기(둘째가 한 프레임 늦음) | 20.58 | 0.905 | 4.749 | 허용치 PSNR >= 18dB가 바닥 30dB보다 느슨해 실패 |

### AC-10 정본 모듈 검사

`checks/ac-10.sh`는 문서, 명령, 실행 취소 기록의 정본 모듈 시험을 한 번에 실행한다.

```sh
bun test packages/core/document packages/core/commands packages/core/history
```

세 모듈의 시험이 실패하면 AC-10도 실패한다. 이 검사는 프로젝트 파일이나 외부 레퍼런스를 읽거나 바꾸지 않는다.

### AC-11 편집기 하나 검사

`checks/ac-11.sh`(`heavy`, 네 가지를 모두 돌리고 실패 수와 첫 이유를 낸다).

1. 저장소 루트에 reference 편집기 폴더(editor)가 없다.
2. reference 편집기를 가리키는 말이 없다(`lib/one-editor-check.ts refs`). 패턴(reference 편집기 폴더 경로, reference 전용 `./fishcut` 편집기 하위 명령, post/hf/short 세 reference 편집기의 이름, v1의 Studio와 그 서버, v1의 에디터 CLI 안내 문서), 대상 파일, 뺄 곳은 `fixtures/reference-editor-refs.json`이 정본이다. 패턴을 이 문서에 그대로 적으면 이 문서가 걸리므로 적지 않는다. 대상은 git이 아는 `*.md` 전부이고 `research/`, `projects/`, `goal-evidence/`, `docs/decisions.md`, `GOAL.md`와 `>` 인용 줄(옛 기록)은 뺀다. 결과는 `경로:줄: 패턴 id 일치`다.
3. `./fishcut <명령> --help`가 `bun apps/cli/main.ts <명령> --help`와 같다(`help`, 프로그램 이름은 `<cli>`로 맞춘다. 맞추는 이름은 데이터 파일의 것과, CLI가 도움말에 실행 이름(단어장)으로 적는 부른 `./fishcut`의 경로와 `fishcut`이다(#2248). 명령 목록은 같은 데이터 파일).
4. AC-3 흐름을 `./fishcut`으로 돈다: `./fishcut --data-dir <임시> health`가 이 검사만의 데몬을 띄우고(가짜 음성 공급자 `packages/core/providers/test/fake-speech.ts`를 싣는다), `fixtures/dev-demo/build.sh`를 `DEV_DEMO_CLI=./fishcut`, `DEV_DEMO_TTS=fake`로 돌려 `style check`까지 통과해야 한다. 끝나면 그 데몬을 멈춘다.

시험용 손잡이: `FISHCUT_AC11_FISHCUT`은 3, 4의 `./fishcut` 대신 쓸 실행 파일, `FISHCUT_AC11_PARTS`는 돌릴 부분(기본이자 Proof는 `dir refs help flow`)이다. 부분 실행은 실제 검사한 수와 항목을 출력한다. 최종 Proof는 두 변수를 무시하고 저장소의 `./fishcut`으로 네 항목을 모두 검사한다.

시험(`tests/one-editor-check.test.ts`): 패턴마다 데이터 파일의 시료 줄은 걸리고 대조 줄은 어느 패턴에도 걸리지 않는다. 인용 줄, 파일 고르기, 시료 저장소(걸림)와 대조 저장소(깨끗함), current CLI를 부르는 `./fishcut`(같음)과 다른 프로그램(다름). 실행기로 `ac-11.sh`의 3, 4를 돌려 current CLI인 `./fishcut`은 PASS, 다른 프로그램은 두 부분 모두 FAIL인지도 본다(약 10초).

2026-11-09: 4/4 실패. reference 편집기 폴더(추적 파일 954개), reference 편집기 언급 1037곳(53개 파일), `./fishcut` 도움말 5/5 다름, `./fishcut --data-dir`를 reference CLI가 모른다. `./fishcut`을 current로 바꾸는 일과 지우는 일은 이후 행이다.

### AC-12 단어장 검사

`checks/ac-12.sh` -> `lib/glossary-check.ts`(혼자 돌릴 수 있다: `bun scripts/proof/lib/glossary-check.ts [--rows]`). `bash scripts/check.sh`도 같은 명령을 돌린다.

- `docs/glossary.md`의 `## 검사 규칙` 표 하나만 읽는다: `| 쓰지 않는 말 | 대신 쓸 말 | 범위 | 예외 |`. 다른 표의 "쓰지 않는 말" 칸은 뜻 조건이 붙은 글이라 읽지 않는다. 표가 없거나 열이 다르거나 범위가 문서, 화면 문구, CLI 도움말, 식별자가 아니면 실패다. 표의 내용(어떤 말을 막을지, 왜)은 단어장이 정한다(행 4, #1020).
- 범위마다 어느 파일을 어떻게 읽는지는 `fixtures/glossary-rules.json`이다. 문서는 Markdown(`>` 인용 줄과 `코드 표시`는 뺀다), 화면 문구(`apps/web`)와 CLI 도움말(`apps/cli`, `./fishcut`)은 코드의 문자열과 JSX 글자만, 식별자는 코드 줄 전체의 이름을 camelCase, snake_case, kebab-case, 경로 조각으로 나눠 조각이 같을 때 걸린다. `research/`, `projects/`, 단어장 자체, `docs/decisions.md`, 남의 레퍼런스 원자료(`packages/core/templates/guides/styles/*/refs/`), row 0이 reference 그대로 담은 기준 프로젝트(`fixtures/templates/*/project/`)와 v1만의 경로(편집기 폴더, reference CLI `fishcut`, reference 편집기 문서 렌더러)는 보지 않는다. v1만의 경로는 행 5가 지우거나 current로 바꾸며, 그때 이 목록에서 뺀다. 한글 말은 더 긴 한글 낱말 안에서는 걸리지 않고 조사가 붙어도 걸린다.
- 예외 칸: 코드 표시 하나에 하나. 정규식이면 그 줄에서 일치한 곳을 지운 뒤 찾고, `path:<glob>`이면 그 파일은 그 줄을 검사하지 않는다. 칸 안의 막대는 `\|`로 쓴다(GitHub Markdown 표와 같다).
- 걸린 줄에 대신 쓸 말도 있으면 `alias?`를 붙인다. 이름을 바꾼 식별자를 객체 키, 내보내기, CLI 옵션, JSON 필드, 경로로 남긴 별칭이다(goal 결정 "호환 처리도 안해도됨").
- 단계 어휘(#1887): 위 표 말고 하나를 더 본다. 검사하는 저장소에 `packages/core/templates/structure-vocabulary.json`이 있으면 그 파일의 역할과 장치마다 단어장 표 줄이 하나씩 있어야 한다. 줄의 식별자 칸에 `role: <id>`나 `devices: <id>`가 있고 첫 칸(표제어)이 파일의 `term`과 같아야 하며, 파일에 없는 id를 가리키거나 한 id를 두 줄이 가리키면 안 된다. 어긋남은 문제(problem)로 알리고 걸린 말과 같이 실패다(`--rows`는 이 검사를 하지 않는다). 파일이 없는 저장소(시험용 시료)는 건너뛴다.
- 출력: 걸린 곳마다 `경로:줄: 말`(stderr), 요약 `0 hits` 또는 `<n> hits (<많은 말>) in <파일 수> files`.

시험(`tests/glossary-check.test.ts`, 시험용 단어장과 범위 파일 `tests/fixtures/glossary/`): 표 읽기와 표 문제, 실제 단어장의 표, 이름 조각 나누기, 시료 줄 8개 걸림(별칭 둘 포함), 대조 줄 10개 안 걸림(정규식 예외, 경로 예외, 조각이 아님, 허용 구절, 문자열 밖, 더 긴 낱말, 인용, 코드 표시, 뺀 파일과 폴더), 시료 저장소(종료 코드 1)와 대조 저장소(`0 hits`, 종료 코드 0), 표 없는 단어장(실패), 칸 안의 `\|`, 단계 어휘(실제 단어장과 실제 어휘가 맞음, 시료 표는 통과, 줄 없음과 다른 표제어와 파일에 없는 id와 두 번 가리키는 id는 문제, 표 밖 코드 표시는 줄이 아님).

2026-11-09 씨앗 4줄(`format`, `formats`, `template` 식별자, `후킹` 문서): 976곳(`format` 537, `template` 328, `formats` 78, 별칭 의심 23), 140개 파일. 행 4(#1020)가 표를 16줄로 채우고(줄마다 이유는 단어장) 이름을 바꾼 뒤 0곳.

### AC-13 정리 검사

`checks/ac-13.sh` -> `lib/cleanup-check.ts`. `gh`로 읽기만 한다(쓰기 없음). 저장소, goal 시작일, 추적 이슈, 외부 이슈 목록은 `fixtures/cleanup.json`이다(GOAL.md는 결과 PR에 실리지 않는다).

1. 열린 이슈 = 외부 목록 + 추적 이슈 + 추적 이슈의 하위 이슈(행마다 하나). 추적 이슈는 goal 브랜치(`goal_branch`)가 GitHub에 있는 동안(goal이 도는 중)이나 결과 PR이 열려 있을 때만 열려 있어도 된다. goal capcut-flow(#1118)부터의 값이다. goal current-finish(#947)에서는 하위 이슈와 goal 브랜치 조건 없이 외부 목록과 결과 PR만 보았다.
2. goal 시작일 이후 닫힌 이슈마다 닫기 흔적: 닫은 커밋, 닫은 PR, 또는 닫은 시각 10분 전부터 하루 뒤 사이의 댓글.
3. 열린 PR은 모두 goal의 것이다. 작업자 PR(base가 `goal/`로 시작, `goal_worker.py`가 goal 브랜치로 여는 PR)은 몇 개든 되고, 그 밖의 PR은 하나 이하이며 head가 `goal/`로 시작하거나 `FISHCUT_AC13_RESULT_BRANCH`이거나 본문이 추적 이슈를 닫는다(`Closes #1118`, `goal_pr.py`의 결과 PR).

`fixtures/cleanup.json`의 `external_prs`(goal 밖 세션이 연 PR 번호)와 `other_goal_branches`(다른 goal의 브랜치, 예: `goal/capcut-render`)는 3번에서 세지 않는다. PR의 base나 head가 `other_goal_branches`에 있거나 번호가 `external_prs`에 있으면 그 goal의 것이 아니라 남의 것으로 본다(요약 줄에 `external n`). 둘 다 없으면 예전과 같다. 이유: 한 goal이 끝나고 다음 goal이 같은 브랜치 트리에서 시작할 때(2026-11-18 capcut-render -> reference-remake) 앞 goal의 작업자 PR이 `goal/` 접두사 때문에 새 goal의 것으로 잘못 세이는 것을 막는다.

`gh` 답은 `$FISHCUT_PROOF_WORK/gh-snapshot.json`에 남고, `FISHCUT_AC13_SNAPSHOT`이면 저장한 답을 읽는다. 추적 이슈의 하위 이슈와 goal 브랜치는 GraphQL 한 번으로 읽는다(`subIssues`, `goalBranchExists`). 시험(`tests/cleanup-check.test.ts`)은 만든 `gh` 답으로 시료(통과)와 대조(외부 밖 이슈, 닫힌 외부 이슈, 흔적 없이 닫음, 두 번째 PR, 결과 PR 없는 추적 이슈, 하위 이슈가 아닌 열린 이슈, goal 브랜치가 없어진 뒤의 추적 이슈, 작업자 PR 옆의 엉뚱한 PR)를 본다.

2026-11-09: 외부 밖 열린 이슈 54개, 결과 PR 없는 #947, goal 밖 열린 PR 6개. 닫힌 36개는 모두 흔적이 있다.

2026-11-14(goal capcut-flow 행 1): 외부 목록 19개(#301은 2026-11-13에 닫혀 빠졌고, goal 밖에서 진행하는 게시 인증 작업 #1120, #1121이 2026-11-14에 들어왔다), 추적 이슈 #1118, goal 브랜치 `goal/capcut-flow`, goal 시작일 2026-11-13.

2026-11-18(goal reference-remake 행 12, #1433): goal capcut-render(#1294)에서 넘겨받았다. 추적 이슈 #1386, goal 브랜치 `goal/reference-remake`, goal 시작일 2026-11-18. #1294와 열린 하위 이슈, 다른 세션의 열린 이슈는 외부 목록으로, goal/capcut-render의 PR과 다른 세션의 PR(#1415, #1420, #1430)은 `other_goal_branches`, `external_prs`로 옮겼다.

### AC-14 흐름 판정 검사

쇼츠 흐름(가져오기 -> 조각 편집 -> 자막 -> 음악 -> 내보내기 창)과 고급 패널의 단계마다 CapCut식 동작과 Fishcut을 창 캡처로 견주고 판정을 남긴다(goal capcut-flow, #1118). 흐름 단계의 목록과 비교 페이지에 보이는 이름은 `capcut-flow/verdicts.ts`의 `STAGE_LABELS` 하나가 정본이고, 검사기, `--stages`, 비교 페이지가 그것을 읽는다. 말은 `docs/glossary.md`의 "흐름 비교"다. 도구는 `capcut-flow/`에 있고 CapCut의 내용은 하나도 담지 않는다. 캡처, 판정 파일, 비교 페이지는 git이 무시하는 research 루트의 `2026-11-14-capcut-flow/external/`에만 둔다.

`checks/ac-14.sh` -> `capcut-flow/verdicts.ts`(혼자 돌릴 수 있다: `bun scripts/proof/capcut-flow/verdicts.ts [--verdicts <파일>] [--stages import,cut]`).

- 개발용 부분 검사의 판정 파일은 `FISHCUT_AC14_VERDICTS`(기본 `<research 루트>/2026-11-14-capcut-flow/external/verdicts.json`)다. research 루트는 `<저장소>/research`가 있으면 그것이고, 없으면(worktree) 메인 worktree(`git rev-parse --git-common-dir`의 부모)의 `research`다(`packages/core/research-root.ts`, capcut 도구의 스냅샷 기본값 `<research 루트>/capcut-snapshot`도 같은 곳을 쓴다). 파일이 없으면 실패한다(`verdict file ... does not exist`). goal은 이 파일이 생기고 통과해야 끝난다.
- `FISHCUT_AC14_STAGES`(쉼표나 공백으로 나눔)는 그 흐름 단계만 요구한다. 기본이자 Proof는 여섯 단계 모두(`import`, `cut`, `captions`, `music`, `export`, `advanced`)이고, 일부만 보면 요약 줄 끝에 `(stages checked: ...)`를 붙인다.
- 고급 패널(`advanced`)도 다른 단계와 똑같이 센다: 관찰이 있어야 하고 `open`이 남으면 전체 검사가 실패한다. 이유: 2026-11-14 결정이 고급으로 뺐던 CapCut 패널 기능을 먼저 만들고 사람이 본 뒤 뺄 것을 정하게 했으므로, 그 단계마다 고침(만듦)이나 예외(빼기로 정한 이유와 화면 정본 문서)가 남기 전에는 목표가 끝나지 않는다. 따로 세거나 경고로만 두면 미정 단계가 남은 채로 Proof가 통과한다.
- 관찰 목록은 판정 파일 옆 `steps.json`이다: `{"schema":1,"steps":[{"step":"cut-1","stage":"cut"}]}`. 관찰 도구가 기록한 action, expected result, capture 등의 추가 칸은 보존한다. 목록이 없거나 잘못되면 실패한다. 요구한 stage의 모든 관찰 ID에 판정이 있어야 하고 추가 ID, 중복 ID, stage 불일치를 거부한다.
- 인자 없는 최종 `bash scripts/proof.sh`는 실행기가 `FISHCUT_PROOF_FINAL=1`을 설정하고 AC-14를 `--final`로 실행한다. 최종 모드는 샘플 환경변수와 stage 선택을 무시하며 정해진 실제 판정 파일, 그 옆 관찰 목록, 여섯 stage 전체를 검사한다. AC 번호를 명시한 호출(1부터 14까지 모두 적은 경우 포함)은 개발용 부분 실행이다. `verdicts.ts --final`만으로 실제 자료 검사를 실행할 수도 있다.
- 출력: 문제마다 `problem: <step>: <이유>`(stderr), 요약 `<n> steps: same a, fixed b, exception c, open d` 또는 `<n> problems; first: ...`. 파일이 없거나 JSON이 아니면 종료 코드 2, 문제가 있으면 1이다.

판정 파일 형식(JSON, `schema: 1`):

```json
{
	"schema": 1,
	"as_of": "2026-11-14",
	"steps": [
		{
			"step": "cut-1",
			"stage": "cut",
			"action": "한 일을 쉬운 말로",
			"capcut_ref": "captures/cut-1-capcut.png",
			"fishcut_ref": "captures/cut-1-fishcut.png",
			"verdict": "exception",
			"reason": "그 차이를 만드는 Fishcut 제약",
			"doc": "apps/web/README.md",
			"doc_anchor": "그 문서에서 차이를 적은 글"
		}
	]
}
```

| 칸 | 규칙 |
|---|---|
| `step` | 단계 id, 파일 안에서 하나뿐 |
| `stage` | `import`, `cut`, `captions`, `music`, `export`, `advanced` 중 하나(`STAGE_LABELS`). 요구한 흐름 단계마다 관찰과 판정이 하나 이상 있어야 하며 관찰 목록의 모든 ID와 stage가 일치해야 한다 |
| `action` | 한 일, 쉬운 말로 |
| `capcut_ref`, `fishcut_ref` | 창 캡처 PNG. 판정 파일의 폴더 기준 상대 경로나 절대 경로. 있어야 하고 PNG여야 하며 640x400 픽셀 이상이어야 한다(도움 창이나 팝업을 찍은 것을 거른다). 모든 판정에 둘 다 필요하다 |
| `verdict` | `same`, `fixed`, `exception`, `open`. `open`이 하나라도 있으면 실패한다 |
| `fixed_by` | `fixed`만: 이 저장소의 수정 커밋 sha. 커밋 존재와 검사 HEAD 및 캡처 빌드의 조상인지 검사한다. PR 번호/주소만으로는 통과하지 않는다. `fishcut_ref` 옆 `<캡처>.build.json`이 반드시 필요하다 |
| `feature` | `fixed`만: `e2e/features.json`의 기능 id이고, 그 기능에 명령 시험과 화면 시험이 둘 다 있어야 한다(AC-5의 기능 표) |
| `reason` | `exception`만: 그 차이를 만드는 Fishcut 제약(문서 하나, 명령 하나, 기록 하나, 단어에 묶인 조각 등) |
| `doc`, `doc_anchor` | `exception`만: 그 화면의 정본 문서(저장소 안의 git 추적 파일)와, 그 문서가 차이를 적은 글(문서에 그대로 있어야 한다). `AGENTS.md`의 "CapCut식 화면" 규칙이다 |
| `note` | 선택. 비교 페이지에만 나온다 |

캡처 출처: `fishcut-window.ts`가 깨끗한 runtime 소스(`apps`, `packages`, `bun.lock`)를 격리된 임시 web 폴더에 빌드하고 그 폴더를 자체 데몬에 전달한다. 빌드 SHA/stamp 환경변수 덮어쓰기는 제거한다. 캡처 앞뒤로 소스 변경과 소켓 `/health`의 실행 빌드가 같은지 확인하고 PNG SHA-256, 캡처 시각, `build_id`, `git_sha`, `source_stamp`, `started_at`, `web_git_sha`를 `<캡처>.build.json`에 쓴다. 검사기는 파일 해시, 빌드 형식과 시각, 수정 커밋 포함 관계를 검사한다. 기록은 출처 연결이며 서명된 증명이 아니고 시각적 일치를 자동 증명하지 않는다. 일반 `windows.ts capture`는 이 기록을 만들지 않으므로 그 캡처만으로 `fixed`를 통과시킬 수 없다.

시료(`capcut-flow/sample/`, 단색 PNG 둘, `make-sample.ts`가 만든다): `verdicts.json`은 한 단계짜리 예외다. 이 줄이 그 `doc_anchor`이다: AC-14 시료 예외(시료의 두 단색 그림은 일부러 다르다). 깨진 시료 셋은 `broken-missing-capture.json`(없는 캡처), `broken-open.json`(`open` 판정), `broken-exception-no-doc.json`(문서 없는 예외)이다.

```
FISHCUT_AC14_VERDICTS=scripts/proof/capcut-flow/sample/verdicts.json FISHCUT_AC14_STAGES=import bash scripts/proof.sh 14
# PASS AC-14 1 steps: same 0, fixed 0, exception 1, open 0 (stages checked: import)
FISHCUT_AC14_VERDICTS=scripts/proof/capcut-flow/sample/broken-open.json FISHCUT_AC14_STAGES=import bash scripts/proof.sh 14
# FAIL AC-14 1 problems; first: sample-1: verdict is open (...)
```

도구(모두 macOS, 화면을 읽기만 한다. 누르기, 글자 입력, 메뉴 열기는 하지 않는다):

| 파일 | 하는 일 | CLI |
|---|---|---|
| `capcut-flow/windows.ts` | 창 목록(CoreGraphics를 osascript JavaScript로 읽는다)에서 pid의 주 창을 고르고 `screencapture -l <창 id>`로 화면 픽셀 크기 그대로 찍는다. 주 창은 그 pid의 일반 창(layer 0, 보이는 것) 중 화면에 있는 것 먼저, 그다음 가장 큰 것이고, 600x400pt보다 작으면 찍지 않고 본 창 목록과 함께 실패한다. 한 프로그램이 작은 도움 창을 먼저 내놓아도 큰 편집기 창을 찍는다 | `windows.ts list [--pid N \| --owner 이름]`, `windows.ts capture (--pid N \| --owner 이름) --out <파일.png>` |
| `capcut-flow/fishcut-window.ts` | 이 체크아웃의 데스크톱 창을 임시 폴더(데이터 폴더, 소켓, 프로젝트 폴더, Electron 사용자 데이터)로 띄우고 주 창을 찍는다. `--shots 2`이면 같은 화면을 두 번 찍어 잡음 바닥을 잰다. `--hold`면 캡처 프로세스 pid를 알린다. 해당 프로세스에 `SIGUSR1`을 보내면 같은 창의 다음 번호 캡처와 빌드 기록을 함께 만든다. 연속 신호는 순서대로 처리한다. 끝나면 Electron과 데몬(`apps/cli/main.ts stop`)을 멈추고 임시 폴더를 지운다 | `fishcut-window.ts --out <폴더> [--shots 2] [--gap 2] [--settle 6] [--hold]` |
| `capcut-flow/pixel-compare.ts` | Craft Anything `web-pixels-compare`(늘 `--clean-room`)로 두 PNG의 다른 픽셀 비율, 최대 채널 차이, 바뀐 영역을 잰다. 실행 파일은 `$CRAFT_ANYTHING_CLI`나 `~/.local/bin/craft-anything-cli` | `pixel-compare.ts <앞.png> <뒤.png> [--tolerance 0]` |
| `capcut-flow/page.ts` | 판정 파일로 비교 페이지(단계마다 CapCut 캡처, Fishcut 캡처, 판정, 근거)를 만든다. 기본 출력은 판정 파일 옆 `comparison.html`이고, 캡처는 페이지 기준 상대 경로로 걸어 디스크에서 바로 연다. 검사 문제도 페이지 위에 보인다 | `page.ts [--verdicts <파일>] [--out <파일.html>] [--stages ...]` |

Craft Anything의 `runtime-ui-read --screenshot`은 창 id 없이 부르면 pid의 첫 창을 찍어서 작은 도움 창(183x88)이 나왔다. 그래서 창 고르기는 `windows.ts`가 하고 찍기는 `screencapture`가 한다(크기 제한 없이 화면 픽셀 그대로).

잡음 바닥(2026-11-14, 이 기기, MacBook Pro Retina): `fishcut-window.ts --shots 2 --gap 2 --settle 6`으로 이 체크아웃의 데스크톱 창 홈 화면(1440x900pt 창, 캡처 2880x1800px)을 2초 간격으로 두 번 찍었다. tolerance 0과 8 모두 다른 픽셀 0/5,184,000(비율 0, 최대 채널 차이 0, 파일 바이트까지 같음). 그래서 같은 화면의 두 캡처는 픽셀 단위로 같다고 보고, 판정에서 0이 아닌 차이는 화면이 달라진 것이다. 다만 창의 사이드바는 vibrancy라 창 뒤의 바탕이 비친다. 바탕이나 창 위치가 바뀌면 사이드바 픽셀이 달라질 수 있으니 같은 단계를 비교할 때는 창을 옮기지 않는다. 창 캡처 PNG에서 vibrancy 자리는 투명(알파)으로 남으므로, 비교 페이지는 그림 뒤에 어두운 바탕을 깔아 보인다. 같은 측정은 `bun scripts/proof/capcut-flow/fishcut-window.ts --out <폴더> --shots 2`의 `noise_floor`로 다시 낸다.

#### 모든 Fishcut 캡처 다시 찍기(`capcut-flow/recapture.ts`, #1173)

사람이 판정을 보기 전에 모든 Fishcut 캡처가 같은 빌드(goal의 마지막 HEAD)에서 나오게 한다. 위 도구와 달리 이 도구는 Fishcut 창을 누르고 글자를 친다. 입력은 Playwright의 Electron 연결로 페이지에 CDP로 보내고, 창은 비활성으로 떠서 사람이 쓰는 키보드 초점을 가져가지 않는다. CapCut은 건드리지 않는다.

```
FISHCUT_HEAVY_LOCK=$HOME/.cache/fishcut-goal-heavy-2.lock bash scripts/proof/lib/with-heavy-lock.sh \
  bun scripts/proof/capcut-flow/recapture.ts --steps <research 루트>/2026-11-14-capcut-flow/external/steps.json --out <폴더>
# 옵션: --verdicts <파일>(기본 steps.json 옆 verdicts.json), --media <폴더>(기본 steps.json 옆 media/),
#       --video <파일>, --audio <파일>, --stages import,cut, --timeout 90
```

- 읽는 것: 관찰 목록(`steps.json`)의 단계 id와 stage, 판정 파일의 `fishcut_ref`와 `verdict`만 읽는다(`recapture-plan.ts`). 단계 자료는 git이 무시하는 연구 폴더에 그대로 있고, 저장소 파일에는 Fishcut의 동작과 시험 고리만 있다.
- 띄우는 것: `fishcut-window.ts`와 같은 격리 실행(`prepareWindowRuntime`: `/tmp/fcw.*` 임시 폴더의 데이터 폴더, 소켓, 프로젝트 폴더, 커밋된 runtime 소스의 web 빌드)을 쓴다. `~/.fishcut`는 쓰지 않는다. 캡처마다 `captureEvidenced`가 소스와 실행 빌드를 앞뒤로 확인하고 `<캡처>.build.json`을 쓴다(위 "캡처 출처").
- 단계 흐름(`recapture-flows.ts`): 흐름은 이름이 있고, 한 흐름 단계에 흐름이 여럿일 수 있다(음악 단계의 오디오 파형, 고급 단계는 기능마다: 조각 고급 기능, 영상 기본의 아래 절과 배경 제거, 마스크, 인물 보정, 애니메이션, 타임라인 메뉴, 글자). 오디오 파형 크기처럼 기기 보기 설정을 바꾼 흐름은 끝에 기본값으로 돌려 둔다. 흐름마다 새 빈 영상에서 시작한다(가져오기는 시작 창에서). 연구 시료(`media/`의 가장 큰 영상 파일과 가장 큰 소리 파일)를 가져와 단계 순서대로 조작하고, 각 단계에서 `<out>/<fishcut_ref>`를 찍는다. 가져오기, 썸네일 고르기, 재생 헤드 옮기기는 편집 시나리오의 도우미(`apps/web/test/edit-helpers.ts`의 `importAndInsert`, `binCards`, `openBin`, `pxPerSecond`)를 그대로 쓴다. 같은 `fishcut_ref`를 가진 단계는 한 번만 찍고 나머지는 `shared`로 센다.
- 실패: 흐름 하나가 던지면 그 흐름의 다음 단계가 그 이유로 `failed`가 되고, 그 흐름의 뒤 단계는 `not reached`가 된다. 같은 흐름 단계의 다른 흐름과 다음 흐름은 그대로 돈다. 어느 흐름도 이름 붙이지 않은 단계는 `no recipe`다.
- 출력: 찍은 캡처마다 `shot <단계>: <경로>`를 쓴다. 끝에는 못 찍은 단계를 이유와 함께 `not driven <단계> (<stage>): <이유>`로 쓰고, 판정이 아직 `open`이라 `fishcut_ref`가 없는 단계는 따로 `in progress ...`로 쓴다. 마지막 줄은 요약 `<n> steps: driven a, shared b, failed c, no recipe d, in progress e`다. `failed`나 `no recipe`가 있으면 종료 코드 1, 사용법 오류면 2다.
- 순서: 판정 파일을 고치는 것은 리드의 일이다. 이 도구는 지정한 폴더에 캡처만 쓴다. 연구 폴더에 바로 쓰기 전에 임시 폴더로 한 번 돌려 결과를 확인한다.

시험(`tests/flow-verdicts.test.ts`, 다시 찍기 계획은 `tests/recapture.test.ts`: 단계마다 캡처 경로, 같은 캡처를 쓰는 단계, 진행 중 단계, 던진 흐름과 그 뒤 단계, 한 흐름 단계의 두 흐름 중 하나만 던짐, 흐름이 없는 단계, 보고 줄, 시료 고르기, 흐름 순서와 이름): 시료 통과, 깨진 시료 셋이 각자의 이유로 실패, 여섯 단계 요구, 고급 패널 단계의 미정은 문제이고 판정이 있으면 통과, 비교 페이지의 단계 순서와 이름, `fixed`의 커밋과 PR과 기능, `exception`의 이유와 문서와 글, 작은 캡처와 PNG가 아닌 파일, 같은 id 두 번, 실제 저장소 환경(이 README의 글, HEAD 커밋, 기능 표), 실행기로 `ac-14.sh`(시료 PASS, 깨진 시료 셋과 없는 파일 FAIL), 비교 페이지(상대 경로 그림, 판정, 문서, 미완성 파일의 문제 목록), 주 창 고르기(작은 창, 다른 층, 투명 창, 다른 프로그램, 화면 밖 창), PNG 크기.

### 시료로 실행기 보기

`samples/`는 실행기와 도구를 시료로 보이는 검사다(실제 AC 검사가 아니다).

```
FISHCUT_PROOF_CHECKS_DIR=scripts/proof/samples/checks bash scripts/proof.sh 1 2 3
# PASS AC-1 same input twice: min PSNR 100 dB, ... inside the measured tolerance
# PASS AC-2 broken control (shift-px) rejected: min PSNR 13.84 dB < 38 dB; ...
# PASS AC-3 planted import rejected: packages/core/index.ts:3 packages-no-apps

FISHCUT_PROOF_CHECKS_DIR=scripts/proof/samples/broken bash scripts/proof.sh 2
# FAIL AC-2 frames differ from the preview: min PSNR 13.84 dB < 38 dB; ...   (종료 코드 1)
```

## 탐침 (`lib/`)

모두 bun TS이고 ffmpeg/ffprobe만 부른다. 라이브러리 함수와 CLI가 같은 파일에 있다. CLI는 JSON을 stdout에 쓰고 기대를 어기면 1, 도구 오류면 2로 끝난다.

| 파일 | 하는 일 | CLI |
|---|---|---|
| `frame-diff.ts` | 두 영상(또는 이미지)의 프레임을 시각마다 비교해 PSNR(dB, 같으면 100), SSIM, RGB 평균/최대 절대차를 낸다. 요약은 시각 전체의 최악값 | `frame-diff.ts <a> <b> (--at 0,0.5,1 \| --count N) [--min-psnr DB] [--min-ssim X]` |
| `probe.ts` | 크기, fps, 컨테이너/영상/오디오 길이, 오디오 스트림 유무 요약. 기대 검사(크기, 오디오, 길이가 N프레임 안) | `probe.ts <file> [--size 1080x1920] [--audio] [--duration SEC] [--within-frames 1]` |
| `true-peak.ts` | ffmpeg ebur128로 true peak(dBTP)를 잰다. 무음은 `-Infinity` | `true-peak.ts <file> [--max -1]` |
| `cli.ts` | current CLI를 하위 프로세스로(`--no-start --json`), 실행기의 데몬에 붙는 검사가 쓴다. 라이브러리만 | |
| `tree-snapshot.ts` | 폴더 트리의 파일마다 크기 + sha256(64MB 넘는 파일은 크기 + 수정 시각)을 찍고 두 찍은 것의 차이(`added`, `removed`, `changed`)를 낸다. "건드리지 않았다"를 보일 때. 라이브러리만 | |
| `tolerance.ts` | 허용치 측정(아래) | `tolerance.ts --cmd '<생성 {variant} {out}>' --at ... --base ... [--equivalent ...] [--controls ...]` |

프레임 비교는 `-ss`로 그 시각의 프레임을 디코드해 RGB로 비교한다. 입력이 RGB(무손실 렌더를 담는 FFV1 `gbrp`)여도 된다. ffmpeg ssim 필터는 YUV면 Y/U/V, RGB면 R/G/B 평면을 출력하고 두 경우 모두 읽는다. 이미지는 시각을 무시한다. SSIM은 두 입력 모두 `trim=end_frame=1`로 한 쌍만 먹인다. ffmpeg의 ssim 필터에 `-frames:v 1`만 주면 실행마다 한두 쌍이 섞여 평균이 달라진다(0.9967과 0.9974가 번갈아 나왔다).

## 허용치 측정

허용치는 정하기 전에 잰다. `tolerance.ts`는 생성기를 돌려 다음을 한다.

1. 기준 변종을 두 번 만들어 비교한다(같은 입력 두 번).
2. 같아야 하는 변종(`--equivalent`, 다른 렌더 경로)을 두 번씩 만들어 기준과 비교한다.
3. 이 쌍들의 최악값이 잡음이다. 허용치는 잡음에 여유를 더한 값이다(PSNR -2 dB 내림, SSIM -0.003 내림, 평균 절대차 x1.25 + 0.05 올림).
4. 일부러 깨뜨린 대조(`--controls`)가 허용치 밖이어야 한다. 하나라도 안에 들어오면 종료 코드 1이다. 허용치가 좋은 렌더와 깨진 렌더를 가르지 못한다는 뜻이다. `--tolerance-psnr/-ssim/-mean-abs`로 값을 직접 주면 너무 느슨한 허용치가 걸러지는지 시험할 수 있다.

시료(`fixtures/make-sample.sh`)는 ffmpeg testsrc2 180x320, 30fps, 1초에 -6.02 dBFS 440 Hz 톤이다. `lossless`(FFV1)는 미리보기 프레임의 대역이고 `h264`(libx264 crf 18)는 내보낸 mp4의 대역이다. 같은 변종을 두 번 만들면 같은 바이트다(bitexact, 스레드 1). 대조는 h264에 깨짐 하나를 더한 것이다. 다시 재려면 `bash scripts/proof/fixtures/measure.sh`이고, 결과는 `fixtures/measurements.json`이다.

측정값(ffmpeg 9.0.2, 시각 0.1/0.5/0.9초):

| 쌍 | 최소 PSNR (dB) | 최소 SSIM | 평균 절대차 최대 | 허용치 안 |
|---|---|---|---|---|
| lossless 두 번 | 100 | 1 | 0 | 예 |
| h264 두 번 | 100 | 1 | 0 | 예 |
| lossless 대 h264 (잡음) | 40.15 | 0.9967 | 0.704 | 예 |
| 대조: 한 프레임 늦음 (`shift-time`) | 19.15 | 0.9108 | 5.004 | 아니오 |
| 대조: 2 px 오른쪽 (`shift-px`) | 13.84 | 0.7366 | 13.211 | 아니오 |
| 대조: 밝기 +0.02 (`brightness`) | 38.61 | 0.9964 | 1.82 | 아니오 |

허용치: PSNR >= 38 dB, SSIM >= 0.993, 평균 절대차 <= 0.93. 밝기 대조는 PSNR와 SSIM만으로는 허용치 안에 들어오고(38.61, 0.9964) 평균 절대차가 막는다. 세 값을 모두 쓰는 이유다.

이 숫자는 이 시료와 이 렌더 경로의 것이다. 합성기의 미리보기와 내보내기 허용치는 F1, F8이 실제 경로로 같은 방법으로 다시 잰 뒤에 정한다. ffmpeg 빌드가 같을 때만 `bun test`가 저장된 숫자와 다시 잰 숫자를 비교한다.

## 정적 검사

`scripts/check.sh`는 PASS/FAIL 줄을 하나씩 쓰고 하나라도 실패하면 1로 끝난다.

- `node_modules/.bin/biome check apps packages scripts/proof scripts/readme-demo scripts/tools`(고정 버전. 루트 의존성이 없으면 `bunx`처럼 최신 도구를 받지 않고 `bun install --frozen-lockfile`을 알려 주며 1로 끝난다): 루트 `biome.json`의 범위는 current 경로뿐이다(`scripts/tools`는 `.ts` 파일만, `scripts/readme-demo`는 시연 프로젝트를 뺀 도구만, 파이썬 도구는 `./fishcut check`가 본다).
- `node_modules/.bin/tsc --noEmit -p <폴더>`: `apps/*`, `packages/*`, `scripts/proof`, `scripts/tools`, `scripts/proof/bench/*` 중 `tsconfig.json`이 있는 폴더마다. 기본 설정은 루트 `tsconfig.base.json`이다. 측정 폴더(`bench/<이름>`)는 네이티브 의존성을 루트 잠금 파일 밖에 두려고 자기 `package.json`과 `bun.lock`을 가지며, 정적 검사와 `bun run test:proof`는 먼저 `bun run deps:bench`로 각 폴더의 잠금 파일에 맞춰 의존성을 설치한다.
- 의존 방향(`lib/check-deps.ts`, import 구문은 `lib/imports.ts`가 주석, 문자열, 템플릿, 정규식 리터럴을 건너뛰고 읽는다. `import type`, `export ... from`, 동적 `import()`, `require`를 모두 센다):

| 규칙 id | 막는 것 |
|---|---|
| `packages-no-apps` | `packages/` 아래 파일이 `apps/`를 가리키는 import (상대 경로, 워크스페이스 패키지 이름, `apps/...`) |
| `workspace-export` | 워크스페이스 패키지 이름이나 하위 경로를 import할 때, 대상의 `package.json`에 `exports`가 있으면 현재 조건으로 공개한 파일이 실제로 있어야 한다. 공개하지 않은 경로, 맞는 조건이 없는 경로, 대상 파일이 없는 경로를 거절한다 |
| `core-no-ui` | `packages/core`가 react, react-dom 등 UI 라이브러리를 import (`lib/check-deps.ts`의 `UI_LIBS`) |
| `fsd-downward` | `apps/web`의 계층(app > pages > widgets > features > entities > shared)이 위 계층을 import, 또는 같은 계층의 다른 슬라이스를 import (`app`과 `shared`는 슬라이스가 없다). `@/`, `~/` 별칭은 FSD 루트(`apps/web/src`가 있으면 그 아래)로 푼다 |
| `apps-no-sibling-app` | `apps/<a>` 파일(시험 제외)이 다른 앱 `apps/<b>`를 import. 예외는 `check-deps.ts`의 `SIBLING_APP_ALLOWED`(각 항목에 이유): 빌드 도구(`apps/cli/src/client.ts`, `apps/web/build.ts` -> `apps/server/src/build.ts`)와 앱이 아닌 설치 폴더 `apps/desktop/electron/` |
| `product-no-scripts` | `apps/`, `packages/` 파일(시험 제외)이 `scripts/`를 import |
| `core-kernel-leaf` | `packages/core/kernel`의 파일(시험 포함)이 커널 밖의 core 모듈을 import(상대 경로, 패키지 이름, `import type` 모두). 커널은 잎이라 편집기(문서, 명령, 공급자 등)를 끌어오지 않는다(`packages/core/kernel/README.md`) |
| `core-capability-no-editor` | `packages/core/publishing/`, `packages/core/providers/`, `packages/core/project/stages.ts`의 파일(시험 제외)이 편집기 층 `commands`, `templates`, `history`, `planner`, `capcut`을 import(상대 경로, 패키지 이름, `import type`, `export ... from` 모두). 게시, 공급자, 제작 단계는 편집기를 불러오지 않고 돌아야 한다(#1873). 문서(`document`)는 이 규칙에 넣지 않고 아래 `core-document-no-capcut`가 따로 지킨다. 예외는 `check-deps.ts`의 `CAPABILITY_EDITOR_ALLOWED`(각 항목에 이유): 지금은 `publishing/document-credits.ts` -> `templates`(문서의 언어 `languageOfDocument`) 하나 |
| `core-capability-no-editor-transitive` | `core-capability-no-editor`의 예외 파일(`CAPABILITY_EDITOR_ALLOWED`의 `from`, 지금은 `publishing/document-credits.ts`)과 그 파일을 내보내는 장치(barrel)를 다른 capability 파일(게시, 공급자, 제작 단계, 시험 제외)이 import. 예외 파일은 편집기 층을 일부러 불러오므로 그 파일이나 그 barrel을 import하면 같은 층에 닿는다. 예외 파일을 import할 수 있는 것은 `CAPABILITY_EDITOR_BARRELS`(각 항목에 이유)의 barrel뿐이고, 지금은 `publishing/index.ts` 하나다(앱이 쓰는 내보내기, capability 파일은 이 barrel을 import하지 않는다) |
| `core-providers-registry-top` | `packages/core/providers/` 파일(시험 제외)이 `providers/setup.ts`(모든 공급자를 import하는 등록 장소)를 import. 공급자가 등록 장소를 import하면 순환이 된다. 허용은 `PROVIDERS_REGISTRY_IMPORTERS`(각 항목에 이유) 하나: `providers/index.ts`(barrel이 내보냄). 등록 묶음의 모양 `ProviderSet`은 `providers/provider.ts`에 있어 `setup.ts`를 가져오지 않고 쓴다 |
| `core-document-no-capcut` | `packages/core/document/`의 파일(시험 제외)이 `packages/core/capcut`을 import(상대 경로, 패키지 이름, `import type`, `export ... from` 모두). 문서를 읽을 때 CapCut 코덱이 불러지지 않는다. 방향은 capcut -> document만 허용이다. 예외 없음 |
| `core-templates-no-commands` | `packages/core/templates/`의 파일(시험 제외)이 `packages/core/commands`를 import(상대 경로, 패키지 이름, `import type`, `export ... from` 모두). 화면 틀, 대본 스타일, 글자 서식 데이터를 읽을 때 명령 엔진이 불러지지 않는다. 방향은 commands -> templates만 허용이다. 템플릿이 정의하던 명령 여섯과 제목 규칙은 `commands/`로 옮겼다(#1874). 템플릿 시험은 `CommandRunner`로 문서를 만들어 면제다. 예외 없음 |
| `web-node-free` | `apps/web`이 값으로 import하는 core 모듈(과 그 모듈이 값으로 import하는 core 모듈)이 `node:`/`bun:`을 import. `import type`과 `with { type: "macro" }`(빌드 때 실행되고 묶이지 않음)는 세지 않는다 |

워크스페이스 경로는 `resolve.exports`가 고른 진입점부터 검사한다. `apps/web/src`의 import와 `web-node-free`가 그 안에서 따라가는 core 의존성에는 브라우저 번들의 `browser`, `module` 조건을 쓴다. 나머지 파일을 직접 검사할 때는 `node`, `bun` 조건을 쓴다. 양쪽 모두 구문에 따라 `import` 또는 `require`가 적용되고 타입 전용에는 `types`도 추가한다. `default`는 공통으로 사용할 수 있다. 웹 빌드가 `process.env.NODE_ENV`를 `production`으로 치환해도 패키지의 `production` 분기가 자동으로 선택되지는 않는다. `exports`가 없는 패키지는 기존 `main` 또는 폴더와 하위 경로로 푼다.

- UI 아이콘(`lib/ui-icon-check.ts`, #1234): `apps/web/src`의 `.tsx`에 손으로 그린 `<svg>`나 `createElement("svg")`가 없고(데이터로 그리는 곡선, 파형 파일은 `DATA_SVG`에 그 수와 이유가 있다. 수가 늘면 걸린다), 아이콘 대신 쓴 기호 글자(`▶`, `▲ 높음`, `← 돌아가기`, 태그 사이에 홀로 선 `×`, `+`, 요소의 유일한 자식인 표현식 안에서 기호 하나뿐인 문자열(표현식 전체, 삼항의 가지, `&&`의 오른쪽, `||`와 `??`의 양쪽. 조건, `&&`의 왼쪽, 비교, 함수 인자, `+` 연결의 피연산자는 빼고): `<i>{done ? "✓" : "✕"}</i>`, `<button>{open ? "−" : "+"}</button>`, `<i>{done && "✓"}</i>`. `×`, `+`, `−`는 이렇게 홀로 설 때만 걸린다)가 없고(단축키 기호 `⌘ ⇧`, 문장 속 기호, `1080 × 1920`은 글자다), `react-icons`는 `shared/ui/icons.tsx`만 import한다(세트는 가리지 않는다. 기본은 Lucide. `react-icons`, `react-icons/lib`에서는 `import type`만, `IconBase`, `GenIcon`으로 그리면 걸린다). `shared/ui/Button.tsx` 밖의 문자열에 클래스 단어 `btn`이 없다(className, 마크업 문자열의 `class=`, 나중에 className이 읽는 변수, `classList` 호출 모두. `btn`은 Button이 다는 배치용 고리일 뿐 모양이 없다. 단추는 `Button`, 링크와 label은 `buttonClass()`. `btn-x`, `my-btn`, 클래스가 아닌 JSX 속성 값 `data-kind="btn"`은 통과). 주석은 지우고 본다. `tests/ui-icon-check.test.ts`가 실제 트리와 위반을 심은 임시 트리를 본다.
- Python 하한(`lib/python-floor-check.ts`, #2358, `scripts/check.sh`): 3D 키트와 키트가 불러오는 파일(`packages/core/providers/visual/stage3d`의 `.py`, `tests/`와 `third_party/` 제외, 그리고 `packages/core/addons/addons.py`)을 최소 지원 Python으로 컴파일한다. 키트는 사용자의 `python3`와 Blender 내장 Python(3.11)에서 돌므로, 개발 기기의 새 Python에서만 되는 문법(같은 따옴표를 겹친 f-string 등, #2357)을 잡는다. 하한은 `kit/cli.py`의 `PYTHON_MIN` 한 곳에서 읽고(그 파일의 판정과 오류 문장이 쓰는 값), 해석기는 `uv python find <하한>`이 알려 준 것이다. 없으면 `uv python install <하한>`을 안내하며 실패한다(CI와 `scripts/tools/setup-macos.sh`는 `FISHCUT_PYTHON_FLOOR_INSTALL=1`로 이 검사가 직접 설치하게 한다). 시험: `tests/python-floor-check.test.ts`.
- 매크로 파일 크기(`lib/macro-size-check.ts`, #2127, #2142): `apps/`, `packages/`, `scripts/`의 ts, tsx, js 소스(`node_modules`, `dist` 제외) 중 `with { type: "macro" }` import가 있는 파일은 `MACRO_FILE_MAX_BYTES`(4096바이트) 미만이다. Bun 1.4.5는 매크로로 불러온 모듈이 다시 매크로 import를 가진 파일을 import하면 그 파일을 매크로 import를 뗀 채 전역 변환 캐시에 저장하고, 같은 내용을 읽는 다른 체크아웃이 `ReferenceError: templateData is not defined`로 멈춘다. 4096바이트 미만 파일은 캐시에 쓰이지 않아 안전하다(실측: 4090바이트 정상, 4096바이트 오염). 매크로 호출은 `packages/core/templates/data-macro.ts`처럼 매크로 import와 호출만 둔 작은 파일에 둔다. 주석, 문자열, 템플릿 안의 글은 import로 세지 않는다(`lib/imports.ts`). 한도는 Bun을 올릴 때마다 다시 재야 한다(`packages/core/templates/registry.test.ts`의 중첩 매크로 시험으로 확인). `tests/macro-size-check.test.ts`가 한도 직전, 한도, 바이트 수 기준, 제외 폴더를 임시 트리로 본다.
- 예시 포스터(`lib/style-posters.ts --check`, #774): 대본 스타일마다 예시 포스터가 있고 그 도장이 입력과 맞는지 본다(렌더하지 않는다). 규칙은 `packages/core/templates/README.md`다.
- 단어장(`lib/glossary-check.ts --max 200`): Proof AC-12와 같은 명령이다(위 "AC-12 단어장 검사"). Proof를 돌리지 않은 PR에서도 단어장이 막은 말이 걸리게 여기서도 돌린다. 다른 검사와 달리 `apps/`, `packages/` 밖의 문서와 스크립트도 읽는다.

core 안 규칙들은 `check-deps.test.ts`가 임시 트리에 위반 하나를 심어 그 규칙만 걸리는지 확인한다. `tests/fixtures/deps/`의 폴더마다 규칙 하나를 어긴 작은 트리가 있고(`clean`은 합법적인 import와 import처럼 보이는 주석, 문자열), `check-deps.test.ts`가 위반 파일과 줄을 정확히 확인한다. 실제 트리의 사본에 나쁜 import를 심으면 거절되는지도 시험한다.

## 화면 자동화 (`e2e/`)

웹 화면과 Electron을 진짜로 띄워 검사하는 도구다. AC-4(웹 UI 이동과 되돌리기), AC-5(UI 시험 쪽), AC-7(Electron 실행 확인)의 검사 파일이 이 모듈을 불러 쓴다. F6이 `apps/web`, `apps/desktop`과 이 하네스를 쓰는 시험 두 개를 더했다(`apps/web/test/editor.e2e.test.ts`: 프로젝트 열기, 재생, 탐색, 선택. `apps/desktop/test/desktop.e2e.test.ts`: 실제 데스크톱 앱의 실행 확인). AC-4, AC-5 검사는 F7, AC-7 검사는 F14가 더했다(아래).

| 하는 일 | 명령 |
|---|---|
| 브라우저와 Electron이 설치돼 있는지 | `bun scripts/proof/e2e/tools.ts` |
| 시료 시나리오: 드래그, 화면/데몬/해시 확인, 되돌리기 | `bun scripts/proof/e2e/sample/run.ts [--fault dom\|state\|undo\|console]` |
| Electron 실행 확인 | `bun scripts/proof/e2e/electron-smoke.ts [--entry <main> \| --url <주소>] [--expect-selector <css>] [--show]` |
| AC-5 기능 표 | `bun scripts/proof/e2e/feature-table.ts [--json]` |

| 파일 | 하는 일 |
|---|---|
| `tools.ts` | Chromium(Playwright 1.64.1 고정 버전)을 실제로 띄워 보고, Electron 45.0.0 바이너리를 `apps/desktop/electron/node_modules/electron`에서 찾는다(위치, 설치 명령, 찾는 함수 `locateElectron`의 정본은 `apps/desktop/electron/locations.ts`). 없으면 설치 명령을 알려 준다 |
| `daemon.ts`, `daemon-session.sh` | 데몬을 시작한다. 경로 없이 만든 새 프로젝트(#1017)는 `lib/daemon.sh`가 넘기는 `FISHCUT_PROJECTS_DIR`(기본 `<실행 임시 폴더>/daemon/projects`)에 생긴다. 일반 작업 공간의 `~/.fishcut/projects`는 사용하지 않는다. Proof 실행기가 띄운 데몬(`FISHCUT_DAEMON_URL`)이 있으면 그것에 붙고 멈추지 않는다. 없으면 `lib/daemon.sh`를 그대로 불러(실행기와 같은 소켓, 포트, `/health` 대기, 정리) 시작하고, 호출한 쪽이 끝나거나 죽으면 같이 멈춘다. `json()`은 포트로(토큰이 있으면 Bearer 헤더를 붙인다), `socketJson()`은 Unix 소켓(CLI가 닿는 길, 토큰 없음)으로 요청한다. 브라우저는 `await launchUrl()`(소켓에서 받은 `/launch?key=...`, 데몬이 도는 동안 같은 주소이고 열 때마다 창 세션 쿠키를 새로 심고 `/`로 보낸다)을 먼저 연다 |
| `browser.ts` | 진짜 headless Chromium. `drag()`는 마우스 누르기, 여러 번 이동, 떼기로 끈다. 콘솔 오류, 잡히지 않은 페이지 오류, HTTP 400 이상을 모은다. 콘솔 줄에는 그 위치의 경로(` at <경로>`)를 붙인다. 불러오지 못한 파일의 줄은 주소를 말하지 않고 위치가 그 파일이기 때문이다. `until()`은 값이 될 때까지 기다린다 |
| `scenario.ts` | 단계 목록을 한 페이지에서 차례로 돌린다. 첫 실패에서 멈추고 나머지는 `not run`, 단계 중 브라우저 오류가 나면 그 단계가 실패(단, 단계가 `ctx.expectErrors`로 기대한다고 밝힌 오류는 그때부터 시나리오 끝까지 언제 와도 실패가 아니다. 시나리오가 없앤 파일의 404와 그 콘솔 줄은 `missingFileErrors(<경로>)`. 바쁜 기기에서는 미리보기가 늦게 그려 그 파일을 몇 초 뒤에 묻기 때문이다, #947 행 61), 단계마다 스크린샷(실패는 실패 순간의 화면), `report.json`. 실패 이유는 한 줄이다(실행기가 마지막 stdout 줄을 이유로 찍는다) |
| `document-hash.ts` | AC-4의 해시 도우미. 데몬에서 읽은 문서를 키 순서와 상관없이 같은 sha256으로 만든다. `omitKeys`로 revision 같은 내용이 아닌 키를 뺄 수 있다. `assertHashEqual`, `assertHashChanged` |
| `electron-smoke.ts`, `electron/smoke-main.cjs` | Electron을 `smoke-main.cjs`로 띄운다. 창 하나가 페이지 로드를 끝낼 때까지(`--expect-selector`가 있으면 그 요소가 있을 때까지) 기다리고, 창 스크린샷을 쓰고, 앱을 끝내게 한 뒤 스스로 종료 코드 0으로 끝나는지 본다. 시간 초과, 종료 거부, 로드 실패는 프로세스 그룹째 죽이고 이유를 적는다 |
| `feature-table.ts`, `features.json` | AC-5 기능 표(아래) |
| `sample/` | 하네스 자체 시험용 대역(실제 데몬은 `apps/server`). `daemon.ts`가 `tests/stub-daemon.ts`와 같은 인자와 `/health`에 시료 페이지(`page.html`, 끌 수 있는 클립 하나)와 작은 문서(`/api/document`, `/api/move`, `/api/undo`)를 더한다. `run.ts`가 시료 시나리오다 |

시료 시나리오의 네 단계: 페이지가 뜨고 문서가 같다, 클립을 200px 끌면 화면(상자 위치와 `data-start-us`), 데몬(`startUs`, 되돌리기 항목 1개), 해시가 모두 바뀐다, 되돌리기를 누르면 화면과 해시가 처음과 같다, 데몬 소켓으로 낸 편집(CLI 흉내)이 다시 불러온 화면에 보이고 되돌리기 한 번으로 해시가 처음과 같아진다. `--fault`는 시료 앱에 일부러 버그를 심는다(`dom` 화면이 안 움직임, `state` 데몬이 이동을 무시, `undo` 되돌리기가 10 ms 어긋남, `console` 콘솔 오류). 하네스가 이 넷을 모두 잡는지는 `tests/e2e-harness.test.ts`가 종료 코드 1, 실패한 단계, 이유로 확인한다. 데몬이 못 뜨면 종료 코드 2다.

실제 검사 파일은 시료 시나리오와 같은 모양이다. 예(AC-4, F6 뒤):

```ts
// proof: heavy daemon
import { startDaemon } from "../e2e/daemon.ts"; // 실행기가 띄운 데몬에 붙는다
import { runScenario } from "../e2e/scenario.ts";
// 단계에서 drag(), readHash(), assertHashEqual()을 쓰고 report.status로 종료 코드를 정한다
```

Electron 확인은 `--entry`만 바꾸면 앱이 바뀐다. 앱의 main 파일은 스모크 래퍼 안에서 `require`되고 래퍼가 `browser-window-created`로 창을 지켜본다. 앱이 읽는 값(데몬 주소 등)은 `--env KEY=VAL`로 넘긴다. 실제 앱은 `--entry apps/desktop/main.cjs --env FISHCUT_SOCKET=<소켓> --env FISHCUT_DATA_DIR=<data>`로 띄우고(`apps/desktop/test/desktop.e2e.test.ts`가 같은 함수를 부른다), AC-7 검사 파일은 이 호출을 감싸면 된다. `--url`로 여는 내장 창은 기본으로 숨겨 둔 채 그려서 화면에 뜨지 않는다(`visible false`로 보고하고 스크린샷으로 그려졌음을 보인다). `--show`는 그 창을 포커스를 뺏지 않고 보여 준다. `electronSmoke`의 `script` 옵션(`FISHCUT_SMOKE_SCRIPT`)은 준비된 창의 페이지에서 비동기 함수 본문을 실행하고 반환한 JSON을 `ready.script`로 돌려준다(실제 preload 다리와 IPC를 거치는 검사용, `apps/desktop/test/desktop.e2e.test.ts`). `--entry` 앱의 창은 앱이 정한 대로 뜬다. 사용자 데이터 폴더는 임시 폴더라 사람의 앱 데이터를 건드리지 않는다. 이 스모크는 창이 뜨고 페이지가 로드됨까지만 본다. AC-7의 체크리스트와 사람의 손 확인(F14)은 대신하지 않는다.

도구 설치: 루트 `devDependencies`에 `playwright` 1.64.1을 더했다(고정 버전). 브라우저는 `bunx playwright install chromium-headless-shell`로 한 번 받는다(캐시는 `~/Library/Caches/ms-playwright`). Electron 바이너리는 `(cd apps/desktop/electron && bun install --frozen-lockfile && node node_modules/electron/install.js)`로 받는다. 이 폴더는 워크스페이스가 아니고 자기 `package.json`과 `bun.lock`을 가져서 루트 잠금 파일과 루트 `node_modules`에는 Electron이 들어가지 않는다(내보내기 작업자, 데스크톱 앱, `bench/compositor`도 같은 곳을 쓴다. 벤치는 Electron 의존성이 없고 `e2e/tools.ts`의 `findElectron`으로 이 설치를 찾으므로 새 worktree에는 이 설치 한 번이면 AC-2가 돈다. 없으면 AC-2가 이 명령을 알려 주고 실패한다). `bun test`의 브라우저와 Electron 시험은 도구가 없으면 경고를 찍고 건너뛰며, `FISHCUT_E2E_REQUIRE=1`이면 건너뛰지 않고 실패한다. `sample/run.ts`와 `electron-smoke.ts`는 도구가 없으면 항상 종료 코드 2로 끝난다.

### AC-5 기능 표

`features.json`이 승인한 기본 편집 목록(GOAL.md Scope)의 정본이다. 기능마다 id가 하나 있다. 시험이 자기가 덮는 기능을 바로 위 주석으로 선언한다.

```ts
// covers(command): segment-split, segment-trim
test("split cuts one segment in two", () => {
    /* ... */
});

// covers(ui): segment-split
test("the split button splits the selected clip", async () => {
    /* ... */
});
```

- `covers(command)`는 명령 층(core, CLI, 데몬 API)을 도는 시험, `covers(ui)`는 화면(브라우저나 Electron 하네스)을 모는 시험이다. 기능마다 둘 다 하나 이상이어야 한다.
- 태그는 `test(`, `it(`, `describe(`(`test.skipIf(...)`, `test.each(...)` 포함) 바로 위에서만 센다. 사이에 빈 줄과 주석은 괜찮다. 다른 것 위의 태그, 모르는 id, 모양이 틀린 태그는 오류이고, `test.skip`/`test.todo` 위의 태그는 보고만 하고 세지 않는다.
- 찾는 곳은 `apps/`, `packages/`, `scripts/proof/e2e/scenarios/`의 `*.test.ts[x]`, `*.spec.ts[x]`, `*.e2e.ts[x]`다. 하네스 자체의 시험(`scripts/proof/tests/`)은 세지 않는다.
- 출력은 기능별 표(`ok (n)` 또는 `MISSING`), 문제 줄, 마지막에 요약 한 줄이다. 모자라면 종료 코드 1이다. 태그는 `test(`/`it(`/`describe(` 바로 위만 세므로 `browserTest(` 같은 감싼 함수 위가 아니라 그것을 담은 `describe(` 위에 둔다.
- API 키와 API 모델(`api-keys-settings`, `api-model-choice`, #304)은 명령 쪽이 `apps/cli/test/api-providers.e2e.test.ts`, 화면 쪽이 `apps/web/test/apikeys.e2e.test.ts`다. 키 등록과 연결 확인(`api-key-connect`, #947)은 명령 쪽이 `apps/cli/test/keys.e2e.test.ts`(키를 메모리에 두는 데몬과 가짜 확인 서버, 포트의 `socket_only`), 화면 쪽이 `apps/web/test/apikeys.e2e.test.ts`(브라우저 탭 경로)와 `apps/desktop/test/desktop.e2e.test.ts`(실제 창 경로)다. 둘 다 사용자의 키체인을 쓰지 않고 실제 서비스를 부르지 않는다.
- Google Drive 연결(`publish-drive`, #1591)은 명령 쪽이 `apps/cli/test/publishing.e2e.test.ts`(와 `packages/core/publishing/test/drive.test.ts`), 화면 쪽이 `apps/web/test/publishpanel.e2e.test.ts`다.
- 게시 예약(`publish-schedule`)과 게시물 관리(`publish-manage`)는 명령 쪽에서 `apps/cli/test/publishing.e2e.test.ts`가 예약 검토와 변경 승인을 확인한다. 화면 쪽은 `apps/web/test/publishpanel.e2e.test.ts`가 예약 공개, 트라이얼 릴스 예약과 취소를, `apps/web/test/manage-post.e2e.test.ts`가 기존 게시물 변경과 확인 불가 시 재전송 차단을 가짜 플랫폼으로 검증한다.
- 게시 패널과 지표(`publish-panel`, `publish-metrics`, #947)는 명령 쪽이 `apps/cli/test/publishing.e2e.test.ts`, 화면 쪽이 `apps/web/test/publishpanel.e2e.test.ts`다.
- 채널 분석 동기화(`publish-sync`, #1674, #1750)는 명령 쪽이 `apps/cli/test/publishing.e2e.test.ts`(가짜 서비스, `publish sync`), 화면 쪽이 `apps/web/test/metrics.e2e.test.ts`(지표 화면의 동기화 버튼, 가짜 서비스를 읽는 데몬)다.
- 잘라 낼 구간 제안(`cuts-suggest`, `cuts-apply`, #672)은 명령 쪽이 `apps/cli/test/cuts.e2e.test.ts`, 화면 쪽이 `apps/web/test/cuts.e2e.test.ts`다.
- 프로젝트 묶음(`project-bundle`, #673)은 명령 쪽이 `apps/cli/test/project-bundle.e2e.test.ts`, 화면 쪽이 `apps/web/test/project.e2e.test.ts`(화면은 묶음 가져오기만 한다. 내보내기는 데몬 API를 부르는 시험이 쓴다, #2166)다. 언어판(#682)은 화면에 진입점이 없어서(#2166) 기능 표에서 뺐다. 시험은 `apps/cli/test/project-bundle.e2e.test.ts`가 CLI `create --from --lang`으로 본다. 새 판(#2673)도 화면의 단추가 아직 없어(#2659) 기능 표에 넣지 않았다. 시험은 `apps/cli/test/project-edition.e2e.test.ts`가 CLI `create --from --edition`으로 본다. 게시물 잇기와 떼기(#2686)도 화면의 단추를 두지 않아 넣지 않았다. 시험은 `apps/cli/test/publish-videos.e2e.test.ts`다.
- 진행 중 / 완료(`project-done`, #2083)는 명령 쪽이 `apps/cli/test/project-done.e2e.test.ts`(`done`, `done set`, `done reopen`, `done clear`, 게시 기록으로 자동 완료)와 `apps/server/test/project-done.test.ts`(규칙, 파일, 데몬 API), 화면 쪽이 `apps/web/test/videos-done.e2e.test.ts`(탭, 자동 완료, 카드 메뉴로 옮기고 되돌리기, 사이드바 개수와 이어서 만들기, 탭 안의 검색)다.
- 영상 버전(`video-versions`, #2205)은 명령 쪽이 `apps/cli/test/versions.e2e.test.ts`와 `apps/server/test/project-versions.test.ts`(어느 초안이 버전인지, 표지와 그린 그림, 초안 폴더를 쓰지 않음), 화면 쪽이 `apps/web/test/videos-versions.e2e.test.ts`(펼치기, 접기, 편집기로 열기)다.
- CapCut 초안 삭제(`capcut-draft-trash`, #2084)는 명령 쪽이 `apps/cli/test/capcut-trash.e2e.test.ts`(`capcut trash`의 확인 없는 읽기, `--confirm`, CapCut이 켜져 있을 때의 거절, 게시 기록 없음, 초안 프로젝트 없음)와 `apps/server/test/capcut-draft-trash.test.ts`(모든 거절, 성공, 기록, 되돌린 초안, 이 컴퓨터에서만), 화면 쪽이 `apps/web/test/capcut-draft-trash.e2e.test.ts`(카드 메뉴 항목, 대화상자, CapCut이 켜져 있을 때의 거절, 옮기기, "CapCut 초안 삭제됨")다.
- 안내선(`guide-lines`)과 미리보기 격자(`preview-grid`, #2595)는 명령 쪽이 `apps/cli/test/guides.e2e.test.ts`(`guides`의 읽기와 바꾸기, 한 번에 기록 한 칸, `frames --guides`), 화면 쪽이 `apps/web/test/guides.e2e.test.ts`(눈금자에서 꺼내기, 끌기와 방향키, 붙기, 속성 패널의 숫자, 여백 손잡이)다.
- F7 뒤 26개 기능 모두 양쪽이 있다. 화면 쪽은 `apps/web/test/editing.e2e.test.ts`(기능 묶음마다 `describe` 하나, 한 번 돈 시나리오의 해당 단계 통과를 본다), `editor.e2e.test.ts`(재생, 탐색), `canvas.e2e.test.ts`(미리보기에서 옮기기, 배율, 회전, 레이어 목록에서 순서 바꾸기, #997), `handling.e2e.test.ts`(손 조작, #1001), `polish.e2e.test.ts`(속성 슬라이더, 파형, 재생 헤드 선, #1005)다. 명령 쪽은 core의 `commands.test.ts`, `history.test.ts`, `planner*.test.ts`(미리보기 재생과 탐색은 같은 `Planner`/`AudioMixer`가 프레임과 표본을 주는 시험), `apps/server/test/edit-routes.test.ts`(제스처, 가져오기), `apps/cli/test/*.e2e.test.ts`(CLI, 내보내기)다.

### AC-4, AC-5 검사

- `checks/ac-4.sh`(약 5초) -> `e2e/ac-4.ts`: 웹 앱을 작업 폴더에 빌드하고 그것을 여는 데몬을 따로 띄운다(`startDaemon({attach: false})`, 실행기의 데몬은 웹 빌드 폴더를 고를 수 없어서다). 실제 Chromium으로 시료 프로젝트를 열고 (1) `drag-undo`: 새 트랙을 더한 뒤 마우스 20번 움직임의 끌기로 클립을 그 트랙과 다른 시각으로 옮겨 기록이 정확히 한 칸 늘었는지, 실행 취소 버튼이 끌기 전 해시로, 다시 실행이 끈 뒤 해시로 돌리는지, 트랙까지 되돌리면 연 직후 해시와 같은지 본다. (2) `ai-undo`: 실제 CLI가 같은 `--group`으로 두 묶음(트랙 + 글자 조각, 변형 + 다른 클립 옮기기)을 보낸 뒤 실행 취소 버튼 한 번에 문서 해시가 턴 전과 같고 다시 실행 목록에 두 칸이 있는지 본다. 해시는 데몬이 가진 문서다(`document-hash.ts`). stdout에 `PASS|FAIL AC-4 drag-undo`, `PASS|FAIL AC-4 ai-undo`, 마지막에 요약 줄. 스크린샷은 `$FISHCUT_PROOF_WORK/out`(`FISHCUT_AC4_OUT`로 바꿈).
- `checks/ac-5.sh`(`heavy`, 약 20초): `feature-table.ts`가 빠진 쪽 0, 태그 문제 0이어야 하고, 태그가 있는 시험 파일 전부를 `FISHCUT_E2E_REQUIRE=1 bun test`로 돌려 실패 0, 건너뜀 0이어야 한다(브라우저나 Electron이 없으면 건너뛰지 않고 실패). 이번 실행에서 실제로 통과했는지를 보는 것이라 표만 맞고 시험이 깨진 상태는 통과하지 못한다. 로그는 `$FISHCUT_PROOF_WORK/tagged-tests.log`.


### AC-7 화면만으로 쇼츠

`checks/ac-7.sh`(`heavy`, 이 MacBook에서 실제 음성으로 약 80초 + Electron 약 5초):

1. `e2e/ui-short.ts`: 새 웹 빌드를 여는 데몬을 따로 띄우고 headless Chromium으로 `apps/web/test/short-scenario.ts`를 돈다. 사람이 화면에서만 하는 순서다: 새 프로젝트(화면 틀 레터박스 + 만들기, 폴더를 적지 않고 데몬이 고른다, #1017) -> 대본 6줄 -> 제목과 카드 -> 줄마다 화면 그림(파일 고르기) -> 나레이션(합성과 단어 정렬, 한국어 기본값은 실제 Supertonic 3 M1과 Whisper) -> 자막 -> 배경 음악(파일 고르기) -> 대본 스타일 검사(화면에서 통과) -> 미리보기 재생(그린 프레임, 소리 피크) -> 내보내기 버튼(ffprobe 1080x1920 + 소리). 판정은 데몬 문서로 하고 단계마다 스크린샷을 남긴다(`$FISHCUT_PROOF_WORK/out`, `FISHCUT_AC7_OUT`로 바꿈). `FISHCUT_AC7_TTS=fake`면 시험용 음성 공급자를 싣는다.
2. `apps/desktop/test/desktop.e2e.test.ts`: 데스크톱 앱 창이 데몬의 편집기를 연다.

요약 줄 끝에 "user hands-on confirmation pending (F14)"를 적는다. 검수표와 사람의 손 확인은 이 검사가 대신하지 않는다. 같은 시나리오를 가짜 음성으로 도는 자동 시험은 `apps/web/test/short.e2e.test.ts`다.
## 워크스페이스 배치

- 루트 `package.json`의 워크스페이스는 `apps/*`와 `packages/*`다. 각 패키지는 자기 실행 의존성을 선언하고, 루트의 개발 의존성은 정적 검사와 시험에 쓴다. 워크스페이스는 루트 `bun.lock`으로 버전을 고정한다.
- Electron과 데스크톱 패키징 도구, HyperFrames, 컴포지터 벤치는 각각 자체 잠금 파일을 쓴다. `./fishcut licenses`는 배포 대상 워크스페이스의 실행 의존성과 전이 의존성을 `THIRD_PARTY_NOTICES.md`에 기록한다. Electron은 개발 의존성으로 선언하지만 앱과 함께 배포하므로 고지에 포함한다.

## 파일 지도

```
scripts/proof.sh            Proof 실행기 (AC당 한 줄, 종료 시 정리)
scripts/check.sh            정적 검사
scripts/proof/checks/       AC 검사 (ac-<n>.sh | ac-<n>.ts)
scripts/proof/capcut-flow/  AC-14 흐름 비교: windows.ts (창 캡처), fishcut-window.ts (데스크톱 창 + 잡음 바닥), recapture.ts / recapture-flows.ts / recapture-plan.ts (모든 Fishcut 캡처 다시 찍기), pixel-compare.ts, verdicts.ts (판정 파일 검사), page.ts (비교 페이지), png.ts, sample/ (시료와 깨진 시료 셋)
scripts/proof/e2e/          화면 자동화: tools.ts daemon.ts browser.ts scenario.ts document-hash.ts electron-smoke.ts feature-table.ts features.json, ac-4.ts (AC-4 시나리오), ui-short.ts (AC-7 화면만으로 쇼츠), sample/ (대역 데몬과 시료 시나리오), electron/smoke-main.cjs
scripts/proof/samples/      실행기를 시료로 보이는 검사
scripts/proof/bench/        측정 (compositor: 합성기 시험판 두 가지, RESULTS.md)
scripts/proof/tests/        bun 시험(e2e-harness, electron-smoke, feature-table, server-daemon, AC-9..AC-13 검사 포함), 가짜 데몬(stub-daemon.ts), 의존 방향 시험 트리, 시험용 단어장(fixtures/glossary/)
```

Proof 데몬의 프로젝트 폴더는 해당 실행의 임시 `daemon/projects`다. `proof.sh`는 시작할 때 바깥 실행의 `FISHCUT_SOCKET`, `FISHCUT_DATA_DIR`, `FISHCUT_PROJECTS_DIR`, `FISHCUT_DAEMON_PROJECTS_DIR`를 지운다(#1129). `daemon` 표시가 붙은 검사에는 실행기가 시작한 데몬의 `FISHCUT_DAEMON_*`를 보낸다. 실행기 시험은 검사 및 자식 프로세스가 바깥 데몬 경로를 받지 않고, 외부 sentinel, 고정 미디어 도구 경로, 실행기가 띄운 데몬 연결이 보존되는지 확인한다. 시험이 자기 데몬에 `startDaemon({env: {FISHCUT_PROJECTS_DIR}})`로 폴더를 주는 경우만 예외다: `e2e/daemon.ts`가 그 값을 `FISHCUT_DAEMON_PROJECTS_DIR`로 넘기고 `lib/daemon.sh`가 그 폴더를 쓴다(#1149, 예: 데몬 둘이 각자 폴더를 갖는 `apps/web/test/project.e2e.test.ts`, 폴더를 보는 `path.e2e.test.ts`, `start-screen.e2e.test.ts`). `e2e-harness.test.ts`가 두 경우를 본다.
