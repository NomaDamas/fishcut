# 그림체 프리셋 미리보기 그림의 출처

`<id>.webp`는 그림체 프리셋(단어장)의 미리보기 그림이다. 프리셋 JSON의 `preview`가 가리키고(레지스트리가 파일이 있는지 검사한다) 데몬 `GET /api/image-styles/<id>/preview`가 내며 편집기의 그림체 고르기 칩이 그린다. 이 폴더의 `.json`만 프리셋이고 이 파일과 `.webp`는 레지스트리가 읽지 않는다(`.webp`는 `preview` 검사로만 본다).

## 만든 방법

- 도구: Codex CLI(`codex-cli 0.171.0`)의 기본 이미지 생성 도구. `codex exec --skip-git-repo-check -C <빈 임시 폴더> -s workspace-write "<지시>"`, 표준 입력은 닫았다.
- 날짜: 2026-11-23, #1616.
- 프롬프트: 네 프리셋 모두 같은 장면 `a person at a desk looking up at a huge stack of paper. Compose the image for a 6:5 landscape canvas.`를 `imageStylePrompt(<id>, 장면)`(`../image-style.ts`)으로 조립했다. 지시는 `Use the built-in image generation tool to create exactly one image. Prompt: <조립한 글>`과 저장 위치를 담았다. 글자와 로고는 넣지 않게 했다(조립 규칙).
- 후처리: 원본 PNG(1374x1145)를 `cwebp -q 80 -resize 360 300`으로 줄였다. 다른 편집은 없다.

| 프리셋 | Codex 세션 id |
|---|---|
| `hand-drawn` | `01a20761-d566-7f32-9105-6f7af3308d87` |
| `cartoon` | `01a20761-d566-7af3-aa1d-eb2d296098c7` |
| `clay` | `01a20761-d566-7f12-aecc-c45aeb09129a` |
| `editorial-flat` | `01a20761-d566-7dc3-967a-4b73c2a8332f` |

## 권리

이 그림은 사용자(메인테이너)의 Codex(ChatGPT 계정) 결과물이다. OpenAI Terms of Use(<https://openai.com/policies/terms-of-use/>, Effective January 1, 2026)는 "As between you and OpenAI, and to the extent permitted by applicable law, you (a) retain your ownership rights in Input and (b) own the Output. We hereby assign to you all our right, title, and interest, if any, in and to Output."라고 한다. 그래서 권리는 사용자에게 있고 이 저장소에 Apache-2.0 기여로 둔다. 한계: 같은 조항은 다른 사용자의 출력과 제3자 출력에는 미치지 않으며, 인공지능이 만든 그림의 저작권 보호는 법역마다 다르다. 날짜와 이유는 `docs/decisions/2026-11.md` 2026-11-23 「그림체 프리셋의 미리보기 그림은 Codex 결과를 저장소에 둔다」.

새 프리셋을 더하면 같은 장면과 방법으로 만들고 이 표에 세션 id를 더한다.
