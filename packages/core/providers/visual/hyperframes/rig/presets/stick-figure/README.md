# 막대 인물 리그 프리셋 `stick-figure`

막대 인물 리그(`../../README.md`)가 이름으로 고르는 장면 묶음이다. 한 편 전체가 canvas 하나이고 장면 전환(휘핑), 카메라, 그레인, 로고 타일까지 장면 코드가 그린다. 새 화면 틀이나 대본 스타일이 아니다(`docs/decisions/2026-11.md`의 「막대 인물 리그 프리셋」).

## 구성

| 위치 | 내용 |
|---|---|
| `engine/` | 장면 엔진 다섯 파일. `lib.js`(수학, 보간, 그리기 기본 함수는 리그의 `RIG`에서 받고 구름, 연기, 글자를 더한다), `chars.js`(인물의 색과 장식만. 그리기는 리그의 `RIG.drawStick`), `env.js`(공용 배경과 소품. 두 배경 파일이 함께 쓰는 책상, 노트북, 확인 표시 같은 소품 포함), `main.js`(장면 합성, 전환, 그레인), `words.js`(자막을 끄는 빈 목록. 자막은 렌더 뒤에 얹는다). 원본은 claude-animation-skills의 `stick-figure`(MIT, `../../LICENSE`) |
| `composition.html` | 컴포지션 페이지 틀. `{{LANG}}`, `{{DURATION}}`, `{{LOGOS}}`, `{{ENV}}` 자리를 조립이 채운다 |
| `backgrounds/` | 같은 주제의 한국어판과 영어판이 함께 쓰는 배경 파일(`room.js`, `office.js`). 자취방 달력의 글자와 문서 로고는 각 주제 폴더의 `room.js`에 있다 |
| `shot-helpers/` | 같은 주제의 한국어판과 영어판이 함께 쓰는 장면 그리기 함수. `scene.js`는 두 주제의 장면 등록, 카메라, 단어 시각 함수(`w`, `we`, `pop`)를 맡는다. `notice-shots.js`와 `office-shots.js`는 각 주제 쌍의 장면 본문이고, 주제 폴더 `shots.js`의 `TOPIC`(단어 시각, 문구, 배치 수치)을 읽는다 |
| `topics/<topic>/` | 주제 하나. `topic.json`(언어, 주제 배경 파일 이름, 로고 목록), `data.js`(`window.NARR`: 장면과 단어 시각), `shots.js`(대본 한 줄마다 장면 하나. 공용 본문을 쓰는 주제는 `TOPIC` 값과 `scene(...)` 등록만 둔다) |

주제: `notice-ko`, `notice-en`(교수님 공지가 어디 있었나, 자취방), `office-ko`, `office-en`(업무 도구가 흩어진 사무실). 모두 AutoRAG 쇼츠 두 주제이고 가상의 상황이다.

글꼴(Pretendard)은 `packages/core/library/fonts`, 로고는 `packages/core/library/logos`에서 조립할 때 가져온다. 조립기는 `hyperframes/gsap.json`이 정한 GSAP 파일과 SHA-256을 확인하고, HyperFrames 설치본이 없으면 같은 URL에서 검증해 받는다. 오프라인에서는 같은 파일을 `--gsap <파일>`로 지정한다. 전달한 경로도 SHA-256 검증을 통과해야 한다.
공개본에는 로고 파일이 빠져 있다. 직접 준비한 로고가 다른 폴더에 있으면 Python 조립기에 `--logos <폴더>`를 준다. 조립기는 그 폴더에서 주제의 `topic.json`에 적힌 파일을 모두 확인한다.

## 조립과 렌더

```sh
python3 packages/core/providers/visual/hyperframes/python/stick_preset.py --list
python3 packages/core/providers/visual/hyperframes/python/stick_preset.py notice-ko --out /tmp/notice-ko    # 컴포지션 폴더
./fishcut hf render /tmp/notice-ko -o out.mp4 --quality standard --quiet             # HyperFrames CLI로 바로

bun scripts/tools/stick-preset.ts notice-ko out.mp4                                  # HyperFrames 공급자 경로(무거운 작업)
```

HyperFrames 공급자에는 조립한 폴더를 `CompositionRequest.dir`로 주면 된다(`packages/core/providers/visual/hyperframes.ts`). 길이는 `data.js`의 마지막 장면 끝(`NARR.scenes.end[1]`)에서 읽고, 페이지에는 그 값만 쓴다.

## 새 주제 만들기

