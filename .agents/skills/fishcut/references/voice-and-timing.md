# 음성과 타이밍

나레이션은 영상 문서의 audio 에셋 하나(`<프로젝트>/media/speech/<조리법 해시 16자>.wav`)이고, 단어 시각은 대본 단어의 `start_us`, `end_us`다. 단어에 묶인 조각(제목 카드, 자막, 화면 자료)은 단어 시각을 따라 움직인다. 이 문서는 에이전트가 CLI로 음성을 만들고 고치는 순서다. 작업 매개변수의 정본은 `apps/server/README.md`의 "음성 작업", 공급자와 모델은 `packages/core/providers/README.md`다.

```sh
bun apps/cli/main.ts --project <폴더> speech synthesize --params '<JSON>' --wait --json
bun apps/cli/main.ts --project <폴더> speech align --params '{"segment_id": "<나레이션 조각>"}' --wait --json
bun apps/cli/main.ts --project <폴더> speech sample --params '{"voice": "<목소리>"}' --wait --json
```

`speech sample`은 시험 듣기다. 대본 한 줄을 그 목소리로 읽어 `result.sample`(데이터 폴더 `cache/speech-samples/`의 파일 이름)에 두고 문서와 기록은 바꾸지 않는다. 목소리를 고르기 전에 들어 보고, 그 목소리로 나레이션을 만들면 같은 줄은 캐시에서 온다. 이미 만든 나레이션을 다른 목소리로 다시 만들 때는 `speech synthesize`에 그 조각의 `segment_id`를 주고, 앞서 쓴 목소리는 에셋 출처의 `voice_history`에 남는다.

## 목차

1. 목소리 고르기
2. 나레이션 만들기
3. 단어 정렬과 청취
4. 다시 만들 때: 속도, 몇 줄, 목소리, 다른 판
5. 읽기와 읽기 사전
6. 화자별 목소리
7. 목소리 효과

## 1. 목소리 고르기

목소리(모델, 목소리, 발화 지시)는 아래 순서로 정한다. 앞의 것이 있으면 뒤의 것을 쓰지 않는다.

1. 작업 매개변수: `model`, `voice`, `voice_mode`, `instruct`, `rate`. `preset`(목소리 프리셋 id, 공용 또는 내 것)을 주면 그 프리셋의 모델, 목소리, 발화 지시, 속도로 시작하고 같이 준 칸이 그 칸만 바꾼다
2. 이 영상을 올릴 채널의 기본 목소리(단어장): 채널에 정해 둔 목소리 프리셋이 대본과 같은 언어면 그 모델, 목소리, 발화 지시, 속도로 읽는다(아래 「올릴 채널의 기본 목소리로 읽는다」)
3. 대본 스타일: `style`을 주면 `packages/core/templates/styles/<id>.json`의 `voice`(언어별 모델, 목소리, 속도, 화자, 효과)를 읽는다. 스타일은 값을 적거나 `preset`으로 목소리 프리셋 id를 가리킨다(아래). `preset`을 준 작업과 채널의 목소리로 읽는 작업에서는 그 프리셋이 스타일의 나레이션 목소리를 대신하고 스타일의 화자와 효과는 그대로다
4. 모델 목록(`packages/core/providers/models.json`)의 언어별 기본 모델과 그 `default_voice`

모델에 묶인 칸(목소리, 발화 지시, 속도)은 그 모델에만 맞는다. 매개변수로 프리셋, 채널, 스타일과 다른 모델을 고르면 그 모델의 기본 목소리부터 시작하고, 그것들의 목소리, 발화 지시, 속도는 따라오지 않는다.

### 올릴 채널의 기본 목소리로 읽는다

