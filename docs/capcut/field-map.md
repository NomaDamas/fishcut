# CapCut 초안 <-> 코어 문서 필드 대응표

코덱(`packages/core/capcut`, 세대 `capcut-intl-gen1`: 국제판 8.5.0-10.0.0, `new_version` 167-197)이 `draft_info.json`을 코어 문서로 옮기고 되돌릴 때의 대응이다. 읽는 쪽은 `to-document.ts`, 쓰는 쪽은 `from-document.ts`, 공통 규칙은 `mapping.ts`다. 이 표에 없는 CapCut 칸은 "그 층의 `capcut` 칸만"이고, 이 표에 없는 코어 칸이 Fishcut 고유 칸이다(아래 "Fishcut 고유 칸"). 목록을 따로 두지 않는다.

기준 사본: 코어 칸으로 옮긴 CapCut 값의 원문은 `capcut` 칸에도 남는다. 쓸 때 코어 값이 그 원문을 옮긴 값과 같으면 원문을 쓰고, 다르면 코어 값을 CapCut 철자로 쓴다. 원문의 철자(`1.0`, `-0.0`, 키 순서, 이스케이프)는 읽은 초안의 무손실 트리(`json-lossless.ts`)에서 가져온다(`spell.ts`). 그래서 편집하지 않은 값은 바이트까지 그대로다.

## 문서

