# packages/core/capcut

CapCut 국제판 평문 초안(`draft_info.json`)을 읽고 Fishcut 문서로 변환하며 편집한 결과를 다시 쓴다. `resources.ts`는 파싱한 초안의 자원을 분류한다. `to-document.ts`와 `from-document.ts`는 초안과 Fishcut 문서의 대응을 맡는다.

`draft/`에는 디스크의 초안 폴더를 읽고 쓰는 코덱, 편집을 초안에 반영할 때의 판단과 명령 묶음, 동기화와 백업, 해당 시험을 함께 둔다. 브라우저가 사용하는 기본 진입점과 파일 시스템을 사용하는 진입점은 [패키지의 exports](../package.json)에서 구분한다.

## 자원 분류 `resources.ts`

`classifyDraft(draft, { cacheRoots, exists })`는 초안의 `materials`(CapCut 초안의 에셋 목록, 키별 배열) 항목마다 기록(`ResourceRecord`) 하나를 만들고, 항목이 가리키는 파일이나 id(글꼴, 되감기 파일, 안쪽 복합 초안 등)마다 기록을 더한다. 디스크를 읽지 않는다: 파일이 있는지는 호출하는 쪽이 `exists`로 알려 준다(스크립트는 `node:fs`의 `existsSync`).

