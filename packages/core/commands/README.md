# packages/core/commands

current 영상 문서를 바꾸는 유일한 길이다. 명령은 요청 데이터(평범한 JSON `{type, params}`)이고, 실행은 `CommandRunner.apply` 한 곳에서 한다. 사람의 화면과 AI의 CLI가 같은 명령을 보낸다. CapCut식 구조처럼 결과로 바뀐 노드 id를 돌려주지만, 쓰기 경로는 하나다.

## 실행 규칙

- `apply(doc, command | command[], {actor})` -> `{ok, doc, changes, changed_ids, errors}`. 문서는 바꾸지 않고 새 문서를 돌려준다.
- 묶음(배열)은 원자적이다. 명령을 차례로 적용한 뒤 결과에 `validateDocument`를 한 번 돌린다. 명령의 전제 조건 실패나 결과 검사 오류가 하나라도 있으면 묶음 전체를 거절하고 받은 문서를 그대로 돌려준다. 중간 상태는 검사하지 않으므로 레이어 맞바꾸기처럼 잠깐 겹치는 편집도 한 묶음으로 보낼 수 있다.
- 오류는 `{index, type, path, code, message}`다. 명령 오류는 `index`가 묶음 안 위치, `path`가 `params.<칸>`이고, 결과 검사 오류는 `index: -1`, `path`가 문서 경로(`tracks[0].segments[1]`), `code`는 `document/errors.ts`의 코드다. 명령 쪽 코드는 `unknown_command`, `bad_params`, `not_found`, `conflict`다.
- `dryRun`은 같은 결과를 돌려주는 이름이다. 실행 자체가 순수 함수라서 기록에 넣지 않으면 아무것도 남지 않는다(`--dry-run`).
- 사람과 AI가 잠긴 트랙의 조각을 바꾸거나 그 트랙에 조각을 넣는 편집은 `conflict`로 거절한다. 다른 트랙에서 시작한 편집이 잠긴 워터마크를 지우거나 잠긴 조각(여러 겹의 복합 조각 내부 포함)과 공유하는 글자 에셋을 바꿔도 묶음 전체를 거절한다. 제목 카드를 다시 만들 때도 잠긴 조각이 가리키는 에셋의 값을 지킨다. 파일을 다시 측정하는 `asset.refresh_props`는 측정값을 갱신할 수 있다. 같은 묶음에서 먼저 `track.set`으로 잠금을 풀면 다음 편집은 풀린 상태에서 실행한다. 시스템 작업의 조각 갱신은 기존 명령별 조건을 따른다. 잠긴 메인 트랙에서는 자석이 꺼져 있다.
- 모르는 params 칸은 `bad_params`로 거절한다(문서의 `unknown_field`와 같은 원칙).
- CapCut 칸(`capcut`, 단어장)은 읽지도 바꾸지도 않는다(예외 셋: 붙여넣기 `segment.paste`는 복사한 조각의 칸을 사본에 실어 준다. CapCut도 복사하면 설정이 따라온다, #1319. 새 에셋을 만드는 명령(`asset.add` 등)은 받은 `capcut` 객체(`{list, new_entry}`)를 `readAsset`이 그대로 새 에셋에 싣는다. 가져온 글자 에셋의 `content.styles[].effectStyle`만 다루는 `text.set_effect`는 네이티브 효과 모양을 그리지 않고 그 인라인 칸을 설정하거나 지운다). 명령은 노드를 펼쳐 복사하므로(`{...segment, at_us}`) 남기는 노드의 칸이 그대로 따라오고, 나누기는 두 조각에 같은 칸을 주고, 지우기는 칸도 함께 지운다. 노드를 칸 이름으로 다시 짜는 명령을 새로 쓰면 이 칸을 잃으니 펼쳐 복사한다. `capcut-passthrough.test.ts`가 지킨다(`packages/core/document/README.md`의 "CapCut 칸", #1298).

## 문서 규칙

`CommandRegistry.addRule(rule)`로 등록한 함수(`DocumentRule`)는 모든 묶음 뒤, 검사 전에 같은 `apply` 안에서 차례로 돈다. 규칙이 바꾼 것은 그 묶음이 만드는 기록 한 칸에 들어가고, 되돌리기 한 번에 같이 돌아간다(규칙만의 기록 칸은 없다). 규칙은 순수하고 여러 번 돌려도 같으며, 바꿀 것이 없으면 받은 문서 객체를 그대로 돌려준다. 지금 규칙은 둘이고 이 순서로 돈다: 템플릿의 영상 내내 제목(`fitTitleSpans`, `packages/core/templates/README.md`: 제목 줄은 영상 길이에 맞추고, 크게 보인 조각이 있으면 그 구간을 비워 `<id>`, `<id>.2`처럼 나눈다, #1672), 노트가 닻을 따라가기(`followNoteAnchors`, `notes.ts`: 닻의 시작 + `offset_us`, 구간 노트는 길이를 지킨 채 옮기고, 닻이 사라지면 닻만 뺀다).

## 바뀐 노드

명령은 바꾸는 경로(문서 -> 트랙 -> 조각, 문서 -> 에셋)만 새로 만들고 나머지는 같은 객체를 쓴다(구조 공유). `diffDocuments(a, b)`는 객체 동일성으로 바뀌지 않은 트랙을 건너뛰고 바뀐 트랙 안에서만 조각을 비교해 `id -> add | update | remove | move`를 만든다. 에셋, 칸, 대본 줄, 노트, 안내선은 목록끼리 비교한다. `move`는 조각이 다른 트랙으로 간 경우다. planner와 화면은 이 id만 다시 계산한다. 틀이나 대본 스타일만 바뀌면 프로젝트 UUID가 바뀐 노드다. 옛 문서에서 하위 노드도 같은 UUID를 쓰고 둘이 한 번에 바뀌면 하위 노드는 UUID, 문서 자체는 예약 키 `@document`로 알린다.

## 사람이 고친 칸

`actor: "human"`인 편집은 손댄 조각 칸에 `edited` 표시를 단다(`at_us`, `duration_us`, `source`, `asset_id`, `props.<칸>`, `keyframes.<칸>`). AI와 시스템 편집은 표시를 바꾸지 않는다. 다시 만들기(`asset.replace`, `asset.fill_placeholder`)는 제안 값을 표시 없는 칸에만 넣는다. 글자 내용과 글자 서식은 에셋 칸이라 조각 `edited`에 표시하지 않는다(F2 계약의 `edited` 키가 조각 칸만 받는다).

## 명령 목록

| 명령 | 하는 일 |
|---|---|
| `asset.add` | 에셋만 더한다(미디어 보관함의 가져오기, 타임라인은 그대로). 에셋의 `capcut` 칸은 받은 그대로 나른다(`segment.insert`의 `asset`도 같다). CapCut 초안에 새 항목을 넣을 때 그 칸은 씨앗 `{list, new_entry}`이고 코덱 쓰기가 항목으로 만든다(`../capcut/new-entries.ts`, #1370). 명령은 씨앗을 만들지 않는다: 초안 프로젝트에서 씨앗 없는 에셋을 놓으면 데몬이 명령 묶음을 고쳐 씨앗을 붙인다(`../capcut/draft/draft-batch.ts`, #1482). `asset.add`만 한 에셋은 받은 그대로다 |
| `asset.delete` | 쓰지 않는 에셋을 문서에서 뺀다(보관함의 지우기). 조각이 원본이나 배경 사진으로 쓰거나 레퍼런스 노트가 걸린 에셋은 `conflict`로 거절한다. 프로젝트 폴더의 파일은 지우지 않는다 |
| `segment.add` | 트랙에 조각을 놓는다. `asset`을 같이 주면 에셋도 같이 더한다(에셋 + 조각 넣기). 정확한 자리에 놓는 낮은 단계 명령이라 자석을 쓰지 않는다. 만들기 단계와 시스템 작업이 쓴다 |
| `segment.insert` | 사람의 화면과 AI의 넣기(#1094, `docs/editor-structure.md` 10절). `{asset_id \| asset, to?, at_us, duration_us?, source?, props?, kind?, id?, timing?, new_track_id?, bind?}`. `bind: true`는 소리를 효과음 묶기(아래 "딸린 조각")로 묶는다. 오디오 트랙이 아니면 `bad_params`이고, 묶을 것이 없으면 놓은 그대로다(화면의 효과음 탭과 온라인 효과음 검색이 보낸다, #1626). 트랙을 고른다: `to`가 없으면 영상과 사진은 `"main"`, 소리는 `"audio"`, 나머지(글자)는 `"overlay"`이고 트랙 id를 줄 수도 있다. 메인 트랙: 자석이 켜져 있으면 `at_us`에 가장 가까운 경계(0초, 각 조각의 시작과 끝, 같으면 앞)에 넣고 뒤 조각을 넣은 길이만큼 민다. 앞에 틈이 있으면 그 틈이 먼저 줄고, 단어에 묶인 조각은 옮기지 않으며 그 조각으로 밀려 들어가면 `conflict`(안내: `to: "overlay"` 또는 `segment.set_anchors` null). 자석이 꺼져 있으면 `at_us` 그대로이고 겹치면 결과 검사가 거절한다. 메인 트랙이 없으면 `mainTrackCandidate`가 고른 트랙에 표시를 달고, 고를 트랙이 없으면 맨 아래에 새 메인 트랙(자석 켬)을 만들어 0초에 놓는다. 화면 틀 문서의 화면 트랙이 메인 트랙이 될 수 없으면 겹침 트랙으로 간다(B4). 겹침: 겹치지 않는 겹침 트랙(메인, 잠긴 트랙, 화면 틀의 트랙 제외, 위부터), 없으면 새 겹침 트랙(겹침 트랙과 메인 트랙 맨 위 바로 위, 그 번호가 차 있으면 위 트랙들의 `layer`를 하나씩 올린다. 화면 틀 프로젝트에서는 제목과 자막 아래). 이름으로 준 겹침 트랙이 그 시각에 차 있으면 그 바로 위에 새 겹침 트랙. `to: "new_overlay"`는 빈 트랙이 있어도 늘 새 겹침 트랙을 같은 자리에 만든다(화면의 새 겹침 트랙 띠, `new_track_id`로 id를 정할 수 있다). audio: 겹치지 않는 audio 트랙(틀의 나레이션, 배경 음악, 효과음 제외), 없으면 새 트랙. 화면 틀 프로젝트의 영상과 사진은 틀의 화면 영역에 맞춘다(`regionTransform`, 준 `props`가 위에 덮인다). 길이 기본값은 에셋 길이, 없으면 3초(`STILL_DEFAULT_US`). 잠긴 트랙에 넣으면 `conflict`, 글자를 메인 트랙에 넣으면 `bad_params`. 밀린 조각은 `changed_ids`에 들어가고 사람이 밀면 `at_us`에 `edited`가 붙는다. `timing` 기본값은 `estimated`이고, CapCut 초안에 넣는 조각은 `measured`다(초안의 조각은 대본 단어가 놓지 않는다, #1370) |
| `segment.split` | 타임라인 시각에서 둘로 자른다. 속도 유지, 원본 구간, 키프레임, 페이드(왼쪽은 나가기 0, 오른쪽은 들어오기 0), 조각 애니메이션(왼쪽은 인, 오른쪽은 아웃, 조합은 둘 다), 단어 닻(시작은 왼쪽, 끝은 오른쪽)을 나눈다. 원본의 자르는 점은 `sourceTime`(곡선 속도 포함)이고, 곡선 속도는 자른 자리에서 베지에 곡선을 나누고 양쪽 원본 경계를 같은 정수 마이크로초로 저장한다. Fishcut은 시간 있는 조각의 원래 원본 구간, 길이, 속도 곡선과 자른 위치를 `source_clock`에 담고, 각 조각이 원래 타임라인의 같은 시각을 조회한다. 여러 번 나누거나 다듬고 저장한 뒤에도 원본 프레임을 유지한다. 조각을 옮기거나 복사하면 이 값을 함께 옮긴다. 같은 원본 구간이나 현재 일정 속도를 다시 적용해도 원본 시계를 유지한다. 원본 구간을 바꾸거나, 곡선 속도를 명시적으로 일정 속도로 바꾸거나, 다른 미디어로 교체하면 새 값으로 재생한다. 자른 위치에서 원본 구간이 0µs로 반올림되거나 새 속도 키가 편집 범위를 벗어나면 편집을 거절한다. 도형(`solid`)을 자르면 자르는 시각에 걸친 워터마크도 같은 시각에서 자르고, 자르는 시각 뒤의 워터마크는 오른쪽 반의 것이 된다(`watermark_owner_id`, #1252) |
| `segment.trim` | 시작이나 끝 가장자리를 끈다. 원본 구간이 같은 속도로 따라가고(곡선 속도면 `sourceTime`으로, 곡선은 새 끝에서의 값을 끝점으로 갖는다) 키프레임은 같은 원본 순간에 남는다. 자석이 켜진 메인 트랙(아래 "자석")에서는 조각의 시작 시각을 지키고(앞 다듬기는 원본 시작점만 움직인다) 바뀐 길이만큼 뒤 조각이 당겨지거나 밀린다. 단어에 묶인 조각은 당겨지지 않으므로, 다듬기가 그 조각 앞의 틈을 넓혀도 받고 틈이 남는다(화면이 알린다, 아래 "자석", #1814). 가장자리가 지금 자리이면 바뀌지 않는다(같은 문서, 기록 칸 없음). 화면의 왼쪽 지우기, 오른쪽 지우기(#1142)가 이 명령을 재생 헤드로 보낸다. 도형을 다듬으면 그 워터마크가 도형의 새 시작과 길이를 갖는다(키프레임은 타임라인 시각을 지킨다, #1252). 자석이 꺼진 메인 트랙에서 시작을 다듬으면 그 메인 조각에 오디오 규칙으로 딸린 소리가 같은 Δ만큼 옮겨진다. 단어에 묶인 소리의 시작을 다듬으면 새 시작에서 다시 묶는다(아래 "딸린 조각", #1626) |
| `segment.set_source` | 원본 시작/끝 점을 정한다. 타임라인 길이가 같은 속도로 따라가고, `duration_us`를 주면 그 길이로 두고 속도가 따라가며 곡선 속도(키프레임 칸 `speed`)는 지운다(광학 흐름 결과처럼 이미 조각의 빠르기로 만든 파일, #1169). 자석이 켜진 메인 트랙에서는 뒤 조각이 바뀐 길이만큼 따라간다 |
| `segment.set_speed` | 영상, 오디오 조각의 속도(0.1..100, `SPEED_MIN`, `SPEED_MAX`). 원본 구간은 그대로이고 조각 길이가 원본 길이 / 속도가 된다. 키프레임은 같은 비율로 늘거나 줄고, 곡선 속도는 지운다. `keep_pitch`(선택): true면 칸을 지워 기본값(음높이 유지)으로, false면 음높이가 속도를 따른다. `speed` 없이 `keep_pitch`만 주면 길이와 곡선 속도는 그대로다(속도 탭의 음높이 유지 스위치). 자석이 켜진 메인 트랙에서는 뒤 조각이 따라간다. 같은 값이면 문서 그대로 |
| `segment.set_speed_curve` | 곡선 속도. `points: [{x: 0..1, speed, easing?}]`(2개 이상, x는 커지기만) 또는 `null`. 원본 구간 전체를 재생하고 조각 길이는 원본 길이 / 곡선의 평균 속도다. 점은 키프레임 칸 `speed`(값이 속도, 시각은 x x 새 길이)로 들어가고 다른 키프레임은 같은 비율로 옮긴다. `null`은 길이를 지키고 곡선만 지운다. 칸 `speed`는 이 명령만 쓴다(`keyframe.*`는 거절: 길이가 같이 바뀌어야 해서) |
| `segment.set_speed_effect` | 속도 효과. `effect`: `flash`, `blur_shake`, `fade_blur`, `retro_zoom`, `rainbow` 또는 `null`. 그 효과의 곡선(`SPEED_EFFECTS`, `packages/core/planner/speed-effects.ts`)을 `segment.set_speed_curve`와 같은 규칙으로 넣고(길이가 바뀐다) 조각 필드 `speed_effect`를 둔다. `null`은 곡선과 효과를 지우고 길이는 둔다. `segment.set_speed`와 `segment.set_speed_curve`는 `speed_effect`를 지운다 |
| `segment.move` | 시각, 트랙, 또는 둘 다 옮긴다. `to_new_track: true`면 `track_id`(없으면 지금 트랙) 바로 위에 새 겹침 트랙(소리는 새 audio 트랙, id는 `new_track_id`)을 만들어 거기 놓는다. 자석이 켜진 메인 트랙에서 빼면 틈이 닫히고, 넣으면 `at_us`에 가장 가까운 경계로 가서 뒤 조각을 민다(같은 트랙 안에서는 빼고 넣기 한 번). 다른 트랙에는 놓은 시각 그대로. 빼고 넣은 뒤 모든 조각이 제자리이면(자석이 되돌려 놓은 작은 끌기) 바뀌지 않는다(같은 문서, 기록 칸 없음, #1142). 도형을 옮기면 그 워터마크도 같은 Δ만큼 옮기고, 자기 트랙에서 겹치는 것은 바로 위 새 트랙으로 간다(따라가기와 같은 규칙, #1252). 메인 조각을 옮기면 그 딸린 조각이 같은 Δ만큼 따라간다(자석이 꺼져 있어도). 단어에 묶인 소리를 옮기면 새 자리에서 효과음 묶기를 다시 돌린다(아래 "딸린 조각", #1626) |
| `segment.delete` | 조각을 지우고 그 조각을 가리키던 교체 칸 대상을 뺀다. 에셋은 남는다. `{segment_id, dependents?: "delete" \| "keep"}`. 메인 조각을 지우면 그 딸린 조각도 같은 명령에서 지운다(기본 `delete`, 아래 "딸린 조각", #1626). `keep`은 남긴다(잘라 낼 구간 제안과 화면의 Manim 도식 다시 그리기가 보낸다). 한 묶음에 메인 조각과 그 딸린 조각을 함께 이름 대면 둘째 지우기가 `not_found`로 묶음을 거절하므로, 묶음을 만드는 쪽은 `withoutDependents`로 거른다(CLI `capcut segment delete`). 도형을 지우면 그 도형에 붙은 워터마크(`watermark_owner_id`)도 같은 명령에서 지운다. 자석이 켜진 메인 트랙에서는 뒤 조각이 당겨진다 |
| `segment.bind` | 이미 놓인 소리를 효과음 묶기로 묶는다. `{segment_ids}`. 조각은 지금 자리에 그대로 있고, 다음 단어 시각부터 그 단어를 따라간다. 오디오 트랙의 소리가 아니면 `bad_params`, 단어에 묶인 메인 조각도 잰 단어도 ±250ms 안에 없으면 `not_found`(그 메인 조각이 단어에 묶여 있지 않으면 그것부터 묶으라고 안내한다, #1626) |
| `track.add` | 빈 트랙. visual은 layer를 안 주면 맨 위 |
| `track.set_layer` | visual 트랙의 그리기 순서 |
| `track.set` | 이름, 음소거, 숨김, 잠금 |
| `canvas.set` | 프로젝트 설정(#1141): 캔버스 크기(`width`와 `height`, 짝수 2..7680 px, 둘이 같이)나 프레임 속도(`fps_num`과 `fps_den`, 0 초과 240 이하, 둘이 같이). 크기는 `packages/core/document/canvas.ts`의 화면 비율 목록에서 고르는 것이 보통이다. 화면 틀 프로젝트는 크기를 바꿀 수 없다(`conflict`: 틀의 배치가 그 캔버스의 픽셀 자리다). 프레임 속도는 바꿀 수 있다. 같은 값이면 문서가 그대로다 |
| `document.set_name` | 영상 이름(문서의 `name`, 비우지 못한다). 프로젝트 폴더 이름은 그대로다 |
| `track.set_main` | `{track_id: <id> \| null, magnet?}`. visual 트랙 하나를 메인 트랙으로 만들거나(다른 트랙의 표시는 뺀다) `null`로 표시를 뺀다. `magnet`이 없으면 그 트랙의 지금 값, 새 메인 트랙이면 켬이다. 자석을 켜면 같은 명령 안에서 틈을 닫는다(`closeGaps`: `packages/core/document/README.md`의 "메인 트랙", 단어에 묶인 조각은 그대로, 사람이 옮긴 조각은 `at_us`에 `edited`). 잠긴 트랙의 틈을 닫아야 하면 `conflict`, audio 트랙은 `bad_params`, 영상과 사진이 아닌 조각이 있으면 결과 검사가 `kind_not_on_main`으로 거절한다. 끄면 아무것도 옮기지 않는다(#1094) |
| `text.set_content` | 글자 조각의 내용(글자 에셋) |
| `text.apply_style` | 글자 서식 프리셋 적용: 프리셋 칸을 에셋에 넣고 `style_preset`에 id를 남긴다 |
| `text.set_style` | 글자 에셋의 모양 칸을 손으로 바꾼다(글꼴, 크기, 굵기, 색, 문자 간격, 줄 간격, 정렬, 외곽선, 상자, `italic`, `underline`, `text_case`). `null`은 선택 칸을 지운다. `text`는 거절하고(`text.set_content`), `style_preset`은 `null`로 지우기만 받는다. 편집기의 글자 속성과 글자 서식 프리셋 칸(모양 칸만, `TEXT_LOOK_FIELDS`)이 보낸다(#1143) |
| `text.set_effect` | 가져온 글자 에셋의 CapCut `content.styles[].effectStyle`를 설정하거나 지운다. 효과 번들의 모양은 Fishcut에서 그리지 않는다 |
| `segment.set_transform` | 위치(-1..1), 배율, 회전, 불투명도, 좌우 반전(`flip_x`, 단어장, #1168: 중심을 지나는 세로축으로 뒤집고 회전은 그 뒤) |
| `segment.set_repeat` | 글자, 이미지 조각의 반복 배치(단어장 워터마크). `repeat_mode`(`none` 한 번, `grid` 캔버스 전체에 엇갈린 격자), `repeat_spacing`(이웃 타일 사이 틈, px), `repeat_angle`(무늬와 타일의 회전). 타일은 많아야 2,000개, 글자는 타일 수 x (글리프 수 + 줄 수 + 1)이 많아야 50,000이고 넘으면 격자가 성겨진다(`WATERMARK_REPEAT_TILES_MAX`, `WATERMARK_REPEAT_TEXT_UNITS_MAX`, #1253) |
| `segment.set_crop` | 화면 자르기(단어장, #1168). 영상과 사진 조각의 `crop_left`, `crop_top`, `crop_right`, `crop_bottom`(그림 너비나 높이의 몫, 0..0.95). planner가 그림 자리(`dst`) 안의 남은 부분을 계획의 `clip`으로 내고 합성기는 그 사각형 안에만 그린다. 마주 보는 두 칸의 합이 0.95를 넘으면 비율대로 줄인다 |
| `segment.animate` | 조각 애니메이션 한 칸(`slot`: `in`, `out`, `combo`)의 프리셋(`preset`, null이면 뺀다)과 길이(`duration_us`). 조합을 넣으면 인과 아웃이 빠지고 그 반대도 같다. 프리셋은 `../kinds/segment-animations.json`이 정본이다(CapCut식, #1167) |
| `segment.set_audio` | 음량, 페이드, 좌우 균형(`pan`), `ai_beats`(CapCut 초안 소리 조각의 AI 박자 표시, #1370) |
| `segment.set_blend` | 시각 조각(영상, 사진, 글자, 도형)의 혼합 모드 `blend`(`BLEND_MODES`). `null`은 normal로 돌린다. 불투명도는 `segment.set_transform` |
| `segment.set_adjust` | 영상, 사진 조각의 조정(`ADJUST_PROPS`: 밝기, 대비, 채도, 노출, 색온도, 색조, 밝은 영역, 어두운 영역, 화이트, 블랙, 비네트는 -1..1, 더하기만 하는 선명하게, 선명도, 입자, 바래기는 0..1, `ADJUST_ONE_SIDED`). `null`은 0으로 돌린다. 각 칸은 `keyframe.set`도 받는다 |
| `segment.set_transition` | 컷 앞 영상, 사진 또는 복합 조각의 CapCut 전환 항목을 보관한다. `entry: null`로 지운다. CapCut 칸이 없는 조각은 거절하며, Fishcut은 이 전환을 그리지 않는다 |
| `segment.set_lut` | 영상이나 사진 조각에 프로젝트의 `luts/<sha256>.cube` 또는 CapCut User Data 폴더 아래의 색상표(LUT) 경로와 적용 강도를 지정한다. `props.lut: null`로 색상표를 뺀다 |
| `segment.set_hsl` | 영상이나 사진 조각의 색상 대역별 색조, 채도, 명도를 -1~1로 조절한다. `props`에 준 칸만 바꾸고 `null`이면 그 칸을 지운다 |
| `segment.set_curves` | 영상이나 사진 조각의 밝기, 빨강, 초록, 파랑 곡선을 베지에 점열로 정한다. 해당 `props` 칸에 `null`을 주면 곡선을 뺀다 |
| `segment.set_wheels` | 영상이나 사진 조각의 기본 및 로그 컬러 휠 값을 -1~1로 정한다. 해당 `props` 칸에 `null`을 주면 그 조정을 지운다 |
| `segment.set_mask` | 마스크 칸(`MASK_FIELDS`: 모양 `mask`, 위치, 크기, 회전, 페더, 둥근 모서리, 반전, 글자)을 `props`로 한 번에 넣는다. null은 그 칸을 뺀다. 영상, 이미지 조각만 받는다(CapCut식, #1169) |
| `segment.set_chroma_key` | 크로마 키 칸(`CHROMA_FIELDS`: 색, 세기, 가장자리). 규칙은 `segment.set_mask`와 같다 |
| `segment.set_backdrop` | 배경 채우기 칸(`BACKDROP_FIELDS`: 색, 흐림, 사진). `backdrop_asset`은 문서의 이미지 에셋이어야 한다 |
| `segment.set_motion_blur` | 모션 블러 세기(`motion_blur`, 0..1) |
| `keyframe.set` / `keyframe.remove` | 움직일 수 있는 칸의 키프레임. `prop`은 문서의 칸 이름 그대로다: 영상, 사진, 글자, 도형 조각은 `x`, `y`, `scale_x`, `scale_y`, `rotation`, `opacity`, 영상과 오디오의 음량은 `volume`. 확대는 `scale_x`와 `scale_y`에 같은 키프레임을 하나씩 넣는다(`scale`은 `capcut keyframe`의 `--prop`만 받는 이름이라 `bad_params`). 조정, 마스크 같은 나머지 칸은 종류마다 다르고 `../kinds/builtin.ts`와 `../kinds/picture-look.ts`의 `animatable`이 정본이다(`speed`만 `segment.set_speed_curve`가 쓴다). 같은 시각이면 바꾸고, `interp`를 주지 않으면 바뀌는 키프레임의 곡선을 그대로 둔다. 마지막 것을 지우면 열이 없어진다 |
| `keyframe.move` | 키프레임 하나를 조각 안의 다른 시각(0..길이)으로 옮긴다. 그 시각의 키프레임은 바뀐다. 같은 시각이면 문서 그대로 |
| `keyframe.set_easing` | 키프레임 곡선. `easing`: `linear`, `hold`, `ease_in`, `ease_in_out`, `ease_out`, 이름 붙은 곡선 `sine_in`, `quad_in`, `cubic_in`, `sine_out`, `quad_out`, `cubic_out`, `sine_in_out`, `quad_in_out`, `cubic_in_out`, `circ_in_out`, `back_in`, `back_out`(`EASING_PRESETS`, `packages/core/planner/keyframes.ts`; back은 y가 0..1 밖으로 나간다) 또는 `custom` + `bezier [x1, y1, x2, y2]`(x는 0..1, 결과 검사가 본다). 프리셋은 `interp`와 `bezier`로 저장되고 linear와 hold는 `bezier`를 지운다 |
| `asset.replace` | 같은 조각(같은 칸)이 다른 에셋을 가리키게 한다. 사람이 고친 칸은 지킨다. 바뀌어 쓰지 않게 된 에셋은 `dropUnusedAssets`가 정한다: 가져온 파일(영상, 사진, 소리 가운데 공급자 기록이 없는 것, 출처 기록만 있는 것, 잘라 낸 캡처 `fishcut.capture`, 오디오 추출로 떼어 낸 소리 `fishcut.extract_audio`)은 보관함에 남고 자리 표시, 글자, 도형, 공급자가 만든 것은 버린다(`keep_old`로 만든 것도 남길 수 있다). 틀 명령도 같은 규칙이고 언어판 만들기만 모두 버린다 |
| `asset.fill_placeholder` | 자리 표시 에셋을 완성 에셋으로 바꾼다(아래 규칙) |
| `segment.paste` | 붙여넣기(단어장, #1168). `{segment: {kind?, asset_id, duration_us, source?, props?, keyframes?, disabled?, capcut?}, to?, at_us, id?}`. 복사한 조각을 `segment.insert`의 트랙 고르기로 놓는다(이름 준 트랙이 차 있으면 바로 위 새 겹침 트랙, 자석이 켜진 메인 트랙은 민다). 새 id를 받고 props, 키프레임(길이 밖은 뺀다), 조각 끄기, CapCut 칸을 그대로 갖는다 |
| `segment.paste_attributes` | 특성 붙여넣기(단어장). `{segment_id, props, keyframes?, asset_props?}`. 그 조각의 종류가 가진 칸만 넣고 그 칸의 키프레임 열은 준 열로 바꾼다(주지 않은 열은 지운다). `asset_props`는 파일 아닌 에셋(글자, 도형)에만 넣고 글자 내용 `text`와 글자 조합 연결 칸(`combo_id`, `combo_group`, `combo_paragraph`)은 넣지 않는다. 맞는 칸이 하나도 없으면 `bad_params`. 시각, 길이, 에셋은 그대로다 |
| `segment.set_disabled` | 조각 끄기(단어장). `{segment_id, disabled}`. 끄면 조각 칸 `disabled: true`(문서 버전 10), 켜면 칸을 지운다. planner가 꺼진 조각을 그림, 소리, 미리 읽기에서 뺀다 |
| `segment.freeze` | 정지 화면(단어장). `{segment_id, at_us, duration_us?(기본 3초 FREEZE_DEFAULT_US), asset_id \| asset, id?, new_id?}`. `new_id`는 나눈 오른쪽 조각의 id다(기본: 새로 만든다). 영상 조각을 `at_us`에서 나누고(시작이면 나누지 않는다) 그림 조각을 그 자리에 넣고 같은 트랙의 뒤 조각을 그 길이만큼 민다(자석 메인 트랙은 `pushIn`, 다른 트랙은 단어에 묶인 조각을 밀게 되면 `conflict`). 정지 그림은 그 시각의 실제 배치(키프레임과 조각 애니메이션 포함)를 평가해 위치, 크기, 회전, 불투명도, 좌우 반전을 보존하고 자르기 값도 유지한다. 평가한 변환을 정지 조각에 표현할 수 없으면(`x`/`y`/배율 등 범위 밖) `params.at_us`의 `conflict`로 묶음 전체를 거절한다. 그림 파일은 데몬 작업 `media.freeze_frame`이 만든다 |
| `segment.reverse` | 거꾸로 재생(단어장). `{segment_id, asset_id \| asset}`. 거꾸로 만든 에셋(출처 공급자 `fishcut.reverse`, `{asset_id, in_us, out_us}`)이나 원래 에셋으로 바꾸고 원본 구간을 `out_us - t`로 옮긴다(앞뒤 어느 쪽이든 같은 식). 길이, 키프레임, 고친 칸은 그대로이고 쓰지 않게 된 거꾸로 만든 에셋은 버린다. 두 에셋이 그 짝이 아니면 `bad_params`. 파일은 데몬 작업 `media.reverse`가 만든다 |
| `segment.extract_audio` | 오디오 추출(단어장). `{segment_id, to?, id?, asset_id?}`. 영상 조각의 소리를 같은 시각, 같은 원본 구간, 같은 음량과 페이드, 음량 키프레임의 오디오 조각으로 오디오 트랙(`to`, 없으면 비어 있는 오디오 트랙이나 새 트랙)에 놓고 영상 조각의 음량을 0으로 한다. 오디오 에셋은 같은 파일을 가리키고 같은 파일의 오디오 에셋이 이미 있으면 그것을 쓴다. 받은 영상이면 출처 기록도 그대로 가져가고, 받은 파일로 만든 영상이면 원본의 출처 기록만 가져간다(출처 공급자 `fishcut.extract_audio`, 영상을 지운 뒤에도 출처 표기 줄이 나온다, #2734). 소리 없는 영상(`has_audio: false`)은 `bad_params` |
| `track.close_gaps` | 틈 닫기, 모든 틈 닫기(단어장). `{track_id, at_us?}`. 메뉴와 명령은 `planCloseGaps`를 함께 쓴다. `at_us`를 주면 해당 틈 뒤에 시작하는 조각을 모두 당긴다. 그중 단어에 묶인 조각이 있으면 `conflict`, 누른 시각에 틈이 없으면 `bad_params`다. `at_us`를 생략하면 묶인 조각을 제자리에 두고 나머지 조각을 구간별로 당긴다(`magnetStarts`). 당길 조각이 없으면 `bad_params`다. 잠긴 트랙은 두 동작 모두 `conflict`다 |
| `draft.link` | 프로젝트를 CapCut 초안 하나에 연결하고 그 초안이 쓰는 소리를 기록한다(단어장 "초안 연결", "소리 기록", #1533). `{path, name, draft_id?, linked_at, sounds}`. `path`로 링크를 찾아 없으면 더하고 있으면 합친다: `linked_at`과 `recorded_at`은 처음 값을 지키고, 이미 있는 `key`는 새 사실로 바꾸고, 호출에 없는 기록은 남긴다. 같은 사실이면 문서가 그대로다(기록 칸 없음). 파일을 읽지 않으므로 sha256과 출처는 부르는 쪽이 정해 보낸다(`packages/core/document/README.md`의 "초안 연결") |
| `asset.refresh_props` | 에셋 파일을 다시 측정한 사실(`width`, `height`, `duration_us`, `has_audio`, `has_alpha`)만 에셋 props에 덮어쓴다. 데몬이 프로젝트를 열 때 저장된 크기가 측정과 다르면 시스템 편집 하나로 쓴다 |
| `script.set` | 대본 줄을 바꾼다. 단어를 주지 않으면 띄어쓰기로 나누고 id는 `<줄 id>.w<n>`이다. id와 글이 같은 단어는 잰 시각을 지킨다. 조각이 묶인 단어가 없어지거나 글이 바뀌면 그 닻은 같은 id의 새 줄에서 같은 자리의 단어로 옮긴다(첫 단어의 시작은 첫 단어, 끝 단어의 끝은 끝 단어, 가운데는 비율로 가까운 단어, `offset_us`는 그대로). 번역한 줄도 조각 배치를 지킨다(#682). 줄까지 없어지면 예전처럼 결과 검사(`dangling_ref`)가 거절한다. 예외는 제목 카드다: 제목 줄 다음에 단어가 있는 첫 줄의 첫 단어에 묶여 있던 카드(`frame.set_title`의 기본)는 고친 대본에서 제목 줄 다음에 단어가 있는 첫 줄의 첫 단어로 같은 명령에서 다시 묶는다(`card-follow.ts`, #1953. 아래 "제목 카드가 따라가는 줄") |
| `script.set_reading` | 이 영상의 읽기(단어장 「이 영상의 읽기」) 하나를 정하거나 지운다. `written`(자막 글에서 읽기 규칙이 잡은 낱말, 구, 단위 붙은 숫자. "24시간을"이면 "24시간")과 `spoken`(한 줄, 없으면 이 영상의 그 읽기를 지운다). 같은 쓴 말(대소문자와 공백 길이를 무시)은 새 값으로 바뀐다. `script.readings`에 적히고 대본 줄과 단어 시각은 그대로다. 음성 합성이 이 읽기를 읽기 사전 위에 덮어 쓰고 읽는 글이 바뀐 줄만 다시 합성된다(#2168). 이름과 약어의 한국어 표기가 있는 곳이다: 한국어 줄의 로마자 낱말은 읽기가 있어야 합성이 시작된다(`speech.synthesize`의 `reading_missing`, #2193). `written`과 `spoken`이 같으면 "그대로 읽어도 된다"는 정함이다 |
| `script.set_word_times` | 단어의 실측 시각(타임라인)을 넣는다. 그 단어에 묶인 조각(`anchors`)이 따라가고 `timing`이 `measured`가 된다. 시간 있는 종류(audio, video)는 속도를 지키려고 옮기기만 하고, 나머지는 양 끝이 묶였으면 길이도 맞춘다. 사람이 고친 `at_us`, `duration_us`, `timing`은 그대로다. 예외는 아래 "영상 조각의 맞춤"의 줄이기 하나다. 겹친 영상 조각은 사람이 고친 `duration_us`도 줄인다. 오디오 트랙(화면 틀의 것은 효과음 트랙만)에서 따라간 소리가 다른 소리와 겹치면 묶음을 거절하지 않고 그 소리를 새 오디오 트랙으로 올린다(#1626). 화면 트랙(visual)에서는 시작이 단어에 묶인 영상 조각이 뒤따르는 조각과 겹치면 묶음을 거절하지 않고 그 영상 조각의 끝을 뒤따르는 조각의 시작으로 줄인다(아래 "영상 조각의 맞춤"). 다른 트랙과 다른 종류의 겹침은 전처럼 결과 검사가 거절한다(`script.estimate`, `script.insert_line`도 같다) |
| `segment.set_anchors` | 조각의 시작이나 끝을 단어 경계(`edge`)에 `offset_us`만큼 떨어뜨려 묶고, 단어에 잰 시각이 있으면 같은 명령에서 바로 옮긴다(#1043). 시작만 묶으면 길이를 지키고, 양 끝을 묶으면 길이도 맞춘다(시간 있는 종류는 옮기기만). 끝이 시작보다 앞이거나 같으면 `bad_params`로 거절한다. 사람이 고친 `at_us`는 이 명령을 막지 않는다. 되돌리기 한 번이 묶기와 이동을 함께 되돌린다. `null`은 묶음을 풀고 조각은 그대로 둔다 |
| `script.estimate` | 나레이션 전(계획 시각): 단어에 묶인 조각을 대본 추정 시각(`providers/speech/estimate.ts`의 `estimateWordTimes`, 합성 뒤 속도 맞춤과 같은 음절 셈)으로 놓고 `estimated`로 둔다. `language`가 없으면 문서의 `language`, 그것도 없으면 `ko`다. 실측 단어가 있으면 `conflict`로 거절한다(`speech.align`을 부른다) |
| `script.insert_line` | 줄 하나를 `after` 뒤(없으면 끝, `null`이면 맨 앞)에 끼운다. 실측 단어가 없으면 이어서 `script.estimate`와 같은 배치를 해서 뒤 줄에 묶인 조각이 새 줄의 추정 길이만큼 밀린다(#690). 실측이 있으면 줄만 넣는다. 제목 카드는 `script.set`과 같은 규칙으로 새 줄에 다시 묶인 뒤 배치된다(#1953) |
| `frame.apply`, `frame.set_title`, `subtitles.build` | 템플릿 데이터로 트랙, 제목과 제목 카드, 자막을 만든다. 대본 스타일은 화면 틀 안에서 찾는다. 스킬로 만든 문서에 같은 틀과 스타일을 다시 쓰면 저장된 `template_snapshot`을 읽는다(`packages/core/templates/README.md`). 카드가 묶인 줄(`next_line_id`)은 기록하지 않고 닻만 남는다(아래 "제목 카드가 따라가는 줄") |
| `frame.set_bgm` | 배경 음악을 틀의 BGM 트랙에 깐다(#2812). `{frame, asset \| asset_id}`. 0초부터 나머지 모든 것(나레이션, 화면, 자막)의 끝까지이고, 파일이 짧으면 같은 에셋의 조각을 이어 되풀이하며 마지막 조각을 끝에서 자른다. 음량은 틀의 `audio.bgm.under_db`(없으면 믹스 프로필)만큼 목소리 아래이고 페이드아웃은 없다. 있던 음악은 바꾼다. 에셋 없이 부르면 있는 음악의 끝을 다시 맞춘다: 끝 뒤의 조각은 빼고, 걸친 조각은 자르고, 모자라면 파일 끝까지 늘린 뒤 처음 들어온 지점부터 되풀이한다. 사람이 정한 음량, 시작, 페이드는 그대로다. 영상 내내 있는 제목은 음악의 끝을 따라가므로 세지 않는다(`contentEnd`). BGM 트랙이 없는 틀은 `bad_params`, 맞출 음악이 없으면 `not_found`, 음악이 끝 뒤에서만 시작하면 `conflict`, 500번 넘게 되풀이해야 하는 짧은 소리는 `bad_params`다 |
| `frame.set_card_sfx` | 제목 카드의 효과음을 틀의 효과음 트랙에 놓는다(#830, #2812). `{frame, asset \| asset_id}`. 카드가 놓인 제목 줄의 첫 단어 + 틀의 `audio.card_sfx.offset_us`에 묶는다. 카드 효과음(`seg_card_sfx`)이 있으면 바꾸고 다른 효과음은 그대로다. 제목 카드가 없는 틀은 `bad_params`, 아직 제목을 놓지 않았으면 `not_found`(먼저 `frame.set_title`)다 |
| `segment.set_enlarged` | 화면 트랙의 그림이나 영상 조각을 틀의 크게 보이기 영역에 놓거나(`enlarged: true`) 화면 영역으로 되돌린다. 표시는 조각 `props.enlarged`이고 제목은 규칙이 알아서 비운다(`packages/core/templates/README.md`, #1672) |
| `text.insert_combo` | 글자 조합(단어장, #1162)을 타임라인에 놓는다. `{combo_id, at_us, duration_us?, x?, y?, texts?}`. 조합의 글자마다 다른 글자 위의 새 글자 트랙에 놓고(서로 시간이 겹쳐 한 트랙을 쓸 수 없다), 모양은 글자 서식 프리셋 위에 그 층의 `props`다. 한 번 놓은 글자들은 `combo_group`을 나누고 `combo_paragraph`(1이 첫 층)로 번호를 단다. 명령 하나라 기록 한 칸이다. 조합 데이터는 `packages/core/templates/text-combos/`(`text-combo.ts`) |
| `captions.add_translation` | 이중 언어 자막(단어장, #1162). `{language, track_id?, lines: [{segment_id, text}]}`. 자막 트랙 조각들의 번역 글을 둘째 자막 트랙 `자막 <language>`에 놓는다(자리는 작업 `captions.translate`와 같은 `translatedCaptionCommands`). 이 컴퓨터에 번역 모델이 없어도 사람의 에이전트가 자막(CLI `captions cues`)을 읽고 직접 번역해 보낸다(`captions add-translation`). 같은 언어로 다시 보내면 앞 번역을 바꾼다. 명령 하나라 기록 한 칸이다(`caption-translation.ts`) |
| `note.add` | 노트를 `at_us`에 남긴다. `segment_id`나 `line_id`(하나만)를 주면 그 닻을 따라간다(`offset_us`는 명령이 계산). 시각 없는 줄은 `conflict`. `reference_id`를 주면 `at_us`는 그 레퍼런스의 시각이다(닻과 함께 줄 수 없고, 레퍼런스가 아니거나 길이를 넘으면 거절, #904). `end_us`를 주면 구간 노트다(단어장 "구간 노트": `at_us`보다 뒤, 레퍼런스면 그 길이 안). 쓴 사람은 `actor` |
| `note.set` | 노트의 글, 시각, 구간 끝(`end_us`, `null`이면 끝을 빼서 한 시각의 노트로). 닻이 있으면 새 시각에 맞춰 `offset_us`를 다시 잰다. 시작만 바꾸면 끝은 그대로이고 끝은 늘 시작보다 뒤다. 레퍼런스의 노트는 그 길이 안의 시각만 받는다 |
| `note.resolve` | 해결로 바꾸고 `resolution {by: actor, text?, entry_id?}`를 남긴다. `entry_id`는 고친 기록 칸의 id |
| `reference.set_stems` | 레퍼런스 에셋에 소리 분리(단어장)의 두 파일 경로(`vocals_path`, `background_path`, `media/stems/<run>/` 아래)와 만든 모델(`separated_with`)을 함께 적는다(#904). 레퍼런스가 아니거나 두 경로가 같으면 거절하고, 경로 모양과 길이는 종류의 칸 선언이 검사한다. 데몬 작업 `reference.separate`가 시스템 편집으로 보낸다 |
| `stage3d.set_cut` | 3D 컷 조각(에셋 출처에 `cut`과 `stage3d`가 있는 조각)에 사람이 고른 키트 모듈(`set`: `stage`, `camera`, `motion`, `look`, `prop`, `seed`)과 값(`params`: 종류별 `{이름: 값}`)을 조각의 `stage3d_cut`에 적는다(#837). 렌더하지 않고 에셋도 바꾸지 않는다(다시 만들기는 작업 `visual3d.regenerate_cut`). `null`은 그 선택을 빼서 에셋을 만든 컷의 값으로 돌린다. 모듈이 바뀐 종류는 사람이 그 종류에 준 값을 버린다(옛 모듈의 값은 새 모듈에 맞지 않는다). 명령 목록을 만들 때 키트(`createDefaultCommands({stage3dKit})`, 데몬은 `packages/core/providers/visual/stage3d/kit`)를 주면 모듈 id, 값 이름, 값 종류와 범위를 `module.json`으로 검사한다. 고칠 수 있는 값 종류는 `STAGE3D_EDITABLE_TYPES`(number, integer, boolean, string, strings, enum, color)이고 나머지는 3D 무대 파일에서 고친다. 모듈 조합(`requires`)은 다시 만들 때 키트가 검사한다. 순수 함수 `effectiveStage3dCut`(다시 만들 컷), `stage3dCutChanged`(둘 다 채워 비교)는 `commands/stage3d.ts`에 있고, `STAGE3D_EDITABLE_TYPES`와 키트의 모양(`Stage3dKit`, `Stage3dKitModule`, `Stage3dParamSpec`), `normalizeStage3dCut`(키트가 채우는 모듈 id와 값까지 적은 컷), `stage3dModuleOf`(기본 재질과 카메라, 모션의 기본 배경 세트)는 `providers/visual/stage3d-kit-schema.ts`에 있다. 명령이 그 파일을 가져오고 반대는 없으며, `commands/index.ts`는 그 이름을 다시 내보내지 않는다(#1873). 화면이 모두 쓴다(키트 모양 파일은 `@fishcut/core/providers/visual/stage3d-kit-schema`로 가져온다) |
| `note.reopen`, `note.delete` | 다시 열기(해결 기록을 지운다), 지우기(마지막 노트면 `notes` 칸도 없어진다) |
| `guide.add` | 안내선(단어장, #2595)을 놓는다. `{axis: "x" \| "y", at, name?, id?}`. `at`은 왼쪽(`x`)이나 위(`y`)에서 잰 캔버스의 정수 px이고 캔버스 밖이면 거절한다. 이름은 40자까지, 한 영상에 100개까지다. 영상에는 그려지지 않는다 |
| `guide.set` | 안내선의 자리(`at`)나 이름(`name`, 빈 글이면 이름을 뺀다)을 바꾼다 |
| `guide.delete`, `guide.clear` | 안내선 하나를 지우기, 모두 지우기(격자는 그대로다). 마지막 안내선이면 `guides` 칸도 없어진다 |
| `grid.set` | 미리보기 격자(단어장, #2595). `{preset: "thirds" \| "center" \| "square" \| "none"}`, 또는 `{kind: "cells", columns?, rows?, gap?, margin?: {top?, right?, bottom?, left?}}`, `{kind: "square", size?}`. 같은 종류의 격자가 이미 있으면 주지 않은 값은 그대로다. 여백과 간격이 열과 행의 자리를 남기지 않으면 거절한다 |

단어 시각이 바뀌어 묶인 조각이 짧아지면 새 끝을 넘는 키프레임은 버린다(재생될 수 없고, 남기면 정렬 묶음 전체가 거절된다). 열이 비면 그 열도 없앤다.

종류가 바뀌는 교체(`placeholder` 조각 -> `video`)는 새 종류의 기본값에 옛 값 중 새 종류에도 있는 칸을 얹는다. 자리 표시가 조각 자신의 종류를 대신하면(`standsInFor`) 조각 종류는 그대로다.

## 자석

단어장 "자석", "겹침 트랙"과 `docs/editor-structure.md` 4, 5절의 규칙이다(#1094). 정본은 `timeline.ts`의 도우미이고 각 명령은 그것을 부른다.

- 자석이 일하는 트랙: 메인 트랙이고 자석이 켜져 있고 잠기지 않은 트랙(`magnetWorks`, `../document/main-track.ts`). 잠긴 트랙은 자석도 옮기지 않는다.
- 제스처: `segment.insert`와 `segment.move`(넣기)는 가장 가까운 경계에 넣고 뒤 조각을 민다(`pushIn`). `segment.delete`, `segment.move`(빼기), `segment.trim`, `segment.set_source`는 바꾼 뒤 트랙을 다시 채운다(`repack`: 0초나 단어에 묶인 조각의 끝부터 구간마다 틈 없이 왼쪽으로). `segment.split`은 길이 합이 같아 아무것도 옮기지 않는다. 잘라 낼 구간 제안(`../cuts`)은 자석이 켜진 메인 트랙에서 틈 닫기 이동을 따로 보내지 않는다.
- 단어에 묶인 조각은 옮기지 않는다. 밀린 조각이 그 조각에 닿으면 `conflict`이고, 안내는 겹침 트랙에 놓기(`to: "overlay"`, `to_new_track`) 또는 단어 묶음 풀기(`segment.set_anchors` null)다.
- 단어에 묶인 조각 앞의 틈(#1814): 지우기와 빼기(`segment.delete`, `segment.move`)는 그 틈이 넓어져도 받는다. 그 대본 줄에 화면 자료가 아직 없다는 뜻이고(`docs/editor-structure.md` 4절) 틈에는 `segment.insert`가 먼저 들어간다.
    - 다듬기(`segment.trim`)도 그 틈을 넓혀도 받는다(2026-12-03 결정). 다듬기는 뒤 조각이 따라온다는 약속인데 묶인 조각은 따라오지 못해 끌던 가장자리가 검은 화면을 남기기 쉬우므로, 화면이 끌기를 놓을 때 알린다(`apps/web`의 `trimGapWarning`).
    - 판정 `widerGapBeforePinned(before, after)`: `repack`이 묶인 조각 앞에 남길 틈을 다듬기 전과 견주어, 더 넓어진 첫 묶인 조각의 id와 넓어진 길이를 돌려준다. 묶이지 않은 조각은 당겨지므로 대상은 다듬은 조각 바로 뒤 조각이 아니라 틈이 생기는 자리 뒤의 묶인 조각이다. 이미 있던 틈은 넓어진 만큼만 세고, 그 틈 쪽으로 늘이는 다듬기는 세지 않는다.
    - 명령의 답에는 경고 칸이 없어 CLI와 AI는 다듬기 때 이 알림을 받지 않는다. 사람과 AI는 같은 문서를 받는다. 자석이 일하지 않는 트랙(자석 끔, 잠금)에서는 화면도 알리지 않는다.
    - `segment.set_source`, `segment.set_speed`와 그 곡선, 효과 명령도 길이를 바꾸고 같은 틈을 남길 수 있지만 화면은 알리지 않는다.
- 단어 시각이 바뀌어(`script.set_word_times`, `script.estimate`) 단어에 묶인 조각이 움직일 때 자석은 일하지 않는다. 그 결과 메인 트랙의 묶이지 않은 조각과 겹치면 묶음 전체를 결과 검사가 거절한다. 예외는 시작이 단어에 묶인 영상 조각이 뒤따르는 조각과 겹치는 경우이고, 그 영상 조각이 길이를 맞춘다(아래 "영상 조각의 맞춤").
- 따라가기: 제스처(자석, 사람의 끌기)가 메인 조각을 Δ만큼 옮기면 그 딸린 조각(아래 "딸린 조각")도 Δ만큼 옮긴다. 그 제스처가 직접 놓은 조각은 따라가지 않는다. 따라간 조각이 같은 트랙의 조각과 겹치면 같은 명령 안에서 바로 위 새 트랙으로 가고, 0초 앞으로 가면 0초에 놓는다.
- 비면 사라지기: `segment.delete`, `segment.move`가 비운 트랙은 같은 명령에서 지운다. 메인 트랙, 화면 틀의 트랙, 잠긴 트랙, 이름을 바꾼 트랙(기본 이름 `visual`/`audio`가 아닌 트랙), 처음부터 비어 있던 트랙(`track.add`)은 남는다.
- 밀린 조각, 따라간 조각, 새 트랙, 지운 트랙은 그 명령의 결과라 `changed_ids`에 들어가고 기록 한 칸이며 되돌리기 한 번에 함께 돌아간다. 사람이 일으킨 이동은 `at_us`에 `edited`를 단다.

## 제목 카드가 따라가는 줄

`frame.set_title`은 카드의 앞부분(`seg_card_*`)의 끝과 열림(`seg_card_*_open`)의 시작과 끝을 `next_line_id`의 첫 단어에 묶는다. 기본은 대본의 둘째 줄이고(`line_id`를 주지 않으면 제목 줄이 첫 줄이라 제목 줄 바로 다음 줄이다), 어느 줄을 골랐는지는 문서에 적히지 않고 닻만 남는다(#1953). 그래서 대본을 고치는 명령(`script.set`, `script.insert_line`)은 고치기 전의 대본에서 뜻을 읽는다: 카드가 제목 줄 다음에 단어가 있는 첫 줄(단어가 없는 줄은 묶을 첫 단어가 없어 건너뛴다)의 첫 단어에 묶여 있었으면 그 줄을 따라간다고 보고, 고친 뒤 같은 자리에 오는 줄의 첫 단어로 그 닻들(앞부분의 끝, 열림의 시작과 끝. `edge`와 `offset_us`는 그대로)을 같은 명령에서 옮긴다. 기록 한 칸이고 되돌리기 한 번에 돌아간다. 정본은 `card-follow.ts`의 `followCardLine`이다.

- 닻만 옮긴다. 시각은 다른 묶인 조각처럼 다음 시각 명령(`script.estimate`, `script.set_word_times`, `speech.align`)이 따라가고, `script.insert_line`은 계획 시각이면 바로 배치한다.
- 카드 조각만 옮긴다. 첫 화면 컷(화면 트랙에서 옛 줄의 첫 단어부터 시작하는 조각)과 첫 자막(카드 끝 + 0.4초에 시작하도록 옛 줄의 첫 단어 + 0.4초에 묶은 자막 조각)은 옛 줄에 묶인 채 남는다. 새 줄에는 화면 자료와 자막이 없고, 옛 줄에 묶인 화면 컷은 옛 줄의 첫 단어에서야 시작하므로 새 줄 동안 화면 영역이 빈다. 새 줄에 화면 조각을 놓고 `subtitles.build`를 다시 불러야 하며, 그때까지 `screen_gap`이 경고한다(틈, 검은 화면). 같은 일을 전에는 `frame.set_title`을 다시 불러 풀었고 그 뒤에도 같은 상태였으므로 이 수정이 만든 어긋남이 아니다.
- 그대로 두는 경우: 카드가 없을 때, 카드가 다른 줄에 묶여 있었을 때(`next_line_id`로 고른 줄. 사람이 고른 것으로 본다), 이미 제목 줄 다음에 단어가 있는 첫 줄에 묶여 있을 때, 제목 줄을 못 찾을 때. 제목 줄 다음에 단어가 있는 줄이 없으면 닻을 그대로 두고 문서는 유효하게 남긴다(옛 줄이 남아 있어야 유효하다). 단어가 없는 줄은 건너뛰므로, 단어가 없는 줄을 끼운 뒤 `script.set`으로 단어를 채우면 그때 카드가 그 줄로 옮겨 간다.
- 알려진 한계: `next_line_id`로 제목 줄 다음에 단어가 있는 첫 줄을 일부러 고른 카드는 기본값과 구별되지 않아 같이 따라간다(고르는 일이 기록되지 않는다). 이 규칙이 생기기 전에 이미 어긋난 문서는 고치지 않는다(`frame.set_title`을 다시 부른다). 카드 트랙이 틀 목록과 다른 옛 문서(`trk_card_back`이 없는 문서, `frame.set_title`이 트랙을 더하기 전)는 틀로 알아보지 못해(`frameTrackRoles`는 틀의 트랙이 모두 있어야 한다) 카드를 옮기지 않고, `card_next_line`은 경고한다.
- 명령의 답에는 경고 칸이 없어(위 "자석", #1814) 옮길 수 없는 경우나 다른 줄에 묶인 카드는 대본 스타일 검사의 `card_next_line`(경고)이 알린다(`packages/core/templates/README.md`).
- 규칙(`DocumentRule`)이 아닌 명령에 둔 이유: 규칙은 결과 문서만 받아 고르지 않은 줄과 어긋난 닻을 구별할 수 없다. 대본을 고치기 전과 뒤를 함께 보는 곳은 이 명령들이다.

## 영상 조각의 맞춤

단어 시각을 다시 맞출 때(`script.set_word_times`, 그리고 같은 길을 쓰는 `script.estimate`와 `script.insert_line`) 시작이 단어에 묶인 영상 조각의 길이 규칙이다(#1755). 영상 조각은 속도를 지키려고 시작만 단어를 따라가고 길이는 그대로이므로, 단어 사이가 변하면 뒤따르는 조각과 겹치거나 틈이 생긴다. 정본은 `script.ts`의 `fitVideos`이고, 화면 트랙(visual)에만 일한다. 오디오 트랙은 위 표의 규칙(새 오디오 트랙으로 올리기)대로다.

- 겹침: 영상 조각이 뒤따르는 조각과 겹치면 그 영상 조각의 끝을 뒤따르는 조각의 시작으로 줄인다. 시작은 그대로이고 원본 구간의 끝이 같은 속도로 따라온다(곡선 속도는 새 끝에서 자른다). `segment.trim`의 끝 다듬기와 같은 계산(`edit.ts`의 `endedAfter`)이다. 영상 조각이 이번 정렬에서 움직이지 않았어도(그 단어가 이번 시각에 없어도) 뒤따르는 조각이 겹쳐 들어오면 줄인다. 사람이 정한 길이도 줄인다. 줄이지 않으면 묶음 전체가 거절되기 때문이다.
- 틈: 전에 뒤따르는 조각에 딱 닿아 있던 영상 조각이 이제 그 조각과 틈이 생기면 뒤따르는 조각의 시작까지 늘린다. 원본 구간의 끝이 같은 속도로 따라가고 에셋 길이(`assetDuration`)를 넘지 않는다(문서 검사가 허락하는 한 프레임 여유도 쓰지 않는다). 에셋이 모자라면 늘릴 수 있는 만큼만 늘리고 나머지 틈은 남긴다. 에셋 길이를 모르면 늘리지 않는다. 전에도 틈이 있던 조각, 사람이 길이나 원본 구간을 정한 조각(`edited.duration_us`, `edited.source`)은 늘리지 않는다. 늘리기는 선택이라 사람의 손을 따른다.
- 이 길이 바꿈에는 `edited`를 달지 않는다. 사람의 다듬기가 아니라 정렬의 결과이고, 표를 달면 다음 정렬이 길이를 맞추지 못한다. 그래서 줄었다가 단어가 다시 벌어지면 닿은 채로 되돌아온다.
- 맞추지 않는 것(전처럼 결과 검사가 묶음 전체를 거절한다): 뒤따르는 조각이 영상 조각의 시작이나 그 앞에서 시작해 남는 길이가 없는 경우, 끝만 단어에 묶인 영상 조각(시작이 단어를 따라가지 않는다), 시간 없는 종류(사진, 글자)의 조각, 시작이 단어에 묶이지 않은 영상 조각, 화면 틀의 나레이션과 배경 음악 트랙.
- 양 끝이 단어에 묶인 영상 조각은 시작만 묶인 영상 조각과 같이 줄이고 늘린다. 시간 있는 종류는 끝 닻을 쓰지 않고 시작만 따라가기 때문이다(`retimeAnchored`). 그래서 끝 닻이 가리키는 단어와 조각의 끝이 어긋날 수 있다.
- `segment.set_anchors`의 묶는 이동은 이 규칙을 쓰지 않는다. 사람이 고른 묶음이 겹치면 그대로 거절한다.

## 딸린 조각

단어장 "딸린 조각", "효과음 묶기"의 규칙이다(`docs/decisions/2026-11.md` 2026-11-23, #1626). 정본은 `dependents.ts`이고, 어느 메인 조각에 딸리는지는 저장하지 않고 제스처가 시작하는 문서에서 `dependentsOf`로 계산한다. 기준값은 `DEPENDENT_RULES`(`sound_window_us` 250ms) 하나다.

- 어느 트랙: 메인 트랙이 아니고 잠기지 않은 트랙. 화면 틀의 트랙(제목, 자막, 카드, 배너, 나레이션, 배경 음악)은 빼고, 화면 틀의 효과음 트랙은 넣는다.
- 오디오 규칙(`sound`, 오디오 트랙의 조각): 시작이 ±250ms 안에 있는 메인 조각 가운데 소리의 시작 단어 닻과 같은 단어 경계에 묶인 것, 없으면 가장 가까운 것(같으면 뒤의 것)에 딸린다. 효과음은 컷의 첫 프레임에 가장 센 지점이 오게 컷보다 110-230ms 앞에서 시작하므로, 시작 위치로는 앞 컷 위에 있어도 뒤 컷에 딸린다.
- 시작 규칙(`start`): 오디오 규칙으로 딸리지 않은 조각은 시작이 올라앉은 메인 조각에 딸린다. 화면 틀의 효과음 트랙에는 이 규칙이 없다(카드 효과음처럼 틀의 것을 따르는 소리가 거기 있다).

| 딸린 조각 | 메인 조각을 옮길 때(끌기, 자석) | 메인 조각을 지울 때 |
|---|---|---|
| 오디오 규칙 | 따라간다 | 같이 지운다 |
| 시작 규칙, 단어에 묶이지 않음 | 따라간다 | 같이 지운다 |
| 시작 규칙, 단어에 묶임 | 단어를 따른다(옮기지 않는다) | 같이 지운다 |
| 메인 조각보다 긴 오디오(나레이션, 배경 음악처럼 여러 메인 조각에 걸친 소리) | 사람이 끈 메인 조각이면 남는다. 자석이 옮긴 메인 조각이면 따라간다(그 구간 전체가 밀리므로) | 남긴다 |

- 자석이 꺼진 메인 트랙에서 메인 조각의 시작을 다듬으면 오디오 규칙으로 딸린 소리(메인 조각보다 긴 것은 빼고)만 같은 Δ만큼 옮긴다. 시작 규칙 조각은 내용이 타임라인에서 움직이지 않으므로 그대로 둔다.
- 따라간 조각은 사람이 일으킨 이동이면 `at_us`에 `edited`를 받는다. 메인 조각과 함께 사람이 놓은 자리에 고정되고, 다음 단어 시각도 둘을 옮기지 않는다.
- 효과음 묶기(`soundAnchor`): 소리 시작 ±250ms 안의 메인 조각(오디오 규칙과 같은 것)이 단어에 묶여 있으면 그 시작 단어 경계에 묶는다. 거리(`offset_us`)는 메인 조각과의 지금 거리를 지키게 정해서, 단어 시각이 바뀌어도 둘이 같은 거리로 놓인다. 그 메인 조각이 단어에 묶여 있지 않으면 묶지 않는다(소리는 딸린 조각으로 그 조각을 따른다). 그런 메인 조각이 없으면 ±250ms 안의 잰 단어 시작에 묶는다. 묶은 소리는 메인 조각이 사람이 놓은 자리이면(`edited.at_us`) 같이 고정되고, 아니면 단어를 따른다. 진입점은 `segment.insert {bind: true}`, `segment.bind`, 그리고 이미 단어에 묶인 소리를 옮기거나 시작을 다듬을 때의 다시 묶기다(묶을 것이 없으면 시작 닻을 뺀다).
- CapCut에서 확인하지 못한 것: CapCut 앱의 연결 설정 문구는 "연결을 켜면 선택된 항목이 메인 트랙의 클립과 함께 이동하거나 삭제됩니다"이고 분류(조정, 편집 효과, 필터, 오디오, 사운드 효과, 스티커, 텍스트, 텍스트 음성 변환, 오버레이)를 고른다. 무엇을 기준으로 클립에 붙는지, 손으로 옮긴 항목이 다시 붙는지, 다듬기에서 어떻게 움직이는지는 확인하지 못했고 위 규칙은 추정이다.

## 자리 표시 채우기 규칙

`fillPlaceholder(doc, kinds, placeholderId, asset, proposal)`는 문서에 그 id의 `placeholder` 에셋이 있을 때만 동작한다. 그 에셋을 가리키는 모든 조각을 완성 에셋으로 바꾸고(위 교체 규칙, actor는 system), 자리 표시 에셋은 목록에서 뺀다. 자리 표시가 없는 문서(삽입 전으로 되돌린 상태, 사람이 이미 다른 에셋으로 바꾼 상태)는 `undefined`를 돌려주고 손대지 않는다. history의 `writeBack`이 이 함수를 지난 스냅샷 전부에 적용한다.

## 명령 추가

`CommandHandler`를 상속한 클래스 하나를 만들고 `CommandRegistry`에 등록한다(종류 등록과 같은 열린-닫힌 방식). 실행기와 기록은 고치지 않는다. 클래스는 `type`(점 이름), `description`, `params` 설명을 선언하고 `run(doc, p, ctx)`에서 `Params`로 읽고 `p.done()`을 부른 뒤 새 문서를 돌려준다. 문서 검사가 판정할 수 있는 것(겹침, 범위, 레이어, 트랙 종류)은 다시 검사하지 않는다. `describe()`는 JSON이라 CLI 도움말과 AI가 같은 것을 읽는다. 예는 `commands.test.ts`의 `RenameCommand`다.

## 파일

| 파일           | 하는 일                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `types.ts`     | `Command`, `ApplyResult`, 오류 형식, `fail`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `command.ts`   | `CommandHandler`, `CommandRegistry`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `runner.ts`    | `CommandRunner.apply`, `dryRun`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `params.ts`    | params 읽기와 모르는 칸 거절                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `edit.ts`      | 구조 공유 쓰기 도우미, `markEdited`, 넣기 명령이 같이 읽는 에셋 설명과 원본 구간(`readAsset`, `addAsset`, `readSource`, `kindOf`), 키프레임 자르기 `sliceKeyframes`와 끝 다듬기 `endedAfter`                                                                                                                                                                                                                                                                                                                                                                                        |
| `diff.ts`      | `diffDocuments`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `builtin.ts`   | 기본 명령 클래스, `swapAsset`, `fillPlaceholder`, `createDefaultCommands`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `script.ts`    | 대본과 단어 시각 명령, 계획 시각(`script.estimate`, `script.insert_line`, `layOutEstimated`), `retimeAnchored`, 영상 조각의 맞춤 `fitVideos`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `card-follow.ts` | 제목 카드가 따라가는 줄 `followCardLine`(`script.set`, `script.insert_line`이 부른다, #1953). 카드의 닻을 읽는 쪽은 `../templates/card-anchor.ts`의 `cardBinding` |
| `notes.ts`     | 노트 명령(`note.*`)과 규칙 `followNoteAnchors`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `guides.ts` | 안내선과 미리보기 격자 명령(`guide.*`, `grid.set`). 선의 자리 계산은 `../document/guides.ts`가 정본 |
| `reference.ts` | 레퍼런스 명령(`reference.set_stems`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `split-segment.ts` | 분할 명령과 나눈 조각의 원본 구간, 키프레임, 워터마크 계산. 정지 화면도 같은 분할을 쓴다 |
| `segment-tools.ts` | 타임라인 메뉴의 명령(`segment.paste`, `segment.paste_attributes`, `segment.set_disabled`, `segment.freeze`, `segment.reverse`, `segment.extract_audio`, `track.close_gaps`, #1168) |
| `template-commands.ts` | 템플릿 데이터로 만드는 명령 `frame.apply`, `frame.set_title`, `subtitles.build`, `segment.set_enlarged`와 이들과 아래 세 파일의 등록 `registerTemplateCommands`(데이터와 동작은 `../templates/README.md`가 정본, #1874) |
| `frame-sounds.ts` | 틀의 두 소리 `frame.set_bgm`, `frame.set_card_sfx`(#2812). 음악의 끝이 영상과 맞는지 재는 `bgmFit`과 그 끝 `contentEnd`는 만들기 단계의 화면이 함께 읽는다 |
| `text-combo.ts` | `text.insert_combo`(글자 조합) |
| `caption-translation.ts` | `captions.add_translation`(이중 언어 자막) |
| `title-span.ts` | 문서 규칙 `fitTitleSpans`와 `titleSpanEnd`(영상 내내 제목) |
| `timeline.ts`  | 메인 트랙과 자석 명령(`track.set_main`, `segment.insert`)과 모든 제스처가 쓰는 도우미: 틈 닫기 `closeGaps`, 경계 `boundaries`와 `nearestBoundary`, 넣을 자리 `mainInsertAt`(화면이 여러 파일을 줄 세울 때 읽는다)과 메인 트랙 넣기의 행선지 `mainPlan`(타임라인이 메인 트랙 자리 줄을 보일지 읽는다), 빈 트랙 찾기 `freeTrack`, 밀어 넣기 `pushIn`, 다시 채우기 `repack`, 다듬기가 묶인 조각 앞의 틈을 넓혔는지 보는 `widerGapBeforePinned`, 옮기기 `moveSegment`, 제스처 뒤처리 `settle`(따라가기, 빈 트랙 정리), 딸린 조각 옮기기 `moveDependents`. 자석과 메인 트랙 고르기의 규칙 자체는 `../document/main-track.ts`(#1094) |
| `dependents.ts` | 딸린 조각과 효과음 묶기(위 "딸린 조각", #1626): 기준값 `DEPENDENT_RULES`, 계산 `dependentsOf`, `deletedWith`, `withoutDependents`, `soundOwner`, `soundAnchor`, `withSoundBinding`, `rebindMovedSound`, 명령 `segment.bind` |

시험: `commands.test.ts`, `text-combo.test.ts`, `template-commands.test.ts`(`frame.apply`, `frame.set_title`, `subtitles.build`), `title-span.test.ts`(`fitTitleSpans`, 제목이 영상 끝까지), `enlarged.test.ts`(`segment.set_enlarged`와 크게 보이는 구간의 제목 비우기), `script.test.ts`, `template-commands.test.ts`의 "제목 카드가 따라가는 줄"(#1953), `frame-sounds.test.ts`(배경 음악의 되풀이와 다시 맞추기, 카드 효과음), `notes.test.ts`, `timeline.test.ts`, `dependents.test.ts`, `segment-tools.test.ts`, `speed-adjust-blend.test.ts`(속도, 곡선 속도와 그 자르기와 다듬기, 혼합 모드, 조정, 키프레임 곡선과 옮기기). CLI 쪽은 `apps/cli/test/speed-adjust-blend.e2e.test.ts`.

## 측정

조각 4,000개 문서에서 `validateDocument`는 한 번에 약 4ms다(`history/history-perf.test.ts`가 출력). 끌기 갱신마다 전체 검사를 돌려도 60Hz 안이지만, 더 큰 문서에서는 바뀐 노드만 검사하는 길이 필요할 수 있다.
