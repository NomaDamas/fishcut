# CapCut 기본 기능 표

CapCut 국제판 평문 초안(`draft_info.json`)을 Fishcut이 가져와 다시 쓰고 그리는 기능의 목록이다. goal capcut-render의 AC-3(자원 분류)와 AC-4(명령과 시험이 모든 줄에 있음)가 이 표를 읽고, 렌더 묶음 행 9-14가 이 표를 따라 일한다. 범위는 CapCut이 보통 갖는 기본 기능이다.

## 읽는 법

- `id`: 줄의 이름이다. 분류기(`packages/core/capcut/resources.ts`)가 자원마다 붙이는 `feature` 값과 같고, 시험이 두 목록이 맞는지 본다.
- 초안 필드: 초안 JSON의 칸이다. `materials.<키>`는 `materials` 객체의 목록, `segment.<칸>`은 트랙의 조각 칸이다. 표본이 없어 이름을 확인하지 못한 칸은 `(표본 없음)`이라 적었다. 그 줄은 시험 초안을 만들 때(행 6) 칸 이름을 확정한다.
- 분류: 조각이나 에셋 하나가 받는 분류의 기본값이다. `rendered`는 초안 숫자만으로 Fishcut이 그린다. `local-cache`는 이 Mac의 CapCut 캐시나 앱 번들에 파일이 있고 Fishcut이 그 파일로 그린다. 이 사용자의 렌더에만 쓴다(파일이 없거나, 있어도 Fishcut이 그리지 않는 종류면 `not-supported`, #1483). `user-media`는 사용자 파일이다(있음과 없음을 따로 센다). `not-supported`는 그리지 못하고 `unsupported.md`에 이유가 있다. 분류 칸이 `not-supported (표본 대기:`로 시작하면 앱 표본이 오면 그릴 줄이다(행 22, 45). 이 줄은 묶음 시험 초안을 그대로 두고 `unsupported-probe`에 넣지 않는다. 표본 대기가 아닌 `not-supported`는 `unsupported-probe`에만 있다(`test_testset.py`가 지킨다). 분류는 계획이고, 렌더 묶음 행이 실제로 그려 보고 바꿀 수 있다(바꾸면 이 표와 `unsupported.md`를 같이 고친다).
- 명령: `./fishcut capcut` 아래 명령 이름이다(행 15가 확정). 줄의 모든 명령이 레지스트리(`apps/cli/src/capcut-edit/commands.ts`, `./fishcut capcut --help`가 같은 목록을 낸다)에 있고 CapCut 초안 칸에 쓸 수 있어야(`needsMapping`이 없어야) 그 줄은 명령이 있다. 아직 레지스트리에 없는 이름은 그 칸을 맡은 렌더 묶음 행이 더한다. `-`는 조작할 것이 없다(서버가 계산하거나 앱만 보여 주는 값): AC-4가 면제로 센다. `import`, `write`, `resources`, `proof`, `show`는 모든 줄에 공통이라 적지 않았다.
- 시험: 이 기능을 쓰는 시험 초안의 태그다(`fishcut-test-<태그>`). 초안 설계는 `docs/capcut/test-set.md`, 기계가 읽는 정본은 `scripts/capcut-proof/testset/testset.json`이다. `-`는 시험 초안을 만들 수 없는 줄이고 이유는 `test-set.md`의 "시험이 없는 줄"에 있다. 명령의 시험은 이 칸이 아니라 `apps/cli/test/capcut-commands*.test.ts`의 시험 이름 `[feature: <id>]`로 이어진다. AC-4가 그 시험을 돌려 통과한 것만 센다(건너뛴 시험은 세지 않는다).
- 렌더 묶음은 1(캔버스, 타이밍, 변형), 2(글자, 자막, 스티커), 3(오디오), 4(전환, 애니메이션, 키프레임), 5(필터, 색, 효과, 마스크, 혼합), 6(나머지 기능)으로 나눈다. `-`는 편집 보조 자료처럼 그릴 대상이 없는 행이다.

## 캔버스, 에셋, 타이밍

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `canvas-ratio` | 캔버스 비율과 크기 | `canvas_config.{ratio,width,height}`, `fps`, `color_space` | rendered | `canvas set` | `bundle1-timing`, `landscape-basic` | 1 |
| `background` | 배경(색, 흐림, 이미지) | `materials.canvases`(`canvas_color`, `canvas_blur`, `image`), `materials.material_colors` | rendered (이미지 배경은 user-media. `material_colors`의 색 클립은 가져오기가 읽지 않아 not-supported) | `background set` | `bundle1-timing`, `landscape-basic`, `probe-bg-blur` | 1 |
| `media-video` | 영상 파일 | `materials.videos`(`type: video`, `path`, `duration`, `width`, `height`, `has_audio`) | user-media | `asset add` | `bundle1-timing`, `landscape-basic`, `real-short`, `probe-60fps-source`, `probe-phone-clip`, `probe-vfr-source`, `probe-hlg-source`, `probe-mono-audio` | 1 |
| `media-photo` | 사진 | `materials.videos`(`type: photo`), `materials.images` | user-media | `asset add` | `bundle1-timing`, `landscape-basic` | 1 |
| `timing` | 나누기, 자르기, 옮기기, 지우기 | `segment.{source_timerange,target_timerange,render_timerange}`, `track.segments` | rendered | `segment split`, `segment trim`, `segment move`, `segment delete` | `bundle1-timing`, `probe-kf-source-time`, `probe-60fps-source`, `probe-phone-clip`, `probe-vfr-source`, `probe-hlg-source`, `probe-mono-audio` | 1 |
| `main-track` | 메인 트랙과 자석 | `tracks[].{type,flag,attribute}`, `segment.{track_attribute,track_render_index}`(메인은 첫 트랙이 `video`이고 `flag` 0, 겹친 영상 트랙은 `flag` 2. 시험 초안 생성기가 옛날에 반대로 써서(`build-drafts.py`) 고쳤고, 이미 만든 `fishcut-test-*` 초안은 다시 만들 때까지 옛 값이다. 행 9) | rendered | `track set` | `bundle1-timing`, `bundle6-mix` | 1 |
| `speed-constant` | 일정 속도 | `segment.speed`, `materials.speeds`(`mode: 0`, `speed`) | rendered | `segment speed` | `bundle1-timing`, `landscape-basic`, `probe-kf-source-time`, `probe-60fps-source` | 1 |
| `speed-curve` | 곡선 속도 | `materials.speeds`의 `mode: 1`과 `curve_speed.speed_points` | rendered (확인한 양 끝점과 고정 보간) | `segment speed-curve` | `bundle1-timing` | 1 |
| `reverse` | 거꾸로 재생 | `segment.reverse`, `materials.videos.reverse_path` | local-cache (소리 없는 영상의 전체 역방향 파일) | `segment reverse` | `bundle1-timing` | 1 |
| `freeze` | 정지 프레임 | `materials.videos.freeze.{source_material_path,timestamp}` | rendered (원본 파일은 user-media) | `segment freeze` | `bundle1-timing` | 1 |
| `transform` | 위치, 크기, 회전, 뒤집기 | `segment.clip.{transform,scale,rotation,flip}`, `segment.uniform_scale` | rendered | `segment transform`, `segment flip` | `bundle1-timing`, `bundle6-mix`, `probe-text-size-portrait`, `probe-text-size-landscape` | 1 |
| `crop` | 자르기(크롭) | `materials.videos.{crop,crop_ratio,crop_scale}` | rendered | `segment crop` | `bundle1-timing`, `probe-crop` | 1 |
| `opacity` | 불투명도 | `segment.clip.alpha` | rendered | `segment opacity` | `bundle1-timing`, `bundle6-mix` | 1 |
| `overlay-order` | 겹침 트랙 순서, 화면 속 화면 | `tracks[]` 순서, `segment.{render_index,track_render_index}`, `segment.clip` | rendered | `track order` | `bundle6-mix` | 6 |
| `adjustment-layer` | 조정 레이어(필터 트랙) | `tracks[].type: filter`, `segment.material_id -> materials.effects` | rendered | `filter-track add` | `bundle6-mix` | 6 |
| `compound` | 복합 조각, 하위 초안 | `materials.drafts`(`type: combination`, `draft`, `draft_file_path`), `subdraft/` | rendered (안쪽 초안을 중첩 타임라인으로 읽어 그린다. 새 복합 조각 쓰기와 `compound make`는 9.8.0 표본 대기, #1368) | `compound make` | `bundle6-mix` | 6 |
| `video-style` | 영상 테두리, 그림자, 둥근 모서리 | `materials.videos.{video_mask_stroke,video_mask_shadow}`, `materials.{video_strokes,video_shadows,video_radius}`(표본 없음) | not-supported | - | `unsupported-probe` | 6 |
| `cover` | 표지 | `cover`, `static_cover_image_path`, `draft_cover.jpg` | rendered (내보낸 영상에는 안 나옴) | `cover set` | - | - |

## 글자, 자막, 스티커

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `text-basic` | 글자(내용, 크기, 색, 정렬, 간격, 테두리, 그림자, 배경) | `materials.texts`(`type: text`, `content`, `base_content`, `font_size`, `text_color`, `alignment`, `letter_spacing`, `line_spacing`, `border_*`, `shadow_*`, `bold_width`, `italic_degree`, `underline`), `segment.clip` | rendered | `text set`, `text add`, `text style` | `bundle2-text`, `landscape-basic`, `real-short`, `probe-text-size-portrait`, `probe-text-size-landscape` | 2 |
| `caption` | 자막(자동 자막과 가져온 자막이 저장된 모양) | `materials.texts`(`type: subtitle`, `recognize_text`, `words`, `current_words`) | rendered | `caption add`, `caption style`, `caption generate` | `bundle2-text`, `real-short` | 2 |
| `text-font` | 글꼴 | `materials.texts.{font_path,font_name,font_resource_id}`, `content.styles[].font.path` | local-cache (앱 번들, 컨테이너 글꼴, 캐시. 없으면 not-supported) | `text font` | `bundle2-text` | 2 |
| `text-path` | 곡선과 경로 위 글자 | `materials.texts.{text_curve,text_loop_on_path,enable_path_typesetting}` | not-supported | - | `unsupported-probe` | 2 |
| `text-effect` | 글자 효과(꽃 글자, 효과 스타일) | `materials.flowers`, `content.styles[].effectStyle`(9.8.0 inline 표본 확보) | not-supported (9.8.0 UI 표본의 `effectStyle`은 캐시 번들이어도 코어가 글자 효과 모양을 그리지 않는다. 분류기는 캐시 경계와 원본 effect id를 기록한다, #1559) | `text effect` | `bundle2-text` | 2 |
| `text-templates` | CapCut 글자 조합 묶음(서버 템플릿, 캡션 템플릿 포함) | `materials.text_templates`, `materials.texts.{combo_info,caption_template_info}`(표본 없음) | not-supported (표본 대기: 글자는 초안 숫자로 그리지만 템플릿 모양은 가져오기가 읽지 않고 코어에 그리기가 없다, #1483) | `text combo` | `bundle2-text`, `real-short` | 2 |
| `sticker` | 스티커, 이모지 | `materials.stickers`(`path`, `resource_id`, `unicode`, `icon_url`) | local-cache (정지 이미지 파일을 그린다. 이모지 글리프는 rendered. 움직이는 스티커는 캐시에 있어도 not-supported. 캐시에 없으면 not-supported) | `sticker add` | `bundle2-text`, `real-short` | 2 |

## 오디오

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `audio-volume` | 음량 | `segment.{volume,last_nonzero_volume}`, 음소거는 `config.video_mute`와 `tracks[].flag` | rendered | `audio volume` | `bundle3-audio` | 3 |
| `audio-fade` | 페이드 인과 아웃 | `materials.audio_fades`(`fade_type`, `fade_in_duration`, `fade_out_duration`) | rendered (기본 `fade_type: 0`의 진폭 곡선을 실측) | `audio fade` | `bundle3-audio`, `landscape-basic` | 3 |
| `audio-speed` | 오디오 속도 | `materials.speeds`(오디오 조각), `segment.{speed,is_tone_modify}` | rendered | `audio speed` | `bundle3-audio` | 3 |
| `audio-pitch` | 음높이 | `materials.audio_pitch_shifts`(표본 없음), `segment.is_tone_modify` | rendered (`is_tone_modify`. `audio_pitch_shifts` 항목은 가져오기가 읽지 않아 not-supported) | `audio pitch` | `bundle3-audio` | 3 |
| `audio-pan` | 좌우 균형, 채널 | `materials.audio_pannings.{enable_panning,panning_value}`, `materials.{audio_balances,sound_channel_mappings}` | rendered (`audio_pannings` maps `panning_value` -1..1 to core `pan`; default channel mapping is rendered). `audio_balances` and non-default channel mappings remain not-supported | `audio pan` | `bundle3-audio` | 3 |
| `audio-loudness` | 음량 맞춤(정규화) | `materials.loudnesses`(`enable`, `target_loudness`) | rendered | `audio normalize` | `bundle3-audio` | 3 |
| `audio-voice-effect` | 목소리 효과 | `materials.{audio_effects,vocal_beautifys}`(표본 없음) | not-supported | - | `unsupported-probe` | 3 |
| `audio-denoise` | 소음 제거 | `materials.realtime_denoises`(`is_denoise`, `denoise_mode`) | not-supported (꺼져 있으면 rendered) | - | `unsupported-probe` | 3 |
| `audio-separation` | 목소리 분리 | `materials.vocal_separations`(`choice`, `production_path`) | not-supported (꺼져 있으면 rendered) | - | `unsupported-probe` | 3 |
| `audio-media` | 오디오 파일 | `materials.audios`(`type`, `path`, `duration`) | user-media | `asset add` | `bundle3-audio`, `landscape-basic`, `probe-mono-audio` | 3 |
| `audio-record` | 녹음 | `materials.audios.type: record`(초안 폴더 `audio_record/`) | user-media | `asset add` | - | 3 |
| `audio-extract` | 영상에서 뽑은 소리 | `materials.audios.type: extract_music`, `video_original_sound` | user-media | `asset add` | `bundle3-audio` | 3 |
| `audio-tts` | 글자 읽어 주기(TTS) 결과 | `materials.audios.type: text_to_audio`(초안 폴더 `textReading/`) | user-media | `asset add` | - | 3 |
| `music` | 음악 | `materials.audios.type: music`, `music_id`, `path`(`Cache/music/`) | local-cache | `music add` | `bundle3-audio`, `real-short` | 3 |
| `sound-effect` | 효과음 | `materials.audios.type: sound`, `effect_id`, `path`(`Cache/music/`) | local-cache | `sfx add` | `bundle3-audio`, `real-short` | 3 |
| `beats` | 박자 표시 | `materials.beats`(`ai_beats`, `user_beats`), `Cache/music/*.beat` | rendered (그릴 것 없음) | `beats set` | `bundle3-audio` | - |

## 전환, 애니메이션, 키프레임

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `transition` | 전환 | `materials.transitions`(CapCut 9.8.0 표본 확인), 조각의 `extra_material_refs` | not-supported (표본은 확인했지만 코어에 전환 그리기가 없다. 번들이 캐시에 있어도 그리지 않는다, #1483) | `transition set` | `bundle4-motion`, `real-short`, `probe-transition` | 4 |
| `animation-in` | 들어오는 애니메이션 | `materials.material_animations.animations[]`(`type: in`, `path`, `resource_id`, `duration`) | local-cache | `animation set` | `bundle4-motion`, `real-short` | 4 |
| `animation-out` | 나가는 애니메이션 | 같은 곳, `type: out` | local-cache | `animation set` | `bundle4-motion`, `real-short` | 4 |
| `animation-combo` | 반복(콤보) 애니메이션 | 같은 곳, `type: loop` | local-cache | `animation set` | `bundle4-motion` | 4 |
| `keyframe` | 키프레임(위치, 크기, 회전, 불투명도, 음량) | `segment.common_keyframes[]`(`property_type`: `KFTypePositionX`, `KFTypePositionY`, `KFTypeScaleX` 등, `keyframe_list[].{time_offset,values}`), 최상위 `keyframes` | rendered | `keyframe add`, `keyframe delete` | `bundle4-motion`, `probe-kf-source-time`, `probe-kf-ease` | 4 |
| `keyframe-easing` | 키프레임 보간 곡선 | `keyframe_list[].{curveType,left_control,right_control}`(`Line`, `FreeCurveIn`, `FreeCurveOut`, `FreeCurveInOut`), 최상위 `keyframe_graph_list` | rendered | `keyframe ease` | `bundle4-motion`, `probe-kf-ease` | 4 |

## 필터, 색, 효과, 마스크

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `filter` | 필터 | `materials.effects.type: filter`, `segment.enable_lut` | local-cache (조각이 혼자 가리키는 첫 룩업만. 두 번째부터와 여러 조각이 함께 가리키는 것은 not-supported) | `filter set` | `bundle5-look`, `real-short` | 5 |
| `lut` | LUT(.cube) | `materials.effects.type: lut`(`path`는 `;`로 이은 파일 목록) | local-cache (`filter` 줄과 같은 규칙) | `lut set` | `bundle5-look` | 5 |
| `adjust` | 색 조정(밝기, 대비, 채도, 하이라이트, 그림자, 선명도, 색온도) | `materials.effects.{type,value,adjust_params}`, `segment.enable_adjust` | rendered (`look.ts`의 `ADJUST_TYPES` 9가지. 그 밖의 조정 `type`은 값이 0이 아니면 not-supported) | `adjust set` | `bundle5-look`, `real-short` | 5 |
| `hsl` | HSL 색상별 조정 | `materials.hsl`, `segment.enable_hsl` | rendered | `adjust hsl` | `bundle5-look` | 5 |
| `color-curves` | 곡선 | `materials.color_curves[]`(`panel`, `luma`, `red`, `green`, `blue`, 각 점의 `anchor`, `left_control`, `right_control`), 조각의 `extra_material_refs`, `enable_color_curves` | rendered (베지어 점을 코어 곡선 문자열로 옮긴다. `hsl_curves`는 별도 엔진이 없어 not-supported) | `adjust curves` | `bundle5-look` | 5 |
| `color-wheels` | 색 휠 | `materials.primary_color_wheels[]`, `materials.log_color_wheels[]`(각 그룹의 `red`, `green`, `blue`, `luma`, `saturation`, 로그 범위), 조각의 `extra_material_refs`, `enable_color_wheels` | rendered (기본/로그 휠 슬라이더를 코어로 옮긴다) | `adjust wheels` | `bundle5-look` | 5 |
| `video-effect` | 영상 효과 | `tracks[].type: effect`, `segment.material_id -> materials.video_effects[].id`, `materials.effects`(그 밖의 `type`), `materials.plugin_effects` | not-supported (표본 대기: 9.8.0의 독립 효과는 초안에 추가하고 보존하지만, 가져오기가 효과 번들을 읽지 않고 코어에 효과 엔진이 없어 번들이 캐시에 있어도 그리지 않는다. 내보내기 `not_drawn`에 남는다, #1483) | `effect add` | `bundle5-look` | 5 |
| `mask` | 마스크(직사각형, 원, 선형, 거울, 하트, 별) | `materials.common_mask`(`resource_type`, `config`, `position_info`), `segment.enable_video_mask` | rendered (`look.ts`의 `MASK_TYPES` 모양. 그 밖은 번들이 캐시에 있어도 not-supported) | `mask set` | `bundle5-look` | 5 |
| `blend` | 혼합 모드 | `materials.effects`(`type: mix_mode`, `name`, `effect_id`, `resource_id`), 조각의 `extra_material_refs` | rendered (현재 CapCut 자원 목록과 일치하는 9개 모드. 모르는 자원은 not-supported) | `blend set` | `bundle5-look` | 5 |
| `chroma` | 크로마키 | `materials.chromas`(`color`, `intensity_value`, `edge_smooth_value`, `shadow_value`, `spill_value`), `materials.green_screens` | rendered (`materials.chromas`의 색, 강도, 경계값을 코어와 초안 사이에 옮긴다. `green_screens`는 별도 엔진이 필요해 not-supported) | `chroma set` | `bundle5-look` | 5 |
| `face-beauty` | 얼굴, 몸 보정, 메이크업 | `materials.effects.type: figure`, `makeup_root`, `materials.{manual_beautys,manual_deformations}` | not-supported | - | `unsupported-probe` | 5 |

## AI와 편집 보조

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `smart-video` | 배경 제거(`matting`), 스마트 크롭, 스마트 모션, 영상 안정화, 개체 고정 | `materials.videos.{matting,stable,video_algorithm,smart_motion,object_locked}`, `materials.{smart_crops,smart_relights}` | not-supported | - | `unsupported-probe` | - |
| `motion-tracking` | 모션 트래킹 | `materials.video_trackings`, `materials.videos.surface_trackings` | not-supported (꺼져 있거나 `trackers`가 비었거나 일반 추적 상자를 쓸 수 있으면 rendered) | - | `unsupported-probe` | - |
| `ai-server` | AI 디지털 휴먼, AI 번역과 더빙, 엔딩 카드 | `materials.{digital_humans,digital_human_model_dressing,ai_translates,tail_leaders}` | not-supported | - | - | - |
| `editing-metadata` | 표시, 자리 표시, 트랙 번호, 언어 참조 | `materials.{time_marks,placeholders,placeholder_infos,audio_track_indexes,multi_language_refs}` | rendered (그릴 것 없음) | - | - | - |
| `unmapped` | 분류기에 규칙이 없는 `materials` 키와 표본 없는 키 | 그 키(`unknown kind <키>`) | not-supported | - | - | 6 |

## 증강(CapCut에 없는 시각 자료)

| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| `generated-clip` | HyperFrames, three.js로 만든 투명 클립을 새 영상 트랙에 넣기(목표 AC-5) | 새 `tracks[]`(영상), 조각 하나와 `materials.videos`(`path`는 초안의 `Resources/fishcut-clips/`(초안 경로 형식)), 조각이 갖는 항목 7개(`speeds`, `placeholder_infos`, `canvases`, `sound_channel_mappings`, `material_colors`, `loudnesses`, `vocal_separations`) | user-media | `insert` | - | - |
