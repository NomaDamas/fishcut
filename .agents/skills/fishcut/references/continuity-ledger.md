# 연속성 원장

인물과 물건이 여러 컷에 걸쳐 나오는 영상(콩트, 대화극, 같은 방이 이어지는 장면)에서 컷마다 이어지는 세계 상태를 적는 JSON 파일과 그 검사다. 이 문서가 원장의 형식과 규칙의 정본이다. 언제 쓰는지는 [시각 자료 수집](asset-discovery.md)의 장면 설계, 3D 키트 장면과 대조하는 법은 [3D 무대 에셋](../../../../packages/core/providers/visual/stage3d/README.md)의 "복셀 출연진"이 가리킨다. 결정의 배경은 `docs/decisions/2026-11.md`의 2026-11-07 "연속성 원장과 복셀 출연진 키트"에 있다.

## 왜 쓰나

컷을 하나씩 만들면 그 컷만 맞고 앞뒤가 어긋난다. 꺼진 캐릭터가 다음 컷에서 켜져 있고, 노트북을 보는 장면에서 다른 곳을 보고, 둘이 함께 말하는 장면에서 한 명만 움직인다. 원장은 컷을 만들기 전에 "이 컷 직전에 무엇이 어떤 상태였고, 이 컷에서 무엇이 왜 바뀌는가"를 적어 두고, 에이전트가 앞뒤 컷과 맞는지 읽고, 검사가 확인하게 한다. 사람은 초안 전달 때 컷으로 본다.

## 순서

1. 대본과 장면 설계표를 쓴 뒤, 컷을 만들기 전에 원장을 쓴다. 프로젝트에서는 `assets/visual/continuity.json`처럼 컷 코드 옆에 둔다.
2. 에이전트가 원장을 읽는다(사람의 승인 단계가 아니다). 특히 각 컷의 `beat`, `why`, 이벤트의 `cause`가 앞뒤 컷과 맞는지 본다.
3. `./fishcut continuity <원장>`이 통과해야 컷을 만든다. 엔진과 상관없이 원장만 읽는다.
4. toon3d 키트 컷이면 `./fishcut 3d continuity <cuts.json> [--ledger <원장>]`으로 실제 장면이 원장과 맞는지 대조한다. 렌더 없이 Node에서 돈다.
   같은 컷을 `./fishcut 3d overlap <cuts.json>`으로 겹침과 팔 관절도 검사한다. 원장과 별개로, 몸, 소품, 세트가 서로 들어가거나 팔이 꺾이고 튀면 실패한다(`packages/core/providers/visual/stage3d/README.md`의 "복셀 출연진").
5. 컷을 고치다 상태가 바뀌면 원장을 먼저 고치고 다시 검사한다. 원장과 컷이 다르면 원장이 의도이고 컷이 틀린 것으로 본다.

## 형식

최상위:

| 키 | 뜻 |
|---|---|
| `version` | `1` |
| `fps` | 이벤트 프레임을 세는 속도. 프레임은 각 컷의 시작에서 0부터 센다 |
| `tolerance` | 3D 무대 검사의 허용치. `gaze_deg: {head, body}`(기본 15, 35도), `place_m`(기본 0.01), `visible_share`(기본 0.2). 논리 검사는 읽지 않는다 |
| `cast` | 출연진 이름마다 `{src}`. 넷째 인물은 여기에 이름 하나를 더하면 된다 |
| `places` | 자리 이름마다 `{src, note}`. 좌표는 적지 않는다. 3D 키트에서는 배경 세트의 같은 이름 자리(anchor)가 좌표를 가진다 |
| `targets` | 사람이 아니고 자리도 아닌 볼 대상(노트북 화면, 모니터)마다 `{src}` |
| `initial` | 상태 칸 `대상.칸`마다 `{v, src}`. 예: `"codey.power": {"v": 1, "src": "script"}`. 모든 상태 칸은 여기서 시작한다 |
| `events` | 상태를 바꾸는 사건 목록 |
| `cuts` | 컷 목록. 영상 순서대로 적는다 |

`_`로 시작하는 키는 사람을 위한 메모이고 검사가 읽지 않는다. 예약된 이름은 둘이다. `absent`는 장면 어디에도 없는 출연진의 자리, `camera`는 렌즈를 보는 시선 대상이다.

이벤트:

| 키 | 뜻 |
|---|---|
| `id` | 이벤트 이름 |
| `cut` | 일어나는 컷의 `id` |
| `frame`, `until` | 그 컷 안에서 시작과 끝 프레임. `until`을 빼면 한 프레임이다 |
| `field`, `from`, `to` | 바뀌는 상태 칸과 값 |
| `cause` | 화면에서 무엇이 이 변화를 일으키는지. 비우면 실패다 |
| `visible` | 원인이 이 컷에서 보이는지 |
| `src` | 출처 |

