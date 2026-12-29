# Rust 렌더 엔진

이 문서는 Fishcut의 편집 경계를 지키면서 렌더 성능을 개선하는 Rust 엔진의 정본이다. 현재 단계는 Rust rasterizer 교체가 아니라 persistent frame cache와 worker protocol이다.

## 성능 기준

2026-12-22 현재 브라우저 합성기 기준은 다음과 같다.

| 항목 | 기준값 |
| --- | --- |
| playback | 102.0 fps |
| seek 최대 | 36.8 ms |
| preview/export 최소 PSNR | 32.87 dB |
| 한글 glyph centroid 최대 차이 | 0 px |

기준 측정은 `bun scripts/proof/bench/compositor/bench.ts --candidates browser`로 다시 만들 수 있다. cold preview, warm frame, repeated seek, playback, export throughput은 서로 다른 지표로 기록한다.

`10000배`는 전체 cold render의 성능 약속으로 쓰지 않는다. 변경 없는 frame을 cache hit로 처리해 렌더 작업을 생략한 논리적 배수는 별도 지표로 기록하고, 사용자가 체감하는 성능은 각 경로의 p50, p95, max와 speedup으로 보고한다.

## 지키는 편집 경계

- `Planner`가 frame plan과 `plan_hash`를 만든다.
- preview와 export가 같은 plan을 사용한다.
- document revision, source clock, frame grid, layer order, raw draft field를 보존한다.
- 편집 명령은 daemon이 소유하고 renderer는 문서를 직접 수정하지 않는다.
- Chromium compositor는 한글 glyph와 색상 parity를 보장하는 fallback으로 유지한다.

## Rust 첫 단계

`native/render-engine`은 다음을 제공한다.

- `document_revision`, `plan_hash`, frame, asset fingerprint, renderer version, draw size, pixel format, alpha를 포함한 `RenderKey`
- bounded LRU frame cache
- document revision 변경 시 이전 frame 폐기
- 같은 key의 single-flight reservation
- 길이 접두 JSON header + raw RGBA payload protocol
- stdin이 닫힐 때까지 유지되는 `fishcut-render-worker`

렌더 backend는 아직 이 crate의 책임이 아니다. 다음 단계에서 cache miss만 Metal/wgpu backend에 보내고, text, LUT, unsupported codec은 Chromium fallback으로 보낸다.

워커는 기본으로 꺼져 있다. 꺼진 데몬에서 미리보기가 cache 때문에 느려지지 않게 하는 약속은 셋이다(#2973).

- 첫 frame에서 한 번 묻고, 데몬이 `enabled: false`라고 답하면 그 렌더러는 다시 묻지 않는다.
- 캔버스는 cache에 넣거나 native 결과와 견줄 frame만 다시 읽는다(`getImageData`).
- document revision과 글꼴 식별자는 `setDocument`가 문서와 함께 받는다. 편집 때문에 렌더러와 소리를 새로 만들지 않는다.

## 검증

```sh
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo fmt --manifest-path native/render-engine/Cargo.toml -- --check
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo test --manifest-path native/render-engine/Cargo.toml
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo run --release --manifest-path native/render-engine/Cargo.toml --bin fishcut-render-cache-bench
```

현재 cache benchmark는 1920x1080 RGBA frame 하나를 warm 상태에서 metadata lookup한다. 최신 측정값은 100,000회, 15.510ms, lookup당 0.155us였다. 1ms의 가상 cold metadata 기준과 비교한 6,447.5배이며 전체 video render speedup이 아니다.

## 다음 단계

1. daemon이 Rust worker를 한 번 띄우고 preview/export가 재사용
2. TypeScript `hashPlan`과 Rust key vector를 공유하는 protocol test
3. Chromium frame payload를 cache miss에만 worker로 전달
4. cache hit, source decode, IPC copy 시간을 cold/warm/seek/export별로 측정
5. Metal 우선 wgpu backend를 추가하고 pixel tolerance 검증
6. glyph raster mismatch나 unsupported effect는 Chromium fallback