| 분류 | 뜻 |
|---|---|
| `rendered` | 초안의 숫자만으로 Fishcut이 그린다(속도, 음량, 변형, 색 조정, 기본 마스크, 글자 서식). 꺼져 있거나 값이 0이라 그릴 것이 없는 항목도 여기다 |
| `local-cache` | 이 Mac의 CapCut 캐시나 앱 번들에 파일이 있고 Fishcut이 그 파일로 그린다(LUT, 필터, 글꼴, 정지 스티커, 음악, 효과음, 코어 프리셋이 있는 애니메이션). 이 사용자의 렌더에만 쓰고 옮기거나 다시 배포하지 않는다. 파일이 캐시에 있어도 Fishcut이 그리지 않는 종류는 `not-supported`다(#1483) |
| `user-media` | 사용자의 영상, 사진, 오디오 파일(또는 CapCut이 초안 폴더에 써 둔 녹음과 읽어 주기 결과). `present`가 이 Mac에 파일이 있는지 알린다. 초안 폴더 안 파일은 `present: null`(스냅샷은 미디어를 복사하지 않는다) |
| `not-supported` | 그리지 못한다. `reason`이 이유이고 `docs/capcut/unsupported.md`가 종류별로 적는다 |

- 기록마다 `feature`가 있다. `docs/capcut/feature-table.md`의 `id`와 같다(시험이 맞는지 본다).
- 경로가 어디를 가리키는지(`cachePlace`)는 `cache-place.ts` 하나다. 분류기와 가져오기(애니메이션 번들, `animation.ts`)가 같이 묻는다. 미디어 파일이 CapCut 캐시 파일인지(`inCapcutCache`, 적힌 경로가 `cacheRoots` 밑이고 파일이 있음. `locate`의 표지 글자는 세지 않는다)도 여기 하나이고, 분류기(`local-cache`), 가져오기의 출처 표시(`CAPCUT_CACHE_PROVIDER`), `capcut import`의 링크가 같이 묻는다(#1484). 분류기에서 떼어 둔 것은 `animation.ts`가 분류기를 import하지 않게 해서 import 순환(분류기 -> `unmapped.ts` -> `mapping.ts` -> `animation.ts`)을 막으려는 것이다.
- `cacheRoots`는 `User Data` 폴더, 앱의 `Contents` 폴더, 컨테이너의 `Library/Fonts` 폴더다. 기본 목록(`lut-files.ts`의 `defaultCacheRoots`)은 `User Data`를 두 철자로 둔다: `~/Movies/CapCut/User Data`와, 샌드박스 앱이 초안에 적는 컨테이너 쪽 철자(`~/Library/Containers/com.lemon.lvoverseas/Data/Movies/...`, 그 `Movies`는 `~/Movies`로 가는 링크)다. 적힌 경로가 루트 밑인지 묻는 `inCapcutCache`에 둘 다 필요하다. 초안 경로가 `/User Data/`, `.app/Contents/`, `/Library/Fonts/`를 지나면 그 뒤를 각 루트 밑에서도 찾는다(다른 사용자 이름의 Mac에서 쓴 초안도 풀린다). 예외는 가져오기가 미디어 파일로 여는 것(음악, 효과음, 스티커 그림, 캐시의 영상과 사진)이다. 가져오기는 그 경로를 초안에 적힌 그대로 열므로(`media-check.ts`의 `locateMedia`), 적힌 경로에 파일이 없으면 이 Mac의 CapCut 폴더에 같은 파일이 있어도 `not-supported`(`import opens the path as written ...`)다(#1484). 경로 칸 하나에 `;`로 이은 목록(LUT)은 모든 파일이 있어야 `local-cache`다.
- "그린다"는 가져오기를 따른다. 색 조정 종류와 마스크 모양은 `look.ts`의 `ADJUST_TYPES`, `MASK_TYPES`, `LUT_ENTRY_TYPES`를 그대로 읽고, LUT와 필터는 `lutRelPath`가 경로를 주는 것(`User Data` 밑)이고 조각이 혼자 가리키는 첫 룩업이거나 필터 트랙 조각의 `material_id`인 것만 그린다(`lookupUses`, 가져오기가 조각에 주는 항목과 `look.ts`의 `lutEntryOf`를 따른다). 스티커 파일은 선택 옵션 `stillPicture`(가져오기처럼 열어 그림 크기를 읽을 수 있는지, `capcut resources`가 넘긴다)가 거짓이면 그리지 않는다. 가져오기가 읽지 않는 종류(전환, 영상 효과, 글자 효과, 글자 조합 묶음, 움직이는 스티커, 그 밖의 마스크 모양, 곡선, 색 휠, 크로마 키, 음높이 항목, `ADJUST_NOT_DRAWN`의 조정)는 `not-supported`이고, 캐시 번들이면 이유가 `<무엇> is not drawn by Fishcut (in this Mac's CapCut cache)`처럼 파일이 어디 있는지 함께 말한다. `resources.test.ts`가 색 조정 종류, 마스크 모양, LUT와 필터, 위의 그리지 않는 종류마다 항목 하나를 조각에 붙여 가져와 보고, 조각이 바뀌는지(그린다)와 분류가 맞는지 본다. 가져오기가 새 종류를 읽게 되면 그 시험이 실패하므로 분류기도 같이 고친다.
- 키별 규칙은 `HANDLERS`(`KNOWN_KINDS`가 키 목록)다. 규칙이 없는 키에 항목이 있으면 `not-supported`, 이유 `unknown kind <키>`이므로 미분류는 늘 0이고 새 키는 눈에 띈다. `drafts`(복합 조각)의 안쪽 초안은 키 앞에 `drafts/`를 붙여 같은 규칙으로 센다. 복합 조각의 그림 항목, `drafts` 항목, `draft_file_path`의 분류는 가져오기와 같은 판정(`unmapped.ts`의 `compoundVerdicts`)을 따른다.
- 꺼져 있거나 값이 없는 구조(소음 제거 꺼짐, 비어 있는 애니메이션 목록, 값 0인 영상 테두리)는 기록을 만들지 않거나 `rendered`(그릴 것 없음)로 센다.
- `dangling`은 조각의 `material_id`와 `extra_material_refs`가 가리키는 항목이 없는 개수다.
- `summarize`는 분류별, 키별, `not-supported` 이유별 개수를 센다.

## 초안 코덱 (행 5 A부)

루트 값의 깊이를 0으로 세어 깊이 512까지 초안 JSON을 읽는다. 그보다 깊은 값은 파싱 오류로 알린다. 읽은 트리를 그대로 쓰면 `쓴 바이트 == 읽은 바이트`를 지킨다. `./fishcut capcut proof --ac 1`이 스냅샷의 모든 파일에서 확인한다(`changed=0 lost_fields=0`).

| 파일 | 하는 일 |
|---|---|
| `json-lossless.ts` | 무손실 JSON. 숫자와 문자열은 쓴 글자 그대로(`1.0`과 `1`, 지수, `-0`, `\u` 이스케이프, `\/`), 키 순서와 중복 키, 모든 공백과 끝 줄바꿈을 트리에 둔다. `parseJson`/`serializeJson`, 값만 보는 `toJs`, 안전한 정수 범위를 넘거나 Number로 읽고 다시 썼을 때 십진값이 달라지는 숫자를 찾는 `unsafeNumbers`, 정규 비교용 `canonicalJson`(키 정렬, 공백과 숫자 표기 무시), 철자를 지키는 `setStringMember`. 순수 모듈이라 `index.ts`에서 내보낸다 |
| `codecs/` | 형식 세대마다 모듈 하나. `gen1.ts`는 국제판 8.5.0-10.0.0(`new_version` 167-197, `version` 360000). 8.5.0부터 10.0.0까지 배치가 같아 한 세대로 둔다(버전마다 달라진 칸은 `docs/capcut/field-map.md`의 「CapCut 9.9.0 (new_version 195)」과 「CapCut 10.0.0 (new_version 197)」). `registry.ts`의 `codecFor`가 고른다 |
| `version.ts` | `draft_info.json`에서 `last_modified_platform.app_version`, `platform.app_version`, `new_version`, `version`을 읽는다 |
| `draft/draft-folder.ts` | `readDraftFolder`, `writeDraftFolder`, `replaceTimeline`, `isCodecJsonPath`, `jsonOf`. `node:fs`를 쓰므로 `@fishcut/core/capcut/draft-folder`로 따로 부른다 |
| `draft/draft-write-in-place.ts` | `writeDraftInPlace`, `draftInPlaceWritable`. 기록의 첫 쓰기 뒤 쓰기가 바뀌는 파일만 초안에 제자리로 쓴다(아래 「제자리 쓰기」). Node 전용 |
| `draft/draft-check.ts` | `checkDraft(폴더, {mediaRoots, scratchRoots})`: 초안 넘김 점검(단어장, #2444). 쓴 초안을 CapCut이 열 수 있는지를 파일만 읽어 점검하고 점검마다 한 줄(`CheckLine`: `id`, `ok`, `text`, `details`)을 낸다. 루트 `draft_info.json`의 `id`가 기준이고 `Timelines/<id>/` 폴더, 그 안 `draft_info.json`의 `id`, `Timelines/project.json`의 `main_timeline_id`, `timeline_layout.json`의 `dockItems[].timelineIds`가 같은 값이어야 한다. 루트 파일과 `Timelines/<id>/draft_info.json`의 `videos`, `audios`, `stickers` 항목의 `path`는 있는 파일이어야 하고 임시 폴더(`temporaryFolders`)나 다른 초안(`draft_info.json`이나 `draft_content.json`이 있는 위쪽 폴더) 안이면 안 되며, 미디어 폴더를 주면 초안이나 그 폴더 안이어야 한다. 읽는 규칙은 `media-check.ts`의 자리표시 접두어(`PLACEHOLDER`)를 쓰지만 가져오기의 확장자, `..`, 링크 규칙과 ffprobe 내용 검사는 쓰지 않는다. `draft-check-fixture.ts`는 시험이 쓰는 합성 초안이다. Node 전용(`@fishcut/core/capcut/draft-check`) |

- 초안 폴더 구성(전 초안 공통): 루트 `draft_info.json`은 `Timelines/<main_timeline_id>/draft_info.json`의 바이트 사본(`rootMirrorsTimeline`), `Timelines/project.json`이 `main_timeline_id`를 가진다. `draft_meta_info.json`은 앱 목록용(`draft_name`, `draft_fold_path`, `draft_root_path`, `tm_draft_modified`)이다. 읽을 때 트리로 여는 JSON은 코덱이 이름으로 읽거나 쓰는 파일뿐이다(`isCodecJsonPath`): 루트 `draft_info.json`, `Timelines/project.json`, `Timelines/<id>/draft_info.json`, `draft_meta_info.json`, `fishcut.json`. 코덱이 쓰는 JSON 파일은 이 가운데 주 타임라인과 그 루트 사본, `draft_meta_info.json`, `fishcut.json`이고 다른 JSON 파일은 쓰지 않는다. 그 밖의 모든 파일(표지, 미디어, `draft_settings`(ini), `.dat`, 그리고 CapCut의 캐시 폴더 `matting/`처럼 확장자 없이 JSON 모양인 파일 수만 개)은 열지도 파싱하지도 않고 `raw`로 원본 경로만 들고 있다가 쓸 때 그대로 복사한다(#1717. 실제 초안은 `matting/`에 JSON 모양 파일 14,153개가 있어 읽기와 쓰기마다 모두 파싱해 다시 찍었다). 추적 데이터(`materials/videoTracking/<id>/data.json`)처럼 이름으로 읽는 파일은 `jsonOf`가 처음 찾을 때 연다. 이 목록이 코덱과 어긋나면(코덱이 새 JSON 파일을 쓰는데 목록에 없으면 그 파일의 변경이 쓰기에서 사라진다) `draft/draft-codec-json-set.test.ts`가 실패한다: 합성 초안의 쓰기가 내는 JSON 파일이 모두 목록에 있는지와, 코드에서 JSON 파일 항목을 만드는 자리(`from-document.ts`, `draft/draft-folder.ts`)가 목록에 있는 경로만 쓰는지 본다. `readDraftFolder`에 `allJson: true`를 주면 예전처럼 모든 파일을 열어 JSON 모양인 것을 트리로 둔다(`./fishcut capcut proof --ac 1`이 모든 파일을 견주려고 쓴다).
- 열어 본 파일이 JSON 모양이어도 파싱이 안 되거나 다시 찍은 결과가 다르면 `raw`로 들고 `note`에 이유를 남긴다(코덱이 읽는 파일, 또는 `allJson`). 스냅샷에서는 `draft_settings`(`[General]`로 시작하는 ini)만 해당한다. 열지 않은 파일은 `note`가 없다.
- 읽기: 평문 `draft_info.json`이 없거나(암호화, 손상) 버전을 아는 코덱이 없으면 `DraftReadError`. `allowUnknownVersion`이면 코덱 없이 그대로 싣는다.
- 쓰기: 새 폴더로만 쓴다(임시 폴더에 쓴 뒤 이름 바꾸기). 원본 폴더는 건드리지 않는다. 이미 있는 초안, 비어 있지 않은 폴더, 원본과 겹치는 경로는 `DraftWriteRefused`. CapCut 초안 폴더(`.../com.lveditor.draft/`) 바로 아래의 제작 초안은 `fishcut-yymmdd-주제`로 새로 만든다. 사본에는 초안 ID, 타임라인 ID, 프로젝트 ID(`Timelines/project.json`의 `id`)를 새로 부여한다(`freshDraftIds`). 같은 ID를 가진 초안이 둘 이상이면 CapCut이 구별하지 못한다(#1441). 시험 초안은 `fishcut-test-*`를 쓰며 시험 초안만 `replace`로 바꿀 수 있다. `relocateMeta`는 `draft_meta_info.json`의 이름과 경로 세 줄만 새 위치로 고친다(기본은 끔, 끄면 바이트 그대로). 폴더를 바꿔치기하는 쓰기(`inPlace` 옵션)가 잠시 비켜 두는 초안은 `.<이름>.fishcut-old-<pid>-<임의 값>`이고, 쓰기가 중간에 멈추면 그대로 남는다. 백업 없이 제자리로 쓰는 쓰기(아래 「제자리 쓰기」)가 바꿀 파일을 비켜 두는 `.<이름>.fishcut-aside-<pid>-<임의 값>`도 같다. `leftoverOldFolders(초안)`이 그런 폴더를 찾는다: pid의 프로세스가 없거나, 이 프로세스의 것이거나(쓰기는 동기라 지금 쓰는 중일 수 없다), pid 없는 옛 이름(`.<이름>.fishcut-old`)이면 남은 것이다. 살아 있는 다른 프로세스의 것은 쓰는 중일 수 있어 넣지 않는다. 찾기만 하고 지우거나 옮기지 않는다(CLI 경고와 데몬 `draft_leftover` 이벤트가 알린다).
- 정규 비교: 바이트 같음이 기본이고, 달라지는 파일이 생기면 `canonicalJson`(키 정렬, 값 비교)으로 같은지 본다. AC-1 출력의 `canonical_only`가 그 개수다(지금 0).

## 문서와의 대응과 쓰기 (행 5 B부)

초안 폴더 하나가 코어 문서 하나가 되고, 문서를 편집한 뒤 같은 초안 폴더 모양으로 되돌아간다. 칸 하나하나의 대응은 `docs/capcut/field-map.md`가 정본이다(여기에 되풀이하지 않는다).

| 파일 | 하는 일 |
|---|---|
| `to-document.ts` | `draftToDocument(draft, {media})`: 초안 -> 검증을 통과한 문서. `media`가 미디어 파일을 찾아 주고(없으면 `undefined`), 못 찾은 영상과 오디오, 코어가 그리지 못하는 항목, 코어 검사가 거절한 조각은 종류 `capcut`이 된다. 한 트랙에서 시간이 겹치는 두 조각은 종류를 바꿔도 겹침이 남아 초안을 읽지 못하고, `DraftImportError`가 트랙(번호, id, 이름), 두 조각 id, 시각(µs)을 한 줄로 알린다(조각 10쌍까지, 나머지는 개수. #1718) |
| `from-document.ts` | `documentToDraft(doc, source)`: 문서 -> 새 초안(메모리). `source`는 문서를 가져온 초안(철자 기증자)이다. 바뀐 칸만 새로 쓰고 나머지는 바이트 그대로 낸다 |
| `spell.ts` | 값 트리를 기증자 트리처럼 쓴다: 같은 값은 기증자의 노드를 그대로, 다른 값은 기증자의 키 순서와 숫자 철자(`2` 자리에 `1.0`이 있었으면 `2.0`)를 따른다 |
| `readable-media.ts`, `readable-media.json` | Fishcut이 쓰는 초안의 미디어가 있어야 할 곳(#1294). CapCut(Mac)은 샌드박스라 파일 선택기 없이 `~/Movies` 아래만 읽는다. 그 밖의 파일은 초안 폴더의 `Resources/fishcut-media/`로 복사하고 CapCut의 초안 경로 형식(`##_draftpath_placeholder_<id>_##/...`)으로 적는다. `mustCopyIn`, `draftPath`가 그 규칙이고, 값(자리표시 id, 폴더, 읽는 곳)은 JSON 하나이며 시험 초안 빌더(`scripts/capcut-proof/testset/build-drafts.py`)도 읽는다. 사용자가 만든 초안은 읽기만 하고 다시 쓰지 않는다(AC-1 changed=0). 시험은 `FISHCUT_CAPCUT_READABLE_ROOTS`로 읽는 곳을 바꾼다 |
| `draft-sounds.ts` | 초안이 재생하는 소리와 그 출처(단어장 "소리 기록", "초안 연결", #1533). `draftAudiosOf`(조각이 재생하는 `materials.audios` 항목, 자리표시 경로를 절대 경로로), `soundRecordOf`(sha256으로 레퍼런스, 소리 검색 출처 기록, 로컬 효과음 키트를 알아본다), `parseKitManifest`, `kitManifestPath`(위치 규칙은 `scripts/tools/local-sounds.json`과 같고 시험이 맞는지 본다). 순수 모듈이고 파일은 부르는 쪽(`apps/cli/src/capcut-edit/provenance.ts`)이 읽는다 |
| `namespace.ts` | `fishcut.json` (Fishcut 고유 값), 파일 모양은 이 파일 머리말과 field-map.md |
| `obj.ts` | JSON 객체 판별과 유한수 읽기(`isObj`, `asObj`, `asInt`, `num`). 대응 함수들이 같이 쓰는 말단 모듈이라 `mapping.ts`가 import하는 `picture.ts`, `text.ts`도 import 순환 없이 쓴다 |
| `mapping.ts`, `ids.ts` | 공통 대응 함수(CapCut 9.8 내보내기에서 잰 페이드 곡선 규칙 `capcutFadeCurve` 포함), 파생 id(대문자 UUID) |
| `picture.ts` | 영상, 사진 조각의 배치(`clip`, 에셋 `crop`, 메인 트랙 배경 채우기) <-> 코어 칸. 읽기(`pictureProps`)와 쓰기(`pictureClip`, `fillEntry`)가 같은 식을 쓴다(행 9) |
| `motion.ts` | 영상, 사진 조각의 키프레임(`common_keyframes`) <-> 코어 키프레임 칸. 원본 시각 -> 조각 시각, 손잡이 -> 베지어. 읽기(`keyframesOf`)와 쓰기(`commonKeyframesOf`)가 같은 식을 쓴다(행 12) |
| `animation.ts`, `animations.json`, `animation-rows.ts` | 영상, 사진, 글자 조각의 애니메이션(`material_animations`) <-> 코어 애니메이션 칸. 옮기는 CapCut 번들과 코어 프리셋의 목록은 `animations.json`(행 12). 글자의 새 움직임은 CapCut의 글자 모양(`material_type` `sticker`)으로 쓴다(#1441). `writableAnimations`는 작성기가 새로 만들 수 있는 프리셋(이름이 있고 번들이 캐시에 있음)이다 |
| `layers.ts` | 조각마다의 `render_index` -> 트랙 `layer`(겹치는 조각 쌍을 지키는 위상 정렬, 지킬 수 없는 쌍의 수). `draftLayers`가 초안 트랙 목록을 그 입력으로 바꾼다 |
| `document.ts` | 위 모듈의 노드 전용 진입점(`@fishcut/core/capcut/document`). `index.ts`는 웹 번들에 들어가므로 `node:crypto`와 `node:fs` 모듈을 내보내지 않는다 |
| `synthetic-drafts.ts`, `fixtures/` | 합성 초안 3개(전부 가짜 값: 기본, 빈 초안, 복합 조각 `synthetic-compound`)와 그 생성기. `fixtures/`는 생성기 출력과 같아야 한다(`fixtures.test.ts`) |

- 쓰기의 규칙: 코어 값이 기준 사본(`capcut` 칸의 원문)을 옮긴 값과 같으면 원문, 다르면 새 값. 코어가 만든 조각(나누기)은 새 대문자 UUID와 딸린 항목의 자기 사본을 받는다. 지운 조각의 딸린 항목은 같이 사라진다.
- 쓰지 못하는 문서(CapCut 항목이 없는 종류의 조각, 새 트랙, `capcut` 칸이 없는 새 조각)는 `DraftWriteUnsupported`로 원인을 모두 알리며 거절한다. 삽입 행(행 16)이 새 조각 만들기를 맡는다.
- 알려진 한계: 쓴 초안을 CapCut 앱이 여는지는 이 행에서 확인하지 않았다(앱 조작은 행 16의 증거로 한다). `Timelines/<id>/draft_info.json.bak`, `template.tmp`는 CapCut이 다시 만드는 파일이라 원본 그대로 복사한다.
- 이전 `fishcut.json`의 보조 트랙 배경이 삭제된 이미지나 이미지 외 에셋을 가리키면 가져올 때 그 참조만 비운다. 원래 영상이나 사진은 그대로 그리며 다시 내보내도 CapCut 타임라인의 원본 필드를 보존한다.
- 가져오기 보고서(`ImportReport`)는 종류 `capcut`이 된 조각과 이유 말고도, 그려지지만 CapCut 값을 아직 따르지 않는 것(`undrawn`: 키프레임, 그림 배경)과 한 트랙 순서로 지키지 못한 그리기 순서 쌍(`layerConflicts`)을 센다.
- 속도가 일정하지 않거나 원본 시각을 정수로 반올림한 분할 조각은 Fishcut 재생에 쓰는 원래 시간 대응을 `fishcut.json`의 `segments.<id>.source_clock`에 둔다. 같은 조각의 원본 구간, 목표 길이, CapCut 에셋 ID, 역재생, 속도와 속도 에셋가 쓰기 시점과 같을 때만 복원한다. 타임라인에서 위치만 옮기면 유지하고, CapCut에서 원본 구간이나 속도를 고치면 그 편집을 따른다. 기본 1배속을 나눠 원래 대응을 정확히 나타낼 수 있으면 이 칸은 생기지 않는다. 제자리 쓰기 판정에서 이 값은 `setting`이다.
- 복합 조각(`materials.drafts`, #1368): 그릴지는 `unmapped.ts`의 `compoundVerdict` 하나가 정하고 분류기, 가져오기, 쓰기가 모두 그 판정을 쓴다. 그린다고 판정하면 항목의 `draft`를 같은 읽기로 한 번 더 읽어 종류 `compound` 에셋의 `timeline`으로 두고, 안쪽 에셋은 문서의 `assets`에 같이 넣는다. 바깥 조각은 영상 조각처럼 쓰고 `drafts` 항목과 `subdraft/` 파일은 원문 그대로 둔다. 새 복합 조각(나누기, 복사, `compound make`)은 9.8.0 표본이 없어 거절한다. 규칙은 field-map.md "복합 조각", 시험은 `compound.test.ts`.
- 원본 영상 파일이 이 Mac에 없는 조각은 종류 `capcut`으로 가져온다(결정과 이유는 field-map.md).

## 가져오기와 쓰기 명령

```bash
./fishcut capcut import <초안 폴더> --out <프로젝트 폴더>   # document.json + media/ + capcut-source/
./fishcut capcut write <프로젝트 폴더> --out <초안 폴더> [--name <영상 이름>]
```

프로젝트 폴더는 데몬이 여는 모양(`document.json`)이다. `capcut-source/`는 가져온 초안의 사본(쓰기의 철자 기증자)이고, `media/`는 이 Mac에 있는 미디어를 복사해 해시한 것이다. 이 Mac의 CapCut 캐시에 있는 미디어 파일(음악, 정지 스티커 그림 등, `inCapcutCache`)은 같은 검사를 거친 뒤, 그 실제 경로가 캐시 루트의 실제 경로 밑이면 복사하지 않고 `media/capcut-cache/`에 링크로 걸며, 에셋에 출처 `capcut.cache`가 붙고 프로젝트 묶음에서 빠진다(#1484, `docs/capcut/field-map.md`의 "종류" 아래). CapCut이 캐시를 비우면 그 링크는 끊긴다. 쓰기는 새 폴더만 만들고 CapCut 초안 폴더 안에는 `fishcut-test-*`만 허용한다. 데몬을 거친 편집(`apply`)은 임시 데이터 폴더(`--data-dir`)로 확인했다(`apps/cli/test/capcut-draft.test.ts`는 데몬 없이 파일만 본다).

## 가져오기는 미디어만 복사한다 (#1321)

초안은 믿지 않는 입력이다(초안과 템플릿은 공유된다). 만든 사람이 아무 로컬 파일(키, 문서)이나 "미디어 경로"로 적어 둘 수 있으므로 `capcut import`는 `media-check.ts`를 모두 통과한 파일만 프로젝트로 복사한다.

1. 초안 폴더 안 경로(`##_draftpath_placeholder_..##/x`, 상대 경로)는 `realpath`로 풀고 초안 폴더의 `realpath` 안에 있어야 한다. `..`와 폴더 밖으로 나가는 심볼릭 링크는 거절한다(초안 폴더를 읽을 때 심볼릭 링크는 이미 거절한다).
2. 절대 경로는 `realpath`가 일반 파일이고 확장자가 허용 목록(`media-extensions.ts`의 `VIDEO_EXTENSIONS`, `AUDIO_EXTENSIONS`, `IMAGE_EXTENSIONS`)에 있어야 한다. 링크는 대상의 확장자로 본다.
3. 내용이 맞아야 한다. 사진은 첫 바이트(PNG, JPEG, GIF, WebP, BMP, TIFF, HEIF), 영상과 오디오는 고정 ffprobe가 그 종류의 스트림을 찾아야 한다. ffprobe가 없으면 거절한다(닫는 쪽으로 실패). 내용 검사는 원본이 아니라 프로젝트 안에 만든 사본에 하고, 통과하지 못한 사본은 지운다(검사와 복사 사이에 파일이 바뀌어도 못 들어온다). 이 Mac의 CapCut 캐시 파일은 검사한 사본 대신 원본으로 가는 링크를 두므로, 검사 뒤 CapCut 폴더 안에서 그 파일이 바뀌면 프로젝트는 바뀐 파일을 읽는다(위치 정보의 sha256은 검사한 바이트의 것이다, #1484).

통과하지 못한 미디어는 복사하지 않고 그 조각은 종류 `capcut`이 되며 이유는 `not-supported: media rejected <이유>`다. `import`는 건너뛴 목록을 출력하고(`media_rejected=N`), `capcut resources`는 같은 이유를 `not-supported` 줄로 보인다(`rejectionOf`). 쓰기 쪽: 파일 경로는 초안 폴더를 걷는 데서만 나오고(심볼릭 링크는 읽을 때 거절) 쓰기 전에 상대 경로이고 `..`가 없는지 다시 본다. 프로젝트 안 미디어 이름은 해시와 정리한 파일 이름이다. `fishcut.json`은 파일 경로를 담지 않는다.

## 돌리기

```bash
./fishcut capcut resources <초안 폴더 | draft_info.json> [--json]   # 자원마다 한 줄과 분류별 개수
./fishcut capcut loudness <초안 폴더 | draft_info.json> [--json]    # 렌더 없이 다시 섞은 믹스의 통합 음량, 음량 범위, true peak(전체, 트랙, 조각별). CapCut 내보내기를 잰 값이 아니다(apps/cli/README.md)
./fishcut capcut check <초안 폴더>... [--media-root <폴더>]... [--json]           # 넘기기 전 점검(#2444): 타임라인 id 다섯 곳이 같은 값인지, 미디어 경로가 있는 파일이고 임시 폴더나 다른 초안 안이 아닌지. 파일만 읽는다. 종료 코드 0/1/2(apps/cli/README.md)
./fishcut capcut proof --ac 1                                      # 스냅샷 전체와 합성 초안: 읽기 -> (원문 단계) 쓰기, 읽기 -> 코어 문서 -> 쓰기. 파일마다 바이트 비교, 둘 다 changed=0 lost_fields=0이면 PASS
./fishcut capcut proof --ac 3                                      # 최신 스냅샷 전체: 미분류 0, 지원 안 함 종류가 unsupported.md에 있음
bun test packages/core/capcut apps/cli/test/capcut-resources.test.ts
```

스냅샷은 `scripts/capcut-proof/snapshot.py`가 만든다(`FISHCUT_CAPCUT_SNAPSHOT_DIR`, 기본은 research 루트(`packages/core/research-root.ts`)의 `capcut-snapshot`).

## 규칙을 바꿀 때

분류는 가져오기가 그리는 것을 따른다. 가져오기가 어떤 종류를 새로 읽거나 그만 읽으면 `resources.test.ts`의 가져오기 대조 시험이 실패한다. 그때 `HANDLERS`, `docs/capcut/feature-table.md`, `docs/capcut/unsupported.md`를 같이 고친다. 새 기능 id는 기능 표에도 줄을 더한다.

## 편집 명령 (행 15)

`./fishcut capcut <묶음> <동사> <초안 폴더>`가 이 모듈 위에서 초안 폴더를 고친다: 읽기 -> 코어 명령(데몬의 그 초안 기록에 한 항목) -> 쓰기 -> 다시 읽어 대조. 새 조각을 넣는 명령도 같은 길이고 초안 JSON 트리를 따로 고치는 길은 없다(#1370). 설계와 안전 규칙은 `apps/cli/README.md`의 「capcut 편집 명령」이 정본이다. `writeDraftFolder`가 `inPlace` 옵션(제자리 교체, 옛 폴더를 남겨 둔 채 바꿔치기)과 `checkTarget` 내보내기를 갖는다. `inPlace`는 백업과 CapCut 열림 검사를 끝낸 호출자만 쓴다. 새 폴더에 쓸 때(`inPlace` 아님) 루트의 `.locked`는 복사하지 않고, `backupDraft`도 복사하지 않는다(#1503). 초안에 쓰는 길은 아래 `syncDraft` 하나다.

## 초안 프로젝트 `draft/draft-sync.ts` (#1376)

초안 프로젝트는 CapCut 초안 하나의 기록을 가진 Fishcut 프로젝트 폴더다(`<data-dir>/capcut-drafts/<초안 경로 sha256 앞 16자>/`). 데몬이 다른 프로젝트처럼 그 문서의 주인이고(만들고 다시 시작하는 것도 데몬이다: `POST /api/capcut/draft-project`, `apps/server/README.md`), 기록이 확정하는 모든 변화를 이 모듈이 초안에 쓴다. 화면에서 고친 것과 `./fishcut capcut`이 같은 길이다.

열린 초안인지 보는 규칙(`draftOpenState`)은 `.locked`와 `lsof +D`가 찾은 프로세스(`{pid, command}`, `Holder`)로 정한다. 프로세스는 `lsof -F pc`의 명령 이름과 함께 거절 문장에 `pid (명령 이름)`으로 적힌다. macOS의 Spotlight 인덱서(`INDEXER_COMMANDS`: `mdworker`, `mdworker_shared`, `mds`, `mds_stores`)만 잡고 있고 `.locked`가 없으면 `draftOpenState`는 `indexersOnly`를 붙여 알리고, 기다릴 수 있는 호출자가 `INDEXER_POLL_MS`마다 `INDEXER_WAIT_MS`까지 다시 본다(#1513): 막아도 되는 CLI는 `draftOpenStateSettled`, 데몬의 쓰기 앞 `lsof`는 이벤트 루프를 막지 않는 `draftHolders`가 한다. 그 밖의 모든 경우(`.locked`, 다른 프로세스, `lsof` 답 없음)는 바로 거절한다. 시간 안에 놓지 않으면 `syncDraft`는 `draft_open`으로 거절하되 인덱서만 잡고 있다고 알린다. 사용자 관점의 설명은 `apps/cli/README.md`의 「쓰기 안전」이다.

macOS 데몬은 시스템 `/usr/sbin/lsof`를 쓸 때 한 초안의 재귀 검사를 두 프로세스에 나눌 수 있다. 한쪽은 `ps`가 준 PID 일부를, 다른 쪽은 그 PID를 제외한 모든 프로세스를 검사하므로 목록을 읽은 뒤 생긴 프로세스도 대상이다. 두 검사 모두 `+D`로 같은 트리를 살핀다. 진단 메시지 없이 종료 코드 1로 끝나면 일치한 PID만 사용한다. 어느 쪽이든 표준 오류에 진단 메시지를 쓰거나 검사에 실패하면 보유 여부를 모르는 것으로 처리하고 쓰기를 거절한다. 동시에 여러 초안을 확인할 때는 한 건만 나눠 실행한다. CLI의 동기 검사, 사용자 지정 `lsof`, PID 목록을 얻지 못한 경우에는 한 번에 전체를 확인한다.

| 파일 | 내용 |
|---|---|
| `document.json` | 초안을 코어 문서로 옮긴 것(데몬 소유) |
| `link.json` | 쓰는 초안 폴더, 그 초안의 타임라인 파일을 Fishcut이 마지막으로 썼을 때(또는 가져올 때)의 sha256, 초안 자신의 문서 id, 아직 쓰지 않은 `--out` 초안이면 읽어 올 원본. 칸을 정하는 곳은 `draftLinkOf` 하나다(#1516): 시작(`startDraftProject`), 데몬의 다시 시작, 쓰기(`syncDraft`)가 모두 이 함수로 만든다 |
| `edit.lock` | 초안을 쓰거나 기록을 새로 시작하는 프로세스(데몬. `cover set`의 표지도 데몬이 쓴다, #1516)의 pid. 살아 있으면 `draft_busy`, 없으면 넘겨받는다. 넘겨받기는 한 번에 한 프로세스만 한다: `edit.lock.break`를 같은 방식으로 만든 프로세스가 그 아래에서 잠금을 다시 읽어 아직 죽은 잠금일 때만 지운다(그동안 다른 프로세스는 `draft_busy`). 넘겨받던 프로세스가 죽어 `edit.lock.break`가 남은 순간에 두 프로세스가 겹치면 둘 다 잠금을 잡을 수 있다(남은 break 파일을 지우는 일은 지키지 않는다). 읽는 사이 잠금이 사라지면 다시 시도하고, 시도가 다하면 `draft_busy`다. pid를 먼저 쓴 파일을 제자리에 거는(link) 방식이라 pid 없는 잠금이 생기지 않고(하드 링크가 없는 볼륨에서는 배타적 만들기로 대신한다), pid 없는 잠금은 10초 안이면 쓰는 중(`draft_busy`), 그보다 오래되면 남은 것으로 본다 |
| `backups/` | 화면 쓰기(데몬 세션마다 첫 쓰기)와 `./fishcut capcut` 제자리 쓰기(편집, `undo`, `redo`, `cover set`마다)의 백업. 기록의 첫 쓰기(시작 백업)와 `cover set`은 초안 전체를 담고, 그 뒤 쓰기의 백업은 그 쓰기가 바꾸거나 지우는 파일만 담는 부분 백업(이름 끝 `-partial`)이다(아래 「부분 백업과 되돌리기」). 가장 새 5개(`PROJECT_BACKUPS_KEPT`, 전체 백업과 부분 백업을 함께 센다)만 두고 오래된 것은 지운다(`pruneProjectBackups`). 기록이 시작된 뒤 초안을 처음 쓰는 쓰기(데몬이 `start`로 알린다. 단어장 「시작 백업」)의 백업은 시작 백업(이름 끝 `-start`)이고, 쓰기가 끝난 뒤에 그 이름으로 바꾼다. 따로 가장 새 3개(`PROJECT_START_BACKUPS_KEPT`)를 두고 5개에 세지 않는다. 쓰기가 거절되면 보통 백업으로 남는다. 초안이 이미 문서와 같아 쓸 것이 없어도 그 쓰기면 시작 백업은 만든다(그 뒤의 쓰기는 시작이 아니다). 방금 만든 백업은 시계가 거꾸로 가도 지우지 않는다. 데몬 data 폴더 안이라 Fishcut이 만든 백업만 있다. 초안 옆의 백업(예전 CLI가 남긴 것)과 `--backup-dir` 폴더의 백업은 사용자의 것이라 지우지 않는다(#1480) |
| `media/` | 초안 미디어로 가는 링크(`linkDraftMedia`, 복사하지 않음). `locateMedia`가 받는 파일만 걸고, 호출자가 준 폴더(데몬: 프로젝트 폴더) 안이나 Fishcut 프로젝트(`document.json`), 데몬 data 폴더(`daemon.json`) 안의 파일은 걸지 않는다 |
| `fonts/` | 초안의 글자를 그리는 글꼴 파일의 사본(`keepDraftFonts`, #2712). 화면과 내보내기는 이 폴더의 파일로 그린다. 규칙은 아래 「글자, 자막, 스티커」의 「초안 프로젝트의 글꼴」 |
| `.fishcut/history.json` | 데몬이 두는 기록(`packages/core/history/README.md`의 「디스크에 두기」) |

`syncDraft(projectDir, doc, {backup, backupDir?, files?, reason?, judgeFrom?})`가 쓰는 길 하나다. 잠금을 잡고, 초안의 타임라인 sha256이 `link.json`과 다르면 `draft_changed`(CapCut이 저장한 초안은 덮어쓰지 않는다), CapCut이 열어 두었으면(`.locked`, 파일을 연 프로세스) `draft_open`, `lsof`가 답하지 못했으면(없음, 죽음, 시간 초과. `draftHolders`와 `draftOpenState`가 모름으로 돌려준다) `draft_unchecked`, 대상 검사(`checkTarget`) 거절은 `draft_refused`, 코덱이 못 쓰면 `draft_unsupported`, 초안의 `fishcut.json`을 이 코드가 읽지 못하면(다른 판이나 `schema`, JSON이 아님. 쓰면 그 값이 사라진다) `draft_namespace_unknown`(retryable 아님)으로 아무것도 쓰지 않는다. 문서가 초안 안 경로로 부르는 파일 가운데 초안에 없는 것은 그 쓰기에서 프로젝트의 파일을 복사해 넣는다(`draftCopyIns`: 쓸 때마다 문서에서 다시 정하므로 거절된 쓰기 뒤, 실행 취소 뒤 다시 하기, 데몬을 다시 띄운 뒤에도 같다). 그다음, 백업 전에 초안 쓰기 판단(아래)이 CapCut이 읽지 못하는 설정만 `fishcut.json`에 들어가는 변경을 `draft_unsupported`로 거절하므로 거절은 몇 번이어도 `backups/`를 건드리지 않는다. 초안이 이미 문서와 같으면 쓰지 않는다(`written: false`). 결과의 `warnings`는 판단의 경고다. 그다음 백업(`next-to-draft`: 초안 옆이나 `backupDir`, 초안 전체, 지우지 않음, CLI는 `--backup-dir`에만 쓴다. `project`: `backups/`, 가장 새 5개. `start`면 시작 백업(초안 전체), 그 밖에는 부분 백업이고 `backups/`에 시작 백업이 없을 때만 초안 전체다. `none`. 결과의 `backup_kind`가 `full`이나 `partial`이다), 쓰기, 다시 읽어 대조(`verifyWrittenDraft`: 조각의 트랙, 종류, 시작, 길이, 캔버스, 그림 트랙의 순서, 위치, 배율, 회전, 불투명도, 소리 크기, 좌우, 일정 속도가 들어 있는 조각의 `speed`와 `speeds` 항목 `speed`가 원본/대상 비율과 같은지)를 하고 `link.json`의 sha256을 새 타임라인으로 바꾼다. 대조는 새 폴더를 제자리에 둔 뒤, 옛 폴더를 지우기 전에 한다. 틀리면 옛 폴더를 되돌리고(초안이 없던 자리면 새 폴더를 지우고) `link.json`은 그대로 둔 채 `draft_unverified`로 답한다(`writeDraftFolder`의 `check`). 부분 백업을 만든 쓰기는 새 폴더를 만들지 않고 바뀌는 파일만 초안에 제자리로 쓴다(`writeDraftInPlace`, 아래 「제자리 쓰기」, #1839): 대조는 모든 파일이 제자리에 들어간 뒤에 하고, 틀리면 그 부분 백업으로 되돌린 뒤 같은 `draft_unverified`로 답한다. 되돌리지 못하면 `draft_rollback_failed`(#1857)로 답하고 그 문구가 백업 경로를 말한다. `startDraftProject`는 기록을 새로 시작한다(문서, 연결, 저장한 기록 지우기). 부르는 곳은 데몬이 열지 않은 초안 프로젝트를 시작하는 데몬뿐이다(`apps/server/src/project.ts`의 `openDraftProject`, #1481). 초안 프로젝트 폴더(`draftProjectDir`)와 그 문서 id(`draftProjectDocumentId`)도 이 모듈이 정하고, 데몬과 CLI가 같은 함수를 쓴다. 미디어 찾기(`mediaByStat`), 캐시 읽기(`thisMacCache`, `effectBundleIn`), 열림 검사(`draftOpenState`, 막지 않는 `draftHolders`), 백업(`backupDraft`)도 이 모듈 하나에 있고 CLI가 같은 것을 쓴다. `lsof` 찾기는 초안 크기와 상관없이 약 0.5초라 데몬은 `draftHolders`로 미리 돌리고 그 결과를 `holders`로 넘긴다(`.locked`는 쓰는 순간에 다시 본다). 같은 폴더를 같은 때 찾는 다른 `lsof`(데몬의 다음 요청, 초안을 확인하는 CLI)는 폴더를 훑는 동안 그 폴더를 열어 두므로 연 프로세스로 치지 않는다(`lsof -F pc`의 명령 이름으로 거른다). 전에는 두 찾기가 겹치면 서로를 CapCut으로 보고 `draft_open`으로 거절했다.

## 초안 삭제 `draft/draft-trash.ts` (#2084)

게시를 마친 CapCut 초안 폴더 하나를 macOS 휴지통으로 옮기는 일(단어장 「초안 삭제」)의 코어 쪽이다. 사용자가 이 기능에 한해 `AGENTS.md`의 "AC-5 판정 전까지 CapCut 초안의 제자리 쓰기에 새 기능을 더하지 않는다"의 예외를 정했다(`docs/decisions.md` 2026-12-08). 폴더를 옮기는 일이 "쓰기"가 아니라고 읽은 것이 아니라 예외로 정한 것이다. 저절로 하는 길은 없고, 사람이 초안마다 확인한 한 번의 동작이다. 데몬 쪽 규칙(`complete` 게시 기록, CapCut이 꺼져 있음, 초안이 열려 있지 않음, 휴지통으로 옮기기, 거절 코드)은 `apps/server/README.md`의 「초안 삭제」에 있다.

- `checkTrashTarget(draft)`: `link.json`의 `draft`가 옮겨도 되는 폴더인지 읽기만으로 본다. 아래를 모두 만족해야 `{draft, root}`를 돌려주고, 하나라도 아니거나 파일을 읽을 수 없으면 `DraftTrashRefusal`(`missing`, `target_invalid`, `cloud_synced`)로 거절한다.
    - 폴더 자신이 심볼릭 링크가 아니고 실제 폴더이며, 그 경로의 어느 부분도 심볼릭 링크를 지나지 않는다(`realpath`가 적힌 경로와 같다).
    - 폴더가 이름이 `com.lveditor.draft`인 폴더 바로 아래에 있고, 그 폴더의 `root_meta_info.json`이 읽히며 `root_path`가 그 폴더를 가리킨다(`root_path`는 `realpath`로 견준다).
    - 폴더 안에 읽을 수 있는 객체 `draft_meta_info.json`이 있다.
    - CapCut 클라우드에 올라 있지 않다: `draft_meta_info.json`의 `tm_draft_cloud_entry_id`가 없거나 `null`, `""`, `"0"`, `0`이다.
- 읽기만 한다. CapCut의 목록 `root_meta_info.json`은 쓰지 않고, CapCut 자체 휴지통 `.recycle_bin`도 쓰지 않는다. 알려진 한계: CapCut이 켜진 채 폴더를 밖에서 옮기면 CapCut이 그 항목을 목록에서 지우지 않는다(2026-12-08 시험). 그래서 데몬은 CapCut 프로세스가 있으면 옮기지 않는다. 다시 켠 CapCut은 초안 폴더가 바뀌어 목록을 다시 훑을 때 폴더가 없는 항목을 지운다(2026-12-08 시험 3, `docs/decisions.md`). 켜기만 하고 폴더가 바뀌지 않으면 목록 파일을 다시 쓰지 않았다.
- 기록 `draft-trashed.json`(초안 프로젝트 폴더, `{schema: "fishcut.capcut-draft-trashed", draft, at}`): `writeDraftTrashed`가 임시 파일을 쓰고 이름을 바꿔 쓴다. `readDraftTrashed(projectDir, draft)`는 기록이 그 초안의 것이고 폴더가 지금 없을 때만 기록을 돌려준다. 휴지통에서 되돌려 폴더가 다시 있으면 `undefined`다(기록은 지우지 않아도 뜻을 잃는다).
- `readDraftGround(link, projectDir?)`: 초안이 없고 그 기록이 있으면 `link.source`로 넘어가 초안을 다시 만들지 않고 `draft_missing`("Fishcut이 휴지통으로 옮겼다")으로 거절한다. `syncDraft`와 데몬의 `judgeDraft`가 프로젝트 폴더를 넘긴다.
- 시험: `draft/draft-trash.test.ts`(대상 검사의 모든 거절, 기록, 쓰기 거절).

## 부분 백업과 되돌리기 `draft/draft-backup.ts` (#1717)

배경 지우기를 쓴 초안은 폴더에 CapCut 캐시 `matting/`이 있다. 한 초안이 파일 28,348개, 1.6GB였고 타임라인 JSON은 1MB였다. 편집마다 그 폴더를 통째로 백업하고(clone 복사와 파일 목록 두 번 훑기), 새 폴더로 다시 쓰고, 밀려난 백업을 지워 편집 하나에 약 20초가 걸렸고 `backups/`가 13GB가 됐다. 결정(2026-11-25, `docs/decisions/2026-11.md`): 첫 쓰기만 전체, 이후는 쓰는 파일만.

| 백업 | 담는 것 | 이럴 때 |
|---|---|---|
| 시작 백업 `-start` | 초안 전체 | 기록의 첫 쓰기(`SyncOptions.start`. 정하는 곳은 데몬의 `#writeDraft` 하나다. CLI는 정하지 않는다) |
| 전체 백업(이름 끝 없음) | 초안 전체 | `--backup-dir`(`next-to-draft`), `cover set`(`syncDraft`를 거치지 않는다), 프로젝트의 `backups/`에 시작 백업이 없을 때의 쓰기, 첫 쓰기가 거절된 뒤 남은 백업 |
| 부분 백업 `-partial` | 아래 `files`와 매니페스트 | 그 밖의 `backup: "project"` 쓰기(기록의 첫 쓰기 뒤 편집, `undo`, `redo`, 화면 쓰기) |

- 부분 백업이 시작 백업 없이 초안의 유일한 백업이 되는 길이 있다. 첫 쓰기가 `--backup-dir`로 갔을 때, 오래된 기록이라 시작 백업이 지워졌거나 없을 때다. 그래서 `syncDraft`는 `backups/`에 시작 백업(`backupKeyOf`가 `-start`로 읽는 폴더)이 있을 때만 부분 백업을 만들고, 없으면 그 쓰기도 초안 전체를 백업한다. 이 검사는 기록 하나를 따로 알아보지 못한다(`link.json`에 기록의 시작 백업을 적지 않았다): 이전 기록의 시작 백업이 `backups/`에 남아 있으면 그것도 센다. 새 기록의 첫 쓰기가 `--backup-dir`로 갔고 이전 기록의 시작 백업이 남은 경우가 그렇다. 그 기록의 전체 사본은 사용자가 고른 `--backup-dir`에 있고(지우지 않는다), 그 뒤 쓰기는 부분 백업을 만든다. 시험이 이 동작을 고정한다.
- 폴더(`<이름>.fishcut-backup-<시각>[-k]-partial`)는 초안의 상대 경로를 그대로 두고, 루트에 매니페스트 `fishcut-backup.json`을 먼저 쓴다(복사 도중 멈춰도 전체 백업으로 읽히지 않는다). 전체 백업에는 매니페스트가 없다: 초안과 같은 사본이어야 하고, 매니페스트 없는 폴더가 전체 백업이다.
- 담는 파일(`planPartialBackup(donor, out, changed)`, `files`): `changed`(`DraftPlan.files`, 곧 `changedDraftFiles`의 출력한 JSON이 달라진 파일과 지워지는 파일, 복사해 넣는 파일)에 든 초안의 `kind: "json"` 파일, 그리고 쓰기가 바꾸거나 없애는 raw 파일(출처 `source`가 다른 것, 쓰기 결과에 없는 것. 코덱은 지금 raw 파일을 바꾸지 않아 늘 비어 있다). 쓰기가 바꾸지 않는 JSON은 담지 않는다: 쓰기는 그 파일을 다시 같은 글자로 찍으므로(코덱이 JSON으로 읽는 파일은 다시 찍어도 같은 파일이다) 되돌릴 것이 없다. 배경 지우기 캐시 `matting/`에는 JSON 14,153개가 있는 초안이 있었고, 모든 JSON을 담던 첫 구현은 백업이 14,191개 파일이 되어 편집이 거의 줄지 않았다. 타임라인을 고치는 편집은 보통 `draft_info.json` 둘이다. 파일을 복사한 뒤 크기를 대조한다.
- 매니페스트(`PartialBackupManifest`): `schema`(`fishcut.capcut-draft-backup`), `kind`(`partial`), `draft`(만든 초안 폴더의 실제 경로: 되돌릴 때 다른 초안이면 거절), `files`(담은 파일), `created`(그 쓰기가 더하는 파일: 복사해 넣는 파일, 처음 생기는 `fishcut.json`), `created_dirs`(그 파일 때문에 생기는 폴더. 되돌릴 때 빈 폴더만 지운다. 이미 있던 빈 폴더는 지우지 않는다). 담지 못하는 경로(초안 밖을 가리키거나 `fishcut-backup.json` 자신)가 있으면 `planPartialBackup`이 `undefined`를 돌려주고 그 쓰기는 초안 전체를 백업한다.
- 정리: 보관 개수와 규칙은 그대로다. 시작 백업 가장 새 3개와 따로, 그 밖의 백업 가장 새 5개에 전체 백업과 부분 백업이 함께 들어간다(`backupKeyOf`가 이름 끝 `-partial`을 읽는다). 방금 만든 백업은 시계가 거꾸로 가도 지우지 않는다. 되돌리기는 쓰기마다 한 걸음이다(아래): 가장 오래된 것부터 지우므로 가장 새 백업에서 거슬러 가는 되돌리기는 남은 것만큼 이어지고, 중간 백업이 없어지면(사람이 지움) 그 앞으로는 차례로 되돌릴 수 없어 시작 백업을 쓴다. 같은 초에 만든 백업은 그 초의 가장 높은 번호에 하나를 더한 번호를 받는다(`-2`, `-3` ...). 번호는 보통, `-start`, `-partial` 이름을 함께 세고, 지워서 빈 낮은 번호로 돌아가지 않으므로 이름 순서가 만든 순서와 같다(#1839). 전에는 빈 가장 낮은 번호를 다시 써서 정리가 새 백업을 오래된 것으로 볼 수 있었다. 쓰기가 거절되면(`draft_unverified` 등) 그 백업은 남는다: 초안이 그 쓰기 앞 그대로이므로 되돌려도 달라지는 것이 없고, 전체 백업이 남는 것과 같다.
- 되돌리기(`restoreDraft(backup, draft, {projectDir?, holders?})`, 본체 `restoreFromBackup`): 부분 백업은 `files`를 초안에 놓고 `created`와 빈 `created_dirs`를 지운다. 그 쓰기가 바꾼 것만 되돌리므로 가장 새 백업이 그 쓰기 바로 앞의 초안을 만들고, 더 앞으로는 새 백업부터 하나씩 되돌린다(오래된 백업 하나만 되돌리면 뒤의 쓰기만 바꾼 파일이 남는다). 전체 백업은 폴더를 바꿔치기한다. 모든 복사를 `.<이름>.fishcut-writing-<pid>-<임의 값>`에 만들어 크기를 확인한 뒤에 바꾸고, 바뀌는 파일은 `.<이름>.fishcut-old-<pid>-<임의 값>`에 두었다가 모두 제자리에 들어가면 지운다(도중에 실패하면 되돌리고, 되돌리지 못하면 오류가 그 폴더 경로를 알린다). `.locked`나 `lsof`로 CapCut이 열었으면 `draft_open`, 다른 초안의 백업이나 모자란 백업이나 쓸 수 없는 매니페스트는 `draft_refused`로 거절하고 아무것도 바꾸지 않는다. 누구의 백업인지는 부분 백업이면 매니페스트의 `draft`로, 전체 백업이면 이름(`<초안 이름>.fishcut-backup-<시각>[-k][-start]`)과 자리로 가린다: 전체 백업에는 초안을 가리키는 것이 없으므로(초안과 같은 사본이어야 한다) `link.json`이 그 초안을 가리키는 초안 프로젝트의 `backups/` 안에 있는 것만 받고, `--backup-dir`의 사본이나 다른 초안 프로젝트의 백업은 거절한다(같은 이름의 다른 초안 폴더에도 마찬가지). `projectDir`(그 초안의 초안 프로젝트 폴더)을 주면 그 편집 잠금을 잡고, 주지 않으면 잠금 없이 한다: 다른 Fishcut 쓰기가 도는 동안 부르면 안 된다. 부분 백업 되돌리기가 바꾼 파일의 옛 것을 두는 `.<이름>.fishcut-restored-<pid>-<임의 값>`은 `leftoverOldFolders`가 알리지 않는다(통째 초안이 아니라 일부 파일이기 때문이다). 되돌리기가 도중에 죽으면 남을 수 있고, 같은 되돌리기를 다시 하면 초안은 백업과 같아지므로 확인한 뒤 지워도 된다. `link.json`은 그대로 두므로 초안이 기록과 달라져 다음 편집이 기록을 새로 시작한다. 되돌리는 CLI 명령은 이 변경에 없다(`apps/cli/README.md`의 「백업으로 되돌리기」에 손으로 하는 순서가 있다).
- 시험: `draft/draft-backup.test.ts`(백업의 내용과 매니페스트, 캐시 폴더의 JSON을 담지 않음, 되돌린 초안이 쓰기 앞과 바이트까지 같음, 쓰기 여러 번을 새 백업부터 되돌림, 시작 백업과 `--backup-dir` 전체, 시작 백업 없는 프로젝트, 정리, 거절된 쓰기, 되돌리기의 거절(열린 초안, 다른 초안의 백업과 같은 이름의 다른 초안, 프로젝트 밖의 전체 백업, 모자란 백업)과 중간 실패), CLI 쪽은 `apps/cli/test/capcut-in-place-backups.test.ts`.

## 제자리 쓰기 `draft/draft-write-in-place.ts` (#1839, #1856)

여기서 제자리 쓰기는 폴더를 바꾸지 않고 바뀌는 파일만 초안에 쓰는 것이다. `writeDraftFolder`의 `inPlace` 옵션과 CLI의 `--in-place`는 초안 폴더 자체를 바꿔 쓴다는 뜻이고, 그 쓰기도 첫 쓰기(시작 쓰기)와 전체 백업을 만드는 쓰기는 폴더를 새로 만들어 바꿔치기한다.

CapCut에서 가져오지 않은 새 문서를 새 초안으로 내보내는 길은 제자리 쓰기에 더하지 않고 따로 만든다(2026-11-26 결정). 지금 `capcut write`는 가져온 초안의 사본(`capcut-source/`)이 있는 프로젝트만 쓴다.

첫 쓰기는 초안 전체의 시작 백업을 만들고 새 폴더로 쓴다(`writeDraftFolder`, 그대로다). 그 뒤 쓰기는 부분 백업이 그 쓰기가 바꾸는 파일을 이미 말하므로 나머지 파일을 건드릴 까닭이 없다. 파일이 많은 초안(`matting/` 캐시)에서 남은 시간은 거의 전부 새 폴더에 모든 파일을 복사하고 옛 폴더를 지우는 일이었다.

- 언제: 초안이 이미 있고 `draftInPlaceWritable`이 참인 쓰기 가운데 둘이다. (가) `backup: "project"`이고, 시작 쓰기가 아니고, `backups/`에 시작 백업이 있어 부분 백업을 만드는 쓰기(#1839, 되돌릴 원래 파일은 그 부분 백업에 있다). (나) 시작 쓰기가 아닌 `backup: "none"` 쓰기(#1856, 화면의 쓰기가 데몬 세션의 첫 쓰기 뒤에 하는 쓰기와 그 `undo`, `redo`. 되돌릴 원래 파일은 아래 「백업 없는 쓰기」의 `aside` 폴더에 있다). 그 밖(시작 쓰기, 전체 백업을 만드는 쓰기, `--backup-dir`, 시작 백업 없는 프로젝트, 아직 없는 초안)은 전과 같이 새 폴더로 쓴다. `draftInPlaceWritable`은 쓰기가 부분 백업이 말한 것 밖에서 하는 일이 없는지 본다: 쓰기 결과의 raw 파일 가운데 부분 백업이 이름 대지 않은 것은 초안이 읽을 때의 그 파일 그대로여야 하고, 빈 폴더 목록이 같아야 한다(파일 쓰기는 파일이 놓일 폴더만 만든다). 거짓이면 (가)는 부분 백업 대신 초안 전체를 백업하고 새 폴더로 쓰고, (나)는 전과 같이 백업 없이 새 폴더로 쓴다.
- 쓸 파일: 부분 백업의 `files`와 `created`다. 쓰기 결과(`out`)의 항목이 JSON이면 `serializeJson`의 글자(새 폴더 쓰기와 같은 `draftFileText`), raw면 출처 파일의 복사(clone)이고, 결과에 없으면 지운다. 백업한 것과 쓰는 것이 같은 목록이므로 되돌릴 수 없는 파일을 쓰는 일이 없다.
- 순서: (1) 쓸 파일을 모두 초안 옆의 `.<이름>.fishcut-writing-<pid>-<임의 값>`에 만든다. 초안 안이 아니라 옆이므로 초안을 훑는 모든 것(`readDraftFolder`, `draftReadStamp`, `walkSizes`, 백업의 복사)이 보지 못하고, 쓰기가 죽어도 남는 것은 그 폴더 하나이며 다음 쓰기가 그 프로세스가 죽었으면 지운다(`removeDeadStaging`). 같은 볼륨이라 이름 바꾸기가 된다. 여기서 실패하면 폴더를 지우고 초안은 건드린 적이 없다. (2) 파일마다 이름 바꾸기 하나로 제자리에 놓는다: 읽는 쪽은 옛 파일이나 새 파일을 보고 반쪽을 보지 않는다. 순서는 raw 파일(복사해 넣는 파일, 아직 아무것도 가리키지 않는다), 주 타임라인, 그 밖의 JSON, 그 루트 사본(`draft_info.json`), 맨 끝에 지울 파일이다. 지우고 폴더가 빈 곳은 그 폴더도 지운다(새 폴더 쓰기가 만들지 않는 폴더다). (3) `verifyWrittenDraft`로 읽어 대조한다. (4) 2나 3이 실패하면 부분 백업으로 모든 파일을 되돌리고 쓰기가 더한 파일을 지운다(`restoreFromBackup`: 복사를 먼저 만들고 바꾼 파일은 옆에 두었다가 도중에 실패하면 되돌린다). 그 뒤 처음 오류(대조는 `DraftWriteUnverified`)를 그대로 던진다. 되돌리기도 실패하면 `DraftWriteBrokeOff`가 백업 경로를 말하고 `syncDraft`는 `draft_rollback_failed`(#1857)로 답한다. `draft_unverified`는 "다시 읽은 값이 달랐고 초안은 되돌려 놓았다", `draft_rollback_failed`는 "초안이 일부만 쓰였을 수 있다"이다. 이 문구는 초안이 일부만 쓰였을 수 있다고 하고 `restoreDraft`로 그 백업을 쓰라고 한다.
- 폴더 안의 한 단계라도 링크이거나(`lstat`) 파일 자리에 폴더가 있으면 `DraftWriteRefused`(`draft_refused`)이고 아무것도 쓰지 않는다. 초안을 읽을 때는 링크를 거절하므로(`DraftReadError`) 읽은 뒤에 생긴 링크를 막는 검사다.
- 새 폴더 쓰기와 다른 점(알려 둔다): 폴더를 통째로 바꾸는 한 번의 이름 바꾸기가 파일마다 하나씩이 되어 쓰기 전체는 원자적이지 않다. 프로세스가 2단계 도중 죽으면 일부 파일만 새것이다. 자동으로 고치지 않는다(CapCut이 그사이 저장한 것을 덮을 수 있다). 주 타임라인이 JSON 가운데 처음 들어가므로, 그 앞에 죽으면 바뀐 것은 아무것도 가리키지 않는 raw 파일뿐이고 `link.json`과 맞으며, 그 뒤에 죽으면 `link.json`이 말하는 타임라인이 아니라서 다음 쓰기가 `draft_changed`로 거절한다. 쓰기에 타임라인이 없으면(`draft_meta_info.json`이나 `fishcut.json`만 바뀜) 사이에서 죽은 것을 이렇게 알아볼 수 없다. 어느 경우든 부분 백업은 그 쓰기 앞의 파일을 모두 담으므로 `restoreDraft`로 되돌린다. 백업 없는 쓰기는 부분 백업이 없으므로 그 자리의 것이 남은 `aside` 폴더다(프로세스가 죽으면 쓰기가 끝나도 지우지 못해 남고, `leftoverOldFolders`가 알린다). 같은 `restoreDraft`로 되돌린다.
- 백업 없는 쓰기(#1856): 화면의 쓰기는 데몬 세션의 첫 쓰기만 백업하고 그 뒤는 `backup: "none"`으로 쓴다(`apps/server/src/project.ts`의 `#writeDraft`). 되돌릴 부분 백업이 없으므로 이 쓰기는 되돌릴 파일을 스스로 비켜 둔다. 순서는 위와 같고 앞에 한 단계가 더 있다. (0) 쓰기가 바꾸거나 지우는 파일(`planPartialBackup`이 말하는 `files`)의 지금 내용을 초안 옆 `.<이름>.fishcut-aside-<pid>-<임의 값>`에 부분 백업의 모양(`fishcut-backup.json`과 파일, `writePartialBackup`)으로 둔다. 초안 안이 아니므로 초안을 훑는 것이 보지 못하고, 프로젝트의 `backups/`에 가지 않으므로 정리 대상도 아니다. 비켜 두지 못하면(파일이 없다, 크기가 다르다) `DraftWriteRefused`이고 초안은 건드린 적이 없다. 1-3은 같다. 2나 3이 실패하면 그 폴더로 `restoreFromBackup`해 되돌리고 폴더를 지운 뒤 처음 오류를 던진다. 쓰기가 끝나면 그 폴더를 지운다(지우기가 실패해도 쓰기는 성공이다. 남은 폴더는 `leftoverOldFolders`가 알린다). 되돌리기도 실패하면 그 폴더를 지우지 않고 `DraftWriteBrokeOff`가 그 폴더 경로를 말한다. 그 폴더가 그 쓰기 앞의 파일을 모두 담은 유일한 사본이므로 `restoreDraft(<aside 폴더>, 초안)`로 되돌리고, Fishcut은 그 폴더를 지우지도 옮기지도 않는다. `leftoverOldFolders`가 `fishcut-old-*`와 함께 알리므로 CLI 경고, 데몬 `draft_leftover`, 화면 띠가 그 폴더를 보인다(데몬은 `draft_rollback_failed`로 거절한 쓰기 뒤에도 보낸다). 비켜 두는 시간은 바꾸는 파일 몇 개를 복사하는 만큼이다(캐시 폴더의 파일은 비켜 두지 않는다). 요청마다 `backup: "project"`를 주는 `./fishcut capcut` 편집, `undo`, `redo`는 (가)다.
- 시험: `draft/draft-write-in-place.test.ts`(제자리 쓰기가 폴더와 캐시 파일의 inode와 mtime을 바꾸지 않음, 새 폴더 쓰기와 바이트까지 같음, 시작 쓰기와 `--backup-dir`는 새 폴더, 파일 교체와 삭제와 추가와 새 폴더, 쓸 파일을 만드는 중 실패, 일부를 놓은 뒤 실패, 대조 실패, 되돌리기 실패, `syncDraft` 통과 실패와 실제 권한 실패, 링크 거절, 죽은 쓰기의 임시 폴더 정리, `draftInPlaceWritable`. 백업 없는 쓰기: 폴더와 캐시 파일을 그대로 둠, 새 폴더 쓰기와 바이트까지 같음, 쓸 파일을 만드는 중과 일부를 놓은 뒤와 대조의 실패를 `aside` 폴더로 되돌림, 큰 쓰기(교체, 삭제, 추가, 새 폴더)의 실패, 되돌리지 못한 `aside` 폴더의 보존과 `restoreFromBackup`, 죽은 쓰기가 남긴 `aside`는 알리고 지우지 않음, `syncDraft` 통과 실패와 실제 권한 실패). 이 쓰기를 `check`가 실패하게 하는 시험은 `draft/draft-backup.test.ts`의 「a write that does not read back」에도 있다.

## 초안 쓰기 판단 `draft/draft-judgement.ts`와 새 조각 묶음 `draft/draft-batch.ts` (#1482)

화면과 CLI는 초안 프로젝트에서 한 규칙을 따른다. 데몬의 커밋 가드와 CLI의 미리보기, `--dry-run`, `--out`이 같은 함수를 부른다.

- 판단(`judgeDraftWrite({donor, out, changed, reason})`): 쓰기 전후의 `fishcut.json`을 잎 단위(`props`의 키, `keyframes`의 열, 나머지 칸은 통째)로 견주어, `setting` 역할(`namespace.ts`의 `FIELD_ROLES`, 뜻은 `packages/core/document/README.md`)의 잎이 생기거나 바뀌었는지 본다. 사라지는 잎과 중립값(`NEUTRAL_SEGMENT_PROPS`: `repeat_mode: "none"`, `motion_blur: 0`, `pan: 0`, 그 값과 칸이 없는 것이 같은 계획임을 planner 시험이 본다)으로 바꾼 조각 값은 세지 않는다. 남은 값을 끄는 편집은 늘 쓴다.
    - CapCut 자기 파일은 그대로이고 `setting` 잎이 생기면: 변경(`change`: apply, amend, 끌기 확정)은 거절한다. 문구는 "the edit would change only fishcut.json (Fishcut-only values CapCut ignores: <잎 목록>) ..."다. 재생(`replay`: undo, redo, 작업 결과)은 이 판단에서 경고와 함께 통과한다. 다만 판단 앞의 코덱 쓰기(`syncDraft`의 `draftOfDocument`)는 재생도 `draft_unsupported`로 거절할 수 있다. 예: 문서에 CapCut 칸이 없는 조각이 있는 동안(#1561).
    - CapCut 자기 파일도 바뀌면 쓰고 경고한다("fishcut.json also changes: ...").
    - 캔버스 크기가 바뀌면 `canvas_config.ratio`를 고치지 않는다는 경고를 낸다(`CANVAS_RATIO_WARNING`).
    - 기다리던 작업 결과와 같이 쓰는 요청은 그 요청의 변경만 판단한다(`judgeFrom`: 기록의 확정 문서).
    - 작업의 자리 표시(#1554): `planDraftWrite`는 맨 먼저 한 번 `draftSideOf`로 자리 표시 조각, 자리 표시 에셋(보관함에만 남은 것도), 작업의 묶음이 만들어 자리 표시만 든 트랙(`capcut` 없음)을 뺀 문서를 만든다(`judgeFrom`도 같이). 초안이 준 트랙(`capcut` 있음)은 자리 표시만 남아도 빈 트랙으로 남는다. 자리 표시가 없는 문서가 쓰는 모양과 같다. 코덱 쓰기, 복사해 넣기, 판단과 `syncDraft`의 다시 읽어 대조(`DraftPlan.doc`)가 모두 그 문서를 쓴다. 그래서 음성, 렌더, Manim, 3D 작업이 도는 동안 초안 폴더는 한 바이트도 바뀌지 않고, 그사이의 편집은 자리 표시 없이 쓰인다. 초안 상태 검사(`draft_missing`, `draft_changed`, `draft_open`, `draft_unchecked`)는 그 앞에서 돌아 자리 표시만 놓는 작업 시작도 거절한다. 판단 경로(`draft/judge`)도 같은 `planDraftWrite`를 탄다. 결과가 오면 데몬의 `Project.writeBack`이 조각이 든 결과 에셋에 씨앗을 붙여(`seededResult`: `seedFor`와 그 항목의 코어 값) 기록의 모든 스냅숏에 넣으므로 실행 취소와 다시 실행도 같은 항목을 쓴다. 씨앗은 어느 스냅숏이든 자리 표시를 조각에 놓으면 붙는다. 그래서 작업 중 지운 자리 표시 조각을 되돌려도 그 조각은 씨앗과 함께 쓰인다. 그동안 현재 문서에서 결과가 보관함에만 있으면, 초안에는 복사한 파일만 있고 CapCut 타임라인에도 fishcut.json에도 그 에셋이 없다. 그 상태에서 초안을 다시 불러오면 결과는 보관함에서 사라진다. 어느 스냅숏에도 조각으로 놓이지 않은 자리 표시(보관함에만 넣은 것)의 결과는 씨앗 없는 보관함 에셋으로 남는다(fishcut.json). `lsof` 답이 없으면 결과는 다음 답이나 다음 요청까지 기다린다. 씨앗을 만들 수 없는 결과는 작업을 실패시키고 아무것도 확정하지 않는다. 결과의 종류로 미리 알 수 있는 것은 시작 때 거절한다(`draftBatchFor`가 자리 표시의 `for_kind`에 `resultKindRefusal`을 묻는다). 초안에 없는 그림 트랙에 결과가 놓일 작업도 시작 때 409 `draft_unsupported`로 거절한다(`resultTrackRefusal`). 작업이 만드는 새 그림 트랙, 자리 표시만 든 트랙, CapCut의 글자, 스티커, 필터 트랙, Fishcut에서 만들어 초안을 다시 불러오기 전이라 CapCut 트랙 종류를 모르는 트랙이 여기 든다. 새 그림 트랙을 CapCut이 다른 트랙 사이 어디에 두는지는 설계를 고르지 않았다(탐침 결과와 고를 설계: #1576). 결과의 종류와 트랙의 짝은 `resultPlaceRefusal`이 정한다(코덱의 `withNewEntries`와 같은 규칙): 소리는 소리 트랙, 그림(영상, 사진)은 CapCut의 영상 트랙, 글자는 CapCut의 글자 트랙이나 Fishcut에서 만든 그림 트랙. 시작 때 `track_id`의 트랙에 묻고, 자리 표시 조각을 다른 트랙으로 보내는 묶음(옮기기, 붙여 넣기, 끌기의 확정)은 `draftBatchFor`가 시험 적용 뒤 그 조각의 트랙에 물어 409 `draft_unsupported`로 거절한다. 결과 없이 끝난 작업(실패, 데몬 재시작)의 자리 표시도 문서로는 구별되지 않아 같이 거절하고, 지우기는 된다. 결과가 오면 `Project.writeBack`이 확정된 모든 스냅숏(현재 문서, 실행 취소와 다시 실행 칸의 앞뒤)의 그 에셋 조각마다 다시 묻고, 하나라도 거절이면 확정 전에 작업을 실패시킨다(`CapCut's draft cannot take this result: ...`, 이전 데몬이 저장한 기록이 그런 자리를 가질 때). 열린 끌기의 문서는 묻지 않는다. 그 끌기의 확정이 채워진 문서로 다시 판단한다. 조각의 에셋을 결과로 바꾸는 작업(`composition.rerender`, `visual3d.regenerate_cut`, `segment_id`를 준 `speech.synthesize`의 `asset.replace`)은 시작 때 씨앗을 묻기 전에 그 까닭으로 거절한다(#1581). 컴포지션, Manim, 3D 작업은 API의 `track_id`로 조각이 있는 영상 트랙을 고를 수 있고, 화면에는 그 선택이 없다. 정지 화면과 거꾸로 재생 작업은 자리 표시 없이 끝날 때 명령 하나를 보내고, `draftBatchFor`가 그 에셋을 CLI와 같은 CapCut 모양으로 바꾼다(`segment.freeze`: `seedFor`의 정지 프레임, `segment.reverse`: `nativeReverseAsset`, 사본은 `draftCopyIns`가 복사). 원본 일부만 뒤집은 파일은 거절한다. 실행 취소와 다시 실행은 같은 항목과 바이트를 다시 쓴다. 작업 중 초안을 다시 불러오면 기록이 새로 시작해 자리 표시가 없으므로 그 결과는 아무것도 채우지 않는다(#1481의 규칙을 지킨다). 작업은 `done`에 `write_back {updated: 0}`로 끝나고, 만든 파일(`media/speech/`, `media/composition/<run>/` 등)은 프로젝트 폴더에 남지만 문서와 초안에는 없다. 그 결과를 쓰려면 작업을 다시 시작한다. 데몬이 다시 시작하면 작업은 사라지고 자리 표시는 문서에만 남는다. 어느 쪽이든 초안과 기록에는 아무것도 쓰이지 않는다. 시험: `apps/server/test/capcut-draft-placeholder.test.ts`, `apps/server/test/capcut-draft-job-results.test.ts`.
    - 문서를 바꾸지 않는 편집(조각이 이미 가진 값): 데몬은 기록 항목을 하나 남기고 아무것도 쓰지 않는다(`written: false`, `files: []`). CLI는 `changed: false`로 답하고 쓰지도 기록하지도 않는다. 사람(화면)의 편집은 같은 값이어도 그 칸에 `edited` 표시를 남기므로 첫 번째는 문서가 바뀌고 `fishcut.json`만 쓰인다(초안에 그 파일이 없었으면 만든다). 시험: `apps/server/test/capcut-draft-pool-unchanged.test.ts`, `apps/cli/test/capcut-unchanged-edit.test.ts`.
- 새 조각 묶음(`draftBatch`, 데몬과 CLI는 `draft/draft-sync.ts`의 `draftBatchFor`): 명령 묶음을 초안이 받는 모양으로 고쳐 쓴다. 초안 폴더(`donor`)는 함수로 받아 그림 트랙에 새 조각을 놓을 때만 읽는다. 그래서 아무것도 놓지 않는 편집은 main과 같이 초안을 읽는다(값 하나 바꾸기: 쓰기의 세 번, 미리보기: 0번).
    - `segment.insert`, `asset.replace`의 씨앗 없는 에셋에 씨앗(`seedFromAsset`)과 그 항목의 코어 값(`newEntryProps`, 보낸 `props`가 위)을 준다. 명령이 가져온 씨앗은 그대로 둔다.
    - 보관함에만 있던 씨앗 없는 에셋을 id로 놓으면 같은 id의 씨앗 있는 사본으로 바꾼다(`asset.delete` 다음 에셋을 품은 놓기). 기록은 한 칸이고 실행 취소는 보관함 에셋을 그대로 돌려준다. `asset.add`만 한 에셋은 그대로 둔다.
    - `asset.add`만 한 씨앗 없는 에셋(보관함에만 있음)은 CapCut 파일에 쓰이지 않고 `fishcut.json`의 문서 에셋 목록에만 있다. 초안 다시 불러오기는 그 목록을 다시 읽으므로 에셋이 남는다. CapCut이 초안을 저장해 자기 파일이 바뀐 뒤에도 같다. CapCut이 저장할 때 `fishcut.json`을 지우거나 바꾸는지는 앱으로 확인하지 않았다(시험: `apps/server/test/capcut-draft-pool-unchanged.test.ts`).
    - 글자와 스티커 씨앗에 `track_render_index`, 놓은 조각에 `timing: "measured"`를 준다.
    - 그림 트랙에 새 조각을 놓거나 새 트랙을 만들면, 쓴 초안을 `fishcut.json` 없이 다시 읽어 CapCut 칸이 주는 순서로 `track.set_layer`를 더한다. 레이어만 옮기는 묶음은 고치지 않는다: CapCut이 보일 수 있는 이동은 그대로 쓰이고, 보일 수 없는 이동(`fishcut.json`에만 남는 이동)은 판단이 거절한다.
    - 씨앗을 만들 수 없는 에셋(파일이나 잰 크기, 길이가 없음, 만들 수 없는 종류)은 `refused`로 돌려주고, 데몬은 409 `draft_unsupported`, CLI는 `needs_mapping`으로 답한다.
- 씨앗 빌더 하나(`seedFromAsset(asset, options)`): 영상, 사진, 소리, 글자의 새 항목 모양은 이 함수가 문서의 에셋에서 만든다. 파일은 `MEDIA_DIR`의 사본(`mediaCopyRel`: 파일 이름과 내용 sha256 앞 8자)으로 부른다. CLI만 아는 값(초안이 파일을 부르는 경로 `path`, CapCut 오디오 종류 `audioType`, 글자의 `text` 옵션: 항목 형식, 크기, 색, 글꼴, 묶음)은 옵션이다. 자막 프리셋(`style_preset`)이 붙은 글자는 자막이 되지만, 그 프리셋 값은 쓰기가 거절한다(아래 「아직 거절하는 것」). 자동 자막 작업은 초안 프로젝트에서 프리셋 대신 `draftSubtitleLook`(`seed-for.ts`)을 쓴다: 자막 씨앗을 에셋마다 붙이고 그 항목의 코어 값만 보내므로 묶음이 덧붙이거나 덮을 값이 없다(#1715).
- 씨앗을 부르는 곳(`seed-for.ts`, #1554): CLI와 데몬은 `seedFor(asset, options)`를 부른다. `seedFromAsset`의 씨앗에 그 함수가 만들지 않는 그림 둘을 더한다. 정지 화면(`freeze`: CapCut `freeze` 객체를 단 사진, 길이 0, 이름은 옵션 `name`)과 그림 스티커(`sticker`: `resource_id`는 주지 않으면 경로의 md5로 만든 `stickerResourceId`)다. 작업을 시작할 때 물을 조건도 여기 있다(`freezeRefusal`, `resultKindRefusal`). 초안 프로젝트의 자동 자막 모양 `draftSubtitleLook`도 여기 있다. 작업의 모양 바꾸기(`look`, #1716)는 코덱이 그 자막 항목에 써서(`writeText`) 다시 읽은(`readText`) 값으로 들어가 크기를 따라가는 상자 여백도 함께 바뀐다. CapCut 단위(크기, 색, 외곽선, 자리)를 작업의 코어 값으로 바꾸는 `draftCaptionLookChange`(`capcut caption generate`가 쓴다)도 여기 있다. CapCut식 거꾸로 재생(원래 영상 항목에 원본 전체를 뒤집은 사본의 `reverse_path`)의 조건과 에셋은 `native-reverse.ts`(`nativeReverseTarget`, `reverseSourceRefusal`, `autoReversible`, `nativeReverseAsset`)다. "소리 없음"은 원본 파일에 소리 스트림이 없다는 뜻이다(에셋 `has_audio: false`와 파일 검사). 음소거한 조각은 조건에 들지 않는다. 그래서 소리 있는 보통 클립은 조건 밖이다. 초안 프로젝트에서는 화면에서 눌러도 작업이 돌기 전에 거절되고, 메시지가 틀린 조건을 말한다(예: "...: its file has sound"). 미리 알림은 없고 조건은 넓히지 않는다. 시험: `seed-for.test.ts`, `native-reverse.test.ts`.
- 아직 거절하는 것: 화면의 자막 카드와 자막 파일 가져오기(프리셋 값을 쓰지 못해 쓰기가 `draft_unsupported`. 자동 자막 작업은 위 `draftSubtitleLook`으로 쓰인다), 여러 소리 키프레임 가운데 하나만 지우기(모두 지우면 쓴다), 씨앗을 만들 수 없는 종류. CapCut 칸 대응을 기다리는 값은 #1309가 맡는다.
- 시험: `namespace-roles.test.ts`(역할, 중립값의 planner 확인), `draft/draft-judgement.test.ts`, `seed-from-asset.test.ts`, `draft/draft-batch.test.ts`, `draft/draft-sync-judgement.test.ts`. 데몬 쪽은 `apps/server/test/capcut-draft-one-rule.test.ts`, CLI와 화면의 같은 초안은 `apps/cli/test/capcut-one-rule.test.ts`.

## 새 항목 `new-entries.ts` (행 16, #1370)

새 조각(영상, 사진, 소리, 글자, 자막, 스티커, 필터)은 코어 명령 `segment.insert`로 들어온다. 그 에셋의 `capcut` 칸은 씨앗이다: `{list, new_entry: <씨앗>}`. 화면이 보낸 씨앗 없는 에셋에는 데몬이 위 새 조각 묶음으로 씨앗을 붙인다. 씨앗은 CapCut 칸이 아니라 새 항목을 만들 재료(파일 경로, 크기, 길이, 글자, 항목 형식)이고 명령은 그대로 나른다. 코덱 쓰기(`documentToDraft`)는 맨 먼저 `withNewEntries`로 씨앗을 완전한 CapCut 항목으로 바꾸고, 그 항목을 받은 바이트처럼 다룬다(같은 철자 규칙, 같은 기준 사본 규칙). 그래서 새 조각을 쓴 초안을 다시 읽고 또 쓰거나, 같은 기록에서 다른 편집을 이어 써도 새 노드의 바이트가 같다.

- 모양(키와 순서)은 CapCut 9.8.0(`new_version` 193.0.0)과 같고 값은 CapCut의 기본값이다. 틀은 JSON 문자열이라 `1.0` 같은 철자가 남는다. 다른 `new_version`의 초안에는 CLI가 경고를 낸다.
- 조각이 갖는 항목: 영상과 사진 7개(얼린 조각 9개), 소리 5개(`speeds`, `placeholder_infos`, `beats`, `sound_channel_mappings`, `vocal_separations`).
- 새 트랙 자리: 영상 트랙은 마지막 영상 트랙 바로 뒤(다른 영상 트랙이 있으면 `flag` 2, 없으면 0), 글자와 스티커 트랙은 마지막 소리 아닌 트랙 뒤, 소리와 필터 트랙은 맨 뒤.
- `render_index`: 영상은 영상 트랙 순번, 글자와 스티커는 14000, 필터는 10001 + 필터 순번, 소리는 0(`track_render_index`는 트랙 자리). 글자와 스티커의 `track_render_index`는 있던 트랙이면 그 트랙의 값이고, 새 트랙이면 조각을 만들 때 정해 씨앗에 둔 값(`nextTrackRenderIndex`: 문서의 최댓값 + 1)이다. 그래서 같은 기록에서 이어 써도 값이 바뀌지 않고 새 조각끼리 같은 값을 나누지 않는다.
- 새 트랙은 이름이 없다(`name: ""`, `is_default_name: true`). 코어가 붙이는 기본 이름(트랙 종류)은 쓰지 않는다. CLI의 새 트랙이 이 모양이다. 코어 트랙에 이름이 있으면 쓰기는 그 이름을 `name`에 쓰고 `is_default_name`은 그대로 둔다. 그래서 화면이 새 글자 트랙에 주는 이름 "글자"는 `{"name": "글자", "is_default_name": true}`로 쓰이고, `capcut track set --name`으로 바꾼 이름도 `is_default_name: true`로 남는다(#1554에서 잼). 초안 프로젝트에서 작업이 만드는 트랙의 이름("Narration", "HyperFrames", "Manim", "3D")도 결과와 함께 초안에 들어갈 때 같은 짝(`is_default_name: true`)으로 쓰인다. 이것도 같은 열린 문제 하나다. 합성 초안의 이름 있는 트랙은 `false`이지만 그 초안은 Fishcut이 만든 것이라, CapCut이 이 짝을 어떻게 다루는지는 앱에서 만든 표본으로 정한다(#1535).
- CLI가 기록 안의 새 노드를 읽는 함수: `draftTrackType`(트랙의 CapCut `type`, 새 트랙은 첫 조각의 씨앗에서), `entryPathOf`(에셋 파일 경로, 새 에셋은 씨앗에서).
- 코어 값: `newEntryProps(seed, canvas, at?, image?, fonts?)`가 만든 항목을 가져오기와 같은 대응(`pictureProps`, `readText`, `lookProps`, `fontFileProps`)으로 읽는다. 그래서 첫 쓰기부터 코어 값과 초안이 같다. `fonts`는 그 초안을 쓸 작성기의 글꼴 찾기다: `capcut write`는 글꼴 파일에서 가족 이름, 굵기, 줄 높이를 읽으므로, 같은 찾기로 읽지 않은 새 글자는 코어 기본 글꼴로 남아 작성기가 글꼴 바꾸기(쓸 수 없음)로 보고 거절한다(#1441에서 찾음). 초안 편집 길(`syncDraft`)의 새 글자는 새 조각 묶음이 글꼴 이름을 맞춘다(아래 「초안 프로젝트의 글꼴」).
- id: CLI(`apps/cli/src/capcut-edit/add.ts`)가 초안 id와 시드에서 `derivedId`로 정한다. 새 id가 초안에 이미 있으면 같은 것을 같은 자리에 두 번 넣는 것이라 거절한다. 화면은 자기 id(`seg_...`)를 보내고 코덱이 쓸 때 CapCut id를 주어 그 대응을 `fishcut.json`의 `ids`에 남긴다.
- 시험: `new-entries.test.ts`(합성 초안). 명령 쪽은 `apps/cli/README.md`의 「클립 넣기」, 「파일 넣기」, 「글자, 자막, 스티커」.

## 글자, 자막, 스티커 (행 10)

- `text.ts`: CapCut `texts` 항목과 코어 글자 에셋 칸의 대응(`readText`, `writeText`)과 잰 값 한 블록(`TEXT_RULES`). 근거와 수치는 `docs/capcut/field-map.md`의 "글자 에셋".
- `font-file.ts`: 글꼴 파일(sfnt)에서 가족 이름, 두께, 줄 높이, 글리프 덮음(`cmap`)을 읽는다. 순수 바이트 함수다.
- `font-files.ts`: 글자 항목의 글꼴 파일을 이 Mac의 CapCut 폴더와 시스템 글꼴 폴더에서만 찾고, 쓴 글꼴을 프로젝트의 `fonts/`에 복사한다. CLI와 데몬이 같이 쓴다.
- `text-fonts.ts`: 문서의 글꼴 이름(`font_family`, `font_weight`)을 글자 항목이 가리키는 글꼴 파일에 맞춘다. 순수 함수다.
- 초안 프로젝트의 글꼴(#2712): CapCut에는 글꼴 이름만 바꾸는 칸이 없으므로, 초안 프로젝트의 문서는 언제나 그 항목의 글꼴 파일이 이 Mac에서 갖는 이름을 적는다. 파일이 없거나 문구에 없는 글리프가 있으면 기본 글꼴(Pretendard 700)이다.
    - 맞추는 때: 초안을 읽을 때(`draftToDocument`의 `fonts`), 문구나 `font_file`을 바꾸는 편집(새 조각 묶음 `draftBatch`가 `text.set_style`을 더한다), 프로젝트를 열 때(`withTextFonts`: 문서와 실행 취소 기록의 모든 상태. 글꼴을 찾지 않던 빌드가 만든 프로젝트와 그 뒤에 생긴 글꼴).
    - 줄 높이와 상자 모서리는 글꼴 자신의 줄 높이를 포함하므로 이름과 함께 옮긴다. 초안의 `line_spacing`은 바뀌지 않는다.
    - 쓸 때 코덱은 그 값을 읽은 글꼴로 비교한다(`fontReadWith`). 그래서 글꼴 이름이 달라졌다는 이유로 쓰기를 거절하지 않는다. 사람이 이름만 바꾸는 편집은 묶음이 `draft_unsupported`로 거절한다. 글꼴은 `capcut text font`로 바꾼다.
    - 이 Mac에서 글꼴 파일이 없어지면 프로젝트의 `fonts/`에 둔 사본으로 계속 그린다.
- `image-size.ts`: PNG, JPEG, WebP 첫 바이트에서 크기. 스티커 항목에는 크기가 없어 파일에서 읽는다.
- 새 글자, 자막, 스티커 조각은 `new-entries.ts`의 씨앗(`textSeed`)이다. 모양은 CapCut 9.7-9.8이 저장한 글자 조각이다.
- `text-edit.ts`: `styledEntry`가 글자 항목 하나에 CapCut 단위의 서식을 입힌 새 항목을 돌려준다(순수 함수). CLI는 그 결과를 `readText`로 코어 값으로 읽어 바뀐 값만 `text.set_style`로 보낸다. 글꼴은 코어 칸 `font_file`(절대 경로)이고 코덱이 항목과 모든 서식 범위에 쓴다.
- `entries.ts`: 시험과 도구가 초안 파일의 목록 항목을 읽는 작은 함수.
- 알려진 한계: 서식 범위가 여럿인 글자는 첫 범위의 서식으로 그린다. 글자 효과, 글자 조합 묶음, 경로 위 글자, 발광은 그리지 않는다(`docs/capcut/unsupported.md`). 글자 크기 계수는 두 캔버스에서 잰 값이고 골든(`probe-text-size-*`)으로 다시 맞춘다. 스티커는 표본(캐시에 파일이 있는 초안)이 없어 그림 크기 규칙을 확인하지 못했다.