컷:

| 키 | 뜻 |
|---|---|
| `id` | 컷 이름. 3D 키트는 컷 파일의 컷 `id`, HyperFrames와 FFmpeg는 그 프로젝트의 장면 id를 쓴다 |
| `beat`, `why` | 이 컷에서 일어나는 일, 앞 컷에서 이어지는 이유(`after_previous`)와 다음 컷으로 넘기는 것(`before_next`) |
| `src` | 이 컷의 목록 값(`cast`, `visible`, `speakers`)의 출처 |
| `cast` | 이 컷 장면에 있는 출연진. 0명부터 전원까지. 장면에 없는 출연진의 상태도 원장은 계속 들고 간다 |
| `offscreen` | 화면 밖에서 목소리만 나오는 출연진 |
| `state` | 대상마다 `{칸: 값, src}`. 값은 컷 내내 같으면 그 값, 컷 안에서 바뀌면 `{"first": 시작 값, "last": 끝 값}` |
| `visible` | 반드시 보여야 하는 출연진, 자리, 대상 |
| `gaze` | 출연진마다 `{target, src}`. 컷 안에서 시선이 옮겨 가면 `first`에 처음 대상을 적는다 |
| `speakers` | 이 컷에서 말하는 출연진의 목록. 한 명이어도, 아무도 없어도 목록이다 |
| `expression` | 출연진마다 `{v, src}` |

출처(`src`)는 `reference`(레퍼런스 영상에서 본 것), `user`(사용자가 말한 것), `script`(대본과 장면 설계표), `inferred`(앞의 사실에서 추론한 것) 중 하나다. 사실마다 출처가 있어야 하고, 사용자의 읽기와 분석 기록이 어긋나면 `user`가 이긴다.

예시는 `packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/continuity.json`(3D 키트, 4컷), `packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-door/continuity.json`(걷기와 문, 낮과 밤, 남긴 의자, 명찰, 4컷)과 `packages/core/providers/visual/stage3d/tests/fixtures/continuity/talk-show.json`(3D 없는 두 사람 영상)이다.

## 논리 검사 (`./fishcut continuity`)

원장만 읽는다. 렌더러가 없어도 돌고, 실패하면 1로 끝나며 문장마다 컷, 칸, 고칠 것을 적는다.

- 상태는 이벤트로만 바뀐다. `initial`에 이벤트를 차례로 적용한 값과 각 컷의 `state`가 다르면 실패다. 앞 컷이 남긴 값과 다르면 마지막으로 바꾼 이벤트를 함께 적는다.
- 컷 안에서 바뀌는 칸은 `first`, `last`로 적고 그 컷에 그 칸을 바꾸는 이벤트가 있어야 한다. 이벤트의 `from`은 그 시점 값이어야 한다.
- 이벤트에는 `cause`와 `visible`이 있어야 하고, `cut`은 원장의 컷이어야 한다.
- 시선 대상은 출연진, 자리, 대상, `camera` 중 하나다. 그 컷에서 `absent`인 출연진을 보면 실패다. 시선의 주인과 표정의 주인은 그 컷의 `cast`에 있어야 한다.
- `speakers`는 목록이다. 화자는 그 컷의 `cast`나 `offscreen`에 있어야 한다.
- 출연진의 `place`는 선언된 자리이거나 `absent`다. `cast`에 있는 출연진이 컷 내내 `absent`이면 실패다.
- 모든 사실에 출처가 있다.

검사 코드는 출연진 이름을 하나도 적지 않는다(`packages/core/providers/visual/stage3d/tests/test_continuity_ledger.py`가 막는다). 넷째 인물은 원장에 이름을 더하는 것으로 끝난다.

## 3D 무대 검사 (`./fishcut 3d continuity`)

toon3d 키트 컷에서만 돈다. 논리 검사를 먼저 돌리고, 통과하면 컷의 모듈을 Node에서 실제로 실행해 출연진이 보고하는 상태를 원장과 비교한다. 규칙과 출연진 인터페이스는 [3D 무대 에셋](../../../../packages/core/providers/visual/stage3d/README.md)의 "복셀 출연진"에 있다. HyperFrames와 FFmpeg 프로젝트의 3D 무대 검사는 아직 없고, 그 프로젝트는 논리 검사만 쓴다.

## 다른 연속성 작업과의 관계

에디터 canonical 계획의 주석(#761), 연속성 그룹(#793), 다중 컷 시각 상태 기준(#794)은 에디터와 계획 쪽 연구다. 이 원장은 컷을 만들기 전에 쓰는 파일과 그 검사이고, 그 이슈들이 정할 형식을 미리 정하지 않는다.
