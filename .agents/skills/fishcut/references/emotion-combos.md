# 감정에 맞는 글자 조합과 효과음 짝

사용자가 감정 글자를 명시적으로 요청할 때만 쓴다. 단어를 강조해 달라는 요청에는 글자가 아니라 그림이나 움짤을 쓴다([핵심 단어 컷](asset-discovery.md#핵심-단어-컷), 2026-12-21 결정).

화면에 감정 한마디를 크게 띄울 때 글자 조합(`docs/glossary.md`)과 효과음을 함께 고르는 기준이다. 글자 조합을 넣는 순서는 [글자 조합](text-combos.md), 효과음을 놓고 묶는 순서와 음량은 [오디오 믹스](audio-mix.md#효과음)를 따른다. 효과음은 이름으로 적었다. 그 이름의 소리가 없는 컴퓨터에서 구하는 길도 그 문서의 머리에 있다.

## 짝

| 감정 | 글자 조합 | 글자의 움직임 | 효과음 후보(검수 전) |
|---|---|---|---|
| 설렐 때 | `combo.emotion-flutter` | 분홍 발광 글자가 떠올랐다가 위로 사라진다(`animation_combo` `float`) | 뾰로롱 마법, 뾰로롱, 뾰로로롱 (하프) |
| 민망할 때 | `combo.emotion-awkward` | 글자가 좌우로 기울며 흔들린다(`animation_combo` `sway`) | 띠용(빠른), 띠요용(바운스), 귀뚜라미 |
| 강조할 때 | `combo.emotion-emphasis` | 큰 글자가 줄어들며 자리에 선다(`animation_in` `shrink`) | 띠링, 띵, 펀치 |
| 내적 비명 | `combo.emotion-scream` | 빨간 글자가 두 번 커졌다 돌아온다(`animation_combo` `pulse`) | air horn, 아아악!, 둥(큰북소리) |
| 빵 터질 때 | `combo.emotion-laugh` | 글 세 개가 0.15초 간격으로 아래에서 올라온다(`animation_in` `rise`) | 관중웃음소리, 웃음소리, 카툰 웃음 |

## 쓰는 법

1. 감정에 맞는 조합을 넣고 글을 바꾼다. 조합의 기본 길이는 2초다.

    ```bash
    ./fishcut --project <프로젝트> apply '{"type":"text.insert_combo","params":{"combo_id":"combo.emotion-emphasis","at_us":2000000,"texts":["꼭 하세요!"]}}'
    ```

2. 효과음은 후보 중 하나를 들어 보고 고른다. 소리의 `impact`가 글자가 나타나는 첫 프레임에 오게 놓고 그 화면 컷의 단어에 묶는다.
3. 한 영상에서 같은 감정 조합은 한두 번만 쓴다. 감정 글자가 자막을 가리면 조합의 자리(`y`)를 옮긴다.

## 한계

- 효과음 후보는 색인의 이름과 길이로 고른 추측이고 사람이 들어 보고 정한 것이 아니다. 검수에서 정해지면 색인의 `tier`, `use_for`와 사용 메모(`./fishcut library usage add`)에 남기고 이 표를 고친다.
- 길이가 2초를 넘는 소리는 조합 길이에 맞춰 잘라 쓴다.
- 움직임은 Fishcut이 그리는 조각 애니메이션 프리셋(`packages/core/kinds/segment-animations.json`)만 쓴다. 글자가 물결치거나 낱자가 따로 떨리는 CapCut 글자 애니메이션은 그리지 않는다(`docs/capcut/unsupported.md`).
