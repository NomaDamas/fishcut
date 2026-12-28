# 글자 조합을 에이전트가 넣거나 만들기

글자 조합(`docs/glossary.md`)은 글자 조각 여럿을 자리, 글자 서식, 시작 시각과 함께 묶은 데이터다. 넣으면 조각마다 새 `글자` 트랙에 놓이고, 한 번 넣은 글자들은 그 넣음의 단락이다(`combo_group`, `combo_paragraph`). Fishcut에는 설명을 받아 조합을 만드는 생성 공급자가 없다. 설명으로 조합을 고르거나 만드는 일은 사용자의 에이전트(Claude Code, Codex)가 아래 순서로 한다.

## 있는 조합에 글을 넣기

1. 조합 목록을 읽는다. 답의 `layers`가 단락 순서(1번째 단락이 처음)다.

    ```bash
    ./fishcut --project <프로젝트> text-combos --json
    ```

2. 사용자의 설명에 맞는 조합을 고르고 단락마다 글을 정한다. 빈 글은 조합의 견본 글을 둔다.
3. 재생 헤드 자리에 넣는다. 명령 하나(`text.insert_combo`)이고 기록 한 칸이다.

    ```bash
    ./fishcut --project <프로젝트> apply '{"type":"text.insert_combo","params":{"combo_id":"combo.headline","at_us":2000000,"texts":["오늘의 소식","새 기능이 나왔습니다"]}}'
    ```

4. 넣은 뒤 단락의 글은 편집기 속성의 "글자 조합" 세부 탭에서, 또는 `text.set_content`로 고친다. 되돌리려면 `undo` 한 번이다.

## 새 조합 만들기

새 조합은 저장소 데이터이므로 코드 변경과 같은 길(`CONTRIBUTING.md`)로 간다. `packages/core/templates/text-combos/<id>.json`(`schema` `fishcut.text-combo`)을 있는 파일과 같은 모양으로 쓰고, `bun test packages/core/templates`가 모든 조합을 빈 문서에 넣어 검사한다. 칸의 뜻은 `packages/core/templates/README.md`의 글자 조합 절이다.

## 하지 않는 것

- 생성 모델이나 유료 API를 사용자에게 묻지 않고 들이지 않는다.
- 조합의 글자를 손으로 하나씩 넣지 않는다. 그러면 단락으로 묶이지 않는다.
