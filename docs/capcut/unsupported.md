# CapCut 그리지 못하는 자원 (not-supported)

`./fishcut capcut resources <초안>`이 `not-supported`로 분류하는 자원의 종류와 이유다. AC-3은 `not-supported`가 나온 자원마다 이 표에 그 기능 id의 줄이 있고, 그 줄의 필드 칸이 자원의 종류(`materials` 키)를 부르고, 이유가 있는지 보며, 모든 자원이 네 분류 중 하나를 받는지(미분류 0), 끊긴 참조가 0인지 본다. 모르는 `materials` 키는 `unknown kind <키>`라는 이유로 `not-supported`로 보이지만 분류된 것이 아니라 미분류로 센다. AC-3은 그 키에 규칙이나 이 표의 줄이 생길 때까지 FAIL이다. 기능별 분류의 기본값은 `docs/capcut/feature-table.md`다.

이 문서는 렌더 묶음 행이 그려 보고 분류를 바꿀 때 같이 고친다.

## 엔진이나 서버 모델이 필요해 그리지 못하는 종류

| 기능 id | 초안 필드 | 이유 |
|---|---|---|
| `smart-video` | `materials.videos.matting.path`(`matting.flag`가 0이 아닐 때) | AI 배경 제거(matting) 결과 파일을 합성 엔진이 재현하지 않는다. `flag`가 0이면 꺼진 것이라 오래된 경로가 남아 있어도 그릴 것이 없고 `rendered`다 |
| `smart-video` | `materials.videos.stable`의 `stable_level` 또는 `matrix_path` | 손떨림 보정을 재현하지 않는다. CapCut 9.8.0 시험 초안은 보정이 켜져도 `matrix_path`를 비워 둘 수 있다. `stable_level`이 0보다 크면 경로 없이도 지원 안 함으로 보고한다 |
| `smart-video` | `materials.effects.algorithm_artifact_path`(얼굴 보정 강도가 0이 아닐 때), `materials.videos.{smart_motion,object_locked}`의 `cache_path`, `beats_path`(구워진 `keyframes`가 없거나 꺼져 있을 때) | AI와 분석 결과 파일. 구워진 키프레임이 있으면 그것으로 그린다(`field-map.md`) |
| `face-beauty` | `materials.effects`의 `type: figure`, `makeup_root`(강도 `value`가 0이 아닐 때) | 얼굴과 몸 보정 AI 엔진. 강도 0은 픽셀을 바꾸지 않으므로 `rendered`다 |
| `motion-tracking` | `materials.video_trackings`(켜져 있고 `trackers`가 있을 때), `materials.videos.surface_trackings` | 일반 추적은 초안의 `data.json`에서 연결된 조각의 시간 범위에 쓸 상자를 읽을 때 그린다. 파일이 없거나 깨졌거나 쓸 상자가 없으면 보고한다. 표면 추적은 그리지 않는다(`field-map.md`) |
| `audio-denoise` | `materials.realtime_denoises`(켜져 있을 때) | 소음 제거 모델을 재현하지 않는다 |
| `audio-separation` | `materials.vocal_separations`(`choice`가 0이 아닐 때) | 목소리 분리 AI 결과 |
| `audio-voice-effect` | `materials.audio_effects`(효과가 있을 때), `materials.vocal_beautifys` | 목소리 효과와 보정 엔진 |
| `text-path` | `materials.texts.{text_curve,text_loop_on_path,enable_path_typesetting}` | 곡선과 경로 위 글자 배치를 해독하지 않는다 |
| `sticker` | `materials.stickers`(`sequence_type`이 참인 움직이는 스티커, 폴더 번들) | 정지 이미지 파일과 이모지 글리프(글자로, 시스템 이모지 글꼴)를 그린다. 프레임 묶음은 해독하지 않는다(행 10). 움직이는 스티커와, 가져오기가 그림으로 열지 못하는 파일(폴더 번들, 그림 머리가 없는 파일)은 캐시에 있어도 `not-supported`다. `capcut resources`는 가져오기와 같은 경로 규칙(`media-check.ts`)과 그림 크기 읽기(`image-size.ts`)로 본다 |
| `video-style` | `materials.videos.{video_mask_stroke,video_mask_shadow}`(값이 있을 때), `materials.{video_strokes,video_shadows,video_radius}` | 스타일 번들이 필요하고 표본이 없다 |
| `ai-server` | `materials.{digital_humans,digital_human_model_dressing,ai_translates,tail_leaders}` | 서버가 만든 결과(AI 디지털 휴먼, 번역과 더빙, 엔딩 카드) |
| `smart-video` | `materials.{smart_crops,smart_relights}` | AI 스마트 크롭과 재조명 결과 |
| `face-beauty` | `materials.{manual_beautys,manual_deformations}` | 얼굴과 몸 보정 AI 엔진 |
| `video-effect` | `materials.plugin_effects` | 서버의 플러그인 효과 |
| `video-effect` | `materials.video_effects` | 9.8.0 독립 영상 효과는 로컬 번들이 있어도 Fishcut 합성기가 그리지 않는다. 초안에서는 효과를 보존하고 내보내기의 `not_drawn`에 기록한다 |
| `unmapped` | `materials.{handwrites,shapes}` | 표본이 없어 분석하지 않았다 |
| `unmapped` | 분류기에 규칙이 없는 모든 `materials` 키 | `unknown kind <키>`. 새 CapCut이 키를 더하면 미분류로 세고 AC-3이 FAIL한다(이 줄은 설명이고 그 키를 문서화한 것이 아니다) |

