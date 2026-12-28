# packages/core/document

current 영상 문서의 저장 형식, 검사, 버전 확인, 직렬화다. 문서는 CapCut 초안 구조(문서 -> 트랙 -> 조각 -> 에셋, 정수 마이크로초)를 따르고, CapCut 초안을 잃지 않고 담는다(아래 "CapCut 초안과의 대응"). 에셋 종류별 칸과 규칙은 `packages/core/kinds`의 클래스가 가진다.

## 원칙

- 문서는 평범한 JSON이다. 클래스, 날짜 객체, `undefined` 값이 없다. 값은 바꾸지 않는다고 약속하고(`deepFreeze`로 강제할 수 있다) 편집은 새 문서를 만든다. 편집은 commands가 맡고 이 모듈은 만들기, 읽기, 검사만 한다.
- 화면 상태(선택, 확대, 펼침, 재생 위치)는 문서에 없다. 모르는 칸은 어느 층에서든 `unknown_field`로 거절한다. 예외는 하나, CapCut 칸 `capcut`의 안이다(아래 "CapCut 칸"). 그 칸은 객체인지만 검사하고 안은 보지 않는다.
- 시간은 모두 정수 마이크로초(`*_us`)다. 프레임 맞춤은 planner 규칙이고 문서에는 `canvas.fps`(분수)만 있다.
- 조각의 시작과 길이, 둘을 더한 끝은 모두 자바스크립트의 안전 정수 범위에 있어야 한다. 끝이 넘으면 `duration_us`에 `bad_time`을 반환한다.
- 문서 길이는 저장하지 않고 `documentDuration`으로 계산한다(값 하나에 정본 하나).

## 층별 칸

| 층 | 칸 | 소유 |
|---|---|---|
| 문서 | `schema`, `version`, `id`(프로젝트 UUID), `name`, 선택 `frame`(시작한 화면 틀 id), `style`, `template_snapshot`, `canvas`, `tracks`, `assets`, `slots`, `script`, 선택 `notes`, `guides`, `grid`, `language`, `derived_from`, 선택 `draft_links`, 선택 `capcut` | `types.ts` |
| 트랙 | `id`, `type`(`visual` \| `audio`), `name`, `layer`(visual만), `muted`, `hidden`, `locked`, 선택 `main {magnet}`(메인 트랙만), `segments`, 선택 `capcut` | `types.ts` |
| 조각 공통 | `id`, `kind`, `asset_id`, `at_us`, `duration_us`, `source {in_us, out_us}`와 선택 `source_clock`(시간 있는 종류만), `timing`, `anchors`, `props`, `keyframes`, `edited`, 선택 `stage3d_cut`(3D 컷 조각만), 선택 `disabled`(조각 끄기), 선택 `capcut` | `types.ts` |
| 조각 종류별 | `props` 안의 칸(위치, 배율, 회전, 불투명도, 혼합 모드 `blend`, 조정, 음량, 페이드, 음높이 유지 `keep_pitch` 등) | 종류 클래스 |
| 에셋 | `id`, `kind`, `name`, `source`(위치 정보), `provenance`, `props`(종류별), 선택 `timeline {tracks}`(복합 조각의 에셋만, 아래 "복합 조각"), 선택 `capcut` | 공통은 `types.ts`, `props`는 종류 클래스 |
| 노트 | `id`, `text`, `at_us`, 선택 `anchor {segment_id \| line_id, offset_us}`, 선택 `reference_id`, `author`, `status`(`open` \| `resolved`), `resolution {by, text?, entry_id?}`(해결한 노트만) | `types.ts` |

- 에셋은 `assets`에 한 번만 두고 조각이 `asset_id`로 가리킨다. 같은 영상 파일을 여러 조각이 나눠 쓴다(분할하면 조각만 늘어난다).
- 속도(단어장)는 따로 두지 않는다. `(source.out_us - source.in_us) / duration_us`가 평균 속도다. 곡선 속도는 키프레임 칸 `speed`(값이 그 시각의 속도)이고, 원본 시각 계산은 `packages/core/planner/speed.ts`의 `sourceTime`이 한다. 칸 `speed`를 `props`에 두면 종류 검사가 거절한다(키프레임 전용).
- 시간 있는 조각을 편집할 때 원래 시각 대응이 필요하면 `source_clock {source, duration_us, offset_us, speed?}`을 둔다. 처음 조각의 원본 구간, 타임라인 길이, 선택 곡선 속도 열을 보존하며, `offset_us`는 현재 조각이 그 타임라인 어디에서 시작하는지 나타낸다. 다시 나눌 때도 처음 조각의 시계를 쓴다. 바깥으로 늘인 조각의 오프셋은 음수가 되거나 끝이 처음 길이를 넘을 수 있다. 현재 조각의 양 끝을 그 시계로 계산해 마이크로초로 반올림한 값은 현재 `source.in_us`, `source.out_us`와 같아야 한다. 현재 에셋 길이와 한 프레임 여유는 실제로 재생하는 조각 구간에 적용한다. 시계가 없으면 현재 조각의 길이, 원본 구간과 키프레임으로 계산한다.
- id는 문서 전체에서 하나의 이름 공간이다(트랙, 조각, 에셋, 칸, 대본 줄과 단어, 노트). 복합 조각의 안쪽 트랙과 조각도 같은 이름 공간이다. 새 노드에는 프로젝트 UUID를 쓸 수 없다. 옛 문서에 이미 이 UUID를 쓰는 노드가 있으면 그대로 읽고 편집할 수 있다.

## CapCut 초안과의 대응

