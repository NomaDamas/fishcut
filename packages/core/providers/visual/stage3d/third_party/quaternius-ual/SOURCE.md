# Quaternius Universal Animation Library (Standard), 일부

- 원본: https://quaternius.itch.io/universal-animation-library, 변경 이력 기준 v3.0 (2026-06-16), 받은 날짜 2026-11-07
- 라이선스: CC0 1.0 (`LICENSE.txt`, 원본 zip의 파일 그대로)
- 원본 zip SHA-256: `cc73fc4e495b82958207316596317a3f40b9fa38065bde1027937452da537724`
- 여기 있는 것: 파일 둘.
    - `motion.js`: `Sitting_Idle_Loop`, `Sitting_Talking_Loop` 두 클립에서 골반부터 두 손과 `spine_03`까지 가는 관절의 회전과 이동 값만 숫자로 옮겼다. 메시, 손가락, 다리, 머리는 없다. `window.BODY_MOTION`을 정의한다.
    - `walk.js`(2026-11-08 추가, #951): `Walk_Loop` 한 주기(1.333초)를 초당 30번 샘플링해 관절 11개(골반, 양쪽 허벅지, 발목, 발끝, 어깨, 손)의 월드 위치만 미터 단위로 담았다. 회전, 메시, 손가락은 없다. 제자리 걷기이고 +Z로 걷는다. `window.WALK_MOTION`을 정의한다. 읽은 파일은 같은 zip의 `Unreal-Godot/UAL1_Standard.glb`다.
- 쓰는 곳: toon3d 페이지가 `ual_motion.js`, `ual_walk.js`라는 이름으로 복사해 읽는 코드보다 먼저 싣는다(`packages/core/providers/visual/stage3d/toon3d/render.py`의 `THIRD_PARTY`).
    - 블록 몸(`src/vox_body.js`)이 앉은 클립을 메시 없는 골격에 재생하고 척추의 돌림과 팔의 방향만 가져간다.
    - 서고 걷는 몸(`src/vox_walk.js`)의 발, 골반, 손이 걷기 궤적을 걸은 거리만큼 따라간다.
- 만든 방법: 원본 zip의 glTF를 struct와 json으로 데이터로만 읽고 노드 계층을 따라 값을 계산해 JSON으로 썼다. 원본의 어떤 실행 파일도 돌리지 않았다. 변환 스크립트는 연구 폴더와 프로젝트 폴더에 있고 이 저장소에는 넣지 않았다. 다른 클립이 필요하면 같은 방법으로 원본에서 다시 뽑는다.