## 캐시에 있어도 Fishcut이 그리지 않는 종류 (#1483)

`local-cache`는 "이 Mac의 CapCut 캐시에 있고 Fishcut이 그 파일로 그린다"이다. 아래 종류는 가져오기(`to-document.ts`, `look.ts`)가 읽지 않아 번들이 캐시에 있어도 `not-supported`다. 이유는 `<무엇> is not drawn by Fishcut (<위치>)`이고 위치는 `in this Mac's CapCut cache`, `missing from this Mac's CapCut cache` 등이다. 원문은 초안에 그대로 남아 CapCut에서 다시 열면 그대로다.

| 기능 id | 초안 필드 | 이유 |
|---|---|---|
| `transition` | `materials.transitions` | CapCut 9.8.0이 직접 저장한 항목은 확인했지만 코어에 전환 그리기가 없다. `capcut transition set`은 항목을 CapCut 초안에 보존하거나 제거하지만 Fishcut은 그리지 않는다. 가져오기 보고서 `undrawn`에도 `not-supported: transition ...`으로 남는다 |
| `video-effect` | `materials.effects`(색 조정, LUT, 필터, 얼굴 보정이 아닌 `type`) | 효과 번들의 엔진을 재현하지 않는다. 독립 영상 효과(`materials.video_effects`)는 위 「엔진이나 서버 모델이 필요해 그리지 못하는 종류」의 줄이다 |
| `text-effect` | `materials.flowers`, `materials.texts[].content.styles[].effectStyle` | 글자 효과 번들을 읽지 않는다. 9.8.0 inline 표본은 캐시 경계와 effect id를 기록한다 |
| `text-templates` | `materials.text_templates`, `materials.texts.{combo_info,caption_template_info}`(역할 `text_template`) | 글자는 초안 숫자로 그리고(항목 기록은 `rendered`), CapCut 글자 조합 묶음의 모양은 그리지 않는다 |
| `mask` | `materials.common_mask`(`look.ts`의 `MASK_TYPES`에 없는 `resource_type`) | 코어 마스크 모양이 없다(가져오기 보고서 `mask shape <이름> is not drawn`) |
| `filter`, `lut` | `materials.effects.path`(첫 경로가 `User Data` 폴더 밑이 아닐 때, 앱의 기본 번들 등) | 가져오기는 `User Data` 밑의 룩업만 읽는다(`look.ts`의 `lutRelPath`, 가져오기 보고서 `... is outside CapCut's User Data folder`) |
| `filter`, `lut` | `materials.effects`(한 조각의 두 번째부터의 룩업, 여러 조각이 함께 가리키는 룩업) | 가져오기는 조각이 혼자 가리키는 룩업 중 첫 것만 그린다(가져오기 보고서 `N more colour lookup entries are not drawn`). 여러 조각이 함께 가리키는 항목은 어느 조각에도 주지 않는다. 필터 트랙 조각의 `material_id` 룩업은 그린다 |