코어 문서는 CapCut 초안(국제판 CapCut의 `draft_info.json`, 평문)과 같은 짜임이다. 초안을 읽고 쓰는 코덱(`packages/core/capcut`, CapCut 판마다 하나, #1294의 코덱 행)은 아래 대응을 기계적으로 옮기고, 이 모듈은 옮긴 결과가 아무것도 잃지 않게 자리를 둔다. 칸 하나하나의 대응표는 코덱 행이 `docs/capcut/`에 둔다. 결정의 날짜와 이유는 `docs/decisions/2026-11.md` 2026-11-17 「코어 문서의 CapCut 칸」이다(#1298).

### 무엇이 무엇이 되나

| CapCut 초안 | 코어 문서 | 규칙 |
|---|---|---|
| 초안 하나 | 문서 | 문서 `id`는 Fishcut 프로젝트 UUID(소문자)다. 초안 `id`(대문자 UUID)는 다른 정체라 문서의 `capcut` 칸에 남는다 |
| `canvas_config {width, height}`, `fps` | `canvas {width, height, fps}` | `fps` 30.0은 `{num: 30, den: 1}`. `ratio`, `background`는 `capcut` 칸 |
| `tracks[]` | `tracks[]` | `audio`는 `audio` 트랙, 그 밖(`video`, `text`, `sticker`, `effect`, `filter`, `adjust`)은 `visual` 트랙이고 `layer`는 CapCut의 그리기 순서다. CapCut의 `type`, `flag`, `attribute`, `is_default_name`은 트랙의 `capcut` 칸 |
| 트랙의 `segments[]` | 조각 | `target_timerange {start, duration}` -> `at_us`, `duration_us`. `source_timerange {start, duration}` -> `source {in_us: start, out_us: start + duration}`(시간 있는 종류만). `material_id` -> `asset_id` |
| `material_id`가 가리키는 `materials` 항목(`videos`, `audios`, `texts`, `stickers`, `effects` 등) | 에셋 | 종류는 `video`, `image`(사진), `audio`, `text`, 코어가 그리지 못하는 것은 `capcut`(아래 "CapCut 조각"). CapCut은 조각마다 에셋을 따로 둔다. 그래서 가져온 문서는 조각 하나에 에셋 하나다 |
| `extra_material_refs`가 가리키는 `materials` 항목(`speeds`, `canvases`, `sound_channel_mappings`, `placeholder_infos`, `vocal_separations`, `material_colors`, `material_animations`, `beats`, `loudnesses`, `audio_fades`, `hsl` 등) | 그 조각의 `capcut` 칸 | 조각 하나만 가리키는 항목은 그 조각에 딸려 다닌다(조각을 지우면 같이 사라지고 나누면 두 조각이 같이 갖는다). 여러 조각이 같이 가리키거나 아무도 가리키지 않는 항목은 문서의 `capcut` 칸에 둔다. `materials` 목록마다의 순서도 문서의 `capcut` 칸에 남겨 다시 쓸 때 같은 순서로 놓는다 |
| `common_keyframes`, 초안의 `keyframes` | 조각 `keyframes`, 못 옮기면 `capcut` 칸 | 코덱이 속성 이름과 곡선을 옮길 수 있는 것만 코어 키프레임이 된다 |
| 그 밖의 모든 칸(`clip`의 나머지, `enable_*`, `hdr_settings`, `render_index`, `platform`, `config`, `function_assistant_info` 등) | 그 층의 `capcut` 칸 | 이름과 값 그대로 |

### CapCut 칸

- 문서, 트랙, 조각, 에셋은 선택 칸 `capcut`(JSON 객체)을 가진다. 가져온 CapCut 객체의 원문에서 자식 노드(트랙, 조각, 에셋이 된 것)를 뺀 나머지가 CapCut 이름 그대로 들어 있다. 판 11부터다.
- 검사: 객체인지만 본다(`bad_type`). 안의 키와 값은 검사하지 않는다. 그 밖의 자리에 있는 모르는 칸은 지금처럼 `unknown_field`다. 그래서 CapCut이 새 칸을 더해도 문서는 받고, 코어 칸에 오타를 낸 문서는 여전히 거절된다.
- 명령: `capcut` 칸을 읽지도 바꾸지도 않는다(예외 둘: `segment.paste`는 복사한 조각이 가진 칸을 사본에 싣고(#1319), 새 에셋을 만드는 명령은 받은 `capcut` 객체(`{list, new_entry}`)를 그대로 새 에셋에 싣는다(`readAsset`)). 노드를 남기는 명령은 그 노드의 칸을 그대로 둔다(노드를 펼쳐 복사하므로 따라온다). 조각을 나누면 두 조각이 같은 칸을 갖고, 조각을 지우면 칸도 함께 사라진다. `commands/capcut-passthrough.test.ts`가 지킨다.
- planner, 화면, 데몬은 `capcut` 칸을 읽지 않는다. 그리기에 필요한 CapCut 값은 코덱이 코어 칸(종류 칸, 키프레임)으로 옮긴다. 값 하나의 정본은 코어 칸이다. `planner/capcut-bag-free.test.ts`가 칸이 있을 때, 없을 때, 코어 칸과 어긋난 값일 때 그림, 소리, 미리 읽기가 같은지 본다.
- `capcut` 칸과 종류 `capcut`은 임시 자리다. 렌더 행(goal capcut-render 행 9-14)이 CapCut 기능을 하나씩 코어 종류와 칸으로 옮기면 그 값은 칸에서 코어로 넘어가고(코덱 대응표가 바뀐다), 그리는 쪽은 끝까지 칸을 읽지 않는다. 그리려고 칸을 읽는 코드를 더하지 않는다.
- 기준 사본: 코덱은 코어 칸으로 옮긴 값의 원문도 `capcut` 칸에 남긴다(가져온 원문을 그대로 두므로 따로 할 일이 없다). 다시 쓸 때 코어 값이 그 원문을 옮긴 값과 같으면 원문을 그대로 쓰고, 다르면 코어 값을 옮겨 쓴다. 무엇이 낡았는지는 늘 이 비교로 알아낸다: 나눈 두 조각은 같은 원문 사본을 갖고 있어서 칸만으로는 구별되지 않는다(`commands/capcut-passthrough.test.ts`의 옮기기, 다듬기, 나누기, 지우기 시험). 옮김이 정확히 되돌아가지 않는 값(글자 `content`처럼 JSON을 담은 글, 반올림한 속도, 소수 표기)도 편집하지 않았으면 원문 그대로 나간다. 기준 사본은 코덱만 읽는다. 명령으로 바뀐 코어 칸과 다른 기준 사본은 낡은 값이지 정본이 아니다.
- CapCut이 아닌 다른 형식을 가져올 일이 생기면 그 형식의 이름으로 칸을 하나 더한다. `capcut` 칸을 범용 칸으로 넓히지 않는다.

### Fishcut 고유 정보: `fishcut` 이름공간

- 코어 문서 안에서 Fishcut 고유 칸(대본, 노트, 교체 칸, 단어 닻, `edited`, `timing`, 출처, 위치 정보의 해시, 3D 컷, 틀과 대본 스타일, 언어판 기록 등)은 지금 자리에 있다. 어느 코어 칸이 Fishcut 고유인지는 코덱 대응표가 정한다: 대응표에 대응하는 CapCut 칸이 없는 코어 칸이다. CapCut에 같은 값이 있더라도 코덱이 아직 대응을 만들지 않은 칸은 대응이 생길 때까지 여기에 든다(그런 설정만 바꾸는 편집은 초안 프로젝트에서 거절된다, 아래). 목록을 따로 두지 않는다(정본 하나).
- CapCut 초안으로 쓸 때 Fishcut 고유 정보는 `draft_info.json`에 넣지 않는다. 다시 쓴 초안은 원문과 같아야 하고(goal capcut-render AC-1), CapCut이 저장할 때 모르는 키를 지킨다는 보장이 없다. 같은 초안 폴더의 `fishcut` 이름공간(파일 이름과 모양은 코덱 행이 정한다)에 노드 id 기준으로 둔다.
- 두 형식은 대칭이다: Fishcut 문서는 CapCut만의 값을 `capcut`에, CapCut 초안은 Fishcut만의 값을 `fishcut`에 둔다.
- 이름공간에 드는 칸은 두 역할이다(#1482, 정본은 코덱의 `namespace.ts` `FIELD_ROLES`). `record`는 Fishcut이 초안에 대해 남기는 것(문서 칸, id 대응, 조각의 `anchors`, `timing`, `edited`, `stage3d_cut`, 에셋의 `provenance`)이고, `setting`은 사람이 편집기에서 트랙, 조각, 에셋에 정하는 값(트랙의 `muted`, `hidden`, `locked`, `layer`, `main`, 조각의 `props`, `keyframes`, `disabled`, 에셋의 `props`)이다. 모르는 칸은 `setting`으로 센다. 화면에 보이든 아니든 타임라인의 설정은 편집이므로, CapCut이 읽지 못하는 `setting`이 이름공간에만 들어가는 편집은 초안 프로젝트에서 거절한다(`packages/core/capcut/README.md`의 「초안 쓰기 판단」).

### id와 시간

- CapCut의 트랙, 조각, `materials` id는 대문자 UUID이고 노드 id 형식(`[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}`)에 맞아 그대로 쓴다. 초안 안에서 겹치지 않으므로 문서의 id 이름공간에서도 겹치지 않는다. 조각의 `capcut` 칸에 딸린 항목의 id는 노드 id가 아니라 검사하지 않는다.
- 명령이 만든 새 노드의 id(`seg_...`)와 나누기로 두 조각에 같이 생긴 딸린 항목 id는 CapCut 형식이 아니거나 겹친다. 코덱이 쓸 때 정해진 규칙으로 새 UUID를 주고 그 대응을 `fishcut` 이름공간에 남긴다.
- 시간은 둘 다 정수 마이크로초라 바꾸지 않는다(`target_timerange`, `source_timerange`, `duration`). 초안의 시간은 2^53보다 작아서 JavaScript 수로 읽어도 잃지 않는다.

### CapCut 조각 (종류 `capcut`)

- 코어가 그리지 못하는 CapCut 조각(스티커, 효과, 필터, 조정 트랙의 조각, 대응하지 못한 글자, 원본 파일을 찾지 못한 영상 등)은 종류 `capcut`의 조각과 에셋으로 가져온다. 시간과 자리만 코어 칸이고 나머지는 `capcut` 칸이다.
- 그리지 않고 소리도 내지 않는다. 명령은 다른 조각처럼 옮기고 다듬고 나누고 지운다. visual 트랙과 오디오 트랙 어디에나, 메인 트랙에도 놓인다(CapCut이 둔 자리를 지킨다). 시간 있는 종류가 아니라 `source`를 갖지 않는다(CapCut의 `source_timerange`는 `capcut` 칸에 남는다).
- 그리지 못한 이유와 목록은 goal capcut-render AC-3의 지원 안 함 목록이 맡는다.
- 임시 종류다. 렌더 행이 어떤 CapCut 조각을 그리게 되면 그 조각은 코어 종류(새 종류나 기존 종류의 칸)로 가져오고, `capcut` 종류로 남는 조각은 줄어든다. 이 종류를 그리는 코드는 두지 않는다.

### 복합 조각 (종류 `compound`, 판 12)

CapCut의 복합 조각(`materials.drafts`, `type: combination`)은 중첩 타임라인으로 둔다(#1368). 칸 대응은 `docs/capcut/field-map.md`의 "복합 조각"이다.

- 에셋 종류 `compound`(`COMPOUND_KIND`)는 선택 칸 `timeline {tracks}`를 반드시 갖는다. `tracks`는 문서의 `tracks`와 같은 규칙(트랙 모양, 레이어, 메인 트랙, 겹침, 종류)으로 검사한다. 다른 종류의 에셋에 `timeline`이 있으면 `unknown_field`, 복합 조각 에셋에 없으면 `missing_field`다. 종류 계약의 `nestsTimeline`이 이 구분을 한다.
- 에셋의 `props`는 `duration_us`(안쪽 길이), `width`, `height`(안쪽 캔버스), `has_audio`다. 조각은 영상 조각처럼 시간 있는 종류이고 `source`가 안쪽 타임라인의 시간이다. 칸은 planner가 안쪽 전체에 그림과 소리 모두 똑같이 거는 것뿐이다: 위치, 배율, 회전, 뒤집기, 불투명도와 그 키프레임, 애니메이션, 키프레임 없는 음량, 일정 속도와 음높이 유지(`keep_pitch`), 측정한 소리 크기. 혼합 모드, 페이드, 음량 맞춤 목표, 좌우 균형, 곡선 속도는 칸이 아니다.
- 안쪽 조각이 가리키는 에셋은 문서의 `assets`에 같이 있다(에셋 목록은 하나). 그래서 미디어 경로, 내보내기의 파일 목록, 쓰지 않는 에셋 정리가 안쪽 에셋도 그대로 다룬다.
- 복합 조각이 자기 자신을 (안쪽의 복합 조각을 거쳐서라도) 담으면 `compound_cycle`이다.
- 명령은 안쪽 타임라인을 고치지 않는다(읽기 전용). 명령 실행기(`commands/runner.ts`)는 안쪽 타임라인이나 안쪽만 쓰는 에셋을 바꾼 묶음을 `conflict`로 거절하고, `asset.delete`도 안쪽만 쓰는 에셋은 `conflict`로 거절한다. 바깥 조각은 다른 조각처럼 옮기고 다듬고 나누고 지운다. 복합 조각 에셋을 정리할 때(`dropUnusedAssets`) 안쪽만 쓰던 에셋도 같이 정리한다.
- 안쪽 타임라인까지 걷는 일(글꼴 확인, 출처 표기, 쓰지 않는 에셋)은 `timelines.ts`의 `allTracks`, `innerOnlyAssets`를 쓴다.
- 그리기와 소리는 `packages/core/planner/README.md`의 "복합 조각"이다.

버린 대안: 가져올 때 안쪽 조각을 바깥 시간으로 펼쳐 평평한 트랙에 놓는다(평탄화). 버린 이유: 무손실로 왕복할 수 없다. 펼친 조각은 CapCut의 `drafts` 항목과 하나씩 대응하지 않아 다시 쓸 때 원래 복합 조각을 되살릴 수 없고, 바깥 조각을 다듬거나 옮기면 펼친 조각 모두를 다시 계산해야 한다. 코어가 CapCut 초안 짜임으로 수렴한다는 방향(`docs/decisions/2026-11.md` 2026-11-16 「CapCut 호환 편집기와 증강 하네스로 재포지셔닝」)과도 어긋난다. 펼친 보기는 그리기 안에서만 만든다(`expandCompounds`, 소리와 미리 읽기, 내보내기 파일 목록).

### 버린 대안

1. 초안 원문을 문서 밖에 두고 패치한다(문서에는 코어 칸만, 다시 쓸 때 `diffDocuments`의 바뀐 노드를 원문에 덧씌운다, 2026-11-16 조사의 제안). 버린 이유: 나누기처럼 새 id를 만드는 편집은 새 조각이 원문의 어느 조각에서 왔는지 문서가 모르므로 모르는 칸을 잃는다. 원문 파일과 실행 취소 기록이 따로 움직여 주인이 둘이 된다. 문서만으로는 무손실이 아니다.
2. 모르는 칸을 각 층의 최상위에 그대로 받는다. 버린 이유: 이름이 겹친다. 조각 `source`, 트랙 `type`, 문서 `version`, `name`, 에셋 `source`, `name`이 CapCut에서는 다른 뜻이다.
3. Fishcut 고유 칸을 문서 안의 `fishcut` 칸 아래로 옮긴다. 버린 이유: 문서를 읽는 모든 곳(명령, planner, 화면, 데몬, 템플릿)의 이름을 바꾸는 큰 이전인데 코덱이 얻는 것이 없다(코덱 대응표의 나머지가 같은 구분을 준다). 필요해지면 판을 올려 옮길 수 있다(그 판 전의 문서는 열리지 않는다, 아래 "버전").
4. 조각에 딸린 항목(`speeds`, `canvases` 등)을 각각 에셋으로 둔다. 버린 이유: 에셋이 조각 수의 7배쯤으로 늘고, 나누기와 지우기에서 명령이 CapCut 규칙(딸린 항목 복제)을 알아야 한다.
5. `capcut` 칸에 코어가 갖지 않는 칸만 둔다(기준 사본 없음). 버린 이유: 옮김이 정확히 되돌아가지 않는 값마다 따로 원문을 챙겨야 하고, 하나라도 놓치면 편집하지 않은 초안도 원문과 달라진다.

레퍼런스: OpenCut classic의 이전 체계(`apps/web/src/services/storage/migrations/`)는 단계마다 순수 변환 함수, 판마다 시험, "이전은 더하기만"(지우기와 이름 바꾸기는 따로) 규칙을 둔다. 이 모듈도 같은 짜임의 올리기 단계를 두었고 판 11도 칸을 더하기만 했다. 그 단계는 #1973에서 지웠다. OpenCut은 CapCut 초안을 읽지 않아 대응 자체는 가져올 것이 없다.

## 노트

노트(단어장 "노트", #680)는 사람이나 에이전트가 프로젝트의 한 시각에 남기는 글이다. 화면 상태가 아니라 프로젝트 데이터라서 문서에 있고, 다른 편집처럼 `note.*` 명령으로만 바뀌며 바꿀 때마다 기록 한 칸이다(`packages/core/commands/README.md`). 옆 파일을 두지 않으므로 자동 저장과 함께 남고 데몬을 다시 띄워도 그대로다.

- `at_us`는 타임라인 시각이다. `anchor`가 있으면 그 조각의 시작이나 대본 줄의 시작(`lineSpan`)에 `offset_us`를 더한 값이고, 명령 규칙 `followNoteAnchors`가 묶음마다 맞춘다. 닻이 사라지면(조각을 지우면) 닻만 빠지고 노트는 마지막 시각에 남는다. 옛 문서에서 복합 조각 안쪽의 조각에 걸린 닻은 안쪽 조각이 있는 동안 위치와 닻을 보존한다. 같은 복합 에셋을 여러 번 놓을 수 있어서 새 노트를 묶을 때는 프로젝트 시각이 정해지는 바깥 조각을 지정한다.
- `author`와 `resolution.by`는 기록 칸의 actor와 같은 셋(`human`, `ai`, `system`)이다. `resolution.entry_id`는 고친 기록 칸의 id다(기록은 메모리에만 있으므로 데몬을 다시 띄우면 이 id는 기록으로 남은 글자일 뿐이다).
- 노트가 없으면 `notes` 칸이 없다(빈 목록을 저장하지 않는다).
- 틀 없이 시작한 문서에는 `frame` 칸이 없다. 틀의 트랙 id는 틀끼리 겹치므로(canvas, fullscreen) 문서의 틀은 트랙이 아니라 이 칸으로 안다.
- 스킬에서 추가하거나 바꾼 틀, 대본 스타일, 글자 서식을 적용한 문서는 `template_snapshot`에 적용 당시의 배치와 트랙 역할, 선택한 대본 스타일과 목소리 설정, 참조한 글자 서식, 믹스 수치를 저장한다. 이 값은 문서 해시와 프로젝트 묶음, CapCut 초안의 Fishcut 이름공간에 함께 들어간다. 스킬 폴더나 실행 도구를 옮기지 않는다. `validTemplateSnapshot`은 저장한 틀과 스타일의 id가 문서와 일치하는지, 필요한 서식이 들어 있는지 확인하고(믹스의 `sfx_below_voice_db`, `sfx_peak_ceiling_dbfs`는 #2362 뒤에 생긴 칸이라 없어도 유효하고, 있으면 숫자여야 한다), 실행 경로를 담는 `composition`, `manim`, `font_file` 칸을 거절한다. 대본 스타일의 선택 칸 `source_video`(템플릿이 분석한 영상, #2541)도 함께 남는다. `validTemplateSnapshot`은 이 칸의 값을 검사하지 않는다. 값이 잘못됐다고 문서나 스킬을 못 쓰게 하지 않고, 읽는 쪽이 `readStyleSourceVideo`([템플릿](../templates/README.md))로 걸러 버린다. 칸 이름에는 위의 실행 경로 규칙이 그대로 적용된다.
- `template_snapshot`이 없는 옛 문서는 기본 제공 목록에서 틀과 스타일을 읽는다. `frame` 칸의 id가 그 목록에 없는 문서(없앤 틀 `canvas-dark`의 프로젝트, #2178)는 그대로 열리고 저장되며 id도 남는다. 읽는 쪽(`frameOfDocument`)은 틀이 없는 문서로 다루고, 틀의 트랙 역할이 필요한 곳(내보내기의 BGM 낮춤, 언어판의 말 구간)은 문서에 트랙 id가 모두 남은 기본 제공 틀의 역할을 읽는다. 그 id를 이름으로 받는 명령(`subtitles.build`, `frame.apply`)은 `not_found`로 거절한다. 파일은 옮기지 않는다(`docs/decisions.md` 2026-12-09).
- `reference_id`가 있는 노트는 레퍼런스(단어장 "레퍼런스", #904)의 노트다. `at_us`는 타임라인이 아니라 그 레퍼런스의 시각(0..레퍼런스 길이)이고, 닻을 갖지 않으며 타임라인 편집이 옮기지 않는다. `reference_id`는 종류 `reference`(`REFERENCE_KIND`)의 에셋을 가리켜야 하고 시각은 그 길이 안이어야 한다. 레퍼런스 에셋은 어느 트랙도 받지 않는 종류(`ReferenceKind`, `packages/core/kinds`)라 조각이 될 수 없고 내보내는 영상에 들어가지 않는다. `timelineNotes`는 타임라인의 노트(검토 목록, 검토 루프, 눈금자가 읽는다), `referenceNotes`는 한 레퍼런스의 노트(시각 순), `referenceAssets`는 프로젝트의 레퍼런스다(`query.ts`). 소리 분리(단어장)를 한 레퍼런스는 종류의 선택 칸 `vocals_path`, `background_path`(프로젝트 폴더 기준 `media/stems/<run>/vocals.wav`, `background.wav`), `separated_with`를 갖고, `referenceStems(asset)`가 그것을 읽는다. 두 갈래의 이름은 `STEMS`, 화면 말(말소리, 배경음)은 `STEM_LABELS`다.
- `end_us`가 있는 노트는 구간 노트(단어장 "구간 노트", #904)다. `at_us`부터 `end_us`까지(같은 시각 축, `end_us` > `at_us`)를 덮고, 레퍼런스의 노트면 `end_us`도 그 길이 안이어야 한다. 닻이 있으면 `followNoteAnchors`가 길이를 지킨 채 옮긴다. `spanCompare`(`query.ts`)는 레퍼런스의 구간 노트 하나와 타임라인의 같은 길이 구간(기본은 같은 시작)을 그 구간의 노트, 대본 줄, 조각과 함께 돌려준다(단어장 "구간 비교"). 화면 상태라 문서에 남지 않는다.
- `lineSpan(doc, line)`: 줄의 시각. 실측 단어가 있으면 그 범위(`measured`), 없으면 줄 단어에 묶인 조각의 범위(`estimated`), 둘 다 없으면 없음. 검토 목록(`packages/core/review`)과 줄 닻이 같은 함수를 쓴다. `segmentsOfLine`은 줄 단어에 묶인 조각, `anchorStart`는 닻의 시작이다(`query.ts`).

## 안내선과 격자

- `guides`(선택, #2595, 단어장 "안내선")는 사람이나 에이전트가 미리보기에 놓은 선의 목록이다: `{id, axis: "x" | "y", at, name?}`. `at`은 왼쪽(`x`)이나 위(`y`)에서 잰 정수 캔버스 px이다. `grid`(선택, 단어장 "미리보기 격자")는 하나이고 `{kind: "cells", columns, rows, gap, margin}`이나 `{kind: "square", size}`다. 없으면 칸도 없다.
- 영상, 커버, 카드 그림에는 그려지지 않는다. 그래서 사람의 초안 승인 해시(`draftSha256`)에서 노트처럼 빠지고, CapCut 초안에서는 Fishcut 이름공간의 `record`다. CapCut의 안내선 칸은 읽지도 쓰지도 않는다.
- 문서에 두는 이유: 화면, CLI, 에이전트가 같은 선을 읽고, 바꾼 것이 실행 취소 기록 한 칸이 된다. 보이기, 잠금, 붙기, 눈금자는 문서가 아니라 그 기기의 보기 설정이다(`apps/web/README.md`).
- 선이 어디에 떨어지는지는 `guides.ts` 하나가 계산한다: 열과 행(`gridBands`), 격자의 선(`gridLines`), 붙을 자리(`guideStops`), 에이전트와 CLI가 읽는 모양(`guidesReport`, `segment.set_transform`이 받는 -1..1 자리 포함).
- 캔버스 크기가 바뀌면(`canvas.set`, `frame.apply`) 조각의 자리처럼 그림에서의 비율을 지켜 옮긴다(`resizeGuides`). CapCut이 저장하며 크기를 바꾼 초안에서는 선이 캔버스 밖에 남을 수 있어, 검사는 0부터 캔버스의 최대 변까지만 본다.

## 언어와 언어판

- `language`(선택): 영상의 말과 글의 언어. 소문자 ISO 639 코드(`ko`, `en`, 지역을 붙이면 `en-us`)다. 없으면 대본 스타일의 언어가 정한다. 나레이션 작업(`speech.synthesize`)과 `script.estimate`는 params에 언어가 없으면 이 값을 먼저 쓴다.
- `derived_from`(선택): 언어판(단어장 "언어판", #682)이 어디서 왔는지. 원본 문서 id(`document_id`), 만든 때의 원본 폴더(`path`), `revision`, 원본의 `hashDocument`(`document_hash`), 원본에 언어가 있었으면 `language`. 기록일 뿐이고 원본을 다시 읽지 않는다. 만드는 규칙은 `packages/core/project/README.md`다.

## 그리기 순서와 레이어 규칙

- visual 트랙마다 정수 `layer`가 있고 visual 트랙끼리 겹치지 않는다(`duplicate_layer`). 큰 값이 위에 그려진다. 음수도 된다. audio 트랙에는 `layer`가 없다.
- 한 트랙 안의 조각은 시간이 겹칠 수 없다(`overlap`). 끝과 시작이 맞닿는 것은 괜찮다.
- 두 규칙을 합치면 어느 순간이든 레이어 하나에 보이는 조각은 많아야 하나라서 그리기 순서가 하나로 정해진다. 레이어 순서 바꾸기는 트랙의 `layer`를 바꾸는 명령이다.

## 메인 트랙

단어장 "메인 트랙", "자석"과 `docs/editor-structure.md` 3, 4절의 규칙이다(#1094).

- 트랙의 선택 칸 `main {magnet}`이 있으면 메인 트랙이다. 문서에 많아야 하나(`duplicate_main`), visual 트랙만(`bad_main`), 메인 트랙에 놓일 수 있는 종류만(`kind_not_on_main`) 둔다. 놓일 수 있는지는 종류 클래스가 `acceptsMainTrack(asset)`으로 답한다: 영상과 사진, 그 둘을 대신하는 자리 표시.
- 틈은 검사하지 않는다. 자석은 문서 규칙이 아니라 명령이 하는 일이다(`packages/core/commands/README.md`의 "자석"). 자석이 일하는 트랙은 `magnetWorks`(메인 트랙, 자석 켬, 잠기지 않음)가 정한다. 자석이 조각을 어디에 두는지는 순수 함수 `magnetStarts`(`main-track.ts`) 하나가 정한다: 시각 순서대로 앞 조각 바로 뒤(첫 조각은 0초), 단어에 묶인 조각(`isPinned`, `anchors`가 있는 조각)은 그 자리에 두고 다음 구간을 시작한다. 단어에 묶인 조각 앞의 틈은 닫지 않는다.
- `frame.apply`는 틀의 화면 트랙(`frameMainTrackId`, 역할 `screen`)을 메인 트랙으로 만든다(문서에 메인 트랙이 없고 그 트랙을 새로 더할 때, 자석 켬).
- 메인 트랙이 없는 문서에서 어느 트랙이 메인 트랙이 될지는 `mainTrackCandidate`(`main-track.ts`) 하나가 정하고 첫 `segment.insert`가 쓴다: 틀 문서는 틀의 화면 트랙(비어 있어도 된다)이 영상과 사진만 가지면 그 트랙, 아니면 없음. 다른 문서는 조각이 있고 영상과 사진만 가진 visual 트랙 가운데 `layer`가 가장 작은 트랙.

## 기존 편집기에서 개념으로 가져온 것

- **교체 칸(`slots`)**: 템플릿과 AI가 채울 칸이다. `instruction`(AI에게 주는 설명), `required`, 대상 목록(`{segment_id, field}`, field는 `asset` 또는 `props.<칸>`)을 가진다. 칸 하나가 조각 여러 개를 묶을 수 있다.
- **사람이 고친 칸(`edited`)**: 조각마다 칸 단위 표시다. 키는 공통 칸 이름(`at_us`, `duration_us`, `source`, `asset_id`, `timing`, `anchors`), `props.<칸>`, `keyframes.<칸>`이다. 다시 만들기(음성 다시 맞추기, 컷 재생성)는 표시된 칸을 덮어쓰지 않는다.
- **시간 표시(`timing`)**: `estimated`는 대본이나 추정으로 잡은 계획 시각, `measured`는 실제 음성에 맞춘 시각이다.
- **단어 닻(`anchors`)**: 조각의 시작이나 끝을 `script`의 단어 경계(`edge`)에 `offset_us`만큼 떨어뜨려 묶는다. 단어의 실측 시각은 `script.lines[].words[].start_us/end_us`에 둔다.
- **화자(`script.lines[].speaker`)**: 선택. 그 줄을 말하는 사람이나 캐릭터의 id(소문자, 숫자, `-`, 예 `clawd`)다. 나레이션 작업이 화자의 목소리를 고른다(`providers/README.md`, #866). 없으면 내레이션이다.
- **위치 정보(`source`)**: 등록된 루트 id + 이식 가능한 상대 경로(`/`만, `..` 없음) + `sha256`(+ 선택 `bytes`). 어느 체크아웃에서 열어도 같은 파일을 가리킨다.
- **출처(`provenance`)**: 에셋이 어디서 왔는지다. 공급자 id(`provider`), 조리법 해시(`recipe_hash`, 매개변수 정본의 sha256), 선택 `params`, `job_id`. 공급자가 만든 에셋이면 같은 자리로 다시 만들 때 쓴다. 만들지 않은 출처도 있다: 소리 검색으로 받은 파일의 출처 기록(`params.fetched_at`, `source-record.ts`)과, CapCut 초안을 가져올 때 이 Mac의 CapCut 캐시에서 연 파일(`capcut.cache`, `recipe_hash`는 파일의 sha256, `packages/core/capcut/cache-place.ts`). 캡처를 잘라 낸 사진도 있다(`fishcut.capture`, `CAPTURE_PROVIDER`, `capture-source.ts`, #1951): `recipe_hash`는 잘라 낸 파일의 sha256이고 `params.capture_source`는 잘라 낸 전체 캡처 파일의 sha256이다(자른 상자와 읽을 수 있는 경로를 곁에 적어도 되고 아무것도 읽지 않는다). `captureSourceOf`가 읽고(공백을 떼고 소문자로 바꾸며, sha256 모양이 아닌 값은 없는 것으로 본다) `style check`의 `capture_run`이 같은 원본이 이어지는 컷을 센다. 문서 스키마는 그대로다. 이 출처의 사진은 가져온 파일처럼 미디어 보관함에 남는다(`isImportedFile`).
- **출처 기록(단어장, 읽는 쪽 `source-record.ts`, 모양과 라이선스 표 `../kernel/license.ts`)**: 소리 검색으로 받은 파일은 출처의 `params`에 `source, source_id, source_url, title, author, author_url, license_id`(SPDX), `license_url, attribution_text, fetched_at, via, preview_only`를 둔다. `fetched_at`이 있으면 출처 기록이다(`isFetchedProvenance`). 문서 스키마는 그대로이고(`params`는 자유 JSON), `sourceRecordOf`가 칸을 읽고 하나라도 없으면 없는 것으로 본다. 출처 기록만 있는 파일은 만든 에셋이 아니라 가져온 파일이라 미디어 보관함에 남는다(`commands/edit.ts`의 `isImportedFile`). 받은 파일로 만든 파일(거꾸로 재생, 정지 화면, 영상 처리, 자동 배경 제거, AI 영상 편집, AI 화풍)은 출처 기록이 아니라 만든 에셋의 출처를 갖고, 원본의 출처 기록을 `params.source_record`에 옮겨 둔다(`originParams`가 만들고 `originRecordOf`가 읽는다, #2734). 만든 파일을 다시 고쳐도 이어받는다. 원본 에셋의 id로 찾지 않고 옮겨 두는 것은, 두 번 고치면 가운데 에셋이 문서에서 빠지고 원본도 사람이 보관함에서 지울 수 있어서다. 라이선스는 허용 라이선스 표(`ALLOWED_LICENSES`, 묶음 `LICENSE_GROUPS`: `cc0`, `pd`, `by`, `by-sa`, `site`, `nc`)에 있는 id만 받고 `licenseInfoOf`가 묶음, 출처 표기 필수 여부, 상업 이용(`commercial`), 조건(`condition`)을 준다. 표와 `SourceRecord`는 문서를 읽지 않아 커널(`packages/core/kernel`)에 있고, 이 모듈에는 에셋에서 읽고 옮기는 함수(`sourceRecordOf`, `isFetchedProvenance`, `originRecordOf`, `originParams`)만 남았다.

## 키프레임

- `keyframes`는 속성마다 열 하나다(`{ "opacity": [...] }`). 종류가 `animatable`로 선언한 숫자 칸만 열을 가질 수 있다.
- 키프레임은 `at_us`(조각 시작 기준, 0..`duration_us`, 엄격히 증가), `value`(칸의 선언 범위 안), `interp`를 가진다. `interp`는 이 키프레임에서 다음 키프레임까지 가는 방식이다: `linear`, `hold`(다음까지 값 유지), `bezier`(`bezier: [x1, y1, x2, y2]`, x는 0..1). 화면과 CLI가 고르는 키프레임 곡선 프리셋(단어장)은 이 둘로 저장된다(`EASING_PRESETS`, `packages/core/planner/keyframes.ts`).
- 값 계산은 planner가 한다. 이 모듈은 저장과 검사만 한다.

## 생성 중 자리 표시

`placeholder` 종류의 에셋은 공급자가 아직 만드는 에셋을 대신한다(`provenance` 필수, `for_kind`, 선택 `expected_duration_us`). 종류 클래스가 `standsInFor`로 대신할 종류를 알리므로

- 새로 넣을 때는 `placeholder` 조각을 두고,
- 다시 만들 때는 기존 `video` 조각이 `placeholder` 에셋을 가리키게 해서 조각의 다듬기, 위치, 음량 같은 편집을 그대로 지킨다. 완성되면 `asset_id`만 새 에셋으로 바꾼다.

## 검사

조각의 `props.backdrop_asset`은 문서 안의 이미지 에셋 id다. 문서 검사와 편집 결과에서 참조가 사라졌으면 `dangling_ref`, 이미지 외 에셋을 가리키면 `kind_mismatch`와 해당 칸 경로를 돌려준다. 복합 조각 안쪽 트랙에도 같은 검사를 적용한다. 이전 편집기로 저장한 문서의 유일한 오류가 이런 참조이면 열 때 잘못된 배경 id만 비운다. 이 배경은 이전에도 그려지지 않았다. 다른 오류가 있으면 열기를 거절한다.

`validateDocument(input, kinds)`는 신뢰하지 않는 입력(파싱한 JSON)을 받아 `{path, code, message}` 목록을 돌려준다. 빈 목록이면 유효하다. 던지지 않는다. 경로는 `tracks[0].segments[2].props.x` 꼴이고 코드는 `errors.ts`의 `ERROR_CODES`다. 명령 층은 결과 문서에 오류가 하나라도 있으면 묶음 전체를 거절한다.

검사 목록: 모양과 모르는 칸(`capcut` 칸은 객체인지만), 스키마와 버전, id 형식과 중복, 시간(정수, 음수 아님, 길이 > 0), 같은 트랙 겹침, 원본 구간(시작 < 끝, 에셋 길이 안. 끝은 캔버스 fps 한 프레임까지 넘어도 된다: CapCut 초안이 그렇게 끝나고 CapCut은 마지막 프레임을 잡아 그린다, #1330), 레이어(필수, 정수, 중복), 종류(등록, 트랙 맞음, 에셋 종류 맞음), 참조(에셋, 단어, 칸 대상, 노트 닻), 위치 정보와 해시, 키프레임, `edited` 키, 종류별 칸(범위, 형식, 필수)과 종류 클래스의 추가 규칙, 노트(빈 글 아님, 상태와 해결의 짝, 닻은 조각과 줄 중 하나), 언어 코드, 언어판 기록(원본 UUID, revision >= 0, sha256 해시), 복합 조각 에셋의 `timeline`(문서 트랙과 같은 검사, 경로는 `assets[i].timeline.tracks[...]`, 순환은 `compound_cycle`).

## 버전

- 정수 `version` 하나다. 현재 버전은 `types.ts`의 `DOCUMENT_VERSION`(18판)이고 Fishcut은 이 판의 문서만 연다. 옛 판 문서를 올리는 단계는 지웠다(2026-12-19 사용자 결정, #1973, `docs/decisions.md`). `readDocument`는 검사 전에 판을 보고 오류 하나로 거절한다: 더 옛 판은 "document version N is older than this build (18); Fishcut no longer opens documents saved before version 18", 더 새 판은 "document version N is newer than this build (18); update Fishcut", 양의 정수가 아닌 판은 "version must be a positive integer"다(코드 `version`, 경로 `version`). 객체가 아닌 값은 `bad_type`이다.
- 판마다 더한 선택 칸: 2 `notes`(#680), 3 노트 `reference_id`(#904), 4 `language`, `derived_from`(#682), 5 노트 `end_us`(#904), 6 `frame`(#947), 7 `style`(#774), 8 조각 `stage3d_cut`(#837), 9 트랙 `main {magnet}`(#1094), 10 조각 `disabled`(#1168), 11 `capcut` 칸과 종류 `capcut`(#1298), 12 에셋 `timeline`과 종류 `compound`(#1368), 13 조각 `props.fade_curve`(#1439), 14 `draft_links`(#1533), 15 조각 `source_clock`(#1978), 16 `source_clock.algorithm`(#2001), 17 `script.readings`(#2168), 18 `template_snapshot`(#2161).
- `source_clock.algorithm`(판 16, 14판까지 저장한 곡선 배속의 계산 방법)은 지웠다(2026-12-23 사용자 결정, #2681). 이 칸이 있는 문서는 지금 계산으로 읽지 않고 `unknown_field`로 거절한다. 판은 18 그대로다. 올리기 단계가 없어 판을 올리면 지금 있는 18판 문서가 모두 열리지 않기 때문이다.
- 18판에 판을 올리지 않고 더한 선택 칸: `guides`, `grid`(#2595). 올리기 단계가 없어 판을 올리면 지금 있는 18판 문서가 모두 열리지 않기 때문이다. 이 칸을 모르는 옛 빌드는 안내선이나 격자가 있는 문서를 `unknown_field`로 거절한다.
- 스키마를 바꾸는 행은 `DOCUMENT_VERSION`을 올린다. 올리기 단계가 없으므로 그 판 전에 저장한 문서는 열리지 않는다. 옛 문서를 계속 열어야 하면 그 행에서 방법을 정한다.
- `parseDocument(text, {kinds})`는 파싱 -> 판 확인 -> 검사 순서이고 유효한 문서만 돌려준다. `readDocument(raw, {kinds})`는 이미 파싱한 값(저장한 실행 취소 기록의 스냅숏)에 같은 일을 한다.

## 초안 연결

`draft_links`(선택, 판 14, #1533)는 이 프로젝트가 만들거나 고친 CapCut 초안과 그 초안이 쓰는 소리의 기록이다. 레퍼런스(`kind: "reference"` 에셋), 분석 노트(`reference_id`를 가진 노트), 소리 출처를 한 프로젝트에 묶어, 초안을 지우거나 다시 만들어도 무엇으로 만들었는지 남기려는 칸이다. 정본이 프로젝트라서 초안 폴더에는 아무것도 두지 않는다.

| 칸 | 뜻 |
|---|---|
| `path` | 초안 폴더의 정본(실제) 경로. 링크의 열쇠이고 절대 경로이며 문서 안에서 하나다 |
| `name` | 초안 이름(폴더 이름) |
| `draft_id`(선택) | 초안 자신의 id. 정보일 뿐 열쇠가 아니다(초안을 복사하면 같은 id가 남는다) |
| `linked_at` | 처음 연결한 시각(ISO) |
| `sounds[]` | 소리 기록. `key`(초안의 오디오 항목 id, 링크 안에서 하나), `name`, `path`(초안이 가리키는 파일), `sha256`(읽지 못했으면 없다), `origin`(`reference` \| `library` \| `fetched` \| `file`), `reference_id`(`reference`일 때), `source {id, title, url, author, license, license_url, license_id}`(`library`, `fetched`일 때, 모두 선택), `recorded_at` |

- 명령 `draft.link`가 쓴다(`packages/core/commands/draft-link.ts`, 한 번의 호출이 처음 연결이면서 다음 갱신이다). 파일을 읽지 않는 명령이라 sha256과 라이브러리 대조는 부르는 쪽(CLI `capcut link`, `capcut-edit/provenance.ts`)이 하고 평범한 데이터로 보낸다. 합치는 규칙: `linked_at`과 `recorded_at`은 처음 값을 지키고, 이미 있는 `key`는 새 사실로 바꾸고, 호출에 없는 기록은 남긴다(초안이 소리를 뺐어도 영상은 그 소리로 만들어졌다). 같은 사실이면 문서가 그대로여서 기록 항목이 생기지 않는다.
- 어디서 왔는지는 경로가 아니라 sha256으로 알아낸다(`packages/core/capcut/draft-sounds.ts`의 `soundRecordOf`). 차례는 프로젝트의 레퍼런스 에셋, 프로젝트 에셋의 출처 기록(`fetched`), 이 컴퓨터의 로컬 효과음 키트 항목(`library`, `manifest.jsonl`의 `sha256`과 `source_sha256`), 그 밖(`file`)이다. 공용 라이브러리 색인(`audio/index.jsonl`)에는 sha256이 없어서 지금은 알아보지 않는다.
- 검사: 모르는 칸은 `unknown_field`, 같은 `path`나 같은 `key`는 `duplicate_id`, 상대 경로나 모양이 틀린 sha256, 모르는 `origin`은 `bad_value`/`bad_locator`다. `reference_id`가 가리키는 에셋이 있는지는 보지 않는다(기록은 에셋을 지운 뒤에도 남는 역사다). 노드 id 이름공간에 들지 않는다.
- 언어판은 이 칸을 가져가지 않는다(`deriveLanguageVersion`이 뺀다. 초안은 원본 프로젝트로 만든 것이고 언어판은 새 프로젝트다).
- 출처 표기(`publishing/credits.ts`, 문서를 읽는 `creditsOf`는 `publishing/document-credits.ts`)는 이 칸을 읽지 않는다. `creditsOf`는 재생 중인 조각이 쓰는 에셋의 출처 기록(만든 파일은 옮겨 둔 원본의 것)만 읽고, 로컬 키트의 라이선스는 허용 라이선스 표에 없다. 후속 이슈 일이다.

## 직렬화와 해시

- `serializeDocument`는 키를 정렬하고 두 칸 들여쓰기에 마지막 줄바꿈을 붙인다. 같은 문서는 같은 바이트가 된다.
- `hashDocument`는 키 정렬 압축 JSON(커널의 `canonicalJson`)의 sha256이다. 실행 취소 뒤 시작 해시와 같은지 비교할 때 쓴다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `types.ts` | 저장 형식 타입과 상수(`Json`과 3D 키트 모듈의 종류 `STAGE3D_MODULE_KINDS`는 커널에 있다) |
| `main-track.ts` | 메인 트랙과 자석의 순수 규칙: `mainTrackOf`, `magnetWorks`, `isPinned`, `magnetStarts`, `mainTrackCandidate` |
| `errors.ts` | 오류 코드, `ValidationError`, 모음 |
| `capture-source.ts` | `CAPTURE_PROVIDER`(`fishcut.capture`), `captureSourceOf`: 잘라 낸 사진의 출처에서 원본 캡처의 sha256을 읽는다(`style check`의 `capture_run`이 쓴다, #1951) |
| `source-record.ts` | `sourceRecordOf`, `isFetchedProvenance`: 에셋의 출처에서 출처 기록을 읽는다. `originRecordOf`, `originParams`: 받은 파일로 만든 파일에 옮겨 둔 원본의 출처 기록을 읽고, 새로 만들 때 옮긴다(#2734) |
| `guides.ts` | 안내선과 미리보기 격자의 타입, 시작값(`gridPreset`), 선의 자리, 캔버스 크기를 따라 옮기기 |
| `kind-contract.ts` | 검사기가 종류에게 바라는 인터페이스(`KindContract`, `KindLookup`) |
| `validate.ts` | `validateDocument`. 이식 가능한 경로 규칙 `isPortablePath`는 커널(`../kernel/portable-path.ts`)에 있다 |
| `serialize.ts` | `serializeDocument`, `parseDocument`, `readDocument`(판 확인, 검사, 배경 참조 고침), `hashDocument`. 해시의 입력 `canonicalJson`과 키 정렬 `sortKeys`는 커널(`../kernel/json.ts`)에 있다 |
| `build.ts` | `createDocument`, `createTrack`, `createAsset`, `createSegment`, `newId` |
| `source-clock.ts`, `bezier.ts` | 처음 조각의 원본 시각과 곡선 적분, 베지어 구간 계산. 문서 검사와 planner가 같은 계산을 쓴다 |
| `canvas.ts` | 화면 비율 목록 하나(`CANVAS_RATIOS`: 가로, 세로, 정사각 순서)와 비율의 캔버스 크기(`canvasSizeOf`: 짧은 변 1080, 긴 변 짝수), `findCanvasRatio`, `ratioOfCanvas`, "원본"(첫 사진이나 영상의 크기, `originalCanvasSize`). 프로젝트 설정 창과 `canvas.set`이 같이 쓴다(#1141) |
| `query.ts` | `documentDuration`, `findSegment`, `findAsset`, `visualTracksInDrawOrder`, `deepFreeze`, `lineSpan`, `segmentsOfLine`, `anchorStart`, `referenceAssets`, `timelineNotes`, `referenceNotes`, `isSpanNote`, `spanCompare`, `STEMS`, `STEM_LABELS`, `referenceStems` |
| `timelines.ts` | `allTracks`, `assetIdsOf`, `innerOnlyAssets`: 문서의 트랙과 복합 조각 에셋의 안쪽 트랙을 함께 걷는다(#1368) |
| `segment-document.ts` | `segmentDocument`: 고른 조각 하나만 0초에 놓은 읽기 전용 문서. 고른 조각 내보내기 창(`apps/web`)과 데몬의 내보내기 작업 준비(`apps/server`)가 같이 쓴다 |

시험: `document.test.ts`, `main-track.test.ts`, CapCut 칸은 `passthrough.test.ts`와 `../commands/capcut-passthrough.test.ts`(시료 `../test/fixtures/capcut-shaped-document.ts`), 종류는 `../kinds/kinds.test.ts`, 노트는 `../commands/notes.test.ts`. 시료 문서는 `../test/fixtures/sample-document.ts`, 검토용은 `../test/fixtures/review-document.ts`.

## 종류 추가

`Kind`를 상속한 클래스 하나를 만들고 레지스트리에 등록한다. 검사기와 이 모듈은 고치지 않는다. 클래스는 `segmentFields`, `assetFields`(범위, 기본값, `animatable`, 설명), 받는 트랙 종류, `timed`, `needsSource`를 선언하고, 칸 사이 규칙이 있으면 `checkSegment`, `checkAsset`을 덮어쓴다. 선언은 `describe()`로 JSON이 되어 속성 패널과 AI가 같은 것을 읽는다. 예는 `kinds/kinds.test.ts`의 `ShapeKind`다.
