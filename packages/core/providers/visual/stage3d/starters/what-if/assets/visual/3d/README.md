# 3D 컷

what-if 스타일의 새 프로젝트에 복사하는 블록 3D 시작 파일이다. 수치 기준은 대본 스타일 `packages/core/templates/styles/what-if.json`, 공용 도구는 `packages/core/providers/visual/stage3d/README.md`를 따른다. 예시 컷(`c01_open`, `c02_body`, `c99_cta`)은 이 편의 컷으로 바꾼다.

| 파일 | 내용 |
|---|---|
| `plan.py` | 컷 표(`CUTS`)로 `plan.json`을 쓴다. 줄의 첫 컷은 그 줄의 말 시작(`speech_start`), 줄 안에서 나누는 컷은 적은 단어의 자막 시작에 둔다. |
| `shots.py` | 컷 장면 코드. 인물, 표정, 조명, 카메라는 `blocks.py`, 비행기와 탑승 계단 같은 세트는 `props_whatif.py`에서 온다 |
| `signs.py` | 간판, TV 속보, 표지판을 Pillow로 그린다. 영어판은 `en`을 붙여 같은 이미지를 영어로 그린다 |

`clips/`와 `tex/`의 결과물, `render/3d-build/`(구운 장면, Unity 프로젝트, 정지 화면, 로그)는 다시 만들 수 있다. 장면 코드, `plan.json`, 간판 코드는 남긴다.

## 만드는 순서 (저장소 루트에서)

승인된 대본으로 TTS와 정렬을 마쳐 장면 시각 `build/timeline.json`과 단어 시각 `build/captions.json`이 있어야 한다. 프로젝트 문서는 이 두 파일을 쓰지 않으므로 지금은 손으로 둔다(문서의 단어 시각으로 컷을 놓는 길은 `visual3d.render`다).

```sh
p=<프로젝트 폴더>
python3 $p/assets/visual/3d/plan.py
uv run --no-project --with pillow python $p/assets/visual/3d/signs.py $p/assets/visual/3d/tex   # 영어판은 끝에 en
packages/core/providers/visual/stage3d/render.sh --shots $p/assets/visual/3d/shots.py --plan $p/assets/visual/3d/plan.json \
    --build $p/render/3d-build --tex $p/assets/visual/3d/tex --stills 0.3,0.8
packages/core/providers/visual/stage3d/render.sh --shots $p/assets/visual/3d/shots.py --plan $p/assets/visual/3d/plan.json \
    --build $p/render/3d-build --tex $p/assets/visual/3d/tex --out $p/assets/visual/3d/clips
```

- 구도는 `--stills`의 정지 화면(`render/3d-build/stills/<컷>/`)으로 먼저 본다. 컷 하나만 다시 만들려면 render 명령 끝에 컷 이름을 붙인다.
- 영어판 프로젝트는 이 한국어판의 `shots.py`를 그대로 쓰고 자기 `plan.py`(영어 단어 번호)와 영어 간판(`signs.py ... en`)만 둔다.
- 자막 띠(y 1250~1470)에는 얼굴, 간판, 핵심 물체를 두지 않는다(화면 틀 `fullscreen`의 자막 띠).
