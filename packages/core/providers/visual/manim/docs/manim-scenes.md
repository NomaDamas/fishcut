# Manim 장면

ManimGL(3Blue1Brown의 Manim, https://github.com/3b1b/manim)로 도표를 그리는 장면 스크립트 계약이다. Manim은 영상을 혼자 완성하지 않는다. 데몬 작업 `manim.render`(`apps/server/README.md`의 "Manim 도식 작업")가 장면 폴더의 `Main(CueScene)`을 문서 캔버스 크기의 클립 하나로 그리고, 자막, 나레이션, 음악은 문서의 트랙이 얹는다. 화면 틀 `manim-dark`에서는 그 클립이 화면 전체(`trk_screen`)이고, 다른 틀에서는 visual 트랙의 조각 하나다.

장면은 `Main` 하나로 쓴다. 이벤트 클립과 HyperFrames 페이지 안의 `<video data-manim>`을 그리던 `ClipScene`과 `clips.py`는 v2 작업이 부르지 않아 지웠다(#947).

수학적인 도표를 설명하는 시각 자료에 쓴다. 판은 ManimGL이고(2026-10-20 결정), 되도록 3D로 보인다(2026-10-21 결정).

## 목차

- 흐름
- 장면 스크립트
- kit
- 시계
- 3D
- 결정론
- 함정

## 흐름

| 단계 | 하는 일                                                                                                                                                                  | 파일                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 1    | `manim.render`가 `cues`의 단어를 클립 첫 프레임부터 잰 시각으로 바꾸고, 그 길이의 자리 표시 조각을 붙인다                                                                | `apps/server/src/manim-jobs.ts`                 |
| 2    | 공급자의 프로그램 쪽이 시계를 검사하고, 장면 폴더를 작업 폴더의 `project/manim/`으로 복사하고, 시계를 `project/build/timeline.json`과 `project/build/cues.json`으로 쓴다 | `packages/core/providers/visual/manim-cli.ts`   |
| 3    | 입력 해시가 `build/manim/stamp.json`과 같으면 건너뛴다                                                                                                                   | `prerender.py`                                  |
| 4    | uv 환경에서 고정 커밋의 ManimGL을 창 없이 돌린다: `manimgl manim/scene.py Main -w -r <캔버스> --fps <fps> --config_file manim.yml`                                       | `prerender.py`                                  |
| 5    | `Main.construct`가 큐 시각에 맞춰 애니메이션을 돌리고 `finish()`로 시계 끝까지 채운다                                                                                    | `scene.py`, `kit.py`                            |
| 6    | 결과를 시계의 프레임 수에 정확히 맞춰 H.264(CRF 12, 초마다 키프레임)로 다시 묶는다. 작업자가 `<프로젝트>/media/manim/<run>/clip.mp4`로 옮겨 자리 표시를 바꾼다           | `prerender.py`, `apps/server/src/manim-work.ts` |

처음 한 번은 uv가 ManimGL(커밋 `fafa083`, 2026-09-09)과 의존성을 받는다. 그 커밋은 PyAV를 import하면서 의존성에 적지 않아 `prerender.py`가 `av`를 함께 넣는다. 마지막 PyPI 배포(1.7.2)는 2024-12라 커밋으로 고정했다.

## 장면 스크립트

프로젝트 안 장면 폴더(`manim.render`의 `dir`, 보통 `manim/`)의 `scene.py`에 `Main(CueScene)`을 둔다. 예시는 AC-9 기준 렌더의 `scripts/proof/fixtures/templates/diagram--manim-dark/project/manim/scene.py`다.

```python
from kit import *

N = data("numbers.json")          # 숫자는 프로젝트 calc.py가 manim/numbers.json에 쓴다

class Main(CueScene):
    def construct(self):
        rate = Text("단계마다 99%", font="Pretendard", font_size=font_size(48)).move_to(px(540, 320))
        self.play_at(self.cue("hook", "rate"), Write(rate), run_time=0.6)   # 한 번 나타나는 것

        def curve():                                                        # 계속 움직이는 것
            n = 100 * prog(self.now(), self.cue("hook", "grow"), 2.0)
            return VGroup(Text(f"{0.99 ** round(n):.0%}", font="Pretendard", font_size=font_size(160)))
        self.add(redraw(curve))
        self.finish()
```

- 장면 스크립트는 `packages/core/providers/visual/manim`가 `PYTHONPATH`에 있고 `FISHCUT_PROJECT`가 프로젝트 경로인 상태로 실행된다. 작업 폴더는 `build/manim/work`다
- `manim/` 안의 파일(장면, JSON)은 모두 입력 해시에 들어간다. 장면이 읽는 데이터는 이 폴더에 둔다

## kit

`packages/core/providers/visual/manim/kit.py`와 `clock.py`. 함수마다 docstring이 정본이다. `from kit import *`가 `manimlib` 전체도 함께 가져온다.

| 이름                                                                | 하는 일                                                                                                                                                                                          |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `px(x, y)`                                                          | 픽셀(왼쪽 위 0,0)을 Manim 좌표로. 화면은 문서 캔버스(1080x1920이면 1단위 = 240px)                                                                                                                |
| `length(d)`                                                         | 픽셀 길이를 Manim 단위로(반지름, 선 굵기 외 길이)                                                                                                                                                |
| `font_size(px)`                                                     | 픽셀 글자 높이를 `Text`의 `font_size`로                                                                                                                                                          |
| `W`, `H`                                                            | 지금 그리는 화면의 픽셀 크기                                                                                                                                                                     |
| `data(name)`                                                        | 프로젝트 `manim/<name>` JSON                                                                                                                                                                     |
| `redraw(func)`                                                      | 프레임마다 `func()`로 다시 만드는 묶음. `always_redraw` 대신 쓴다. 묶음 종류는 `func()`이 돌려준 것을 따른다. 곡면이나 `GlowDot`이 들어가면 `Group()`을 돌려준다(`VGroup`은 `VMobject`만 받는다) |
| `camera(scene, keys, sway=2.0)`                                     | 3D 카메라. 키 `(시각, theta, phi, 바라볼 점, 화면 높이)` 사이를 `ease_in_out`으로 보간하고 `sway`도만큼 천천히 흔든다. 같은 theta를 이름표에 쓰도록 `cam(t)`를 돌려준다                          |
| `face(글자, theta)`                                                 | 바닥에 누운 글자를 세워 theta의 카메라 쪽으로 돌린다                                                                                                                                             |
| `CueScene.cue(묶음, 이름)`, `.tl`                                   | 풀린 큐 시각, 타임라인(`start`, `end`, `duration`, `fps`)                                                                                                                                        |
| `.at(t)`, `.play_at(t, ...)`                                        | t의 프레임까지 기다린다. 이미 지났으면 `WARN: cue at ...s starts N frame(s) late`를 찍는다                                                                                                       |
| `.now()`                                                            | 지금 그릴 프레임의 시각. `redraw`와 updater 안에서 시간을 읽는 유일한 방법                                                                                                                       |
| `.finish()`                                                         | 끝(타임라인)까지 마지막 그림을 둔다                                                                                                                                                              |
| `prog`, `ease_out`, `ease_in_out`, `spring`, `kick`, `fade`, `ramp` | HyperFrames 컴포지션 `hf/src/core.js`와 같은 식                                                                                                                                                  |

## 시계

`clock.Timeline`이 `build/timeline.json`(길이, fps, 장면)과 `build/cues.json`(풀린 큐 시각)을 읽는다. 영상의 프레임 n이 페이지 시계의 t = n / fps다(프레임 0이 t 0).

ManimGL의 `play`와 `wait`는 `run_time`을 `1/fps` 간격으로 나눈 만큼 프레임을 내므로, `at()`은 반 프레임 짧게 기다려 정확히 n프레임을 채운다. 장면이 짧거나 길어도 `prerender.py`가 마지막 프레임을 늘리거나 잘라 프레임 수를 맞춘다.

## 3D

도표는 3D가 기본이고, 2D 평면 그래프는 3D로 넘어가는 전환에서만 잠깐 쓴다(2026-10-22 결정, #388. 2D 도표는 단조롭다).

예외로 지표 하나의 시간 변화를 보이는 2D 수치 컷은 쓸 수 있다. 그 외 도표의 기본은 3D 그대로다. 수치 컷은 평면 그래프 장면으로 그린다. 이 완화의 날짜는 `docs/decisions.md`에 있다.

따로 장면 종류가 없다. kit의 `camera(self, keys)`로 카메라를 기울이고 `ParametricSurface`, `SurfaceMesh`, `GlowDot`, `Prism`을 쓴다. 화면에 고정할 글자는 `fix_in_frame()`을 붙인다. 카메라는 `self.frame`의 updater 안에서 `self.now()`로 정하고 `dt`로 쌓지 않는다(결정론).

- 기준 렌더의 `Main`(위 예시): 첫 큐 사이에는 정면(`theta` 0, `phi` 90)에서 99% 곡선 하나를 평면 그래프처럼 보이고, 다음 큐에 기울어 97~100% 곡면이 솟는다
- `Days`(옛 fact-narration 편, git 이력): 처음부터 3D다. 365개 막대(`Prism`)를 한 번 만들고 updater에서 높이만 바꾼다. 막대 높이는 z 크기라 `set_depth(h, stretch=True)`다(`set_height`는 y 크기)
- `Fork`(같은 파일): 곡면과 두 단면, 빛 점을 `redraw`로 그리고, `camera()` 키로 정면에서 돌아 들어간다. 상자 안 이름표는 `face()`로 세운다

## 결정론

- 같은 입력이면 같은 프레임이어야 한다. 움직이는 값은 `self.now()`와 큐 또는 나레이션 시각으로만 정하고, 무작위 값과 시계 시각을 쓰지 않는다
- 확인: 같은 `manim.render`를 두 번 돌려 두 `clip.mp4`를 `./fishcut compare`로 잰다. 3D 도표 한 편(135프레임)은 두 렌더가 같았다(framemd5 `de9f72f52e83`, 2026-10-22, ManimGL `fafa083`)

## 함정

- `always_redraw`는 모양이 바뀌는 객체(새 글자, 점이 늘어나는 곡선)를 `become()`으로 맞추며 하위 객체 수를 계속 늘린다. 프레임이 갈수록 느려져 도식 초안에서 프레임당 5초까지 늘었다(2026-10-20). `redraw`를 쓴다
- `redraw` 묶음은 첫 `play`보다 먼저 `self.add()`한다. `play_at(...)` 뒤에 더하면 그 `play`가 끝날 때까지 화면에 없다. 3D 스타터의 평면 구간(0.19~0.69초)이 통째로 비었던 원인이다(2026-10-22)
- `play` 하나가 다음 큐를 넘기면 그 큐가 늦는다. 같은 시각에 시작할 애니메이션은 `play` 하나에 함께 넘긴다(락업의 `FadeOut`과 `Write`가 따로였을 때 7프레임 늦었다)
- `Arrow`의 `thickness`는 장면 단위가 아니라 0.015단위의 배수다(기본 3.0이 약 11px). `length(px) / 0.015`로 준다. `length(6)`을 그대로 넘기면 화살촉 없는 머리카락 선이 된다(2026-10-20)
- `Write`는 윤곽을 묶음 전체에 색 하나로 그린다. 그 색은 넘긴 객체의 색인데, `VGroup`은 제 색이 없어 회백색이 된다. 색이 다른 것은 따로 `Write(x, stroke_color=색)`으로 넘긴다
- 어두운 바탕에서 흐리게 둔 요소는 그 위에 쓴 글자 사이로 비친다. 글자를 얹을 자리는 흐리게 하지 말고 지운다(3brown1blue `production-quality.md` 8절 "Dim BESIDE, FadeOut UNDER")
- `DecimalNumber(num_decimal_places=0)`은 반올림하지 않고 `int()`로 버린다(36.6이 36). `set_value(round(x))`로 넘긴다. `set_value`는 첫 글자의 스타일을 복사하므로, 나타나는 중(`FadeIn`)에 값을 바꾸면 흐린 채로 남는다. 먼저 나타낸 뒤 값을 바꾼다
- 글꼴은 Pango가 이 Mac에 설치된 글꼴에서 이름으로 찾는다. 페이지의 `@font-face` 파일은 읽지 않는다. 한글은 `Pretendard`(`packages/core/library/fonts`의 파일을 설치)로 쓴다. `Menlo`(글꼴을 안 주면 `manim.yml` 기본)에는 한글이 없다. `Charter`, `Baskerville`은 되고, `STIXGeneral`, `New York`은 산세리프로 대체되며, `Palatino`는 기울어진 면이 골라졌다(2026-10-20 글꼴 시험)
- 축 범위에 0이 없으면(`x_range=(0.90, 1.00)`) 다른 축이 멀리 떨어진 0 자리에 놓이고, 축 묶음 전체를 가운데로 맞추느라 그림이 화면 밖으로 밀린다. 0부터 시작하는 좌표로 그리고 눈금 글자만 실제 값으로 붙인다(2026-10-21 `ThreeDAxes` 곡면 시험)
- `from kit import *`는 manimlib 전체를 가져오면서 `log`(manimlib의 로거)도 덮어쓴다. `from math import log`를 그 앞에 두면 `log(0.5)`가 `'Logger' object is not callable`로 멈춘다. `math`에서 가져올 이름은 `from kit import *` 뒤에 둔다
- kit이 `W`, `H`(화면 픽셀 크기)를 내보낸다. 장면에서 같은 이름의 함수를 만들면 `px(W / 2, ...)`가 깨진다
- `Tex`는 LaTeX를 부른다. 이 환경에는 LaTeX가 없어 `Text`와 `DecimalNumber`만 쓴다
- 3b1b 설정의 글꼴 CMU Serif는 macOS에 없다
- `-w` 없이 부르면 창을 연다. `prerender.py`가 붙인다
