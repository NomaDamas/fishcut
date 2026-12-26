# 인물 리그 (시험)

HyperFrames 장면 안의 `<canvas>`에 막대 인물과 사무실 소품을 `t`로 그리는 모듈이다. 에셋, 유료 호출, 3D 도구 없이 직장인 상황극을 만든다.

- 상태: **시험**이다. 샘플 한 편으로 돌아가는 것과 결정성을 확인했다. 일반 제작 경로로 올리기 전에 남은 일은 아래 "제작 경로까지 남은 일"에 있다.
- 결정: `docs/decisions/2026-11.md`의 「막대 인물 리그 시험」.
- 새 렌더 엔진, 화면 틀, 대본 스타일이 아니다. 렌더, 자막, 음성, 정렬, 믹스는 Fishcut 것을 그대로 쓰고 이 폴더는 그림만 맡는다.

- 이름으로 고르는 장면 묶음(리그 프리셋)은 `presets/`에 있다. 막대 인물 쇼츠 한 편 전체를 canvas로 그리는 `stick-figure`의 계약은 `presets/stick-figure/README.md`다.

## 파일

| 파일 | 내용 |
|---|---|
| `rig.js` | `window.RIG`. `drawStick`, `drawFace`, `ik`, `limbPts`, `POSE`, 그리기 기본 함수, `applyCam`, 키프레임 `kf`, 장면 등록 `scene` |
| `rig-props.js` | `window.PROPS`. 사무실 배경과 소품, 말풍선, 채팅, 인물 외형, 한국어 줄바꿈 `wrapKo`, 폭 맞춤 `fitSize`. `rig.js` 뒤에 불러온다 |
| `example/` | 샘플 한 편의 `scenes.js`, `lines.json`, `cues.json`(가상의 사무실 상황, 사실 주장 없음). 장면 4개 |
| `LICENSE` | 원본의 MIT 고지. 프로젝트에는 `hf/src/rig-LICENSE.txt`로 함께 복사된다 |

원본은 claude-animation-skills의 stick-figure 스킬(MIT)이다. 해적 소품, 안대, 벨트, 줄무늬, 실루엣과 로고, 이름표를 뺐고 훅 `hat`, `torsoDeco`, `overFace`는 유지한다. 업스트림의 `render.js`, `make.sh`, `align.py`, `audio.py`와 자막 코드는 옮기지 않았다.

## 쓰는 길