1. `topics/<topic>/`에 `topic.json`, `data.js`, `shots.js`, 주제 전용 배경 파일을 둔다. `env`는 조립할 배경 파일 이름이다. 공용 배경을 쓰면 그 파일 이름을 `shared_env`에도 적는다. 이때 주제 폴더의 `env` 파일은 선택 사항이고, 있으면 공용 코드 앞에 붙여 주제별 값을 설정한다. 자취방은 달력 문구(`CALENDAR_LABEL`, 기본값 `시험`)와 추가 문서 로고(`DOCUMENT_LOGO`, 기본값 빈 객체)를 각각 지정할 수 있다. 장면 코드는 `NARR`의 단어 시각을 읽어 움직이고 초를 직접 쓰지 않는다.
    장면 그리기 함수를 공유할 때는 `topic.json`의 `shot_helpers`에 파일 이름을 순서대로 적는다. 조립기는 주제의 `shots.js` 뒤에 목록 순서대로 함수 선언을 붙인다. 주제 맨 앞의 `"use strict"` 같은 지시문이 유지되고, 주제 코드에서는 공용 함수를 바로 호출할 수 있다. 공용 파일을 선택한 주제에서는 그 파일에 있는 함수 이름을 다시 선언하지 않는다. 목록을 생략하면 주제의 `shots.js`를 그대로 복사한다.
2. 로고는 `packages/core/library/logos`의 파일 이름만 `topic.json`의 `logos`에 적는다. 없으면 `packages/core/library/logos`에 먼저 더한다(`source.json`에 출처).
3. 자막 띠(y 1230~1490)에는 얼굴, 카드 글자, 로고, 이름 간판을 두지 않는다. 자막은 렌더 뒤에 `fullscreen` 틀이 얹는다.

## 알려진 차이

- 이전 프로젝트의 `nomadamas.png`는 `packages/core/library/logos/nomadamas-mark.png`로 올렸다(같은 파일, 이 로고는 공개본에 없다).
- `notice-en`의 Word 로고만 `<img>`가 크기를 갖도록 `sized_logos`로 width와 height를 붙인다(이전 프로젝트가 같은 조치를 했다). 다른 SVG는 이전과 똑같이 렌더한다.
- 이전 `office-en` 페이지는 `lang="ko"`였다. 렌더 결과에는 영향이 없고 조립은 `topic.json`의 언어를 쓴다.
- 인물 그리기 코드는 `rig.js`의 `drawStick`, `drawFace`, `limbPts`, `ik`, `POSE` 하나다(#741 행 56). `chars.js`는 몸통 색, 줄무늬와 허리띠(`torsoDeco` 훅)만 정한다. 조립은 `packages/core/providers/visual/hyperframes/rig/rig.js`를 컴포지션에 복사한다. 옛 엔진에만 있던 해적 시절 기능(실루엣, 안대, 볼터치, 조끼, 모자 세 종류)은 네 주제 어디서도 쓰지 않아 뺐다.
- 주제 시각 데이터(`data.js`)는 이전에 `build_timing.py`가 프로젝트의 `build/timeline.json`과 `captions.json`에서 만들었다. 프리셋은 만들어진 값만 갖는다. 새 주제는 같은 모양의 `window.NARR`를 쓴다.

## 이전 렌더와의 비교 (2026-11-10, HyperFrames 0.9.16, 모델 `hyperframes`: 소프트웨어 GPU, `delivery`)

도구: 영역 PSNR 측정 스크립트(프레임별, #947에서 지웠고 git 이력에 있다). 기준은 이전 프로젝트의 `out/final.mp4`이고, 자막 띠가 겹치지 않도록 위쪽 y 0~1230만 5프레임마다 비교한다.

| 측정 | 결과 |
|---|---|
| 같은 입력 두 번(`notice-ko`, HyperFrames 공급자) | 두 MP4가 sha256까지 같다. 프레임 1131개 모두 100dB |
| 이전 `motion/` 폴더를 같은 공급자로 렌더한 것과 프리셋 | 1131개 모두 100dB(프리셋이 장면을 바꾸지 않았다) |
| 프리셋 렌더 vs 이전 `final.mp4`(주제 넷) | 최소 36.7 / 36.9 / 36.9 / 37.2dB, 평균 39.2~40.4dB. 이전 최종본은 인코딩을 두 번 거치고 자막과 소리가 얹혀 있어 100dB가 되지 않는다 |
| 일부러 깬 대조군(`lib.js`의 `easeOut`을 제곱으로) vs 프리셋 | 최소 20.5dB, 평균 52.3dB |
| 같은 대조군 vs 이전 `final.mp4` | 최소 21.0dB. 정상 렌더의 최소(36.7dB)와 14dB 이상 벌어진다 |

허용치는 위쪽 영역 프레임별 PSNR 35dB 이상이다(정상 최소 36.7dB와 대조군 21.0dB 사이). 프리셋 렌더는 길이가 이전보다 0.2초 길고(원본을 최종 길이보다 길게 만드는 설계), 비교는 앞 1125프레임까지만 한다.