| CapCut | 코어 | 규칙 |
|---|---|---|
| `draft_info.json`의 `id` (대문자 UUID) | 문서 `capcut.id` | 문서 `id`는 초안 id와 초안 폴더 이름에서 정해진 소문자 UUID(`projectIdOf`). 같은 폴더는 가져올 때마다 같고, CapCut 「복사」로 만든 초안(초안 id가 같음)은 폴더 이름이 달라 다른 프로젝트 id를 받는다(#1329). 초안의 `id`는 바뀌지 않는다. 쓴 초안은 `fishcut.json`의 `document.id`로 프로젝트 id를 지닌다 |
| `draft_meta_info.json`의 `draft_name` | `name` | 쓸 때 다르면 이 파일의 `draft_name`만 바꾼다. 없으면 `draft_info.json`의 `name` |
| `canvas_config.width`, `canvas_config.height` | `canvas.width`, `canvas.height` | 쓸 때 다르면 이 두 값만 바꾼다. `ratio`, `background`는 `capcut` 칸만 |
| `fps` (30.0) | `canvas.fps` (`{num: 30, den: 1}`) | 정수는 `{n, 1}`, 23.976 / 29.97 / 59.94는 NTSC 분수, 그 밖은 `round(fps*1000)/1000`. 다르면 `num/den`을 쓴다 |
| `duration` | (칸 없음, 파생) | 쓸 때 조각 끝 시각의 최댓값이 가져온 초안과 같으면 원문, 다르면 새 최댓값. `draft_meta_info.json`의 `tm_duration`도 같은 규칙 |
| `tracks`, `materials` | `tracks`, `assets` + 조각과 문서의 `capcut` 칸 | 아래 |
| 그 밖의 모든 최상위 칸 (`config`, `platform`, `keyframes`, `relationships`, ...) | 문서 `capcut` 칸만 | 이름과 값 그대로 |
| (CapCut에 없음) | 문서 `capcut.lists_order`, `capcut.shared_entries`, `capcut.materials_other` | 코덱이 더한 칸: `materials` 목록마다의 순서(id 배열), 어느 조각도 단독으로 갖지 않는 항목(여럿이 가리키거나 아무도 안 가리킴)의 값, 목록이 아닌 `materials` 칸 |

## 트랙

| CapCut | 코어 | 규칙 |
|---|---|---|
| `id` | `id` | 그대로(대문자 UUID) |
| `type` | `type` | `audio` -> `audio`, 그 밖(`video`, `text`, `sticker`, `filter`, ...) -> `visual`. 원문은 `capcut.type` |
| `name` | `name` | 쓸 때 다르면 `name`만 바꾼다 |
| 조각의 `render_index` | `layer` | 아래 "그리는 순서". 다르게 바꾼 값은 `fishcut` 파일 |
| 첫 트랙이 `type: video`, `flag: 0` | `main {magnet}` | `magnet`은 `config.maintrack_adsorb`. 그 트랙의 `magnet`이 바뀌면 쓸 때 `config.maintrack_adsorb`를 바꾼다(행 9). 메인 표시를 다른 트랙으로 옮기거나 떼는 것은 CapCut에 칸이 없어 `fishcut` 파일만 바뀌고, `./fishcut capcut track set`은 그 편집을 거절한다 |
| `flag`, `attribute`, `is_default_name`, 모르는 칸 | `capcut` 칸만 | |
| (CapCut에 없음) | `muted`, `hidden`, `locked` | Fishcut 고유(기본 false) |

## 조각

| CapCut | 코어 | 규칙 |
|---|---|---|
| `id` | `id` | 초안에 있던 id와 대문자 UUID는 그대로. 코어가 만든 id(`seg_...`)는 새 대문자 UUID(`derivedId("seg", 초안 id, 코어 id)`), 대응은 `fishcut` 파일 `ids` |
| `target_timerange.start`, `.duration` | `at_us`, `duration_us` | 다르면 `target_timerange`의 이 두 값만 바꾼다 |
| `source_timerange.start`, `.duration` | `source {in_us, out_us}` (영상, 오디오 종류만) | `in_us = start`, `out_us = start + duration`. 다르면 `start`, `duration`만 바꾼다 |
| `speed` | (칸 없음) | 속도는 `(out_us - in_us) / duration_us`다. 가져온 값과 상대 오차 1e-6보다 벌어지면 `speed`와 그 조각의 `speeds` 항목(`mode: 0`)의 `speed`를 새 비율로 쓴다. 새로 만든 조각도 같다(원본 범위가 길이와 다르면 두 칸에 그 비율을 쓴다). CapCut은 원본/대상 비율이 아니라 이 두 칸을 믿고, 열 때 원본 범위를 대상 길이로 잘라 배속을 지운다(#1502) |
| `volume` | `props.volume` (영상, 오디오 종류만) | 다르면 `volume`만 바꾼다. 0-6 밖(약 +15.6 dB)이면 6으로 자르고 `undrawn`에 알린다. 조각은 그대로 그려진다(음량 때문에 조각을 버리지 않는다). 쓸 때는 잘린 값과 같으면 원문 그대로다. 「골든 전 가설」: 상한 6은 가정이고 CapCut이 실제로 허용하는 최댓값은 모른다. 행 22에서 CapCut으로 음량을 최대로 올린 `fishcut-test-*` 초안(저장된 `volume` 값이 상한이다)을 만들어 그 값으로 `VOLUME_MAX`(`packages/core/kinds/builtin.ts`)를 정하면 가설이 풀린다 |
| `extra_material_refs`의 `audio_fades` 항목 `fade_in_duration`, `fade_out_duration` | `props.fade_in_us`, `fade_out_us` (영상, 오디오 종류만) | 0보다 클 때만 값이 생긴다. 다르면 그 항목의 두 길이를 바꾸고, 항목이 없으면 새 항목(`type: audio_fade`, `fade_type: 0`)을 만들어 `extra_material_refs`에 더한다. CapCut 9.8.0에서 이 형식의 페이드 중간 진폭은 원음의 약 0.706배였다. 진행률을 `p`(무음 0, 원래 음량 1)로 놓으면 관측된 곡선은 `sin(πp/2)`에 맞는다. |
| `is_tone_modify` | `props.keep_pitch` (영상, 오디오 종류만) | 반대 뜻이다. `true`(음높이가 속도를 따른다)면 `keep_pitch: false`, 아니면 값 없음(켜짐). 다르면 `is_tone_modify`만 바꾼다 |
| `extra_material_refs`의 `loudnesses` 항목 `enable`, `target_loudness`, `loudness_param.avg_loudness` | `props.loudness_target_lufs`, `loudness_source_lufs` (영상, 오디오 종류만) | `enable: true`일 때만 목표 값이 생긴다. 측정값은 `enable`과 무관하게 `avg_loudness`가 있으면 생긴다. 다르면 그 항목을 고친다(목표가 없으면 `enable: false`로 두고 `target_loudness`는 남긴다). 항목이 없으면 새로 만든다 |
| `extra_material_refs`의 `beats` 항목 `enable_ai_beats` | 소리 조각 `props.ai_beats` (`true`이거나 값 없음) | `true`일 때만 값이 생긴다. 다르면 그 항목의 `enable_ai_beats`만 바꾼다(`capcut beats set --ai on\|off`). 항목이 없는 조각에 켜는 문서는 거절한다. 직접 찍는 박자 `user_beats`는 표본이 모두 빈 칸이라 옮기지 않는다(#1370) |
| `material_id` | `asset_id` | 조각마다 에셋 하나(CapCut이 그렇게 둔다). 가리키는 항목이 없으면 에셋 `capcut {list: null, material_id}` |
| `extra_material_refs` | 조각 `capcut.owned_entries` | 각 항목은 `{list, value}`(이 조각만 가리킴), `{list, ref}`(여럿이 가리킴, 값은 문서 `capcut.shared_entries`), `{list: null, ref}`(없는 항목) |
| 그 밖의 모든 칸 (`clip`, `render_index`, `enable_*`, `hdr_settings`, `common_keyframes`, 모르는 칸 ...) | 조각 `capcut` 칸 | 영상, 사진 조각의 `clip`과 모든 조각의 `render_index`는 아래 규칙으로 코어 칸에도 옮긴다(원문은 이 칸에 남는다) |
| 종류 | `kind` | 아래 "종류" |
| (CapCut에 없음) | `timing`, `anchors`, `keyframes`, `edited`, `disabled`, `stage3d_cut`, `props` 중 위 음량, 페이드, 음높이, 좌우 균형, 음량 맞춤 밖의 것 | Fishcut 고유 |

영상과 사진 조각의 `clip`, 에셋 항목의 `crop`, 메인 트랙 조각의 배경 채우기는 아래 "그림 조각의 배치"대로 코어 `props`로 옮긴다(행 9). 영상과 사진 조각의 키프레임(`common_keyframes`)과 조각 애니메이션은 아래 "키프레임", "조각 애니메이션"대로 옮긴다(행 12). 글자 조각과 그림으로 그리는 스티커 조각의 `clip`, 키프레임, 애니메이션도 같은 길로 옮긴다(행 10, 아래 글자 조각 설명. 글자 애니메이션 쓰기는 #1441). 모양을 모르는 글자 애니메이션은 `undrawn`에 이름이 남는다.

### 그림 조각의 배치 (영상, 사진)

규칙은 `packages/core/capcut/picture.ts` 한 곳에 있고 읽기와 쓰기가 같은 식을 쓴다. 골든 확인 전이다(행 7, 8). 「골든 전 가설」

| CapCut | 코어 | 규칙 |
|---|---|---|
| `clip.transform.x`, `.y` | `props.x`, `props.y` | 둘 다 캔버스 가운데 기준, 단위는 캔버스 폭과 높이의 절반. CapCut y는 위가 +, 코어 y는 아래가 +라서 `y = -transform.y`. 코어 범위는 -10..10(캔버스 밖에 둘 수 있다) |
| `clip.scale.x`, `.y` | `props.scale_x`, `props.scale_y` | 둘 다 "그림 전체가 보이게 캔버스 안에 맞춘 크기"(contain)에 곱하는 배율이라 그대로 |
| `clip.rotation` | `props.rotation` | 둘 다 시계 방향 도, 그림 가운데 기준 |
| `clip.flip.horizontal` | `props.flip_x` | 그대로(거짓이면 칸 없음) |
| `clip.flip.vertical` | `props.flip_x` + `props.rotation` | 코어에 세로 뒤집기가 없다. 세로 뒤집기 = 좌우 반전 + 180도 회전, 둘 다면 180도 회전만. 쓸 때 원문이 세로 뒤집기였으면 세로 뒤집기로 쓴다 |
| `clip.alpha` | `props.opacity` | 그대로 |
| 에셋 항목 `crop`(네 모서리, 원본 그림 기준 0..1) | `props.crop_left/top/right/bottom` + 배율과 위치 | CapCut은 잘라 낸 부분을 그림으로 보고 캔버스에 다시 맞춘다. 코어는 제자리에서 자른다. 그래서 배율에 `fit(잘라 낸 부분) / fit(그림 전체)`를 곱하고, 잘라 낸 부분의 가운데가 `transform` 자리에 오도록 코어 중심을 옮긴다(뒤집기와 회전을 따라). 똑바른 사각형이 아니거나 마주 보는 두 변의 합이 0.95를 넘으면 그 조각은 종류 `capcut`(이유 `crop ...`). 조각마다 에셋 항목이 있어서 쓸 때 그 조각의 항목에 쓴다. 여럿이 같은 항목을 가리키는데 자르기가 다르면 거절한다 |
| 메인 트랙 조각의 `canvases` 항목 | `props.backdrop`, `backdrop_color`, `backdrop_blur` | `canvas_color`: 색이 비었거나 검정이면 칸 없음(검은 캔버스), 아니면 `color`(`#RRGGBBAA`의 RGB). `canvas_blur`: `blur`(UI 네 단계 0.0625/0.375/0.75/1)를 `backdrop_blur`로 그대로 옮긴다. 720p 기준 영상의 최대 강도 사진에서는 캔버스를 먼저 채우고 자른 후 가장자리를 반복해 흐려야 모서리 색이 가까웠다. 레벨별 정확한 반경은 추가 표본이 필요하다. `canvas_image`: 아직 그리지 않는다(보고서 `undrawn`). 메인 트랙 밖 조각의 `canvases`는 CapCut이 쓰지 않으므로 옮기지 않고, 그 조각의 코어 `backdrop*`는 Fishcut 고유 칸(`fishcut` 파일)이다 |
| `reverse: true`, `videos.reverse_path` | 역방향 영상 에셋과 그 파일의 `source` | 소리 없는 영상의 전체 역방향 파일을 읽는다. `source_timerange`는 그 파일의 시계다. 원래 경로와 모르는 칸을 보존한다. 파일이 없거나 정방향 조각과 에셋 항목을 함께 쓰는 경우는 지원 안 함 목록에 남긴다 |
| `materials.speeds`의 `mode: 1`, `curve_speed.speed_points` | `keyframes.speed` | `x`는 원본 구간의 0..1 위치다. 인접 점 사이의 원본 거리를 두 속도의 산술평균으로 나눠 타임라인에 배치한다. 지원하지 않는 점 모양은 평균 속도로 재생하고 이유를 남긴다 |
| 조각의 `audio_pannings.enable_panning`, `audio_pannings.panning_value` | `props.pan` | `enable_panning: true`의 `panning_value`(-1..1)를 좌우 균형으로 읽고 쓴다. 꺼짐 또는 0은 가운데다. 잘못된 모양과 `audio_balances`, 0이 아닌 `sound_channel_mappings.audio_channel_mapping`은 소리를 녹음된 그대로 내고 `undrawn`에 남긴다 |
| `extra_material_refs`가 `drafts` 항목(복합 조각)을 가리키는 조각 | 종류 `compound`, 에셋 `timeline` | 항목의 `draft`를 안쪽 타임라인으로 읽고 이 표의 배치, 속도, 음량을 안쪽 전체에 건다. 그릴지는 `unmapped.ts`의 판정 하나, 아래 "복합 조각" 절, #1368 |
| 정지 프레임(사진 에셋의 `freeze`) | 종류 `image` | CapCut이 뽑아 둔 그림 파일을 사진처럼 그린다. `freeze`의 원본과 시각은 `capcut` 칸. `segment freeze`는 `--at`에서 조각을 가르고(코어 `segment.split`), 같은 트랙의 뒤 조각을 정지 그림 길이만큼 밀고, 원본 영상의 한 프레임을 고정 ffmpeg로 PNG로 떠서 초안 폴더 바닥(`##_draftpath_placeholder_<id>_##/<md5>_<시각>-sdr709.png`, 본 초안의 이름 규칙)에 두고 같은 모양의 `freeze` 객체(`source_material_id`, `source_material_path`, `reverse_material_path`, `timestamp`)와 본 초안과 같은 항목 9개(`time_marks` 맨 앞, `material_animations`는 `canvases` 다음)를 쓴다 |
| `speed`, `source_timerange` | `source` | 일정 속도는 원본 범위가 정한다(위 "조각" 표). 사진은 원본 범위가 없다(에셋 길이 3시간은 `capcut` 칸) |

쓸 때: 그림 칸 묶음(위치, 배율, 회전, 뒤집기, 불투명도, 자르기)이 원문을 옮긴 값과 같으면 `clip`과 `crop`은 원문 그대로다. 다르면 역변환으로 새 `clip`을 만들고, 원문과 반올림 오차(1e-9)만큼만 다른 숫자는 원문 숫자를 쓴다. 배경 채우기도 같은 규칙으로 그 조각의 `canvases` 항목을 고친다(그림 배경은 쓰지 못해 거절한다). 가져올 때 이 칸들은 초안이 정한다: `fishcut` 파일에 같은 이름의 값이 있어도(행 9 전에 쓴 파일은 위치를 그 파일에 두었다) 쓰지 않는다.

### 키프레임 (영상, 사진, 글자, 스티커)

규칙은 `packages/core/capcut/motion.ts` 한 곳에 있고 읽기와 쓰기가 같은 식을 쓴다(렌더 묶음 4, #1306). 골든 확인 전이다. 「골든 전 가설」

| CapCut | 코어 | 규칙 |
|---|---|---|
| `common_keyframes[]`의 `property_type` | `keyframes`의 칸 | `KFTypePositionX` -> `x`, `KFTypePositionY` -> `y`(부호 반대), `KFTypeScaleX` -> `scale_x`, `KFTypeScaleY` -> `scale_y`, `KFTypeRotation` -> `rotation`(세로 뒤집기면 +180), `KFTypeAlpha` -> `opacity`. 값의 단위는 "그림 조각의 배치"의 `clip`과 같다. `ScaleX`만 있고 `ScaleY`가 없으면 CapCut의 비율 고정이라 두 배율 칸에 같은 키프레임을 둔다. 그 밖의 속성(채도, 대비, 밝기, 음량 등)은 옮기지 않고 `undrawn`에 남긴다 |
| `keyframe_list[].time_offset` | `at_us` | 영상, 사진 조각에서는 원본 미디어 시각이다. `at_us = (time_offset - source_timerange.start) / 속도`, 속도는 원본 길이 / 조각 길이. 키프레임은 조각 길이보다 늦을 수 있다(지금까지 본 것은 모두 원본 범위 안이다). 조각 밖의 키프레임도 조각 안의 움직임을 만들므로, 조각 경계에서 같은 값으로 자르고(`clipColumn`) 바깥 키프레임은 버린다 |
| `curveType`, `left_control`, `right_control` | `interp`, `bezier` | 한 키프레임에서 다음 키프레임까지는 (시각 µs, 값) 평면의 3차 베지어다. 앞 키프레임의 `right_control`과 뒤 키프레임의 `left_control`이 손잡이(µs, 값 단위)이고, `Line` 키프레임은 손잡이가 없다. 손잡이가 둘 다 0이면 `linear`. 코어 `bezier`는 같은 곡선을 그 구간 0..1로 줄인 것이다(`x1 = right.x / 구간 시간`, `y1 = right.y / 값 차이`, `x2 = 1 + left.x / 구간 시간`, `y2 = 1 + left.y / 값 차이`). 손잡이가 구간 시간 밖으로 나가면 곡선을 반으로 나눠 키프레임 몇 개로 같은 곡선을 그린다(`curveKeyframes`) |
| `graphID`, `keyframe_graph_list` | (없음) | 곡선 모양은 손잡이에 이미 들어 있다. 원문은 그대로 남는다 |

자르기가 있는 그림의 키프레임은 옮기지 않는다(`undrawn`: 자르기의 다시 맞춤이 매 시각의 배율과 회전에 따라 달라진다). 쓸 때: 키프레임 칸 묶음이 원문을 옮긴 값과 같으면 `common_keyframes`는 원문 그대로다. 다르면 그 속성의 목록만 새로 쓰고(같은 키프레임은 id와 칸을 이어받는다. 속도가 1이 아니어서 원본 시각이 1 µs 안에서 어긋나도 손대지 않은 키프레임은 원래 시각 그대로다), 다른 속성의 목록은 그대로 둔다. 가져올 때 읽지 못한 속성의 목록(범위 밖 값, 같은 µs의 두 키프레임)도 코어가 그 속성을 쓰지 않는 한 그대로 둔다. 두 배율 칸이 같으면 `KFTypeScaleX` 하나로 쓴다. 멈춤(`hold`) 곡선, 한 배율 칸만 있는 키프레임, 자르기가 있는 그림은 거절한다. 쓴 목록을 다시 읽어 같은 칸이 나오는지 확인하고, 아니면 거절한다.

코어의 나누기와 다듬기(`segment.split`, `segment.trim`)도 경계를 넘는 움직임을 경계에서 같은 값으로 자른다(행 12 전에는 경계 밖 키프레임을 버려 움직임이 바뀌었다).

글자 조각(행 42): 글자 조각은 `source_timerange`가 없어(`null`) `time_offset`이 곧 조각 시각이다(위의 원본 시각 식에서 원본이 없는 경우). 스티커 조각은 그림 조각과 같은 길로 간다. 키프레임은 영상과 같은 열과 같은 쓰기 규칙을 쓰고(`keyframe add`와 같은 명령이 글자 조각에 듣는다), 렌더는 x 키프레임 두 개를 단 글자 조각이 조각 시각의 선형 이동과 맞게 움직이는 것을 내보내기 프레임으로 확인했다. 글자 애니메이션은 항목의 `material_type`이 `sticker`다. `resource_id`가 `animations.json`에 없으면 `not-supported: animation motion <id>`로 남는다. 항목이 이미 가진 매핑 가능한 애니메이션은 읽고, 글자 조각의 애니메이션을 바꾸는 쓰기는 글자용 항목의 모양을 모르므로 거절한다.

### 조각 애니메이션 (영상, 사진, 글자, 스티커)

규칙은 `packages/core/capcut/animation.ts`, 옮기는 목록은 `packages/core/capcut/animations.json`이다.

| CapCut | 코어 | 규칙 |
|---|---|---|
| 조각이 가진 `material_animations` 항목의 `animations[]`, `type` `in`, `out`, `group` | `props.animation_in`, `animation_out`, `animation_combo` | `resource_id`가 `animations.json`에 있고 칸이 맞고, 그 `path`의 번들이 이 Mac의 CapCut 캐시에 있으면 그 줄의 코어 프리셋이다. 캐시에 있는지는 자원 분류기와 같은 함수(`cache-place.ts`의 `cachePlace`, 분류기에서는 `local-cache`일 때)로 본다. 번들이 캐시에 없으면 `not-supported: animation motion <resource_id> (<name>) (not in cache)`, 목록에 없으면 `not-supported: animation motion <resource_id> (<name>)`로 `undrawn`에 남기고 움직임 없이 그린다(항목은 그대로). `loop`(글자의 반복)는 코어 칸이 없다. `group`과 `in`/`out`이 함께면 `group`만 옮긴다 |
| `duration` | `props.animation_in_us` 등 | 그대로. `in`은 `[0, duration)`, `out`은 `[조각 길이 - duration, 조각 길이)`, `group`은 조각 전체에서 움직인다 |
| `start` | (계산) | `out`의 `start`는 조각 길이 - `duration`(CapCut은 1 µs 어긋나게 저장하기도 한다). 조각 길이가 바뀌면 쓸 때 다시 계산한다 |

움직임은 코어 프리셋으로 그린다. 페이드 인과 페이드 아웃은 `fade_linear`, 확대하며 나타나기와 확대하며 사라지기는 `zoom_linear`다. 블러 아웃처럼 흐림이 필요한 움직임은 그리지 않는다.

쓸 때: 가져올 때 그리지 않은 애니메이션(목록에 없거나 번들이 캐시에 없는 것)은 코어가 그 칸을 새로 정하지 않는 한 원문 그대로 둔다. 코어 칸이 원문을 옮긴 값과 같고 조각 길이가 그대로면 항목은 원문 그대로다. 길이가 바뀌면 그 애니메이션의 `duration`, `start`만 고친다. 코어가 칸을 지우면 그 애니메이션을 목록에서 뺀다. 초안에 없던 애니메이션은 `animations.json`에 CapCut 이름이 있고 그 번들이 이 Mac의 CapCut 캐시에 있을 때만 새로 만든다(`path`는 캐시의 번들 폴더). 아니면 이유와 함께 거절한다. 여럿이 같은 애니메이션 항목을 가리키는데 한 조각만 바뀌면 거절한다. 글자 조각도 같은 규칙이다(#1441): 새 움직임은 CapCut 9.8.0이 저장한 글자 움직임 모양(`material_type` `sticker`, `panel` 빈 글자)으로 쓰고, 가져오기는 영상과 같은 표로 코어 칸에 읽는다. 글자에 쓰는 움직임은 페이드 인과 다음 여섯이다(id는 `animations.json`, #1455): 타자기(`type_on`, 글자마다 나타나는 움직임을 조각 전체의 불투명도 0.15 구간 올리기로 줄인 근사), 밀기 U(`rise`), 밀기 D(`drop`), 밀기 L(`from_right`), 밀기 R(`from_left`), 팝 인(`pop`, 근사). 분석의 `slide`는 방향이 없어 `rise`(밀기 U)로 쓴다. 같은 번들을 글자에 붙인 초안을 CapCut 앱이 여는지는 아직 확인하지 않았다(goal reference-remake 행 9).

### 전환

`materials.transitions` 항목(앞 조각의 `extra_material_refs`)은 그림 칸으로 옮기지 않는다. 2026-11-20 CapCut 9.8.0이 직접 저장한 `fishcut-test-probe-transition`에서 항목의 모양과 첫 조각 연결을 확인했다. 확인한 표본은 `is_overlap: true`, `duration: 1000000`이고 이 Mac의 캐시 번들을 가리킨다. 코어에 전환 그리기가 아직 없고 겹치지 않는 전환 표본과 공식 내보내기가 없어 시간 규칙을 확정하지 못했다. 항목은 원문 그대로 남고 가져오기 보고서 `undrawn`에 `not-supported: transition <resource_id> (<name>) (no core transition yet)`로 남는다. `capcut transition set`은 대상이나 `--donor` 초안의 유효한 항목을 앞 조각의 `capcut.owned_entries`에 복사하거나 `--off`로 제거해 CapCut이 다시 열 수 있게 한다. 이 명령은 전환을 Fishcut에서 그리지 않는다.

### 색 조정과 마스크 (영상, 사진)

그림 조각이 가진 항목 중 조정, 마스크, 크로마 키와 혼합 모드를 코어 칸으로 옮긴다(`packages/core/capcut/look.ts`, 렌더 묶음 5, #1307, #1309). 필터와 LUT는 아래 "필터와 LUT"대로 옮긴다. 영상 효과는 아직 옮기지 않는다.

| CapCut | 코어 | 규칙 |
|---|---|---|
| 조각이 가진 `materials.effects` 항목의 `type`이 `brightness`, `contrast`, `saturation`, `highlight`, `shadow`, `black`, `sharpen`, `clear`, `temperature`인 것, `value` | `props.brightness`, `contrast`, `saturation`, `highlights`, `shadows`, `blacks`, `sharpen`, `clarity`, `temperature` | 「골든 전 가설」 UI 슬라이더를 -1..1(선명도는 0..1)로 적은 값이고 코어 조정과 범위, 0 지점이 같아 그대로. 0이면 칸 없음. `segment.enable_adjust`가 거짓이면 읽지 않는다. 같은 `type`이 둘이면 뒤의 것. 위 목록 밖의 `type`(예: 비네트)은 값이 0이 아니면 `undrawn`에 이름만 남기고 항목은 그대로 둔다 |
| 조각이 가진 `common_mask` 항목의 `resource_type` | `props.mask` | `rectangle`은 표본에서 확인(`rect`도 받는다). `circle`, `linear`/`line`(분할), `mirror`(띠), `heart`, `star`는 CapCut 이름을 따른 것으로 표본이 없다(「골든 전 가설」). 그 밖(브러시, 글자 등)은 `undrawn`에 이름만 남긴다 |
| `config.width`, `config.height` | `props.mask_width`, `mask_height` | 둘 다 그림의 폭과 높이에 대한 비율이라 그대로 |
| `config.centerX`, `config.centerY` | `props.mask_x`, `mask_y` | 그림 가운데 기준 그림 폭과 높이의 비율(가장자리가 0.5). 코어는 가장자리가 1이라 x는 2배, CapCut y는 위가 +, 코어 y는 아래가 +라서 `mask_y = -2 * centerY`. 표본의 값이 모두 0이라 방향과 배율은 골든 전 가설 |
| `config.rotation`, `feather`, `roundCorner`, `invert` | `props.mask_rotation`, `mask_feather`, `mask_round`, `mask_invert` | 그대로(feather, roundCorner는 0..1로 자른다). `expansion`이 0이 아니면 `undrawn`에 이름을 남긴다 |

`materials.chromas`는 `color`(`#RRGGBB` 또는 `#RRGGBBAA`), `intensity_value`, `edge_smooth_value`를 코어 `chroma_color`, `chroma_strength`, `chroma_edge`로 옮긴다. `shadow_value`, `spill_value`, `should_transfer_color`, `version` 같은 CapCut 전용 칸은 원문을 보존한다. 코어는 색을 바꾸면 불투명 RGBA로 쓰고, 강도와 경계값은 0..1로 쓴다. `green_screens`는 이 경로에 섞지 않고 not-supported로 남긴다.

쓸 때: 있는 `chromas` 항목은 매핑된 세 칸만 고치며, 없는 항목은 `type: chroma`, `version: current`와 기본 `shadow_value: 0`, `spill_value: 0`을 포함해 만든다. `chroma set --off`는 조각의 참조와 항목을 함께 뺀다. 색이 없는 항목은 읽지 않고 자원 분류도 not-supported로 기록한다. 9.8.0 앱 내보내기와의 프레임 대조는 AC-2 골든이 생긴 뒤에 확정한다.

`materials.effects`의 `type: mix_mode` 항목은 조각의 `extra_material_refs`로 연결한다. `resource_id` 또는 `effect_id`가 `look.ts`의 CapCut 혼합 자원 목록과 일치하면 `props.blend`로 옮긴다. 현재 목록은 `screen`, `darken`, `lighten`, `overlay`, `hard-light`, `soft-light`, `color-dodge`, `multiply`, `color-burn`이다. 항목의 다른 칸은 보존하고, 모드를 바꿀 때 이름과 두 자원 ID만 해당 목록의 값으로 바꾼다. 목록에 없는 자원은 원문을 보존하며 `undrawn`과 자원 분류에서 `not-supported`로 기록한다.

쓸 때: 기존 `mix_mode` 항목은 위 세 칸만 고치고, 없으면 CapCut 기본 메타데이터를 포함한 새 항목을 `materials.effects`에 만든다. `blend set --off`와 `--mode normal`은 조각 참조와 항목을 함께 뺀다. 코어가 지원하는 나머지 Canvas 혼합 모드는 현재 CapCut 자원 목록이 없어 CLI에서 거절한다. 9.8.0 앱 내보내기와의 프레임 대조는 AC-2 골든이 생긴 뒤에 확정한다.

쓸 때: 조정 칸이 원문을 옮긴 값과 같으면 항목은 원문 그대로다. 다르면 그 `type`의 항목 `value`만 고치고, 항목이 없으면 CapCut 9.8이 쓰는 칸 묶음으로 새 항목을 만든다(`newAdjustEntry`, 조정 엔진의 `effect_id`를 쓰고 캐시 경로는 비운다. CapCut이 이 항목을 여는지는 확인하지 못했다). 값을 0으로 되돌리면 항목은 `value: 0`으로 남긴다. 마스크는 항목의 `config`만 고치고(`aspectRatio` 같은 칸은 그대로), 마스크를 끄면 항목을 조각의 목록에서 뺀다. 모양을 바꾸거나 마스크가 없는 조각에 새로 만드는 것은 거절한다(모양 자원이 CapCut 캐시에 있어 항목만으로 바꿀 수 없다).

### 필터와 LUT (영상, 사진)

조각이 가진 `materials.effects` 항목 중 `type`이 `lut` 또는 `filter`인 첫 항목을 코어의 색 룩업 칸 하나로 옮긴다(`look.ts`, `compositor/lut.ts`, 렌더 묶음 5, #1307). 표 파일은 사용자 Mac의 CapCut 캐시에 있고, 문서에는 위치만 둔다. 파일은 저장소에 복사하지 않고 그리는 때에 그 Mac에서 찾는다(`capcut/lut-files.ts`).

| CapCut | 코어 | 규칙 |
|---|---|---|
| `lut` 항목의 `path`(`<파일>.cube;<번들>`의 앞 조각), `filter` 항목의 `path`(캐시 폴더) | `props.lut` | CapCut "User Data" 폴더 아래 상대 경로(`Resources/Lut/<이름>/<이름>.cube`, `Cache/effect/<id>/<해시>`). "User Data" 밖(앱 기본 번들)이면 읽지 않고 `undrawn`에 남긴다. `..`가 있으면 읽지 않는다 |
| 항목의 `value` | `props.lut_intensity` | 0..1, 1이면 칸 없음. 그림은 `mix(원본, 표, 값)`으로 섞는다 |
| 항목이 둘 이상 | 첫 항목만 | 나머지는 `undrawn`에 개수를 남긴다 |

그릴 때 표 파일을 찾는 규칙(`resolveLutFile`): 경로가 `.cube`, `.png`, `.vf` 파일이면 그 파일, 폴더면 아래 순서로 처음 있는 것이다.

1. `filter/filter.png`: 512 x 512 룩업 그림. 64 x 64 타일 8 x 8, 타일 안에서 빨강은 x, 초록은 y(아래로), 파랑은 타일 번호(가로줄 순서).
2. `AmazingFeature/texture/filter.cube.vf`: "VF_V" 머리 4바이트, little-endian uint16 크기 셋, float32 RGB. 빨강이 가장 빨리 돈다. 표본 위치를 GPU 3D 텍스처처럼 `v * 크기 - 0.5`로 잡는다(`edge: center`).
3. `AmazingFeature/resource/images/lut*.png`: 같은 512 x 512 룩업 그림(Lumi 그래프 필터의 모양 그림).
4. `AmazingFeature/effects/LumiLvFilter/image/filter.png`.

`.cube`는 `LUT_3D_SIZE`와 빨강이 가장 빨리 도는 순서(1D와 0..1 밖의 도메인은 거절/환산), 끝점 맞춤(`edge: corner`)이다. 모든 표는 삼선형으로 섞고(사면체 아님), 조정보다 먼저 적용한다(CapCut의 순서는 골든 전 가설). 표를 찾지 못하거나 읽지 못하면(깨진 `.cube`, 512x512가 아닌 그림, 크기가 맞지 않는 `.vf`) 그 조각은 필터 없이 그리고 내보내기 결과와 기록(`exports.jsonl`)의 `missing_luts`에 경로가 남는다. 미리보기도 같은 정책이고(`loadLut`) 읽지 못한 경로를 캔버스 `data-missing-luts`에 남긴다. 파일 종류는 이름이 아니라 앞 바이트로 판정한다(효과 폴더 경로는 확장자가 없다).

Lumi 그래프 필터는 룩업 그림 말고도 다른 색 처리를 함께 쓸 수 있다. 그림 하나만 그리므로 근사다.

쓸 때: 항목의 `value`만 고친다. 필터를 끄면 항목을 조각의 목록에서 뺀다. 다른 표로 바꾸는 것과 필터가 없는 조각에 새로 만드는 것은 거절한다(표 자원이 CapCut 캐시에 있다).

### 색상별 조정 (HSL)

조각의 `hsl` 항목 하나는 색 띠 하나다: `hsl_color_type`과 `hue`, `saturation`, `lightness`(-100..100)다. 코어 값은 `hsl_color`(`red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, `magenta`)와 `hsl_hue`, `hsl_saturation`, `hsl_lightness`(-1..1)이고 `segment.enable_hsl`이 꺼져 있으면 읽지 않는다. 쓸 때는 있는 항목만 고치고(`adjust hsl`), 꺼진 `enable_hsl`은 켠다. 항목이 없는 조각에 새로 만드는 것은 거절한다.

여덟 색 띠마다 색상 범위, 슬라이더 배율, 채도와 밝기 곡선을 둔다(`packages/core/compositor/hsl.ts`). 골든 전 가설(AC-2): (1) 이 단계가 다른 조정 사이에서 놓이는 자리(LUT 바로 뒤, 색온도 앞), (2) `hsl_color_type` 2부터 8이 위 색 띠 순서(빨강부터 자홍)와 같다는 것이다. `color_curves`와 기본/로그 색 휠을 공개된 CapCut 초안 모양과 연결했고, `hsl_curves`는 아직 매핑하지 않는다.

### 곡선과 색 휠

`materials.color_curves`의 `luma`, `red`, `green`, `blue` 배열은 각 점의 `anchor`, `left_control`, `right_control`을 가진다. 조각은 `extra_material_refs`로 항목을 가리키고 `enable_color_curves`가 켜져 있을 때 곡선을 그린다. 코어는 각 채널을 앵커와 두 손잡이의 베지어 사슬 문자열로 보관한다. `hsl_curves`는 별도 엔진이 없어 아직 읽지 않는다.

`materials.primary_color_wheels`와 `materials.log_color_wheels`는 각각 `lift`, `gamma`, `gain`, `offset` 또는 `shadow`, `midtone`, `highlight`, `offset` 그룹 안에 `red`, `green`, `blue`, `luma`, `saturation` 값을 둔다. 조각은 `extra_material_refs`로 두 항목을 가리키고 `enable_color_wheels`가 켜져 있을 때 그린다. 로그 항목의 `log_range_down`, `log_range_up`은 0..1로 옮기며, 없으면 0.333과 0.55를 쓴다.

- 곡선: `curve_y`, `curve_r`, `curve_g`, `curve_b`. 값은 `x,y` 쌍을 공백으로 이은 베지어 사슬(앵커, 손잡이, 손잡이, 앵커 ...)이고 3n+1쌍, 0..1이다. 합성기는 빨강, 초록, 파랑을 각자 곡선으로 옮긴 뒤 밝기 곡선이 요구하는 밝기 변화를 더한다.
- 기본 휠: `wheel_{lift,gamma,gain}_{y,r,g,b,s}`, `wheel_offset_{r,g,b,s}`(-1..1 슬라이더). 슬라이더 값을 바꾸는 식, 채널별 휠 곡선, 밝기 유지와 채도 단계는 `packages/core/compositor/wheels.ts`에 있다.
- 로그 휠: `log_{shadow,midtone,highlight,offset}_{r,g,b,s}`(-1..1), `log_range_down`, `log_range_up`(0..1, 기본 0.333과 0.55). 구간 사이는 효과의 3차식 이음이다.
- 명령: `segment.set_curves`, `segment.set_wheels`.
- HSL 곡선(`hsl_curves`)은 캐시에 따로 효과가 없어 만들지 않았다.

골든 전 가설(AC-2): 단계 순서(LUT, HSL 다음에 곡선, 기본 휠, 로그 휠, 그다음 기존 조정), 한 조각에 두 휠이 함께 있을 때의 순서, 곡선 표의 표본 간격(1024점 선형 보간), 강도와 LumaMix는 1로 고정한다.

### 스마트 모션, 개체 고정, 모션 트래킹 (가설)

골든이 없어 아래 규칙은 모두 골든 전 가설(AC-2)이다. 코드는 `packages/core/capcut/motion-data.ts`, 시험은 `motion-data.test.ts`다.

- 스마트 모션(`materials.videos.smart_motion`)과 개체 고정(`object_locked`)은 구워진 움직임을 `keyframes[]`로 초안에 가진다. 항목은 `{time_offset, position:{x,y}, scale:{x,y}, rotation}`이다. `smart_motion`은 `motion_enable`, `object_locked`는 `locked_enable`이 true일 때만 쓴다. `cache_path`, `beats_path`의 분석 파일은 그리는 데 필요 없다.
    - 시간: `time_offset`은 원본 시간이다(`common_keyframes`와 같은 규칙, 조각 시간 = (time_offset - 원본 시작) / 속도). 증거: 첫 키프레임이 조각의 원본 시작 0.017초 뒤에 있고 마지막이 원본 범위 끝에 닿는다.
    - 값: 조각 자신의 변환 위에 얹는다. 위치는 `clip.transform`에 더하고(같은 단위, 같은 y 위쪽) 크기는 `clip.scale`에 곱하고 회전(도)은 `clip.rotation`에 더한다. 증거: 값이 위치 0.01 근처, 크기 1.19에서 1.24, 회전 0도 근처로 "조금 키우고 살짝 흔드는" 모양이다.
    - 구간 밖: 첫 키프레임 전과 마지막 뒤에는 움직임이 없다. 키프레임 사이는 선형이다.
    - 조각 자신의 키프레임이 있으면 각 순간의 자기 값 위에 움직임을 얹는다. 스마트 모션과 개체 고정이 함께 있으면 차례로 얹는다.
- 모션 트래킹(`materials.video_trackings`, `enable_video_tracking`이 true이고 `trackers`가 있음)은 추적 상자를 `trackers[].data_path`의 폴더(`materials/videoTracking/<id>/data.json`, 일반 JSON)에 둔다. `data[]`는 프레임마다 `{left, right, top, bottom, angle, pts, status}`(영상의 왼쪽 위에서 0..1)이고 `baseline[]`은 대상을 고른 순간의 상자다.
    - 분류와 가져오기는 같은 추적 상자 판독을 사용한다. 초안 내부의 `data.json`에서 연결된 조각의 시간 범위에 쓸 상자가 있어야 일반 추적을 그린다. 여러 추적자 중 일부가 실패하면 쓸 수 있는 조각의 움직임을 그리고 제약을 보고한다. 비활성 추적의 파일은 읽지 않는다. `trackers`가 빈 목록인 켜진 항목은 따르는 조각이 없으므로 그릴 것도 보고할 것도 없다(CapCut 9.9.0이 스티커마다 쓴다, 「CapCut 9.9.0 (new_version 195)」). `materials.videos.surface_trackings`의 표면 추적은 그리지 않는다.
    - 따르는 조각은 `src_segment_id`, 추적되는 영상은 `target_segment_id`다. 증거: `pts`가 추적되는 영상 조각의 원본 시간에서 시작한다.
    - 시간: 상자의 시각을 추적되는 영상의 타임라인 시각으로 바꾼 뒤(조각 시작 + (pts - 원본 시작) / 속도) 따르는 조각의 시작을 뺀다.
    - 위치: 따르는 조각은 `baseline` 순간의 상자(가장 가까운 `data` 상자) 중심을 기준으로 상자 중심이 움직인 만큼 움직인다(`enable_relative_distance`가 true인 경우를 본다). 영상 안의 이동 0..1을 추적되는 영상이 화면에 보이는 크기(contain 맞춤과 조각 크기)로 곱해 반 캔버스 단위로 바꾸고 y는 위쪽이 양수다.
    - 크기와 회전: `enable_scale`이 true이면 기준 상자 너비 대비 현재 너비를 곱한다. 상자 `angle`(도)의 변화는 회전에 더한다.
    - 따르는 조각의 움직임은 영상, 사진, 글자와 그릴 수 있는 정지 이미지·Unicode 스티커의 키프레임에 반영한다. 움직이는 스티커 번들과 음성에는 적용하지 않는다. 추적되는 영상의 회전과 뒤집기는 이동 계산에 반영하지 않는다.
- 쓸 때: 이 움직임이 얹힌 조각의 키프레임 열을 사용자가 바꾸면 쓰지 않고 거절한다(원인에 `smart motion, object lock or motion tracking`). 바꾸지 않으면 초안은 그대로다(AC-1 changed 0).

### 독립 영상 효과 트랙

CapCut 9.8.0 국제판의 평문 타임라인(`new_version: 193.0.0`)에서 `effect` 트랙의 조각이 `material_id`로 `materials.video_effects[].id` 하나를 가리킨다. 시작과 길이는 조각의 `target_timerange`에 마이크로초로 들어간다. 이 모양에서 `source_timerange`와 `clip`은 `null`, `extra_material_refs`는 빈 목록이다. 효과 항목은 `type: video_effect`, `apply_target_type: 2`, `value: 1`을 갖는다.

`effect add`는 대상 초안이나 `--donor` 초안에서 이 연결을 읽고, 저장된 자원 ID와 경로가 이 Mac의 `Cache/effect/<id>/<번들>`을 가리키는지 확인한다. `config.json`이 가리키는 파일과 `extra.json`의 조정 값 이름 및 기본값도 확인한다. 새 조각과 효과 항목에는 각각 새 ID를 부여한다. 앱에서 기본값을 바꾼 효과, 연결된 마스크나 키프레임, `Cache/artistEffect` 번들은 이 명령으로 추가할 수 없다. Fishcut은 효과를 초안에 보존하며, 내보내기 결과의 `not_drawn`에 해당 효과를 기록한다.

### 표본 대기 (명령은 있고 초안 쓰기는 거절)

표본 대기에는 `hsl_curves`만 남아 있다. 색 휠의 식과 두 휠의 정확한 적용 순서는 골든 전 가설이다.

### 곡선 속도와 거꾸로 재생 (#1404)

국제판 CapCut 9.8.0의 합성 초안에서 다음 대응을 확인했다.

- 곡선의 `x`는 조각이 읽는 원본 구간의 비율이다. 원본 3초인 몽타주 표본에서 구간별 계산으로 평균 속도 `1.4534250659`를 얻었다. CapCut은 `1.4534249930`와 62프레임을 저장했다. 타임라인의 곡선 점 사이에 cubic smoothstep을 적용한 검산에서 미리보기 원본 프레임 번호가 8개 중 8개 일치했다. 이 표본만으로 구분하기 어려운 보간 차이는 골든에서 확인한다.
- 사용자 지정 표본에는 원본 2초, 속도 `1, 1, 4.6875, 1, 1`, 평균 속도 `1.4796747789`, 타임라인 길이 `1366666µs`가 저장됐다. CLI 점 입력은 `0:속도,...,1:속도`다. 기존 곡선의 메타데이터를 보존하고, 새 곡선에는 관찰한 사용자 지정 모양을 쓴다. 길이는 캔버스의 가장 가까운 프레임으로 맞춘다. `--off`는 곡선을 지우고 현재 길이의 일정 속도로 바꾼다.
- 거꾸로 재생 표본은 원본과 역방향 영상이 모두 1920×1080 / 300프레임이다. 역방향 파일의 프레임 `0, 150, 194, 195, 239, 299`를 각각 원본의 `299, 149, 105, 104, 60, 0`과 맞춰 SSIM `0.993462~0.999024`를 측정했다. 두 조각의 원본 구간은 역방향 파일의 5초와 6.466666초에서 시작한다. 같은 원본에 CLI로 역방향 파일을 새로 만들고 번호가 같은 300프레임을 비교한 SSIM은 0.997756이다.
- 거꾸로 재생 편집은 소리와 알파가 없는 1배속 영상을 다룬다. 8비트 SDR 원본 전체를 고정 ffmpeg로 거꾸로 만들거나 기존 역방향 복사본을 쓴다. 같은 크기 / 프레임 속도 / 프레임 수를 갖는 H.264 MP4를 초안에 두고 경로를 `reverse_path`에 쓰며 범위를 `[파일 길이 - 원래 끝, 파일 길이 - 원래 시작]`으로 바꾼다.

### 표본 대기: 새 복합 조각 (행 45, #1309)

`compound make`는 입력을 검사한 뒤 쓰기를 거절한다(`needs_mapping`). 좌우 균형은 코덱 계약과 CLI 왕복 시험으로 `audio_panning` JSON(`enable_panning`, `panning_value`)을 코어 `pan`으로 매핑한다. UI 표본과 골든은 별도 렌더 증거다.

| 기능 | 이름을 아는 필드 | 표본에서 본 값 | 모양을 정할 표본 |
|---|---|---|---|
새 복합 조각(`compound make`, 복합 조각을 가르거나 복사한 것)은 쓰지 못한다. 본 표본이 쓰기 틀(9.8.0, new_version 193)보다 옛 버전(169, 191)이라서다. 모양과 읽는 규칙은 아래 "복합 조각" 절이다.

### 복합 조각 (#1368)

규칙은 `packages/core/capcut/to-document.ts`(읽기)와 `from-document.ts`(쓰기), 판정 문구는 `unmapped.ts`다. 코어 표현(중첩 타임라인)은 `packages/core/document/README.md`의 "복합 조각"이다.

아래 A와 B는 버전이 다른 두 모양이다.

| 모양 | CapCut new_version (앱) | `drafts` 항목이 있는 파일 |
|---|---|---|
| A | 169.0.0 (8.6.0) | 본 타임라인(`draft_info.json`과 `Timelines/<id>/draft_info.json`, 같은 사본), `subdraft/<id>/draft_content.json`(감싼 초안) |
| B | 191.0.0 (9.7.1) | `subdraft/<id>/draft_content.json`(본 타임라인에는 없음) |

9.8.0(new_version 193)의 모양은 아직 확인하지 못했다.

바깥 조각과 그 항목:

| CapCut | 코어 | 규칙 |
|---|---|---|
| 메인 영상 트랙(`flag` 0)의 조각 | 종류 `compound`의 조각 | 위치, 배율, 회전, 뒤집기, 불투명도(키프레임 포함), 일정 속도와 음높이 유지, 원본 범위, 음량(키프레임 없음), 애니메이션은 영상 조각과 같은 규칙(위 "조각", "그림 조각의 배치")으로 읽고 쓴다. 이 밖의 칸은 복합 조각에 없다(아래 판정) |
| 조각의 `material_id`가 가리키는 `videos` 항목: `type: video`, `path` 빈 값, `extra_type_option: 2`, `material_name`(복합 조각 이름), `duration`(안쪽 길이), `width`, `height`(안쪽 캔버스), `has_audio` | 종류 `compound`의 에셋 `props.duration_us`, `width`, `height`, `has_audio` | 파일이 없는 그림 항목이다. 분류기는 아래 판정을 따른다(그리면 `rendered`, 아니면 그 이유로 `not-supported`) |
| 조각의 `extra_material_refs` 첫 칸이 가리키는 `drafts` 항목: `id`, `type: combination`, `name`, `category_id`, `category_name`, `formula_id`, `combination_id`(안쪽 초안 id와 다른 값), `combination_type: "none"`, `aimusic_mv_template_info: null`, `precompile_combination: false` | 바깥 조각 `capcut.owned_entries` | 원문 그대로 왕복한다 |
| `drafts[].draft`: 완전한 초안(최상위 키 35개(A), 36개(B), `materials` 목록 54개) | 에셋 `timeline.tracks` | 같은 읽기(`readTimeline`)를 한 번 더 부른다. 안쪽 에셋은 문서의 `assets`에 함께 들어간다. 안쪽 초안 안의 복합 조각도 같은 규칙(깊이 8까지) |
| `drafts[].draft_file_path`, `draft_cover_path`, `draft_config_path` | (없음) | `subdraft/<안쪽 초안 id>/`의 `draft_content.json`, `draft_cover.jpg`, `sub_draft_config.json`. 안쪽은 항목의 `draft`에서 읽고 이 파일들은 그대로 둔다 |
| 나머지 `extra_material_refs`: `speeds`, `placeholder_infos`, `canvases`, `sound_channel_mappings`, `material_colors`, `vocal_separations`, (`loudnesses`) | 영상 조각과 같다 | 영상 조각과 같다. 아래 판정이 이 항목들로 그릴 수 있는지 본다 |

`subdraft/<id>/draft_content.json`(감싼 초안)은 캔버스 0x0, 영상 트랙 하나에 그 복합 조각 하나와 자기 `drafts` 항목을 가진 초안이고, 경로는 `##_subdraft_placeholder_<uuid>_##/...` 꼴이다. `sub_draft_config.json`의 키는 `cover_height`, `cover_path`, `cover_width`, `create_time`, `draft_json_file`, `id`, `import_time_ms`, `is_from_multi_timeline`, `is_from_sub_draft`, `name`, `project_id`, `rough_cut_duration`, `rough_cut_start`, `source`, `type`(`video`)이다. 둘 다 Fishcut이 읽지 않고 고치지 않는다.

버전별로 본 필드:

| 필드 | 169 (A) | 191 (B) | 193 (9.8.0) |
|---|---|---|---|
| 위 바깥 조각, `videos`, `drafts` 항목의 키 | 있음 | 있음 | 확인 못 함 |
| 본 타임라인의 `drafts` 항목 | 있음 | 없음(감싼 초안에만) | 확인 못 함 |
| 바깥 조각 `clip.rotation3d: []` | 없음 | 있음 | 확인 못 함 |
| `videos` 항목 `is_video_copilot_aigc_content`, `pre_applied_vip_materials` | 없음 | 있음 | 확인 못 함 |
| `loudnesses` 참조 | 본 타임라인에 있고 감싼 초안에 없음 | 없음 | 확인 못 함 |

판정: 복합 조각을 그릴지는 `unmapped.ts`의 `compoundVerdict` 하나가 정한다. 분류기(`resources.ts`), 가져오기(`to-document.ts`), 쓰기(`from-document.ts`)가 모두 `compoundVerdicts`로 이 함수를 불러서 판정이 갈리지 않는다(`compound.test.ts`의 "one verdict"). 그리지 못하면 조각은 종류 `capcut`, 분류기는 그림 항목, `drafts` 항목, `draft_file_path`를 같은 이유로 `not-supported`로 센다.

- `COMPOUND_NOT_READ`: `drafts` 항목이 `type: combination`이 아니거나 `draft`가 없음, 그림 항목의 크기나 길이가 없거나 양수가 아님, 바깥 조각의 원본 범위가 비었거나 안쪽 길이를 한 프레임 넘게 벗어남, 깊이 8 초과, 안쪽 초안이 가져오기가 읽을 수 없는 모양(id, 캔버스, `materials`, 트랙과 조각의 id와 시간), 안쪽 초안이 자기나 바깥, 앞선 복합 조각의 id를 되풀이함.
- `COMPOUND_LOOK_NOT_DRAWN`: 거꾸로 재생, 자르기, 배경 채우기, 색 조정과 마스크, 음량 페이드, 음량 맞춤(켜진 `loudnesses`)처럼 planner가 안쪽 타임라인 전체에 그림과 소리 모두 똑같이 걸지 못하는 것. 판정은 가져오기가 쓰는 같은 읽기 함수(`pictureProps`, `lookProps`, `readAudioFields`)로 코어 칸을 만들어 보고, 복합 조각 종류에 없는 칸이 있으면 그 칸 이름을 이유에 붙인다. 측정한 소리 크기(`loudness_source_lufs`)는 목표가 없으면 아무 일도 하지 않으므로 받는다.
- 판정이 미리 보지 못한 안쪽 읽기 실패(검사를 통과했는데 읽기가 던지는 경우)는 가져오기만 `COMPOUND_NOT_READ`로 내린다. 지금 알려진 경우는 없다.

쓸 때: 바깥 조각의 칸은 영상 조각과 같은 규칙으로 쓰고, `drafts` 항목과 `subdraft/` 파일은 원문 그대로 둔다. 안쪽 타임라인과 안쪽만 쓰는 에셋은 명령이 고치지 못한다(명령 실행기가 `conflict`로 거절한다. 고쳐도 쓸 때 잃기 때문이다). 원문에 없던 복합 조각(가르기, 복사, `compound make`)은 거절하고(`COMPOUND_UNMAPPED`), 원문 조각도 판정을 다시 물어 그리지 못한다고 나오면 그 이유로 거절한다.

### 그리는 순서

CapCut은 조각마다 `render_index`가 작은 것부터 그리고, 코어는 트랙의 `layer` 순서로 그린다. 가져올 때 visual 트랙의 `layer`는 같은 시각에 화면에 있는 조각 쌍의 `render_index` 순서를 모두 지키는 트랙 순서다(위상 정렬, 같으면 트랙 목록 순서). 한 트랙 순서로 지킬 수 없는 쌍은 가져오기 보고서의 `layerConflicts`로 센다. 쓸 때 코어 `layer`가 쓴 초안에서 같은 규칙으로 나오는 값과 다르면(`track order`가 그렇게 바꾼다, 기능 `overlay-order`) 그 초안의 영상 트랙을 `layer` 순서로 `tracks[]`에 다시 놓고, 조각의 `render_index`를 트랙의 순번(주 트랙 0, 다음 1, 2 ...)으로, `track_render_index`를 목록 위치로 고쳐 쓴다. 주 트랙(첫 영상 트랙, `flag` 0)은 자리를 옮기지 않으므로 그 `layer`를 가장 낮게 두지 않은 문서와 영상이 아닌 트랙(글자, 스티커, 필터)의 `layer` 변경은 `fishcut` 파일에만 남고 CapCut 초안에는 닿지 않는다. 순서가 초안과 같으면 아무것도 고치지 않는다(바이트 그대로).

### 종류

| 에셋 목록 (`type`) | 조건 | 코어 종류 |
|---|---|---|
| `videos` (`video`) | 파일이 이 Mac에 있고 `duration`, `width`, `height`가 양의 정수 | `video` |
| `videos` (`photo`) | 파일이 있고 `width`, `height`가 양의 정수 | `image`. 아래의 PNG 색 처리 규칙을 적용한다 |
| `audios` | 파일이 있고 `duration`이 양의 정수 | `audio` |
| `texts` | `content`(글 안의 JSON)의 `text`를 읽을 수 있음 | `text` |
| `stickers` | `path`가 이 Mac의 정지 이미지 파일(PNG, JPEG, WebP, 크기를 읽을 수 있음)이고 `unicode`가 비고 `sequence_type`이 거짓 | `image` (크기는 파일에서) |

위 미디어 에셋(`videos`, `audios`, 정지 `stickers`)의 파일이 이 Mac의 CapCut 캐시 루트(`cacheRoots`: `User Data`와 그 컨테이너 쪽 철자, 앱의 `Contents`, 앱 글꼴 폴더) 밑에 적힌 경로 그대로 있으면, 가져오기는 에셋에 출처 `provenance {provider: "capcut.cache", recipe_hash: <파일 sha256>}`를 붙인다(`cache-place.ts`의 `inCapcutCache`, `CAPCUT_CACHE_PROVIDER`, #1484). 경로에 `/User Data/`나 `.app/Contents/`가 들어 있기만 하고 루트 밖이면 사람의 미디어로 보고 표시하지 않는다(초안은 믿지 않는 입력이다). `capcut import`는 그 파일의 실제 경로도 루트의 실제 경로 밑이면 복사하지 않고 `media/capcut-cache/`에 링크로 걸고(캐시 안의 링크가 밖을 가리키면 검사한 사본을 둔다. 표시는 남는다), 프로젝트 묶음은 그 에셋을 뺀다(`packages/core/project/bundle-rules.json`의 `capcut-cache`). 쓰기는 이 출처를 `fishcut.json`에 남기지 않는다(다시 가져오면 같은 규칙으로 다시 붙는다).
| `effects`(`type`이 `filter`, `lut`) 중 조각의 `material_id`가 곧바로 가리키는 것(필터 트랙의 조각) | | `adjustment`(조정 레이어: 조각의 `lut`, `lut_intensity`는 항목의 `path`와 `value`, 합성기가 그 아래에 그려진 화면 전체에 입힌다. 쓸 때 `lut_intensity`는 항목의 `value`로 돌아간다) |
| `videos` 중 조각의 `extra_material_refs`에 `drafts` 항목이 있는 것(표본은 `extra_type_option: 2`, `path` 빈 값) | `compoundVerdict`가 그린다고 판정함(위 "복합 조각"의 판정) | `compound`(안쪽 타임라인은 에셋 `timeline`) |
| 그 밖의 모든 목록 (`effects`, 움직이는 스티커 ...) | | `capcut` |

위 조건을 못 채우거나, 코어 검사(`validateDocument`)가 그 조각이나 에셋을 거절하면(음량 범위, 원본 범위가 파일 길이를 넘음, 트랙에 맞지 않는 종류 ...) 조각과 에셋이 모두 종류 `capcut`이 된다. 위치와 시간만 코어 칸이고 나머지는 `capcut` 칸이며, 아무것도 그리지 않는다.

## 에셋

CapCut 9.8.0이 내보낸 사진 중 BT.709 SDR을 명시한 불투명 8비트 RGB PNG는 원본 RGB 코드값에 가깝게 표시됐다. Fishcut은 이 초안의 사진을 미리보기와 내보내기에서 같은 방식으로 읽는다. PNG에 `cICP` 값 `1/1/0/1`(BT.709 원색과 전달 함수, RGB, 전체 범위)이 있고 별도 ICC, sRGB, 투명도 표식이 없을 때 원래 코드값을 사용한다. 다른 색 프로필과 JPEG에는 브라우저의 기본 색 관리를 적용한다.

| CapCut | 코어 | 규칙 |
|---|---|---|
| 항목의 `id` | `id` | 그대로 |
| 항목이 든 목록 이름 | 에셋 `capcut.list` | 쓸 때 이 목록으로 돌려보낸다 |
| `videos`: `material_name`, `duration`, `width`, `height`, `has_audio` | `name`, `props.duration_us`, `props.width`, `props.height`, `props.has_audio` | 다르면 그 칸만 바꾼다 |
| (CapCut에 없음) 복사한 파일의 알파 | `props.has_alpha` | 가져올 때 복사한 파일을 ffprobe로 읽어(알파 픽셀 형식이나 WebM `alpha_mode`) 알파가 있을 때만 `true`. 초안에는 쓰지 않고 가져올 때마다 다시 정한다 |
| `audios`: `name`, `duration` | `name`, `props.duration_us` | |
| `texts`: `content` 안의 `text` | `props.text` | 다르면 `content` 문자열 안의 `text`만 바꾸고, 끝이 옛 글 길이(코드포인트)와 같던 서식 `range`의 끝을 새 길이로 맞춘다 |
| `path` | `source {root: "project", path, sha256}` | 파일 위치는 가져올 때 프로젝트 폴더로 복사해 만든다. 미디어 검사(`media-check.ts`, 확장자, 내용, 초안 폴더 밖 경로 거절)를 통과한 파일만 복사하고 못 통과하면 종류 `capcut`이다(`media/<sha256 앞 16자>-<이름>`). 쓸 때 `path`는 원문 그대로다(프로젝트 안 위치로 바꾸지 않는다) |
| 그 밖의 모든 칸 | 에셋 `capcut` 칸만 | |
| (CapCut에 없음) | `provenance`, `props`의 나머지 | Fishcut 고유 |

### 글자 에셋 (글자, 자막, 스티커)

규칙은 `packages/core/capcut/text.ts` 한 곳에 있고(`TEXT_RULES`가 잰 값을 한 블록에 모은다) 읽기와 쓰기가 같은 식을 쓴다. 조각의 위치, 배율, 회전, 불투명도는 위 "그림 조각의 배치"를 그대로 쓴다(글자도 자르기와 배경 채우기가 없는 그림처럼 놓는다).

| CapCut | 코어 | 규칙 |
|---|---|---|
| `content`의 `text`와 `styles[].range` | `props.text` | 위 에셋 표. 서로 다른 서식 범위가 여럿이면 첫 범위의 서식을 글 전체에 그리고 가져오기 보고서(`textNotes`)에 알린다 |
| 서식의 `size`(없으면 `font_size`) | `props.font_size` (px) | `em = size x 캔버스 폭 x 0.004934`. 잰 근거: 1080x1920에서 Pretendard-Black 5.24 px/단위(초안 두 개의 줄 셋이 0.5% 안에서 맞음), 1920x1080에서 SCDream6 9.63 px/단위(초안 둘). 캔버스 높이는 들어가지 않는다. 오차 1.9%와 1.5%. 골든 시험(`probe-text-size-*`)이 다시 맞춘다 |
| 서식의 `fill` 색, `text_color`, `text_alpha` x `global_alpha` | `props.color` | 색은 `#RRGGBB`, 불투명도는 `AA`로. 쓸 때 `text_alpha`는 원하는 불투명도를 `global_alpha`로 나눈 값이다(`global_alpha`가 0이거나 나눈 값이 1을 넘으면 거절) |
| `font_path`, `font_resource_id` | `props.font_family`, `props.font_weight` + 프로젝트의 `fonts/<Family>-<Style>.<ttf|otf>` | 글꼴 파일은 이 Mac의 CapCut 앱 번들, 컨테이너 `Library/Fonts`, 캐시(`font_resource_id`는 `Cache/effect/<id>/`)나 시스템 글꼴 폴더에서만 읽는다(`FISHCUT_CAPCUT_CACHE_ROOTS`로 바꿈). 평범한 sfnt 글꼴 파일이어야 하고 글자마다 글리프가 있어야 한다(없으면 CapCut처럼 대체하지 않고 글 전체를 기본 글꼴로). 가져올 때 프로젝트 `fonts/`로 복사한다(CapCut 캐시 글꼴은 그 사용자의 프로젝트에만 둔다). 글꼴 파일의 절대 경로는 에셋 `props.font_file`로도 옮긴다. 쓸 때 `font_file`이 다르면 `font_path`와 모든 서식 범위의 글꼴 경로를 그 파일로 바꾸고 `font_id`, `font_resource_id`, `font_name`을 비운다(`capcut text font`, #1370). `font_file`을 지우는 문서는 거절한다 |
| `alignment` 0, 1, 2 | `props.align` left, center, right | 세로쓰기(`typesetting` 1)는 그리지 않는다(알림) |
| `line_spacing` | `props.line_height` | 줄 간격 배수 = 글꼴의 기본 줄 높이(`hhea` 세 값의 합) + 1.22 x `line_spacing`(초안 하나에서 0.32가 1.58 em) |
| `letter_spacing` | `props.letter_spacing` | 그대로(em의 비율). 잰 값 없음, 「골든 전 가설」 |
| `line_max_width`, `fixed_width` | `props.max_width` = 1 | 캔버스 폭의 0.95를 넘는 줄이 줄바꿈 없이 그려진 초안이 있어 `line_max_width`를 폭의 비율로 쓰지 않는다. 글에 든 줄바꿈이 줄을 정한다. `fixed_width`는 그리지 않는다(알림) |
| `check_flag` 8 + 서식의 `strokes[0]` | `props.stroke_color`, `props.stroke_width` | 바깥 두께 = `border_width` x 1.19 em(10 px / 104.7 px em, 초안 하나). 코어는 가운데에 긋고 채움이 위에 있어 폭은 그 2배. 쓸 때 `strokes[0].width`와 항목의 `border_width`에 같은 값을 쓴다(CapCut에서 외곽선을 0.04로 바꾼 뒤 저장한 초안은 둘 다 0.04, `border_color`는 검은 외곽선에도 `""`, #1521) |
| `check_flag` 16 + `background_*` | `props.background`(+알파), `background_pad_x/y`, `background_radius` | 상자 여백 = `background_width/height` x 2.94 em(0.14 -> 0.41 em, 네 변이 같다, 초안 하나). 모서리 반경은 값 x 상자 높이(잰 값 없음, 「골든 전 가설」). 상자 이동 값은 그리지 않는다(알림) |
| `check_flag` 32 + `has_shadow` | `props.shadow_color`(+알파), `shadow_distance`, `shadow_blur`, `shadow_angle` | 각도는 그대로(-45가 오른쪽 아래), 거리 = 값 x 0.012 em, 흐림 = `shadow_smoothing` x 0.18 em(잰 값 없음, 「골든 전 가설」) |
| `italic_degree`, `underline` | `props.italic`, `props.underline` | 켜짐 여부만. 바꿀 때는 항목 칸과 서식 범위의 `italic`/`underline`을 함께 쓴다(범위에 켜져 있으면 끄는 것도 범위에 쓴다) |
| `check_flag` 64(발광), `bold_width`, 서식의 `bold`, `text_curve`, `text_loop_on_path`, `single_char_bg_enable` | (없음) | 그리지 않는다. 가져오기 보고서(`textNotes`)가 알린다 |
| `texts` 항목의 나머지(`words`, `recognize_*`, `caption_template_info`, `preset_*` ...) | 에셋 `capcut` 칸만 | 자막의 인식 결과와 단어 시각은 편집 데이터로 보관하고 그리지 않는다 |
| 스티커 항목 | 종류 `image` 에셋 | 파일이 있으면 그림처럼 그린다(위 "종류"). 정지 이미지 크기에 contain으로 맞춘다는 점은 표본이 없어 확인하지 못했다(「골든 전 가설」). `unicode`가 있는 이모지는 종류 `text`(글리프 하나, 크기는 캔버스 너비의 0.12 em으로 정했고 표본이 없어 측정하지 못했다, 「골든 전 가설」). 움직이는 스티커, 폴더 번들은 종류 `capcut` |

쓸 때: 코어 값이 원문을 옮긴 값과 같으면 `texts` 항목은 원문 그대로다. 다르면 바뀐 값만 CapCut 칸으로 되돌려 쓰고(크기는 항목과 모든 서식 범위, 색은 `text_color`와 서식 범위의 `fill`, 바깥선, 상자, 그림자는 `check_flag` 비트와 함께) 색과 불투명도는 따로 비교해 바뀐 쪽만 쓴다(불투명도만 바뀌면 `text_color`와 서식 범위의 `fill`은 그대로). 불투명도(`text_alpha`, `background_alpha`, `shadow_alpha`)는 코어 색의 알파 바이트를 그 바이트가 되는 가장 짧은 소수로 쓰고(0x80 -> 0.5, 0xE6 -> 0.9), 지금 값이 이미 그 바이트이면 그대로 둔다(#1370). 그림자의 거리, 흐림, 각도도 바뀐 것만 쓴다. 쓸 수 없는 칸(글꼴 가족과 두께, 줄바꿈 폭, 상자 모서리)을 바꾼 문서는 거절한다. 글꼴은 파일(`font_file`)로만 바꾼다. 글꼴 파일 확인(`FontLookup`)은 가져오기와 쓰기에 같은 것을 준다. 초안 프로젝트에서는 글꼴 이름이 글꼴 파일을 따라가므로 이름이 달라졌다는 이유로 거절하지 않는다(#2712, `packages/core/capcut/README.md`의 「초안 프로젝트의 글꼴」).

`capcut text|caption|sticker` 명령도 다른 편집과 같은 코어 명령이다(#1370). 새 글자, 자막, 스티커는 `segment.insert`에 씨앗을 가진 새 에셋이고 코덱이 CapCut 항목을 만든다(`packages/core/capcut/new-entries.ts`). 서식은 CapCut의 단위(크기 단위, 바깥선 폭 0.08, ...)로 입힌 항목(`text-edit.ts`의 `styledEntry`)을 코어 값으로 읽어 `text.set_style`로 보낸다. 새 글자 항목의 모양은 CapCut 9.7(`fishcut-test-bundle2-text`)과 9.8이 저장한 글자, 스티커 조각이고 값은 CapCut의 기본값이다. 새 항목의 쓰기 규칙(트랙 자리, `render_index`)은 `packages/core/capcut/README.md`의 「새 항목」이다.

자동 자막 작업(`captions.generate`)이 초안 프로젝트에 넣는 자막 조각도 같은 자막 씨앗(`subtitle`)이다(#1715, `packages/core/capcut/seed-for.ts`의 `draftSubtitleLook`). Fishcut 자막 프리셋(`letterbox.subtitle`)의 값은 쓰지 않고 CapCut 자막의 기본 모양(크기 6 단위, 흰 글자, 검은 상자, CapCut 기본 글꼴, 자리 y -0.73)을 쓴다. 에셋은 그 항목을 코어 값으로 읽은 값만 가지므로 쓰기가 거절할 칸이 없다. 프리셋의 `font_family`, `font_weight`, `max_width`를 CapCut 칸에 대응시키는 일은 남았다(#1535의 5번, 표본 초안이 필요하다). 그래서 프리셋 모양을 그대로 보내는 화면의 기본 자막 카드와 자막 파일 가져오기는 초안 프로젝트에서 아직 `draft_unsupported`다. 작업의 모양 바꾸기(`look`: 색, 크기, 외곽선, 자리, #1716)는 그 자막 항목에 코덱이 써서 다시 읽은 값으로 넣는다(`text_color`와 서식 범위의 채움, `font_size`와 서식 범위의 `size`, `border_width`와 `strokes`, 클립의 `transform`). `capcut caption generate`의 모양 옵션은 `caption add`, `caption style`과 같은 CapCut 단위다. 그 자막을 옮긴 이중 언어 자막(`captions.translate`)은 원래 자막의 모양 값만 복사하고 씨앗은 복사하지 않아 CapCut 글자 항목(`text`)으로 쓰인다(가짜 번역 공급자로 잼).

### 원본 파일이 이 Mac에 없는 영상

결정(2026-11-17, 행 5): 종류 `capcut`으로 가져온다(위치와 시간만 있고 그리지 않는다). 대안은 "없음" 상태의 자리 표시 에셋이었다. 버린 이유: 코어 `Locator`는 `sha256`을 요구하므로 가짜 해시를 넣어야 하고, 검사는 느슨해지며, 그림은 거짓이 된다(검은 화면이 영상처럼 보인다). 종류 `capcut`은 검사를 그대로 엄격하게 두고 그림에서 빠지며, 자원 분류(AC-3)는 같은 조각을 `user-media`, `present: false`로 이미 정직하게 센다. 파일이 이 Mac에 생기면 다시 가져오면 영상이 된다.

## 쓸 때의 id 규칙

- 초안에 있던 노드는 id가 그대로다. 코어가 만든 조각(나누기의 새 조각)은 새 대문자 UUID를 받고, 같은 프로젝트를 다시 쓰면 같은 UUID가 나온다.
- 나누면 두 조각이 같은 에셋과 같은 딸린 항목을 가리킨다. CapCut은 조각마다 에셋 하나와 딸린 항목을 두므로 쓸 때 새 조각은 에셋과 딸린 항목의 자기 사본(새 UUID, 원문 철자 그대로)을 갖고, 첫 조각(원래 주인)은 원래 항목을 지킨다. 가져온 초안에서 이미 여럿이 가리키던 에셋과 항목은 나누지 않는다.
- 지운 조각이 단독으로 갖던 항목과 에셋은 같이 사라진다. 여럿이 가리키거나 아무도 가리키지 않던 항목은 남는다.
- 새 조각의 JSON은 그 조각의 딸린 항목을 가졌던 원래 조각의 키 순서와 철자를 따른다.
- 붙여넣기(`segment.paste`)로 만든 조각은 나누기의 새 조각과 같다: 복사한 조각의 `capcut` 칸이 따라오고(편집기 클립보드도 싣는다), 쓸 때 새 UUID, 자기 에셋과 딸린 항목과 키프레임 사본을 받는다. 바쁜 자리에 붙여 코어가 새 트랙을 열면 그 트랙은 CapCut 트랙(`type`은 첫 조각의 에셋 목록에서, 사진 겹침은 `flag: 2`)으로 쓴다.
- 새 조각(복사본)은 원래 조각과 id를 하나도 나누지 않는다(`freshenIds`): 조각 안의 대문자 UUID `id`(`common_keyframes`와 그 `keyframe_list`)와 그 id를 가리키는 글자가 새 id로 바뀌고, `keyframe_refs`가 이름 붙인 초안 `keyframes` 항목은 자기 사본(새 id)을 목록 끝에 더한다. 복사하는 딸린 항목과 에셋 안의 UUID `id`(예: `material_animations`의 `animations`)도 같다. 글꼴, 효과 자원 같은 UUID가 아닌 id는 이 초안의 소유가 아니라 그대로 둔다. 초안 전체에서 한 id의 주인은 하나다(`draft-edit.test.ts`).

## Fishcut 고유 칸 (`fishcut.json`)

초안 폴더의 `fishcut.json`(키 정렬, 2칸 들여쓰기)에 둔다. 파일은 기본값과 다른 Fishcut 고유 값이 있을 때만 생기고, 없으면 쓰지 않으며 있던 파일도 지운다. 이 코드가 읽지 못하는 파일(판 1이 아님, 다른 `schema`, JSON이 아님)은 가져올 때 읽지 않고, 그 값이 사라지지 않도록 코덱이 쓰기를 거절한다(`DraftNamespaceUnknown`, #1477). `draft_info.json`에는 넣지 않는다.

| 칸 | 내용 |
|---|---|
| `document` | `id`(초안에서 정해진 것과 다를 때), `frame`, `style`, `slots`, `script`(줄과 `readings`, #2168), `notes`, `language`, `derived_from`, `assets`(CapCut 항목이 없는 에셋, 예: 레퍼런스) |
| `ids` | 코어 노드 id -> 쓴 CapCut id (노트의 닻과 교체 칸이 다시 가져올 때 새 id를 찾는다) |
| `tracks.<id>` | `muted`, `hidden`, `locked`, `layer`, `main`(`null`은 규칙이 정한 메인 표시를 뗀 것) |
| `segments.<id>` | `props`(CapCut이 정하는 `volume`, 페이드, `keep_pitch`, 음량 맞춤 값을 뺀 전체), `timing`, `anchors`, `keyframes`, `edited`, `disabled`, `stage3d_cut` |
| `assets.<id>` | `props`(CapCut이 정하는 칸을 뺀 전체), `provenance` |

가져올 때 이 파일을 코어 노드에 덮어 씌운다. 쓸 때 코어에 있는 Fishcut 고유 값을 이 파일로 낸다. CapCut 앱은 이 파일을 모른다(초안 폴더의 모르는 파일). 앱이 초안을 저장하면 이 파일이 남는지 확인하지 못했다.

## CapCut 9.9.0 (new_version 195)

CapCut 국제판 9.9.0은 `new_version` 195.0.0으로 초안을 저장한다(`last_modified_platform.app_version` 9.9.0, `version` 360000). 코덱 세대 `capcut-intl-gen1`이 195까지 읽고 쓴다(#1881, `packages/core/capcut/codecs/gen1.ts`). `new_version` 193까지와 배치가 같다. 읽어서 그대로 쓰면 바이트까지 같고, 모르는 칸의 철자(`2.0`, `-0`)도 남는다. 시험은 합성 초안에 195 버전 칸과 9.9.0이 쓰는 항목을 얹어 만든다(`apps/cli/test/capcut-draft-195.test.ts`, `packages/core/capcut/draft/draft-codec.test.ts`).

달라진 것:

- `materials.video_trackings[]` 항목. 9.8.0(193)의 스티커 항목은 9칸(`id`, `type`, `result_path`, `map_path`, `config`, `version`, `tracker_type`, `enable_scale`, `enable_rotation`)이다. 9.9.0(195)의 스티커 항목은 `enable_rotation`이 없고 `enable_relative_distance`, `tracking_time_range`, `trackers`, `enable_video_tracking`, `track_covert_keyframe`가 있는 13칸이며, 추적하지 않아도 `enable_video_tracking: true`, `trackers: []`로 저장한다. 코덱은 `trackers`가 빈 목록인 켜진 항목을 따르는 조각이 없는 것으로 읽는다(`motion-data.ts`의 `isIdleTracking`). `trackers` 칸 자체가 없는 켜진 항목은 본 적이 없는 모양이라 지원 안 함으로 보고한다.
- 트랙 `attribute`와 조각 `track_attribute`에 값 3이 있을 수 있다. 코덱은 이 칸을 읽지 않고 `capcut` 칸에 그대로 둔다. 뜻은 모른다.

195에서 아직 확인하지 못한 것(193까지 확인한 규칙을 그대로 쓴다): 영상 효과(`video_effects`, `effect` 트랙), 필터 트랙, 마스크(`common_mask`), `audio_effects`, `realtime_denoises`, 복합 조각(`drafts`), 곡선 속도(`curve_speed`), 스마트 모션, 개체 고정, 글자 단어 시각(`words`), 자막 작업(`config.subtitle_taskinfo`), 추적자가 있는 `video_trackings`.

쓰는 틀은 193이다. 새 조각 틀(`new-entries.ts`의 `TEMPLATE_NEW_VERSION`)은 9.8.0 모양이라 195 초안에 새 조각을 넣으면 `capcut` 명령이 모양이 다르다고 경고하고, 독립 영상 효과(`capcut effect add`)는 `new_version` 193.0.0이 아닌 초안을 `needs_mapping`으로 거절한다. 9.9.0이 Fishcut이 쓴 새 항목을 열어 다시 저장하는지, 9.9.0이 Fishcut이 편집한 195 초안을 여는지는 확인하지 못했다. 골든(CapCut 내보내기)도 9.8.0으로 만든 것이라, 9.9.0이 같은 초안을 같은 영상으로 내보내는지는 확인하지 않았다(`docs/capcut/test-set.md`의 「열린 문제」).

## CapCut 10.0.0 (new_version 197)

CapCut 국제판 10.0.0은 `new_version` 197.0.0으로 초안을 저장한다(`last_modified_platform.app_version` 10.0.0, `version` 360000). 코덱 세대 `capcut-intl-gen1`이 197까지 읽고 쓴다(#2206). 195까지와 배치가 같다. 읽어서 그대로 쓰면 바이트까지 같다.

새 칸은 `tracks[].track_color_tag`(보통 빈 글자)다. 읽지 않고 `capcut` 칸에 그대로 둔다. 뜻은 이름으로만 짐작한다(트랙 색 표시). 크로마키를 쓴 초안에는 `materials.chromas[]`가, `draft_meta_info.json`에는 `draft_segment_extra_info[]`가 있을 수 있다.

197에서 아직 확인하지 못한 기능: 영상 효과, 필터 트랙, 스티커, 전환, 복합 조각, 곡선 속도, 모션 트래킹. 새 조각의 틀은 195와 같이 9.8.0 모양이고, CapCut 10.0.0이 Fishcut이 편집한 초안을 여는지는 확인하지 못했다.

## 쓰지 못하는 것 (이유와 함께 거절한다)

`DraftWriteUnsupported`가 원인을 모두 모아 알린다.

- CapCut 항목이 없는 종류의 조각(`solid`, `placeholder`, 3D 컷 영상 등): CapCut에 대응하는 항목을 만드는 일은 삽입 행(행 16)이 한다.
- `capcut` 칸이 없는 조각이나 에셋(`segment.add`로 새로 놓은 조각): 같은 이유. (붙여넣기로 열린 새 트랙은 위 규칙대로 쓴다.)
- 에셋의 위치 정보(`source`)를 바꾼 것: `path`는 원문 그대로 쓴다.
- 쓰는 폴더 바깥의 `.bak`, `.tmp`: CapCut이 다시 만드는 파일이라 원본 그대로 복사한다(편집한 내용과 어긋난다).
- 원문에 없던 복합 조각(코어 `segment.split`, 복사, `compound make`): 9.8.0 표본이 없다(위 "복합 조각"). 안쪽 타임라인을 고치는 명령도 없다.
- 확인하지 못한 곡선 모양, 공유 속도 항목의 한 조각 수정, 역방향 파일이 없거나 소리가 있는 영상의 거꾸로 재생은 지원 안 함으로 남긴다.
