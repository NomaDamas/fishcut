# 목록 카드 컴포지션 (`list-card`)

화면 틀 `list-card`(`packages/core/templates/frames/list-card.json`)의 컴포지션이 무엇을 그리고 무엇을 입력으로 받는지 적는다. 틀 데이터와 데몬 작업(`composition.build`)의 순서는 `packages/core/templates/README.md`의 "화면 틀 `list-card`와 대본 스타일 `top-list`"가 정본이다.

- 정의일: 2026-11-09(#998). 채택한 릴스 "Claude Code 쓴다면 꼭 써야 할 무료 오픈소스 10"(한국어 r10, 영어 r1)의 화면을 다시 쓸 수 있게 옮긴 틀이다. 결정은 `docs/decisions.md`
- 엔진: HyperFrames(`packages/core/providers/visual/hyperframes/`). 이 폴더는 `composition.build`의 시작 폴더(brief, 컷 목록, 채점 기록, 출처, 원고, 목록 입력, 화면 코드, 글꼴)이고 빌드가 작업 폴더로 복사한 뒤 `hf/`만 프로젝트에 남긴다
- 기본 대본 스타일: `top-list`(`packages/core/templates/styles/top-list.json`)

## 화면

| 자리 | 값 |
|---|---|
| 판 | `LAYOUT`의 `width`, `height`, `fps`, 회색 `#f1f1f0` |
| 줄 노트 | 가로줄 `#8d8d8d` 1px, 목록 행 간격(`LAYOUT.list.row`)으로 각 행 아래에 맞춘다. x 38에 코랄 여백선(`#d9663f`, 3px). 위아래 빈 곳(0~220, 1600~)은 불투명도 0.65로 또렷하게, 제목부터 자막까지의 가운데 띠(340~1470)는 세로 마스크로 16%만 남겨 뿌옇게 한다. 카드 자리는 뚫는다. 움직이지 않고 엔딩에는 없다 |
| 제목 | top은 `LAYOUT.title_top`, 74px Pretendard ExtraBold 한두 줄. `*`로 감싼 강조 단어는 세리프 이탤릭 82px 코랄(`#d9663f`). 둘째 줄은 44px 흐린 색(`#6b6b6b`), 항목 수 `{n}`은 세리프 숫자 |
| 목록 | left, 폭, 행 높이는 `LAYOUT.list`, 31px SemiBold. 번호 `1)`은 세리프 숫자. 항목이 10개보다 적으면 카드 칸 세로 가운데에 놓는다(top은 `list_top(n)`). 이름은 그 줄의 이름 시각에 왼쪽에서 밀려 들어오고 지금 항목은 코랄, 다음 항목이 시작되면 이름 뒤에 작은 코랄 체크가 튀어나온다. 긴 이름은 체크가 카드 왼쪽 앞에서 끝나도록 그 행만 글자를 줄인다 |
| 카드 | 칸과 모서리는 `LAYOUT.card`, `card_radius`, 아래 그림자. 에셋은 `card_source` 크기로 채워 자른 뒤 줄인다 |
| 와이프 | 항목 줄의 첫 단어 시각(프레임 올림)에서 `wipeleft` `LAYOUT.wipe`초 |
| 자막 | top은 `LAYOUT.caption_top`, 한 줄, 50px Pretendard SemiBold. 말하는 단어만 코랄, 확대 상한 1.5% |
| 훅 | 첫 줄 동안 카드 칸에 컷을 잇는다. 첫 컷은 0초, 다음 컷은 말에 건 시각 식. 목록은 번호만 보인다 |
| 엔딩 | CTA 줄 장면 시작에서 검정(`#0b0b0b`)으로 전환 효과 없이 넘어간다. 미니 카드 3x2(`LAYOUT.end`의 `x`, `y`, `w`, `h`)가 에셋을 되풀이하고, 그 사이 띠(`LAYOUT.end.cta`)에 CTA를 84px 흰 글씨로 한 단어씩 쌓는다. `*`로 감싼 키워드는 세리프 이탤릭 `#e88a62` |
| 안전 영역 | 글자는 인스타 안전 영역 안. 여백선은 장식이라 밖에 둔다. 숫자는 `packages/core/templates/safe-zones.json`에만 있다 |

배치 숫자의 정본은 `packages/core/providers/visual/hyperframes/python/list_card.py`의 `LAYOUT`이고, 이 표는 그 키를 가리킬 뿐 값을 적지 않는다. 화면 코드는 `hf/data/list.js`로 같은 값(안전 영역은 `layout.safe`)을 받는다. 판, 줄 노트의 마스크, 글자 크기와 색은 `hf/src/style.css`에 있다.

## 입력: `script/list.json`

항목, 제목, 키워드, 카드 에셋은 이 파일에서만 바꾼다. 화면 코드를 고치지 않는다.

| 키 | 값 |
|---|---|
| `title` | `{"lines": [한두 줄], "sub": "둘째 줄"}`. `*강조*`, `{n}`은 항목 수 |
| `items` | 3~10개. `{"name": 목록에 보일 이름, "line": 원고 줄 id, "card": 카드 에셋 경로, "offset": 에셋 시작 초(기본 0), "word": 이름을 말하는 단어(reveal이 name일 때, 기본 이름의 첫 단어)}`. 줄은 원고 순서대로 하나씩 |
| `reveal` | `"line"`(기본, 그 줄 첫 단어 0.1초 전에 이름이 뜬다) 또는 `"name"`(이름을 말하기 0.1초 전) |
| `hook` | `{"cuts": [...]}`. 컷마다 `{"item": 항목 번호}` 또는 `{"card": 에셋 경로}`와 `offset`. 첫 컷 말고는 `"at"`에 시각 식(`"L1:꼭"`, `"L1:꼭 + 0.45"`, 문법은 `resolve_cues.py`). 없으면 1번 항목 카드 하나 |
| `cta` | `{"lines": [1~4줄], "line": CTA 원고 줄(기본 장면이 cta인 줄)}`. 화면 단어마다 그 줄의 같은 단어를 말하는 시각에 뜬다. `*"키워드"*`는 강조와 키워드 효과음 |
| `ending` | 미니 카드 6칸. `{"item": 번호}` 또는 `{"card": 경로}`, `top`(0~1, 세로로 자를 위치), `offset`, `length`(되풀이할 길이, 기본 항목 카드 한 바퀴나 엔딩 전체). 없으면 항목을 차례로 |

`list_card.py prepare`가 이 파일과 `script/lines.json`을 읽어 세 파일을 쓴다. 원고나 이 파일을 고치면 다시 돌린다.

- `hf/data/list.js`: 화면 글자와 자리 숫자
- `script/cues.json`의 `rows`(이름 등장), `cards`(와이프), `hook`(훅 컷), `cta`(엔딩 편집점과 단어) 묶음. 다른 묶음은 그대로 둔다
- `script/sfx.json`에서 `note`가 `list-card:`로 시작하는 이벤트: 훅 컷 tick, 와이프 whoosh와 click 번갈아, 엔딩 whoosh, 키워드 ding. 손으로 더한 이벤트와 소리는 그대로 둔다

## 카드 에셋

카드 에셋과 3D 컷은 템플릿에 넣지 않고 프로젝트마다 둔다. `assets/cards/`에 항목마다 영상이나 그림 하나를 두고 `items[].card`로 가리킨다.

- 크기: 세로 3:5(1010x1680 권장). 다른 비율은 가운데를 채워 자른다. 영상(mp4, mov, gif)이 줄보다 짧으면 끝 프레임을 잡아 두고, 그림은 멈춘 화면이 된다. 1.5초 넘게 머무는 항목은 움직이는 에셋을 쓴다
- 공식 데모와 스크린샷: 그 저장소의 README 에셋을 받아 카드 비율로 자른다. 출처와 라이선스를 `SOURCES.md`에 적는다(업로드 설명에는 출처를 쓰지 않고, 표기를 조건으로 거는 자료의 출처 표기 줄만 넣는다. 카드 파일은 컴포지션 안에 있어 데몬이 붙이지 못하므로 손으로 쓴다)
- 직접 녹화: 합성 프로젝트나 데모 폴더에서 녹화하고 계정명, 경로, 요금제 줄을 잘라 낸다. 원본 녹화는 프로젝트 밖이나 Git이 무시하는 미디어로 둔다
- 3D 일러스트: `packages/core/providers/visual/stage3d/`의 도구로 프로젝트의 `assets/visual/3d/`에서 1010x1680 영상을 만든다(`packages/core/providers/visual/stage3d/README.md`). 컷 코드도 프로젝트에 둔다
- 한 장면 안에서 바뀌는 에셋(앞뒤 비교, 두 장 합성)은 프로젝트 스크립트로 영상 하나를 먼저 만들어 `card`로 준다.

## 글꼴

모두 프로젝트에 들어가는 파일이라 어느 기기에서나 같은 화면이 나온다. 채택본은 macOS 시스템 글꼴(Georgia, Charter, 나눔명조)을 `local()`로 불렀고, 그 셋은 배포 라이선스를 확인하지 못했거나(Charter는 라이선스 칸이 비어 있음) 기기마다 없을 수 있어 아래로 바꿨다.

| 쓰임 | 글꼴 | 파일과 라이선스 |
|---|---|---|
| 본문, 목록, 자막, CTA | Pretendard | `packages/core/library/fonts/`에서 `new_project.py`가 복사. SIL OFL 1.1 |
| 강조 단어(라틴), 번호와 숫자 | Source Serif 4 Regular, Italic (Adobe) | `hf/assets/fonts/SourceSerif4-*.otf`, SIL OFL 1.1, 예약 글꼴 이름 "Source". 바꾸지 않은 원본 파일이다 |
| 강조 단어(한글) | 나눔명조 ExtraBold (NAVER) | `hf/assets/fonts/NanumMyeongjo-ExtraBold.ttf`(google/fonts `ofl/nanummyeongjo`), SIL OFL 1.1, 예약 글꼴 이름 Nanum 등. 바꾸지 않은 원본 파일이다. 기울기는 브라우저 합성 |

채택본과 다른 점: "Claude Code" 같은 라틴 강조가 Georgia Italic보다 조금 좁고 가늘며, 번호는 Charter와 거의 같다(비교는 샘플의 `review.md`).

## 지킬 것

1. 화면의 모든 스타일은 `render(t)`에서 t로만 계산한다. 타이머, CSS transition, `@keyframes`, `Math.random`을 쓰지 않는다
2. 화면 코드와 `list.json`에 초를 쓰지 않는다. 시각은 원고 단어에 건 식이고, `resolve_cues.py`가 같은 값을 화면, 소리, 카드 영상에 넣는다
3. `hf/data/list.js`와 `hf/assets/video/main.mp4`는 만든 파일이다. 고칠 때는 `list.json`이나 카드 에셋을 고치고 `list_card.py`를 다시 돌린다
4. HyperFrames는 `./fishcut hf`와 데몬 작업(`composition.render`, `./fishcut export`)으로만 부른다. lint 경고는 `#stage`의 `nested_structure_needs_subcomposition` 1건이 정상이다

## 문서

| 상황 | 읽기 |
|---|---|
| 틀 데이터, 만드는 순서, `composition.build` | `packages/core/templates/README.md`의 list-card 절 |
| 원고 구조, 목소리, 길이 | `packages/core/templates/styles/top-list.json` |
| 배치 숫자, 큐 식, 효과음 이벤트 | `packages/core/providers/visual/hyperframes/python/list_card.py`, `resolve_cues.py`, `mix_audio.py` |
| 3D 카드 에셋 | `packages/core/providers/visual/stage3d/README.md` |
