# packages/core/project

문서 하나 전체를 다른 곳으로 옮기거나 다른 언어로 다시 시작하는 일, 그리고 한 프로젝트의 제작 단계를 판정하는 일의 규칙이다. 프로젝트 묶음(#673), 언어판(#682), 제작 단계(#1609)이고, 세 말의 뜻은 `docs/glossary.md`에 있다. 이 모듈은 순수하다: 무엇을 넣고 빼는지, 무엇을 남기고 비우는지와 단계가 유효한지를 정한다. 프로젝트 묶음과 언어판 파일을 읽고 쓰는 일은 데몬(`apps/server/src/bundle.ts`, `apps/server/README.md`의 "프로젝트 묶음과 언어판")이 하고, 제작 단계 상태 파일 `stages.json`은 CLI(`apps/cli/src/stage.ts`)가 읽고 쓴다.

## 프로젝트 묶음

- 넣는 것과 빼는 것의 정본은 `bundle-rules.json` 하나다. 데몬의 내보내기와 가져오기, 시험, 이 문서가 모두 이 파일을 읽거나 가리킨다.
    - 넣음: `document`(데몬이 저장한 그대로의 문서, 그래서 가져온 뒤 문서 해시가 같다), `project-assets`(에셋의 위치 정보가 루트 `project`를 가리키는 파일, sha256마다 한 번), `generated`(공급자가 만든 나레이션, 3D 컷도 프로젝트 에셋이라 함께 간다. 출처는 문서에 남는다).
    - 뺌: `library-audio`(공용 라이브러리의 라이선스 소리. 데몬이 `<라이브러리 id>-<파일>`로 이름 붙인 에셋), `capcut-cache`(CapCut 초안을 가져올 때 그 Mac의 CapCut 캐시에서 읽은 음악, 스티커 그림 등. 출처 `provenance.provider`가 `capcut.cache`인 에셋이고, 프로젝트는 캐시 파일로 가는 링크만 가진다. CapCut 자원은 재배포하지 않는다. 가져오는 쪽의 `missing`은 규칙의 `relink_hint`를 덧붙인다, #1484), `other-roots`(루트가 `project`가 아닌 에셋, 프로젝트 폴더 밖을 가리킨다), `clone-voices`(등록한 복제 음성은 공급자가 프로젝트 밖에 두고 읽지 않는다. 그 음성으로 만든 나레이션은 간다), `keys`(키와 OAuth 정보), `history`(실행 취소 기록, `.fishcut/`, `exports/`).
- 레퍼런스에서 분리한 말소리와 배경음도 프로젝트 묶음과 언어판에 함께 간다. 묶음을 쓸 때 두 파일의 실제 해시를 재고 같은 바이트는 한 번만 넣는다. 파일이 없거나 옛 묶음에 빠졌으면 경로와 `missing-stem`을 보고한다. 분리 파일이 공용 라이브러리 소리나 CapCut 캐시 에셋과 프로젝트 안에서 같은 경로를 쓰면 해당 에셋의 제외 규칙을 따른다. 옛 묶음이 그 경로를 이미 담았다면 가져올 때 해시가 같은 내용은 한 번만 복원하고, 한 경로에 서로 다른 해시가 기록된 묶음은 거절한다. 원본에 분리 파일이 빠진 언어판 생성은 그 경로를 알리고 멈춘다.
- 형식: 압축하지 않은 tar(`.fishcut-bundle`). `manifest.json`(`BundleManifest`), `document.json`, `files/<sha256>`. 미디어 파일은 이미 압축되어 있어서 다시 압축하지 않는다.
- `manifest.json`: `schema` `fishcut.project-bundle`, `version` 1, `document_id`, `document_version`, `name`, `document_hash`(문서의 `hashDocument`), `files[]`(`sha256`, `bytes`, 그 파일을 가리키는 `assets[] {id, path}`), `left_out[]`(넣지 않은 에셋: `asset_id`, `name`, `root`, `path`, `sha256`, `bytes`, `reason`(규칙 id 또는 내보낼 때 파일이 없거나 바이트가 달랐으면 `missing`), 라이브러리 소리면 `library_id`).
- `manifest.json`의 선택 칸 `analysis {url, video_id, skill}`: 분석 프로젝트의 표시(#2541)다. 문서에 없는 값이라 매니페스트가 옮긴다. 없는 빌드는 무시하므로 묶음 판은 그대로다. 가져오는 쪽은 밖에서 온 값으로 읽는다(링크를 다시 정본으로 만들고 영상 id를 그 링크에서 정한다). 가져온 프로젝트는 언제나 표시를 받는다(`apps/server/README.md`의 「영상 출처와 분석 프로젝트」).
- `planBundle(doc)`: 위치 정보가 있는 에셋을 넣을 파일(sha256마다 하나)과 뺄 에셋(규칙 id)으로 나눈다. 규칙은 에셋 이름(`asset_name`), 출처의 공급자(`provenance_provider`), 루트(`root_not`)로 맞춘다. `excludeRule(id)`는 규칙 하나를 돌려준다(가져오기가 `relink_hint`를 읽는다). `readManifest(value)`: 가져오기 전에 매니페스트 모양을 검사한다(`bundle_invalid`, `bundle_version`).
- 받은 묶음은 남이 만든 것으로 읽는다(#2628). `checkBundlePaths(manifest, doc)`는 `files[].assets[]`와 `left_out[]`가 적은 (에셋, 루트, 경로)가 문서의 그 에셋 경로(분리 소리는 `vocals_path`, `background_path`)가 아니면 `bundle_invalid`다. 루트 `project`의 경로는 옮길 수 있는 경로여야 하고, 점으로 시작하는 조각과 `guarded-names.ts`의 이름이 어느 깊이에도 없어야 한다. 점으로 시작하는 이름은 다른 프로그램이 설정과 지시를 찾는 자리이고 가져오기는 그런 이름을 만들지 않는다(`importName`). 제외 규칙은 보지 않는다(규칙이 생기기 전에 내보낸 묶음을 받는다). 가져오기가 쓰는 파일(`files[].assets[]`, 이 기기 라이브러리에서 되살리는 `left_out[]`)은 이름이 그 에셋 종류가 담는 미디어의 것이어야 한다(#2651). 노트, 보고서, 설정은 프로그램이 이름으로 읽으므로 에셋으로 들어오지 않는다. 종류는 확장자로만 본다. 확장자의 목록은 CapCut 초안에서 가져올 수 있는 것(`capcut/media-extensions.ts`)과 데스크톱 가져오기의 것(`protocol/media-import.ts`의 `desktopMediaKind`)이다. 소리 에셋은 영상 파일도 받는다. 영상 에셋은 그림 파일도 받는다(`.image` 제외). CapCut 가져오기가 초안의 영상이 가리키는 GIF나 정지 그림을 받기 때문이다. 사진 에셋은 그림만, 레퍼런스 에셋은 영상만 받는다. 이 규칙은 `media/`를 포함해 어느 폴더에나 같다. 확장자 없는 이름은 `media/imported/` 바로 아래에서만 받는다(가져오기는 내용으로 판정하고 사용자의 파일 이름을 그대로 둔다). 쓰지 않는 파일은 종류를 보지 않는다.
- #2651부터 새로 거절하는 묶음: 가져올 때는 받았지만 두 목록에 없는 확장자(`.ts` 등, 이름의 마지막 점 뒤를 확장자로 본다)를 가진 에셋, `media/imported/` 바로 아래가 아닌 곳의 확장자 없는 에셋, 확장자와 에셋 종류가 맞지 않는 에셋. 거절은 가져올 때 나고 내보내기는 성공한다. 오류가 거절한 경로를 적는다.
- `guarded-names.ts`: 프로젝트 폴더에서 Fishcut(`document.json`, `stages.json`, `.fishcut…`, 초안 프로젝트의 `link.json`, `edit.lock`, `edit.lock.break`), 에이전트 지침(`AGENTS.md`, `CLAUDE.md`, `.claude`, `.mcp.json` 등), Git(`.git`, 파일 `HEAD`)이 쓰는 이름의 정본이다. `foldName`은 macOS 파일 시스템이 같은 파일로 여는 다른 철자(대소문자, `ſ`, 보이지 않는 글자)를 한 이름으로 접는다. 디스크는 읽지 않는다. AI 대화의 권한 판정(#2572)이 같은 목록을 쓴다.
- 가져오기는 아무것도 조용히 바꾸지 않는다. 묶음에 없는 파일은 문서가 그대로 그 경로와 sha256을 가리키고, 답의 `missing`이 sha256으로 알린다. 라이브러리 소리는 그 기기의 라이브러리에 같은 sha256의 파일이 있을 때만 다시 넣는다.
- 한계: 데몬이 묶음 전체를 메모리에서 만들고 읽는다(Bun `Archive`). 쇼츠 한 편(수백 MB 아래)을 기준으로 한다.

## 언어판

`deriveLanguageVersion(doc, runner, {language, source: {path, revision}, sourceLanguage?, name?, id?})`가 새 문서와 보고를 돌려준다.

| 남긴다 | 비운다 | 기록한다 |
|---|---|---|
| 캔버스, 트랙(화면 틀), 나레이션과 자막 밖의 모든 조각(위치, 단어 닻, 사람이 고친 칸), 나레이션과 자막의 것 밖의 모든 에셋(레퍼런스와 그 노트도, #904), 교체 칸, 대본 줄(id, 글, 화자)을 번역할 초안으로 | 나레이션(틀의 `narration` 트랙 조각과 음성 공급자가 만든 소리, 출처 params에 `language`가 있는 것), 자막(틀의 `subtitle` 트랙), 단어의 실측 시각(묶인 조각은 `estimated`로 돌아간다), 이 영상의 읽기(`script.readings`, 원본 언어의 낱말에 붙은 것이다, #2168), 타임라인 노트(원본의 타임라인에 대한 글이다), 나레이션과 자막이 쓰던 에셋 | 새 id, `language`, `derived_from`(원본 id, 폴더, revision, 해시, 원본 언어) |

- 대본 줄을 지우지 않는 까닭: 단어 닻은 그 단어가 있어야 한다. 줄을 비우면 화면 그림과 제목 카드의 배치를 잃는다. 번역한 줄을 같은 줄 id로 `script.set`하면 닻이 줄 안의 같은 자리로 옮겨 간다(`packages/core/commands/README.md`). 그 뒤 `script.estimate`, 나레이션, 정렬, `subtitles.build`가 새 언어로 이어진다.
- 복합 조각의 안쪽 나레이션과 자막도 새 언어판에서 빼고, 그것만 가리킨 교체 칸과 쓰지 않는 에셋도 정리한다. CapCut에서 가져온 복합 조각 자체에 이 편집이 필요하면 원본 안쪽 초안의 왕복 보존을 위해 이유를 알리고 멈춘다.
- 원본 언어는 문서의 `language`, 없으면 데몬이 나레이션 에셋 출처의 언어나 틀의 대본 스타일 언어로 채운다. 원본과 같은 언어(`same_language`), 말 규칙이 없는 언어(`language_unsupported`)는 거절한다. 만들 수 있는 언어는 `VERSION_LANGUAGES`(음성 규칙 `providers/speech/rules.json`의 언어)다.
- 언어 점검 `languageCheck(doc, language)`: 대본 줄과 글자 조각 가운데 그 언어가 쓰지 않는 문자(Unicode script)의 글자가 있는 것, 그리고 눈으로 확인할 그림(이미지, 영상 조각) 목록이다. 언어가 쓰는 문자는 `rules.json`의 `letters`다(`ko`: Hangul, Latin, Han, `en`: Latin). 숨긴 트랙도 점검에 포함한다. 복합 조각은 재생 구간 안의 글자와 영상을 펼쳐 검사하며 안쪽 트랙에도 같은 숨김 기준을 적용한다. 결과의 시각은 바깥 타임라인 기준이고 id에는 바깥 조각 id가 붙는다. 그림 안의 글자는 OCR 없이 사람이 본다. `ok`는 글자 쪽만 센다.

## 영상 출처

`projectSources(doc)`가 문서만 읽어 프로젝트가 어떤 영상에서 나왔는지 돌려준다(단어장 「영상 출처」, #2541): `template_snapshot.style.source_video`와 `source_url`이 있는 레퍼런스. `videoPage(link)`는 `normalizeDiscoveryUrl`이 아는 영상 페이지의 정본 링크와 영상 id이고(분석 프로젝트는 이 링크만 받는다), `projectSources(doc, hash)`는 그 밖의 https 링크도 레퍼런스 보관함의 `shelfLink`로 다듬어 `link:` id로 낸다(#2905), `referenceIdOfVideo(doc, videoId)`는 그 영상의 첫 레퍼런스다. 제목과 채널은 템플릿 계층의 `sourceLine`(보이지 않는 글자와 제어 문자 없는 한 줄, 200자)을 거친다.

## 게시물의 자막 줄

`captionLines(doc)`는 영상의 어느 초에 어떤 자막이 떠 있었는지 읽는다(`caption-lines.ts`, #2865). 문서만 읽는다.

- 줄은 자막 트랙("자막")의 조각이고 `{start_seconds, end_seconds, text}`를 시작 순으로 낸다. 숨긴 트랙, 끈 조각, 빈 글은 없고 복합 조각 안의 것은 영상의 시각으로 옮긴다. 글은 한 줄로 만든다.
- 자막 트랙에 글이 없는 문서는 그 밖의 글자 조각 가운데 6초보다 짧은 것을 낸다.
- 대화에 주는 `pictureWords`와 달리 반복을 빼거나 줄 수나 글자 수를 자르지 않는다. 어느 초든 그 줄을 찾아야 하기 때문이다.

`videoCaptions(doc, 영상 초)`는 게시한 영상 옆에 그 줄을 보여도 되는지 정한다. 문서의 마지막 조각 끝과 영상 길이의 차이가 1.5초 이하일 때만 `{lines, project_seconds}`다(서비스는 길이를 정수 초로 세고 YouTube는 올림한다). 줄의 시각은 영상의 초다. 서비스가 센 길이에 맞춰 곡선의 초를 세므로 문서의 시각에 `영상 길이 / 문서 길이`를 곱한다. `project_seconds`는 문서 길이(초, 소수 둘째 자리)이고 `no_text_segments`에도 싣는다. 아니면 `{none}`이고 길이를 글보다 먼저 차례대로 본다: `post_length_unknown`(영상 길이를 모름), `length_differs`(올린 뒤 문서 길이가 달라져 초가 영상과 맞지 않음), `no_text_segments`(길이는 맞고 낼 줄이 없음). 화면은 길이만 맞으면 자막이 없어도 그 초에서 편집기를 열 수 있어야 하기 때문이다. 프로젝트를 찾지 못한 `not_published_from_a_fishcut_project`와 읽지 못한 `project_unreadable`은 데몬이 붙이며 `PostPictureWords`의 같은 이름과 뜻이 같다.

## 제작 단계

제작 단계(단어장 "제작 단계", #1609)는 한 프로젝트의 제작이 사람의 승인과 비용이 걸린 명령 앞에서 어디까지 왔는지다. 단계 목록과 관문의 정본은 `stage-rules.json` 하나다: CLI `stage`(`apps/cli/README.md`), 훅 플러그인 `plugins/fishcut-stage-gates`, 시험이 이 파일을 읽는다. 프로젝트 폴더의 `stages.json`은 상태만 갖는다(`schema` `fishcut.stages`, `version` 1, 단계 id마다 `status` `in_progress`나 `done`, 시각, 증거 `{path, sha256}[]`, 승인이면 사람의 말 `quote`나 카드로 승인한 표시 `via`, 묶인 것(게시할 영상 파일에 묶은 초안 승인은 `file` `{path, sha256}`), 앞선 승인 `history[]`). 판정은 순수 함수이고 파일을 읽고 쓰는 일은 CLI(`apps/cli/src/stage.ts`)가 한다. 데몬을 거치지 않고 문서 파일을 읽기만 하므로 영상 문서를 바꾸지 않는다. 단계 승인은 문서 편집의 자동 저장 규칙과 별개다(`docs/architecture.md` 4절): 대본 승인, 유료 비용, 게시처럼 사람이 정하는 제작 경계를(`.agents/skills/fishcut/references/WORKFLOW.md`의 제작 불변 규칙) 파일로 남긴다.

| 단계 | 사람 승인 | 완료 증거 |
|---|---|---|
| `facts` | 아니오 | 프로젝트의 `facts.md` |
| `plan_research` | 아니오 | 프로젝트의 `plan.md`: 타겟 시청자, 한 문장 메시지, 기획 체크리스트 항목마다의 답과 그 근거가 된 공식이나 출처. `facts`가 먼저 끝나야 한다(#2071) |
| `hook_cta_research` | 아니오 | 프로젝트의 `hook-cta.md`: 이 영상에 고른 훅 공식과 CTA 공식과 까닭, CTA 문구가 맞는 플랫폼, 훅과 CTA 체크리스트의 답. `plan_research`가 먼저 끝나야 한다(#2071) |
| `script_listener_check` | 아니오 | 첫 청취자 확인 결과 파일 `review_<n>.md`(하위 폴더도 된다) |
| `script_approval` | 예 | 승인한 대본 파일(`--script`)의 경로와 sha256, 그 줄 목록과 해시, 사람의 말(`quote`) 또는 카드 표시(`via`). 첫 청취자 확인과 두 조사 단계(`plan_research`, `hook_cta_research`)가 먼저 끝나야 한다 |
| `scene_plan` | 아니오 | 프로젝트의 `brief.md` |
| `visual_check` | 아니오 | 시각 검증 보고 파일 하나 이상(이름은 정하지 않는다). 안내선을 겹쳐 그린 `frames --guides`의 보고, 시트, 그림은 거절한다(`evidence_guides_drawn`) |
| `draft_approval` | 예 | 지금 문서의 초안 해시와 사람의 말 또는 카드 표시(`via`). `--file`이면 문서 대신 영상 파일 하나의 sha256과 경로, 사람의 말(그 파일의 게시에만 센다) |

- 단계 상태: `pending`(기록 없음), `in_progress`, `done`, `stale`(기록은 `done`인데 지금 파일과 맞지 않음). `stale`의 까닭은 증거 파일이 없거나 바뀜, 승인한 초안이 바뀜, `document.json`을 읽지 못함, 필요한 앞 단계가 `done`이 아님이다. 승인한 대본과 현재 문서 대본이 다르면 `script_approval`은 `done`으로 남고 그 차이가 이유에 표시되며, `speech.synthesize` 관문이 별도로 막힌다. `stageVerdict`가 정한다.
- 증거: 프로젝트 폴더 안의 파일만 받고 프로젝트 기준 상대 경로와 sha256으로 남긴다(`finishStage`). 사람 승인 단계는 `finishStage`로 `done`이 되지 않는다(`needs_approval`). 승인은 `approveStage`로만, 비어 있지 않은 사람의 말과 함께 남거나(`quote_missing`) 승인 카드의 해시와 함께 남는다.
- 카드로 한 승인(단어장 "승인 카드", #2791): 사람이 버튼만 눌렀으므로 말을 지어내지 않고 `via: "card"`와 빈 `quote`를 남긴다. `approvalCard`가 카드에 보일 것과 그 전부를 덮는 해시를 낸다. 대본은 `script_lines`와 `script_sha256`이다. 초안은 문서(영상의 이름과 길이 포함)와 `card_shows`가 가리키는 단계(`visual_check`)의 증거 파일이고, 해시는 `draft_sha256`에 증거마다의 경로와 sha256을 정렬해 더한 것이다. 기록하는 `draft_sha256`은 말로 한 승인과 같은 문서 해시다. 승인이 거절될 조건이면 카드도 같은 까닭으로 거절하고, 초안 카드는 띄울 때도 누를 때도 `visual_check`가 `done`이어야 한다(`stale`이면 거절). `approveStage`는 `{card: <해시>}`를 받으면 카드를 다시 만들어 해시가 다를 때 `approval_changed`로 거절한다. `via`가 있는데 `quote`에 글이 있거나, `via`가 없는데 `quote`가 비면 승인으로 세지 않는다. `via`를 모르는 이전 빌드는 빈 `quote`를 승인으로 세지 않고 `stale`로 막으므로 다시 승인받는다. 파일은 그대로 읽힌다. `quote` 칸을 아예 빼면 이전 빌드가 `history`를 읽지 못해 파일 전체를 `stages_invalid`로 거절하므로 빈 글로 남긴다.
- 한계: `visual_check`는 증거 파일에만 묶이고 문서에는 묶이지 않는다. 화면을 확인한 뒤 초안을 고쳐도 `done`으로 남으므로, 초안 승인 카드의 확인 기록이 지금 초안을 본 것인지는 판정하지 않는다.
- 대본 승인: 사람이 승인한 대본을 줄마다 한 문장으로 적은 평문 파일(`--script <파일>`, 프로젝트 안)에 묶는다. 문서에 대본이 아직 없어도 승인할 수 있다. `normalizeScriptText`가 줄 목록을 만든다: 줄마다 앞뒤 공백을 떼고 줄 끝 문자(`\n`, `\r\n`, `\r`)를 같게 보며, 빈 줄은 빼고, 줄 안의 공백과 줄 순서는 그대로다. 그 목록과 sha256(`scriptLinesSha256`)을 기록하고, 목록이 비면 거절한다(`script_file_empty`). 파일이 나중에 바뀌어도 기록한 줄 목록이 승인한 것이다. 다시 승인하면 앞 승인은 `history`로 가고 가장 새 승인만 센다(`start`로 다시 시작해도 `history`에 남는다).
- 문서의 대본 `documentScriptLines`: 문서 `script.lines`의 글만 같은 방식으로 정규화한다. 줄 id, 화자, 단어 시각은 빼므로 `script.estimate`와 `speech.align`은 대조를 바꾸지 않는다. `speech.synthesize` 관문은 이 목록이 승인한 줄 목록과 같을 때만 통과하고, 다르면 첫 차이(`firstScriptDifference`: 줄 번호, 승인한 문장, 문서의 문장)를, 문서 대본이 비었으면 `script.set` 안내를 까닭으로 낸다.
- 초안 해시 `draftSha256`: 노트를 뺀 문서 전체의 canonical JSON sha256이다. 노트는 그려지지 않아 승인을 깨지 않고, 나레이션, 정렬, 자막, BGM을 포함한 그 밖의 편집은 깬다(`status`의 까닭 "the document changed since the approval"). 그래서 초안 승인은 그 편집을 모두 끝낸 뒤 내보내기 바로 앞에서 받는다.
- 파일에 묶은 초안 승인(#1903): 다른 편집기(예: CapCut)가 내보낸 영상은 `stage approve draft_approval --file <영상> --quote "<말>"`로 그 파일의 바이트 sha256에 묶는다. 묶는 것은 사람이 승인하며 댄 경로의 파일이고, `publish review`가 게시 폴더에 만든 사본(`moov`를 앞으로 옮긴 사본은 바이트가 다르다)이 아니다. 기록은 `file` `{path, sha256}`이고 경로는 프로젝트 안이면 프로젝트 기준 상대 경로, 밖이면 파일 이름만이다(홈 폴더 경로를 남기지 않는다). `draft_sha256`은 남기지 않고 문서를 읽지 못하거나 비어 있어도 승인한다. 한 기록에 `file`과 `draft_sha256`이 함께 있으면 `stages_invalid`다. 상태는 문서와 상관없이 `done`이고 까닭이 그 파일의 게시에만 센다고 말한다. `--file`은 다른 승인 단계에서 `file_not_used`, 파일이 아니면 `file_not_found`다. 새 승인이나 `start`는 앞 승인의 `file`을 `history`에 남긴다.
- 관문 `checkGate`: `speech.synthesize`는 `script_approval`과 위의 대본 대조(규칙의 `script_matches`), `export`는 `visual_check`와 문서에 묶은 `draft_approval`(파일에 묶은 승인은 `export`를 통과시키지 않는다), `publish.upload`는 `visual_check`와 `draft_approval`이 늘 필요하고 승인이 묶인 것에 따라 올릴 파일을 판정한다. 파일에 묶은 승인(규칙의 `file_approval`)은 `--file`의 sha256이 승인한 것과 같을 때만 통과하고 내보내기 시각 조건(`export_after`)은 보지 않는다. 바이트가 다르거나 `--file`이 없으면 막는다. 문서에 묶은 승인에 `--file`이 있으면 그 파일 자체가 이 프로젝트의 완성 MP4(아래의 같은 목록, `projectExports`) 가운데 하나이고 수정 시각이 승인 시각 이후여야 하며, 아니면 `stage approve draft_approval --file`로 그 파일을 승인하라고 알린다. 파일이 아닌 `--file`은 막는다. 문서에 묶은 승인에 `--file`이 없으면 게시가 고르는 완성 MP4의 수정 시각이 초안 승인 시각 이후여야 통과한다. 올릴 파일의 해시는 CLI가 재서 `StageFacts`의 `uploadFile`로 넘긴다. 새 기본 렌더는 결과물 폴더의 `renders/`에 쓴다. 여기 있는 완성 MP4와 이전 기본 경로에서 이 프로젝트의 완료 기록(`.fishcut/exports.jsonl`)으로 확인한 MP4 중 수정 시각이 가장 최근인 파일을 고른다. 게시의 승인 해시 절차(`publish review`)는 그대로다. 관문마다 그 명령을 시작하는 CLI 낱말(`speech synthesize`, `job speech.synthesize` 등)도 `stage-rules.json`에 있고 `gateOfPositionals`가 읽는다. CLI는 이 명령을 데몬에 보내기 전에 기본으로 관문을 검사하고 막히면 종료 코드 2로 멈추며(`--skip-stage-check`로만 건너뛴다, #2481), 내장 Pi의 CLI 경계는 `--skip-stage-check`를 허용하지 않는다.
- `parseStageState`: 파일이 없으면 빈 상태, 그 밖에 스키마에 맞지 않으면 `stages_invalid`다. 깨진 파일을 "단계 없음"이나 승인으로 읽지 않는다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `bundle-rules.json` | 프로젝트 묶음에 넣는 것과 빼는 것(정본) |
| `bundle.ts` | `planBundle`, `excludedBy`, `readManifest`, 매니페스트 타입과 상수 |
| `caption-lines.ts` | `captionLines`, `videoCaptions`(게시물의 자막 줄과 초) |
| `edition.ts` | `deriveEdition`(새 판의 문서), `editionName`. 폴더 복사는 `apps/server/src/edition.ts`다 |
| `language-version.ts` | `deriveLanguageVersion`, `spokenSegments`, `languageCheck`, `foreignScripts`, `VERSION_LANGUAGES` |
| `sources.ts` | `projectSources`, `videoPage`, `referenceIdOfVideo` |
| `stage-rules.json` | 제작 단계 목록과 관문(정본). 단계 설명(`what`)의 `{cli}`는 CLI의 이름 자리이고 읽는 쪽이 채운다(`stageWhat`, `nextStage`는 CLI가 불린 이름을 받는다, #2354). 이 모듈은 웹 묶음에도 들어가서 프로그램 폴더의 이름을 스스로 알지 못한다 |
| `stages.ts` | `parseStageState`, `normalizeScriptText`, `scriptLinesSha256`, `documentScriptLines`, `firstScriptDifference`, `draftSha256`, `stageVerdict`, `startStage`, `finishStage`, `approveStage`, `approvalCard`, `checkGate`, `gateOfPositionals`, `nextStage` |

시험: `project.test.ts`(묶음 계획과 매니페스트 검사, 언어판이 남기고 비우는 것, 번역한 줄이 닻을 다시 묶음, 언어 점검). `stages.test.ts`(상태 파일 읽기와 손상, 대본 줄 정규화와 첫 차이, 초안 해시, 증거와 승인의 거절, 승인 기록, 카드로 한 승인, 승인본과 문서 대본의 대조, 관문, 파일에 묶은 초안 승인). 분리된 소리 파일과 옛 묶음의 실제 내보내기/가져오기는 `apps/server/test/bundle-stems.test.ts`, 데몬과 CLI 전체는 `apps/cli/test/project-bundle.e2e.test.ts`, 화면은 `apps/web/test/project.e2e.test.ts`다. 새 판의 문서는 `edition.test.ts`, 폴더 복사는 `apps/server/test/project-edition.test.ts`, 데몬과 CLI 전체는 `apps/cli/test/project-edition.e2e.test.ts`다. 영상 출처는 `sources.test.ts`, 분석 프로젝트와 함께 데몬과 CLI 전체는 `apps/cli/test/project-sources.e2e.test.ts`.
