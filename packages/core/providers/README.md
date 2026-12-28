# packages/core/providers

영상 문서 밖의 무거운 생성과 측정 작업(음성, 이미지와 영상 생성, 정렬, 3D 무대, HyperFrames 컴포지션, Manim 도식, 레퍼런스 분석과 소리 분리, 곡 인식)을 맡는 층이다. 능력은 인터페이스, 공급자는 클래스, 모델은 데이터다. 새 공급자나 모델을 더할 때 이 폴더의 기존 코드나 데몬을 고치지 않는다.

- 공급자는 데몬의 작업자 프로세스(`apps/server/src/worker.ts`)에서만 돈다. 브라우저 묶음에 넣지 않는다(`Bun.spawn`, ffmpeg를 쓴다). 프로그램을 띄우지 않는 읽기 호출(공급자 탐색, 소리 검색의 검색과 미리듣기)만 데몬 프로세스가 부르고, 파일을 만드는 일(소리 검색의 받기 포함)은 작업자 작업이다.
- ffmpeg와 ffprobe는 고정 빌드다(`packages/core/ffmpeg/README.md`, #1114). TypeScript는 `FFMPEG`, `FFPROBE`를 import하고, 공급자가 띄우는 프로그램(Python, HyperFrames, ManimGL, demucs)은 `LocalProvider`가 넘기는 `FISHCUT_FFMPEG`, `FISHCUT_FFPROBE`와 앞에 붙은 빌드의 `bin` 폴더를 받는다. PATH에서 찾지 않는다. `available()`이 보는 ffmpeg, ffprobe는 고정 빌드가 있는지(`ffmpegMissing`)다. yt-dlp는 `--ffmpeg-location`으로 같은 ffmpeg를 받는다.
- 공급자는 영상 문서를 보지 않는다. 평범한 칸(글, 목소리, 언어, 경로)을 받고 파일과 평범한 JSON을 돌려준다. 결과를 문서에 넣는 일은 데몬의 작업 종류(`apps/server/src/speech/speech-jobs.ts`)가 명령과 기록의 `writeBack`으로 한다.
- 음성과 소리 분리 모델의 가중치는 공급자가 작업 중에 받지 않는다. 사람이 시작한 모델 받기(화면의 `모델 받기`, CLI `models download`)가 `models.json`의 `weights`와 선택한 `params.revision`을 Hugging Face 캐시에 넣고, 끝난 뒤 탐색 상태를 다시 확인한다. 모델이 없으면 데몬이 작업을 시작하기 전에 `model_missing`으로 거절한다(`requireModelFiles`, #1666). `whispermlx`는 예외다: 정렬과 전사에 쓰는 모델을 첫 실행에 스스로 받으므로 첫 단어 시각은 몇 분이 걸리고, 그동안 작업 메시지가 「단어 시각 모델 받는 중 (처음 한 번)」이다.
- Python은 모델에 묶인 부분(mlx-audio, ONNX Runtime의 Supertonic, whisper, Demucs, manimlib)만 맡고 파일만 주고받는다(Q13). 임시 예외: `music/python/shazam_job.py`는 모델에 묶인 코드가 아니라 비공식 Shazam 클라이언트 `shazamio`를 부르는 shim이다(`docs/decisions/2026-11.md` 2026-11-10, #1084). ShazamKit 공급자가 들어오면 끝난다. 원곡의 구간 찾기(`reference/python/bgm_align_job.py`)도 모델에 묶이지 않은 신호 처리지만 예외로 둔다(#1428, 아래 「원곡 찾기」). `providers.test.ts`의 "python boundary" 시험이 이 폴더의 `.py`가 문서 칸 이름(`tracks`, `assets`, `document.json` 등)을 쓰면 실패한다. Python 공급자를 부르는 코드는 그 Python이 받는 파일을 시험한다(`visual/manim.test.ts`의 "python boundary": 요청 파일과 시계 파일 두 개에 문서 칸이 없다). 작업 폴더 도구 `visual/hyperframes/python/`(list-card 빌드, stick-figure 조립)과 `visual/stage3d/`(3D 키트)는 자기 작업 폴더와 키트 파일을 읽으므로 이 검사에서 빼고(`TOOL_DIRS`), 각자의 `tests/`가 돌린다. 이 도구들은 자기 작업 폴더 계약을 가지므로 별도 검사한다.

## 새 능력을 더할 때

새 공급자나 모델과 달리 새 능력(작업 종류)은 이 다섯 곳에 등록한다. 레퍼런스 분석(#904)과 HyperFrames 공급자가 모두 같은 곳을 고쳤으므로 병합 충돌이 나는 곳도 이 다섯 곳이다.

| 등록 지점 | 더하는 것 |
|---|---|
| `capabilities.ts` | 능력 id(`CAPABILITIES`) |
| `setup.ts` | 기본 공급자 등록(`createDefaultProviders`) |
| `models.json` | 능력의 모델 목록(`capability`, `served_by`) |
| `apps/server/src/daemon.ts` | 작업 종류 목록(`JOB_TYPES`, `referenceJobTypes` 같은 모듈별 목록을 `JobQueue`에 넘기는 곳) |
| `apps/server/src/worker.ts` | 작업자 프로세스가 능력 id로 공급자를 불러 실행하는 곳 |

## 구성

| 파일 | 하는 일 |
|---|---|
| `capabilities.ts` | 능력 id: `text_to_speech`, `alignment`, `visual_stage3d`, `visual_composition`, `visual_manim`, `reference_analysis`, `reference_download`, `reference_separation`, `music_recognition`, `music_generation`, `sound_effect_generation`, `image_generation`, `video_generation`, `video_restyle`, `background_removal`, `video_ai_edit`(아래 "영상 편집"), `font_recognition`(단어장 "폰트 식별", `font/types.ts`, 공급자 `whatfontis`), `translation`(단어장 "번역", `translation/types.ts`의 `Translation.translate({model, texts, from?, to})`, 기본 공급자 없음: 설치된 무료 로컬 번역 모델이 없다, #1162), `audio_search`(단어장 "소리 검색", `audio/search.ts`의 `AudioSearch`, 아래 "소리 검색"), `audio_embedding`(단어장 "소리 묘사", `audio/embedding.ts`의 `AudioEmbedding.embed({model, clips, texts})`: 소리 파일 토막과 문장을 같은 공간의 벡터와 소리 숫자로 묘사한다. 공급자 `clap`, 모델 `clap-htsat-unfused`가 기본, 아래 `sfx-match.ts` 줄), `visual_search`(단어장 "사진과 영상 검색", `visual-search/search.ts`의 `VisualSearch`, 아래 "사진과 영상 검색") |
| `provider.ts` | `Provider` 기반 클래스, `ProviderRegistry`(열린-닫힌 등록, `require(id, 능력)`), `ProviderError {code, retryable}`, `RunContext {workDir, progress, signal}` |
| `local.ts` | `LocalProvider`: 이 기기에서 프로그램을 돌리는 공급자의 기반. 파일 규약(아래), Hugging Face 캐시의 가중치 확인(`missingWeights`), `onPath` |
| `api.ts` | `ApiProvider`: 원격 서비스 공급자의 뼈대(API 공급자, 단어장). 유료 공급자는 작업이 허락하지 않으면(`RunContext.allowPaid`, 작업자가 API 모델을 이름으로 고른 작업에만 켠다) 거절하고, 키는 키 읽기 함수로만 받는다(기본은 `keys.ts`). 실패를 가른다: 키 거절(401, 403), 크레딧 없음(402), 잘못된 요청(400, 404, 422)은 끝이고, 429만 다시 시도할 수 있고(`retryable`), 청구됐는지 모르는 것(5xx, 끊김)은 `billing_unknown`이며 다시 부르지 않는다. 메시지는 키를 `[key]`로 가린다. `keyRequired: false`인 공급자(소리 검색의 Openverse)는 키 없이도 `available`이고 목록에서 `configured`이며, 키는 한도를 늘릴 때만 쓴다. 서비스 주소는 `FISHCUT_API_BASE_<공급자 id>`로 바꿀 수 있고(시험의 가짜 서버), `FISHCUT_API_FAKE_ONLY=1`이면 이 컴퓨터가 아닌 주소는 호출 전에 거절한다. 어디서 읽을지는 호출하는 쪽이 정한다. 예: 환경변수). 이 goal에서는 유료 호출을 하지 않는다 |
| `key-service.ts` | 설정 화면과 `keys`의 뿌리(#947): 키 줄 목록, 저장, 지우기, 무료 연결 확인(단어장 "연결 확인"), 마지막 결과(메모리). 아래 "키 저장과 연결 확인" |
| `keys.ts` | API 키(단어장)의 읽기와 저장(`KeyStore`). 이름은 `packages/core/providers/api-keys.json`(`API_KEY_NAMES`), 값은 macOS 키체인(서비스 `fishcut`, 환경변수 `FISHCUT_KEYCHAIN_SERVICE`로 바꿈, 시험은 아무도 안 쓰는 이름으로 바꿔 진짜 키체인을 읽지 않는다) 다음 같은 이름의 환경변수. `keyStatuses`는 이름과 있음/없음과 출처(`keychain`, `environment`)만 돌려준다. 값을 돌려주는 것은 공급자가 요청 직전에 부르는 읽기 함수(`createKeyReader`)뿐이고 어디에도 출력하거나 저장하지 않는다. `scrubSecrets`는 서버가 되돌려 준 글에서 키(그대로, URL 인코딩, base64)를 `[key]`로 바꾼다 |
| `remote/` | API 공급자 셋(#304). `typecast.ts`(`POST /v1/text-to-speech`, `X-API-KEY`, WAV 응답), `elevenlabs.ts`(`POST /v1/text-to-speech/{voice_id}?output_format=pcm_24000`, `xi-api-key`, PCM을 `wav.ts`가 WAV로 감쌈), `inworld.ts`(`POST /tts/v1/voice`, `Authorization: Basic <키>`, `audioEncoding: LINEAR16`의 Base64 WAV 응답, #1276), `openrouter.ts`(`POST /api/v1/images`, Bearer, `b64_json`), `gemini.ts`(`POST /v1beta/interactions`, `x-goog-api-key`와 `Api-Revision`, `store: false`, 이미지는 `steps[model_output].content[image].data`의 Base64, #2421), TTS 셋의 공통 `tts.ts`(줄마다 요청 하나, 목소리는 서비스 목소리 id 프리셋만). 선은 각 서비스의 공개 문서(2026-11)를 따랐고 실제 서비스에는 아직 호출하지 않았다(실제 유료 호출은 사용자가 키를 넣고 요청할 때) |
| `image/types.ts` | 능력 `image_generation`: `ImageGeneration.generate({model, prompt, out})`. OpenRouter, Gemini, ComfyUI, Codex, Grok이 구현한다. `image/codex.ts`의 `CodexImageProvider`(모델 `codex-image`)는 사용자의 `codex` CLI를, `image/grok.ts`의 `GrokImageProvider`(모델 `grok-image`)는 사용자의 `grok` CLI를 임시 작업 폴더에서 실행한다(#1616, #1929). `image/signature.ts`가 PNG/JPEG/WebP 서명 검사 하나를, `image/agent-image.ts`가 두 에이전트 공급자가 함께 쓰는 두 단계를 맡는다: `agentOutput`은 띄운 프로그램이 끝나기를 기다리고 시간 제한이나 취소에 프로그램을 끝내 `timeout`이나 `canceled`를 던지며, `rewriteAsPng`는 결과를 들이기 전에 크기를 검사하고 고정 ffmpeg로 다시 쓴다 |
| `video/restyle.ts` | 능력 `video_restyle`(AI 화풍, 단어장, #1160): `VideoRestyle.restyle({model, input, range, prompt, out})`. 영상 파일 하나와 원본 구간, 화풍 글을 받아 같은 길이의 mp4 하나를 쓴다. 등록된 공급자와 모델은 없다(유료 API와 네트워크를 쓰지 않는다). 공급자 모듈(`FISHCUT_PROVIDER_MODULES`)이 공급자와 모델을 더하면 데몬 작업 `video.restyle`(`apps/server/README.md`)이 다른 고침 없이 돈다 |
| `listing.ts` | `GET /api/models`와 CLI `models`가 보이는 목록. 모델마다 `runs`(`local`/`api`), `state`(`configured`, `key_missing`, `missing`, `unsupported`. `missing`은 `weights`가 있고 공급자의 `inspectModel`이 파일이 없다고 한 모델이다, #1666), 필요한 키의 이름(`key_name`), 마지막 성공 시각(`last_success_at`, 데몬이 `<data>/provider-status.json`에 적는다) |
| `models.json`, `catalog.ts` | 모델 목록(데이터 하나). 모델마다 `capability`, `served_by`(공급자 id), `languages`, `default_for`, `weights`, 공급자별 `params`, 고를 수 있는 목소리 `voices?`(`[{id, label, languages?}]`, 프리셋 목소리 모델만). `voices`는 `params` 밖에 둔다: `params`는 음성 클립 캐시 키에 들어가서 목록을 고치면 캐시가 모두 빗나간다. `modelSummary`가 화면에 보일 모양(데몬 `GET /api/models`)이다 |
| `cost.ts` | 「예상 금액」(단어장, #1888): 모델의 `price`(`ModelPrice`)와 작업이 보낼 양으로 계산하는 순수 함수. `estimate(model, 양)`, 여러 모델을 합치는 `estimateJob`, 호출 하나가 보내는 양 `callCounts`(데몬 작업과 화면이 같이 쓴다)와 가격 하나로 계산하는 `estimateCall`(화면), 모양 검사 `priceProblem`(카탈로그가 읽을 때 부른다), 낡은 가격의 기준 `PRICE_STALE_DAYS`. 아래 「예상 금액」 |
| `setup.ts` | `createDefaultProviders()`(기본 공급자 + `models.json`), `loadProviders(env)`: `FISHCUT_PROVIDER_MODULES`(`:`로 나눈 절대 경로)의 모듈이 `registerProviders(registry, catalog)`로 공급자와 모델을 더한다. 데몬과 작업자가 같은 방법으로 만든다 |
| `speech/` | 음성 능력과 그 공급자, 아래 |
| `visual/` | 3D 무대 능력(`VisualStage3d`)과 Blender EEVEE, Blender + Unity 공급자, HyperFrames 컴포지션 능력(`VisualComposition`)과 HyperFrames 공급자, Manim 도식 능력(`VisualManim`)과 ManimGL 공급자, 아래. 프로그램 쪽이 같이 쓰는 도우미(폴더를 링크를 따라가지 않고 걷기, 복사본의 링크 검사, sha256, ffprobe로 클립 읽기, 프로그램 입구 `runProgram`)는 `clip-files.ts` 하나다 |
| `reference/` | 레퍼런스 분석 능력(`ReferenceAnalysis`)과 로컬 공급자, 내려받기(`ReferenceDownload`), 소리 분리(`ReferenceSeparation`)와 효과음 후보, 아래 |

## 로컬 공급자의 파일 규약

`LocalProvider.exchange(name, request, ctx)`가 한 번의 실행이다.

1. `<workDir>/<name>.request.json`(모드 0600)에 요청을 쓴다. 평범한 칸만 넣는다.
2. 하위 클래스의 `command({request, result})` argv를 실행한다. 프로그램은 요청 파일을 읽고 결과 JSON을 결과 파일에 쓴다.
3. 진행률은 stdout의 JSON 한 줄 `{"progress": 0.5, "message": "..."}`이다. 나머지 출력은 기록이다.
4. 오류는 `ProviderError`다: `tool_missing`(실행 파일 없음), `tool_not_started`(파일은 있는데 실행하지 못함, 원인 이름 포함), `provider_failed`(0이 아닌 종료, stderr 끝부분 포함), `no_result`, `bad_result`, `cancelled`(`signal`). 프로그램 시작 실패, 연결 실패, JSON 답 읽기, 크기를 제한한 바이트 답 읽기는 `external.ts`의 `startFailure`, `connectionText`, `answerJson`, `answerBytes`를 쓰고, 프로그램이 돌며 쓰는 출력을 줄 단위로 읽을 때는 같은 파일의 `eachLine`을 쓴다. 문장에는 런타임이 붙인 원인 이름(`ECONNREFUSED` 등)만 넣고 오류의 원문은 넣지 않는다. 원문에 키가 든 주소가 있을 수 있다(#2224). stderr는 `safeExternalTail`로 가리고 자른다.

## 음성 (`speech/`)

| 파일 | 하는 일 |
|---|---|
| `types.ts` | `TextToSpeech.synthesize`(줄마다 원본 클립 하나, 선택 `sampling`: 다른 판), `Alignment.align`(들린 단어와 시각). 다듬기와 속도 맞춤은 공급자 일이 아니다 |
| `local-speech.ts` | `supertonic`(한국어 기본, `python/supertonic_job.py`: 8단계, 속도 1, 스레드 2, 120자 덩어리. 줄마다 시드를 다시 두어 같은 줄은 같은 클립. 고정 리비전 스냅숏만 읽고 없는 파일 경로를 `model_missing`으로 알린다. 도우미(`python/supertonic.py`, MIT, 라이선스는 옆의 `python/SUPERTONIC-CODE-LICENSE`)는 이 폴더에 있다(`local-speech.ts`의 `SUPERTONIC_HELPER`)), `mlx-qwen3-tts`(`python/tts_job.py` -> `python/tts.py`의 `gen_one`, `sampling.temperature`는 `--temperature`), `whispermlx`(`python/align_job.py` -> `python/item_timings.py`의 고정 whispermlx 명령과 반복 검사). shim이 요청 파일을 그 함수 호출로 바꾼다 |
| `pipeline.ts` | `synthesizeNarration`: 줄별 클립 캐시 -> 합성(없는 클립 키만, 같은 대사는 한 번, 목소리 설정마다 묶음 한 번) -> 다듬기 -> 속도 맞춤 -> 잇기 -> 목소리 효과, 줄 구간과 소리 시작점과 그 줄을 읽은 모델, 목소리, 화자. 줄의 `speaker`가 `speakers`에 있으면 그 목소리 설정(공급자, 모델, 목소리)으로 읽는다. 내장 유료 음성 공급자는 줄마다 성공한 클립을 바로 캐시에 넣어 뒤의 줄이 실패해도 다음 작업에서 재사용한다. `alignNarration`: 정렬 -> 무음 측정 -> 단어 대응 |
| `voice-fx.ts` | 목소리 효과(#866): list-card 믹서의 `visual/hyperframes/python/voice_fx.py`와 같은 계획(줄은 앞뒤 쉼의 가운데까지, 같은 효과의 이웃 줄은 한 구간), 교차 페이드 그래프, 음량 맞춤. 프리셋 데이터는 두 쪽이 같이 읽는 `packages/core/providers/speech/voice-fx.json` 하나다 |
| `voice-record.ts` | 나레이션 목소리 기록(단어장, #1623): 나레이션 에셋의 출처 `params`에서 지금 목소리(`voiceRecordOf`)와 앞에 쓴 목소리(`voiceHistoryOf`, 칸 `voice_history`), 둘을 합쳐 같은 목소리는 한 번인 줄(`voicesMadeOf`), 다시 만들 때 뒤에 서는 줄(`voiceChainOf`: 만든 나레이션은 제 목소리와 기억한 줄, 끝나지 못한 자리 표시는 실어 온 줄만)과 그 줄에서 새 목소리를 뺀 `voice_history`(`voiceHistoryFor`, 최근 것부터 `VOICE_HISTORY_LIMIT`개). 입출력이 없는 순수 코드라 브라우저도 `@fishcut/core/providers/voice-record`로 읽는다 |
| `audio.ts` | ffmpeg 단계: 무음 찾기, 앞뒤 다듬기, 간격 잇기와 `atempo`, sha256. 녹음된 말의 쉼 `recordedPauses`(첫 소리 흐름만, 그 파일의 최대 음량 기준, #1716) |
| `align-words.ts` | 정렬 어댑터 `mapWords`: 들린 단어 -> 대본 단어 시각(글자 단위 최장 공통 부분열, 대응 없는 단어는 이웃 사이에 두고 표시). 대본 없는 녹음된 말의 시작 보정 `recordedOnsets`(#1716) |
| `estimate.ts`, `rules.json` | 음절 세기와 길이 추정, 언어별 계획 추정 속도(`estimate_rate`, `estimateRate(언어)`: 나레이션이 생기기 전에 대본을 펼치는 값이고 나레이션을 만드는 속도가 아니다). 음성 수치(간격, 다듬기 기준, 긴 쉼, 최소 대응 비율, 녹음된 말의 쉼 뒤 시작 `recorded_onset`)의 정본 |
| `voice-presets.json`, `voice-presets.ts` | 목소리 프리셋(단어장, #1675)의 공용 묶음: 언어, 모델, 목소리, 속도, 발화 지시와 근거 `source`. (모델, 언어)마다 하나이고 개인 복제 음성은 넣지 않는다. `findSharedVoicePreset`, `rateForModel(모델, 언어)`(그 모델과 언어의 공용 프리셋 속도, 없으면 `estimateRate`), `presetPick`(작업과 스타일이 읽는 모델, 목소리, 발화 지시), `voicePresetFieldProblems`(내 목소리 프리셋 저장 검사). 대본 스타일은 `preset` id로 가리키고(`packages/core/templates/voice.ts`) 속도를 정하는 순서는 `.agents/skills/fishcut/references/voice-and-timing.md` 1절이다. 이 기기의 내 목소리 프리셋은 `apps/server/src/speech/voice-presets.ts` |
| `readings.ts`, `readings.json` | 읽기 사전 하나(#829, #866): 쓴 말 -> 읽는 말(듣고 확인한 모델 습관만. 이름과 낱말로 읽는 약어의 한국어 표기는 영상마다 이 영상의 읽기가 갖는다, #2193), 주소 읽기, 단위 앞 숫자 읽기(KB, MB, GB, TB, PB 포함), 대문자 약어 읽기(`acronyms`, `readAcronyms`: 대문자 ASCII 2~5자를 알파벳 이름으로 이어 읽고, 숫자나 소문자가 섞인 말과 `as_words`는 읽지 않는다. 읽기가 먼저 적용되고 숫자 읽기 뒤에 돈다, #2193). `unreadWords`와 `summarizeUnread`(#2193)는 읽기 규칙을 지난 뒤에도 어떤 읽기도 덮지 않은 로마자 낱말(여러 낱말로 된 이름은 한 구)을 쓴 글의 자리와 함께 돌려주고, `latin_checked_languages`(지금 `ko`)의 언어만 점검한다. 한국어 음성 모델이 글자대로 읽는 것을 막는 점검이라 `speech.synthesize`가 시작 전에 `reading_missing`으로 멈추고 `readings check`와 편집기의 "읽기 없음" 표시가 같은 함수를 쓴다. 쓴 말과 읽는 말이 같은 읽기는 "그대로 읽어도 된다"는 정함이다. 합성(`spokenText`)과 정렬(`spokenWords`)은 같은 읽기 규칙을 쓴다. 사람이 더하는 읽기(#2168, 단어장 "이 영상의 읽기", "내 읽기 사전")는 사전 위에 얹는 층이다: `mergeReadings`가 이 영상의 읽기 > 내 읽기 사전 > `readings.json` 순으로 합치고(같은 쓴 말은 위 층이 이기고 아래 항목은 빠진다), 합성(`SynthesizeOptions.readings`)과 정렬(`AlignOptions.readings`)이 그 사전으로 `spokenText`를 부른다. 화면의 덧붙인 읽기는 `readingSpans`(쓴 글의 어느 구간이 어떤 읽는 글이 됐는지, 겹친 구간은 합치고 같은 것은 뺀다. 이어 붙이면 `spokenText`와 같다)가 정하므로 읽기 규칙을 다시 만들지 않는다. 사람이 더한 한글 끝 읽기(`edge: "open"`)는 "24시간을"처럼 조사 앞에서도 맞는다. 노드 없이 쓰는 내보내기는 `@fishcut/core/providers/readings` 정렬도 여러 단어로 된 이름을 함께 읽고 각 단어의 시각을 보존한다. 맞추기 규칙은 `.agents/skills/fishcut/references/voice-and-timing.md` 5절 |

### 이슈별로 이 층이 맡은 것

| 이슈 | 어디서 | 규칙 |
|---|---|---|
| #43 약한 첫소리 | `audio.ts` `trimClip`, `rules.json` `lead_trim` | 앞 무음은 -50 dB로 재고, 맨 앞 40ms의 잡음은 소리로 치지 않으며, 소리 시작 50ms 앞에서 자른다(the previous setting was -40 dB, 20ms) |
| #748 줄 첫 단어가 무음을 포함 | `align-words.ts` | 단어 시작이 측정한 무음 안이면 무음 끝으로, 줄 첫 단어는 합성 때 잰 줄 소리 시작점보다 앞서지 않는다. 옮긴 단어는 `start_moved_*`로 표시하고, 첫 단어 전체가 시작점 앞이면 같은 줄에서 다음으로 대응한 단어의 경계까지 앞쪽 단어 시각을 나눠 `timing_interpolated`로 표시한다. 같은 줄 안에 시각을 나눌 구간이 없으면 `timing_unresolved`로 알린다 |
| #1716 녹음된 말의 쉼 뒤 첫 단어가 늦게 시작 | `audio.ts` `recordedPauses`, `align-words.ts` `recordedOnsets`, `rules.json` `recorded_onset` | 자동 자막 작업이 쓴다. 쉼은 그 파일의 최대 음량 - 35dB 아래로 80ms 이상(#748의 -40dB는 카메라 소리에서 단어 사이 쉼을 못 잡았다). 쉼마다 쉼 시작 뒤 첫 단어(글자나 숫자가 있는 것)의 시작이 쉼 안이거나 쉼 끝 뒤 200ms 안이면 쉼 끝으로 옮긴다. 옮기는 폭은 200ms까지이고, 단어를 비우거나, 먼저 들린 단어(문장부호 하나도) 안이나 그 앞으로 옮기지 않는다. 근거는 사람이 옮긴 7곳, 영상 1편이다(2026-11-25). 시험 `recorded-onsets.test.ts` |
| #827 합성 없이 속도 맞춤부터 | `pipeline.ts`, 작업 `from: "fit"` | 원본 클립은 (공급자, 모델, 목소리, 언어, 읽기 적용한 글)의 sha256으로 `<data>/cache/speech/`에 둔다. 같은 작업에서 키가 같은 줄은 한 번만 합성하고 각각의 시각에 배치한다. `from: "fit"`은 캐시에 없는 줄이 있으면 `cache_miss`로 멈추고 합성하지 않는다. 정렬 모델은 언어로 고른다(`models.json`의 `align_models`, 한국어만 wav2vec2 지정) |
| #829 낱말 안 긴 쉼, 읽기 사전 | `align-words.ts`, `readings.json` | 한 대본 단어 안의 무음이나 그 단어로 대응한 들린 조각 사이 간격이 300ms 이상이면 `long_pause_in_word`. 사전의 `status: ok` 읽기만 합성 글에 넣고, 대응은 읽기 형태로 한다 |
| #866 Supertonic, 읽기 사전 하나, 효과, 화자 | `local-speech.ts`, `readings.json`, `voice-fx.ts`, `pipeline.ts` | 한국어 기본 모델은 `supertonic-3`(`M1`)이고 영어 기본은 Qwen3-TTS다. 클립 키는 `sampling`이 있을 때만 그것을 넣어 옛 캐시가 그대로 맞는다. 화자마다 목소리 설정이 다르면 클립 키도 다르다. 효과는 이은 결과에만 걸고 원본 클립은 마른 소리로 둔다 |
| #825 길이 계획과 속도 맞춤의 음절 수 | `estimate.ts` | `estimateSyllables`가 하나뿐이다. 계획(`estimateLineUs`, `estimateNarrationUs`)과 속도 맞춤(`tempoForRate`)과 결과의 실측 속도가 모두 이것을 쓴다. 영어는 단어당 2가 아니라 모음 묶음, 짧은 대문자 약어는 글자 수다. planner는 계획 길이를 이 함수로 낸다 |

## 3D 무대 (`visual/`)

| 파일 | 하는 일 |
|---|---|
| `types.ts` | `VisualStage3d.renderStage3d({model, stage3d, only, out, cacheDir})`: 3D 무대(공급자 형식의 평범한 JSON)와 컷 id를 받아 컷마다 클립 하나(`{id, file, frames, fps, w, h, duration_us, alpha, sha256, bytes, recipe}`)를 돌려준다. `stage3dOutline`은 kit 형식 3D 무대의 컷 id와 프레임 수만 읽는다(데몬이 자리 표시 길이를 정할 때) |
| `blender-kit.ts` | 새 키트 컷의 기본 모델 `blocks-eevee`를 담당하는 `blender-eevee` 공급자. Python 3, uv, Blender와 ffmpeg로 그린다. Unity 설치 없이 쓸 수 있다 |
| `blender-unity.ts` | 기존 Unity 컷용 `blender-unity` 공급자(모델 `blocks-kit`). `available()`은 EEVEE와 공통인 도구에 더해 저장소 체크아웃과 Unity 설치를 확인한다 |
| `cozyclay.ts`, `stage3d/cozyclay/previz_job.py` | `cozyclay` 공급자(모델 `cozyclay-previz`, `default_for` 없음, AGPL-3.0 배포판을 명령줄로만 부르고 코드는 담지 않는다. 버전 정본은 `stage3d/cozyclay/VERSION`). `visual_stage3d` 능력의 `renderStage3d`가 `previzMotionStage`의 `fishcut.previz-scene` 컷만 받아 컷마다 불투명 mp4(`alpha: false`) 하나를 쓴다. 프로그램 쪽은 스튜디오 잠금을 잡고 `studio.sh`로 스튜디오를 한 번 띄워, 컷마다 3D 무대를 짓고 인물 동작을 `motion.compile`로 설치하고(거절되면 덜어 내는 단계 `rung`), 카메라 키를 CozyClay `shot` 하나에 60개 이하로 나눠 놓고, `capture --frames`로 모든 프레임을 120프레임씩 찍어 고정 ffmpeg로 정확한 프레임 수의 mp4로 묶은 뒤 스튜디오를 내린다. 어느 프레임도 붙잡지 않는다. 컷마다 `rung`과 손목 확인(`checks`)을 결과에 더한다. 다른 형식의 컷을 주면 `bad_request`로 거절한다. 데몬 작업은 `reference.previz`(`apps/server/README.md`), `visual3d.render`에는 연결하지 않는다(그 작업은 알파 webm을 문서의 조각으로 놓는다) |
| `stage3d-kit-schema.ts` | 3D 키트 `module.json`의 모양과 그 위의 순수 함수(#837, #1873, `node:`를 가져오지 않아 화면이 `@fishcut/core/providers/visual/stage3d-kit-schema`로 가져온다): `Stage3dKit`, `Stage3dKitModule`, `Stage3dParamSpec`, 고칠 수 있는 값 종류 `STAGE3D_EDITABLE_TYPES`, `stage3dKitModule`, `stage3dModuleOf`(종류의 모듈: 컷이 말한 것, 아니면 키트 기본값), `normalizeStage3dCut`(키트가 채우는 값까지 적은 컷), `stage3dValueProblem`(값이 모듈 값에 맞는지). 커널(`kernel`)만 가져오고 명령(`commands/stage3d.ts`)과 `stage3d-kit.ts`가 이것을 가져간다 |
| `stage3d-kit.ts` | 3D 키트를 데이터로(#837): `loadStage3dKit`(모듈 폴더마다 `module.json` 그대로와 `kit/defaults.json`), `isKitModel`(모델 `params.stage3d_file`이 `kit-cuts`), `stage3dCutKey`(클립 캐시 키: 공급자와 모델 id, 모델의 `params`와 `weights`, 컷 목록 밖 3D 무대, 컷, 키트 모델이면 그 컷이 쓰는 모듈 폴더의 모든 파일과 `STAGE3D_KIT_CODE`의 sha256), `kitCutsProblem`(키트의 `cli.py render --dry-run`으로 그 컷 파일이 렌더되는지, 조합 규칙은 키트 하나가 갖는다). 시험 `stage3d-kit.test.ts` |
| `visual/skill-renderer.ts` | [스킬에 든 3D 렌더러](../../../apps/cli/README.md#스킬의-3d-렌더러)용 로컬 공급자와 모델 `skill-renderer`. 작업자가 설치와 코드 해시를 확인한 뒤 넘긴 바이트와 앱의 실행 파일만 사용한다. 격리 창의 RGBA 스트림을 컷마다 고정 FFmpeg로 인코딩한다. 앱과 공급자가 읽는 종료 코드는 `visual/skill-renderer-exit.json`에 있다 |
| `stage3d-cli.ts` | 공급자의 프로그램 쪽. 요청의 3D 무대를 작업 폴더에 쓴다. 모델에 맞춰 키트 CLI(`stage3d/kit/cli.py`)의 `render`에 `--renderer eevee` 또는 `--renderer unity`를 주고 알파 클립의 컷별 manifest를 결과로 바꾼다. 진행률은 렌더된 컷마다 한 줄. Unity 프로젝트(`<cacheDir>/build`)는 `build.lock` 폴더로 한 번에 하나만 쓴다 |
| `stage3d/` | 3D 무대 도구: Blender 키트(`kit/`, `./fishcut 3d`), toon3d, Unity 렌더러(`unity/`), 연속성 원장 검사(`continuity.py`), 시험(`tests/`, AC-8의 `tests/fixtures/3d-alpha/cuts.json`). 계약과 순서는 `stage3d/README.md`. JavaScript는 Node에서 CommonJS로 돈다(`stage3d/package.json`, `packages/core`는 ES 모듈 패키지) |

같은 컷을 다른 렌더러로 그릴 때는 `visual3d.regenerate_cut`에 `segment_id`와 새 `model`을 준다. 생략하면 그 조각이 마지막으로 쓴 모델로 그린다. 키트 호환 모델은 `params.stage3d_file`을 `kit-cuts`로 지정한다. 작업자는 임시 폴더 `out`에 요청한 컷마다 `<id>.webm` 하나를 받는다. 프로젝트에 복사하기 전에 경로, 바이트 수, SHA-256을 확인하고 ffprobe로 3D 무대 크기, 초당 프레임 수, 프레임 수와 소리 없는 VP9 영상 한 개의 알파 표시를 검사한다. 캐시 파일도 같은 검사를 한다.

외부 공급자는 실행 파일이나 가중치가 바뀔 때마다 모델의 `params.renderer_version`을 새 문자열로 지정한다. 빌드 해시를 써도 된다. 빈 문자열이거나 생략하면 그 공급자의 클립 캐시를 읽거나 쓰지 않는다. 내장 Blender EEVEE와 Blender + Unity는 키트 파일과 코드 해시를 쓴다. 조각이 가리키는 에셋의 `provenance.recipe_hash`와 이번 키가 같으면 다시 그린다. 예전에 쓴 다른 모델로 돌아가면 그 모델의 같은 키로 저장한 클립을 재사용할 수 있다.

투명 배경은 kit의 `void` 배경 세트처럼 바닥과 벽이 없는 배경 세트일 때 소품만 남는다. 데몬 작업은 `apps/server/README.md`의 "3D 무대 작업"이다.

## HyperFrames 컴포지션 (`visual/`)

컴포지션(`data-composition-id`가 붙은 HTML 한 단위, `docs/glossary.md`) 폴더 하나를 클립 하나로 만든다.

| 파일 | 하는 일 |
|---|---|
| `composition.ts` | `VisualComposition.renderComposition({model, dir, entry?, alpha, out})` -> `{file, frames, fps, w, h, duration_us, alpha, has_audio, sha256, bytes, recipe, browser_gpu}`. `compositionOutline`은 루트 컴포지션의 `data-width`, `data-height`, `data-duration`, `data-fps`(없으면 30)만 읽는다(데몬이 자리 표시 길이를 정할 때) |
| `hyperframes.ts` | `hyperframes` 공급자(모델 `hyperframes`, 기본값). 실행 설정은 `packages/core/providers/visual/hyperframes/runtime.json` 하나를 `./fishcut`과 같이 읽는다: 고정 실행 파일(`bin`), 텔레메트리와 스킬 확인을 끄는 환경 변수(`env`), 지우는 변수(`drop_env`, `GEMINI_API_KEY`), 마지막 렌더 캡처 규칙(`final_render`, 작업자 1개와 `--no-experimental-fast-capture`, #868). `available()`은 실행 파일과 ffprobe를 본다. 실행 파일은 데이터 폴더의 `hyperframes` 애드온(그다음 체크아웃의 `node_modules`)에서 찾고, 없으면 `fishcut addons install hyperframes`(`hyperframes-install.ts`)가 `bun.lock`대로 설치한다(`packages/core/addons/README.md`). `pinnedGsap`은 같은 폴더의 `hyperframes/gsap.json`이 고정한 정확한 버전과 SHA-256을 검사하고, 컴포지션 시작과 Proof가 쓴다(#1873) |
| `hyperframes-install.ts` | 고정 HyperFrames를 데이터 폴더의 `hyperframes` 애드온에 설치한다(`fishcut addons install hyperframes`). 고정 파일을 애드온 자리 옆 임시 폴더에 복사하고 지금 도는 bun으로 `bun install --frozen-lockfile`을 돌린 뒤, 실행 파일, 판, GSAP를 확인하고 한 번에 옮긴다. 프로그램 폴더에서는 아무것도 돌리지 않는다. 계약은 `packages/core/addons/README.md` |
| `hyperframes/` | 고정 HyperFrames CLI(`package.json`, `bun.lock`, `runtime.json`), GSAP 버전과 해시(`gsap.json`), list-card 컴포지션 빌드와 리그 프리셋 조립의 Python(`python/`), 막대 인물 리그(`rig/`). 폴더 안내는 `hyperframes/README.md` |
| `composition-cli.ts` | 공급자의 프로그램 쪽. 입구 파일과 루트 컴포지션을 검사하고 컴포지션 폴더를 작업 폴더에 복사해서 렌더한다(HyperFrames가 렌더하는 폴더에 `.hyperframes/`를 쓰므로 사람의 폴더는 그대로 둔다). 폴더는 링크를 따라가지 않고 걷는다: 폴더 안 파일을 가리키는 심볼릭 링크는 그 파일로 복사하고, 폴더 밖이나 폴더를 가리키는 링크, 일반 파일이 아닌 것은 복사 전에 멈춘다. 파일은 20000개, 4 GiB까지다. 복사한 뒤 복사본에 링크가 없는지 다시 본다. 조리법 해시는 복사한 파일, 모델 params, 알파, HyperFrames 고정 버전(`package.json`, `bun.lock`)을 묶는다. `@hf-progress` 줄이 진행률이 되고, 끝나면 ffprobe가 프레임을 세어 읽는다 |
| `../test/fixtures/caption-card/` | 시험과 측정용 컴포지션. 3초 1080x1920, 막대, 숫자, 0.5초마다 바뀌는 자막. 글꼴은 이 기기에 설치된 것(`local()`)이라 다른 기기에서는 글자 모양이 다를 수 있다 |

모델 `hyperframes`의 params가 GPU 모드(`browser_gpu`: `software`는 `--no-browser-gpu`, `hardware`는 `--browser-gpu`)와 화질(`quality`)의 정본이다. 기본값 `software`는 #883의 반복 렌더 측정(GPU 모드마다 10회, `scripts/proof/heavy/hf-variance.sh`)으로 골랐다: 2D 프로젝트에서 software는 10회 3종(최소 55.0 dB), hardware는 10회 9종(최소 48.24 dB)이고 시간은 같다. WebGL 화면은 software가 약 5배 느리다. `alpha: true`면 VP9 알파 WebM(`--format webm`), 아니면 H.264 MP4다. 데몬 작업은 `apps/server/README.md`의 "HyperFrames 컴포지션 작업"이다.

## Manim 도식 (`visual/`)

Manim 도식(`docs/glossary.md`) 폴더 하나(`scene.py`의 `Main`)를 시계에 맞춰 클립 하나로 그린다.

| 파일 | 하는 일 |
|---|---|
| `manim.ts` | `VisualManim.renderManim({model, dir, clock, w, h, out})` -> `{file, frames, fps, w, h, duration_us, sha256, bytes, recipe, late}`. 시계(`ManimClock`)는 초당 프레임 수(정수), 길이, 이름 붙은 큐 시각(`cues: {묶음: {키: µs}}`), 장면 구간(`scenes`)이고 모두 클립 첫 프레임부터 잰 µs다. `late`는 ManimGL의 `WARN: cue ... late` 줄(다음 큐까지 끝나지 않은 play)이다 |
| `manimgl.ts` | `manimgl` 공급자(모델 `manimgl`, 기본값). 그리는 것은 실행기 `packages/core/providers/visual/manim/prerender.py`다: ManimGL 고정 커밋과 Python을 uv 환경으로 받아 창 없이 그리고, 시계의 프레임 수(round(길이 x fps))에 맞춰 H.264로 다시 인코딩한다. ManimGL 고정값과 인코딩 설정은 그 파일 하나에 있다. `available()`은 python3, uv, ffmpeg, ffprobe와 실행기 파일을 본다. |
| `manim-cli.ts` | 공급자의 프로그램 쪽. 시계를 검사하고, Manim 폴더를 작업 폴더의 `project/manim/`으로 복사하고(`__pycache__` 제외, 링크는 `composition-cli.ts`와 같은 규칙), 시계를 실행기가 프로젝트에서 읽는 두 파일 `project/build/timeline.json`(`{fps, duration, frames, scenes}`, 시각은 초, `frames`는 가장 가까운 정수 프레임 수, 최소 1)과 `project/build/cues.json`(`{묶음: {키: 초}}`)으로 쓴다. 그 뒤 `prerender.py --project <작업>/project --video-dir <작업>/video --resolution WxH`를 부르고 클립을 `out`으로 옮겨 ffprobe로 프레임을 세어 읽는다(프레임 수와 크기가 시계와 다르면 실패). 조리법 해시는 실행기 폴더의 파일, 크기, 모델 params, 시계, 복사한 장면 파일을 묶는다 |

Python(ManimGL)이 받는 것은 장면 폴더와 시계 파일 두 개뿐이다. 큐 시각을 대본 단어에서 읽는 일은 데몬이 한다. 데몬 작업은 `apps/server/README.md`의 "Manim 도식 작업"이다.

## 레퍼런스 분석 (`reference/`)

레퍼런스(단어장 "레퍼런스", #904)의 편집점과 전사를 잰다. 공급자는 영상 파일과 길이, 언어, 전사 여부만 받고 시각과 글만 돌려준다.

| 파일 | 하는 일 |
|---|---|
| `types.ts` | `ReferenceAnalysis.analyze({model, video, duration_us, language, transcript, artifact_dir?, full_analysis?})` -> `{cuts_us, lines: [{start_us, end_us, text}], transcript_source, analysis?}`. `cuts_us`는 영상 안쪽의 편집점만(0과 끝은 빼고) 오름차순이다. 언어는 `auto`, `ko`, `en`. `artifact_dir`, `full_analysis`, `analysis`(평범한 JSON, 노트 규약 밖)는 rea-video 공급자만 쓴다(아래 「rea-video 레퍼런스 공급자」) |
| `rea-video.ts` | `rea-video` 공급자(모델 `rea-video-analysis`, 기본이 아님). 아래 「rea-video 레퍼런스 공급자」 |
| `rea-bundle.ts` | 분석 묶음을 열어도 되는지의 규칙 하나(`bundleFault`): 링크와 특수 파일 없음, JavaScript로 읽히는 JSON만, 파일 이름이 되는 id와 키는 이름 하나. rea-video가 폴더의 id로 파일을 쓰고 찾고 지우기 때문이다. 부르는 곳은 `apps/server/src/analysis-bundle.ts` |
| `rea-questions.ts` | rea-video가 묻는 질문(편집점 조사, 핵심 순간 찾기, 판독)의 열린 과제, 질문 글, 답 검사와 병합. 순수 함수. 아래 「rea-video 레퍼런스 공급자」의 「질문과 답」 |
| `local-reference.ts` | `local-reference` 공급자(모델 `scene-cuts-whisper`, 모든 언어의 기본값). `python/reference_job.py`가 `packages/core/providers/reference/python/analyze_ref.py`의 `cuts`(아래 62% 화면의 ffmpeg scene 점수 0.15, 0.2초 안쪽과 0.15초 깜빡임은 버림)와 `transcribe`(고정한 whispermlx 명령, 시각 검사)를 제자리에서 부른다. 전사는 `uvx`와 whisper 가중치가 있어야 하고, 없으면 `tool_missing`, `model_missing`으로 멈추며 `transcript: false`면 편집점만 잰다. `readRaw`가 프로그램의 답(초)을 검사해 µs로 바꾼다. |
| `download.ts` | `ReferenceDownload.download({url}, ctx)` -> `{file, facts, tool}`(단어장 "내려받기", #904). `file`은 작업 폴더 안의 영상 하나, `facts`는 사이트가 말한 출처(`source_url`, 선택 `title`, `description`(올린 사람이 쓴 글), `duration_s`, `uploader`, `channel`, `upload_date`(YYYY-MM-DD), `view_count`, `license`), `tool`은 쓴 도구와 버전. `checkDownloadUrl`은 http(s) 링크 하나만 받는다(2000자까지, 공백 없음) |
| `yt-dlp.ts` | `yt-dlp` 공급자. PATH에서 찾고(`available()`과 `tool_missing`이 설치 방법 `uv tool install yt-dlp` 또는 `brew install yt-dlp`를 알린다, 몰래 설치하지 않는다) 사용자의 yt-dlp 설정을 읽지 않으며(`--ignore-config`) 쿠키와 로그인 없이, 재생목록 없이 한 영상을 1080p 이하, 500 MB 이하로 받는다. 링크는 `--` 뒤에 둔다. `yt-dlp --version`을 기록하고 `download.info.json`에서 `factsFromInfo`가 출처를 읽는다. 생성자의 `program`으로 대신할 프로그램을 가리킬 수 있다(시험) |
| `analysis-record.ts` | `readAnalysisRecord(분석 묶음 폴더 \| breakdown 객체 \| 분석 작업 결과)`와 `buildAnalysisRecord`: rea-video의 `breakdown.json`을 분석 기록(단어장, 형식 `fishcut.analysis-record`, 시각은 정수 µs)으로 읽는다. 순수 함수라 도구를 돌리지 않고 문서와 파일을 건드리지 않는다. 자막 `captions`(`packaging.text_cues`, 없으면 컷의 프레임별 OCR 줄을 같은 글이 1.5 표본 안에 이어지면 하나로 묶는다. 상자, 색, 테두리, 글자 굵기, 들어오고 나가는 움직임 `type-on`/`slide`/`fade`/`pop`/`cut`), 효과음 `sfx`(`audio.sfx.events`와 화면 사건에 붙인 `packaging.sfx_anchored`, 100 ms 안의 쌍둥이는 하나로 합쳐 `anchor`를 붙인다), 음악 `music`(구간, 템포, 박, 에너지 곡선 0.5초 간격, 조, 곡 인식 결과, 출처 추정), 말 `speech`, 컷 `shots`(구도, 카메라 값, 재료 종류 `live_action`/`cg_3d`/`ai_video`...)를 낸다. 효과음 사건은 쓰임(언제, 무엇에 붙는지)이고 `sound`에 소리 자체의 특징만 둬 뒤의 소리 에셋 찾기가 쓴다. 해석(`production.kind`, 효과음 `type`)에는 `confidence`와 `decided_by`가 붙는다. 컷의 `edit_point`는 그 컷으로 넘어오는 편집점의 종류(`cut`, `jump_cut`, `match_cut`, `whip_pan`, 전환 종류, `unknown`)와 시각이고 rea-video의 `transition_in`, `transition`에서 읽는다. 첫 컷에는 없다. `analyzed.speech`와 `analyzed.sound`는 받아쓰기와 소리 분석(음악, 효과음)이 돌았는지다. 돌렸는데 없는 것과 돌리지 않은 것을 나눈다(`speech`가 빈 객체면 받아쓰기를 안 한 것이고, 소리 트랙이 없는 영상은 읽은 것으로 친다). 컷의 `production.needs_review`는 rea-video 검토 단계(`review.py`의 `_priority`, 0.1.0)가 먼저 보라고 할 컷인지를 도구 단독 확률에서 같은 규칙으로 읽은 값이다(사용자 교정 기억에서 온 힌트는 breakdown에 없어 빠진다). `production.doubted`는 rea-video가 판정에 `uncertain`이나 `disputed`를 단 것, `production.answered`는 그 컷에 에이전트나 사람의 답(검토, 교정)이 있는 것이다. `production.look`은 본 쪽이 합치기 전에 말한 1순위 종류, 확률, 2순위와의 차이, 어느 답인지(`kind`, `probability`, `lead`, `from`: `review`/`survey`)다. 검토의 `raw_probs`, 없으면 `label_probs`(고르게 눌러 둔 값이라 덜 분명하게 읽힌다), 검토가 없으면 이미지 모델 답의 `vlm.label_probs`, 검토도 이미지 모델 답도 없으면 survey의 `label_probs`에서 읽는다(그 밖의 컷에서는 rea-video가 survey를 합치지 않는다). `from`은 `vlm`일 수도 있다. `production.tools`는 도구 단독 1순위(`deterministic.probs`)이고, `production.survey_only`는 검토, 이미지 모델 답, 정정 없이 survey만 본 컷이다. `production.kind`는 rea-video가 본 답을 도구 판독과 합친 값이라 그 답과 견줄 두 번째 의견이 못 된다 |
| `cut-reading.ts` | 분석 기록의 컷 하나를 무엇으로 만들었는지, 누가 정했는지, 정해졌는지를 읽는다(`readCut`, `guessOf`). rea-video는 판독 답을 `production.kind`에 섞으므로 이 값만 읽으면 답이 분명해도 도구의 종류가 남는다. 순수 함수 |
| `previz.ts`, `previz-motion.ts`, `previz-track.ts`, `previz-track-job.ts`, `previz-camera.ts`, `previz-desk.ts`, `previz-rules.json`, `previz-props.json` | 프리비즈(단어장, 장면 형식 `fishcut.previz-scene`, 트랙 형식 `fishcut.previz-track`, #1438, #1588). 컷마다 컷 길이 내내 움직이는 장면을 만든다. `trackPrevizCuts(video, cuts, {fps, cacheDir})`가 `python/previz_track.py`(uv, MediaPipe 사람 자세, 손, 얼굴을 모든 프레임에, RT-DETR과 OWL-ViT 물체 상자를 3프레임마다)로 컷의 모든 프레임을 읽어 컷마다 시간별 트랙을 돌려준다(영상 바이트, 컷 범위, fps, 스크립트, 규칙으로 캐시). `previz-track.ts`는 트랙을 읽는 순수 함수들이다: `handTracks`(사람 상자와 이어지지 않는 손은 거짓 손으로 버리고 두 손 트랙으로 묶는다, 손바닥 뼈로 미터 크기를 잰다), `objectTracks`(소품 라벨을 `previz-props.json`의 소품으로, 상자를 프레임마다 잇는다), `headFrames`, `trackMotion`. `previzMotionScene(shot, track, {fps, frames})`(순수)가 컷 종류(`selfie`, `person`, `hands`, `objects`)를 정하고 카메라(`previz-camera.ts`의 핀홀, 소품이 실제 크기로 보이는 거리), 소품(트랙을 따라 키, 손에 들린 것은 손 뼈에 붙음), 리그 인물(손목 목표를 잰 손의 카메라 광선 위에, 팔 길이 밖이면 광선을 따라 당김), 방이나 바깥 배경, 손목 확인점(`checks`)을 짓는다. 레퍼런스 픽셀은 쓰지 않는다. `previzMotionStage(shots, tracks, {fps, beats_us})`가 3D 무대 윤곽 `{w, h, fps, cuts}`을 만들고 트랙이 없거나 길이가 다른 컷은 오류로 막는다(정적인 장면으로 떨어지지 않는다). `previz.ts`는 컷들이 같이 쓰는 것(프레임 수 `round(끝 * fps) - round(시작 * fps)`, rea-video 카메라 움직임 `previzMotion`, `selectPrevizShots`, `previzFps`)이다. rea-video의 `pan_dir_deg`는 화면이 흐르는 방향(cos 오른쪽, sin 아래)이라 카메라는 반대로 간다. `previz-desk.ts`의 `readPrevizScan`은 첫 프레임 검출(`previz-detect.ts`, `python/scene_detect.py`)을 사람, 물체, 손으로 읽고, 리메이크의 실사 근거(`remake/evidence.ts`)와 프리비즈의 사람 판정이 쓴다. 숫자는 `previz-rules.json`(`motion`, `desk`, `track`, `scene`)이, 소품 모양은 `previz-props.json`(직접 만든 조형 레시피)이 정본이다 |
| `sfx-match.ts`, `sfx-embed.ts`, `sfx-sources.ts` | 효과음 맞춤(단어장, 형식 `fishcut.sfx-match`, #1429). `matchSfx({events, record, stem, snippetDir, assetDir, sources, embedder, ctx})`: 분석 기록의 효과음 사건마다 효과음 줄기(`stems/effects.wav`)에서 앞뒤를 자른 토막을 만들고, 출처를 `SFX_SOURCE_ORDER`(`local-kit`, `capcut-cache`, `online`, `ai`) 순서로 물어 후보와 토막을 CLAP(`ClapEmbedder`, `python/sfx_embed_job.py`, 파일 입력 JSON 출력, 고정 모델 `laion/clap-htsat-unfused`, 로컬 Hugging Face 캐시만 읽음)으로 묘사해 점수를 낸다(`score = 0.7 audio_sim + 0.15 type_fit + 0.15 feature_sim`, `SFX_MATCH_RULES`). 앞 출처의 최고 후보 `audio_sim`이 `good_enough`(0.5, 측정값은 `docs/reference-analysis-design.md`)에 못 미친 사건만 다음 출처로 간다. 결과는 사건마다 고른 소리(`source`, `id`, `file`, `license`, `resource`, 점수 셋, 차점 후보 3개), 출처별 시도(`tried`: 상태, 이유, 후보 수, 최고점), 붙는 곳(`syncAnchor`: 분석 기록의 `anchor`, 없으면 250 ms 안의 가장 가까운 컷, 자막, 박)이다. 출처는 `SfxSource`로 주입한다: `localKitSource`(공용 라이브러리 색인에서 파일이 있는 효과음과 `local-sounds.json`이 이름 짓는 로컬 키트, sha256이 틀린 파일은 빼고 복사하지 않음), `capcutCacheSource`(CapCut `User Data/Cache/music/<해시>.mp3`. 이름과 `effect_id`/`music_id`는 이 컴퓨터 초안의 `materials.audios[]`에서 읽기만 하고, 초안이 이름 짓지 않은 작은 캐시 파일은 `cache:<파일명>`으로 내며, CapCut 파일은 복사하지 않고 자원 id로 가리킨다), `onlineSource`(Openverse와 Freesound를 유형마다 한 번 검색하고 미리듣기로 점수를 낸 뒤 고른 것만 `fetch`), `aiSource`(로컬 `stable-audio-3`가 설치되어 있을 때만, 유료 공급자는 부르지 않음). CLAP은 능력 `audio_embedding`의 공급자 `clap`(`ClapEmbedder`)이고 모델은 데이터다: `models.json`의 `clap-htsat-unfused`가 `params.repo`(`laion/clap-htsat-unfused`), 고정 `params.revision`(40자 커밋), `params.device`(기본 `auto`)를 갖는다(`CLAP_MODEL`과 같은 값인지 `reference/sfx-embed-cache.test.ts`가 본다). 작업자는 레지스트리에서 모델(`reference.sfx`의 `embedding_model` 매개변수, 없으면 `auto` 기본)과 공급자를 찾아 `bindEmbedder`로 묶으므로 다른 묘사 모델은 `models.json` 항목과 공급자 등록으로 더한다. 시험용 가짜는 `test/fake-embedding.ts`(`FISHCUT_PROVIDER_MODULES`로 데몬에 싣고 `embedding_model: "fake-embedding-model"`, `FISHCUT_FAKE_EMBEDDING_LOG`가 호출 수를 남김). 실행 사이 묘사 캐시(`sfx-embed-cache.ts`의 `cachedEmbedder`): 데몬 데이터 폴더 `cache/sfx-embedding/<모델 id, repo, 리비전>/<키>.json`, 소리 키 = 파일 바이트 sha256 + 자른 구간(`start_s`, `end_s`) + 모델 키, 문장 키 = 문장 sha256 + 모델 키. 모델, 리비전, 파일 내용이 다르면 다른 키라 옛 답을 새 입력에 쓰지 않는다. 읽을 수 없는 소리와 오류는 저장하지 않는다. 상한은 파일 20000개 또는 128 MB(`EMBED_CACHE_RULES`)이고 넘으면 가장 오래 안 쓴 파일(수정 시각, 맞을 때마다 갱신)부터 지운다. 효과음 이름에 쓰는 바깥 데이터(사건 종류, 검색 결과 id와 파일 형식, CapCut 자원 이름, 라이브러리 색인 경로)는 `safe-name.ts`가 `[a-z0-9_-]`로 줄이고(`safeName`, `safeExt`) 만든 경로가 자기 폴더 안인지 확인한다(`safeJoin`, `insideDir`, 시험 `safe-name.test.ts`: `../`, `/`, 제어 문자, NUL). 데몬 작업 `reference.sfx`(`apps/server/src/reference-sfx-jobs.ts`)와 CLI `reference sfx` |
| `notes.ts` | `analysisNotes(result)`: 편집점마다 `편집점: 컷 N 시작, 앞 컷 X.XX초`, 전사 줄마다 `전사: <글>` 노트 하나(시각 순, 같은 시각이면 편집점 먼저). `sfxNotes(candidates)`: 효과음 후보마다 `효과음 후보: 배경음 +N dB`. `reaSfxNotes(events)`: rea-video가 종류를 붙인 효과음 사건마다 `효과음 후보: pop (rea-video, -48.9 dB, <붙는 곳>)`(같은 머리말이라 소리 분리가 바꿔 쓴다). `isAnalysisNote`, `isSfxNote`: 작업이 다시 돌 때 지울 자기 노트(쓴 사람 system + 자기 글 머리)만 고른다. 그래서 분석과 소리 분리는 서로의 노트와 사람의 노트를 지우지 않는다. 데몬, 화면, CLI, 시험이 같은 글을 읽는다 |
| `separation.ts` | `ReferenceSeparation.separate({model, video, duration_us}, ctx)` -> `{vocals, background, separated_with}`(단어장 "소리 분리"). 두 wav 파일은 작업 폴더 안에 있고, `separated_with`는 모델과 버전(`htdemucs, demucs 4.1.0, torch 2.15.0, cpu`). 두 갈래의 이름(`STEMS`)과 화면 말(`STEM_LABELS`, 말소리/배경음)은 화면도 읽어야 해서 `document/query.ts`에 있다 |
| `demucs.ts` | `demucs` 공급자(모델 `htdemucs`, 기본값). ffmpeg가 레퍼런스의 소리를 44.1 kHz 스테레오 float 날값으로 작업 폴더에 풀고, `python/separate_job.py`가 고정 스냅숏의 모델로 말소리(`vocals`)와 배경음(나머지 소스의 합, `demucs --two-stems vocals`와 같은 나눔)을 16비트 wav로 쓴다. 실행 중에는 Hugging Face를 끊고(`HF_HUB_OFFLINE=1`) 고정 리비전 스냅숏만 읽는다. 없으면 `model_missing`과 한 번 받는 명령(`demucsDownloadHint`)으로 멈춘다. `available()`은 uv와 ffmpeg를 본다 |
| `sfx.ts` | 효과음 후보(단어장): 배경음을 ffmpeg로 16 kHz 모노로 풀어 10 ms마다 20 ms 창의 크기(dBFS)를 재고, 앞 0.5초 크기의 중앙값(바닥 소리)보다 10 dB 넘게 커지고 -45 dBFS 이상이며 파일 전체 중앙값보다 6 dB 큰 첫 걸음을 후보 시작으로 잡는다. 후보 사이는 0.3초 이상, 많으면 센 것 200개만. 수치의 정본은 `SFX_RULES` 하나다. 모델에 묶이지 않아 Python이 아니다 |

데몬 작업은 `apps/server/README.md`의 "레퍼런스 분석 작업", "레퍼런스 내려받기 작업", "소리 분리 작업"이다. 내려받기의 기본 공급자는 능력 `reference_download`를 가진 마지막 등록분이라(`FISHCUT_PROVIDER_MODULES`의 모듈이 기본 `yt-dlp`를 대신한다), 시험은 가짜 공급자(`test/fake-download.ts`)를 그 모듈로 싣는다. 가짜는 네트워크와 yt-dlp 없이 `FISHCUT_FAKE_DOWNLOAD_FILE`의 파일을 받은 것처럼 주고, 링크에 `fail`이 있으면 사이트가 거절한 것처럼 실패하며, `slow`가 있으면 20초 붙들어 멈추기를 볼 수 있게 한다.

## 소리 분리 (`reference/`)

레퍼런스의 소리를 말소리와 배경음으로 나누고(단어장 "소리 분리"), 배경음에서 효과음 후보를 찾는다(#904, 2026-11-10 결정, 유료 API 없음).

### 모델 고르기 (2026-11-10 조사)

| 후보 | 라이선스 | Apple Silicon에서 uv로 | 판단 |
|---|---|---|---|
| Demucs v4 `htdemucs`(`adefossez/demucs` 4.1.0, PyPI `demucs`) | 코드 MIT, 가중치 MIT(저장소에 같이 공개) | 됨. torch 2.15 CPU와 MPS. 4.1.0부터 가중치를 Hugging Face `adefossez/HTDemucs`(safetensors 80 MB, 리비전 고정 가능)에서 읽고 torchaudio가 필요 없다 | 고름 |
| Demucs MLX 이식(`demucs-mlx` 1.6.1, `iky1e/demucs-mlx` 등) | MIT | 됨, 더 빠름 | 커뮤니티 이식이고 Apple 전용이라 다른 기기에서 돌지 않는다. 같은 가중치라 나중에 공급자 하나로 더할 수 있다 |
| BS-RoFormer, MDX-Net(`audio-separator`가 돌리는 UVR 가중치) | 코드 MIT, 가중치는 모델마다 다르고 밝히지 않은 것이 많다 | 됨 | 말소리 품질은 더 좋다는 보고(SDR 12대 vs htdemucs 9대)가 있지만 가중치 라이선스를 확인할 수 없어 고르지 않았다 |
| Spleeter(Deezer) | MIT | TensorFlow, Python 3.10 이하 | 오래됐고 설치가 무겁다 |
| Open-Unmix `umxl` | 코드 MIT, `umxl` 가중치 CC BY-NC-SA | 됨 | 가중치가 비상업 조건이다 |

고른 이유: 코드와 가중치가 모두 MIT이고, 원저자가 관리하는 패키지가 고정 리비전의 Hugging Face 스냅숏에서 가중치를 읽어 실행 중에 네트워크가 필요 없으며, CPU에서도 돌아 Apple Silicon 밖에서도 같은 결과를 낸다. 기본 장치는 `cpu`다(`models.json`의 `params.device`, `mps`나 `auto`로 바꿀 수 있다). 고정 의존성은 `separate_job.py` 머리의 `demucs==4.1.0`, `torch==2.15.0`, `numpy==2.5.4`, `pyyaml==6.0.3`이다(`numpy`는 `demucs` 4.1.0이 의존성에 빠뜨려서 적는다).

측정(2026-11-10, MacBook Pro, CPU, `separation-smoke.test.ts`): 10초 영상의 소리 분리가 2.6초(캐시가 데워진 뒤)에서 9.1초(첫 실행)다. 말소리 쪽의 말은 화음만 있는 앞부분보다 37 dB 이상 크고, 배경음에서 흰 잡음 휙 소리(4.0초, +12 dB)와 딩 소리(7.5초, +14 dB)가 효과음 후보로 나온다. 바닥 소리보다 8-10 dB만 커지는 부드러운 휙 소리는 `rise_db`(10 dB) 아래라 후보가 아니다. 이 문턱은 측정 하나로 정한 값이라 실제 쇼츠로 조정할 수 있다(`SFX_RULES`).

가중치는 한 번 받는다(약 80 MB, Hugging Face 캐시):

```bash
uvx --from huggingface_hub==2.2.0 hf download adefossez/HTDemucs --revision cbc8a9b1a87023b7fd74e7b3412e6321c0eab003
```

`huggingface_hub` 버전은 `demucs.ts`의 `DEMUCS_HF_HUB_VERSION`(`demucsDownloadHint`가 내는 명령)과 같다. `uv`가 처음 돌 때 고정 의존성(torch 포함)을 uv 캐시에 받는다. 그 뒤로는 오프라인에서 돈다.

### 파일과 문서

두 파일은 작업자가 `<프로젝트>/media/stems/<run>/vocals.wav`, `background.wav`로 옮기고, 데몬이 명령 `reference.set_stems`로 레퍼런스 에셋의 칸 `vocals_path`, `background_path`, `separated_with`에 적는다(종류의 선택 칸이라 문서 버전을 올리지 않는다). 옆 파일이나 데몬 상태는 없다. 다시 나누면 새 run 폴더가 생기고 칸이 그쪽을 가리키며, 실행 취소는 옛 칸으로 돌아가므로 옛 폴더는 지우지 않는다(3D 무대, 컴포지션 run과 같다). 레퍼런스는 트랙에 놓이지 않아 두 파일도 내보내는 영상에 들어가지 않는다.

## 곡 인식 (`music/`)

레퍼런스 영상의 배경음악을 알아내는 능력이다. 결과만 돌려주고 영상 문서는 바꾸지 않는다.

| 파일 | 하는 일 |
|---|---|
| `types.ts` | `MusicRecognition.recognize({model, file, segments}, ctx)`: 파일(절대 경로, 소리 또는 영상)의 구간 `[{start_us, duration_us}]`마다 `{start_us, duration_us, matched, title?, artist?, url?, isrc?, provider_track_id?}` 하나를 순서대로 돌려준다. 구간 검사(`checkMusicSegments`), 기본 구간(`defaultMusicSegments`), 프로그램 결과 읽기(`readMusicResult`) |
| `shazamio.ts` | `shazamio` 공급자(`LocalProvider`). `available()`은 `uv`와 `ffmpeg`를 본다. 프로그램은 `uv run --quiet --with shazamio==0.9.0 --script python/shazam_job.py`다. shazamio는 저장소에 넣지 않고 처음 돌 때 uv가 받는다 |
| `python/shazam_job.py` | 공급자의 프로그램 쪽. 구간마다 ffmpeg로 모노 44.1 kHz wav를 잘라(영상은 소리만) shazamio로 Shazam에 보내고, 구간마다 진행률 한 줄을 낸다. 문서 칸 이름은 쓰지 않는다 |

- **구간**: 구간 길이는 모델의 `params.window_us`(기본 12초) 이하여야 하고 한 번에 10개까지다. Shazam은 15초 이상 구간에 어떤 곡이든 "일치 없음"으로 답하고 클라이언트들은 12초를 보내므로 12초가 기본 상한이다. 부르는 쪽이 구간을 안 주면 작업자가 파일 길이를 재서 `defaultMusicSegments`로 정한다: 12초 구간을 최대 3개, 파일을 같은 길이로 셋으로 나눈 각 부분의 가운데에 둔다. 구간 수는 `floor(파일 길이 / 12초)`이고 1개 이상 3개 이하다: 36초 이상은 3개, 24초 이상 36초 미만은 2개, 그보다 짧으면 1개이며 12초보다 짧은 파일은 파일 전체가 구간 하나다. 예: 300초 파일은 44, 144, 244초에서 시작하는 12초 구간 셋이다.
- **일치 없음은 정상 결과**다: `matched: false`이고 곡 칸은 없다. 파일 끝을 넘은 구간, 지문을 만들 수 없는 조용한 구간도 같다.
- **오류**: 네트워크 실패는 `network`, 429는 `rate_limited`이고 둘 다 `retryable`이다(shazamio 기본 20번 재시도 대신 구간마다 3번까지만 시도한다). 프로그램 결과가 규약에서 어긋나면 `bad_result`, 상대 경로나 잘못된 구간은 프로그램을 띄우기 전에 `bad_request`다. 나머지는 `LocalProvider`의 `tool_missing`, `provider_failed`, `no_result`, `cancelled`다.
- **비공식 클라이언트**: shazamio는 Shazam의 비공식 클라이언트라 Shazam이 막거나 바꾸면 멈출 수 있고, 모델 ID(`shazam-unofficial`)와 모델/공급자의 `description`에 그렇게 적는다. 구간마다 네트워크 호출 한 번이므로 한 번에 10구간까지만 받는다.
- **공식 ShazamKit으로 바꾸기**: ShazamKit은 ShazamKit이 켜진 App ID로 서명하고 provisioning profile을 넣은 앱에서만 돈다(서명 없이 부르면 `com.apple.ShazamKit Code=202 Missing entitlements`, AMS 401). 그 공급자는 같은 파일 규약의 Swift 도우미를 부르는 `LocalProvider` 하위 클래스 하나이고, 바꾸는 일은 코드 두 군데다: 그 클래스를 `setup.ts`의 `createDefaultProviders`에 등록하고, `models.json`에 `served_by`가 새 공급자인 모델을 더한 뒤 `default_for`를 옮긴다(한 언어의 기본 모델은 하나뿐이라 옛 모델의 `default_for`를 비운다). 데몬 작업 `music.recognize`, 작업자, CLI, 부르는 쪽 코드는 모델 id로 공급자를 찾으므로 고치지 않는다.

## 원곡 찾기 (`reference/bgm*.ts`, #1428)

레퍼런스의 BGM이 나온 원곡(단어장 "원곡")을 찾아 소리를 받고, 레퍼런스가 그 곡의 어디를 어떻게 쓰는지(단어장 "원곡 구간") 잰다. 받기 전에 묻거나 막는 단계는 두지 않는다(2026-11-18 결정). 이 층은 영상 문서를 보지 않고, 데몬 작업 `reference.bgm`(`apps/server/src/bgm-jobs.ts`)이 결과를 오디오 에셋과 `bgm.json`으로 남긴다.

| 능력 | 공급자 | 하는 일 |
|---|---|---|
| `original_song_resolution` | `musicbrainz`(`bgm-resolve.ts`) | 플랫폼의 음악 표시, 곡 인식 결과, 영상 제목과 해시태그에서 원곡 후보를 증거와 함께 순서대로 낸다(최대 3). MusicBrainz 녹음 검색(키 없음, 초당 1회, 일반 이름의 User-Agent, 503이면 3, 8, 20초 뒤 재시도) |
| `original_song_audio` | `yt-dlp-song`(`bgm-audio.ts`) | `ytsearch8:`로 찾아 곡 길이, 제목, 채널로 업로드를 고르고(cover, remix, sped up, live, karaoke 같은 다른 판은 거른다) 소리만 mp3로 받는다. 레퍼런스 내려받기와 같은 안전 인자(`--ignore-config`, 쿠키 없음, 링크는 `--` 뒤). 한 업로드는 두 번, 업로드는 세 개까지 시도한다 |
| `reference_bgm_alignment` | `bgm-aligner`(`bgm-align.ts`, `python/bgm_align_job.py`) | 레퍼런스 소리(배경음, 말소리, 혼합 중 가장 잘 맞는 것)를 원곡에 놓는다 |

- **함수**: `findBgm(input, {resolver, audio, aligner, recognize?}, ctx)`(`bgm.ts`)가 곡 인식(속도 제한이면 3, 9, 27초 뒤 재시도), 원곡 찾기, 소리 받기, 구간 맞추기를 이어서 한다. 후보는 둘까지 시도하고, 식별됨(이름을 댄 증거가 있는 곡)이면 첫 후보에서 멈춘다. 같은 녹음을 찾은 확신도(`chroma-xcorr`, 0.6 이상)만 다음 후보를 이긴다. 결과는 `BgmFound`이고 `bgmRecord()`가 `BgmRecord`(`fishcut.bgm-record`)로 만든다. 다른 공급자(ShazamKit, 다른 검색)는 능력 하나를 구현해 등록하면 되고 이 함수는 바뀌지 않는다.
- **곡 상태와 구간 상태는 따로다**: 곡은 `identified`, `candidate`, `unidentified`, 구간은 `confirmed`(확신도 0.6 이상), `candidate`(0.3 이상), `unconfirmed`다. 실제 노래로 재면 맞는 구간은 0.66 이상, 틀린 구간은 0.23 이하였고 두 기준값은 그 사이에 있다(`bgm.ts`, #1428).
- **구간 찾기**(`bgm_align_job.py`, numpy만, PEP 723으로 고정): 모델에 묶이지 않은 계산이지만 Python에 두는 예외다(#1428). 문서를 읽지 않고 파일만 주고받는 신호 처리이기 때문이다. 22.05 kHz 모노로 읽어 4096점 STFT의 크로마(12음, 11.6 ms 간격)를 만든다. 속도 0.70-1.45배를 0.02 간격으로 훑고(음높이가 속도를 따라가는 판과 템포만 바뀐 판 둘 다) 0.002 간격으로 다듬는다. 속도 규약: 레퍼런스 시각 t는 원곡 시각 `origin + t × speed`다. 확신도는 최고점의 높이와 2초 이상 떨어진 다음 최고점과의 차이(후렴이 반복되므로)로 정한다. 확신도가 0.6 아래면 부분열 DTW(12개 키 이동, 기울기 0.5-2배, 여러 소리의 비용을 평균)를 더 돌려 커버를 찾고, 커버의 확신도는 0.28을 넘지 않는다(그래서 커버의 구간은 늘 `unconfirmed`). 음량 곡선: 0.25초마다 (레퍼런스 음량 - 같은 구간 원곡 음량), 중앙값이 `gain_db`, 양 끝에서 gain의 -3 dB 안에 드는 때까지가 페이드, 말 줄 안의 중앙값이 gain보다 낮은 만큼이 덕킹이다.
- **한계**: 커버(R1)는 DTW 점수가 틀린 곡과 구별되지 않아 구간이 `unconfirmed`다. 반복되는 가락(1절과 2절)은 어느 쪽인지 가르지 못한다(R1의 DTW는 원곡 31-77초와 84-126초 두 곳이 비슷한 비용이다). `runner_up`은 다른 키 이동에서 5초 넘게 떨어진 가장 좋은 놓임이고 그 반복 구간과 같지 않을 수 있다. 음량은 레퍼런스의 소리(말소리가 섞인 혼합이나 분리된 배경음)와 원곡의 비교라 분리 결과가 깨끗하지 않으면 치우친다(`basis`에 비교 대상을 적는다).
- **시험**: `reference/bgm.test.ts`(결정자, 원곡 고르기, 업로드 고르기, 가짜 yt-dlp 프로그램, 가짜 공급자로 전체, 합성 노래로 구간 찾기), `reference/python/tests/test_bgm_align.py`, `apps/cli/test/reference-bgm.e2e.test.ts`(가짜 공급자 `test/fake-bgm.ts`).

## 영상 편집 (`video/`)

영상 조각의 원본 구간을 받아 새 영상 파일을 돌려주는 능력이다. 데몬 작업(`apps/server/README.md`의 "영상 편집 작업")이 그 파일을 파생 에셋으로 조각에 넣는다. 모델에 묶인 편집만 공급자이고, 모델이 필요 없는 그림 편집(마스크, 크로마 키, 배경 채우기, 모션 블러)은 합성기가 그린다(`../planner/README.md`).

| 파일 | 하는 일 |
|---|---|
| `background-removal.ts` | 능력 `background_removal`: `BackgroundRemoval.removeBackground({model, input, range, out}) -> {path, frames, empty_frames}`. 결과는 알파가 있는 WebM이다 |
| `ai-edit.ts` | 능력 `video_ai_edit`: `VideoAiEdit.edit({model, edit, options, input, range, out})`. 모델의 `params.edits`(배열)가 그 모델이 하는 종류(`../protocol/video-edits.ts`의 `AI_EDITS`)이고 `modelEdits(model)`가 읽는다. `modelSummary`의 `edits`로 화면도 그것을 본다. 지금 등록된 공급자는 없다(유료 API, 클라우드, 큰 내려받기를 쓰지 않는다). 공급자 모듈이 모델을 더하면 화면의 단추가 켜진다 |
| `apple-vision.ts`, `apple-vision/remove-background.swift` | `apple-vision` 공급자(`background_removal`, 모델 `apple-vision-foreground`). macOS 14+의 `VNGenerateForegroundInstanceMaskRequest`(OS 내장)라 내려받을 것이 없다. ffmpeg가 구간을 RGBA 프레임으로 풀고, Swift 스크립트(`swift` 실행)가 프레임마다 전경 마스크를 알파로 넣고, ffmpeg가 VP9 `yuva420p` + Opus WebM으로 묶는다(세 프로세스 파이프, 진행률과 멈추기). `available()`은 darwin, macOS 14 이상, `swift`, `ffmpeg`, `ffprobe`를 본다 |

## API 공급자와 키 (`remote/`, `keys.ts`, `api.ts`)

단어장 "API 공급자", "API 키"(#304, #880). 한 줄로: 작업이 API 모델을 이름으로 고르면 그 키를 키체인(없으면 같은 이름의 환경변수)에서 읽어 서비스에 보내고, 결과를 만든 쪽을 에셋 출처에 남긴다.

- **모델은 `models.json`에만 더한다.** TTS는 `typecast-ssfm-v31`, `typecast-ssfm-v21`, `elevenlabs-multilingual-v2`, `elevenlabs-flash-v2-5`, `inworld-tts-2`, `inworld-tts-2-flash`, 이미지는 `openrouter-seedream-4-5`, `openrouter-gpt-image-2`, `gemini-nano-banana-3`. 모델의 `params.api_model`이 서비스 쪽 모델 이름이다(버전). 기본 catalog에는 서비스 목소리 목록을 고정하지 않고(`voices` 없음) 작업이 `voice`를 꼭 준다. 편집기의 음성 선택은 공급자 탐색의 계정 목록을 사용한다. CLI는 기존 `voice` ID 계약을 유지한다. `params.voice_modes: ["preset"]`는 복제와 설계 목소리를 호출 전에 거절하게 한다.
- **API 모델은 기본이 되지 않는다**(`default_for` 비어 있음, 시험이 지킨다). 그래서 기존 프로젝트의 목소리는 조용히 바뀌지 않는다.
- **키 이름의 정본은 `packages/core/providers/api-keys.json` 하나**다(Python 스크립트와 같은 파일). `OPENROUTER_API_KEY`, `GEMINI_API_KEY`를 거기에 더했다. 둘째 목록은 없다.
- **출처에 남는 것**: 나레이션 에셋은 `provenance.provider`, `params.model`, API면 `params.runs: "api"`와 `params.api_model`, 목소리, 언어를 담는다. 이미지 에셋도 프롬프트와 함께 같다. 로컬은 `runs`를 적지 않는다(공급자 id로 알 수 있다).
- **키를 값으로 내보내는 길이 없다.** `keyStatuses`와 모델 목록은 이름과 있음/없음만, 오류 메시지는 `scrubSecrets`로 가리고, 키는 요청 헤더 만드는 함수 안에서만 변수에 담긴다. 시험(`remote/remote.test.ts`의 "no code path prints a key value")이 콘솔, stdout, stderr, 오류, 알림, 목록, 설명, 쓴 파일을 성공과 모든 실패에서 훑고, `apps/cli/test/api-providers.e2e.test.ts`가 데몬 실행 뒤 프로젝트와 data 폴더의 모든 텍스트 파일을 훑는다.
- **실제 유료 호출은 하지 않았다.** 시험은 가짜 API 서버(`test/fake-api-server.ts`)만 부르고, `FISHCUT_API_FAKE_ONLY=1`이면 이 컴퓨터가 아닌 주소는 호출 전에 막는다. 선 모양은 공개 문서를 따랐으니, 사용자가 키를 넣고 요청할 때 한 번 실제로 확인해야 한다.
- 키는 설정 화면이나 `./fishcut keys set <NAME>`(값은 표준 입력)으로 넣을 수 있고, 손으로 `security add-generic-password -U -s fishcut -a <이름> -w`로 넣어도 같다. 어느 쪽이든 앱은 값을 다시 보이지 않는다(#947, 2026-11-13 사용자 결정으로 "값은 앱이 받지 않는다" 규칙을 바꿨다).

### 키 저장과 연결 확인 (`keys.ts`의 `KeyStore`, `key-service.ts`, #947)

- **키 저장소는 인터페이스 하나다**(`KeyStore`: `get`, `has`, `set`, `remove`, 고를 수 있는 `fingerprint`). 실제는 `KeychainKeyStore`(macOS 키체인), 시험은 `MemoryKeyStore`. `FISHCUT_KEY_STORE=memory`인 프로세스는 키체인 대신 프로세스 하나짜리 메모리 저장소를 쓴다(시험 전용). 쓰기는 `security -i`의 표준 입력에 `add-generic-password ... -w <값>` 한 줄을 보내서 값이 프로세스 인자에 오르지 않고, 쓴 뒤 다시 읽어 확인한다. 보이는 글자 밖, 따옴표, 역슬래시, 공백이 든 값은 spawn 전에 거절한다. `key-service.test.ts`가 spawn한 argv에 값이 없고 stdin에만 있음을 본다(실행기를 바꿔 끼워서 진짜 키체인은 건드리지 않는다).
- **키체인 조회는 잠깐 다시 쓴다**(#1255). 키체인을 한 번 읽을 때마다 동기 `security` 프로세스가 데몬의 이벤트 루프를 멈춘다. 그런데 모델 목록(`GET /api/models`)과 공급자 목록(`GET /api/providers`)은 나열마다 API 키를 모두 묻고, 편집기를 열면 이런 나열이 열 번 넘게 겹쳐 미리보기의 미디어 응답이 밀렸다. 그래서 `KeychainKeyStore`는 항목마다 있는지(`has`)와 값의 SHA-256 지문(`fingerprint`, 값 자체는 두지 않는다)을 `KEY_LOOKUP_TTL_MS`(3초) 동안 다시 쓴다. 같은 실행기를 쓰는 모든 저장소 인스턴스가 이 조회를 같이 쓴다. 이 프로세스에서 쓰거나 지우면(`set`, `remove`, 게시 금고의 쓰기와 지우기, `forgetKeyLookup`) 그 항목의 조회를 바로 버린다. 그래서 앱과 CLI(둘 다 데몬을 거친다)에서 저장하거나 지운 키는 다음 나열에 보이고, 터미널의 `security`로 직접 바꾼 키는 3초 안에 보인다. `get`(보내기 직전의 값, 연결 확인)은 늘 키체인을 읽는다. `ApiProvider.keyPresent`와 `hasKey`, `discoveryRevision`은 지문을 쓴다. 시험: `key-service.test.ts`의 "lookups are reused for a short time".
- **키체인이 답하지 않은 것은 키가 없는 것이 아니다**(#2900). 로그아웃한 뒤에도 계속 도는 데몬에서는 `security`가 있는 항목에도 "항목 없음"과 같은 종료 코드 44를 낸다. `keychainTrouble`(`keys.ts`)은 표준 오류에 실패했다고 적힌 함수 이름으로 둘을 가른다. 찾아 보고 없었으면 `SecKeychainSearchCopyNext`뿐이고, 답하지 않은 키체인은 다른 이름이 함께 적힌다. 이름 뒤의 문장은 시스템 언어를 따르므로 보지 않고, 표준 오류의 글은 어디에도 내보내지 않는다. 게시 금고(`publishing/vault.ts`)와 `scripts/tools/envfile.py`도 같은 규칙을 쓴다. 답하지 않으면 `KeyStoreError`(`keychain_unavailable`)를 던지고, 이 결과도 `KEY_LOOKUP_TTL_MS` 동안 다시 쓴다.
    - 목록은 멈추지 않는다: 모델 목록, 공급자 목록, 검색 출처는 `keyLook`으로 물어 그 키를 없는 것으로 치고 나머지를 답한다. 이 기기의 모델과 키가 필요 없는 출처는 그대로 쓴다. 공급자 목록은 그 공급자의 `connection`을 `unreachable`로, `error`를 까닭으로 채운다. 키가 한도만 늘리는 검색(Openverse)은 키 없이 찾는다.
    - 행동은 까닭을 말하고 멈춘다: 작업 시작, 유료 검색, 연결 확인, 설정의 API 키는 `keyPresent`나 저장소를 그대로 불러 던져진 오류가 503 `keychain_unavailable`이 된다. 사람에게 키를 다시 등록하라고 하지 않는다.
    - 시험: `key-service.test.ts`의 "exit 44 is a missing key only when the search ran", `apps/server/test/keychain-no-answer.e2e.test.ts`(macOS가 낸 출력을 그대로 내는 가짜 `security`로 데몬을 띄운다).
- **연결 확인은 자료다**: `api-keys.json`의 `check`가 키마다 방법을 적는다. `kind: "http"`는 `url`(GET만), `auth`(헤더 이름과 접두어, 또는 쿼리 매개변수), 틀린 키로 볼 상태(`rejected`, 기본 401과 403), 키 판정이 아닌 상태의 한 줄(`status_notes`, `rejected`보다 먼저 본다. 예: `YOUTUBE_DATA_API_KEY`의 403은 하루 한도를 다 썼거나 API가 꺼진 것이라 "키가 맞지 않음"이 아니다), 한 줄 `note`(할당량, 권한). `unsupported`와 `sign_in`은 호출 없이 `reason`만 보인다. 새 키는 자료 한 덩이를 더하면 되고 코드는 고치지 않는다.
- **무료만 부른다.** 지금 정한 확인: OpenRouter `GET /api/v1/key`(Bearer), ElevenLabs `GET /v1/user`(`xi-api-key`, 읽기 권한 없는 제한된 키는 맞지 않음으로 보일 수 있다고 `note`에 적었다), GIPHY 검색 1건(쿼리 `api_key`), Typecast `GET /v3/voices?model=ssfm-v30`(`X-API-KEY`. 2026-11-15에 실제 키로 3번 불러 `GET /v1/users/me/subscription`의 `used_credits`가 그대로임을 확인했고, 문서는 크레딧을 합성에만 쓴다고 한다. 잘못된 키는 401), Gemini `GET /v1beta/models?pageSize=1`(`x-goog-api-key`. 문서에 이 호출의 요금 항목이 없다고 읽었을 뿐 실제 키로는 아직 확인하지 않았다. Google은 틀린 키에 401이 아니라 400을 돌려주므로 `rejected`에 400을 더했다), YouTube Data API `i18nLanguages`(쿼리 `key`, 돈은 안 들고 할당량 1단위, 틀린 키는 400). Typecast는 문서에 무료 호출이라는 표시가 있는 주소가 없어(목소리 목록 `GET /v3/voices`도 크레딧 사용 여부가 없다, 2026-11-13 확인) `unsupported`로 두었다. YouTube, Instagram, TikTok 앱 비밀은 로그인 과정 없이는 확인할 수 없어 `sign_in`이고 설정은 게시 > 채널 연결에서 확인하라고 안내한다.
- **키 변경은 소켓에서만**: 데몬의 `PUT`/`DELETE /api/keys/:name`은 Unix 소켓에서만 받는다(`socket_only`). 설정 화면은 데스크톱 앱의 main 프로세스(번들 CLI)나 터미널 명령을 거친다.
- **결과에는 상태와 짧은 이유만 있다**: 연결됨, 키가 맞지 않음, 연결 안 됨(시간 초과 포함), `서비스가 <상태>로 답했습니다`. 서비스의 본문, 주소(쿼리의 키), 오류 메시지는 담지 않는다. 호출은 리다이렉트를 따라가지 않는다(키가 다른 주소로 가지 않게). 마지막 결과는 `KeyService` 메모리에만 있다.

## 예상 금액 (`cost.ts`, `models.json`의 `price`, #1888)

유료 호출 하나가 얼마쯤 드는지 호출 전에 계산하는 층이다(단어장 「예상 금액」, 「1회 한도」). 청구된 금액이 아니고, 쓴 금액의 장부와 프로젝트 예산은 하지 않는다(#671, `docs/decisions/2026-11.md` 2026-11-30).

- **가격은 모델 항목의 `price` 하나가 정본이다.** 칸: `unit`(`character`, `image`, `second`, `request`), `per`(금액이 몇 단위의 값인지, 기본 1. 글자 1000자당이면 1000), `usd`(달러) 또는 `option_usd`(`{option, values}`: 모델의 실행 옵션 값에 따라 다른 금액. 영상 해상도가 그 예이고 고른 옵션, 없으면 `generation_defaults`의 값을 쓴다. 값에 없으면 모름), `source_url`(공식 가격 페이지), `checked_on`(그 페이지에서 읽은 날, `YYYY-MM-DD`). `usd`와 `option_usd`는 정확히 하나다. 카탈로그가 읽을 때 모양을 검사하고 틀리면 그 항목이 오류다(`<id>.price ...`).
- **`estimate(model, 양, now?)`** 는 `{usd, unit, quantity, source_url, checked_on}`이거나 숫자 없는 `{unknown}`이다. `unknown`은 `no_price`(`price`가 없거나 옵션 값이 가격표에 없다), `stale`(`checked_on`이 `PRICE_STALE_DAYS`(90일)보다 오래됐다. 달력 날짜로 센다), `no_quantity`(작업이 보낼 양을 호출 전에 알 수 없다)다. 가격을 추정하거나 비슷한 모델의 값을 빌리지 않는다. 금액은 100만분의 1달러로 반올림한다.
- **양은 `callCounts` 하나가 센다.** 데몬 작업과 화면의 확인 옆 금액이 같은 함수를 불러, 같은 입력이면 같은 금액이다. 음성은 호출이 보낼 글자 수(`spokenText`로 읽는 꼴을 만든 뒤의 글자 수: 한국어 "Claude Code"는 "클로드 코드" 6자, 주소는 "링크" 2자, "30일"은 "삼십 일" 4자. 나레이션은 줄마다 그 줄을 읽는 목소리의 모델), 이미지는 1장과 요청 1회, 영상은 요청 1회와 초(고른 `duration`, 없으면 `generation_defaults`. 0보다 큰 수일 때만), 음악과 효과음은 요청 1회다(길이 옵션은 공급자가 보내지 않을 수 있어 양으로 세지 않는다). 단위에 맞는 양이 없으면 `no_quantity`다. 같은 글을 캐시에서 가져오는 줄도 센다(상한이다).
- **저장한 선택은 가격을 갖지 않는다.** 공급자 탐색에서 고른 모델(`selected-...`, `provider-settings.json`에 저장)과 실시간 목록이 준 모델(`discovered-...`)은 항목에 `price`를 복사해 두지 않는다(저장한 값은 `models.json`을 고쳐도 낡은 채 남고, 모델 id를 바꾸면 음성 캐시 키가 달라져 이미 만든 유료 클립을 다시 만든다). 작업이 부를 때 `priceOf`(`apps/server/src/paid-cost.ts`)가 같은 서비스 모델(`served_by`와 `params.api_model`이 같은 카탈로그 항목)의 가격을 읽는다. 실시간 목록의 모델 행은 화면 계산용으로 그 가격을 `entry.price`에 단다(`remote/discovery.ts`).
- **작업 쪽 사용**은 `apps/server/README.md`(`apps/server/src/paid-cost.ts`): 거절 답과 작업 결과에 `estimate`, 작업 매개변수 `max_cost_usd`, 오류 `paid_confirmation_required` / `paid_cost_unknown` / `paid_cost_over_limit`. 화면은 공급자 탐색의 모델 행(`GET /api/providers`, `price`와 `price_defaults`)으로 `estimateCall`을 불러 확인 전에 보인다. `GET /api/models`의 모델 줄(`modelSummary`)에도 `price`가 있지만 생성 패널은 그것을 읽지 않는다.
- **가격을 넣는 규칙**: 서비스의 공식 가격 페이지에서 그날 읽은 단위당 달러 값만 적는다. 요금제나 크레딧으로만 값이 정해지는 서비스, 같은 모델이 요금제마다 다르게 청구되는 서비스는 비워 두고(= 모름) 사람이 값을 정하면 넣는다. 값을 새로 읽으면 `checked_on`도 같이 고친다. 90일이 지나면 모름이 되므로 낡은 가격은 한도 검사를 막는다.
- **지금 가격을 넣은 모델**(2026-11-30에 읽음): `elevenlabs-multilingual-v2` 글자 1000자당 $0.08과 `elevenlabs-flash-v2-5` $0.04(`https://elevenlabs.io/pricing/api`, 달러 값은 요금제와 상관없다고 적혀 있다), `inworld-tts-2` 100만 자당 $25와 `inworld-tts-2-flash` $15(`https://inworld.ai/pricing`의 On-Demand 값이다. 요금제에 따라 더 싸지므로 상한이다), `openrouter-seedream-4-5` 이미지당 $0.04(OpenRouter의 `GET /api/v1/images/models/bytedance-seed/seedream-4.5/endpoints`가 주는 `output_image` 값), `gemini-nano-banana-3` 이미지당 $0.0336(2026-12-21에 읽음, `https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3#pricing`의 1K 이미지 출력 값이다. 공급자는 1K와 생각 수준 `minimal`로 보내고, 입력 글자 값(100만 토큰당 $1.50)은 이 가격에 없다), `fal-wan-27` 초당 720p $0.10, 1080p $0.15(`https://fal.ai/models/fal-ai/wan/v2.7/text-to-video`).
- **넣지 않은 모델(모름)**: `typecast-ssfm-v31`, `typecast-ssfm-v21`(크레딧 요금제이고 글자당 1 크레딧이지만 1000 크레딧의 달러 값이 요금제마다 $0.07-$0.09로 다르며, 모델별 차이는 가격 페이지에 없다. `https://typecast.ai/pricing/api/`), `openrouter-gpt-image-2`(토큰당 값이라 이미지 한 장의 금액이 크기와 품질에 달렸다), `whatfontis-identify`(하루 200건 무료 뒤의 단가를 공식 페이지에서 읽지 못했다), 전체 분석의 VLM(사람이 설정한 원격 모델이라 목록에 없다).

## 데몬 작업

`apps/server/README.md`의 "음성 작업"을 본다. 요약: `speech.synthesize`는 자리 표시 에셋을 넣고(system 기록 한 칸), 작업자가 `<프로젝트>/media/speech/<조리법 해시 16자>.wav`를 만들면 `writeBack`으로 완성 에셋(sha256 위치 정보, 출처, 조각 timing `measured`)를 지난 스냅샷에도 넣는다. `speech.align`은 단어 시각을 타임라인 시각으로 바꿔 `script.set_word_times` 한 칸(system)으로 넣고, 단어에 묶인 조각(`anchors`)이 따라가며 `measured`가 된다.

## 공급자 더하기

1. 능력이 새것이면 `capabilities.ts`에 id를 더하고 그 인터페이스 파일을 만든다(예: `visual/types.ts`의 `VisualStage3d`).
2. `LocalProvider`나 `ApiProvider`를 상속한 클래스 하나를 만든다. 로컬이면 `command()`와 능력 메서드에서 `exchange()`를 부른다.
3. `setup.ts`의 `createDefaultProviders`에 등록하고 `models.json`에 모델을 더한다. 시험용이나 이 기기 전용이면 `registerProviders`를 내보내는 모듈로 두고 `FISHCUT_PROVIDER_MODULES`로 싣는다(예: `test/fake-speech.ts`).
    - 허용 목록 밖 라이선스의 모델은 사람이 직접 설치하는 선택 공급자로만 둔다(#1588). 기본 모델로 삼지 않는다(예: AGPL인 `cozyclay-previz`는 `default_for`가 비어 있다).
4. 데몬 쪽 작업 종류는 `apps/server/src/jobs.ts`의 `JobType`과 작업자의 `WorkerJob` 한 쌍이다.
5. 받는 서비스나 기기 밖으로 보내는 내용이 새로 생기면 앱 안의 개인정보 처리방침과 웹 방침을 함께 고친다. 고칠 곳은 [문서 지도](../../../docs/document-map.md)의 「개인정보 처리방침」에 있다(#1283).

## 시험

| 시험 | 내용 |
|---|---|
| `music/music.test.ts` | 기본 구간과 구간 검사, 결과 읽기(`bad_result`, 일치 없음, `network`/`rate_limited`는 retryable), 가짜 공급자(`test/fake-music.ts`)로 파일 규약, 기본 모델이 `shazamio`인지, 가짜 `uv`로 고정 버전 명령줄. 네트워크는 쓰지 않는다 |
| `apps/cli/test/music.e2e.test.ts` | 실제 데몬과 CLI, 가짜 곡 인식 공급자: `job music.recognize`가 일치와 일치 없음을 돌려주고 문서, revision, 실행 취소 목록이 그대로, 시작 전 params 거절(밖으로 나가는 경로와 심볼릭 링크 포함), 공급자 오류가 작업 오류가 됨. 실제 Shazam은 수작업 확인 |
| `providers.test.ts` | 등록, 모델 목록, 파일 규약(가짜 프로그램), API 관문, Python 경계 |
| `audio/search.test.ts` | 소리 검색 계약을 가짜 서비스(`test/fake-audio-search.ts`)와 기록한 응답(`audio/fixtures/`)으로: 라이선스 대응표(CC0, 공공 영역 표시, CC BY, CC BY-SA만, NC, ND, sampling, 나라별 판, 모르는 값은 빠짐), 기본 묶음과 검색 출처가 갖지 않은 묶음(호출 없음), 요청 검사, Openverse 요청 모양(키 없음, `license`, `source`, `length`, 20개), CC BY는 요청할 때만, 이상한 표기와 Jamendo와 말소리 분류와 성인물 결과 빼기, 등록 자격 증명의 토큰 한 번과 검색에만 Bearer(파일 요청에는 없음), 쪽 한도, 429/401/5xx, 가짜 전용 관문, Freesound 키 없음(요청 없이 거절), `Authorization: Token`과 필터 글, 미리듣기 품질 파일, 버전 없는 Attribution 빼기, 오류에 키 없음, id로 읽기(Openverse, Freesound, 없는 id, 틀린 id), 받기와 출처 기록, 다른 출처나 NC 항목 거절, 파일은 출처의 허용 호스트에서 https로만(리다이렉트 없음, 키 없음, 사이트마다 자기 호스트만) |
| `audio/search-smoke.test.ts` | 실제 Openverse 검색 하나와 받기 하나(무료, 키 없음). `FISHCUT_AUDIO_SEARCH_SMOKE=1`일 때만 돈다 |
| `audio/coverr.test.ts` | Coverr 음악(#1270)을 가짜 서비스와 `audio/fixtures/coverr-audio-search.json`으로: 키 없음은 호출 전 거절, `nc`가 없거나 효과음만이면 호출 없음, `x-api-key`와 0부터 세는 쪽, 모든 곡이 `LicenseRef-Coverr-API`, 유료 곡과 파일 주소 없는 곡 빼기, 원본이 없으면 `preview_only`, id로 읽기, 받기와 출처 기록, `storage.coverr.co` 말고는 거절 |
| `coverr-brand.test.ts` | Coverr 로고(#1270): 공식 호스트와 두 경로만 허락, 키와 리다이렉트 없이 읽기(영상과 음악 공급자 모두), SVG가 아니거나 한도를 넘으면 거절, 시험의 가짜 서비스 읽기, 로고를 요구하지 않는 출처는 없음 |
| `visual-search/search.test.ts` | 사진과 영상 검색 계약을 가짜 서비스(`test/fake-visual-search.ts`)와 응답(`visual-search/fixtures/`)으로: 요청 검사(종류, 모양, 라이선스, 쪽), Openverse 이미지(키 없음, 읽는 사이트만, Flickr, NASA, Wikimedia 사본은 묻지 않음, 범주와 `aspect_ratio`, 갖지 않은 종류와 묶음은 호출 없음, 쪽 한도, id로 읽기, 정지 화면과 받기와 출처 기록), Wikimedia Commons(CC BY-SA는 요청할 때 조건과 함께, 라이선스 없는 파일 빠짐, HTML 없는 작가, User-Agent, webm만, 결과 없음, 쪽 id로 읽기), Pexels(키 없으면 호출 없이 거절, 키는 `Authorization`에만, 1920 이하 가장 큰 mp4와 가장 작은 움직이는 미리보기, 영상 호스트만, 401은 `key_rejected`이고 메시지에 키 없음), Pixabay(키는 `key` 쿼리에만, 같은 요청은 24시간 메모리에서, 그림 종류와 `vertical`, http 페이지 빠짐, 큰 파일부터 고른 영상), NASA(키 없음, canonical 그림과 크기, © 표시 결과 빠짐, medium/preview mp4, NASA id로 읽기), Coverr(키 없으면 호출 없이 거절, 키는 `x-api-key`에만, 쪽은 0부터, 모든 결과가 비상업 라이선스), 파일은 출처마다 자기 호스트에서 https로만(리다이렉트 없음, 키 없음), 허용되지 않은 라이선스는 받지 않음, `sources.json`과 등록 공급자와 모델 줄이 맞음. Coverr 다운로드 집계(아래 「사진과 영상 검색」) |
| `visual-search/search-smoke.test.ts` | 실제 Openverse 이미지 검색과 Wikimedia Commons 영상 검색, 각각 정지 화면 하나와 받기 하나(무료, 키 없음). `FISHCUT_VISUAL_SEARCH_SMOKE=1`일 때만 돈다 |
| `remote/remote.test.ts` | API 공급자 셋을 가짜 API 서버로: 요청 모양(헤더, 경로, 본문), 줄마다 wav, PCM을 WAV로, 이미지 쓰기, 작업이 허락하지 않은 유료 호출, 키 없음(이름만 말함, 요청 없음), 복제 목소리와 긴 줄과 없는 언어 거절, `FISHCUT_API_FAKE_ONLY`, 실패 가르기(크레딧, 429 재시도 가능, 5xx는 한 번만 부르고 재시도 안 함, 키 거절과 키 가리기), 키 값이 어디에도 출력되지 않음, 모델 목록의 상태, API 모델이 기본이 아님, 키 읽는 순서(환경변수, macOS면 키체인이 먼저) |
| `speech/speech.test.ts` | 추정기, 읽기 사전(옛 이름 항목을 시험 자료 `test/reading-names.ts`로 옮겨 한국어 "Claude Code와 Codex API 3만원", PR #1004의 경계 사례, 숫자와 주소. 옛 사전이 읽던 이름과 이 영상의 읽기가 같은 클립 캐시 키를 갖는 시험, #2193), 정렬 어댑터(들린 영문, 숫자도 사전으로 대응), 앞 다듬기(ffmpeg로 만든 클립), 가짜 공급자로 합성 -> 캐시 -> `from: "fit"` -> 정렬, 화자별 목소리, 목소리 효과(합성 없이 효과만, 구간과 길이), 효과 설정 검사와 구간 계획 |
| `listing.test.ts` | 모델 상태 `missing`(#1666): 받을 수 있는 모델의 파일이 없을 때와 온 뒤, 파일을 스스로 보지 않거나 사람이 설치하는 모델은 `configured`. `test/fake-hf.ts`가 모델 캐시와 받기 도구를 대신한다 |
| `speech/align-wait.test.ts` | 첫 단어 시각이 모델을 받는 동안의 작업 메시지(#1666): 그 언어가 쓰는 모델이 없을 때만 |
| `speech/supertonic.test.ts` | Supertonic 공급자를 가짜 스냅숏과 가짜 프로그램으로: 없는 파일 경로, 거절(복제, 발화 지시, 온도, 없는 목소리), 요청(스냅숏, 도우미, 8단계, 시드), 읽기 사전을 거친 글, 캐시와 다른 시드 |
| `speech/unread-words.test.ts` | 읽기 없는 로마자 낱말(#2193): 이름과 여러 낱말 이름, 이 영상과 내 읽기 사전과 항목이 덮는 경우, 한 낱말만 덮인 이웃, 같은 글자 읽기, 숫자와 단위와 주소는 낱말이 아님, 숫자 붙은 로마자, 점검 언어 |
| `speech/speech-smoke.test.ts` | 실제 Supertonic 3 `M1`(이 영상의 읽기로 정한 이름 문장 포함)과 Qwen3-TTS `sohee`가 한국어 두 줄을 읽고 whispermlx가 정렬한다. `FISHCUT_SPEECH_SMOKE=1`이고 가중치가 있을 때만 돈다. `bash scripts/proof/heavy/speech-smoke.sh`가 무거운 작업 잠금 아래에서 돌린다 |
| `reference/separation.test.ts` | 효과음 후보 규칙(만든 표본: 조용한 바닥 위의 짧은 큰 소리는 시작에서 한 번, 무음, 고른 소리, 맨 앞에서 시작하는 소리, 바닥 아래 작은 소리는 아님, 가까운 둘은 하나, 200개 상한), 노트 글과 작업별 자기 노트, `demucs` 기본 공급자와 모델(고정 리비전, MIT), 가중치가 없으면 실행 전에 `model_missing`과 받는 명령, 틀린 params, 가짜 분리기(`test/fake-separation.ts`)가 파일 규약으로 두 파일을 쓰고 그 배경음에서 1.2초, 2.4초 후보 |
| `reference/separation-smoke.test.ts` | 실제 Demucs `htdemucs`로 말(macOS `say`), 화음, 효과음 둘을 섞은 10초 영상을 나눈다: 말소리에 말이, 배경음에 효과음이 가고 효과음 후보가 넣은 시각 근처에 있다. `FISHCUT_SEPARATION_SMOKE=1`이고 가중치가 있을 때만 돈다. 무거운 작업 잠금 아래에서 돌린다 |
| `apps/cli/test/reference-separate.e2e.test.ts` | 실제 데몬과 CLI, 가짜 분리기: `reference separate`가 두 파일과 칸, 효과음 후보 노트 둘을 시스템 기록 한 칸으로, 데몬이 두 파일을 소리로 줌, 분석은 후보를 남기고 다시 나누면 자기 노트만 바뀜(분석 노트와 사람 노트 그대로), 실행 취소, 작업 전 거절 |
| `reference/download.test.ts` | 링크 검사, `factsFromInfo`(없는 칸은 빠짐), `downloadArgs`(설정 무시, 재생목록 없음, 쿠키 없음, 링크는 `--` 뒤), 대신할 프로그램으로 `yt-dlp` 공급자(파일 하나와 출처와 버전, 실패의 꼬리말, 파일 없음, 링크 거절, 멈추기, 프로그램 없음의 설치 안내), 등록 순서 |
| `reference/reference.test.ts` | `readRaw`의 편집점 범위와 거절, `analysisNotes`의 글과 순서, 기본 공급자와 모델, 가짜 공급자의 파일 규약, 실제 shim(`uv` + ffmpeg가 있을 때)이 만든 3초 영상(`test/reference-fixture.ts`, 시험 때 만들고 커밋하지 않는다)의 편집점 두 개를 1초, 2초 근처에서 찾음 |
| `reference/analysis-record.test.ts` | 분석 기록(`fixtures/rea-breakdown.synthetic.json`, 지어낸 글과 값의 작은 breakdown): 자막이 `packaging.text_cues`에서 정수 µs, 상자, 색, 테두리, 들어오는 움직임과 함께 나옴, 큐가 없으면 프레임별 OCR 줄 묶기, 효과음의 쌍둥이 합치기와 붙는 곳, 음악(구간, 템포, 박, 에너지, 곡 인식), 길이 0인 줄 버리기, 컷의 구도와 카메라와 재료 종류, 분석 묶음 폴더와 작업 결과 읽기, `reaSfxNotes` |
| `reference/sfx-match.test.ts` | 효과음 맞춤: 지어낸 소리(pop, whoosh, ding)에서 같은 종류가 이김, 출처 순서(주입한 출처가 앞 출처가 못 답한 사건만 받음, 출처별 시도 기록, 기준 미달이면 전체 최고를 약함으로 고름, 긴 후보와 못 읽는 후보 거름, 실패한 출처가 검색을 멈추지 않음), 맞춤점, 로컬 키트(sha256), CapCut 캐시(초안 이름과 자원 id, 클라우드 초안 제외), 온라인(유형마다 한 번 검색, 고른 것만 받음). 가짜 묘사기라 모델을 돌리지 않는다. `python/tests/test_sfx_embed.py`는 묘사의 숫자를 지어낸 소리로 시험한다 |
| `reference/previz-desk.test.ts` | 프리비즈 장면 명세: 책상 위 물체 셋이 블록이 되고 카메라가 책상을 내려다본다(좌우, 앞뒤 순서, 표본 색, 책상 위에 선다), 화면에 큰 키보드면 카메라가 가깝다, 잘린 팔이 손바닥, 손가락, 팔뚝이 되어 들어온 가장자리 쪽으로 뻗는다, 화면을 채우는 사람은 마네킹 클로즈업 그대로, 키 큰 사람은 책상 뒤 마네킹, 아무것도 없으면 하네스와 이유(`stage.fallbacks`), 중복 상자와 넓은 휴대폰(태블릿), 검출 없이는 이전과 같음 |
| `reference/previz.test.ts` | 프리비즈 규칙: 컷 크기가 조일수록 카메라가 가깝다(규칙표의 모든 크기), 거리 = `k * mm / 몸 비율`, 별칭과 모르는 말의 기본값, 얼굴 높이가 컷 크기를 이긴다, 카메라 각도가 높이를 바꾼다, 주인공 `center`가 시선을 옮긴다, 정지 컷은 키 하나로 붙잡는다, 표시된 팬이 화면이 흐르는 쪽의 반대로 가고(위치와 시선이 같이) 잰 폭이 바닥과 천장 사이에서 자란다, 밀기와 당기기, 손떨림 키가 같은 컷에 같은 값(떨림이 클수록 넓다), 프레임 수가 이웃 컷과 어긋나지 않고 한 프레임 안에 든다, 컷 고르기(id, 번호, 범위, 모르는 컷 거절)와 3D 무대 윤곽 호환. `apps/server/test/reference-previz-job.test.ts`는 작업의 시작 전 검사 |
| `reference/safe-name.test.ts`, `reference/sfx-embed-cache.test.ts` | 효과음 파일 이름 거르기(`../`, 절대 경로, 제어 문자, NUL이 `[a-z0-9_-]`로 줄고 AI 생성, 온라인 미리듣기와 전체 파일, CapCut 캐시, 라이브러리 색인, 키트 목록이 자기 폴더 밖을 쓰거나 가리키지 않음), `audio_embedding` 등록(CLAP 모델의 고정 리비전, 가짜 공급자 등록), 실행 사이 캐시(둘째 실행은 모델 호출 0, 바뀐 바이트, 구간, 모델은 미스, 읽지 못한 파일은 저장 안 함, 상한 정리) |
| `reference/rea-video.test.ts` | 가짜 rea-video(셸 스크립트)로: 기본 인자(`--no-vlm --no-asr`), 편집점, `breakdown.json`의 버전, 분석 묶음을 새것으로 바꿈(옛 답 파일 없음), 한국어의 `--ocr-lang ko`와 보고서 언어 표시, 전사 상태, 전체 분석의 VLM 관문(허락 없으면 `--no-vlm`과 빈 VLM 키, 허락하면 `--vlm`), ASR 줄이 `lines`로, 0이 아닌 종료는 `provider_failed`(분석 묶음 그대로), 멈추기와 시간 제한이 자식까지 멈춤(`cancelled`, `timeout`), 실행 파일 없음과 돌리지 않는 `available()`, 판독(`--by=-...` 한 값, 제어 문자 거절) |
| `reference/rea-video-steps.test.ts` | 가짜 rea-video(`test/fake-rea-video.sh`)로: 편집점 조사가 질문에서 멈추고 답 뒤에 이어짐, 끝난 조사는 다음 분석이 쓰고 그 다음 분석에도 남음, 덜 끝난 조사와 다른 파일의 조사는 분석 기록에 이유가 남음, 핵심 순간 찾기의 세 질문과 빈 결과, 사람의 rea-video 홈을 바꾸지 않음, 구간 확대의 그림 경로와 프레임 상한 |
| `reference/rea-bundle.test.ts` | 분석 묶음의 규칙: 밖으로 이끄는 id, 키, 라운드 목록, Python만 읽는 JSON, 링크와 파이프는 거절, rea-video가 쓰는 모양은 통과. 모든 작업과 읽기가 이 규칙을 지나는지는 `apps/server/test/analysis-bundle.test.ts` |
| `reference/rea-questions.test.ts` | 열린 과제 고르기, 과제 이름 검사, 편집점 조사와 핵심 순간 찾기의 답 규칙, 판독 답의 부분 저장과 거절 이유, 모든 키를 채운 예시, 답과 다른 최종 라벨, 셸 명령과 이 컴퓨터의 경로를 뺀 질문 글 |
| `font/whatfontis.test.ts` | WhatFontIs를 가짜 서버로: 폼(키, base64 그림, 한도), 후보 읽기, 허락 없는 유료 호출은 요청 전에 거절, 429는 재시도 가능하고 키가 오류에 없음, `FISHCUT_API_FAKE_ONLY`, `FISHCUT_API_BASE_WHATFONTIS` |
| `apps/server/test/reference-rea-work.test.ts` | `reference.analyze` 작업자를 가짜 rea-video, 가짜 곡 인식 공급자, 가짜 WhatFontIs 서버로: 폰트 식별 결과가 결과에 그대로 남고(덮어쓰지 않음) 보낸 프레임이 작업 기록과 `sent`에 있음, 곡 인식은 작업이 고른 모델의 공급자로, 허락 없으면 호출 없이 상태 |
| `apps/cli/test/reference.e2e.test.ts` | 실제 데몬과 CLI: 레퍼런스 넣기(트랙 없음, 기록 한 칸), 가짜 공급자로 분석(시스템 기록 한 칸, 노트 다섯), 다시 분석(시스템 노트만 바뀜, 사람 노트 그대로), 실행 취소, 거절, 실제 `local-reference`로 전사 없이 편집점 두 개 |
| `visual/composition.test.ts` | 루트 컴포지션 개요, 기본 공급자와 모델, 설정 파일 값(`./fishcut`도 같은 파일을 읽는지), 가짜 실행 파일(`test/fake-hyperframes-bin.sh`)로 인자, 환경(텔레메트리 끔, `GEMINI_API_KEY` 없음), 복사본 렌더, mp4와 알파 webm, GPU 모드, 조리법, 실행 전 거절 |
| `visual/composition-smoke.test.ts` | 실제 고정 HyperFrames로 시료 컴포지션을 MP4와 알파 WebM으로 렌더하고 ffprobe로 읽는다. `FISHCUT_HF_SMOKE=1`이고 실행 파일이 있을 때만 돈다. `bash scripts/proof/heavy/hf-render-smoke.sh`가 무거운 작업 잠금 아래에서 돌린다 |
| `apps/cli/test/composition.e2e.test.ts` | 실제 데몬과 CLI, 실제 공급자 + 가짜 실행 파일(`test/fake-hyperframes.ts`): 거절 -> 자리 표시 -> 알파 클립으로 채우기 -> 컴포지션 폴더 그대로 -> 실행 취소 |
| `visual/manim.test.ts` | 기본 공급자와 모델, 시계 검사와 실행기의 시계 파일, 가짜 실행기(`test/fake-manim-runner.ts`, ffmpeg 시험 프레임)로 클립(프레임 수, 크기, sha256), 실행기가 받은 인자와 파일(`__pycache__` 없음), 조리법(장면, 시계, 크기가 바뀌면 바뀜), 늦은 큐, Python 경계(요청과 시계 파일에 문서 칸 없음), 실행 전 거절(`scene.py` 없음, 폴더 밖 링크, fps, 홀수 크기) |
| `apps/cli/test/manim.e2e.test.ts` | 실제 데몬과 CLI, 실제 공급자 + 가짜 실행기(`test/fake-manim.ts`): 거절(폴더, `scene.py`, 링크, 모델, 없는 단어, 시각 없는 단어, 클립 밖 큐) -> 화면 틀 `manim-dark`의 도식 트랙에 자리 표시 -> 단어 시각으로 읽은 시계(클립 시작 기준 µs)로 채우기 -> 기록은 시스템 한 칸(`writeBack`은 칸을 더하지 않음) -> 실행 취소. 실제 ManimGL은 Proof AC-9(`diagram--manim-dark`) |
| `visual/visual.test.ts` | 3D 무대 개요 검사, 기본 공급자와 모델, `stage3d-cli.ts`를 가짜 `fishcut`으로 돌려 인자와 manifest -> 결과 변환 확인 |
| `apps/cli/test/stage3d.e2e.test.ts` | 실제 데몬과 CLI, 가짜 3D 무대 공급자(`test/fake-stage3d.ts`, ffmpeg로 만든 알파 WebM): 렌더 -> 자리 표시 -> 채우기 -> 사람 편집 -> 한 컷 다시 만들기(편집 유지) -> 실행 취소. `FISHCUT_FAKE_STAGE3D_RUST=1`을 주면 두 번째 공급자가 고정된 시험 소스 `test/fake-stage3d.rs`를 rustc로 컴파일해 프레임을 그린다. 실제 렌더 검증 절차는 Proof AC-8 |
| `apps/cli/test/speech.e2e.test.ts` | 실제 데몬과 CLI, 가짜 공급자: 대본 -> 합성 -> 정렬 -> 실행 취소/다시 실행 -> `from: "fit"`로 같은 조각에 다시 만들기 |

가짜 곡 인식 공급자(`test/fake-music.ts`, `test/fake-music-cli.ts`)는 짝수 번째 구간만 가상의 곡으로 인식하고, 파일 이름에 `ratelimited`, `offline`, `garbage`가 들어 있으면 각각 429, 네트워크 실패, 깨진 결과로 답한다.

가짜 공급자(`test/fake-speech.ts`, `test/fake-speech-cli.ts`)는 실제 하위 프로세스로 같은 파일 규약을 따른다. 합성은 줄마다 앞 무음, 약한 첫소리, 음, 뒤 무음으로 된 클립을 쓰고, 정렬은 기대 단어를 파일 전체에 고르게 펴서 첫 단어가 앞 무음 안에서 시작하게 한다(#748 보정 확인용). 가짜 소리 분리(`test/fake-separation.ts`, `test/fake-separation-cli.ts`)는 영상의 소리를 그대로 말소리로, 조용한 220 Hz 바닥에 1.2초와 2.4초의 0.1초 큰 소리를 얹은 것을 배경음으로 쓴다. 가짜 레퍼런스 분석(`test/fake-reference.ts`, `test/fake-reference-cli.ts`)은 로컬 shim과 같은 모양(초)으로 영상 안의 1초마다(끝 0.5초 안은 빼고) 편집점, 전사를 달라면 1초마다 `줄 N`을 답한다.


## 공급자 탐색 (#1135)

모든 등록 공급자가 `Provider.discover(context)` 계약을 갖는다. 기본 구현은 등록된 모델과 실행 파일 존재를 읽고, 원격/모델 폴더를 지원하는 공급자가 이를 재정의한다. 탐색은 모델 로드, 다운로드, 생성, 서비스 시작을 하지 않는다. `discovery-types.ts`가 화면/CLI의 공통 결과다. 전체 공급자 목록 조회는 외부 API를 부르지 않는다. 편집기에서 선택한 공급자는 데몬의 `ensure`로 필요한 메타데이터만 자동 조회하며, 명시적인 새로고침은 캐시 만료 전에도 조회한다.

- `connection`(연결 확인), `tools`(실행 파일), 모델 `availability`(필수 파일), `supported`(현재 adapter 지원)는 별개다. `GET /api/models`의 `configured`는 등록/키 존재를 뜻하고 실행 성공을 뜻하지 않는다. 실제 실행 성공은 기존 `last_success_at`이다.
- `source`는 `catalog`, `local`, `live`, `cache`를 구분한다. 캐시는 데몬 메모리에서 5분 뒤 `stale`로 표시한다. `ensure`는 만료된 선택 공급자만 갱신하고 동시 요청은 하나로 묶으며 키가 없으면 외부 호출을 하지 않는다. 실패 결과도 5분 동안 재사용하여 화면을 다시 열 때 연속 호출하지 않는다. `checked_at`은 마지막 성공 시각을 유지하며, 갱신 실패는 같은 계정의 마지막 목록을 남긴다. 키/서비스 주소가 바뀌면 기존 계정 목록을 버리고 진행 중인 옛 요청도 반영하지 않는다. 오류는 인증 거절, 호출 제한, 연결/응답 시간 초과, 형식 오류, 미지원으로 구분하고 `retry_after`는 초 또는 표준 날짜로만 내보낸다. 응답 본문과 헤더의 키를 출력하지 않는다.
- ElevenLabs는 TTS 가능한 모델과 목소리 목록을 읽는다. 목소리는 페이지당 100개, 최대 20페이지이며 끝까지 읽지 못하면 `complete: false`, `next_cursor`와 안내를 남긴다. 언어 정보는 응답에 있을 때만 표시한다. 페이지마다 같은 키/서비스 주소인지 검사하며 도중에 바뀌면 다음 계정의 페이지와 섞지 않고 조회를 중단한다.
- OpenRouter는 현재 생성 경로인 Image API의 모델/옵션 목록을 읽는다. `resolution`, `aspect_ratio`, `quality`, raster `output_format`만 실행 옵션으로 전달하며 나머지는 지원 정보로만 보인다. TTS/영상/텍스트 생성 등 아직 구현하지 않은 능력을 실행 가능으로 등록하지 않는다.
- **미리듣기(#1267)**: 두 서비스의 목소리 목록은 목소리마다 무료 샘플 주소 `preview_url`을 준다. `voiceOption`이 이 주소를 목소리 항목(`ProviderOption.values[].preview_url`)에 이어 두고, 데몬(`ProviderDiscoveryService`)은 주소를 메모리에만 두고 페이지에는 `preview: true`만 보낸다. `ApiProvider.hasVoicePreviews`가 참인 공급자(ElevenLabs, Typecast, Inworld)만 샘플을 내주고, `fetchVoicePreview`가 받는다: 키를 붙이지 않고, 주소는 `previewAddress`가 검사한다(이름과 비밀번호가 든 주소는 거절하고, 로컬 주소는 그 공급자 자신의 `baseUrl` 출처, 곧 시험의 가짜 서비스만 허용하며 다른 loopback과 사설 주소는 실제 실행에서도 시험에서도 거절한다. 허용하지 않는 주소는 목록을 읽을 때 버려 화면에 미리듣기가 나오지 않는다). 그 밖에는 https와 공급자가 허락한 호스트만(`previewAddressAllowed`. ElevenLabs는 `storage.googleapis.com/eleven-*`와 `*.elevenlabs.io`, Typecast는 `*.typecast.ai`), 리다이렉트 없이, `audio/*` 응답만, 5 MiB까지. 403, 404, 410은 `preview_gone`이라 데몬이 목록을 한 번 다시 읽고 한 번 더 시도한다. ElevenLabs의 `verified_languages[].preview_url`(언어별 샘플)은 아직 쓰지 않는다. 합성 호출로 샘플을 대신하지 않는다. 실측(2026-11-16)은 아래 `docs/decisions/2026-11.md`의 결정에 있다.
- **Inworld(#1276)**: 키 `INWORLD_API_KEY`(키체인 서비스 `fishcut`)가 있을 때만 목록과 샘플을 읽는다. 목록은 `GET /voices/v1/voices?filter=lang_code="ko"`(한국어 목소리, `pageSize=200`, `nextPageToken`으로 최대 10쪽, 같은 `voiceId`는 한 번만)이고 `Authorization: Basic <키>`는 포털의 Base64 값을 그대로 쓴다. 샘플은 공개 파일 주소가 아니라 키가 붙는 호출 `GET /tts/v1/voice:preview?voice_id=&model_id=inworld-tts-2`(JSON `audioContent`, Base64 MP3)이고 문서는 요금이 없다고 하되 합성보다 호출 한도가 엄격하니 캐시하라고 한다. 그래서 `InworldProvider`는 목소리 항목의 `preview_url`에 이 호출 주소(자기 `api.inworld.ai`의 `/tts/v1/voice:preview`만 허용)를 두고, `ApiProvider.fetchVoicePreview`의 `previewHeaders`(키), `previewAudio`(Base64 풀기), `previewReadLimit`로 받는다. 키는 그 주소로만 가고 받은 MP3는 다른 공급자와 같은 사용자 기기 캐시(30일)를 쓴다. 합성은 `POST /tts/v1/voice`를 다른 유료 공급자와 같게 등록했다(사용자 키, 유료 확인, 기본 모델 아님). 이번 작업에서는 실제 서비스에 호출하지 않았다(키 없음, 시험은 가짜 서버). 한국어 목소리만 목록에 두므로 영어 문서의 목소리 목록은 비어 보일 수 있다.
- Typecast는 사용자가 요청한 모델/목소리 목록 조회로 `GET /v3/voices?model=<버전>`을 실제 서비스에도 호출한다. 생성 API는 호출하지 않는다. 같은 목록 호출(`?model=ssfm-v30`)이 키 연결 확인이기도 하다(2026-11-15 측정으로 크레딧이 줄지 않음을 확인, `api-keys.json`의 `note`). 확인은 키를 등록할 때와 「연결 확인」 단추를 누를 때만 하고, 모델/목소리 목록 조회와 5분 캐시는 따로 돈다. `voice_name`의 한국어/영어 이름을 표시하고 `models[].version`이 선택 모델과 맞는 목소리만 제공한다. 이름의 언어는 발화 가능 언어의 증거가 아니므로 언어 메타데이터로 만들지 않는다. 새 선택 목록의 최신 버전은 `models.json`의 `params.discovery_latest`가 정본이다. `true`인 SSFM 3.1을 표시하고 `false`인 이전 모델은 탐색에서 숨기지만 기존 문서/CLI의 실행은 유지한다. 문자열 정렬로 최신 버전을 추측하지 않는다.
- 로컬 모델 폴더는 `folder_configurable: true`인 등록된 catalog 모델별로만 지정한다. 현재 Qwen/Supertonic/Demucs가 해당하며, 그 외 공급자의 폴더 지정 요청은 저장 전에 거절한다. 빈 경로 설정으로 해제하는 것은 허용한다. Qwen3-TTS는 config의 family/mode/size/tokenizer와 safetensors index의 모든 shard, Supertonic은 ONNX/voice 파일과 설정 형식, Demucs는 YAML 모델 묶음이 가리키는 weight signature를 검사한다. 파일 확인은 실제 추론 성공의 증거가 아니다. 모르는 모델 폴더 방식은 `supported: false`와 이유를 보이고 경로만 보고 준비됨으로 표시하지 않는다. Qwen clone 목소리는 기존 `TTS_VOICE_DIR` 또는 사용자 voice store에서 ref.wav/ref.txt가 모두 있는 이름만 나열한다.
- 사용자가 선택하면 `selected-<hash>`의 불변 ModelEntry를 만든다. 외부 모델 ID/허용 옵션/지원 로컬 경로를 사용자 설정에 저장하고 기본 모델은 바꾸지 않는다. `provider-settings.json`을 데몬과 작업자가 함께 읽는다. 화면/문서에 반환하는 ModelSummary에는 로컬 절대 경로나 인증 정보가 없다. 선택한 음성은 기존 speech 작업의 `voice`, 이미지 옵션은 선택된 모델의 허용 옵션으로 실제 provider 요청과 provenance에 전달된다.

주요 구현: `discovery-metadata.ts`(목록 정규화), `local-discovery.ts`(캐시/파일/목소리 검사), `discovery-settings.ts`(불변 선택의 읽기), 공급자별 `discover`/`inspectModel`. 데몬의 저장과 HTTP 계약은 `apps/server/README.md`, 명령은 `apps/cli/README.md`가 정본이다. 모델과 공급자의 `description`(`models.json`과 공급자 클래스)은 화면과 CLI 목록이 그대로 보이는 사람 말 한 문장이다(#1746): 어디서 도는지(이 기기, 클라우드), 돈이 드는지, 키가 필요한지, 데이터가 밖으로 나가는지, 라이선스 조건을 쓰고 라이브러리 이름, 경로, 환경 변수 이름, 필드 이름은 쓰지 않는다. 기술 설명은 이 README와 `params`에 둔다. 기본 `label`은 짧은 이름으로 표시한다.

## 이미지와 영상 생성 (#1178)

`video/types.ts`의 `VideoGeneration.generate({model, prompt, out}, ctx)`는 `ImageGeneration`과 같은 파일 결과 `{path, bytes}`를 돌려준다. 데몬은 결과를 probe한 뒤 에셋으로 등록하며 공급자가 문서를 쓰지 않는다. 기본 모델을 자동 선택하지 않는다.

편집기의 생성 패널은 사람이 고르지 않으면 처음으로 준비된 공급자를 골라 둔다(`apps/web`의 `firstReadyProvider`: API 공급자가 먼저, 그 안에서는 `setup.ts`의 등록 순서). 이미지에서 OpenRouter 키가 없고 Gemini 키가 있으면 유료인 Gemini가 처음 골라진다(#2421).

- `video/fal.ts`, 공급자 `fal-video`: `FAL_KEY`를 기존 키 저장소로 읽고 명시적으로 고른 유료 생성만 실행한다. 모델과 실행 옵션은 `models.json`이 정본이다. 한 번 제출하고 해당 작업의 상태와 결과를 읽으며 생성 요청을 자동 재시도하지 않는다. 응답의 작업 주소는 같은 서비스 origin만, 미디어는 허용한 CDN만 받는다. 미디어 다운로드에는 API 키를 보내지 않는다. 무료 키 연결 확인은 구현하지 않았으므로 설정에서 `unsupported`로 표시한다.
- `image/grok.ts`, 공급자 `grok`(모델 `grok-image`, #1929, `docs/decisions.md` 2026-12-03): Codex 이미지와 같은 길이다. 사용자의 `grok` CLI를 빈 임시 폴더에서 `grok -p <지시문> --tools image_gen --disallowed-tools search_tool,use_tool --sandbox enabled --always-approve --no-memory --no-subagents --disable-web-search --no-plan --max-turns 4 --output-format json`으로 한 번 실행한다(표준 입력 닫음, 300초 제한. 기다리기와 시간 초과, 취소는 Codex와 같은 `agent-image.ts`의 `agentOutput`이 맡는다). **`--system-prompt-override`는 쓰지 않는다**: 그 값이 Grok 자신의 시스템 프롬프트를 바꾸는데, 그 안에 모델이 도구를 부르는 형식이 있어서 모델이 `image_gen` 호출을 글(`<tool_call>image_gen(...)`)로 쓰고 그림을 못 그리는 일이 났다(실제 CLI grok 1.0.104, 2026-12-09, 같은 인자와 지시문으로 override가 있을 때 3회 중 2회, 없을 때 3회 중 0회). 대가는 Grok이 자기 기본 프롬프트를 싣는 것이다: 사용자의 전역 에이전트 지시 파일을 읽고(2026-12-03 실측) 한 번에 입력 약 3만 토큰이 든다. 요청의 글이 지시가 아니라 데이터라는 울타리는 고정 지시문(`-p`)이 맡는다. 에이전트에 노출되는 도구는 `image_gen` 하나다(`--tools image_gen`만 주면 `search_tool`, `use_tool`이 함께 노출된다). 지시문은 고정이고 프롬프트는 태그 안의 데이터로만 들어가며 2500자를 넘으면 시작 전에 400 `bad_params`다. **프롬프트의 모든 ASCII `@`는 전각 `＠`(U+FF20)로 바꿔 보낸다**: CLI는 프롬프트의 `@경로`를 로컬 파일로 읽어 요청에 붙이고(작업 폴더 밖 파일도, `--sandbox`와 `--verbatim`으로 막히지 않는다), 그 파일이 xAI로 나간다. 장면의 화면 비율 줄(`Compose the image for a 9:16 canvas.`)이 허용 값(`1:1`, `16:9`, `9:16`, `3:2`, `2:3`)이면 지시문이 그 값을 `image_gen`의 `aspect_ratio`로 넘기게 하고, 아니면 `auto`다. 결과는 CLI가 stdout에 낸 JSON의 `sessionId`(UUID 꼴만)로 찾는다: `~/.grok/sessions/*/<sessionId>/images/`(Grok 홈을 옮기는 변수는 없다, grok 1.0.98)에서 세션 폴더가 정확히 하나, 그 아래 폴더와 `images/`가 일반 폴더, 파일이 일반 파일 정확히 하나일 때만 받는다. 모델의 답(`text`, `result`)에 적힌 경로와 id는 따르지 않는다. 성공은 파일이 있는지로 판정한다: exit 0, `is_error: false`여도 파일이 없으면(거절, 안내, ZDR 문구) 실패이고 CLI가 돌려준 글(400자까지)이 까닭이며 다시 부르지 않는다. 예외는 하나다: 파일이 없고 CLI의 글에 `<tool_call>`이 있으면(모델이 도구 호출을 글로 쓴 것) **정확히 한 번만 다시 실행한다**. 첫 실행의 세션은 지우고 작업 기록의 `notes`에 알린다. 두 번째도 같으면 실패하고, 다른 실패(종료 코드, 로그인, 시간 초과, 취소, 여러 파일 등)는 다시 부르지 않는다. 받은 파일은 `agent-image.ts`의 `rewriteAsPng`로 20MB, 서명(Grok은 JPEG를 돌려준다)을 보고 PNG로 다시 쓴다. 끝나면 `grok sessions delete <sessionId>`로 그 세션을 지우고(30초 제한, 실패하면 작업은 성공으로 두고 작업 기록의 `notes`에 남긴다) 임시 폴더를 지운다. 금액은 계산하지 않는다(`price` 없음, 구독이라 Codex 이미지와 같다). 영상은 지원하지 않는다: 이 계정에서 Grok의 영상 도구가 ZDR 설정으로 막혀 있고(exit 0인 채로 거절한다) 영상 계약도 정해지지 않았다. 시험: `image/grok.test.ts`(가짜 `grok`, `image/fixtures/fake-grok.sh`), `apps/server/test/grok-image.test.ts`.
- `video/comfyui.ts`, 공급자 `comfyui`: 실행 중인 로컬 ComfyUI의 Server API를 사용한다. 사용자가 직접 켜는 서버라 `needsServer`(탐색 행의 `needs_server`)가 `true`이고, 편집기의 AI 이미지/영상 목록은 서버가 응답하거나 워크플로 폴더가 연결되었을 때만 이 공급자를 보인다(설정 화면 「모델과 연결」에는 늘 보인다, #1231). 기본 주소는 클래스의 `baseUrl`에 있고 `FISHCUT_COMFYUI_URL`로 같은 컴퓨터의 주소만 지정할 수 있다. 서비스 시작, 노드 설치, 모델 다운로드는 하지 않는다. `comfyui-image`와 `comfyui-video`의 폴더를 설정하고 그 모델을 선택하면 기존 불변 선택에 폴더 경로가 저장되어 작업자도 같은 설정을 쓴다.

ComfyUI 폴더에는 `fishcut-workflow.json` 한 개를 둔다. `workflow`는 ComfyUI에서 내보낸 **API 형식** 노드 객체다. `prompt_node`와 `prompt_input`은 사용자의 글을 넣을 노드 ID와 문자열 입력 이름이고, `output_node`는 파일을 저장하는 노드 ID다. 예를 들어 기존 API 워크플로의 텍스트 노드가 `6`, 저장 노드가 `9`라면 다음처럼 감싼다. `workflow`의 생략 부분에는 실제 API 워크플로 전체가 들어가야 한다.

```json
{
    "workflow": { "실제 API 노드 전체": "이 자리에 API 워크플로를 넣습니다" },
    "prompt_node": "6",
    "prompt_input": "text",
    "output_node": "9"
}
```

폴더 탐색은 파일 구조만 검사한다. 실제 생성 전에는 서버의 노드 목록에서 필요한 노드가 있는지 검사하며 `api_node`로 표시한 유료 Partner Node를 거절한다. 이 검사는 알려진 Partner Node 표시에 한정한다. 커스텀 노드는 자체 네트워크 호출이나 비용을 만들 수 있으므로 사용자가 준비하고 신뢰하는 워크플로만 지정한다. 임의 체크포인트나 모든 커스텀 노드가 실행된다고 보장하지 않는다. 이미지 저장 노드는 PNG/JPEG/WebP, 영상 저장 노드는 MP4/WebM/MOV 파일을 반환해야 한다. 지정한 출력 노드의 첫 파일만 사용하며 프레임 이미지 묶음을 영상으로 합치지는 않는다.

두 공급자는 30분까지만 결과를 기다리고 다운로드는 512 MiB로 제한한다. 취소하면 기다림을 멈춘다. ComfyUI 전체 작업을 중단하는 API는 다른 사람의 작업도 끊을 수 있어 호출하지 않는다. 이미 제출한 fal 작업과 과금도 계속될 수 있으며 공급자 작업 ID를 작업 notice에 남긴다. `video/video.test.ts`는 로컬 가짜 서버로 제출/조회/다운로드, 옵션, 유료 호출 관문, 다른 origin과 CDN 거절, 로컬 워크플로와 유료 노드 거절을 검사한다. 실제 유료 생성과 GPU 추론 성공은 별도 검증이다.


### 목소리 발화 지시 지원

`ModelEntry.supports_instruct`는 모델 데이터의 화면 능력 표시다. `params` 밖에 두므로 이 표시를 고쳐도 기존 음성 캐시 키가 바뀌지 않는다. 생략하면 미지원이며 `ModelSummary`와 탐색 목록은 불리언으로 전달한다. 현재 등록 모델 중 Qwen CustomVoice 프리셋만 `true`다. Qwen clone은 Python 입력 변환에서 지시를 버리고, Supertonic은 거절하며, Typecast/ElevenLabs는 요청 본문에 넣지 않으므로 미지원이다. 별도 design 모델을 등록할 때도 실제 어댑터가 지시를 소비하는 경우에만 `true`로 지정한다. 화면은 공급자 이름을 추측하지 않고 이 표시로 말투 입력을 제공한다. 실행 방식이나 기존 CLI 매개변수 계약은 바꾸지 않는다.

## 소리 검색 (`audio/`, #1223)

단어장 "소리 검색". 검색 출처(단어장, 공식 API가 있는 무료 소리 사이트)에서 효과음과 BGM을 찾고, 고른 하나를 출처 기록(단어장, 모양은 `packages/core/kernel/license.ts`, 읽는 쪽은 `packages/core/document/source-record.ts`)과 함께 파일로 받는다. 능력 `audio_search`, 계약은 `audio/search.ts`의 `AudioSearch`다.

- `search({query, kind: "sfx"|"bgm"|"any", licenses, page})` -> `{items, page, page_count, total, dropped}`. 항목은 `source`(공급자 id), `id`, `title`, `author`, `author_url`, `duration_ms`, `license`(`group`, SPDX `id`, `url`, `label`), `attribution_text`, `source_url`(원본 페이지), `preview_url`, `media_url`, `preview_only`, `via`, `kind`, `file_type`이다. `lookup(id)`는 검색 출처의 id로 항목 하나를 같은 라이선스 규칙(허용 라이선스)으로 읽고 없거나 허용되지 않으면 `undefined`다(고정 목록용, 아래). `preview(item)`은 미리듣기 바이트(20 MiB 상한), `fetch(item, out, ctx)` -> `{path, bytes, record}`(출처 기록)이다.
- 기반 클래스 `AudioSearchProvider`가 검색 출처마다 같은 규칙을 가진다. 규칙 자체는 사진과 영상 검색과 함께 쓰는 `media-search.ts`의 `MediaSearchProvider`(`ApiProvider`, `paid: false`)에 있다. **라이선스는 이쪽에서 정한다**: 검색 출처의 라이선스 글을 검색 출처마다 명시한 대응표로만 허용 라이선스(단어장, `ALLOWED_LICENSES` in `kernel/license.ts`)에 맞추고(`licenseFromCode`, `licenseFromUrl`, `freesoundLicense`), NC, ND, sampling, 나라별 판, 모르는 값은 검색 출처가 무엇을 돌려줘도 뺀다. 묶음은 `cc0`(`CC0-1.0`), `pd`(공공 영역 표시 1.0 `LicenseRef-PDM-1.0`, NASA 미디어 `LicenseRef-NASA-Media`), `by`(`CC-BY-1.0`..`4.0`), `by-sa`(`CC-BY-SA-1.0`..`4.0`), `site`(사이트 라이선스, `LicenseRef-<공급자>`), `nc`(Coverr API 하나만, `LicenseRef-Coverr-API`)다. 기본은 전부이고 요청의 `licenses`가 좁힌다(2026-11-15와 2026-11-16 결정). 검색 출처가 갖지 않은 묶음만 요청하면 호출하지 않고 빈 쪽을 돌려준다(2026-11-15 사용자 결정, #1222, #1257). 받기 직전에 한 번 더 본다(`license_refused`).
- **키와 주소**: 키는 그 서비스 주소(`baseUrl`)로 가는 요청에만 붙는다. 미리듣기와 파일은 검색 출처가 허락한 호스트에서만, https로, 키 없이, 리다이렉트 없이, 크기 상한(미리듣기 20 MiB, 파일 200 MiB)으로 읽는다(`video/fal.ts`의 CDN 규칙과 같은 뜻). 시험에서는 `FISHCUT_API_FAKE_ONLY=1`이 가짜 서비스와 같은 origin만 허락한다. 모든 요청은 `User-Agent: Fishcut (+https://fishcut.nomadamas.org/)`을 보낸다(Wikimedia 호스트의 User-Agent 정책). 돈이 드는 호출은 없고 자동 재시도도 없다. 429는 서비스와 파일 호스트 모두 `rate_limited`와 `retry_after`다.
- **캐시**: 공급자는 아무것도 저장하지 않는다. 데몬이 최근 결과(30분, 1000개)와 미리듣기 바이트(10분, 64 MiB)를 메모리에만 두고, 받은 파일은 사람이 고른 하나뿐이다. 목록을 미리 모으거나 여러 쪽을 미리 읽지 않는다(아래 약관). 데몬 경로와 받기 작업은 `apps/server/README.md`의 `/api/audio-search`와 "소리 검색 받기"다.
- 이 능력은 작업이 모델을 이름으로 고르는 생성이 아니다. `models.json`의 `openverse-audio`, `freesound-audio`, `coverr-audio`는 `GET /api/models`가 상태(`configured`, `key_missing`)를 보이게 하는 줄이고 `default_for`는 비어 있다. 화면의 기본 검색 출처는 키 없는 검색 출처다(데몬 `defaultSource`).

### 검색 출처별 근거 (2026-11-15에 각 서비스의 공식 문서와 약관을 읽음)

| 검색 출처, 공급자 id | 인증 | 받는 파일 | 약관에서 지키는 것 |
|---|---|---|---|
| Openverse, `openverse` (기본) | 없음. 선택: 등록한 `OPENVERSE_CLIENT_ID` + `OPENVERSE_CLIENT_SECRET`을 `POST /v1/auth_tokens/token/`(client credentials)로 토큰으로 바꿔 `Authorization: Bearer`로 보낸다. 토큰은 메모리에만, 끝나기 1분 전까지 | 결과의 `url`. `source=freesound,wikimedia_audio`만 묻고 파일은 `cdn.freesound.org`(Freesound의 미리듣기 mp3, `preview_only`)와 `upload.wikimedia.org`(원본)에서만 읽는다 | 이용 약관(https://docs.openverse.org/terms_of_service.html) 2절: 호출 한도와 등록 규칙을 지키고, 여러 기기로 한도를 피하지 않고, 목록을 긁어 모으지 않는다. 3절: Openverse는 라이선스를 검증하지 않으며 쓸 권리는 쓰는 사람이 확인한다(그래서 `source_url`과 `license_url`을 남긴다). 4절: Openverse로 만들었고 Openverse가 보증하지 않는다는 것을 잘 보이게 밝힌다(약관은 정한 문장을 주지 않는다. 화면의 `온라인` 보기가 "Made using Openverse; not endorsed or certified by Openverse"를 둔다, #1225). 5절: 상업 이용에 요금을 받을 권리를 둔다. 익명 한도(응답 머리글, 2026-11-15 측정): 분당 20회, 하루 200회, 한 쪽 20개, 한 검색에 240개까지(그래서 12쪽까지) |
| Freesound, `freesound` | 사람의 `FREESOUND_API_KEY`, `Authorization: Token <키>`. 키 받는 곳 https://freesound.org/apicurrent/apply/ | 원본 받기(`/apicurrent/sounds/<id>/download/`)는 문서에 "OAuth2 required"라 토큰 인증으로는 못 받는다. 그래서 `preview-hq-mp3`(`cdn.freesound.org`)를 키 없이 받고 `preview_only: true`로 남긴다. 미리듣기는 `preview-lq-mp3` | API 이용 약관(https://freesound.org/help/tos_api/) 1(b): 허용된 일에 필요한 만큼만 중간 사본을 만들고 필요 없어지면 지우며 데이터베이스 전체를 복사하지 않는다. 1절: 라이선스는 언제든 거둘 수 있다. 3절: 상업 이용 조건은 UPF와 따로 정하고 호출 수를 제한할 수 있다. 4(a): 자기 앱 밖에서 API나 콘텐츠를 배포하거나 게시하지 않는다. 4(c): 콘텐츠 라이선스를 어기는 재배포와 상업화 금지. 4(g): 적당한 요청량. Freesound 자체의 표기 요구는 없고 표기는 소리마다의 라이선스를 따른다. 필터 이름은 `license:"Creative Commons 0"`, `license:"Attribution"`, 응답의 `license`는 deed 주소로 읽고, 버전이 없는 이름은 모르는 값으로 뺀다 |
| Coverr 음악, `coverr-audio` | 사람의 `COVERR_API_KEY`(Coverr 영상과 같은 키), 헤더 `x-api-key` | `GET /audios`(쪽은 0부터)의 `urls.masterDownload`(없으면 `urls.previewDownload`, 그때는 `preview_only`), 미리듣기 `urls.preview`. 호스트 `storage.coverr.co`만 | API 문서(https://api.coverr.co/docs/audios/): 곡은 영상과 같은 `LicenseRef-Coverr-API`(비상업 `nc`, 출처 표기 필수). 음악뿐이라 효과음만 찾으면 호출하지 않고 `isPremium` 곡은 뺀다. 곡 페이지 주소를 찾지 못해 `source_url`은 `https://coverr.co/`다. 키가 없어 실제 응답은 확인하지 못했고 응답은 API 문서의 모양이다 |

Freesound를 쓰는 규칙(위 약관에서 나온 것):

- Freesound는 사람이 자기 키를 넣을 때만 쓰는 선택 검색 출처다. 기본 검색 출처가 되지 않는다.
- Freesound에서 온 소리로 묶음을 만들거나, 목록과 파일을 미리 모으지 않는다(1(b), 4(a)). 미리듣기 캐시는 데몬 메모리의 10분뿐이다.
- 상업 이용 조건(3절)은 UPF와 따로 정한다고 적혀 있다. 유료 배포판(구독 서비스)을 내기 전에 이 조항을 다시 확인한다.

고정 목록(#1225의 기본 소리 묶음, `packages/core/library/audio/starter.json`): 항목마다 `{source, source_id, via, sha256, ...}`를 두고 작업 `library.install_starter`가 `lookup(source_id)`로 검색 출처에서 항목을 다시 읽어 라이선스를 검사한 뒤 받은 바이트의 sha256이 같을 때만 내 라이브러리에 둔다(`apps/server/README.md`의 "기본 소리 묶음"). 프로젝트 하나에 고정 항목을 넣을 때는 `audio_search.fetch`에 `sha256`을 준다(다르면 `sha256_mismatch`). 이 목록에는 Freesound에서 온 항목(`via: freesound`, Freesound API 직접 포함)을 넣지 않는다. Freesound 약관이 그런 배포를 분명히 허락하기 전까지는 출처가 Freesound가 아닌 Openverse 항목(지금은 `wikimedia_audio`)으로 고른다.

넣지 않은 검색 출처:

- **Jamendo**: API 이용 약관(https://devportal.jamendo.com/api_terms_of_use) 3.3 "The API may be used freely for non-commercial uses", 상업 이용은 따로 문의한다. 그래서 공급자를 두지 않고 Openverse의 `jamendo` 결과도 묻지 않고 받지 않는다.
- **Internet Archive**: 검색 API의 `licenseurl`은 항목 단위의 선택 칸이다. 2026-11-15에 `rain AND mediatype:audio` 50건 중 43건이 비어 있었고 나머지도 대부분 NC/ND였다. 믿을 만한 라이선스 정보가 없어 넣지 않는다.
- **Wikimedia Commons 직접 API**: Commons의 소리는 Openverse의 `wikimedia_audio`로 이미 찾고 받는다. 직접 API를 더하면 같은 파일을 두 길로 찾게 되므로 지금은 두지 않는다.

기록한 응답: `audio/fixtures/openverse-audio-search.json`, `openverse-audio-search-bgm.json`은 2026-11-15 실제 응답에서 시험이 읽는 칸만 남긴 것이다. `freesound-search.json`은 키 없이 실제 응답을 받을 수 없어서 API 문서의 응답 모양으로 같은 소리들(Openverse 응답의 Freesound 항목)을 적은 것이다. Freesound 작가의 이름과 주소, 소리 번호는 지어낸 값이다(#2611). 실제 Freesound 응답은 사람이 키를 넣고 한 번 확인해야 한다.

## 사진과 영상 검색 (`visual-search/`, #1259)

단어장 "사진과 영상 검색". 검색 출처에서 사진, 일러스트, 스톡 영상을 찾고, 고른 하나를 출처 기록과 함께 파일로 받는다. 능력 `visual_search`, 계약은 `visual-search/search.ts`의 `VisualSearch`다. 라이선스, 키, 파일 호스트, 상한의 규칙은 소리 검색과 같은 `media-search.ts`의 `MediaSearchProvider`가 가진다(위 "소리 검색"). 허용 라이선스와 검색 출처를 정한 결정은 `docs/decisions/2026-11.md`의 #1257, #1258이다.

- `search({query, kind: "photo"|"illustration"|"video", orientation: "portrait"|"landscape"|"any", licenses, page})` -> `{items, page, page_count, total, dropped}`. 항목은 소리 검색의 공통 칸(`source`, `id`, `title`, `author`, `author_url`, `license`, `attribution_text`, `source_url`, `preview_url`, `media_url`, `preview_only`, `via`)에 `media`(`image`, `video`), `kind`, `width`, `height`, `duration_ms`, `file_type`, `preview_video_url`을 더한다. `preview_url`은 늘 정지 화면이고 `preview_video_url`은 영상의 작은 움직이는 미리보기(없으면 `null`)다.
- `preview(item, "still"|"video")`는 정지 화면(10 MiB 상한)이나 움직이는 미리보기(40 MiB)를, `fetch(item, out, ctx)`는 `{path, bytes, type, record}`(300 MiB 상한)를 준다. `lookup(id)`는 출처의 id로 항목 하나를 읽는다.
- 모양: 출처가 모양 필터를 가지면 보내고(Openverse `aspect_ratio`, Pexels `orientation`, Pixabay 그림의 `orientation`), 없으면 결과의 크기로 거른다(`fitsOrientation`, 정사각형은 둘 다). 거른 결과는 `dropped`에 센다.
- 출처가 갖지 않은 종류(`kinds`)나 라이선스 묶음만 요청하면 호출하지 않고 빈 쪽을 준다. 공급자마다 `homeUrl`이 있어 화면이 결과 옆에 출처 링크를 둔다(Pexels와 Pixabay 약관).
- 받은 파일은 데몬이 올린 파일처럼 검사한다: 정지 화면 그릇(`png_pipe`, `jpeg_pipe`, `gif` 등)인 그림이나 길이가 있는 영상만, 검색이 말한 매체와 같아야 한다(`apps/server/src/visual-import.ts`). 데몬 경로와 받기 작업은 `apps/server/README.md`의 `/api/visual-search`와 "사진과 영상 검색 받기"다.
- `models.json`의 `*-visual` 줄은 `GET /api/models`가 상태를 보이게 하는 줄이고 `default_for`는 비어 있다.

### 검색 출처별 근거 (2026-11-15, 2026-11-16에 공식 문서와 약관을 읽음)

| 검색 출처, 공급자 id | 인증 | 받는 파일 | 약관에서 지키는 것 |
|---|---|---|---|
| Openverse 이미지, `openverse-images` (기본) | 없음 | 결과의 `url`. `source`를 `stocksnap`, `met`, Smithsonian 셋으로만 묻고 파일은 그 사이트의 호스트(`cdn.stocksnap.io`, `images.metmuseum.org`, `ids.si.edu`)에서만, 정지 화면은 Openverse의 `/v1/images/<id>/thumb/`에서 읽는다. SVG는 받지 않는다 | 소리 검색의 Openverse 줄과 같다(https://docs.openverse.org/terms_of_service.html). Flickr는 #1257에서 뺐고, Openverse의 NASA는 Flickr 사본에 CC BY-NC-ND 표시라 묻지 않고(NASA는 아래 줄), Wikimedia Commons는 직접 찾으므로 묻지 않는다. 익명 한도: 한 쪽 20개, 12쪽까지 |
| Wikimedia Commons, `wikimedia-commons` | 없음. 모든 요청에 Fishcut User-Agent | MediaWiki 검색(`filetype:bitmap`, `filetype:video`)의 `imageinfo`. JPEG, PNG, WebP, GIF와 WebM만, 파일은 `upload.wikimedia.org`, 정지 화면은 `thumb.wikimedia.org` | 재사용 안내(https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia): 파일마다 라이선스가 다르다. `LicenseUrl`이 허용 라이선스로 읽히는 파일만 남기고(CC BY-SA는 2026-11-15부터 남긴다. GFDL, 주소 없는 공공 영역 표기는 뺀다), 원본 페이지 주소를 출처 기록에 남긴다. 일러스트 종류는 없다 |
| Pexels, `pexels` | 사람의 `PEXELS_API_KEY`, `Authorization: <키>`. 키 받는 곳 https://www.pexels.com/api/ | 사진은 `src.original`(`images.pexels.com`), 영상은 `videos.pexels.com`의 mp4 중 긴 변 1920 이하에서 가장 큰 것, 움직이는 미리보기는 가장 작은 것 | Pexels 라이선스(https://www.pexels.com/license/): 표기 없이 쓰고 고칠 수 있고, 다른 스톡이나 배경화면 플랫폼에 재배포하지 않는다. API 안내(https://www.pexels.com/api/documentation/): Pexels로 가는 잘 보이는 링크와 작가 표기, 핵심 기능을 그대로 따라 만들지 않는다. 한도 시간당 200회, 월 20,000회. 소리는 없다 |
| Pixabay, `pixabay` | 사람의 `PIXABAY_API_KEY`, 쿼리 `key`(오류와 캐시 열쇠에 남지 않는다). 키 받는 곳 https://pixabay.com/api/docs/ | 그림은 `largeImageURL`(무료 키는 1280 px, `preview_only`), 영상은 `videos`의 큰 크기부터 파일이 있는 것, 움직이는 미리보기는 가장 작은 것. 호스트 `pixabay.com`, `cdn.pixabay.com` | API 문서(https://pixabay.com/api/docs/): 요청은 24시간 캐시한다(공급자 메모리, `answerTtlMs`), 영구 핫링크 대신 파일을 받는다, 결과를 보일 때 출처를 보인다. Pixabay 라이선스: 표기 없이 쓰고 고칠 수 있고, 받은 그대로 단독 배포하지 않는다. 한도 60초에 100회. 소리는 API에 없다 |
| NASA 이미지와 영상, `nasa-images` | 없음 | `GET /search`(`media_type` `image`, `video`)의 `links`. 그림은 `canonical` 파일과 그 크기, 영상은 정지 화면 옆의 `~medium.mp4`, 움직이는 미리보기는 `~preview.mp4`. 호스트 `images-assets.nasa.gov`만. 영상은 크기를 주지 않아 모양으로 거르지 않는다 | NASA 미디어 지침(https://www.nasa.gov/nasa-brand-center/images-and-media/): 미국에서 저작권이 없고 NASA를 출처로 밝히며 NASA가 보증하는 것처럼 쓰지 않는다. 라이선스 `LicenseRef-NASA-Media`(출처 표기 필수, 조건 「NASA 제공, NASA가 보증하지 않음」). 설명이나 촬영자 칸에 ©나 copyright가 있는 결과는 뺀다. NASA 로고, 알아볼 수 있는 사람, 표시된 제3자 저작물은 따로 허락이 필요하다 |
| Coverr, `coverr` | 사람의 `COVERR_API_KEY`, 헤더 `x-api-key`. 키는 메일로 요청한다(https://api.coverr.co/docs/auth/) | `GET /videos?urls=true`(쪽은 0부터)의 `urls.mp4_download`, 정지 화면 `poster`, 움직이는 미리보기 `urls.mp4_preview`. 호스트 `storage.coverr.co`만. 파일 주소에 키에 묶인 토큰이 있어 데몬 밖으로 내지 않는다 | API 문서(https://api.coverr.co/docs/): API로 받은 영상은 상업 이용 금지라 라이선스 `LicenseRef-Coverr-API`(비상업 묶음 `nc`, 출처 표기 필수, 조건 「비상업 이용만」)로 남기고 사이트 라이선스와 섞지 않는다(2026-11-16 결정). 결과 옆에 클릭되는 Coverr 로고를 둔다: 공식 SVG를 저장소에 넣지 않고 데몬이 화면에 Coverr 결과가 있을 때 공식 주소에서 읽는다(`brandLogo`, `coverr-brand.ts`, 아래 "Coverr 로고"). 링크는 `homeUrl`. 원본 페이지는 `https://coverr.co/videos/<id>`(영상 페이지로 넘어감). 키가 없어 실제 응답은 확인하지 못했고 응답은 API 문서의 모양이다 |

Coverr 다운로드 집계(#1270): 사람이 Coverr 영상을 받으면 `CoverrProvider.fetch`가 파일을 저장한 뒤 `PATCH /videos/:id/stats/downloads`를 그 사람의 키로 한 번 부른다(사이트 라이선스 페이지의 "Download Tracking", 개발자 문서는 권장). 검색, 미리보기, id 읽기에서는 부르지 않고 실패해도 받기는 실패하지 않는다. 음악에는 같은 호출이 문서에 없다.

Coverr 로고(#1270): Coverr API 문서가 결과 옆에 클릭되는 Coverr 로고를 요구한다. `MediaSearchProvider.brandLogo(variant, ctx)`(`hasBrandLogo`)가 그 파일을 읽고, 지금은 Coverr의 두 공급자(`coverr`, `coverr-audio`)만 갖는다. 공식 SVG(`white`는 어두운 화면용, `dark`는 밝은 화면용)를 저장소에 넣지 않고(문서는 결과 옆에 보이라고 줄 뿐 다시 배포를 허락하지 않는다) 데몬이 화면에 Coverr 결과가 있을 때만 `https://storage.googleapis.com/coverr-public/logos/logo-<white|dark>.svg`에서 읽는다(`coverr-brand.ts`: https, 그 호스트와 두 경로만, 키 없음, 리다이렉트 없음, 256 KiB, 응답이 `image/svg+xml`일 때만). 데몬 경로는 `GET /api/visual-search/brand/:source/:variant`, `GET /api/audio-search/brand/:source/:variant`이고 화면은 `shared/ui/BrandLogo.tsx`가 그린다. 이유는 `docs/decisions/2026-11.md`의 「Coverr 로고와 Coverr 음악 (#1270)」이다.

넣지 않은 검색 출처(#1257, #1258):

- Unsplash: API가 준 주소를 그대로 써야 해서 파일을 받아 두는 편집기와 맞지 않는다.
- Giphy: 결과를 캐시하거나 중계하지 못하게 한다. AI 작업실의 GIPHY 검색(#1864)은 이 검색과 다른 길이다.
- Tenor: 새 API 클라이언트를 받지 않는다.
- Flickr: 받은 자료를 24시간 안에 지워야 한다.
- Noun Project, Storyblocks: 유료다.
- Mixkit 영상: 라이선스를 확인하지 못해 사람이 직접 받는 곳으로만 둔다.

기록한 응답: `visual-search/fixtures/openverse-images-search.json`, `wikimedia-photo-search.json`, `wikimedia-video-search.json`은 2026-11-16 실제 응답에서 결과 몇 개만 남긴 것이다. `nasa-image-search.json`, `nasa-video-search.json`도 2026-11-16 실제 응답이고, 그림 하나의 촬영자 칸에는 시험용 © 표시를 넣었다. 사람의 이름과 프로필 주소, 그 사람 작품의 제목, 주소, 번호는 지어낸 값이다(#2611). `pexels-*.json`, `pixabay-*.json`, `coverr-video-search.json`은 키 없이 실제 응답을 받을 수 없어서 API 문서의 응답 모양으로 적은 것이다. 실제 Pexels, Pixabay, Coverr 응답은 사람이 키를 넣고 한 번 확인해야 한다.

## 로컬 음악과 효과음: Stable Audio 3 Medium (#1203)

`audio/stable-audio.ts`는 설치된 Python으로 `audio/python/stable_audio_job.py <요청.json> <결과.json>`을 직접 실행한다. 이 스크립트는 공식 MLX `scripts/sa3_mlx.py`의 CLI를 같은 프로세스에서 실행한다. MCP나 별도 서버를 시작하지 않는다. `music_generation`과 `sound_effect_generation`은 같은 Medium 모델을 쓰되 음악/효과음용 프롬프트 접두어를 구분한다. 접두어, 길이/시드 범위와 기본값, 단계 수, 필수 파일은 `audio/stable-audio-runtime.json` 하나에서 Python과 TypeScript가 함께 읽는다.

설치 폴더를 두 모델의 기존 `providers config`에 지정한다. 폴더는 공식 `optimized/mlx` 자체이거나, `.venv/bin/python`과 `vendor/stable-audio-3/optimized/mlx`를 가진 설치 루트다. 다른 환경의 Python은 `FISHCUT_STABLE_AUDIO_PYTHON`, 기본 폴더는 `FISHCUT_STABLE_AUDIO_HOME`으로 지정할 수 있다. 폴더를 하나도 지정하지 않으면 설치되지 않은 것으로 보고한다. 모델 선택 시 실제 절대 폴더와 Python 경로를 불변 모델에 저장하므로 앱 작업자는 현재 디렉터리나 새 셸의 환경변수에 의존하지 않는다. 파일 존재 확인은 실제 추론 성공과 구분한다.

```sh
./fishcut providers config stable-audio-3 --params '{"model_paths":{"stable-audio-3-medium-music":"/absolute/install-root","stable-audio-3-medium-sfx":"/absolute/install-root"}}'
./fishcut providers select stable-audio-3 --params '{"id":"stable-audio-3-medium-music","options":{"duration_seconds":30,"seed":42}}' --json
```

설정 API는 해당 공급자의 경로 목록을 교체하므로 기존 경로가 있으면 함께 보존한다. 선택이 반환한 모델 ID를 음악/효과음 생성 작업에 넣는다. 설치된 Python, 공식 CLI와 Medium DiT/SAME-L decoder/T5Gemma 가중치가 없으면 생성 전에 멈추며 설치나 다운로드는 하지 않는다. 스크립트는 오프라인 환경을 설정하고 공식 CLI의 lazy downloader를 프로세스 메모리 안에서 로컬 파일 검사로 대체한다. 원본 런타임 파일을 고치지 않는다. 취소는 공통 `LocalProvider`의 프로세스 그룹 종료를 사용한다.

출력은 공식 CLI가 쓰는 **44.1kHz, 16-bit PCM, stereo WAV**다. 기존 별도 도구의 24-bit 저장 규약을 쓰지 않는다. 임시 출력 경로가 `.bin`이어도 WAV 헤더와 요청한 길이, 프레임/채널/표본 수를 검사한 뒤 결과를 돌려준다. 실제 생성 길이, 시드, 단계 수, guidance 값과 공식 CLI 해시는 `generation_params`로 전달한다. 데몬은 다시 probe하여 실제 형식에 맞는 에셋 파일로 가져온다. 모델 적재나 생성 중에는 공식 CLI의 단계 로그를 진행률로 전달한다.

## rea-video 레퍼런스 공급자 (`reference/rea-video.ts`, #1220)

`reference/rea-video.ts`의 `rea-video` 공급자(모델 `rea-video-analysis`, 기본이 아님)는 설치된 `rea-video` CLI(github.com/JuneYaooo/rea-video, Apache-2.0)로 레퍼런스를 컷, 소리, 자막 OCR, 재현 계획으로 나눈다. 실행 파일은 `FISHCUT_REA_VIDEO_BIN`(절대 경로나 PATH의 이름), 없으면 PATH의 `rea-video`다. 몰래 설치하지 않는다.

- **`LocalProvider`다.** rea-video는 결과 파일 대신 폴더를 쓰므로 argv는 `/bin/sh -c`의 고정 한 줄이 rea-video를 위치 인자로 부르고(글자를 끼워 넣지 않는다) 그 폴더의 JSON(`breakdown.json`, `review_tasks.json`)을 결과 파일로 복사하는 것이다. 그래서 고정 ffmpeg(PATH 앞의 빌드 `bin`, rea-video는 ffmpeg를 이름으로 부른다), 프로세스 그룹 멈추기(SIGTERM 다음 SIGKILL), 실패 코드(`provider_failed`는 0이 아닌 종료, `no_result`, `bad_result`, `cancelled`)가 다른 로컬 공급자와 같다. 시간 제한은 분석 15분, 편집점 조사와 핵심 순간 찾기의 한 걸음 10분, 판독 5분, 구간 확대 2분이고 넘으면 그룹을 멈추고 `timeout`이다. 폴더가 아니라 표준 출력으로 답하는 명령(`survey`, `moments`, `tiles`)은 그 출력이 결과 파일이 된다. `available()`은 실행 파일을 찾기만 하고 돌리지 않는다. 실행 전 없으면 `tool_missing`이다.
- **0이 아닌 종료는 작업 실패다.** `breakdown.json`이 있어도 부분 성공으로 삼지 않고 분석 묶음을 바꾸지 않는다.
- **인자**: `decompose <영상> -o <작업 폴더> --lang en --ocr-lang <zh|ko> --no-vlm|--vlm [--no-asr]`. rea-video 보고서 언어는 zh, en뿐이라 늘 en이고, 한국어 레퍼런스는 한국어 자막 OCR(`ko`, rea-video가 처음 쓸 때 인식 모델을 받는다)이며 결과 `analysis.language.report_supported: false`로 그 사실을 알린다. 그 밖은 `zh`(중국어와 영어 OCR)다.
- **전체 분석**(단어장, `full_analysis`): ASR은 전사(`transcript`)도 고를 때만 켠다(로컬 SenseVoice, rea-video가 처음 쓸 때 약 160 MB 모델을 받는다). 그 줄은 `lines`가 되어 전사 노트로 남는다. VLM은 `RunContext.allowPaid`일 때만 `--vlm`이다: rea-video가 사람이 설정한 OpenAI 호환 엔드포인트(`REA_VLM_*`, `VIDEO_ANALYSIS_*`, `GEMINI3_*`)에 컷 프레임, 짧은 영상 구간과 화질을 낮춘 전체 영상을 소리와 함께 보내는 유료 호출이기 때문이다. 아니면 `--no-vlm`이고 그 환경변수를 빈 값으로 넘겨 rea-video의 `.env`나 prefs가 켜지 못하게 한다. 결과 `analysis.full_analysis`는 `{status: disabled|partial|complete, vlm: {status}}`(`paid_not_allowed`, rea-video의 `ok`, `partial`, `failed`, `not_configured`)이다.
- **extras `[asr,ocr]`가 필요하다.** `rea-video`는 기본 설치로는 자막 OCR(`--ocr-lang`)과 ASR(전체 분석의 전사)을 쓸 수 없다. `uv tool install "rea-video[asr,ocr]"`처럼 extras를 붙여 설치한다. extras가 없으면 OCR 자막과 말 줄이 비어 분석 기록의 `captions`와 `speech`가 빈다(2026-11-18 파일럿에서 확인한 빈틈).
- **분석 기록**(단어장): `analysis-record.ts`가 분석 묶음을 읽는다. 데몬 `GET /api/projects/:id/references/:ref/analysis-record`, CLI `reference record <id> [--json]`가 같은 함수를 부른다. 분석 묶음이 없으면 404 `not_analyzed`다. 뒤의 작업(BGM, 효과음, 리메이크 조립)은 이 함수를 부르고 rea-video의 JSON 모양을 직접 읽지 않는다.
- **효과음 후보 우선순위**: 레퍼런스에 rea-video 분석 묶음이 있고 종류가 붙은 효과음 사건이 있으면, 분석 작업(rea-video 모델)과 소리 분리 작업은 소리 크기만 재는 후보(`sfx.ts`) 대신 그 사건으로 효과음 후보 노트를 남긴다(파일럿: 박마다 걸린 후보 44개, rea-video가 종류를 붙인 `pop` 하나). 사건이 없거나 기본 모델이면 크기 기준 후보 그대로다.
- **전사 상태**: 줄이 비면 이유가 있다. `analysis.transcript.status`는 `not_requested`, `needs_full_analysis`, `complete`(줄 수), `unavailable`(rea-video가 말한 이유)다.
- **분석 묶음**(단어장): 요청의 `artifact_dir`(데몬이 정하는 `analysis/references/<id>/rea-video/`)를 rea-video 출력과 `fishcut-run.json`(공급자, rea-video 버전 = `breakdown.json`의 `tool.version`, 원본 sha256, 옵션)의 새 복사본으로 이름 바꾸기로 바꾼다. rea-video에는 `--version`이 없다(2026-11-15 확인, 인자 없음 오류로 끝난다).
- **결과**: `cuts_us`는 `shots[].start`(0과 끝 제외), `analysis`는 rea-video가 준 것만(`summary`, `shots`, `audio`, `remake` = `production_plan`, `packaging`)과 위 상태 칸이다. 공급자가 주지 않은 칸을 채우지 않는다.
- **편집점 조사**(단어장): `survey(dir, video, {redo?})`는 `rea-video survey <영상> -o <분석 묶음> --no-vlm`이다. 답할 질문이 있으면 `{status: "waiting", stage, open: [{task, images}]}`, 끝나면 `{status: "done", shots, cuts, keyframes}`다. **분석보다 먼저 끝내야 쓰인다**: `decompose`는 시작할 때 출력 폴더의 `survey/timeline.json`을 읽어 컷을 나눈다. 그래서 `analyze()`는 분석 묶음에 있던 조사를 새 출력 폴더로 옮긴 뒤 `decompose`를 부른다. 조사가 어느 파일의 것인지는 `fishcut-survey.json`(`source_sha256`)에 적는다. rea-video는 다시 시작할 때 `survey/`를 비우므로 그 밖에 둔다. 다른 파일의 조사는 옮기지 않고, 새로 부르면 처음부터 묻는다. `decompose`는 못 쓰는 조사를 말없이 지나치므로(파일 이름, 길이, 크기, fps가 다를 때) `fishcut-run.json`의 `survey`가 `used`, `unfinished`, `not_used`, `of_another_file`, `unusable`(링크, rea-video가 쓰지 않는 철자의 이름, 이름이 아닌 id, 읽지 못하는 JSON이 있어 옮기지 않음), `none` 가운데 무엇이었는지 남긴다.
- **핵심 순간 찾기**(단어장): `moments(dir, video, {redo?})`는 분석이 끝난 묶음에 `rea-video moments <분석 묶음> --no-vlm`을 부른다. 질문은 `find`, `pin_r1`..`pin_r3`, `explain` 순서로 하나씩 나오고, 다 답하면 `breakdown.json`의 `moments`와 짧은 클립, 보고서를 쓴다. 분석 묶음에는 영상의 파일 이름만 있고 rea-video는 실제 경로를 `~/.rea-video/sources.json`에서 찾는다. 옮긴 프로젝트에는 그 기록이 없으므로, 이 실행에만 쓰는 `REA_VIDEO_HOME`을 만들어 영상 경로를 적고 나머지(`prefs.json` 등)는 사람의 홈을 가리킨다. 사람의 `sources.json`은 바꾸지 않는다. 판독(`review`, `apply-review`)도 같은 홈을 쓴다. rea-video는 `breakdown.json`의 `source.path`가 경로이면 그 영상을 그대로 연다. `breakdown.json`이 적은 그림도 어디에 있든 열어 `storyboard.jpg` 같은 묶음 안의 그림에 그려 넣고, `id`는 쓰고 지울 파일 이름에 쓴다. 그래서 세 명령은 `source.path`가 파일 이름이거나 이 레퍼런스의 영상이고, 다른 값과 키가 묶음 밖의 있는 파일을 가리키지 않을 때만 부른다. 아니면 `bad_request`다. 화면에서 읽은 글(`text`, `texts`)은 rea-video가 열지 않으므로 보지 않는다. 옛 rea-video가 적은 절대 경로는 파일이 없으면 받는다.
- **구간 확대**(단어장): `closeUp(dir, video, {start_us, end_us, every_us, focus?, grid?})`는 `rea-video tiles`로 최대 24프레임을 한 줄이 그림 하나인 JPEG로 뽑아 분석 묶음의 `zoom/`에 둔다. `focus`는 확대할 부분(0..1의 x0, y0, x1, y1), `grid`는 위치를 읽을 눈금이다.
- **질문과 답**: `rea-questions.ts`는 위 두 단계와 판독의 질문 파일에서 지금 열린 과제, 보여 줄 글과 그림 경로, 답의 규칙을 낸다. 파일을 읽거나 쓰지 않는다. rea-video는 모르는 id나 선택지, 넘치는 글, 근거 없는 항목을 말없이 버리거나 자르므로, 그런 답은 받지 않고 자리(`answer.shots[0].label_probs`)와 이유를 돌려준다. 판독의 답은 컷과 항목마다 따로 검사해 맞는 부분만 합친다. 판독의 모든 키를 채운 예시(`reviewExampleText`)는 상한을 검사와 같은 정의에서 읽는다. 선택지는 질문 파일에서 읽고, 질문 파일이 문장으로만 적는 목록(제작 방식 11가지 등)만 모듈에 둔다.
- 위 세 명령과 판독은 `--vlm`을 넘기지 않고 VLM 환경변수도 빈 값이다. 질문에는 대화의 에이전트나 사람이 답한다.
- **판독**(단어장): `prepareReview(dir, video)`는 `rea-video review <dir>`, `applyReview(dir, video, reviewer)`는 `rea-video apply-review <dir> --by=<판독자>`다. 판독자는 제어 문자 없이 1..64자이고 `--by=` 한 값이라 `-`로 시작해도 옵션이 되지 않는다. `applyReview`는 다시 쓴 `breakdown.json`의 `summary`와 컷마다 남은 라벨(`labels`, 답과 다르면 `differs`)을 돌려준다. rea-video는 답을 자신의 측정과 합치므로 답한 라벨이 그대로 남는다는 보장은 없다.

## 폰트 식별 (`font/`)

단어장 "폰트 식별"(#1220). 프레임 한 장의 글자로 글꼴 후보를 얻는 능력이다. 결과만 돌려주고 문서를 바꾸지 않는다.

| 파일 | 하는 일 |
|---|---|
| `types.ts` | `FontRecognition.identify({model, image}, ctx)` -> `{candidates: [{name, license: free\|commercial\|unknown, url}]}`. `image`는 절대 경로의 PNG, JPEG(`checkFontImage`), 후보는 5개까지(`FONT_CANDIDATE_LIMIT`) |
| `whatfontis.ts` | `whatfontis` API 공급자(모델 `whatfontis-identify`, `default_for` 없음). `POST /api2/` 폼(`API_KEY`, `IMAGEBASE64=1`, `urlimagebase64`, `limit`, `mode`), 답은 `[{title, url, type}]`(API 2.2 문서, 2026-11-15). 키 `WHATFONTIS_API_KEY`(`api-keys.json`, 키체인). 하루 200회 무료이고 넘으면 유료라 `paid: true`이며 작업이 허락해야 부른다. `FISHCUT_API_BASE_WHATFONTIS`, `FISHCUT_API_FAKE_ONLY`를 따른다. 키를 확인하는 무료 주소가 없어 연결 확인은 `unsupported`다. 실제 서비스에는 아직 부르지 않았다(키 없음) |

프로젝트 밖의 레퍼런스 후보 검색 공급자는 [discovery 모듈](../discovery/README.md)의 `DiscoveryProvider`와 `DiscoveryRegistry`를 쓴다. 이 모듈의 공급자 모델/목소리 목록 탐색과 서로 다른 계약이다. 기본 YouTube 검색은 사용자 키 `YOUTUBE_DATA_API_KEY`(`api-keys.json`)로 YouTube Data API를 부르고, yt-dlp는 위 `reference_download`의 한 영상 내려받기에만 쓴다.
