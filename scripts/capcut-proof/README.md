# CapCut 렌더 Proof 하네스

국제판 CapCut 평문 초안의 무손실 왕복, 골든과의 렌더 비교, 자원 분류, 편집 명령, 클립 삽입과 저장소 검사를 실행한다. 시험 초안과 내보내기 설정은 [시험 세트](../../docs/capcut/test-set.md), 프레임과 오디오의 판정 조건은 [비교 기준치](../../docs/capcut/thresholds.md)에 있다.

## 쓰는 법

```bash
bash scripts/capcut-proof/env-up.sh        # 설치 확인, 고정 ffmpeg, 임시 데몬을 켠다
./fishcut capcut proof                     # AC-1 .. AC-6 전부. 하나만은 --ac N
bash scripts/capcut-proof/env-down.sh      # 임시 데몬을 끄고 프로세스가 남지 않았는지 확인한다
```

- `./fishcut capcut proof`는 항목마다 한 줄을 stdout에 쓴다: `PASS AC-n <수치>` 또는 `FAIL AC-n <이유>`. 요청한 항목이 모두 PASS일 때만 종료 코드 0이다. `--json`은 보고서 전체를 JSON 한 개로 쓴다.
- 보고서는 저장소 루트의 `.capcut-proof/<타임스탬프>/report.json`과 항목별 `ac-<n>.json`이다. 폴더는 git이 무시한다.
- 골든이나 필수 표본이 빠지면 해당 항목에 `FAIL`과 이유가 표시된다.
- `--skip-proof`(개발 전용)는 AC-6에서 `scripts/proof.sh`만 실행하지 않는다. 그 AC-6은 설계상 FAIL이다.
- 추적 이슈를 열어 두고 중간본을 머지할 때는 `FISHCUT_AC13_RESULT_BRANCH`에 검증할 PR의 head 브랜치 이름을 지정한다. AC-6 안의 [저장소 정리 검사](../proof/README.md)가 열린 PR의 소속을 확인할 때 이 값을 사용한다.

## 내보내기 스윕과 알파 색 오차 (#1350)