나레이션을 만들기 전에 이 영상을 올릴 채널을 정한다. 사용자는 채널마다 기본 목소리를 정해 두고, 데몬이 그 목소리로 읽는다(#2290). 사용자가 이미 고른 목소리와 속도이므로 다시 묻지 않고 `preset`을 따로 붙이지 않는다.

```sh
./fishcut --project <폴더> publish channel             # 정한 채널과 고를 채널들(채널 설명, 기본 목소리)
./fishcut --project <폴더> publish channel <채널>
./fishcut --project <폴더> speech voice --params '{"style": "<스타일>"}'    # 어느 목소리가 왜 읽는지. 만들지 않는다
./fishcut --project <폴더> speech synthesize --wait --json \
    --params '{"style": "<스타일>", "track_id": "trk_narration", "at_us": 0}'
```

- 채널은 사용자가 말한 것을 쓴다. 말하지 않았으면 채널 설명과 이 영상의 시청자를 보고 고르고, 가르지 못하면 묻는다([업로드 문구](upload-copy.md)의 채널 고르기). 언어만 보고 고르지 않는다. 앱이 먼저 보이는 지난번 채널은 고른 것이 아니다.
- 채널을 고르지 않으면 채널의 목소리로 읽지 않는다. 결과의 `voice_note`가 채널의 목소리로 읽지 않은 까닭을 알린다. 사용자의 목소리를 기대한 영상이 공용 목소리로 나오지 않게 만들기 전에 `speech voice`로 본다.
- 사용자가 이 영상의 목소리를 말했으면 `preset`이나 `model`과 `voice`로 그 목소리를 준다. 채널의 기본 목소리보다 먼저다.
- 채널에 기본 목소리가 없거나 대본과 언어가 다르면 스타일의 목소리로 읽는다. 그 언어의 내 목소리 프리셋(`./fishcut voice-presets list`의 `mine`)이 있으면 그 채널의 기본으로 정할지, 이 영상에만 쓸지 묻는다. 기본 목소리는 그 채널의 다음 영상 모두에 걸리므로 사용자가 정하라고 했을 때만 `./fishcut publish defaults <채널> --params '{"voice_preset": "<프리셋 id>"}'`를 부른다.
- 채널의 기본 목소리가 API 모델이면 `"confirm_paid": true` 없이는 `paid_confirmation_required`로 멈춘다. 이 나레이션의 비용을 사용자가 승인한 뒤에만 준다. 앱의 대화에서는 확인 카드가 묻는다.
- 채널에 정해 둔 프리셋이나 그 모델이 이 컴퓨터에 없으면 다른 목소리로 대신하지 않고 채널의 이름을 밝히며 멈춘다. 사용자에게 알리고 채널의 목소리를 다시 정하거나 이 영상의 목소리를 고른다.
- 화자가 있는 스타일(`voice.speakers`, 예: `hey-claude`)의 화자는 자기 목소리로 읽는다. 채널의 목소리는 화자가 없는 줄만 읽고 속도는 스타일의 것을 쓴다. 이런 스타일에 `preset`을 주지 않는다. 프리셋의 속도가 대사의 속도를 바꾼다.
- 이미 만든 나레이션은 채널이나 채널의 목소리를 바꿔도 그대로다. 다시 만들면 그때의 순서를 다시 따른다. 이 영상에만 고른 목소리로 만든 나레이션(에셋 출처의 `voice_from`이 `video`)을 다시 만들 때는 같은 `preset`이나 `voice`를 다시 준다. `voice_from`이 없는 옛 나레이션은 출처의 목소리가 채널 없이 물은 답(`speech voice --params '{"style": "<스타일>", "channel": ""}'`)과 다르면 똑같이 한다. `segment_id`는 앞서 쓴 목소리를 물려주지 않는다.
- 스킬과 스타일에 개인 목소리의 이름을 적지 않는다. 누구의 목소리인지는 채널이 정한다.

### 목소리 프리셋

목소리 프리셋(단어장)은 언어와 모델마다 속도, 목소리, 발화 지시를 한 곳에 저장한 묶음이다. 공용 프리셋의 정본은 `packages/core/providers/speech/voice-presets.json` 하나이고, 값과 근거(`source`)는 그 파일을 본다. 이 문서는 값을 복사하지 않는다. 공용 프리셋은 저장소의 결정으로만 바꾼다(#1722). 한 사람의 목소리(개인 복제 음성)는 공용 프리셋에 넣지 않고 이 기기의 내 목소리 프리셋(`./fishcut voice-presets save my.<이름> --params '{...}'`, 화면의 음성 설정)에 둔다. 쓰는 법은 `speech synthesize --params '{"preset": "<id>"}'`다.

대본 스타일은 `voice.preset`, `voice.by_language.<언어>.preset`, 화자의 `preset`으로 프리셋을 가리키고, 같이 적은 칸(예: `rate`)이 프리셋의 그 칸을 바꾼다. 풀린 값은 프리셋을 적지 않고 칸을 그대로 적었을 때와 같다(`packages/core/templates/voice-resolution.test.ts`가 지킨다). 복제 음성은 스타일에 적지 않는다.

속도(`rate`)는 아래 순서로 정한다.

1. 작업 매개변수 `rate`
2. 작업이 프리셋, 채널의 기본 목소리, 스타일 가운데 읽는 것의 모델을 그대로 쓰면 그것의 `rate`(화자가 있는 스타일에서 채널의 목소리는 스타일의 `rate`)
3. 모델을 매개변수로 바꾸었거나 프리셋과 스타일이 속도를 안 적었으면 `voice-presets.json`에서 그 모델과 언어의 공용 프리셋 속도(모델과 언어마다 하나뿐이다)
4. 그 모델의 공용 프리셋도 없으면 `packages/core/providers/speech/rules.json`의 언어별 `estimate_rate`

`estimate_rate`는 나레이션이 생기기 전에 계획이 대본을 펼치는 추정값이고, 나레이션을 만드는 속도의 정본이 아니다. 언어마다 음절을 세는 방식이 달라서 언어끼리 견주지 않는다.

| 언어 | 공용 프리셋 | 비고 |
|---|---|---|
| 한국어 | `ko-supertonic-m1`(Supertonic 3 `M1`, 로컬 CPU) | 무료 제품 기본값. 채널에 정한 기본 목소리가 없을 때 읽는다 |
| 영어 | `en-ryan-narrator`(Qwen3-TTS CustomVoice `ryan`, mlx) | 승인한 발화 지시를 함께 쓴다. 영어에는 개인 복제 음성을 쓰지 않는다 |

속도 값과 그 근거(결정의 날짜)는 프리셋 파일의 `rate`와 `source`가 말한다. 위 표에 속도를 다시 적지 않는다.

- 고를 수 있는 목소리는 데몬의 `GET /api/models`(화면의 음성 설정)와 `models.json`의 `voices`다. Supertonic은 `M1`~`M5`, `F1`~`F5`, Qwen3-TTS CustomVoice 프리셋은 `sohee`, `ryan`, `aiden`, `vivian`, `serena`, `uncle_fu`, `dylan`, `eric`, `ono_anna`다(특징은 `models.json`의 `label`, 출처는 Qwen 공식 모델 카드). 복제 음성(`qwen3-tts-base-1.7b`, `voice_mode: "clone"`)은 이 기기의 `~/.local/share/tts/voices/<이름>/`에 등록한 것만 쓴다.
- 요청한 목소리가 없으면 다른 목소리로 대신하지 않는다. 모델에 없는 프리셋 이름은 시작할 때 `bad_params`(그 모델의 목소리 목록을 적는다)로, 이 기기에 없는 모델은 시작할 때 `model_missing`으로 거절되고 `next`에 받는 명령이 온다. 모델은 `./fishcut models download <모델 id> --wait`나 화면의 `모델 받기`로 준비하며 합성 중에는 내려받지 않는다. 크기가 수백 MB에서 수 GB이므로 받기 전에 사람에게 알린다. 단어 시각 모델만 첫 `speech align`이 스스로 받는다(처음 한 번 몇 분).
- Supertonic 3은 Hugging Face 캐시(`$HF_HUB_CACHE`, `$HF_HOME/hub`, `~/.cache/huggingface/hub`)에 고정 리비전 `Supertone/supertonic-3@3cadd1ee6394adea1bd021217a0e650ede09a323`의 스냅숏(`onnx/`, `voice_styles/`)이 있어야 돈다. 가중치는 OpenRAIL-M이라 생성한 음성은 AI 생성이라고 알린다(`upload-copy.md`의 AI 음성 고지). 실행 코드는 Supertone의 MIT 코드다(`THIRD_PARTY_NOTICES.md`).
- 대본 스타일도 `preset`도 `rate`도 없으면 속도는 위 순서 3, 4번이다. 스타일로 만드는 영상은 `style`을 주거나 스타일의 `rate`를 그대로 준다.
- 이 기기에 복제 음성이 등록되어 있어도 저절로 쓰이지 않는다. 내 목소리 프리셋으로 저장해 채널의 기본 목소리로 정하거나, 이 영상에만 쓸 때는 `preset`으로 주거나 등록한 이름을 직접 적는다(`"model": "qwen3-tts-base-1.7b", "voice": "<등록한 이름>"`).
- 레퍼런스의 속도에 맞출 때는 양쪽을 같은 방식으로 잰 값끼리 비교한다. 레퍼런스 `stats.json`의 `syllables_per_sec`는 한글 음절 수를 첫 전사 줄 시작부터 마지막 줄 끝까지의 시간(줄 사이 쉼 포함, 앞뒤 무음 제외)으로 나눈 값이다(`packages/core/providers/reference/python/analyze_ref.py`). 내 영상도 `총 음절 / 첫 줄 시작부터 마지막 줄 끝까지의 시간`으로 재야 한다.
    - 줄마다 맞추는 `rate`는 쉼이 빠진 값이라 이 전체 값보다 높아야 한다. 전체 값 = `총 음절 / (총 음절 / 줄 속도 + 줄 사이 쉼의 합)`이고, 줄 속도 = `총 음절 / (목표 전체 시간 - 쉼의 합)`이다. 쉼은 줄 사이 0.15초, 숫자 카드 앞 0.4초를 쓴다.
    - 레퍼런스의 전체 값을 줄 속도로 그대로 쓰지 않는다. 내레이션 줄 속도의 기본은 스타일이 가리키는 목소리 프리셋의 `rate`(`packages/core/providers/speech/voice-presets.json`)이고, 스타일이 `voice.rate`나 `voice.by_language.<언어>.rate`를 적었으면 그 값이 프리셋을 바꾼다(`packages/core/templates/styles/<id>.json`). 대사 중심 꽁트(`hey-claude`)의 낮은 속도는 내레이션에 쓰지 않는다.
- 목소리나 속도를 바꾸는 것은 사람이 듣고 정한다. 그 언어와 모델의 목소리 프리셋(공용이나 내 것)이 있으면 그대로 쓰고 청취 승인을 반복하지 않는다. 프리셋이 없거나 사람이 바꾸자고 하면 아래 순서로 정한다.

### 목소리와 속도를 처음 정하거나 바꿀 때

전체 나레이션을 만들기 전에 한다. 이미 만들었으면 전체를 다시 만들기 전에 한다. 전체를 다시 만들면 4절의 일이 통째로 따라온다.

1. 대본에서 길이가 보통인 줄 하나를 골라 시험 듣기(`speech sample`)로 후보 두세 개를 만든다(`line_ids`, `model`, `voice`, `rate`). 속도만 견줄 때는 목소리를 하나로 두고 `rate`만 바꾼다. API 모델은 유료 비용 승인을 받은 뒤 `"confirm_paid": true`를 준다.
2. 후보에 번호를 붙이고 그 번호 순서로 들려준다. 사람은 번호로 답하므로 보여 준 목록과 재생 순서가 다르면 다른 목소리가 뽑힌다. 빠르다, 느리다 같은 느낌만 들었으면 값이 정해진 것이 아니니 후보를 들려주고 고르게 한다.
3. 고른 값을 내 목소리 프리셋으로 저장한다.

    ```sh
    ./fishcut voice-presets save my.<이름> --params '{"language": "<언어>", "model": "<모델>", "voice": "<목소리>", "rate": <속도>}'
    ```

4. 앞으로도 그 채널에서 쓸 목소리면 사용자에게 확인하고 채널의 기본 목소리로 정한다(`publish defaults <채널> --params '{"voice_preset": "my.<이름>"}'`). 다음 영상부터는 아무것도 붙이지 않아도 그 목소리로 읽는다. 이 영상에만 쓰면 `preset`으로 준다(`speech synthesize --params '{"preset": "my.<이름>", ...}'`).

내 목소리 프리셋에는 API 모델의 목소리도 저장된다. 그 프리셋은 `speech synthesize`에 id만 적어도 유료 호출이 나간다(시험 듣기와, 채널의 기본 목소리로 읽는 나레이션은 `confirm_paid: true`가 따로 있어야 한다). 유료 비용 승인을 받은 작업에서만 쓴다.

## 2. 나레이션 만들기

```sh
bun apps/cli/main.ts --project <폴더> speech synthesize --wait --json \
    --params '{"style": "dev-demo", "track_id": "trk_narration", "at_us": 0}'
```

- 한국어 대본에 읽기가 없는 로마자 낱말(이름, 약어)이 남아 있으면 시작 전에 `reading_missing`으로 멈춘다. 5절의 절차로 이 영상의 읽기를 먼저 적는다.
- 대본 줄마다 원본 클립 하나를 만들고, 앞뒤 무음을 다듬어(#43) 60ms 간격으로 이은 뒤 목표 속도(`rate`)에 맞게 배속한다. 클립은 (공급자, 모델, 목소리, 언어, 읽기 사전을 거친 글, 다른 판 값)의 sha256으로 `<data>/cache/speech/`에 두므로 바뀌지 않은 줄은 다시 합성하지 않는다.
- 결과의 `rate`(실측 음절/초)가 목표와 맞는지, `lines`의 줄 구간과 `synthesized`(이번에 합성한 줄 수)를 본다. 에셋 출처(`provenance.params`)에 모델, 목소리, 속도, 대본 스타일, 화자, 효과, 읽은 줄의 글이 남는다.
- 시작하면 자리 표시 에셋이 들어가고(기록 한 칸), 끝나면 완성 에셋으로 바뀐다. 같은 자리에 다시 만들려면 `segment_id`를 준다(사람이 고친 음량, 다듬기는 남는다).
- 목소리를 바꿔 다시 만들면 단어 시각은 옛 나레이션의 것이다. 3절의 `speech align`을 다시 부른다.

### 모델이 직접 빠르게 읽는 범위

- 무료 Supertonic(`M1`)은 요청한 `rate`에서 모델 속도(`speed`)를 줄마다 정해 원합성부터 빠르게 읽고, 남은 차이만 속도 맞춤(`atempo`)으로 맞춘다. 속도는 모델의 길이 예측값으로 구하고 1.0~1.4로 제한한다(1.6에서는 끝 음절이 빠졌다). 목표가 모델의 기본 속도보다 느리면 1.0이다. 범위와 근거의 정본은 `packages/core/providers/speech/python/supertonic_job.py`의 `NATIVE_SPEED_RANGE`다(#1075).
- 이 모델은 클립 캐시 키에 `rate`가 들어간다. `rate`만 바꾸면 그 줄을 다시 읽고, `from: "fit"`은 같은 `rate`로 만든 클립만 쓴다(없으면 `cache_miss`). 끝 음절이 빠진 듯하면 `rate`를 낮춰 다시 만든다.
- 복제 음성과 로컬 프리셋(Qwen3-TTS, mlx-audio 0.4.8)은 `--speed`, `--duration-multiplier`, `--ddpm-steps`를 읽지 않는다. `tts.py`의 `gen_one`에 주면 경고만 나오고 길이는 그대로다. 이 목소리의 속도는 `rate`와 속도 맞춤으로만 맞춘다.

## 3. 단어 정렬과 청취

```sh
bun apps/cli/main.ts --project <폴더> speech align --params '{"segment_id": "<나레이션 조각>"}' --wait --json
```

- 정렬 모델은 언어로 고른다(`models.json`의 `whisper-large-v3-turbo`: Whisper large-v3-turbo 전사, 한국어만 `kresnik/wav2vec2-large-xlsr-korean` 단어 정렬, `chunk_size` 15). 들린 단어를 대본 단어에 글자 단위로 대응하고, 단어 시각을 타임라인 시각으로 바꿔 `script.set_word_times` 한 칸으로 넣는다. 실행 취소 한 번이 단어 시각과 묶인 조각 이동을 같이 되돌린다.
- 대본 단어와 들린 단어는 둘 다 5절의 읽기를 거쳐 비교한다. 그래서 대본의 `API`(이 영상의 읽기 `에이피아이`)와 들린 `에이피아이`, 대본의 `3만원`과 들린 `삼만원`이 같은 단어로 맞는다. 정렬은 나레이션을 만들 때 쓴 읽기(에셋 출처의 `readings`)로 맞춘다.
- 결과의 `flags`가 들어 볼 곳이다: `unmatched`(대응 없는 단어, 이웃 사이에 둔다), `long_pause_in_word`(한 단어 안의 300ms 이상 쉼, #829), `start_moved_*`(무음 안에서 시작한 단어를 옮김, #748). `matched_ratio`가 `rules.json`의 최소 비율보다 낮으면 정렬이 실패한다.
- 전사 비교는 정답 판정이 아니라 청취할 곳을 찾는 진단이다. 고유명사, 숫자의 실제 읽기, 끝말, 억양은 사람이 듣고 정한다. 측정과 전사로만 확인한 것은 보고에 그렇게 적는다.
    - 숫자가 든 줄은 그 줄 구간(`lines`)을 듣고 읽기 사전을 거친 읽는 말과 대조한다. 전사의 한글/숫자 표기만으로 고유어와 한자어, 자릿수를 판정하지 않고, 전사 표기에 맞추려고 이미 맞는 음성을 다시 만들지 않는다. Apple STT는 이십만을 2000, 이천을 200으로 적기도 하고, Whisper의 높은 확률도 독립 정답이 아니다.
- `style check`의 `timing_measured`가 경고면 다시 합성한 뒤 정렬을 안 부른 것이다.

## 4. 다시 만들 때

| 바꾼 것 | 하는 일 |
|---|---|
| 속도(`rate`)만 | (Supertonic은 `rate`가 캐시 키에 들어가 다시 합성한다.) 그 밖의 모델은 `from: "fit"`으로 캐시의 원본 클립에서 속도 맞춤부터 다시 한다. 합성하지 않는다. 캐시에 없는 줄이 있으면 `cache_miss`로 멈춘다(#827). 그다음 정렬 |
| 이 영상의 읽기(이름의 한국어 표기) | `readings set` 뒤 같은 `speech synthesize`. 읽는 글이 바뀐 줄만 합성하고 나머지는 캐시를 쓴다. 그다음 정렬 |
| 몇 줄의 글 | 같은 `speech synthesize`. 글이 바뀐 줄만 합성하고 나머지는 캐시를 쓴다. 줄 하나라도 길이가 바뀌면 전체 배속이 달라지므로 정렬을 다시 한다 |
| 목소리, 모델, 발화 지시 | 모든 줄의 캐시 키가 바뀌어 전체를 합성한다 |
| 효과만 | 원본 클립은 그대로이고 이어 붙인 결과에만 효과를 다시 건다(합성 없음) |

```sh
bun apps/cli/main.ts --project <폴더> speech synthesize --wait --json \
    --params '{"style": "dev-demo", "rate": 9, "from": "fit", "segment_id": "<나레이션 조각>"}'
```

`segment_id`는 그 조각의 나레이션을 제자리에서 다시 만든다는 뜻이다. 빠뜨리면 `narration_exists`로 거절되고, 답의 `next_command`가 그 id를 넣은 명령이다. 멈추거나 실패한 나레이션도 자리가 남아 있어 같은 명령으로 다시 만든다. 앞 작업이 아직 돌고 있지 않은지 `jobs`로 먼저 본다.

### 다시 만든 뒤 확인할 것

나레이션의 길이와 단어 시각이 바뀌면 그 위에 놓인 것을 다시 본다.

- 단어 시각은 옛 나레이션의 것이므로 `speech align`을 다시 부른다(3절). 단어에 묶인 조각(자막, 제목 카드, 화면 자료)은 새 시각을 따라 움직인다.
- 제목 카드를 첫 프레임부터 보이려고 카드 조각의 시작 닻에 음수 `offset_us`를 준 영상은 정렬이 `word times rejected: ... overlap`으로 거절될 수 있다(#2289). 카드 조각들의 시작 `offset_us`를 0으로 되돌리고 `speech align`을 부른 뒤, 정렬한 첫 단어의 시작만큼 다시 당긴다. 거절되지 않았어도 첫 단어가 전보다 늦어지면 카드가 늦게 나오므로 0초 프레임에 카드가 있는지 본다.
- 컷, 제목 카드, 효과음이 묶인 단어의 시작이 무음에 놓이지 않았는지 나레이션의 소리 크기로 확인한다. 정렬은 단어를 앞 쉼에 놓을 때가 있고, 그러면 화면이 말보다 먼저 바뀐다. 실제 소리가 시작하는 시각과 다르면 그 단어만 `script.set_word_times`로 고친다.
- `subtitles.build`를 `lines` 없이 다시 부르면 자막 트랙의 조각을 모두 지우고 다시 나눈다. 손으로 나누거나 고친 덩어리가 없어지므로 부른 뒤 그 덩어리를 다시 고치고, 제목 카드 바로 뒤의 첫 덩어리가 너무 짧게 스치지 않는지 본다. 줄을 새로 넣거나 한 줄만 고쳤으면 `lines`에 그 줄 id를 주어 그 줄의 덩어리만 다시 만든다. 다른 줄의 덩어리(손으로 고친 것 포함)는 그대로 남는다.
- 영상과 오디오 조각(시간 있는 종류)은 단어를 따라 옮겨지기만 하고 길이는 그대로다(`packages/core/commands/README.md`의 `script.set_word_times`). 예외는 화면 트랙에서 시작이 단어에 묶인 영상 조각이다. 뒤따르는 조각과 겹치면 그 조각의 시작까지 줄고, 전에 닿아 있었다면 에셋이 허락하는 만큼 다시 늘어난다("영상 조각의 맞춤"). 나레이션의 길이가 바뀌었으면 마지막 화면 조각과 BGM의 끝을 `segment.trim`으로 새 끝에 맞춘다.
- 초안 승인은 문서에 묶여 있어 이 편집으로 깨진다. 시각 검증의 증거는 파일에 묶여 있어 문서가 바뀌어도 `done`으로 남는다. 새 문서의 프레임으로 다시 확인해 증거를 새로 남기고 초안 승인을 다시 받는다(`packages/core/project/README.md`의 「제작 단계」).

### 같은 문장이 같은 결과로 다시 나올 때

같은 입력은 같은 클립이다(캐시이고, Supertonic은 고정 시드로 결정적이다). 한 줄의 읽기가 이상해서 다른 판을 듣고 싶으면 `sampling`을 바꾼다. 값이 클립 캐시 키에 들어가서 새 판이 만들어지고, 이전 판은 캐시에 남는다.

| 모델 | 다른 판 |
|---|---|
| Qwen3-TTS(`qwen3-tts-*`) | `"sampling": {"temperature": 0.8}`처럼 온도를 바꾼다(mlx-audio의 `--temperature`, #829) |
| Supertonic 3 | `"sampling": {"seed": 1}`처럼 시드를 바꾼다 |

- 공급자는 자기에게 없는 값을 거절한다(`bad_sampling`).
- 다른 판으로 고칠 수 없는 읽기는 글을 바꾸거나 5절의 이 영상의 읽기로 정한다(모든 영상에 쓸 읽기는 내 읽기 사전).
- 판끼리 비교는 각 나레이션의 줄 구간(`lines`)으로 같은 줄을 잘라 듣는다. 고른 판의 값을 다시 주면 캐시에서 그 판이 돌아온다.

## 5. 읽기와 읽기 사전

읽는 글(음성 모델에 보내는 글)은 합성할 때마다 대본 줄의 글(자막 글)에 읽기를 적용해 만든다. 대본은 원문 그대로 둔다. 읽기는 세 층이고 위 층이 아래 층을 이긴다: 이 영상의 읽기(문서의 `script.readings`, `readings set`) > 내 읽기 사전(`readings set --user`) > 저장소의 읽기 사전 `packages/core/providers/speech/readings.json`. 합성 글(모든 공급자)과 정렬의 양쪽 대응이 같은 읽기를 쓴다.

### 이름은 영상마다 정하고, 대문자 약어는 규칙이 읽는다

회사, 인물, 매체, AI 모델의 이름은 저장소 사전에 없다(2026-12-10 사용자 결정: 대본은 원문을 그대로 쓰고 음성 모델에는 따로 한국어를 준다). 알파벳을 하나씩 읽는 대문자 약어(AI, GPU, HTML, API)는 같은 날 정한 대로, 이름마다 적지 않고 코드 규칙이 읽는다. 합성하기 전에 이름은 이 순서로 한다. 절차의 정본은 `reading-dictionary.md`의 「이름과 약어」다.

```sh
./fishcut --project <폴더> readings check          # 규칙도 읽기도 읽지 않은 로마자 낱말과 그 줄. 있으면 종료 코드 2
./fishcut --project <폴더> readings set "Strategy" "스트래티지"   # 웹에서 찾은 공식 한국어 표기, 이 영상만
./fishcut --project <폴더> readings                # 줄마다 읽는 글과 읽기의 출처를 확인
```

- 한국어 줄에 규칙도 읽기도 읽지 않은 로마자 낱말이 남으면 `speech synthesize`는 아무것도 바꾸지 않고 422 `reading_missing`으로 멈춘다. 오류가 낱말과 줄(`details.words`), 다음 명령(`readings`)을 알린다. `from: "fit"`도 같다. 영어 줄은 점검하지 않는다.
- 숫자, 단위(KB, MB, GB, TB, PB 포함), 주소, 대문자 약어는 규칙이 읽으므로 낱말이 아니다. `4K`, `3D`, `GPT-5`, `NVIDIA`, `SaaS`처럼 숫자나 소문자가 섞였거나 대문자 6자 이상이거나 낱말로 읽는 약어(`RAG`, `NASA`)는 규칙이 읽지 않아 읽기가 필요하다(`4K`는 쓴 그대로 하나로 적는다). 범위는 `reading-dictionary.md`의 「약어 읽기 규칙의 범위」다.
- 그대로 읽혀도 되는 낱말은 같은 글자를 읽기로 적어 정한다(`readings set iPhone iPhone`). 읽기가 하나라도 덮은 낱말은 멈추게 하지 않는다. 우회 매개변수는 없다.
- `speech sample`(시험 듣기)은 점검하지 않는다. 목소리를 고르는 들어 보기라서, 읽기를 적기 전에도 한 줄을 들을 수 있다.
- 읽기는 문서에 적혀 대본 승인과 상관없이 바뀌고, 실행 취소 한 칸이다. 읽기를 바꾸면 읽는 글이 바뀐 줄만 다시 합성하고 에셋 출처의 `readings`에 그 읽기가 남는다.

### 저장소의 읽기 사전

`readings.json`이 정본이다.

- `entries`: 쓴 말 -> 읽는 말. 웹에서 찾을 수 없는, 듣고 확인한 모델 습관(`Cua` -> `Kua`, 영어)만 둔다. `status: "ok"`(들어서 확인함)만 쓰고 `avoid`(끊기는 것으로 확인됨)는 기록으로 남긴다. 대소문자를 가리지 않고, 쓴 말의 공백은 공백 여럿과 맞는다. 영문, 숫자로 끝나는 말은 앞뒤에 다른 영문, 숫자가 붙어 있으면 바꾸지 않는다. 그래서 `Strategy를`은 `Strategy` 읽기가 덮고 `Strategys`는 덮지 않는다. 긴 말부터 바꾼다(`Claude Code`가 `Claude`보다 먼저). 이름의 한국어 표기는 여기에 더하지 않는다.
- `links`: 주소(`https://`, `www.`)를 읽는 말. 한국어는 `링크`.
- `numbers`: 단위 앞의 숫자 읽기. 기본은 한자어이고(`3만원` -> `삼만원`, `4주` -> `사 주`) `native_counters`의 단위 앞 1부터 20까지는 고유어다(`3개` -> `세 개`). 단위가 없는 숫자는 그대로 둔다. 단위 목록과 소수점, 배수, 시각, 저장 용량, 범위(`native_ranges`)의 기준은 `reading-dictionary.md`의 표다.
- `acronyms`: 대문자 2~5자 약어를 알파벳 이름으로 이어 읽는 규칙(`AI가` -> `에이아이가`). 읽는 것과 읽지 않는 것은 `reading-dictionary.md`의 「약어 읽기 규칙의 범위」다. 이름이나 읽기가 먼저 적용되고(읽기가 이긴다), 규칙은 숫자 읽기 뒤에 돌아 `3 GB`의 `GB`는 단위로 읽힌다. 이전 사전의 HTML, API, MCP, PDF, CTA, TTS, STT, AI, OS 항목과 읽는 글이 같다(시험이 비교한다).
- `latin_checked_languages`: 읽기 없는 로마자 낱말을 막는 언어(지금은 `ko`).
- 예: 영상의 읽기가 `Claude Code` -> `클로드 코드`, `Codex` -> `코덱스`일 때 `Claude Code와 Codex API 3만원`은 `클로드 코드와 코덱스 에이피아이 삼만원`이다(`API`는 규칙이 읽는다, 시험 `speech.test.ts`와 `supertonic.test.ts`). 같은 문장을 읽기 없이 부르면 `API`와 `3만원`만 읽히고 `Claude Code`와 `Codex`가 읽기 없는 영문이라 합성이 멈춘다.

### 이전 사전에 기대던 영상

2026-12-10 전에 만든 영상은 이름의 한국어를 저장소 사전에서 받았다. 나레이션 에셋은 그대로 재생된다. 같은 영상을 `speech synthesize`로 다시 만들면 그 이름이 `reading_missing`으로 걸린다. 대문자 약어 가운데 HTML, API, MCP, PDF, CTA, TTS, STT, AI, OS는 규칙이 이전 항목과 같은 글자로 읽으므로 걸리지 않고 클립 캐시 키와 조리법도 그대로다. RAG와 NIPA는 규칙이 읽지 않아 걸린다(`reading-dictionary.md`의 「사람이 고른 읽기」 표대로 적는다).

- 이전과 같은 한국어를 이 영상의 읽기로 적으면(`Claude Code` -> `클로드 코드`) 읽는 글이 이전과 같아 클립 캐시 키도 같다. 합성은 하지 않고(`synthesized: 0`) 캐시에서 이어 붙인다. 읽기를 적은 영상은 조리법이 달라져 나레이션 파일 이름(`media/speech/<조리법 해시 16자>.wav`)이 새로 정해진다.
- 다른 표기를 고르면 그 낱말이 든 줄만 다시 합성된다.
- `speech align`만 다시 부르면 에셋 출처에 이름의 읽기가 없어, 대본의 `Claude`와 들린 `클로드`가 맞지 않아 `matched_ratio`가 떨어질 수 있다(`only N% of the script characters were heard`). 위처럼 읽기를 적고 `segment_id`를 줘 `speech synthesize`를 다시 부른 뒤 정렬한다.

## 6. 화자별 목소리

대본 줄은 `speaker`(소문자, 숫자, `-`)를 가질 수 있다(`script.set`, `script.insert_line`). 줄의 화자가 목소리를 고른다.

```sh
bun apps/cli/main.ts --project <폴더> apply '{"type": "script.set", "params": {"lines": [
  {"id": "l1", "text": "이거 왜 안 돼?", "speaker": "aiden"},
  {"id": "l2", "text": "그건 안 됩니다.", "speaker": "clawd"}]}}'
bun apps/cli/main.ts --project <폴더> speech synthesize --wait --json --params '{"style": "dev-demo",
  "speakers": {"aiden": {"model": "qwen3-tts-customvoice-1.7b", "voice": "aiden", "instruct": "Natural conversational young man"},
               "clawd": {"model": "supertonic-3", "voice": "M1"}}}'
```

- 화자의 목소리는 대본 스타일의 `voice.speakers`(화자 id마다 `model`, `voice`, `voice_mode`, `instruct` 대신 목소리 프리셋 `preset`, 선택 `by_language`, `caption_color`)에서 오고, 작업의 `speakers`가 같은 id를 통째로 바꾼다(작업의 화자도 `preset`을 줄 수 있고, 같이 준 칸이 프리셋의 그 칸을 바꾼다). `by_language`의 항목은 그 언어에서 화자의 목소리를 통째로 바꾼다(예: hey-claude의 Claude는 영어 Qwen `ryan`, 한국어 Supertonic `M1`).
- 목소리가 없는 화자와 화자가 없는 줄은 나레이션 목소리로 읽는다. 결과의 `lines[].voice`, `lines[].speaker`로 어느 목소리가 읽었는지 확인한다.
- 속도는 나레이션 하나에 하나다(`rate`). 대사는 내레이션보다 느리게 읽힌다(hey-claude 한국어 대사 5.4 음절/초). 아주 짧은 대사도 0.65초 이상으로 한다(#950, 검사하는 코드는 없다).
- 여러 모델을 섞으면 공급자마다 한 번씩 부른다. 화자 사이 음량 차이는 들어 보고 조각 음량으로 맞춘다.

## 7. 목소리 효과

`fx`(또는 대본 스타일의 `voice.fx`)가 이어 붙인 나레이션에 효과를 건다. 프리셋은 `packages/core/providers/speech/voice-fx.json`(`radio` 무전기, `megaphone` 확성기, `room` 작은 방 울림)이고 `+`로 쌓는다.

```json
{"fx": {"preset": "radio"}}
{"fx": {"lines": {"l07": "megaphone+room"}}}
{"fx": {"preset": "radio", "lines": {"l09": "none"}}}
```

- 줄은 앞 쉼의 가운데부터 뒤 쉼의 가운데까지를 갖고, 효과가 바뀌는 곳은 쉼 안의 짧은 교차 페이드다. 효과를 건 구간은 마른 소리와 같은 음량으로 맞춘다. 원본 클립과 캐시는 바뀌지 않는다.
- 없는 프리셋이나 대본에 없는 줄 id는 시작할 때 `bad_params`로 멈춘다. 결과 출처의 `fx_report`에 구간과 이득(dB)이 남는다.
- 단어 정렬은 효과를 건 소리로 한다. 확성기처럼 거친 효과에서 `flags`가 늘면 들어 보고 판단한다.