제작에서 이 모듈을 쓰는 길은 리그 프리셋 하나다. `stick_preset.py`가 프리셋 주제를 컴포지션 폴더로 조립하면서 `rig.js`를 복사하고, 도구(`scripts/tools/stick-preset.ts`)가 그 폴더를 공급자로 렌더한다(`presets/stick-figure/README.md`). `rig-props.js`와 `example/`은 프리셋 밖에서 장면 코드를 쓸 때의 소품과 샘플이다. 프로젝트에 모듈을 넣는 도구는 없다(옛 프로젝트용 설치 스크립트는 #947에서 지웠다).

## 장면 쓰기

```js
window.SCENES = {};
(() => {
	const { RIG, PROPS: P, TL } = window;
	const C = TL.cues; // 큐 이름 -> 초
	RIG.scene("door", (ctx, t) => {
		P.officeBG(ctx, t, { x: 540, y: 960, z: 1 }, { floor: 1180 });
		const shocked = t >= C.door.empty;
		RIG.drawStick(ctx, {
			...P.WORKER, x: 300, y: 1190, s: 760,
			arms: shocked ? RIG.POSE.handsUp.arms : RIG.POSE.idle.arms,
			face: shocked ? { eyes: "wide", mouth: "o" } : { mouth: "smile" },
		});
		P.popped(ctx, 700, 700, P.popAt(t, C.door.empty), () =>
			RIG.text(ctx, "텅", 700, 700, 170, P.MARK, RIG.INK, 16),
		);
	});
})();
```

- `lines.json`의 장면 id마다, 그리고 `end`까지 `RIG.scene`을 하나씩 쓴다. `draw(ctx, t, s0)`는 그 프레임 전체를 다시 그린다. `main.js`가 보이는 장면만 부른다.
- **시각:** 초를 코드에 쓰지 않고 큐에서 읽는다. 동작 길이(0.2초 등)만 코드에 둔다. 절대 시각 `t`와 큐를 비교하면 장면이 바뀌어도 계산이 같다.
- **결정성:** 값은 `t`와 시드 고정 `rng`에서만 나온다. `Math.random`, `Date.now`, 타이머와 프레임 사이에 남는 상태를 쓰지 않는다.
- **단위:** `drawStick`의 `hat`, `torsoDeco`, `overFace`, `prop` 훅은 인물 단위(키가 약 0.96인 좌표)로 그린다. 픽셀 단위 소품(`drawPhone` 등)을 훅 안에서 부르면 화면이 덮이므로 인물을 그린 뒤 픽셀 좌표로 그린다.
- **글자:** 한글은 `RIG.text`나 `P.fitSize`처럼 `fontOf`를 거쳐 Pretendard 400, 600, 800만 쓴다. 폭은 글자 수가 아니라 `measureText`로 잰다. 긴 문구는 `P.wrapKo`로 공백에서 먼저 끊고, `P.drawSpeech`에 문자열을 주면 안전 영역 안에서 알아서 줄바꿈한다.
- **안전 영역:** 글자는 `RIG.SAFE` 안에 둔다. `rig.js` 원본은 숫자를 갖지 않고(`null`), `rig-props.js`로 글자를 놓는 페이지가 사본에 `packages/core/templates/safe-zones.json`의 세 플랫폼 공통 영역을 적는다. 자막 띠는 틀이 정한 y 1250~1470이고 그 자리에는 얼굴이나 읽을 글자를 두지 않는다.
- **장면 푸시:** `main.js`가 장면마다 section을 2.5% 밀어 넣는다. 끝 장면이 앞 장면과 같은 그림이면 `example/scenes.js`처럼 끝 장면의 `cam.z`를 1.025로 시작해 이음매를 없앤다.

## 글꼴

canvas는 글꼴이 도착하기 전에 대체 글꼴로 그린다. `rig.js`는 불러올 때 세 굵기를 `document.fonts.load`로 요청하고, 그린 시점에 빠진 글꼴이 있으면 `console.error`로 알린다. 샘플 렌더의 시작 프레임과 소품 시트에서 Pretendard로 그려진 것을 눈으로 확인했다.

## 시험에서 잰 것 (2026-11-04, HyperFrames 0.8.64)

샘플은 15.5초, 장면 5개(끝 장면 포함)다. 다른 작업이 함께 도는 MacBook에서 잰 값이다.

| 항목 | 값 |
|---|---|
| 렌더 | 12.1~24.1초, 영상 1초당 0.8~1.6초(`-w 4`, 10회. 중앙값 14.7초) |
| 파일 | `-q delivery`로 9.6MB(5.2Mbps) |
| 장면 한 개의 코드 | 포맷 기준 약 40~70줄 |
| PNG 시퀀스 3회 | 465프레임 모두 바이트까지 같음 |
| MP4 반복 7회 | 6회는 첫 렌더와 `./fishcut compare` MATCH. 1회는 한 GOP의 34프레임이 달랐고 최소 PSNR 63.04dB. 소리는 같음 |

MP4 1회의 차이는 원인을 확정하지 못했다. PNG 시퀀스가 같으므로 canvas 계산 탓일 가능성은 낮지만 MP4 경로의 캡처 단계까지 배제한 것은 아니다. 허용치를 낮춰 통과로 처리하지 않았다.

## 남은 차이 (#855)

| 항목 | 처리 |
|---|---|
| `rig.js`의 `ease`, `easeOut`이 화면 틀 `core.js`의 `window.K.easeInOut`, `K.easeOut`과 같은 식 | 그대로 둔다. `rig.js`는 `core.js` 없이 Node에서 `require`로 시험하고, 프로젝트에 복사돼 그 사본으로 렌더되는 독립 모듈이다. `window.K`에 기대면 시험과 복사본이 `core.js`의 순서와 버전에 묶인다. 식이 같다는 것만 여기 적는다 |
| 패럴랙스 처리 | 하나다. `applyCam(ctx, cam, depth)`가 깊이만큼 카메라를 덜 옮기고, `rig-props.js`의 `officeBG`가 층마다(0.25, 0.35, 0.6, 1) 그것을 부른다. 다른 사본은 없다 |

## 제작 경로까지 남은 일

1. 프리셋 밖 장면 코드의 길. `rig-props.js`와 장면 코드를 프로젝트 컴포지션에 넣는 작업이 없다.
2. 첫 단어 시각. 무료 음성의 줄 첫 단어 자막은 실제 소리보다 0.28~0.46초 빠르다. 공유 TTS 코드의 문제라 여기서 고치지 않았다.
3. 편집기 표시. 인물 동작은 코드로만 바꾼다.
4. 사람의 검수. 소리와 연속 재생의 평가는 아직 사람이 하지 않았다.
5. 영상 여러 편에서 쓰인 소품만 남기고 나머지를 프로젝트 코드로 내리는 정리.
