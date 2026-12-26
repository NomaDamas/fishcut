# 3D 무대 에셋 (Blender, Unity, CozyClay, toon3d)

Blender, Unity, CozyClay와 toon3d는 3D 무대 에셋의 컷을 만드는 도구다. 데몬 작업 `visual3d.render`(`apps/server/README.md`의 "3D 무대 작업")가 키트 컷 파일로 컷마다 투명 배경 클립을 그려 visual 트랙에 놓는다. 화면 틀 `fullscreen`에서는 화면 트랙(`trk_screen`)에 놓아 화면 끝까지 채운다. 어느 대본 스타일이 3D를 어떤 문장에 쓰는지는 그 대본 스타일(`packages/core/templates/styles/<id>.json`)이 정한다. `what-if` 대본 스타일의 새 프로젝트는 `./fishcut create --frame fullscreen --style what-if`로 시작한다.

화면과 제작 도구를 구분하는 기준, 최신 채택본 확인과 새 도구 연결의 완료 조건은 [시각 형식과 제작 도구](../../../../../.agents/skills/fishcut/references/visual-production.md)를 따른다. 아래 표는 현재 공용 코드의 연결 방식이다.

## 어느 쪽을 쓸까

| | 블록 3D (기본 Blender EEVEE) | CozyClay (브라우저 3D 무대) | toon3d (three.js 3D 무대) |
|---|---|---|---|
| 3D 무대 짓기 | 파이썬 함수(`blocks.py`)로 상자, 블록 인물, 방, 소품, 3D 글자를 쌓는다 | `cclay live` 명령(`cozyclay/cc.py`)으로 상자, 조형 소품, 마네킹, 글자를 놓는다 | 자바스크립트 3D 무대 파일(`Toon3D.shot`)로 소품 함수와 인물을 놓고 `update(t)`로 움직인다 |
| 인물 | 네모 머리 블록 인물, 얼굴 표정 6종 | 마네킹 2종(X Bot, Y Bot), 얼굴 없음, 색만 바꾼다 | 사무실 복장 3D 인물 1종. 표정은 연속 값(`setFace`: 입, 미소, 눈썹, 눈꺼풀, 시선). 상의, 머리색, 안경만 바꾼다. 또는 카메라를 보는 판에 그린 2D 인물(`figureCard`, 표정 8종, 옷과 모자를 바꾼다), 또는 블록 출연진 3종([복셀 출연진](#복셀-출연진-toon3dcast)) |
| 물건 쥐기 | `person`은 root, neck, shoulders, hips, knees만 돌려줘 손 IK가 없다 | IK 있음 | `gripSheet`로 종이와 카드를 두 손에 쥔다. 손가락과 엄지 관절이 있다(`setHand`) |
| 동작 | 시간 함수 애니메이션(`anim`), 팔다리 회전 | 모션 명세 컴파일(걷기 같은 스킬)과 QA 수치 | `kf`, 이징, `ikArm`. 3D 인물의 걷기 라이브러리는 없고, 2D 인물은 `walk`(앞, 옆)와 `blinkAt`이 있다 |
| 실제 화면 | 캡처를 모니터, 폰, 오락기 화면 텍스처로 붙인다(`screen`, `monitor`) | 3D 무대 속 초록 스크린에 영상을 합성한다(연구 기록) | 이미지를 `--tex`로 넘겨 카드나 돋보기에 붙인다. 글자는 Pretendard로 캔버스에 그린다 |
| 필요 설치 | Blender, Python 3, uv, ffmpeg. Unity 경로는 Unity도 필요 | CozyClay 배포판과 헤드리스 Chrome | 추가 설치 없음. 고정 HyperFrames와 ffmpeg로 돈다 |
| 기존 작업에서 관찰한 시간(일반 성능 보장 아님) | Unity. REA 한국어 14컷이 약 27초 | CozyClay 소개 쇼츠의 브라우저 캡처 프레임당 약 0.25초 | 프레임당 약 0.4초(아래 측정. 1080x1920, 이 절의 예시 4컷) |
| 잘 맞는 장면 | 개념, 비유, 흐름. 실제 캡처를 3D 무대에 올린 근거 장면 | 사람의 동선과 카메라 컷이 중요한 장면. 그 화면을 완성 영상으로 쓰거나 AI 영상 모델에 넘길 참고 영상으로 사용 | 얼굴 표정과 손에 든 물건이 함께 보여야 하는 장면, 물건이 찍히는 슬로모션 충격 장면 |
| 실례 | REA 한국어, 영어 편(옛 프로젝트, git 이력), 제목 카드 사막 배경(`packages/core/library/animations/title-cards/desert/`), what-if 모기 편(옛 프로젝트, 한국어와 영어, 24컷 세로 화면, git 이력) | CozyClay 소개 쇼츠(저장소 밖 연구 기록) | 도구 안의 예시(`toon3d/example/`, 도서 대출증 4컷. `toon3d/example/robe-tug/`, 칠한 그림체 1컷) |

시간은 서로 다른 3D 무대의 기록이라 직접 비교가 아니다.

블록 3D와 toon3d의 칠한 그림체는 고른 모듈을 데이터로 적어 만들 수 있고([블록 3D](#모듈로-컷-만들기-kit), [toon3d](#모듈로-컷-만들기-toon3dkit)), 그 밖에는 모든 쪽이 편마다 3D 무대 코드를 새로 짠다. REA는 컷 16종에 `shots.py` 845줄, CozyClay 소개 쇼츠는 세트와 컷에 약 600줄, toon3d 예시는 4컷에 약 150줄이었고 앞서 평가한 14컷 시험은 컷 507줄에 소품 255줄이었다. 공용 도구가 덜어 주는 것은 인물, 소품, 조명, 카메라, 렌더, 캡처처럼 다시 쓰는 부분이다.

**도구가 셋이라 드는 비용**: 문서, 검수와 화면 틀 연결을 세 도구에 대해 따로 챙겨야 한다. 어느 도구를 고를지는 [시각 형식과 제작 도구](../../../../../.agents/skills/fishcut/references/visual-production.md)의 표를 따른다.

## 컷의 카메라 계획

세 도구 모두에 적용한다. 컷마다 카메라를 정하기 전에 아래를 따진다.

- 잡는 크기(얼마나 보이나), 앵글(어느 높이와 방향에서 보나), 움직임(카메라가 어떻게 바뀌나)은 따로 고른다. 셋을 뭉뚱그리면 "더 가깝게"가 크기를 바꾸라는 뜻인지 카메라를 옮기라는 뜻인지 모르고, 컷을 고칠 때도 무엇이 결과를 바꿨는지 알 수 없다.
- 크기는 그 컷에서 시청자가 알아봐야 할 것으로 고른다. 어디서 누가 무엇과 있는지는 넓게, 손과 몸짓이 하는 일은 허리나 무릎 위로, 표정과 반응은 가깝게 잡는다.
- 클로즈업은 앞선 컷이 대상이 누구이고 어디 있는지 이미 보여 줬을 때 힘이 생긴다. 먼저 넓게 세우지 않으면 가까운 컷은 무엇에 대한 반응인지 알려 주지 못한다. 한 문장에 한 컷인 영상은 이웃한 컷이 같은 크기로 이어져 단조로워지기 쉬우니, 컷 순서대로 늘어놓은 정지 화면으로 크기가 바뀌는지 본다.
- 세로 화면은 아래쪽 자막 띠가 화면을 나눠 쓴다. 크기는 띠를 뺀 나머지 면적에서 판단한다. 가까운 컷일수록 얼굴과 핵심이 띠에 걸리기 쉽다. 위치 기준은 아래 블록 3D `### 함정`의 자막 레이어 항목을 따른다.
- 대상에 가까워지는 방법은 둘이다. 카메라를 옮기면(돌리) 앞뒤 사물의 상대 위치가 바뀌어 공간감이 생기고, 줌은 같은 자리에서 화각만 좁혀 배치는 그대로 두고 조인다. 공간을 느끼게 할지, 같은 구도를 조일지로 고른다.
- 도구마다 되는 범위가 다르다. 블록 3D(Blender, Unity)는 컷 하나에 렌즈 하나다. 키는 카메라 위치와 시선 대상만 받고(`blocks.py`의 `camera(keys, lens=24)`), Unity도 컷당 화각 하나에 프레임별 위치와 방향만 옮긴다(`export_unity.py`, `unity/ShotsUnity.cs`). 그래서 이동은 되지만 한 컷 안의 줌은 안 된다. 화각을 바꾸려면 컷을 나눠 컷마다 렌즈를 다르게 준다. CozyClay의 `cozyclay/cc.py` `key_camera`는 키마다 위치, 시선, 초점거리(`mm`)를 받는다. 키 사이에서 초점거리가 보간돼 줌이 되는지는 이 저장소에서 확인하지 않았다.

## 블록 3D

### 렌더러 선택과 현재 지원

새 블록 3D 키트 컷은 Blender에서 3D 무대를 짓고 EEVEE로 그린다. `./fishcut 3d render`의 기본값은 `--renderer eevee`다. 기존 Unity 영상과 같은 경로로 그리려면 `--renderer unity`를 쓴다. 프로젝트별 `shots.py`를 `render.sh`로 직접 그리는 작업은 계속 Unity를 쓴다.

데몬의 `visual3d.render`는 기본 모델 `blocks-eevee`(공급자 `blender-eevee`)를 쓴다. Unity 모델은 `blocks-kit`(공급자 `blender-unity`)이다. `visual3d.regenerate_cut`에서 `model`을 생략하면 해당 조각의 에셋에 기록한 모델을 유지한다. 기존 Unity 컷 한 개만 Blender로 바꾸려면 그 조각의 `segment_id`와 `"model":"blocks-eevee"`를 함께 준다. 렌더러를 바꾸면 그림자나 반투명 재질이 달라질 수 있으므로 대표 컷을 먼저 확인한다.

초기 모기 편은 Eevee와 Unity로 같은 3D 무대를 렌더해 비교했다. 당시 실행 조건과 그림자/반투명 차이는 저장소 밖 연구 기록에 있다. 기존 비교의 속도를 다른 3D 무대의 성능으로 일반화하지 않는다. Eevee로 후속 제작하려면 해당 프로젝트의 3D 무대 코드와 렌더 명령을 확인하고 대표 컷을 비교한다. 3D 무대의 생성/내보내기만 실행한 것을 Eevee 렌더 완료로 보고하지 않는다.

2026-10-24의 추가 비교 기록(`a53b8f3e`)은 같은 모기 입력의 `s05`(35프레임), `s07`(98프레임), `s22`(115프레임)를 25%, 50%, 75% 지점에서 뽑았다고 명시한다. 위 리서치 폴더에서 `./render_stills.sh 0.25,0.5,0.75 s05 s07 s22`로 Eevee 9장, `./unity/run.sh --stills 0.25,0.5,0.75 s05 s07 s22`로 Unity 9장을 만든 기록이다(Blender 5.2.2, Unity 6000.3.26f1 Built-in). `pair.py`는 컷마다 첫 표본만 고르므로 당시 `build/compare-representative.jpg`는 25% 표본 3쌍이지 18장 전체가 아니다. 당시 관찰은 s05에서 Eevee의 벽 그림자 가장자리가 더 부드럽고 Unity는 단단한 대각선 그림자를 보였으며, s07의 화면/소품과 s22의 노을 장면은 대체로 대응했다는 것이다. 이는 전체 동작 충실도나 일반 성능 순위를 뜻하지 않는다. 이 문서 갱신에서는 렌더하지 않았고, 비추적 `build/`의 해당 표본과 로그도 현재 작업 트리에 없어 그 관찰을 재검증하지 않았다. 현재 확인 가능한 결과물은 리서치의 기존 `compare_unity_pairs.jpg`(24컷)와 `compare_unity_crops.jpg`이며 추가 비교 표본과 구분한다.

### 프로젝트 안의 자리

| 위치 | 보관할 것 |
|---|---|
| `assets/visual/3d/` | 3D 무대 코드, plan, 재현에 필요한 텍스처와 출처 |
| `assets/visual/3d/clips/` | 최종 합성에 넣을 컷별 mp4(`--alpha`면 webm과 `manifest.json`) |
| `render/3d-build/` | Unity 프로젝트와 캐시, 구운 3D 무대, 중간 프레임, 구도 시안과 로그 |

새 작업의 `--build`는 `render/3d-build/`로 정하고, 제작 입력인 텍스처는 `--tex`로 명시한다. `assets/` 안에 중간 파일을 두면 렌더 입력 해시와 개인정보 검사에도 불필요한 프레임과 캐시가 들어간다. 기존 프로젝트를 다시 그릴 때는 저장된 출처의 경로부터 확인하고 다른 영상의 캐시를 일괄 이동하지 않는다.

### 필요한 것

- Blender 5.2.2(`blender`가 PATH에 있어야 한다. `brew install --cask blender`)
- Python 3.11 이상(`python3`), `uv`, ffmpeg. 앱은 동봉한 ffmpeg를 쓴다. `kit/cli.py`는 더 낮은 `python3`에서 키트를 읽기 전에 설치 안내를 내고 끝난다.
- Unity 경로에만 Unity 6000.3.26f1(Unity Hub로 설치, Built-in 렌더러)가 필요하다. 다른 버전은 `UNITY_VERSION`으로 지정한다.

### 프리비즈로 부르기 (`reference.previz`)

실사와 AI 영상 컷의 자리에 둘 대역 영상은 `./fishcut reference previz <id> --shots 5,21,8-10 --wait`(데몬 작업 `reference.previz`, `apps/server/README.md`)가 만든다. 컷마다 `analysis/previz/<run>/clips/<컷 id>.mp4`(1080x1920, 분석 묶음의 프레임 속도, 프레임 수는 `round(끝 * fps) - round(시작 * fps)`)가 나오고, 클립은 컷 길이 내내 움직인다. 어느 프레임도 붙잡지 않는다(#1588). 이 경로는 `visual3d.render`가 아니라 같은 능력(`visual_stage3d`)의 모델 `cozyclay-previz`를 쓴다. `visual3d.render`는 알파 webm을 문서의 조각으로 놓는데 프리비즈는 어느 컷에 쓸지를 부른 쪽이 정하기 때문이다.

세 단계로 만든다.

1. 읽기: 레퍼런스 영상에서 컷의 모든 프레임을 고정 ffmpeg로 읽어 `reference/python/previz_track.py`(uv 스크립트)가 MediaPipe 사람 자세, 손, 얼굴(VIDEO 모드)을 프레임마다, RT-DETR(COCO)과 OWL-ViT(열린 어휘) 물체 상자를 3프레임마다 잰다. 결과는 컷마다 시간별 JSON 하나(`fishcut.previz-track`)이고 데이터 폴더의 `cache/previz/tracks/`에 영상 바이트, 컷 범위, 프레임 속도, 스크립트, 규칙으로 캐시한다(`reference/previz-track-job.ts`). OpenCV 바퀴는 libav*를 담아 받지 않는다(스크립트 머리의 `override-dependencies`).
2. 장면 짓기: `reference/previz-motion.ts`(순수 TS, 장면 형식 `fishcut.previz-scene`)가 트랙을 장면으로 바꾼다. 사람 상자와 이어지지 않는 손은 거짓 손으로 버린다. 물체 라벨은 소품 라이브러리 `reference/previz-props.json`(직접 만든 조형 레시피, 정본 하나)의 소품이 되고 상자 트랙을 따라 키를 받는다. 손에 들린 물체는 손 뼈에 붙는다. 인물은 CozyClay의 최신 X Bot 리그를 쓰고 손목 목표를 프레임마다 잰 손에 둔다. 손만 보이는 컷은 찍는 사람이 카메라 뒤(또는 팔이 들어오는 화면 가장자리 너머)에 앉아 손만 화면에 든다. 손목이 팔 길이 밖이면 카메라 광선을 따라 당겨 화면 속 자리를 지킨다. 사람이 보이는 컷은 사람을 원점에 앉히고 머리가 잰 자리에 오도록 카메라를 푼다. 셀카(얼굴이 화면을 채우는 컷)는 얼굴 트랙으로 카메라를 풀어 눈이 레퍼런스의 눈 자리에 오게 한다(`camera.solve`, 리그를 읽어야 해서 프로그램 쪽이 푼다). 카메라는 기본 고정이고 rea-video가 손떨림이라 하면 작은 흔들림, 팬과 밀기는 그 위에 얹는다. 배경은 단서(벽 색, 창, 하늘, 초록)로 방, 창가, 바깥을 지으며 레퍼런스 픽셀은 쓰지 않는다. 숫자는 `reference/previz-rules.json`의 `track`, `scene`이 정본이다.
3. 그리기: `cozyclay/previz_job.py`가 스튜디오를 한 번 띄워 컷마다 3D 무대를 짓고(`cc.py`), 인물 동작을 `motion.compile`로 설치하고(거절되면 물체 키, 손가락, 앉기 순으로 덜어 내는 단계), 카메라 키를 CozyClay `shot` 하나에 60개 이하로 나눠 놓고, `capture --frames`를 120프레임씩 끊어 모든 프레임을 찍는다. 찍지 못한 프레임은 오류다. 손목 뼈를 `motion.sample`로 읽어 레퍼런스의 손목 자리와의 거리(`checks`)를 결과에 남긴다. 작업은 `previz.json`에 컷마다 읽은 종류, 물체, 트랙의 움직임, 단계(`rung`), 손목 오차와 이동량을 적는다.

- 필요한 것: uv, CozyClay 3.2.3 배포판(`~/.cache/shorts/cozyclay-3.2.3`, `studio.sh`가 pnpm으로 설치, 버전 정본은 `cozyclay/VERSION`)과 헤드리스 Chrome. MediaPipe 모델 세 개(Apache-2.0)는 처음 쓸 때 `previz-rules.json`의 고정 URL에서 받아 sha256을 확인한다. 2026-11-23 이 Mac에 3.2.3을 설치했다. 지우려면 `trash ~/.cache/shorts/cozyclay-3.2.3`.
- 시간(2026-11-20, 이 Mac, 일반 성능 보장 아님): 읽기는 프레임당 약 0.1~0.6초(R1 1369프레임 132초, R2 41컷 757프레임 약 7분, 첫 실행의 uv 설치 제외), 그리기는 프레임당 약 0.5초에 컷마다 장면 짓기와 동작 컴파일 몇 초.
- 사람이 눌러야 하는 CozyClay 명령(깊이 내보내기, 키프레임 묶음 내보내기는 `CONFIRMATION_REQUIRED`)은 쓰지 않는다.
- 한계: 물체는 바닥(y=0) 아래로 내려가지 못한다. 리그에 눈 뼈가 없어 셀카의 눈 자리는 머리 뼈에서 규칙의 거리로 잡는다. `motion.compile`의 `fps`는 24만 받으므로 동작 키의 프레임 번호를 그대로 쓰고 캡처는 장면의 fps로 묶는다. OWL-ViT base는 유리병처럼 투명한 물체를 자주 놓친다.

### 만드는 순서

아래 순서는 프로젝트별 `shots.py`를 `render.sh`로 직접 그릴 때 쓴다. 키트 컷 파일은 [모듈로 컷 만들기](#모듈로-컷-만들기-kit)를 따른다.

1. 프로젝트의 `assets/visual/3d/`에 `shots.py`와 `plan.json`을 둔다. 시작점은 REA의 `shots.py`다(방, 책상, 키보드, 폰, 노트북, 자물쇠, 케이블, 체크 표시, 별 터짐 같은 소품 함수가 있다). what-if 편은 [시작 파일](starters/what-if/assets/visual/3d/README.md)(`plan.py`, `shots.py`, `signs.py`, `script/sfx.json`)을 프로젝트에 복사해 시작한다. 세로 화면 전체(1080x1920)의 3D 무대 코드 예시는 옛 what-if 모기 편의 `shots.py`(git 이력. 침실, 거실과 TV, 아파트, 공장, 공항, 병동, 마을, 모기 떼)다. 3D 무대 코드는 에셋 예시이지 렌더 설정이 아니다.
2. `plan.json`에 화면 크기와 컷 목록을 적는다. `cues`는 컷 시작부터의 초이고, 컷 안에서 무엇이 언제 움직일지를 `shots.py`가 읽는다. 대본 단어 시각에서 뽑는 예는 REA의 `plan.py`다(`w:<단어>`는 그 컷 시작 뒤 처음 정렬된 단어).

    ```json
    {"w": 1080, "h": 900, "fps": 30, "shots": [{"shot": "desk", "frames": 75, "cues": {"tap": 1.2}, "opts": {}}]}
    ```

3. 구도를 정지 화면으로 먼저 본다. 컷마다 30%, 80% 시점의 PNG가 `<build>/stills/<shot>/`에 나온다.

    ```sh
    packages/core/providers/visual/stage3d/render.sh --shots <project>/assets/visual/3d/shots.py --plan <project>/assets/visual/3d/plan.json --build <project>/render/3d-build --tex <project>/assets/visual/3d/tex --stills 0.3,0.8
    ```

4. 영상을 뽑는다. `<out>/<shot>.mp4`가 컷마다 하나 나온다. 컷 이름을 뒤에 적으면 그 컷만 다시 만든다.

    ```sh
    packages/core/providers/visual/stage3d/render.sh --shots <project>/assets/visual/3d/shots.py --plan <project>/assets/visual/3d/plan.json --build <project>/render/3d-build --tex <project>/assets/visual/3d/tex --out <project>/assets/visual/3d/clips
    ```

5. 투명 배경 컷이 필요하면 `--alpha`를 더한다. Unity가 배경을 알파 0으로 지우고 RGBA PNG를 쓰며(가장자리는 곱해지지 않은 색으로 되돌린다), 컷마다 `<out>/<shot>.webm`(VP9, `yuva420p`, BT.709 태그)이 나온다. 같은 폴더에 `manifest.json`이 생기고 컷마다 `id`, `frames`, `fps`, `w`, `h`, `file`, `format`, `alpha`, `duration`, `sha256`, `recipe`(그 컷의 plan 항목과 크기, 프레임 속도, 형식의 해시)를 적는다. 컷 이름을 뒤에 적어 다시 만들면 그 컷의 항목만 바뀌고 나머지는 남는다. `--manifest <file>`로 위치를 바꾸거나 mp4에도 목록을 쓸 수 있다. 배경 세트의 바닥과 벽은 그대로 그려지므로 소품만 남기려면 바닥과 벽이 없는 배경 세트를 쓴다(kit의 `void`). 반투명(`alpha < 1`) 면이 빈 배경 위에 있으면 Standard 셰이더의 섞기 때문에 알파가 제곱만큼 옅어진다. WebM 알파는 ffmpeg 기본 vp9 디코더가 버리므로 확인할 때는 `-c:v libvpx-vp9`로 디코드한다. 인코딩과 목록은 `clips.py`이고 시험은 `packages/core/providers/visual/stage3d/tests/test_3d_clips.py`다(실제 EEVEE 렌더 시험은 `FISHCUT_3D_SMOKE=1`, 기존 Unity 렌더 시험은 `FISHCUT_3D_SMOKE=unity`로 돌린다). 3D 공급자(`packages/core/providers/visual/`)가 이 경로를 `--alpha --manifest`로 부른다.

`render.sh`는 컷마다 Blender를 띄워 `shots.py`로 3D 무대를 짓고 `scene.json`으로 굽는다(네 개씩 병렬). 그다음 Unity가 `unity/ShotsUnity.cs`로 같은 3D 무대를 다시 쌓아 PNG를 쓰고, ffmpeg가 컷마다 인코딩한다. 컷 mp4는 BT.709 색 행렬/원색/전달 특성과 TV(제한) 범위로 인코딩한다. Unity 프로젝트는 `<build>/unity/ShotsUnity`에 처음 한 번 만든다. 로그는 `<build>/logs/`다.

### `shots.py`가 지킬 것

`render.sh`는 Blender 안에서 `shots.py`를 아래 인자로 부른다.

| 인자 | 뜻 |
|---|---|
| `--shot` | 지을 컷 이름 |
| `--frames`, `--w`, `--h` | 프레임 수와 화면 크기 |
| `--cues`, `--opts` | `plan.json`의 그 컷 값(JSON) |
| `--tex` | 텍스처 폴더. 실제 캡처 PNG를 여기 두고 `screen(name, loc, width, "<확장자 뺀 파일 이름>")`으로 붙인다 |
| `--font` | 3D 글자 글꼴(기본 `packages/core/library/fonts/Pretendard-ExtraBold.otf`) |
| `--lib` | 이 폴더. `sys.path`에 넣고 `blocks`와 `export_unity`를 가져온다 |
| `--export` | 구운 3D 무대를 쓸 폴더. 마지막에 `export_unity.export(N, ARGS.export)`를 부른다 |

인자를 읽은 뒤 `blocks.N, blocks.W, blocks.H, blocks.TEX, blocks.FONT`를 정하고 `from blocks import *`로 도우미를 쓴다. REA `shots.py`의 머리 부분(인자 읽기부터 `from blocks import *`까지)이 그대로 본보기다.

### 인물 (`blocks.person`)

`person(name, loc, rz, skin=, hair=, shirt=, mood=, lashes=False, head="print")`는 what-if AutoRAG 편에서 올린 인쇄형 머리를 쓴다(#845). 머리는 16px 그림 여섯 면(정면 얼굴, 양옆, 뒤, 위, 아래)이고, 머리카락이 옆과 뒤를 감싼다.

- `skin`, `hair`는 `SKIN`, `HAIR` 표의 키(`light`, `tan`, `dark` 등)나 hex다. 볼, 옆 얼굴, 뒷목과 팔다리는 같은 hex로 칠해 정면, 3/4, 옆 어디서 봐도 얼굴과 팔 색이 같다. 어두운 피부에서는 입, 코, 눈꺼풀을 밝게 바꿔 대비를 지킨다.
- `mood`는 `MOODS`의 여섯 감정(`open`, `smile`, `joy`, `shock`, `sad`, `sleep`)이다. 다른 값은 `ValueError`다. 눈썹, 눈 하이라이트, 입 모양, 볼터치가 감정마다 다르다.
- `face_swap(p, mood, t0)`는 `t0`초부터 얼굴을 다른 감정으로 바꾼다(앞에 띄운 두 번째 얼굴판이 그 시각에 나타난다).
- `head="flat"`은 예전 상자 머리와 8x8 얼굴판이다. 물체를 만드는 순서가 예전과 같아, 옛 모양을 그대로 다시 그려야 하는 기존 편이 쓴다. `face_swap`은 인쇄형 머리에서만 된다.
- 캐리어는 `suitcase(p, color)`다.

### 모듈로 컷 만들기 (`kit/`)

컷을 코드 대신 데이터로 적어 만든다. 이 절은 Blender 백엔드이고, 칠한 그림체는 같은 명령과 `module.json` 계약을 쓰는 toon3d 백엔드([toon3d 모듈](#모듈로-컷-만들기-toon3dkit))다. 카메라, 모션, 재질과 세계, 소품, 배경 세트를 각각 고르고 키트에서 조합을 검사한 뒤 선택한 렌더러로 그린다. 고른 값이 그림을 정하고, 3D 무대 코드를 새로 짤 필요가 없다. 편마다 고유한 3D 무대가 필요하면 지금처럼 프로젝트 `shots.py`를 쓴다. 기존 프로젝트의 `shots.py`와 `blocks.py`는 이 경로와 무관하게 그대로 돈다.

```sh
./fishcut 3d list [--kind camera|motion|look|prop|stage] [--backend blender|toon3d] [--json]   # 목록. --json은 에디터가 읽는 module.json에 backend를 더한 것
./fishcut 3d check                                                  # 모든 백엔드의 모듈 검사. Blender나 브라우저 없이 돌고 ./fishcut test에 들어 있다
./fishcut 3d render <cuts.json> --out <dir> [--renderer eevee|unity] [--build <dir>] [--stills 0.25,0.5] [--only <id> ...] [--dry-run] [--alpha] [--manifest <file>]
```

`fishcut 3d`는 CLI의 명령이라 앱의 `fishcut`에도 있다(#2281, `apps/cli/README.md`의 「3D 키트 명령」). 앱이나 체크아웃의 `kit/cli.py`를 PATH의 `python3`로 실행하며, 데몬의 3D 공급자와 같은 조건이다. `list`, `check`는 Python만 있으면 된다.

`render`는 모든 컷을 먼저 검사하고, 백엔드가 쓰는 프로그램(EEVEE는 `uv`와 `blender`, Unity는 `uv`, toon3d는 `node`)이 PATH에 있는지 본 뒤(없으면 그리기 전에 이름과 설치 방법을 알리고 끝난다, `--dry-run`은 보지 않는다), 글자 텍스처를 그리고(`kit/labels.py`, Blender의 Python에는 Pillow가 없다) Blender EEVEE로 그린다. `--renderer unity`를 주면 `render.sh`를 부른다. 컷 파일 예시는 `kit/examples/combos.json`이다. `check`는 렌더 없이 모듈만 보는 정적 검사라서 렌더한 컷의 연속 프레임 움직임(떨림, 긴 정지, 튐)은 `./fishcut motion <mp4>`가 따로 본다(`.agents/skills/fishcut/references/visual-production.md`의 「3D 움직임과 접촉 검수」). 바리에이션 32컷을 데이터로 옮긴 `kit/examples/variations.json`은 특정 영상의 문구와 마크 좌표가 들어 있어 비공개 저장소에만 있다.

```json
{"w": 1080, "h": 1920, "fps": 30, "defaults": {"params": {"motion": {"tag": "최신"}}},
 "cuts": [{"id": "shot1", "frames": 90, "prop": "mug", "motion": "domino", "camera": "orbit", "look": "neon", "stage": "desk",
           "params": {"prop": {"steam": false}, "motion": {"spacing": 0.6}}, "cues": {}, "seed": 0}]}
```

- 편집기(#837)는 3D 컷 조각을 고르면 이 `module.json`으로 배경 세트, 카메라, 모션, 재질, 소품 고르기와 값 칸을 만든다(이름은 화면 언어의 `name.ko`나 `name.en`). 값을 바꾸면 기록 한 칸이고 렌더는 "다시 만들기"를 누를 때만 돈다. 다시 만들기 전에 데몬이 `render --dry-run`으로 그 컷을 이 키트에 검사받는다. 기본 재질과 카메라는 `kit/defaults.json` 하나에 있고 `registry.py`와 편집기가 같이 읽는다. 렌더한 클립은 공급자, 모델, 키트 코드, 사용한 모듈 파일과 컷 값을 포함한 캐시 키로 구분한다(`packages/core/providers/visual/stage3d-kit.ts`).
- `id`, `frames`, `prop`, `motion`만 필수다. 컷 id는 파일과 폴더 이름, 명령 인자가 되므로 `../cut-id.json`의 규칙(영문자, 숫자, `_`, `-`만, 64자까지, `-`로 시작 못 함)을 따라야 한다. `render.sh`의 컷 이름, `clips.py`, 3D 공급자도 같은 파일을 읽는다. `look`을 빼면 `block`(제품 기본값), `camera`를 빼면 `static`, `stage`를 빼면 모션의 `default_stage`다.
- `params`는 종류별로 나뉜다. `defaults.params`는 그 값을 받는 모듈에만 들어간다. 없는 값 이름과 범위 밖 값은 거절한다.
- `cues`는 컷 시작부터의 초이고 모션의 `module.json`에 적힌 이름만 받는다. 모듈은 3초 기준으로 쓰여 있고, 다른 길이의 컷에서는 비례해서 늘거나 준다. 김(steam)처럼 드라이버로 도는 것은 프레임 기준이라 같이 늘지 않는다.
- 글자는 전부 컷 값이다. 모듈 기본값은 중립 문구이고 특정 영상의 문구를 모듈에 적지 않는다(`packages/core/providers/visual/stage3d/tests/test_3d_kit.py`가 막는다).

모듈 하나는 폴더 하나이고 폴더 이름이 id다. `cameras/`, `motions/`, `looks/`, `props/`, `stages/` 아래에 폴더를 더하면 목록에 나오고, 지우면 사라진다. 중앙 목록은 없다.

| 파일 | 내용 |
|---|---|
| `module.json` | `id`(폴더 이름과 같아야 한다), `kind`, `name`과 `description`(`ko`, `en`), `params`(`type`, `default`, `label`, 숫자는 `min`, `max`, 종류는 `enum`), 선택 `cues`, `requires`, `provides`, `textures`. 배경 세트는 `area`, 소품은 `size`, 모션은 `default_stage`. Python 없이 읽을 수 있는 데이터다 |
| `module.py` | 진입점 하나. 카메라 `path(ctx, subject, params)`, 모션 `build(ctx, params)`, 재질 `make(ctx, params)`, 소품 `build(ctx, inst, params)`, 배경 세트 `build(ctx, params)`. Blender 안에서만 돈다 |

종류끼리는 `kit/runtime.py`의 작은 계약으로만 만난다. 순서는 재질, 배경 세트, 모션(소품은 모션이 `ctx.spawn`으로 짓는다), 카메라다.

- **재질**(`BaseLook`)이 모든 재료와 모양을 소유한다. 배경 세트는 `slab`, `table`, 소품은 `box`, `cyl`, `card`, `screen`을 부르고 재료를 직접 고르지 않는다.
- **배경 세트**는 `Area`(a는 화면 오른쪽, b는 카메라에서 멀어지는 쪽), 기본 시점, 조명, 이름 붙은 지점(`door`, `aside`)을 돌려준다. 모션은 세계 좌표 대신 이 `Area`를 쓴다.
- **소품**은 발바닥을 원점으로, -Y를 정면으로 짓는다. 크기는 `module.json`의 `size`이고 모션이 준 칸에 맞춰 줄어든다. 모션을 모른다.
- **모션**은 소품이 무엇인지 모르고 인스턴스를 놓고 움직인 뒤 `Subject`(중심, 초점, 순간 `reveal`과 `impact`, 있으면 탈 것과 주인공 틀)를 돌려준다.
- **카메라**는 `Subject`만 읽는다. 3D 무대 좌표를 모른다. 컷 하나에 렌즈 하나이고 렌즈는 배경 세트가 정한다(한 컷 안의 줌은 위 카메라 계획의 제약 그대로다).

조합이 정직하게 안 되면 `requires`로 선언한다. `compose`와 `render`가 렌더 전에 거절하고 무엇이면 되는지 알려 준다.

| 조합 | 결과 | 이유 |
|---|---|---|
| `pass-through` x 문 없는 배경 세트 | 거절. `room`만 된다 | 지나갈 문이 있어야 한다 |
| `as-object` x `tower-collapse` 외 모션 | 거절 | 카메라가 탈 물체를 내주는 모션이 하나다 |
| `snorricam` x `tower-collapse`, `tornado` 외 모션 | 거절 | 주인공 틀이 있어야 한다 |
| `flip` x 카드가 아닌 소품 | 거절. `file`만 된다 | 뒤집어 드러낼 뒷면이 없다 |
| 격자 모션(`domino`, `pop`, `explode`, `magnet`, `drop`, `ripple`, `tornado`, `flip`) x `room`, `turntable` | 거절. `desk`, `void`만 된다 | 동작 면적이 4.5 x 5.0 이상 필요하다. 줄여서 그리면 읽히지 않는다 |
| `tower-collapse` x `turntable` | 거절 | 무너진 파일이 놓일 폭이 없다 |

새 조합을 렌더해 눈으로 확인한 한계는 다음과 같다. 거절하지 않고 그대로 나온다.

- **`voxel`**: 상자마다 소품 격자의 정육면체 껍데기로 다시 짓는다. 칸이 소품 높이의 1/24이고 인스턴스가 많으면 1/8까지 거칠어진다(정육면체마다 실제 면이라 내보내는 3D 무대가 커진다). 칸보다 얇은 부분은 한 칸 두께로 뭉툭해지고, 글자는 그리지 않는다. `cube-mark`를 여럿 깔면 모양이 뭉개진다.
- **`neon`**: 어두운 몸체에 발광 모서리다. 소품의 색은 모서리 색상으로만 남는다. 블룸이 없어 빛 번짐은 흐린 면을 겹친 것이고, 얇은 소품은 선으로만 읽힌다.
- **`paper`**: 색과 무광만 바뀌고 소품은 입체 그대로다. 납작하게 오린 종이가 되지는 않는다.
- **`clay`**: 평면 음영이라 둥근 모서리가 곡면이 아니라 면 몇 개로 보이고, 글자 대신 눌러 찍은 줄이 들어간다.
- **눕는 모션**(`explode`, `ripple`, `tower-collapse`의 떨어진 줄): 3D 소품은 뒤로 눕는다. 앞뒤가 다른 소품은 바닥 면이 보인다(`librarian`은 회색 판처럼 보인다).
- **`domino`**: 두께가 있는 소품은 모서리를 넘어 구르는 근사다. 충돌 계산은 없다. 간격은 소품 두께에 맞춰 자동으로 벌어진다.
- **`tornado`**: 궤도 뒤쪽 소품은 흰 뒷면이 보인다.
- **`as-object` x `desk`**: `tower-collapse`는 `room`에 맞춘 움직임이라 `desk`에서는 주인공 위의 표가 화면 위로 잘린다.
- **`magnet`**: 벽이 세계 X축을 따른다. 3/4 시점에서 비스듬히 보이는 것이 승인된 구도다.

### 모듈 더하기

1. 비슷한 폴더를 복사하고 폴더 이름과 `module.json`의 `id`를 같게 고친다. `./fishcut 3d check`로 확인한다.
2. `module.py`의 진입점을 고친다. 재료나 세계 좌표를 직접 쓰지 말고 위 계약을 쓴다. 소품은 `ctx.look`으로 짓고, 카메라는 `subject`만 읽는다.
3. 글자가 필요하면 `module.json`의 `textures`에 스타일(`file`, `file-hero`, `tag`, `board`, `clock`, `screen`)과 값 이름을 적는다. 새 스타일은 `kit/labels.py`에 그림 함수를 더하고 `registry.py`의 `TEXTURE_STYLES`에 이름을 더한다. 폴더 하나로 끝나지 않는 유일한 경우다.
4. 안 되는 조합은 `requires`로 선언한다. 재질 두세 개와 다른 모션 하나로 `--stills`를 렌더해 눈으로 본다.

### 공용 소품: what-if (`props_whatif.py`)

`blocks.py`가 상자, 인물, 재질, 조명 같은 원시 도우미라면 `props_whatif.py`는 what-if 모기 편이 쓰던 세트와 소품이다. `blocks.py`의 함수만 쓰므로 Blender 안에서만 돌고, 단위 시험(`packages/core/providers/visual/stage3d/tests/test_3d_tools.py`)은 `blocks`를 기록용 대역으로 바꿔 Blender 없이 돌린다. 옛 모기 편 한국어판과 영어판이 같은 `shots.py`로 이 파일을 썼다.

| 도우미 | 만드는 것 |
|---|---|
| `mosquito(name, scale, belly)` | 상자 몸통과 다리, 날개 드라이버. `belly="fat"`이면 노란 배 |
| `swarm(n, center, radius, ..., seed)` | 드라이버로 도는 모기 떼. 키프레임이 들지 않는다 |
| `bedroom(night, mood, net, lamp_on)` | 침대, 자는 사람, 창, 협탁. 램프로 뻗는 왼팔의 어깨 빈 물체를 돌려준다 |
| `setup_light_night()` | 밤 침실의 달빛 조명(해 하나, 점광 둘) |
| `living_room()` | 소파, TV(`tv_news` 간판), 화분 |
| `outdoor(ground, size)` | 풀, 사바나, 눈, 아스팔트 바닥 |
| `tree(loc, kind, h)` | 둥근 나무, 아카시아, 잎 없는 나무 |
| `hut(loc, r)` | 마을의 원통 오두막 |
| `airport()` | 공항 바닥, 유리창, 비행기 |
| `savanna(sky_sunset)` | 사바나 바닥, 아카시아, 오두막, 언덕 |
| `BX`, `BY`, `HEAD` | 침대 중심과 자는 사람 머리 위치. 모기 궤도와 카메라가 기준으로 쓴다 |
| `airplane(name, loc, scale, tail, rz, gear)` | 동체, 날개, 꼬리, 창문 줄, 바퀴가 있는 여객기(what-if AutoRAG 편, #845) |
| `parked_jet(door_x, y, z, scale, tail)` | 앞문이 `door_x`에 오게 세운 여객기. `(root, side_y, sill)`로 동체 옆면 y와 문턱 높이를 준다 |
| `boarding_stairs(door_x, y, sill, steps, run, width, truck)` | 문턱까지 오르는 탑승 계단 트럭. `{"foot", "landing", "z"}`의 `z(x)`로 계단 위 발 높이를 준다 |
| `rail(name, p0, p1, w, mat)` | 두 점을 잇는 난간 막대 |

새 편이 쓰려면 `shots.py`의 인자 읽기와 `blocks.N, W, H, TEX, FONT` 설정이 끝난 뒤에 가져온다.

```python
sys.path.insert(0, str(Path(ARGS.lib).resolve()))   # blocks를 가져오기 전에 하는 줄
import props_whatif
from props_whatif import bedroom, mosquito, savanna, swarm, tree

rng = random.Random(ARGS.shot)
props_whatif.rng = rng        # tree()의 잎 색은 이 컷의 난수열에서 뽑는다
```

- 카메라 센서처럼 편마다 다른 것은 소품에 두지 않는다. 모기 편은 `shots.py`가 `camera()`를 감싸 세로 센서(`sensor_fit = "VERTICAL"`)를 맞춘다. 컷마다 다른 난수 씨앗(`rng`)과 간판 경로(`--tex`)도 `shots.py`와 `plan.json`이 정한다.
- 소품은 물체를 만드는 순서와 난수를 뽑는 순서까지 그대로다. 순서를 바꾸면 같은 컷이 다른 3D 무대로 구워지므로, 고친 뒤에는 모기 편 두 편을 `./fishcut export --out <새 파일>`로 다시 그려 `./fishcut compare`로 이전 렌더와 비교한다.
- 간판과 TV 화면은 소품이 이름으로 부른다(`tv_news` 등). 그 이미지는 프로젝트의 `--tex`에 있어야 한다.
- 새 what-if 편에서만 쓰는 3D 무대는 소품에 넣지 않고 그 편의 `shots.py`에 둔다. 두 번째 편이 같은 소품을 쓰기 시작할 때 이 파일로 올린다.

### 함정

- `pixel_image`(`tex_noise`, `tex_wallpaper`, 하늘 그라데이션, 얼굴 그림 등)는 받은 선형 색을 sRGB로 바꿔 저장한다(#845). Blender가 만든 8비트 이미지는 값이 그대로 바이트로 저장되고 Unity가 sRGB로 읽기 때문에, 예전에는 생성 텍스처가 지정한 hex보다 어둡고 진했다. 그래서 #845 이전에 구운 컷을 다시 그리면 생성 텍스처가 밝아진다. 3D 무대 코드에서 직접 sRGB로 바꿔 넣던 우회(예: what-if AutoRAG 편의 `_srgb`)는 이제 두 번 바뀌므로 지운다.
- 화면 재질의 발광을 크게 주면 흰 캡처가 조명과 더해져 하얗게 날아가고, 그 위의 반투명 형광펜이 보이지 않는다. 캡처 화면은 발광 0.45, 형광펜은 발광 없는 반투명 노랑이다.
- Unity `fieldOfView`는 세로 시야각이다. Blender 카메라를 가로 센서에 맞추므로 `export_unity.py`가 화면비로 바꾼다.
- 현재 HyperFrames `fullscreen`(1080x1920)의 투명 자막 레이어는 y 1250~1470이다. 중요한 것은 그 위에 오도록 세로 카메라의 시선을 낮추고, `--stills`로 뽑은 정지 화면에 자막 영역을 그려 확인한다. 기존 REA HyperFrames 화면의 자막 띠(높이 약 67~77%)와 높이 67% 위에 핵심을 두는 구도는 그 프로젝트의 예시이지 모든 HF 틀의 기본값이 아니다.
- 키보드 앞 인물을 계속 치게 두지 않는다(2026-10-20 결정). 큐에 한 번만 누르고 효과음도 한 번이다.
- 컷마다 0.4초 안팎 여유를 더 뽑는다. 전환이 다음 컷 앞부분을 쓰므로 길이가 딱 맞으면 프레임이 모자란다(REA `plan.py`의 `MARGIN`).
- 컷 mp4는 BT.709로 인코딩한다(`render.sh` 4단계의 `-colorspace bt709` 등). 색 정보 없이 묶은 컷은 BT.709로 읽는 합성을 지나면 원본 PNG보다 최대 8단계 어긋난다(모기 편 s22의 빨강 239가 231로). 프레임을 손으로 다시 묶을 때도 같은 옵션을 준다.
- 한 물체의 `location`에 키프레임(`key`)과 드라이버(`drive`)를 함께 걸지 않는다. Blender가 가끔 한 프레임의 키프레임 값을 이전 프레임 값으로 구워, 물체가 그 프레임에서 멈췄다가 튄다. 모기 편 s22는 같은 컷을 다섯 번 내보내 네 번, 매번 다른 프레임에서 생겼고, `export_unity.py`가 평가된 물체(`evaluated_get`)를 읽게 바꿔도 여섯 번 중 두 번 생겼다. 드라이버를 부모 빈 물체(`empty`)로 옮기면 여덟 번 모두 생기지 않았다.
- 같은 물체의 같은 속성(다른 성분이어도)에 키프레임(`key`)과 드라이버(`drive`)를 함께 걸면 `blocks.py`가 내보내는 단계에서 `ValueError`를 낸다(PR #456). 드라이버를 부모 빈 물체로 옮긴다.
- 이 Mac의 `/bin/bash`는 3.2라 `set -u`에서 빈 배열을 펼치면 멈춘다. 감싸는 스크립트는 `${arr[@]+"${arr[@]}"}`로 넘긴다.

## CozyClay

[CozyClay](https://github.com/NomaDamas/CozyClay)는 NomaDamas의 브라우저 3D 프리비즈 도구다(AGPL-3.0). 이 저장소는 배포판을 명령줄로 부를 뿐 코드를 담지 않는다.

소개 쇼츠처럼 CozyClay 화면에 나레이션, 자막과 음악을 합쳐 전체 화면 완성 영상으로 쓸 수 있다. AI 영상 생성은 그다음에 선택할 수 있는 별도 경로다.

### 다른 도구와 연결

- CozyClay 3.0.2 설치본(2026-11-04 확인)의 `asset.import`는 GLB, OBJ, FBX를 mesh 소품으로 가져오는 입력을 지원한다. Blender 등에서 만든 가구와 배경을 연결할 수 있는 API 계약이지, 이 저장소에서 실제 mesh import/render를 완료했다는 뜻은 아니다.
- MCP의 `import_mesh`는 연결된 편집기가 필요하다(memory-only MCP에서는 거부). 예시는 `import_mesh({"path":"/tmp/cube.obj","name":"cube.obj","clay":true,"x":0,"z":0,"height":1})`이다. `path`는 읽을 수 있는 로컬 경로이며 `file://`와 `~/`를 허용한다. MCP가 파일을 읽고 `asset.import`의 `source`에 data URL로 전달한다. `clay: true`는 원래 재질을 무광 clay로 바꾸며, `height`는 미터 단위 높이다.
- CLI 경로도 연결된 편집기가 필요하다. `studio.sh start`가 출력한 `CCLAY` 실행 경로로 호출하며 `<BASE64>`에는 OBJ 파일 바이트의 base64 문자열을 넣는다. 명령 인자의 키는 `source`, `name`, `placeAs`다(`dataUrl`은 내부 전달용이다).

    ```sh
    "$CCLAY" live run asset.import --args '{"source":"data:model/obj;base64,<BASE64>","name":"cube.obj","placeAs":"mesh","x":0,"z":0,"height":1,"clay":true}'
    ```

- 소스 파일의 상한은 32 MiB다. GLB는 측정 가능한 `POSITION` accessor의 `min`/`max`가 있는 비압축 파일이어야 하며 Draco/meshopt 압축은 거부한다. OBJ는 측정 가능한 `v` 정점이 필요하다. ASCII FBX는 `FBXVersion` 7000 이상으로 식별하고 binary FBX는 헤더로 식별한 뒤 FBXLoader로 읽으며, FBX도 측정 가능한 형상이 필요하다. 가져온 mesh는 파일 바이트의 SHA-256 기반 `mesh-*` 자산으로 저장된다.
- 근거는 CozyClay 3.0.2 설치본의 `mcp/tool-handlers.mjs`, `mcp/mesh-file.mjs`, `bin/live/cli.mjs`, `src/commands/objects.js`, `src/domains/objects.js`, `src/mesh-sniff.js`, `src/scene-mesh.js`, `src/scene-fbx.js`, `src/scene-assets.js`다. 이 문서 갱신에서는 이 소스만 확인했으며 스튜디오 조작, mesh import, capture, render는 실행하지 않았다. 따라서 mesh 경로는 **설치본 소스 확인** 상태이고 실제 표면 표현과 동작은 미검증이다.
- 소품 가져오기는 임의 캐릭터를 기존 걷기/포즈/IK에 연결하는 기능과 다르다. 기본 마네킹 이외의 캐릭터는 뼈대와 동작 호환성을 따로 확인한다.
- 현재 이 폴더의 연결은 `cclay live` 3D 무대 구성과 브라우저 프레임 캡처다. CozyClay의 3D 무대/재질/인물 동작/카메라를 Blender/Eevee로 옮기는 변환기는 포함하지 않는다.
- 외부 영상 모델에는 그 모델이 지원하는 참고 이미지나 영상을 넘긴다. 내보내기 준비와 서비스 호출/결과 검수는 구분한다.
    - 이 경로를 쓸 때의 원칙이다. 이 저장소가 끝까지 실행해 검증한 경로가 아니다. 참고 영상은 카메라 경로, 프레이밍, 동작 타이밍을 빌리는 입력이다. 마네킹은 그 움직임을 보여 주는 대역일 뿐 최종 외형을 정하지 않는다. 인물, 소품, 장소의 모습은 이미지 참조가 정한다.
    - 입력마다 맡은 일을 프롬프트에 적는다. 영상의 어느 마네킹이 어느 인물인지, 영상에서 따를 것(움직임, 구도)과 따르지 않을 것(마네킹의 모습, 배경)을 구분해 쓴다. 역할을 적지 않으면 모델이 영상의 외형까지 가져올 수 있다.
    - 유료 호출의 승인은 아래 `### 지킬 것`을 따른다.

### 만드는 순서

1. 스튜디오를 띄운다. 처음에는 `~/.cache/shorts/cozyclay-<cozyclay/VERSION>`(지금 3.2.3)에 pnpm으로 설치하고, 편집기 탭을 헤드리스 Chrome으로 연다. 마지막 줄의 `export`를 셸에 적용한다.

    ```sh
    packages/core/providers/visual/stage3d/cozyclay/studio.sh start   # export CCLAY=...
    ```

2. 3D 무대를 짓는다. 프로젝트 스크립트에서 `cozyclay/cc.py`를 가져와(인자는 `--args-file`로 넘긴다. 긴 레시피도 명령줄 길이에 걸리지 않는다) `cc.run("scene.create")`, `cc.arrange([cc.box(...)])`, `cc.sculpt`, `cc.text`, `cc.cast`, `cc.compile_take`, `cc.new_shot`, `cc.key_camera`를 부른다. 본보기(세트 `sets.py`, 연기와 카메라 `shots.py`)는 저장소 밖 연구 기록에 있다.
3. 컷 카메라로 프레임마다 찍어 mp4로 묶는다(기본 24fps, `FPS`로 바꾼다).

    ```sh
    packages/core/providers/visual/stage3d/cozyclay/capture.sh <첫 프레임> <끝 프레임> <out.mp4>
    ```

4. 끝나면 `studio.sh stop`.

### 스튜디오는 Mac 한 대에 하나다 (잠금)

스튜디오의 라이브 허브는 `127.0.0.1:5184` 하나라 두 작업이 동시에 스튜디오를 쓰지 못한다. 프리비즈 작업(`cozyclay/previz_job.py`)은 `studio.sh start` 전에 잠금(`cozyclay/studio_lock.py`)을 잡고 `studio.sh stop` 뒤에 푼다. 부른 쪽(리메이크 Proof, 직접 `reference previz`, 다른 데이터 폴더)은 아무것도 감싸지 않는다. 먼저 잡은 작업이 있으면 뒤에 온 작업은 기다린다.

- 잠금은 `$HOME/.cache/fishcut-cozyclay-studio.lock` 파일의 배타 `flock`이다(`COZYCLAY_STUDIO_LOCK`으로 바꾼다). 데이터 폴더 밖이라 이 Mac의 모든 실행이 같은 잠금을 만난다. 기존 `scripts/proof/lib/with-heavy-lock.sh`(`fishcut-heavy.lock`)와는 별개이고, 그 무거운 잠금으로 감싸도 되지만 필요하지 않다.
- 주인이 죽으면 커널이 잠금을 놓으므로 죽은 작업이 뒤 작업을 막지 않는다. 파일에 적힌 주인 pid가 없으면 "stale lock" 줄을 남기고 이어받는다.
- 기다리는 시간은 `COZYCLAY_STUDIO_LOCK_TIMEOUT`초(기본 3600)다. 넘으면 주인 pid와 명령을 적은 오류(`StudioLockTimeout`)로 실패한다.
- `studio.sh`를 손으로 부를 때는 이 잠금이 없다. 작업이 도는 중이면 `studio.sh stop`을 부르지 않는다.

### 확인한 시간과 함정

2026-11-04에 Mac 한 대에서 `studio.sh start`, 상자 둘과 컷 하나를 짓는 최소 3D 무대, `capture.sh 0 23`, `studio.sh stop`을 끝까지 돌렸다. 1080x1920, 24프레임 mp4가 나왔고 첫 프레임과 마지막 프레임에서 빨간 블록과 다가가는 카메라를 눈으로 확인했다(증거는 #385). 설치본이 캐시에 있는 상태의 시간이며 처음 pnpm 설치 시간은 재지 않았다. 일반 성능 보장이 아니다.

| 단계 | 걸린 시간 |
|---|---|
| `studio.sh start` (스튜디오, 헤드리스 Chrome, 편집기 연결 대기) | 약 2~3초 |
| 3D 무대 짓기 (`cc.py`, 최소 3D 무대) | 약 3초 |
| `capture.sh 0 23` (24프레임) | 약 9초(프레임당 약 0.4초) |
| `studio.sh stop` | 0.1초 미만 |

- 시작 전에 5184, 5180, 9333이 비었는지 `lsof -nP -iTCP:<포트> -sTCP:LISTEN`으로 본다. 다른 세션의 스튜디오가 5184를 잡고 있으면 그 세션이 내릴 때까지 기다린다. 이 확인 중에도 다른 세션이 스튜디오를 새로 띄운 일이 있었다.
- `studio.sh start`의 `export CCLAY=...`는 마지막 줄이다. `eval "$(... | tail -1)"`로 받고, 같은 셸에서 `capture.sh`를 부른다. 앞의 `live: waiting for ...` 줄은 정상 출력이다.
- `capture.sh`는 macOS 기본 bash 3.2에서 워크스페이스 인자 없이 부르면 빈 배열 때문에 `unbound variable`로 멈췄고, 종료 코드는 0이었다(수정함). 영상이 실제로 만들어졌는지 파일과 `ffprobe`로 확인한다.

### 지킬 것

- 한 Mac에 스튜디오 하나다. CozyClay 편집기는 언제나 `127.0.0.1:5184`의 live hub에 붙는다. 다른 세션이나 사용자가 띄운 스튜디오가 있으면 `studio.sh`는 시작하지 않는다. 그 스튜디오를 대신 쓰거나 끄지 않는다.
- 열기, 저장, 새 프로젝트, mp4 내보내기는 편집기 안에서 사람이 확인하는 명령이라 에이전트가 끝까지 실행하지 못한다. 영상은 `capture.sh`로 뽑는다.
- 편집기의 Send to AI(Seedance, Kling, Veo)는 영상 모델 서비스 요금이 든다. 사용자 승인 뒤에만 부른다.
- 기본 인물은 얼굴 없는 마네킹이다. 프리비즈는 머리카락, 얼굴, 입을 조형 소품으로 붙여 쓴다(`previz-props.json`의 `dress`).
- 누운 자세, 조형 소품 위로 뜨는 몸, 세로 화면의 화각, 글자 위치, 컷 만들기, 자막이 빠지는 합성 같은 함정과 해법은 저장소 밖 연구 기록의 함정 표에 있다.

## toon3d

[three.js](https://threejs.org/) 3D 무대를 HyperFrames로 그려 컷 mp4를 만드는 도구다. 렌더 엔진이나 화면 틀, 대본 스타일이 아니다. 자막과 소리는 화면 틀이 맡으므로 이 도구는 대본 시각을 읽지 않는다. 컷 시각은 `plan.json`의 `cues`로 받는다. 프로젝트 안의 자리는 블록 3D의 표와 같다.

### 만드는 순서

1. `toon3d/example/scene.js`와 `plan.json`을 프로젝트의 `assets/visual/3d/`로 복사해 고친다. 3D 무대 코드는 프로젝트 것이고 예시만 도구 안에 둔다. `plan.json`은 블록 3D와 같은 모양이다. `w`, `h`는 그대로 출력 크기이고(`1080x1920`, letterbox면 `1080x900`) 업스케일하지 않는다.

    ```json
    {"w": 1080, "h": 1920, "fps": 30, "shots": [{"shot": "stamp", "frames": 96, "cues": {"hit": 1.25}, "opts": {}}]}
    ```

2. 구도를 정지 화면으로 본다. `<build>/stills/<shot>/<비율>.png`가 나온다. `--scale 0.5`는 GL 버퍼만 줄이는 빠른 검토용이고 `--out`과 함께 쓸 수 없다. 정지 화면은 컷과 같은 `hf render`로 찍어 같은 시각의 컷 프레임과 그림이 같다.

    ```sh
    packages/core/providers/visual/stage3d/toon3d/render.py --scene <project>/assets/visual/3d/scene.js --plan <project>/assets/visual/3d/plan.json --build <project>/render/3d-build --stills 0.3,0.8
    ```

3. 컷을 뽑는다. `<out>/<shot>.mp4`가 나온다. 컷 이름을 뒤에 적으면 그 컷만 다시 만든다. 인코딩은 블록 3D의 `render.sh`와 같은 BT.709 설정이다.

    ```sh
    packages/core/providers/visual/stage3d/toon3d/render.py --scene <project>/assets/visual/3d/scene.js --plan <project>/assets/visual/3d/plan.json --build <project>/render/3d-build --out <project>/assets/visual/3d/clips
    ```

`--tex <폴더>`의 이미지는 3D 무대 파일에서 `tex('<파일 이름>')`으로 읽는다. 로그는 `<build>/logs/`다.

3D 무대 파일이 설정이나 어느 프레임에서든 예외를 던지면 `render.py`는 3D 무대 파일 경로, 컷 이름, 오류를 출력하고 0이 아닌 코드로 끝나며 그 실행의 정지 화면과 프레임을 남기지 않는다. 앞선 성공 실행의 `<shot>.mp4`는 지우지 않으므로 종료 코드로 판단한다.

### 3D 무대 파일

`Toon3D.shot('<컷 이름>', (ctx) => ({ scene, camera, update(t) { ...; return { dof, bloom, exposure }; } }))`로 컷을 등록한다. `ctx`는 `makeStage`, `cues`, `opts`, `duration`, `frames`, `fps`, `W`, `H`, `tex`를 준다. `update(t)`는 컷 시작부터의 초만으로 값을 정한다. `Math.random`, `Date.now`, 이전 프레임에 쌓는 상태를 쓰지 않고, 무작위는 `rng(seed)`로 만든다.

| 묶음 | 이름 |
|---|---|
| 시간과 카메라 | `kf`, `range`, `lerp`, `smooth`, `easeIn`, `easeOut`, `easeInOut`, `cam`, `place`, `shake`, `V` |
| 인물 | `makeHuman({ top, hair, glasses })`, `setPose`, `lerpPose`, `setFace({ open, grin, brow, frown, lid, gx, gy })`, `setHand(side, 'relaxed'|'open'|'fist'|'grip'|'typing')`, `gripSheet(h, side, sheet, [x, y], { tilt, pole })`, `handAt`, `handsAt`, `ikArm` |
| 소품 | `paperDoc`, `paperStack`, `phoneProp`, `envelope`, `folderProp`, `deskProp`, `laptopProp`, `searchBar`, `cardProp`, `stampProp`, `inkSpatter`, `lensProp` |
| 효과 | `impactShot`(느린 낙하, 찍힘, 흔들림, 튐), `sparks`, `streak`, `glowSprite` |

### 지킬 것과 측정값

- 소품의 글자는 Pretendard로 캔버스에 그린다. 한글을 요청하기 전에 끝나는 `document.fonts.ready`만 기다리면 시스템 글꼴로 조용히 넘어가므로, 시작할 때 굵기별로 불러 확인하고 안 되면 멈춘다. 길이는 글자 수가 아니라 `measureText` 폭으로 맞춘다.
- `gripSheet`는 종이의 앞면(+z)에 엄지를, 뒷면에 손가락을 둔다. 쥔 모습이 보이려면 앞면이 카메라를 향해야 한다. 인물이 읽는 장면처럼 앞면이 인물 쪽을 보면 손가락이 가려지지 않는다.
- HyperFrames 런타임은 GSAP 모양 타임라인을 프레임마다 `totalTime`으로 두 번 찾아간다. WebGL 프레임을 두 번 그리지 않도록 페이지가 `seek`만 있는 작은 시계를 등록하고, 그래서 GSAP가 필요 없다. 다음 HyperFrames를 올릴 때는 `--stills` 두 장이 서로 다른지 먼저 본다(시계가 안 맞으면 모든 정지 화면이 첫 프레임이다).
- three.js는 `product-stage` starter의 r181 번들을 그대로 쓰며 새로 넣지 않았다. 이 번들에 three.js의 후처리 `addons`가 없어 심도, 블룸, 비네팅은 `src/stage.js`에 코어만으로 썼다.
- 측정(2026-11-04, M5 Pro, 다른 작업과 동시 실행, 예시 4컷): HyperFrames 하드웨어 GPU 390~425ms/프레임(`-w 1`). 같은 페이지를 Playwright(GPU)로 직접 캡처하면 368ms/프레임이라 차이는 약 10%이고, 그 차이로 별도 브라우저 의존성을 두지 않았다. `--workers 2`와 `4`는 379, 414ms/프레임(시작 포함)으로 뚜렷한 이득이 없어 기본값은 1이다. `--gl software`(SwiftShader)는 1336ms/프레임이다.
- 같은 입력을 두 번 렌더한 컷 4개는 `./fishcut compare`에서 프레임 해시까지 같았다. 같은 Mac, 같은 GL 백엔드에서 잰 값이고 다른 GPU와 맞는지는 확인하지 않았다.
- 인물의 남은 약점: 쥔 포즈처럼 팔을 꺾으면 소매 끝에서 손목 공이 보이고 폭 360에서도 알아볼 수 있다. 엄지가 길어 쥠보다 받쳐 든 손에 가깝게 읽히고, 어깨가 약간 각지며, 손가락 마디가 살짝 층진다.

### 칠한 그림체 (2D 인물, 잉크선, 렌즈 흐림)

"칠한 3D 세계에 선 2D 인물" 그림체다. 쓰는 컷만 켜지는 opt-in이고 `makeStage`로 만든 컷의 화면은 바뀌지 않는다(2026-11-05, #840). 시작점은 `toon3d/example/robe-tug/`이다. 만드는 순서와 렌더 명령은 위와 같다.

컷에서 `makeStage` 대신 `makePaintedStage`를 부른다. 그 배경 세트가 안개, 하늘, 해, 칠한 재질 값을 잡고, 후처리를 3D 무대, 잉크, 렌즈, 블룸, 뉴트럴 톤맵, 색 보정 순서로 돌린다.

```js
shot('yard', ({ makePaintedStage, opts }) => {
  const scene = makePaintedStage({ light: 'day', shadowSize: 15, target: [0, 0, -2], fog: { near: 14, far: 120 } });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), toonMat({ map: tiled(paintTex.stoneSlabs({ base: '#998d74' }), 64, 64) }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const a = figureCard(scene, { hat: 'gat', robe: { color: '#2f6db0', belt: '#c23a2c' } }, { seed: 3, res: 1.9 });
  const camera = cam(33);
  return { scene, camera, update(t) {
    place(camera, [0, 1.3, 8], [0, 1.5, 0]);
    a.pose(camera, [0, 0, 0], { expr: 'stern', blink: blinkAt(t, 3), walk: walkPhase(t), facing: 1 });
    return { lens: { focus: 8, cInf: 7.5, sharp: 1 } };
  } };
});
```

| 묶음 | 이름 |
|---|---|
| 배경 세트 | `makePaintedStage({ light, shadowSize, shadowRes, target, sky, ... })`. `light`는 `LOOK_LIGHTS`(`src/look.js`)의 `day`, `golden`, `night`, `warm-interior`, `dim-interior`, `bright-interior`다. 나머지 인자는 프리셋을 덮고 받는 이름은 `LIGHT_KEYS`다: `sunDir`, `sunColor`, `lit`, `shadeCol`, `lift`, `lambert`, `sideK`, `term`, `sat`, `cardTint`, `cardShade`, `cardGrad`, `cardSide`, `cardGain`, `sky`, `fog`, `grade`(`sky`, `fog`, `grade`는 한 단계 깊이로 합친다). 모르는 이름은 오류다. `sky: false`는 하늘 돔을 만들지 않고 배경을 지평선 색으로 칠한다(닫힌 방). 안개 색은 하늘의 지평선 색과 같다 |
| 재질 | `toonMat({ color, map })`: 햇빛 색과 그늘 색으로 칠하는 재질. 그림자를 받는 것은 `mesh.receiveShadow`로 켠다 |
| 질감 | `paintTex.stoneSlabs`, `plaster`, `tiles`, `wood`, `bands`, 직접 그리는 `painted(이름, w, h, (g, W, H, r) => ...)`, 반복을 정하는 `tiled(t, x, y)` |
| 인물 | `figureCard(scene, outfit, { seed, res, cast, contact })`와 `.pose(camera, [x, y, z], pose, { scale, mirror, tilt })`. `tilt`(0~1)는 카메라가 판 가운데보다 높은 만큼의 그 비율로 판을 발 축에서 뒤로 눕힌다. 위에서 찍어도 판이 납작해지지 않고, 그림자는 선 그대로다. `.card`로 아래 판 도구를 쓴다 |
| `pose` | `expr`(`neutral`, `stern`, `angry`, `smile`, `grin`, `shock`, `strain`, `nervous`), `blink`, `look`, `facing`(-1, 0, 1), `view`(`front`, `side`, `back`), `walk`(0~1), `lean`, `headTilt`, `stance`, `feet`, `arms: { l, r }`. 팔은 `{ hand: [x, y] }`(도안 좌표)나 `{ world: [x, y, z] }`, `front`, `bend`다. `back`은 얼굴이 없고 머리를 `outfit.hair` 색으로 칠하며 `facing`을 무시한다. 3/4 시점은 `front`에 `facing` -1, 1이다(얼굴과 몸통이 그쪽으로 돈다) |
| 옷 | `jacket`, `pants`, `shoes`, `buttons`, `skin`, `hair`(뒷모습 머리, 기본 `#2a1f22`), `headSize`, `armWidth`(막대 팔과 손 굵기, 머리 폭의 1/100 단위, 기본 5.2), `moustache`, `beard`, `robe: { color, collar, belt, sleeve, sleeveLength }`, `hat`. 모자는 `HATS` 표에 더한다. 지금은 `gat`(`hatColor`, `hatBeads`)이 있다 |
| 시간 | `blinkAt(t, seed, fps)`, `walkPhase(t, hz, offset)` |
| 판 | `card(scene, { w, h, anchor, res, cast, contact })`의 `.place`, `.paint(key, (pen) => ...)`, `.designAt(camera, world)`, `.worldAt(design)`. 소품과 효과를 그릴 때 쓴다. 그림 도구는 `Pen` |
| 잉크 제외 | `noInk(object)`: 언덕, 구름처럼 윤곽선을 넣지 않을 것 |

`update(t)`는 `{ ink, lens, grade, bloom, exposure }`를 돌려줄 수 있다.

| 값 | 뜻 |
|---|---|
| `ink` | 기본으로 켜진다. `false`면 끄고, 객체면 기본값(`INK_DEFAULTS`)을 덮는다. `widthNear` 5.1, `widthFar` 3.3(1080x1920 기준 픽셀, 6~90m), `color` `#030303` |
| `lens` | `{ focus, cInf, sharp, nearScale, maxCoC }`. `cInf`는 무한대의 흐림 반지름(1080x1920 기준 픽셀)이고 없거나 0이면 안 돈다. `sharp`는 초점 앞뒤로 선명하게 둘 거리(m)다. 깊이를 다르게 세운 인물이 함께 선명하다 |
| `grade` | 프리셋의 `curve`, `sat`, `tintS`, `tintM`, `tintH`, `vig`를 덮는다 |
| `bloom` | 기본 0. 켜면 기준값 1.0을 넘는 HDR 부분만 번진다 |

- 잉크와 렌즈의 픽셀 값은 렌더 높이 / 1920으로 줄고 는다. `--scale 0.5` 정지 화면도 같은 그림이다. 1080x900 letterbox는 같은 비율로 선이 가늘어지므로 `ink.widthNear`, `widthFar`를 키운다.
- 잉크 패스는 레이어 0의 진짜 기하만 그린다. 판, 하늘, 접촉 그림자는 `NOINK` 레이어에 있어 사각 테두리가 생기지 않는다. 반투명 평면이나 알파로 오린 평면을 세계에 두면 통째로 사각형 선이 생기니 `noInk`로 뺀다.
- 판은 자기 그림자를 받지 않는다. 약 0.7m 안의 가림은 무시하므로, 판끼리 그만큼 가까우면 서로의 그림자도 받지 않는다. 멀리서 드리운 건물 그림자는 받아 어두워진다.
- 그림자를 만드는 판은 해를 보고 서므로 카메라 각도와 상관없이 실루엣 폭이 유지된다. 그 판의 재질에 `map`과 `alphaTest`가 없으면 사각형 그림자가 생긴다(three.js 그림자 패스가 그 재질에서 복사한다).
- `res`는 도안 단위당 캔버스 픽셀이다. 1080x1920에서 약 8m 거리면 1.9로 충분하다. 포즈가 프레임마다 바뀌면 그 프레임마다 다시 그려 올리므로, 멀리 선 인물은 낮춘다.
- 그림 키는 포즈를 1/120 단위로 반올림한 값이고, 캔버스는 CPU 쪽(`willReadFrequently`)을 써서 키가 같으면 그림이 같다.
- 추가 의존성은 없다. 번들에 three.js의 후처리 `addons`가 없어 코어 three.js로 썼다.
- 측정(2026-11-05, M5 Pro, 다른 작업과 동시 실행, `robe-tug` 90프레임, `-w 1`): HyperFrames 하드웨어 GPU 355~485ms/프레임. 같은 조건에서 기존 예시 4컷은 388~513ms/프레임이라 뚜렷한 차이는 없었다. 같은 입력을 두 번 렌더한 컷은 `./fishcut compare`에서 프레임 해시까지 같았고, 0.7, 0.3, 0.5 순서로 건너뛰어 찍은 정지 화면 세 장은 순차 렌더의 같은 프레임과 픽셀까지 같았다. 같은 Mac, 같은 GL 백엔드의 결과이고 다른 GPU와 맞는지는 확인하지 않았다.
- 그림체의 남은 차이: 렌즈는 앞쪽 흐림이 뒤로 번지지 않는다. 세계는 평평하고 깨끗해 손으로 칠한 낡은 질감과 빛 웅덩이가 없다. 인물 소매 끝이 뻣뻣하다. 빛은 해 하나(창으로 드는 빛, 달빛도 같은 모델)라 등불이나 화면처럼 장면 안에서 빛나는 점광원은 칠한 재질에 닿지 않는다. 실제 컷에서 드러난 한계(#854, #855)는 아래 [남은 차이](#남은-차이-854-855)에 있다.

#### 실내 컷과 밤 컷 (#854)

`toon3d/kit/examples/light/cuts.json`이 두 컷의 값이다. 같은 값으로 다시 만들 수 있다.

```sh
./fishcut 3d render packages/core/providers/visual/stage3d/toon3d/kit/examples/light/cuts.json --out <dir> [--stills 0.2,0.8]
```

| 컷 | 값 |
|---|---|
| `indoor` | `painted-room`(`alcove`, `wainscot`), 재질 `ink`의 `warm-interior`와 `sky: false`, 카메라 `hold`를 y 3.4, z 7.4에서 y 1.0을 보게 높여 위에서 찍는다. 인물 `official`은 `tilt: 0.6`, `arm_width: 8`로 오른손을 든다 |
| `night` | `palace-yard`(`hills: 1c3040`, `clouds: false`), 재질 `ink`의 `night`, 카메라 `hold` y 1.5, z 7.6. 인물 `official`은 `arm_width: 8`로 왼손을 든다 |

- `night`는 달빛 하나다. 하늘(`top 060a1c`, `mid 111c44`, 지평선 `2a3a6a`), 안개(18~150m), 그늘(`shadeCol` 0.075, 0.085, 0.17)과 카드 색(`cardTint` 0.66, 0.72, 0.95)을 푸르고 어둡게 두고, 색 보정은 어두운 쪽을 조금 들어 인물 얼굴이 읽히게 한다.
- `palace-yard`의 먼 언덕과 구름은 빛을 받지 않는 단색이라 빛 프리셋으로 어두워지지 않는다. 밤 컷은 배경 세트 값 `hills`로 언덕을 어둡게 하고 `clouds: false`로 구름을 뺀다.
- 측정(2026-11-09, Apple M5 Pro, 다른 goal 작업과 같은 기기, `-w 1`, 1080x1920, 60프레임): `indoor` 159ms/프레임, `night` 229ms/프레임(언덕과 구름 값을 넣은 다시 렌더).

#### 남은 차이 (#854, #855)

실제 컷과 리뷰에서 드러난 항목과 처리다. 고친 것은 시험이 지킨다(`packages/core/providers/visual/stage3d/tests/test_toon3d.py`).

| 항목 | 처리 |
|---|---|
| 빛 프리셋이 `day`, `golden`뿐이라 실내와 밤에 맞는 값이 없음 | 고침. `night`를 더하고 키트의 실내 3종을 `LOOK_LIGHTS`로 옮겼다(키트 컷의 빛 값은 그대로다). 덮는 이름은 `LIGHT_KEYS`이고 모르는 이름은 오류다 |
| 하늘 돔을 끌 수 없음 | 고침. `makePaintedStage({ sky: false })`, 키트 `ink`의 `sky` |
| `drawFigure`의 팔 굵기가 고정 | 고침. 옷 값 `armWidth`, 키트 `official`의 `arm_width` |
| 걷기 시점이 앞과 옆뿐 | 뒷모습(`view: 'back'`)을 더했다. 3/4 시점은 `front`에 `facing` ±1로 얼굴과 몸통이 돈 그림이고, 몸과 옷을 비스듬히 따로 그린 3/4 도안은 그림 취향의 판단이라 사람이 정할 때까지 만들지 않는다 |
| 카드가 수직축으로만 돌아 위에서 보면 납작함 | 고침. `place`와 `.pose`의 `tilt`. 그림자는 선 판 그대로라 기울인 판의 그림자는 생기지 않는다 |
| `render.py`의 실행 권한 | 고침. 파일 모드 `100755` |
| 실패한 컷이 앞선 성공 실행의 `<shot>.mp4`를 지우지 않음 | 그대로 둔다. 종료 코드로 판단한다(위 만드는 순서). 파일만 보는 호출자가 생기면 다시 판단한다 |
| `--stills`가 페이지 오류에서 0으로 끝남 | 이미 고쳐져 있었다. 정지 화면도 `hf render`로 찍고 로그의 페이지 오류를 읽는다(`test_a_scene_that_throws_fails_the_run_and_leaves_no_output`의 stills 경우) |
| `ikArm`이 목표가 어깨이고 a == b이면 NaN, `aimNegY`가 영벡터에서 틀린 방향 | 고침. 손은 \|a - b\|보다 가까이 가지 않고, 어깨 위 목표는 팔꿈치가 몸 아래로 처지는 방향을 쓴다. 영벡터를 받은 뼈는 방향을 바꾸지 않는다 |
| `props.js`의 `shadow`, `std`가 `human.js`, `materials.js`와 같음 | 고침. `materials.js`의 `std`, `phys`, `shadowAll` 하나를 쓴다 |
| 컷마다 three.js와 Pretendard를 복사함 | 고침. 한 실행에 한 번 `<build>/toon3d/.shared/`로 복사하고 컷 페이지에는 하드 링크로 둔다(다른 파일 시스템이면 복사) |
| 컷마다 브라우저를 새로 띄움 | 그대로 둔다. 페이지 하나가 컷 하나를 짓고(칠한 재질의 공유 uniform, 3D 무대 상태, 정지 화면 시계) HyperFrames는 렌더 한 번에 컴포지션 하나를 그린다. 여러 컷을 한 페이지에 담으려면 컷마다 3D 무대를 다시 짓는 페이지가 필요하다 |

### 모듈로 컷 만들기 (`toon3d/kit/`)

칠한 그림체를 3D 무대 코드 없이 데이터로 고른다. 블록 3D의 `kit/`와 같은 `module.json` 계약과 같은 `./fishcut 3d` 명령을 쓰고, 렌더는 `toon3d/render.py`가 한다. `render.py`는 그 프로그램 폴더의 `fishcut hf render`(체크아웃은 `./fishcut`, 앱은 `bin/fishcut`)로 그리므로 `node`와 HyperFrames 애드온이 필요하다. 손으로 쓴 `scene.js`는 이 경로와 무관하게 그대로 돈다. 컷 파일 예시는 `toon3d/kit/examples/cuts.json`이다. 예시의 로고는 `packages/core/library/logos/macos_folder.png`(공개본에는 없다)를 가리킨다. `toon3d/` 폴더에는 코드와 JSON만 두고 이미지는 넣지 않는다(`packages/core/providers/visual/stage3d/tests/test_toon3d.py`가 막는다).

```sh
./fishcut 3d list --backend toon3d
./fishcut 3d render packages/core/providers/visual/stage3d/toon3d/kit/examples/cuts.json --out <dir> [--build <dir>] [--stills 0.5] [--only <id> ...] [--dry-run]
```

```json
{"w": 1080, "h": 1920, "fps": 30,
 "cuts": [{"id": "shot1", "frames": 90, "look": "ink", "stage": "painted-room", "camera": "hold", "cues": {"rise": 2.0},
           "params": {"look": {"preset": "warm-interior"}, "stage": {"alcove": true}},
           "actors": [{"id": "guide", "prop": "official", "motion": "stand",
                       "params": {"prop": {"color": "2f6db0", "hat": "gat"}, "motion": {"expr": "smile"}}, "cues": {"rise": 1.0}}]}]}
```

| 종류 | 모듈 |
|---|---|
| 재질 | `ink`: 빛 프리셋 `day`, `golden`, `night`, `warm-interior`, `dim-interior`, `bright-interior`(값은 모두 `src/look.js`의 `LOOK_LIGHTS`이고 모듈은 그림자 범위와 중심만 더한다), 하늘 돔을 끄는 `sky`. `vox`: 복셀 출연진의 그림체(잉크선 없음, 블룸, 비네팅) |
| 배경 세트 | `palace-yard`(`hills`로 먼 언덕 색, `clouds`로 구름), `painted-room`(`alcove`, `wainscot`로 벽 틀을 더한다), `library`, `office`, `vox-room`(복셀 방, 이름 붙은 자리를 출연진에게 준다) |
| 소품 | `official`(2D 인물. `arm_width`로 팔 굵기, `tilt`로 위에서 찍을 때 판을 눕힌다), `taut-robe`, `wall-map`, `plaque`, `text-field`, `logo-frame`, `pole-sign`, `cursor`, `hat-stamp`, 복셀 출연진 `clawd`, `codey`, `aiden`, 복셀 의자 `chair`, 목걸이 명찰 `badge` |
| 모션 | `stand`, `tug-sway`, `grip-pull`, `stamp-sweep`, `pop-in`, `typing`, `glide`, `perform`(복셀 출연진의 자리, 시선, 목소리, 전원, 표정), `fixed`(세트 소품을 자리나 좌표에 둔다), `wear`(명찰 같은 소품을 출연진 몸에 건다) |
| 카메라 | `hold`(기본값), `dolly`(두 자세 사이 이동과 충격 흔들림) |

Blender 컷과 다른 점:

- 한 컷에 소품과 모션 쌍을 여럿 둔다. 칠한 3D 무대는 여러 물건이 함께 움직이므로 `prop`, `motion` 대신 `actors` 목록을 쓴다. 배우는 적힌 순서대로 지어지고 프레임마다 그 순서로 갱신된다. 카메라는 그보다 먼저 움직인다. 판이 카메라를 보고 돌기 때문이다.
- `look`을 빼면 `ink`, `camera`를 빼면 `hold`다. `stage`는 필수다. `cues`를 컷에 적으면 그 이름을 받는 모듈 모두에 들어가고, 배우의 `cues`가 그 값을 이긴다. 어느 모듈도 받지 않는 이름은 거절한다.
- `image` 값은 컷 파일 기준 경로이거나 절대 경로다. 렌더 전에 있는지 검사하고, `<build>/kit-tex/`에 내용 해시 이름으로 복사한다. `points`는 `[x, y]` 목록, `records`는 `fields`로 적은 줄 목록이고 줄마다 검사한다. 색은 `optional`이면 비워 둘 수 있다.
- `"ref": "actor"`로 적힌 값(`grip-pull`의 `target`)은 앞에 적힌 배우의 id여야 한다. 앞 배우가 먼저 갱신되어 그 값을 내주기 때문이다.

한 컷의 모듈은 한 백엔드에 속한다. 섞으면 어느 모듈이 어느 백엔드인지 적은 오류로 거절한다. 컷 파일에는 백엔드를 적지 않고, 고른 모듈이 정한다. 그래서 종류와 id의 쌍은 두 백엔드에 걸쳐 겹칠 수 없고 `check`가 겹침을 막는다. 파일 하나는 한 백엔드만 담는다.

글자, 로고, 색은 전부 컷 값이다. 모듈의 글자와 그림 기본값은 비어 있고 특정 영상의 문구를 모듈에 적지 않는다(`packages/core/providers/visual/stage3d/tests/test_3d_kit_toon3d.py`가 막는다). 글자는 Pretendard로 캔버스에 그리므로 한국어와 영어가 같은 값으로 들어가고, `plaque`, `text-field`, `pole-sign`의 긴 글은 판에 맞춰 줄어든다. 종이와 나무 결은 그림을 주지 않으면 칠한 기본값을 쓴다.

모듈 더하기는 [블록 3D](#모듈-더하기)와 같다. 폴더를 복사하고 폴더 이름과 `id`를 맞추면 끝이고, 코드 파일은 `module.js`다.

한 영상에만 쓰는 모듈은 키트에 넣지 않고 프로젝트 폴더에 둔다. 컷 파일의 `"modules": ["kit"]`가 컷 파일 기준 폴더를 키트 옆에 더하고(#951), 그 폴더는 키트처럼 `stages/`, `props/`, `motions/`, `cameras/`, `looks/`를 둔다(없는 것은 빼도 된다). 키트 전체를 바꾸지 않으므로 키트 모듈을 복사하거나 링크하지 않는다. 키트에 이미 있는 id는 쓸 수 없고(키트 모듈을 몰래 바꾸지 못한다), 모듈 폴더가 `module.js`를 가지면 toon3d, `module.py`를 가지면 블록 3D다. `render`, `continuity`, `overlap`이 같은 폴더를 읽고, `list`와 `check`는 `--modules <폴더>`로 같은 폴더를 본다.

```json
{"modules": ["kit"], "cuts": [{"id": "c1", "stage": "vox-room", "actors": [{"id": "screen", "prop": "my-screen", "motion": "my-programme"}]}]}
```

| 종류 | 최상위 진입점 | 돌려주는 것 |
|---|---|---|
| 재질 | `make(kit, params)` | `{ scene, lens }` |
| 배경 세트 | `build(kit, params)` | `{ floor, set }`. `floor`는 사람이 서는 높이, `set`은 선택이고 세트에서 움직이는 것(뚜껑, 문, 그리는 화면)이다. 카메라, 모션, 소품은 그것을 `kit.set`으로 읽는다 |
| 카메라 | `path(kit, params)` | `{ camera, focus, update(t) }`(`kit.cues`) |
| 모션 | `build(kit, params)` | `update(t)`. 소품은 `kit.spawn()`으로 짓고, `kit.share()`로 뒤 배우에게 값을 내주고 `kit.actor(id)`로 앞 배우의 값을 읽는다(`kit.cues`) |
| 소품 | `build(kit, params)` | 모션이 쓰는 손잡이. 판이면 `{ card }` |

여러 모듈이 쓰는 코드는 `kit/lib.js`, 컷을 짓는 순서는 `kit/runtime.js`다. `render`는 컷이 쓰는 모듈만 모아 `<build>/kit-scene.js`를 만들어 `render.py`에 넘긴다. `check`는 브라우저 없이 돌고 `module.js`는 진입점만 본다. 나머지는 렌더가 증명하고, 페이지 안의 예외는 `render.py`가 실패로 끝낸다.

이 모듈의 한계:

- 소품의 `size`와 배경 세트의 `area`는 계약을 맞추려 적은 설명 값이다. Blender처럼 칸에 맞춰 크기를 줄이지 않고, 위치는 모션 값의 좌표 그대로다. 배경 세트를 바꾸면 위치를 다시 잡아야 한다.
- 인물은 정면 판이다. 표정, 기울기, 손 위치만 값으로 주고 걷기 모션과 뒷모습은 아직 없다(`official`의 겉옷 그림이 앞모습뿐이다. 손으로 쓰는 `scene.js`의 `figureCard`는 `view: 'back'`을 받는다).
- `stand`와 `hat-stamp`의 손 내림은 `rise` 큐까지 유지되고 그 뒤 0.25초에 올라간다. 도장을 찍을 때마다 움직이지 않는다.
- `wall-map`의 도장 그림은 모자 하나다.
- 편집기의 3D 컷 칸(#837)은 Blender 키트 컷만 다룬다(3D 모델이 Blender 키트 하나라서). toon3d 컷의 `actors`와 `image`, `points`, `records` 값은 다루지 않는다.

### 복셀 출연진 (`Toon3D.cast`)

블록으로 지은 세 출연진 Clawd, Codey, Aiden과 그들의 방이다. 한 컷에 출연진을 0명부터 전원까지 고르고, 컷마다 이어지는 상태를 [연속성 원장](../../../../../.agents/skills/fishcut/references/continuity-ledger.md)에 적은 뒤 3D 무대가 그 원장과 맞는지 검사한다. 칠한 그림체와 같은 `toon3d/kit/` 계약과 `./fishcut 3d` 명령을 쓴다. 이 키트로 만드는 꽁트의 대본, 그림, 자막, 소리 규칙은 대본 스타일 `hey-claude`이다(`docs/decisions/2026-11.md` 2026-11-07의 B안, 2026-11-08 #950).

```sh
./fishcut 3d render packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/cuts.json --out <dir> [--stills 0.5]
./fishcut continuity packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/continuity.json
./fishcut 3d continuity packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/cuts.json
./fishcut 3d overlap packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/cuts.json [--step 1] [--only s1] [--joints] [--json]
```

예시 `examples/vox-skit/`는 4컷이다. 일부 출연진만 나오는 컷, Codey의 전원이 꺼지는 이벤트, 두 컷에 걸친 시선(꺼지는 Codey를 보여 준 다음 컷에서 Aiden이 그쪽을 본다), 두 명이 함께 말하는 컷을 담는다.

| 묶음 | 내용 |
|---|---|
| 출연진 | `src/vox.js`(Clawd, Codey, Aiden의 머리와 얼굴, 블록 조명 셰이더), `src/vox_body.js`(Aiden의 블록 몸, Quaternius 앉은 동작 클립), `src/vox_cast.js`(출연진 등록, 목소리, 전원, 깜박임, 시선), `src/vox_walk.js`(서고 걷고 손을 뻗는 Aiden, #951) |
| 방 | `src/vox_room.js`. 해 질 녘 조명 값은 `ROOM_LIGHT`, 낮과 밤은 `TIMES` 한 곳에 있고, 이름 붙은 자리는 `ANCHORS`(`desk_spot`, `desk_front`, `keyboard`, `behind_monitor`, `shelf`, `seat`, `seat_back`, `laptop_screen`, `window`, `hand_l`, `hand_r`), 문이 있으면 `DOOR_ANCHORS`(`door`, `door_knob`, `door_knob_hall`, `hall_door`, `doorway`, `hall`), 트랙패드가 있으면 `TRACKPAD_ANCHORS`(`trackpad`)에만 좌표가 있다. 원장은 이름만 쓴다 |
| 모듈 | 재질 `vox`, 배경 세트 `vox-room`(아래 표), 소품 `clawd`, `codey`, `aiden`(아래 표), `chair`, `badge`, 모션 `perform`, `fixed`, `wear` |
| 동작 데이터 | `packages/core/providers/visual/stage3d/third_party/quaternius-ual/`(CC0. `LICENSE.txt`, `SOURCE.md`). 페이지가 앉은 클립 `motion.js`를 `ual_motion.js`로, 걷기 클립 `walk.js`를 `ual_walk.js`로 복사해 싣는다 |

`vox-room`의 값. 새 값의 기본값은 #951 전의 방 그대로다.

| 값 | 뜻 |
|---|---|
| `time` | `dusk`(기본), `day`, `night`. 하늘과 창밖 숲, 조명 리그가 바뀐다. 밤의 빛은 화면(열쇠 빛, 유리의 번짐, 책상 앞에 비친 빛, 문 쪽으로 새는 빛)과 복도 등 하나뿐이다 |
| `door` | `none`(기본), `closed`, `open`. 앞벽에 문구멍을 내고 복도 쪽으로 열리는 문과 손잡이, 빛을 구운 복도를 짓는다. 겹침 검사 이름은 `door_leaf`, `door_frame`, `hall`, `hall_floor` |
| `trackpad` | 키 아래 트랙패드(`trackpad`)와 그 위 손 자리 |
| `screen` | `lit`, `warning`, `off`, `live`, 또는 `screen_image`. `live`는 빈 캔버스이고 화면 프로그램을 가진 모듈이 매 프레임 그린다(`kit.set.screen`의 `{ canvas, g, tex }`, 그린 뒤 `tex.needsUpdate = true`) |
| `monitors`, `window`, `glint`, `open_back` | 뒤 모니터 둘, 창과 하늘, 뚜껑 위 반짝임(밤에는 없다), 창 쪽 카메라를 위해 뒤 벽 걷기 |

`kit.set`: `lid`(`set(k)` 0 열림 1 닫힘. 화면 빛과 반짝임이 함께 꺼진다, `k`, `group`), 문이 있으면 `door`(`set(k)` 0 닫힘 1 복도 쪽으로 열림, `knob('room' | 'hall')` 손잡이의 세계 좌표, `group`), `screen: live`이면 `screen`.

`aiden`의 값. 아무것도 주지 않으면 #951 전의 앉은 Aiden 그대로다. 시간은 컷 초, `-99`는 없음, 음수는 컷이 시작하기 전에 일어난 일이다(컷이 그 뒤를 잇는다).

| 값 | 뜻 |
|---|---|
| `pad`, `swipes` | 앉아서 오른손을 트랙패드 자리에 둔다. 스와이프 시각마다 두 손가락이 0.32초 동안 밀었다가 들고 돌아온다. 배경 세트에 `trackpad`가 있어야 한다 |
| `lid_at` | 오른손이 0.4초 전에 뚜껑 윗모서리로 가고, 0.45초 동안 뚜껑을 따라 닫는다(`kit.set.lid`). 왼손은 그 전에 키에서 뗀다 |
| `hands_back_at`, `push_at`, `push_m` | 두 손을 책상 앞모서리로 거두고, 의자를 `push_m`만큼 뒤로 뺀다(0.45초). 손은 의자를 밀 때 모서리에 머물다 무릎으로 간다 |
| `turn_at`, `turn_to`, `look_at` | 앉은 채 `turn_to`(rad) 쪽으로 1.6초 동안 돈다. 머리는 `look_at`(없으면 `hands_back_at`)부터 문 쪽을 먼저 본다 |
| `rise_at` | 0.5초 동안 일어나며 앞으로 0.3m 나간다. 의자는 몸에서 떨어져 그 자리에 남고 0.28m 더 밀린다. 다음 컷의 의자는 `chair` 소품과 `fixed`로 같은 자리에 둔다 |
| `path` | `[{t, x, z, back}]`. 일어선 뒤 그 시각의 위치이고 사이는 직선이다. 움직이는 동안 Walk_Loop를 걸은 거리만큼 재생해 발이 미끄러지지 않는다. `back: 1`은 그 구간을 뒷걸음으로 간다. `rise_at`이 있으면 첫 점은 일어선 자리여야 한다(2cm 넘게 떨어지면 거절) |
| `stand` | 컷 내내 서 있다(의자 없음) |
| `door_open_at`, `door_open_s`, `door_close_at`, `knob_side`, `knob_hand` | 배경 세트의 문을 연다. 가까운 손(`knob_hand`로 고정)이 0.65초 전에 손잡이로 가고, 방 쪽에서 밀면 0.1초, 복도 쪽에서 당기면 0.2초 손잡이를 따라가다 놓는다. `door_close_at`에 문이 0.45초 동안 닫힌다 |

손 닿기 도우미는 `Toon3D.voxWalk.reach`다. `lidTop(group)`(뚜껑이 어디 있든 윗모서리), `deskEdge(base, yaw, side)`(자리 앞 책상 모서리), `weight(t, at, { lead, reach, hold, release })`(가는 중, 쥔 동안, 놓는 중의 0~1)이고, 문 손잡이는 `kit.set.door.knob(side)`가 준다. 걷거나 서는 Aiden은 뒤에서 보이므로 머리 뒤와 목덜미 머리카락을 채운다.

`badge`와 `wear`: `wear`는 앞에 적힌 출연진(`on`)의 몸 앞, 높이의 `height` 비율 자리에 소품을 그 출연진 뿌리의 자식으로 걸어 함께 움직이게 한다. 걸든 안 걸든 그 출연진의 `report()`에 이 배우 id 칸(`on` 또는 `off`)을 더해 원장이 검사한다. `badge`의 글자(`text`)는 비어 있고 색(`color`)은 고른다.

예시 `examples/vox-door/`는 4컷이다. 낮에 트랙패드를 넘기다 뚜껑을 닫고, 의자를 빼 돌아 일어나 문으로 가고, 문을 열고 복도로 나가면 문이 닫힌다. 밤에는 복도에서 문을 당겨 열고 그 궤적에서 물러선다. Clawd는 명찰을 걸고, 의자는 남긴 자리에 그대로 있다.

```sh
./fishcut 3d render packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-door/cuts.json --out <dir> [--stills 0.5]
./fishcut 3d continuity packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-door/cuts.json
./fishcut 3d overlap packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-door/cuts.json
```

`perform`의 값:

| 값 | 뜻 |
|---|---|
| `place` 또는 `at_x`, `at_y`, `at_z`, `yaw` | 배경 세트의 자리 이름이나 좌표. 자리가 방향을 가지면(`seat`) 그 방향을 쓴다. 없는 자리는 배경 세트의 자리 목록과 함께 거절한다 |
| `look`, `cheat` | `camera`, 같은 컷의 배우 id, 자리 이름. 몸으로 도는 출연진은 대상 방향에서 렌즈 쪽으로 최대 `cheat`도까지 틀고, 목이 있는 출연진은 0.2rad까지 렌즈 쪽으로 머리를 돌린다. 모르는 이름은 무엇을 볼 수 있는지 적고 실패한다 |
| `talk` 또는 `envelope`, `late` | 말하는 구간 `[시작, 끝]`이나 목소리 크기 `[초, 0~1]`. 목소리 크기는 `toon3d/voice_envelope.py <wav> --start <컷 시작 초>`가 프레임마다 하나씩 만든다. 두 번째 화자는 섞인 트랙이 아니라 자기 stem에서 만든다. `late`는 목소리보다 늦게 움직일 프레임이다 |
| `power`, `power_end`, `power_frames`, 큐 `power` | 처음 전원과 큐 뒤 전원. 꺼질 때는 깜박이며 꺼지고(`FLICKER`), 켜질 때는 부드럽게 오른다. 꺼진 Codey는 글자, 커서, 입이 꺼지고 몸이 어두워지지만 목소리에 맞춰 뛸 수는 있다 |
| `expr`, `hands`, `seed` | 얼굴이 있는 출연진의 표정(`smile`, `flat`, `panic`), 앉은 출연진의 손(`desk`, `free`), 깜박임과 뛰는 방향의 시드 |

말할 때의 뜀은 목소리 크기에서 프레임마다 계산한다. 음절이 시작하는 1~2프레임 안에 뛰어 3~5프레임에 내려오고, 크기가 클수록 높이 오래 뜨며(몸 높이의 최대 5%), 너무 약하거나 가까운 음절은 무릎만 굽힌다. 모든 값은 프레임 번호만으로 정해져 정지 화면과 컷이 어떤 순서로 찾아가도 같다.

**넷째 출연진**: 소품 모듈 하나가 `T3.cast.member('<이름>', { turn: 'head' | 'body', make(scene) })`로 등록하고 `T3.cast.spawn('<이름>', kit.scene)`을 돌려주면 된다. `make`는 아래 배우 인터페이스를 돌려준다. 블록 캐릭터는 `T3.cast.blockActor`가 자리, 뜀, 몸 돌리기, 그림자를 맡는다. 검사 코드는 바꾸지 않는다(`packages/core/providers/visual/stage3d/tests/test_3d_kit_cast.py`가 넷째 출연진으로 확인한다).

| 배우 인터페이스 | 뜻 |
|---|---|
| `stand(pos, yaw)` | 자리에 세운다 |
| `frame(f, s)` | 한 프레임. `s`는 `t`, `target`, `lens`, `cheat`, `level`, `hop`, `speaks`, `power`, `expr`, `blink`, `hands` |
| `lookPoint()` | 다른 출연진이 이 출연진을 볼 때의 점 |
| `report()` | 3D 무대 검사가 읽는 값. `pos`(발), `forward`, `eye`, `power`, `lit`, `level`, `speaking`, `expr`, `samples` |
| `parts()` | 겹침 검사가 읽는 부위 이름. `[{ name, root }]`이고 앞의 것이 먼저 맞는다. 어느 부위에도 속하지 않은 메시는 `body`다. Aiden은 `head`, `seat`, `hand_R/L`, `foot_R/L`, `leg_R/L`, `arm_R/L`, 블록 캐릭터는 `nub_L/R`나 `head`, `arm_L/R`, `body`, `feet`(다리) |
| `joints()` | 선택. IK로 굽는 팔의 뼈 `{ R: { shoulder, elbow, wrist, hand }, L: ... }`. 있으면 겹침 검사가 관절 한계를 본다 |

3D 무대 검사(`./fishcut 3d continuity`)는 원장의 논리 검사를 먼저 돌리고, 통과하면 컷의 모듈을 Node에서 렌더 없이 실행해 프레임마다 `report()`를 원장과 비교한다. 4컷 예시가 약 1초다.

- 출연진: 3D 무대에 지은 배우와 원장 컷의 `cast`가 같아야 한다.
- 상태: 원장이 추적하고 배우가 보고하는 칸(`power`, `wear`가 더하는 칸)이 이벤트 프레임 밖에서 원장 값과 같아야 하고, 전원 0인데 `lit`이면 실패다.
- 자리: 첫, 가운데, 마지막 프레임에 원장의 자리 이름이 가리키는 배경 세트 자리에 서 있어야 한다(`tolerance.place_m`).
- 화자: 매 프레임 말하는 배우는 `speakers`에 있어야 하고, 목록의 배우는 적어도 한 번 말해야 한다.
- 시선: 첫, 가운데, 마지막 프레임에 대상과의 각도가 `tolerance.gaze_deg`의 `head`(머리 방향, 3D 각) 또는 `body`(몸 방향, 수평 각) 안이어야 한다. 대상이 이 컷의 3D 무대에 없는 출연진이면 원장의 그 출연진 자리를 쓴다.
- 보임: `visible`의 배우와 자리가 시야 안에 `tolerance.visible_share` 이상 들어와야 한다. 가림은 보지 않는다.
- 표정: 배우의 표정이 원장의 `expression`과 같아야 한다.

겹침 검사(`./fishcut 3d overlap`)는 같은 방식으로 렌더 없이 컷을 실행하고(`toon3d/scene_runner.js`를 연속성 검사와 함께 쓴다), 매 `step`번째 프레임에 단단한 것끼리 들어가 있는지 본다. 원장은 필요 없다. 4컷 예시가 매 프레임으로 약 1초다.

- 단단한 것: 보이는 메시 전부. 블록(`Blocks`)으로 지은 메시는 그 상자들, 나머지는 바운딩 상자, 스키닝 메시는 뼈마다 상자 하나다. 평면(카드, 하늘), 인스턴스 메시(창밖 나무), `userData.noCollide` 아래는 뺀다.
- 이름: 배우의 메시는 `<배우 id>:<부위>`(`parts()`), 나머지는 세트이고 부모를 따라 올라가 처음 만나는 `userData.collider`가 이름이다. 복셀 방은 `floor`, `wall`, `window`, `desk`, `monitor`, `lamp`, `laptop`, `keys`, `laptop_lid`, `shelf`, `books`, 값에 따라 `trackpad`, `door_leaf`, `door_frame`, `hall`, `hall_floor`를 단다. 소품 `chair`는 `chair`, `badge`는 `badge`다. 이름 없는 세트는 `set`이다.
- 움직이는 세트: 첫 프레임과 위치나 보임이 달라진 세트 메시는 그때부터 매 프레임 잰다(문, 뚜껑, 밀린 의자). 나머지는 컷마다 한 번이다.
- 실패: 허용 접촉이 아닌 두 상자가 `tolerance_m`(기본 5mm)보다 깊이 겹치면 실패다. 같은 배우의 부위끼리는 보지 않는다.
- 팔: `joints()`가 있는 배우는 팔마다 팔꿈치 접힘(`elbow_max_deg`), 손목 꺾임(`wrist_max_deg`), 팔꿈치가 앞을 향함(뒤로 꺾인 팔, `elbow_forward_max`), 프레임 사이 팔꿈치 튐(`elbow_jump_m`, 배우의 몸 기준)을 본다.

규칙의 기본값은 `toon3d/overlap.json`이다. 키트가 짓는 세트의 접촉(발과 복도 바닥, 손과 트랙패드, 뚜껑, 손잡이, 책상 모서리, 의자를 떠나는 몸, 문과 문틀, 닫힌 뚜껑과 키)은 기본값에 있다. 컷 파일 옆의 `overlap.json`(또는 `--rules`)이 더해진다. `tolerance_m`, `step`은 바꾸고, `contacts`는 더하고, `joints`는 배우 id(`*`는 모두)마다 바꾼다. 접촉은 `{ "a", "b", "max_m"?, "why" }`이고 순서는 상관없으며 `*`는 아무 글자에나 맞는다. `max_m`이 있으면 그 깊이까지만 허용한다(앉은 몸이 의자를 누르는 정도). 모르는 키나 잘못된 값은 3D 무대를 돌리기 전에 종료 코드 2로 멈춘다.

연속성 검사와 겹침 검사는 macOS 샌드박스 안에서 돈다(#2311). 컷 파일의 `modules`(프로젝트 모듈)는 그 프로젝트를 만든 사람의 코드이고, `scene_runner.js`의 `node:vm`은 보안 경계가 아니다(모듈 한 줄로 바깥 `process`에 닿는다). 그래서 `kit/cli.py`의 `_run_scene`이 node를 시스템의 `/usr/bin/sandbox-exec`로 `toon3d/scene.sb` 프로필 안에서 띄운다. 이 프로필이 정본이다.

- 프로필은 모두 막고 필요한 것만 연다(`deny default`). node는 자기 실행 파일, 시스템 라이브러리, stage3d 폴더, three.js 묶음, 작업 폴더(임시 폴더의 `job.json`과 `kit-scene.js`)만 읽는다. 파일 쓰기, 네트워크와 Unix 소켓(데몬 소켓 포함), Mach 서비스 조회(LaunchServices로 앱이나 주소 열기 포함), 다른 프로그램 실행(다른 node 포함), 다른 프로세스에 신호 보내기(`process._debugProcess`)는 거절된다. 결과는 표준 출력과 표준 오류로만 낸다.
- 환경 변수는 `overlap.js`의 디버그 스위치(`OVERLAP_DEBUG`, `OVERLAP_TRACE`)만 넘긴다. 키와 토큰이 든 환경을 모듈이 읽지 못한다. 표준 입력은 `/dev/null`이다(이미 열린 파일 기술자는 두 층을 모두 지나므로 부른 사람의 터미널을 넘기지 않는다).
- PATH의 `node`가 버전 관리자의 shim(volta, asdf, mise)이면 `node -p process.execPath`로 찾은 실제 실행 파일을 띄운다. 프로필은 그 파일 하나만 실행하게 한다.
- 안쪽 층으로 Node 권한 모델(`--permission`, `--allow-fs-read`로 같은 경로만, `--no-experimental-sqlite`)을 더한다. 이 층만으로는 경계가 아니다(`docs/decisions.md` 2026-12-19). Node 22.13보다 낮은 node는 이 층이 없어 프로젝트 모듈을 쓰는 컷을 거절하고 키트 모듈만 쓰는 컷은 샌드박스 안에서 돌린다.
- 샌드박스가 없으면(macOS가 아니거나 `sandbox-exec`가 없음) 프로젝트 모듈을 쓰는 컷은 그 모듈 이름과 이유를 알리고 종료 코드 2로 멈춘다. 키트 모듈만 쓰는 컷은 전처럼 돈다.
- 렌더(`3d render`의 toon3d)는 이 샌드박스를 쓰지 않는다. 모듈은 HyperFrames의 헤드리스 Chromium 페이지에서 돈다.
- 시험: `tests/test_3d_kit_sandbox.py`(모듈이 시도하는 탈출이 두 층에서, macOS 샌드박스만으로도 모두 실패하는지, 샌드박스 밖 같은 스크립트는 성공하는지, 깨끗한 컷의 결과가 샌드박스 안팎에서 같은지).

허용 접촉은 의도한 접촉(손잡이를 잡은 손, 의자에 앉은 몸)만 이유와 함께 적는다. 검사를 통과시키려고 접촉을 더하지 않는다. 겹침이 나오면 허용 목록이 아니라 동작이나 배치를 고친다(예: 손과 노트북 뚜껑이 6mm 겹치면, 접촉을 허용하는 대신 손이 60% 지점에서 뚜껑을 놓고 위로 비키게 고친다). 결정은 `docs/decisions/2026-11.md`의 「꽁트 한국어판 교정」 항목에 있다.

```json
{"contacts": [
  {"a": "aiden:hand_*", "b": "mug", "max_m": 0.02, "why": "프로젝트 소품인 컵을 쥔 손"},
  {"a": "clawd:feet", "b": "railing", "why": "난간 받침 위에 선 Clawd"}
]}
```

이 키트의 한계:

- 방은 하나다. 자리 좌표와 Aiden의 손이 책상에서 멈추는 위치(`vox_body.js`의 `edge`)는 이 방에 맞춰져 있어 다른 배경 세트에는 맞지 않는다.
- 카메라는 기존 `hold`, `dolly`를 쓴다. 연구에서 쓴 서서히 다가가는 카메라와 먼지, 타이핑과 키 눌림, 점프로 자리를 옮기는 동작은 아직 모듈이 아니다. 자리를 옮기는 이벤트는 원장에 적을 수 있지만 `perform`은 컷 안에서 자리를 옮기지 않는다. 컷 안에서 걷는 것은 `aiden` 소품의 `path`뿐이고, Clawd와 Codey는 걷지 않는다.
- 걷기는 Walk_Loop 한 가지다. 문은 앞벽 한 곳이고 복도는 그 뒤 하나다. 서는 Aiden의 손 닿기 자리(책상 모서리, 뚜껑, 손잡이)는 이 방에 맞춰져 있다.
- 3D 무대 검사와 겹침 검사는 상태와 기하를 본다. 픽셀(꺼진 글자의 밝기, 창 밝기)은 보지 않는다. 겹침은 상자로 재므로 블록이 아닌 둥근 형태(Codey)는 실제보다 크게 잡힌다.
- 여러 화자의 음성을 한 트랙에서 나누는 계약은 없다. 화자마다 stem을 따로 준비한다.
- 원장 형식이 다루는 범위는 [연속성 원장](../../../../../.agents/skills/fishcut/references/continuity-ledger.md)을 따른다.

## 화면에 넣기

- `visual3d.render {cuts}`가 컷마다 투명 배경 클립을 visual 트랙에 놓는다. `track_id`로 화면 트랙을 주면 화면 틀의 화면 영역에 놓인다. 소리와 자막은 문서의 트랙이 맡고 컷은 영상만 낸다. toon3d 컷도 같다.
- letterbox(dev-demo): 컷을 1080x900으로 만들고 컷 시작을 그 문장의 단어 시각에 맞춘다.
- fullscreen: 컷을 1080x1920으로 만든다. 자막 띠(y 1250~1470)에는 얼굴, 간판, 핵심 물체를 두지 않는다. 고정 제목이나 제목 쌓기는 없다.
- 출처: `facts.md` 화면 출처에 "직접 제작(Blender, Unity)", "직접 제작(CozyClay)" 또는 "직접 제작(toon3d)"과 3D 무대 코드 경로를 적고, 텍스처로 붙인 캡처는 캡처마다 원래 출처를 적는다.
- 3D 무대 코드, plan과 제작에 필요한 텍스처/출처는 커밋한다. 컷 mp4와 `render/3d-build/`의 중간 프레임, Unity 캐시와 로그는 커밋하지 않는다.