- `FISHCUT_CAPCUT_SNAPSHOT_DIR=<스냅샷 루트> python3 -I scripts/capcut-proof/export_sweep.py --out <저장소 밖 보고서 폴더>`: 스냅샷의 초안을 모두 가져와(`capcut import`) 낮은 해상도(기본 480p)로 내보낸다(임시 데몬, `~/.fishcut`는 쓰지 않는다). 90초 이하 초안은 통째로, 더 긴 초안은 처음 그려지는 조각에서 시작하는 20초 구간만 내보내 시간을 묶는다. 조각이 하나도 없는 빈 초안은 데몬이 `empty_document`로 거절하므로 실패가 아니라 "빈 초안, 내보낼 것 없음"으로 센다. 보고서는 `--out`의 `sweep.json`, `sweep.md`(초안, 가져오기, 내보내기, 구간, 시간, 오류)이고 `--out`은 저장소 밖이어야 한다. 시험은 `tests/test_export_sweep.py`.
- `bun scripts/capcut-proof/stacked-alpha-psnr.ts <알파 영상>`: 알파 영상의 쌓은 알파 H.264 복사본(#1347)을 실제 내보내기 페이지로 평평한 배경 위에 그리고, ffmpeg가 원본을 같은 배경 위에 합성한 프레임과 PSNR로 비교한다(전체 프레임과 알파가 0도 255도 아닌 픽셀).

## 구조

- `apps/cli/src/capcut.ts`는 `capcut` 명령 묶음이다. 렌더와 편집은 데몬을 쓴다.
- `apps/cli/src/capcut-proof/registry.ts`가 항목 표다. 각 항목의 검사 파일(`ac-1.ts`부터 `ac-6.ts`까지)이 `AcCheck`를 내보낸다.
- `AcCheck`는 `{pass, summary, detail}`을 돌려준다. 던진 오류는 러너가 그 항목의 FAIL로 바꾼다.
- AC-6은 `./fishcut check`, `bash scripts/check.sh`, `./fishcut check --suites --only scripts/tools`, `./fishcut check --suites --only scripts/capcut-proof`, 내보내기 렌더 시험(`export-render-tests`), `bash scripts/proof.sh`를 차례로 실행한다. 두 pytest suite 모두 정본 도구 스크립트가 `scripts/tools/tests/requirements.txt`와 날짜 cutoff를 적용한다. 각 pytest와 proof는 `scripts/ffmpeg/env.sh`로 고정 ffmpeg를 켠다. proof만 가짜 음성 공급자로 돈다: `DEV_DEMO_TTS=fake`, `FISHCUT_AC7_TTS=fake`, `FISHCUT_PROVIDER_MODULES=<저장소>/packages/core/providers/test/fake-speech.ts`; 이 goal은 음성 합성을 돌리지 않는다. AC-6 줄에 `speech=fake`가 찍힌다. 결과는 `ac-6.json`에 남긴다. 단위 시험은 주입한 러너로 배선만 확인한다(`apps/cli/test/capcut-proof.test.ts`).
- 내보내기 렌더 시험 단계는 `ac-6.ts`의 `EXPORT_RENDER_TESTS`(Electron이나 고정 ffmpeg가 없으면 건너뛰는 `apps/server/test/export-*.test.ts`, proof의 어느 AC도 돌리지 않는 것)를 `FISHCUT_E2E_REQUIRE=1 bun test`로 돌린다. 도구가 없으면 그 시험이 실패하고, 목록의 파일이 없거나 시험이 하나라도 실패하거나 건너뛰면 단계가 FAIL이다. `bun test`는 건너뛴 시험이 있어도 0으로 끝나므로 단계가 출력의 `N skip`을 직접 센다. 같은 종류의 시험을 새로 만들면 이 목록에 한 줄을 더한다.

## 아무것도 비교하지 않고 통과하지 않는다 (#1302)

- 러너는 단계를 자기 프로세스 그룹에서 돌리고 시간이 다 되면 그룹 전체에 SIGTERM, 3초 뒤 SIGKILL을 보낸다. 출력 파이프는 짧게만 기다린다. 손자 프로세스가 멈춰도 증명이 멈추지 않고 고아가 남지 않는다.
- AC-1과 AC-3은 스냅샷을 읽기 전에 `manifest.json`과 대조한다: 폴더 목록과 `draft_count`가 같고, 초안이 49개 이상이고, 모든 파일의 sha256과 크기가 맞고, 목록에 없는 파일이 없고, CapCut 9.8.0 이상이 저장한 초안이 있어야 한다. 한 줄의 `snapshot_files_verified=N`이 대조한 파일 수다.
- AC-3은 모르는 `materials` 종류(미분류)와 끊긴 참조를 FAIL로 센다. `not-supported`는 `docs/capcut/unsupported.md` 표의 줄(기능 id, 종류를 부르는 필드 칸, 이유)이 있어야 한다. CapCut 폴더의 시험 초안도 분류한다: `unsupported-probe`는 `testset.json`의 `features`를 모두 `not-supported`로 내야 한다. 다른 초안은 기본적으로 하나도 내지 않지만, 앱-authored 표본에서 캐시 부재나 의도적인 보존 경계를 증명한 경우 `allowed_not_supported`에 그 기능을 선언하고 그 초안에서 해당 기록이 실제로 나오는지 확인한다.
- AC-2는 `testset.json`의 `compare_with_golden`이 비었거나, 이름이 `drafts`에 없거나, `expected_compare_count`와 다르면 FAIL이다. 기준치 파일은 한도 키가 모두 숫자여야 하고(없는 키는 거절) `per_draft` 항목마다 `reason`이 필요하다. `status`가 `final`이 아니거나 대조군 기록(`controls_record`)이 없으면 FAIL이다(`docs/capcut/thresholds.md`).
- 골든은 `golden-manifest.py`가 적은 `problems`가 있거나 `provenance`가 없거나 Fishcut이 만든 파일로 보이거나(컨테이너 태그에 fishcut. Fishcut 내보내기는 `comment=Fishcut export`를 쓴다, `apps/server/test/export-container-tag.test.ts`) Fishcut 자신의 렌더와 바이트가 같으면 거절한다. 아직 CapCut 내보내기의 컨테이너 태그를 정하지 못했다. 첫 골든이 오면 그 태그를 `provenance`의 기준으로 더 좁힌다.
- AC-4는 `[feature: id]` 시험이 통과하고, 그 시험 본문이 줄의 명령을 실제로 부르고(`"segment", "split"` 같은 인자 또는 문장. 시험 이름과 그 위의 주석은 세지 않는다), 단언이 하나 이상 있고, 줄의 명령이 레지스트리에서 그 줄 id를 `features`로 갖는 것만 센다. `-`는 조작할 것이 없는 줄(`not-supported` 또는 `그릴 것 없음`)만 면제한다. 렌더 시험 초안은 골든과 비교하는 초안이어야 하고, 명령 시험 하나라도 실패하면 AC-4가 FAIL이다.
- `env-up.sh`와 `ac-2`는 사용자 폴더(`~/.fishcut`, `~/Movies/Fishcut`)를 `..`, 중복 슬래시, 대소문자, 심볼릭 링크를 풀어 거절한다. `env-down.sh`는 데몬의 자식 프로세스(작업 워커, 내보내기 렌더러)까지 찾아 끝났는지 확인한다.

## AC-2 (렌더가 골든과 같은가)

`./fishcut capcut proof --ac 2`는 `testset.json`의 시험 초안(`unsupported-probe` 빼고 20개)마다 `./fishcut capcut render`로 골든과 같은 설정(H.264 MP4, 30 fps, 높은 비트 전송률, 문서 크기)의 영상을 만든다. `--project-out`으로 가져온 프로젝트와 영상 파일(`.capcut-proof/<타임스탬프>/ac-2/<태그>/project/exports/render.mp4`)을 남기고, 골든과 `./fishcut compare --json`으로 비교한다.

- 골든은 `golden-manifest.py`가 쓴 `manifest.json`의 sha256이 파일과 맞고, 그 초안의 `draft_info.json` 해시가 내보낸 때와 같아야 쓴다. 없거나 어긋나면 `FAIL AC-2 missing golden <태그>`처럼 이름을 대고, 건너뛰지 않는다.
- 기준치는 `scripts/capcut-proof/thresholds.json` 한 곳이다(`per_draft`로 초안별 값). 근거와 측정 기록은 `docs/capcut/thresholds.md`.
- **임시 데몬이 있어야 한다.** `bash scripts/capcut-proof/env-up.sh` 뒤에 돌린다. 셸에 `FISHCUT_DATA_DIR`, `FISHCUT_PROJECTS_DIR`이 없으면 증명이 `env-up.sh`가 남긴 `.capcut-proof/env.state`(실행 폴더의 `env.sh`가 경로의 정본)를 읽어 쓴다. 변수가 하나만 있거나, 경로가 `~/.fishcut`, `~/Movies/Fishcut` 아래이거나, 기록된 데몬이 `./fishcut health --no-start`에 답하지 않으면(낡은 상태) FAIL이다. 내보내기는 Electron이 필요하다: 없으면 `FISHCUT_ELECTRON=<Electron 실행 파일>`을 `env-up.sh` 전에 내보낸다.
- `--calibrate`는 같은 초안을 한 번 더 가져와 내보낸 것(Fishcut끼리의 잡음 바닥)과 망가뜨린 사본(조각 1프레임 밀기, 크기 5퍼센트, 소리 -6 dB, 소리 한 조각 음소거, 글자 하나 지우기. 뒤의 둘은 소리나 글자가 있는 초안만. 불투명도는 렌더러가 온전히 그릴 때까지 뺀다)을 재서 `ac-2.json`의 `calibration`에 쓴다. 골든이 있는 초안은 골든을 기준으로 재고(보통 렌더가 한도 안이고 대조군이 한도에서 FAIL이어야 하고 아니면 AC-2가 FAIL), 없는 초안은 Fishcut 자신의 렌더를 기준으로 한다.
- 비교는 `./fishcut compare --json`이 색 범위, 행렬, 프레임 속도를 맞춘 뒤 잰다(`docs/capcut/thresholds.md`, `scripts/tools/compare_metrics.py` 머리말).
- `ac-2.json`의 `detail.counts`는 시험 대상(`drafts`), Fishcut이 파일로 내보낸 수(`rendered`), 확인된 CapCut 골든과 유효한 지표를 얻은 수(`compared`), 현재 품질 기준을 충족한 수(`within_thresholds`)를 보여 준다. 초안별 근거는 `detail.drafts[]`의 `status`, `reason`, `metrics`, `failures`에서 확인한다. 기준치가 잠정이면 수치가 범위에 들어도 전체 AC-2는 실패한다.

## 임시 환경

`env-up.sh`는 `.capcut-proof/<타임스탬프>/` 아래에 `daemon-data`(`FISHCUT_DATA_DIR`)와 `projects`(`FISHCUT_PROJECTS_DIR`)를 만들고, 소켓은 짧은 임시 폴더에 둔다(macOS는 소켓 경로가 104바이트까지다). `. <폴더>/env.sh`로 같은 변수를 셸에 올린다. `./fishcut health`가 이 체크아웃의 빌드로 30초(`FISHCUT_CAPCUT_PROOF_READY_TIMEOUT`) 안에 답하면 준비된 것이다.

`~/.fishcut`, `~/Movies/Fishcut`은 쓰지 않는다. env.sh를 올리지 않은 셸의 `./fishcut` 명령은 그 기본 폴더로 가므로, 임시 데몬을 확인할 때는 env.sh를 먼저 올린다.

## 초안 스냅샷과 버전 확인

- `python3 -I scripts/capcut-proof/snapshot.py --as-of <날짜> --out-root <저장소 밖 폴더>`: CapCut 초안 스냅샷을 sha256 목록과 함께 복사한다. AC-1은 이 스냅샷을 읽는다.
- `python3 -I scripts/capcut-proof/version_watch.py --out-root <폴더>`: 설치된 CapCut 버전을 기록해 바뀌었는지 확인한다.

시험은 `scripts/capcut-proof/tests/`이고 AC-6에서 `./fishcut check --suites --only scripts/capcut-proof`로 돈다. 두 pytest suite는 `scripts/tools/fishcut_tools.py`의 공통 의존성 목록과 날짜 cutoff를 사용하고, AC-6은 두 명령 전에 `scripts/ffmpeg/env.sh`를 적용한다.

## 지표 도구

비교 도구는 하나다. `./fishcut compare <a> <b> --json`(`scripts/tools/fishcut_tools.py`, 계산은 `scripts/tools/compare_metrics.py`)이 측정만 하고 기준치는 정하지 않는다. 기준치는 측정 뒤 행 8이 고른다.

| 항목 | 값 |
|---|---|
| 영상 모양 | 크기, fps, 프레임 수, 길이의 일치와 길이 차이(a 프레임 길이의 절반 이내면 같은 길이) |
| 프레임 SSIM | 먼저 두 파일을 tv 범위 bt709 yuv420p와 a의 프레임 눈금(타임스탬프 기준, 속도 불변)으로 맞춘 뒤(`normalise` 칸) ffmpeg `ssim`의 프레임별 `All`: 평균, 5번째 백분위수, 최솟값, 나쁜 프레임 5개 |
| 소리 채널 | 두 파일을 2채널 16 kHz로 맞추고(모노는 두 채널에 같은 크기로, 3채널 이상은 스테레오로 내려 섞음) 채널마다 같은 채널끼리 잰다. `audio.correlation`, `audio.spectral.lsd_db`, `audio.loudness.diff_lu`는 가장 나쁜 채널의 값이고 채널별 값은 `audio.channels`에 있다 |
| 잡음 바닥 | 스펙트럼 칸이 -90 dBFS보다 조용하면 무음으로 본다(바닥 아래 칸은 바닥으로 읽는다. 음은 진폭 -90 dBFS 위면 남고, 넓은 잡음은 RMS 약 -70.7 dBFS까지 무음으로 읽힌다. 상관은 RMS가 -70.7 dBFS 아래인 채널을 무음으로 본다). 근거는 `docs/capcut/thresholds.md` 「소리 지표의 바닥과 채널」 |
| 파형 상관 | 채널마다 앞에서부터 정렬한 피어슨 상관. `best_lag_ms`는 상관이 가장 낮은 채널의 +-100 ms 안 최고 상관 이동량 |
| 스펙트럼 거리 | 512 샘플 한 창, 간격 256의 STFT 로그 스펙트럼 거리(dB). 식은 `compare_metrics.py` 머리말 |
| 통합 음량 | EBU R128(`ebur128` 필터) LUFS. `a_lufs`, `b_lufs`는 파일 전체이고, `diff_lu`는 채널마다 잰 차이(b - a, LU) 중 가장 큰 것이라 `b_lufs - a_lufs`와 다를 수 있다 |

시험은 `scripts/tools/tests/test_compare_metrics.py`와 `test_compare_audio.py`다. 같은 쌍은 SSIM 1과 상관 1, 옮기거나 색을 바꾼 사본은 더 낮은 점수, 작게 만든 사본은 음량 차이를 보인다. 들리지 않는 잡음만 다른 쌍은 소리 한도 안이고, 좌우를 바꾼 쌍과 한 채널만 틀린 쌍은 잡힌다.

## AC-5 증강 확인

`./fishcut capcut proof --ac 5`(`apps/cli/src/capcut-proof/ac-5.ts`)가 `.capcut-proof/<타임스탬프>/ac-5/`에서 처음부터 만들어 확인한다. 단계와 기준은 파일 머리말이 정본이다.

- 입력: `augment/hf-card`(HyperFrames, 투명, 2초), `augment/three-cube`(three.js, 투명, 2초, 번들은 실행 때 `product-stage`에서 복사), 기본 영상(ffmpeg `gradients` 6초 640x360), 합성 초안 `packages/core/capcut/fixtures/synthetic-empty`.
- 출력 초안은 `fishcut-test-augment` 하나이며 투명 클립은 ProRes 4444다.
- 초안을 다시 읽어 조각 3개의 트랙, 시각, 범위, 클립 파일을 확인한다. 같은 초안을 `./fishcut capcut import`로 가져와 임시 데몬으로 내보낸다. 데몬은 ProRes를 [쌓은 알파 복사본](../../apps/server/README.md)으로 읽는다. 영상의 5개 구간(클립 밖 3개, 클립 안 2개)을 ffmpeg가 기본 영상과 클립 파일로 합성한 기준 영상과 `./fishcut compare --json`으로 비교한다. 각 구간의 프레임 SSIM 평균 기준은 0.96이다. 클립을 0.5초 늦게 둔 대조군은 두 클립 구간 모두 기준치 아래여야 한다.
- 열기 증거는 생성 입력에 묶인다. 생성 입력은 `fishcut-test-augment` 초안의 내용을 정하는 파일과 폴더(AC-5 검사, `capcut insert`, 새 항목, 초안 쓰기, 증강 컴포지션, 빈 초안, 고정한 HyperFrames, three.js, ffmpeg)이고, 목록과 이유는 `apps/cli/src/capcut-proof/ac-5-inputs.ts`의 `GENERATION_INPUTS`가 정본이다. 작업 트리의 내용(커밋하지 않은 변경 포함)으로 해시를 낸다. 증거의 `inputs_sha256`이 없거나 지금 해시와 다르면 `FAIL AC-5 CapCut open check stale (...)`이 바뀐 입력을 이름으로 대고 다시 열라고 한다. 이전 실행의 증거를 지금 해시로 고쳐 쓰지 않는다. CapCut이 지금 코드가 만든 초안을 열기 전까지 AC-5는 FAIL이다.
- 다시 기록하는 순서:
    1. `./fishcut capcut proof --ac 5`를 돌린다. 열기 단계 전까지 통과하면 `.capcut-proof/<타임스탬프>/ac-5.json`의 `detail`에 `draft_path`와 `inputs`가 남는다.
    2. `./fishcut capcut write <.capcut-proof/<타임스탬프>/ac-5/project> --out '<CapCut drafts>/fishcut-test-augment'`로 앱에 열 초안을 만든다. 쓴 `draft_info.json`의 SHA-256이 `detail.draft_path`의 것과 같은지 확인한다.
    3. CapCut이 저장하기 전에 그 초안을 `<research root>/capcut-augment/fishcut-test-augment/`에 보존한다.
    4. Codex computer use로 CapCut 9.8.0에서 `fishcut-test-augment`를 열어 두 클립과 미디어가 오류 없이 열리는지 확인하고 캡처한다.
    5. `bun scripts/capcut-proof/record-opened.ts --report .capcut-proof/<타임스탬프>/ac-5.json --screenshot <캡처 절대 경로>`로 `<research root>/capcut-augment/opened.json`을 쓴다. 그 실행 뒤 생성 입력이 바뀌었거나, 보존한 초안이 그 실행의 초안과 다르거나, 캡처가 없으면 쓰지 않고 이유를 낸다.
    6. `./fishcut capcut proof --ac 5`를 다시 돌려 PASS를 확인한다.
- 증거의 다른 칸은 그대로다. 캡처나 보존한 초안 해시가 없거나 맞지 않으면 `FAIL AC-5 CapCut open check pending (...)`이 나온다.

```json
{
  "screenshot": "<absolute path to screenshot>",
  "capcut_version": "9.8.0",
  "draft": "fishcut-test-augment",
  "draft_sha256": "<SHA-256 of the preserved draft_info.json>",
  "tool": "codex-computer-use",
  "inputs_sha256": "<generation inputs hash of the AC-5 run whose draft CapCut opened>",
  "inputs": { "<listed path>": "<SHA-256 of its content>" }
}
```
