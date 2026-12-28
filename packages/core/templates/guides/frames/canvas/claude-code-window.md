# Claude Code 창

제품이 Claude Code일 때만 이 파일을 읽는다.

## 목차

- 데스크톱 크롬
- 색
- Clawd와 로고
- 개인정보

## 데스크톱 크롬

터미널 한 줄 헤더가 아니라 데스크톱 앱 창을 카드로 쓴다.

- 타이틀바: 신호등, 스파크, `Claude Code`
- 탭: `Claude Code` 활성, `+`
- 본문: 환영 화면, 또는 `›` 입력 말풍선과 툴 호출 줄(`● Read src/...`, `└ 142줄 읽음`, diff 줄)
- 하단 입력줄: `›`와 캐럿. 오른쪽에 모델 칩을 둘 수 있다. 장면 사이에 남으므로 `window.CHROME`으로 그린다(`hyperframes-build.md`)
- 모델 칩은 모델이 주제일 때만 두고, 주제로 나오기 전 장면에서는 숨긴다. 이전 모델 이름이 먼저 보이면 내용과 어긋난다

환영 화면 카피 뼈대:

- `Claude Code v<설치된 버전>`: 로컬 `claude --version`에서 읽고, 없으면 이 줄을 뺀다
- `Welcome back <공개 브랜드명>!`
- Clawd
- `Opus · Claude Max · <공개 브랜드명>`

## 색

| 쓰임 | 값 |
|---|---|
| 창 배경 | `#1f1e2c` |
| 타이틀바, 탭 줄 | `#191824` |
| 액센트(창 안) | `#d97757` |
| 흰 바탕 자막 강조 | `#c15f3c`(액센트는 흰 바탕에서 대비가 모자란다) |

창 안 코드 글꼴은 D2Coding 같은 고정폭 글꼴을 쓴다. 설치되지 않은 기계에서는 대체 글꼴로 렌더되므로 `SOURCES.md`에 적는다.

## Clawd와 로고

- 임의의 픽셀 몬스터를 그리지 않는다. 환영 화면 마스코트는 Clawd다
- 기존 `extract_clawd.py`(git 이력)가 문서화된 idle 12x8 격자를 그렸다. 로컬 Claude.app GIF는 다리가 잘려 쓰지 않는다
- 다크 배경에서는 눈을 크림색으로 둔다. 검은 눈은 창 배경에 묻힌다. `image-rendering: pixelated`로 키운다
- 스파크 마크는 Wikimedia Commons `File:Claude_AI_symbol.svg`를 PNG로 바꿔 쓰고 `SOURCES.md`에 적는다. Anthropic 상표다

## 개인정보

스크린샷을 베낄 때 메일, Organization 이메일, `[Rate limited]`, 토큰 게이지는 버린다. 조직 표시명은 공개 브랜드명만 쓴다.
