# 이중 언어 자막을 에이전트가 만들기

이중 언어 자막(`docs/glossary.md`)은 자막 트랙 하나를 다른 언어로 옮겨 같은 시각의 둘째 자막 트랙 `자막 <언어>`에 놓은 것이다. 이 기기에 번역 공급자가 없으면 편집기 자동 자막 패널의 이중 언어 자막 목록에서 언어를 고를 때 "번역 모델이 연결되지 않았습니다"와 아래 명령 두 줄이 보이고 `captions translate`는 `no_translation_model`로 거절된다. 그때는 사용자의 에이전트(Claude Code, Codex)가 직접 옮긴다. 모델을 내려받지 않는다.

## 순서

1. 원래 자막이 있는지 본다. 없으면 먼저 자동 자막(`./fishcut job captions.generate --wait`)이나 자막 파일로 만든다.
2. 옮길 자막을 읽는다.

    ```bash
    ./fishcut --project <프로젝트> captions cues --json
    ```

    답의 `cues`는 `{segment_id, start_us, end_us, text}`이고, `track_id`는 원래 자막 트랙이다. 다른 자막 트랙을 옮기려면 `--track <트랙 id>`를 붙인다.

3. 줄마다 옮긴다. `segment_id`는 그대로 두고 `text`만 바꾼다. 한 줄은 한 자막 조각이므로 줄을 합치거나 나누지 않는다. 같은 시각에 원래 자막 아래에 놓이므로 원문보다 많이 길어지지 않게 쓴다. 고유 명사, 숫자, 단위는 원문과 맞춘다.
4. 옮긴 줄을 보낸다.

    ```bash
    ./fishcut --project <프로젝트> captions add-translation --lang en <<'JSON'
    [{"segment_id": "seg_...", "text": "First line"}, {"segment_id": "seg_...", "text": "Second line"}]
    JSON
    ```

    명령 하나(`captions.add_translation`)이고 기록 한 칸(`이중 언어 자막`)이다. 같은 언어로 다시 보내면 지난 번역을 바꾼다. 원래 트랙에 없는 `segment_id`는 거절한다.

5. 결과를 확인한다. `./fishcut --project <프로젝트> show`의 마지막 기록이 `이중 언어 자막`이고, 화면에서 원래 자막 아래에 같은 시각으로 보여야 한다. 되돌리려면 `undo` 한 번이다.

## 하지 않는 것

- 번역 모델이나 유료 번역 API를 사용자에게 묻지 않고 들이지 않는다.
- 원래 자막 트랙을 고치지 않는다. 번역은 늘 `자막 <언어>` 트랙에만 쓴다.