## 표본이 없거나 읽는 경로가 없어 아직 그리지 않는 종류 (행 45, #1309)

이유 문자열의 정본은 `packages/core/capcut/unmapped.ts`이고 가져오기 보고서도 같은 문장을 쓴다. 표본 모양은 `field-map.md` "표본 대기"다. 복합 조각 읽기 경로와 판정은 같은 문서의 "복합 조각"에 있다(행 62, #1368).

| 기능 id | 초안 필드 | 이유 |
|---|---|---|
| `speed-curve` | `materials.speeds`의 `mode`, `curve_speed.speed_points` | 형식이 다른 곡선은 원문을 보존하고 조각을 평균 속도로 재생한다. 알 수 없는 곡선의 모양, 범위와 길이 변경을 거절한다 |
| `reverse` | `segment.reverse`, `materials.videos.{reverse_path,reverse_intensifies_path}` | 역방향 파일이 없거나 다른 조각과 정방향으로 공유하는 에셋, 소리 있는 영상과 보정된 역방향 파일은 그리지 않는다 |
| `audio-pan` | `materials.{audio_pannings,audio_balances}`, `materials.sound_channel_mappings`(`audio_channel_mapping`이 0이 아닐 때) | `left-right balance is not read yet (no sample of a set balance)`. 소리는 녹음된 그대로다 |
| `compound` | `materials.videos`, `materials.drafts`의 `draft`와 `draft_file_path` | 안쪽 초안의 형식, 중복 id, 깊이, 원본 범위를 판정한다. 바깥 조각에 자르기, 배경, 색 조정, 마스크, 페이드, 음량 맞춤, 거꾸로 재생이 있으면 안쪽 타임라인 전체에 적용할 수 없어 조각을 그리지 않는다 |
| `audio-pitch` | `materials.audio_pitch_shifts` | 가져오기가 읽지 않는다(표본 없음). 음높이 유지(`segment.is_tone_modify`)는 읽는다. 전에는 `rendered`(#1483) |
| `adjust` | `materials.effects`의 `type` `white`, `tone`, `hue`, `vignette`, `grain`, `fade`, `light_sensation`, `sharpness`, `exposure`(`resources.ts`의 `ADJUST_NOT_DRAWN`, `value`가 0이 아닐 때) | `look.ts`가 그리는 조정은 9가지(`ADJUST_TYPES`)다. 나머지는 가져오기 보고서에 `effect type <type> is not drawn`으로 남는다. 값 0은 픽셀을 바꾸지 않아 `rendered`다 |
| `background` | `materials.material_colors`(`is_color_clip`이 참이거나 `solid_color`, `gradient_colors`가 있을 때) | 색 클립 항목을 읽지 않는다. CapCut이 조각마다 두는 빈 항목은 그릴 것이 없어 `rendered`다 |

## 이 Mac의 CapCut 캐시에 파일이 없어 그리지 못한 자원

CapCut은 서버 자원(효과, 애니메이션, 전환, 스티커, 음악, 효과음, 글꼴, CapCut 글자 조합 묶음)을 쓸 때 내려받아 `User Data/Cache/` 아래에 둔다. 초안이 가리키는 파일이 캐시에 없으면(캐시가 지워졌거나 다른 Mac에서 만든 초안) 서버에서 다시 받아야 하고, Fishcut은 CapCut 서버를 부르지 않으므로 그릴 수 없다. 같은 자원이 캐시에 있고 Fishcut이 그리는 종류이면 `local-cache`다. 그리지 않는 종류는 캐시에 있든 없든 위 「캐시에 있어도 Fishcut이 그리지 않는 종류」의 줄이다.

| 기능 id | 초안 필드 | 이유 |
|---|---|---|
| `text-font` | `materials.texts.font_path`(`Cache/effect/<id>/...`) | 글꼴 파일이 캐시에 없다 |
| `animation-in`, `animation-out`, `animation-combo` | `materials.material_animations.animations[].path` | 애니메이션 번들이 캐시에 없다 |
| `sticker` | `materials.stickers.path`(`Cache/artistEffect/...`) | 스티커 파일이 캐시에 없고 주소는 서버(`icon_url`)다 |
| `music` | `materials.audios.path`(`Cache/music/...`) | 음악 파일이 캐시에 없다 |
| `sound-effect` | `materials.audios.path`(`Cache/music/...`) | 효과음 파일이 캐시에 없다 |
| `music`, `sound-effect`, `audio-media`, `sticker`, `media-video`, `media-photo` | `materials.{audios,stickers,videos,images}.path`(다른 사용자 이름의 CapCut 폴더 경로) | 가져오기는 미디어 파일을 초안에 적힌 경로 그대로 연다. 이 Mac의 CapCut 폴더에 같은 파일이 있어도 적힌 경로에 없으면 그리지 않는다(`import opens the path as written ...`, #1484) |
| `filter`, `lut` | `materials.effects.path` | 필터 번들이나 LUT 파일이 캐시에 없다 |

## 파일 경로가 없는 에셋

| 기능 id | 초안 필드 | 이유 |
|---|---|---|
| `media-video` | `materials.videos.path`가 빈 문자열 | 가리킬 파일이 없다 |

## `user-media`는 지원 안 함이 아니다

사용자의 영상, 사진, 오디오 파일은 `user-media`다. 파일이 이 Mac에 없으면(옮기거나 지운 경우) 렌더할 수 없지만 CapCut이나 Fishcut의 한계가 아니라 입력이 없는 것이라 따로 센다. `resources`는 `present`로 있음과 없음을 알린다. 시험 세트는 그래서 입력 영상까지 새로 만든 `fishcut-test-*` 초안을 쓴다(행 6).

## 캐시에 있어도 아직 움직임을 그리지 않는 것 (렌더 묶음 4, #1306)

자원 분류도 `not-supported`다(애니메이션은 `animation-rows.ts`의 프리셋 판정, 전환은 #1483). 가져오기 보고서 `undrawn`에 `not-supported: ...`로 남는다. 원문은 초안에 그대로 남아 CapCut에서 다시 열면 그대로다.

| 기능 id | 무엇 | 이유 |
|---|---|---|
| `animation-in`, `animation-out`, `animation-combo` | `packages/core/capcut/animations.json`에 없는 애니메이션(`not-supported: animation motion <resource_id> (<name>)`), 목록에 있지만 번들이 이 Mac의 캐시에 없는 애니메이션(`... (not in cache)`, 분류기도 같은 판정으로 `not-supported`) | 코어 프리셋으로 그리는 것은 `animations.json`의 목록뿐이다. 블러 아웃은 코어 애니메이션에 흐림 칸이 없다. `loop`(글자 반복)는 코어 칸이 없다 |
| `transition` | `materials.transitions`(`not-supported: transition <resource_id> (<name>) (no core transition yet)`) | 코어에 전환 그리기가 없다. 2026-11-20 CapCut 9.8.0이 직접 저장한 `fishcut-test-probe-transition`에서 `is_overlap: true`, 1초 전환과 캐시 경로를 확인했지만 겹치지 않는 표본과 공식 내보내기가 없어 움직임과 시간 규칙을 읽을 수 없다. CLI는 `capcut transition set`으로 CapCut 원문 항목을 보존할 수 있다 |
