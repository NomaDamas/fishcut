# fishcut-stage-gates

Claude Code 훅 플러그인이다. 에이전트가 `fishcut speech synthesize`, `export`, `publish upload`(같은 작업의 `job speech.synthesize`, `job export.render`, `job publish.upload`)를 부르기 전에 `fishcut stage hook`으로 그 프로젝트의 제작 단계([단어장](../../docs/glossary.md))를 보고, 대본 승인, 시각 검증, 편집 초안 승인이 끝나지 않았으면 명령을 막고 까닭을 알린다. `publish upload`에 `--file`이 있으면 그 파일이 승인한 영상이거나 승인 뒤의 이 프로젝트 내보내기인지도 본다. 프로젝트의 `stages.json`을 Write나 Edit로 바로 고치는 것도 막는다.

정본은 Fishcut 저장소의 `./fishcut stage` 명령이다. 단계 목록과 관문은 `packages/core/project/stage-rules.json`, 판정은 `packages/core/project/README.md`의 「제작 단계」, 명령은 `apps/cli/README.md`의 `stage`다. Fishcut CLI 자체도 관문이 걸린 명령을 실행하기 전에 기본으로 같은 판정을 강제하며(`--skip-stage-check`로만 건너뛴다, #2481), 이 플러그인은 셸 호출 앞에서 한 번 더 막고 `--skip-stage-check` 우회나 `stages.json` 직접 편집까지 차단한다. 이 플러그인 없이도 `./fishcut stage check --for <명령>`으로 같은 판정을 받는다. 플러그인은 선택이고 공개본 사용자에게 필수가 아니다.

## 설치

- 한 세션에서만 쓰기: `claude --plugin-dir <체크아웃>/plugins/fishcut-stage-gates`
- 전역 설정에는 등록하지 않는다(#1609). 쓸 세션마다 위 옵션으로 켠다.
- 훅이 부를 체크아웃은 이 순서로 찾는다: `FISHCUT_STAGE_BIN`(체크아웃의 `fishcut` 경로), 세션의 프로젝트 폴더(`CLAUDE_PROJECT_DIR`)의 `fishcut`, 명령에 적힌 절대 경로의 `fishcut`, PATH의 `fishcut`. 찾지 못하면 막지 않고 한 줄만 알린다.
- 판정이 막음(종료 코드 2)일 때만 막는다. 다른 오류는 통과시킨다.

## 시험

`bun test apps/cli/test/stage.test.ts`가 합성한 훅 입력으로 두 스크립트를 돌린다(막음, 통과, 관계 없는 명령, 깨진 입력).
