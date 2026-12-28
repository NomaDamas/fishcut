# 재현 초안 Proof 하네스

레퍼런스 한 편에서 만든 재현 초안(CapCut 초안)을 AC-1부터 AC-4와 AC-6으로 잰다. 각 항목의 측정 기준은 아래 [항목](#항목)에 있다. AC-5는 사용자가 나란히 보고 정하며 이 하네스는 판정하지 않는다.

## 쓰는 법

```bash
bash scripts/remake-proof/run.sh [--ac N]... [--ref R1] [--calibrate] [--skip-proof] [--json]
REMAKE_STUB=1 bash scripts/remake-proof/run.sh --calibrate   # 재현 명령이 생기기 전에 지표를 시험한다
```

- `run.sh`는 임시 데몬을 켜고(데이터 폴더와 프로젝트 폴더는 `.remake-proof/<타임스탬프>/`, `~/.fishcut`와 `~/Movies/Fishcut`은 쓰지 않는다) 30초 안에 `./fishcut health`가 답하기를 기다린 뒤, 끝날 때(trap) 데몬과 자식 프로세스를 끈다. 켜고 끄는 일은 `scripts/capcut-proof/env-up.sh`, `env-down.sh`가 하며 `CAPCUT_PROOF_DIRNAME`, `CAPCUT_PROOF_STAMP`로 폴더 이름만 바꿔 쓴다(기본값은 capcut Proof 그대로).
- 항목마다 한 줄이다: `PASS AC-n <수치>` 또는 `FAIL AC-n <이유>`. 줄 앞에 `remake=stub` 또는 `remake=command`가 붙는다. 요청한 항목이 모두 PASS일 때만 종료 코드 0이다. 보고서는 `.remake-proof/<타임스탬프>/report.json`과 `ac-<n>.json`(git이 무시한다).
- `INFO AC-1 app-open: needs screenshot evidence`: CapCut 앱이 초안을 여는지는 이 하네스가 자동화하지 않는다. 컴퓨터 조작으로 찍은 스크린샷과 체크리스트의 경로를 `FISHCUT_REMAKE_APP_EVIDENCE`에 주면 줄이 그 파일이 있는지 알려 준다.
- 미디어 위치: `FISHCUT_REMAKE_REFS_DIR`(기본 `<저장소>/research/2026-11-18-reference-remake/references`). 파일은 `fixtures/references.json`의 sha256과 맞아야 쓰고, 없거나 다르면 해당 항목이 FAIL이다.
- 분석 기록 위치: `FISHCUT_REMAKE_ANALYSIS_DIR`(기본은 미디어 폴더 옆 `analysis/`)의 `<ID>.record.json`(`./fishcut reference record <id> --json`의 출력) 또는 rea-video 분석 묶음(`FISHCUT_REMAKE_BUNDLE_<ID>` 또는 `<ID 소문자>-rea/`, `readAnalysisRecord`로 읽는다). BGM 비교는 묶음의 `stems/music.wav`(레퍼런스 배경음)를 쓴다.
- 무거운 작업(렌더)은 `scripts/proof/lib/with-heavy-lock.sh`를 거친다(`FISHCUT_PROOF_HEAVY_LOCK`으로 바꾼다).

## 항목

| 항목 | 재는 것 |
|---|---|
| AC-1 | 초안 폴더 이름 `fishcut-test-remake-*`, `capcut show`가 읽는다, `capcut import` -> `capcut write` -> `capcut show`가 같은 트랙과 조각 수를 낸다, 글자는 글자 조각이다(그림으로 구운 것 0) |
| AC-2 | 초안의 BGM 조각들을 놓인 대로 섞은 소리와 레퍼런스 배경음 stem의 상관(`bgm_corr`, 지연 `bgm_lag_ms`가 창 안에서 한도 이하). 분석한 효과음마다 일대일로 50 ms 안에 놓인 조각이 있고 `source`, `license`, `score`가 있다. 초안을 `capcut render`로 그린 소리가 놓인 계획과 맞는다(`render_vs_plan_corr`: 조각마다 원본 구간, 속도, 음량, 페이드를 반영해 섞은 계획과 전체 소리의 상관, `render_bgm_band_corr`: 효과음 구간을 빼고 저음역만 본 상관으로 BGM을 잰다) |
| AC-3 | 분석의 OCR 읽기를 재현 규칙(`groupCaptions`, `packages/core/remake/README.md`의 「글자 묶기」)으로 묶은 글자마다 글자 조각이 있다(시작과 끝 1 프레임 안, 위치는 묶은 상자 중심에서 한도 안, 색, 테두리). 분석에 들어오는 애니메이션이 있으면 글자 조각에도 설정돼 있다(`anim_in_set a/b`). 읽기마다 요약의 글자 하나(`texts[].caption_ids`)에 들어 있거나 `skipped[]`(`what: "text"`)에 이유와 함께 버려져 있어야 하고 둘 다이거나 어느 쪽도 아니면 FAIL이다(`readings`, `in_texts`, `dropped`, `unaccounted`, `twice`, #1488) |
| AC-4 | 컷마다 방식(`harness` 또는 `previz`). 그 밖의 방식과 `filled: false`는 자리 클립이다. 방식은 같은 분석 기록에 재현 규칙(`decideMethod`, `packages/core/remake`: 판독이 정한 재료 종류, 요약에 적힌 검출기 `evidence`, 그다음 재료 종류 기본값)을 다시 적용한 답과 같아야 하고 요약의 `decided_by`도 같아야 한다. 방법 파일(`decided_by: method-file`)이 고른 컷은 두 방식 어느 쪽이든 되지만 `reason`이 있어야 한다(#1441: 원래 `production.kind`만 보는 규칙은 판독과 방법 파일을 무시했다). 리메이크 명령이 만든 프리비즈 클립은 컷 길이 내내 움직여야 한다(#1588, `apps/cli/src/remake-proof/previz-clip.ts`, 숫자는 `previz-clip.json`): 레퍼런스가 움직이는 동안 한 그림을 붙잡으면, 트랙이 움직이는데 클립이 정적이면, 카메라만 움직이고 그린 손이 따라가지 않으면(손목 이동량이 잰 것의 30% 미만) 실패다 |
| AC-6 | `./fishcut check`, `bash scripts/check.sh`, 도구 pytest, capcut Proof 하네스 pytest, proof(가짜 음성 공급자), 이 하네스의 시험. `--skip-proof`는 개발용이고 그때 AC-6은 설계상 FAIL이다 |

## 기준치

`thresholds.json`이 정본이다(`run.sh --calibrate`가 쓴다). 같은 입력을 두 번 만들어 잰 바닥값, 일부러 깨뜨린 조각(효과음 하나를 200 ms 밀기, BGM을 2초 밀기, 글자 조각 하나 지우기와 옮기기)이 그 기준치에서 FAIL하는지, BGM 한도를 가르는 소리(효과음 stem, 말소리 stem, 원본 믹스)의 상관이 로그에 남는다. 깨뜨린 조각이 PASS하면 `CALIBRATE FAILED`다. 기준치 파일이 없으면 AC-2와 AC-3은 FAIL이다.

## 재현 명령 계약 (행 6이 맞출 것)

하네스는 실행 폴더에 원본 프로젝트를 만들고(`./fishcut create`), 그 프로젝트에 `./fishcut reference add <미디어> --project <원본> --json`으로 레퍼런스를 넣은 뒤(출력의 `reference_id`), 지표가 읽는 분석 묶음을 `--bundle`로 넘겨 부른다. 그래서 명령이 놓는 자막과 효과음과 지표가 재는 분석이 같다.

```
./fishcut reference remake <reference-id> --project <원본 프로젝트> [--bundle <분석 묶음 폴더>] --draft-out <폴더> --json
```

1. `--draft-out`에 CapCut 초안 폴더 `fishcut-test-remake-*`를 새로 쓴다(이미 있으면 거절). 초안은 `./fishcut capcut show`, `capcut import`, `capcut write`가 그대로 읽고 쓴다. Fishcut 프로젝트 폴더도 함께 만든다.
2. 표준 출력 JSON 한 개: `{"ok": true, "draft": "<초안 폴더>", "project": "<프로젝트 폴더>", "summary": <요약>}`. 요약 대신 `--draft-out` 옆 `remake-summary.json`도 읽는다.
3. 요약 `fishcut.remake-summary`: `bgm[]`(`file`, `at_us`, `source`, `license`, `score`, `status`는 `confirmed|candidate|unconfirmed`, `sha256`), `sfx[]`(`file`은 초안 조각의 이름과 같다, `at_us`, `type`, `source`, `license`, `score`), `cuts[]`(`index`는 분석의 컷 번호, `start_us`, `end_us`, `method`는 `harness` 또는 `previz`, `filled`가 `false`면 그 방법의 클립이 아직 없는 자리 클립이라 AC-4가 자리 클립으로 센다, `decided_by`는 `method-file|review|evidence|default`, `evidence`(트랜스코드로 의심스러운 `cg_3d` 컷에 검출기가 읽은 값, 없으면 null), `reason`, `clip`(리메이크 프로젝트 안 클립의 절대 경로, 자리 클립이면 null), `facts`(만든 쪽이 잰 값. 프리비즈는 `track_motion`, `wrist_travel`)). 값이 없는 칸은 `null`이고 칸 자체를 빼지 않는다. 건너뛴 항목과 이유는 `skipped[]`에 둔다.
4. 글자 조각은 레퍼런스에 보이는 글자마다 하나다: 분석의 OCR 읽기 가운데 잡음과 영상 속 글을 이유와 함께 `skipped[]`(`what: "text"`, `id`는 읽기 id)에 남기고, 한 덩어리의 읽기는 글자 하나로 묶는다(`texts[]`의 `caption_id`는 첫 읽기, `caption_ids`는 묶은 읽기 전부, #1488). 글자 조각에는 `animation_in`(코어 조각 값)에 들어오는 애니메이션이 설정돼 있다. `capcut` 쓰기는 글자 조각의 들어오는 움직임을 `animations.json`의 CapCut 이름과 이 Mac의 캐시 번들이 있는 프리셋만 쓴다(#1441, #1455: `fade_linear`, `type_on`, `rise`(분석의 slide는 방향이 없어 위로 밀기), `pop`). 이 Mac의 캐시에 번들이 없으면 그 움직임은 요약 `skipped[]`에 `not-supported`로 남는다.
5. 효과음과 BGM 조각은 CapCut의 `sound`와 `music` 항목으로 쓴다(`capcut sfx add`, `capcut music add`와 같다). 하네스가 BGM과 효과음을 그 종류로 가른다.

BGM `status`가 `confirmed`가 아니면(R1은 커버라 `unconfirmed`) AC-2 줄은 BGM 상관을 보고만 하고 통과로 세지 않는다. `INFO AC-2 BGM <id> status=...` 줄이 따로 나온다. 원곡 오디오는 `fixtures/bgm-pins.json`의 sha256과 맞아야 하고(YouTube 업로드 선택이 실행마다 바뀔 수 있다), 핀이 없거나 다르면 AC-2가 FAIL이며 줄에 넣을 sha256이 나온다. 핀 파일은 git에서 무시하는 `<refs>/bgm/<sha256>.<ext>`에 두고(곡 제목, 받은 때, 받은 도구는 핀 항목에 적고, 받은 주소는 적지 않는다), 하네스가 `reference remake --audio-file --audio-sha256`로 그 파일을 넘겨 두 실행이 같은 바이트를 쓴다. 핀 파일이 없으면 FAIL이고 검색으로 대신하지 않는다. 데몬은 찾은 원곡 소리를 데이터 폴더 `cache/bgm/<sha256>.<ext>`에 해시로 보관해 다음 실행에서 검색 전에 쓰고, `bgm.json`의 `audio.origin`이 `download`, `cache`, `supplied` 중 어느 쪽인지 적는다. 스텁은 원곡이 없어 핀을 보지 않는다.

`REMAKE_STUB=1`은 같은 요약 모양으로 분석 기록에서 최소 초안을 만든다. 모든 컷이 레퍼런스 자체 화면(`method: stub`)이라 AC-4는 설계상 FAIL이고, 글자 애니메이션을 쓸 수 없어 AC-3도 그 칸에서 FAIL이다. 지표가 도는지와 깨뜨린 조각이 잡히는지를 시험하는 용도다.
