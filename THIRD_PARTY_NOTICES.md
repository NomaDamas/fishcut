# 제3자 고지

별도 고지가 있는 원본을 제외한 이 저장소의 코드와 문서는 Apache-2.0 라이선스입니다(`LICENSE`). 이 파일은 저장소에 함께 들어 있는 남의 자료와, 실행할 때 설치하거나 부르는 남의 패키지, 프로그램, 모델의 라이선스를 적습니다.

- 이 파일은 `./fishcut licenses`가 만듭니다. 의존성이나 `packages/core/library/`의 자료를 바꾸면 이 명령을 다시 돌립니다. 이미 적힌 라이선스는 다시 묻지 않고, 새 패키지만 npm과 PyPI에 묻습니다.
- 레지스트리에 라이선스가 없어 `확인 필요`로 남은 패키지는 패키지 안의 LICENSE를 확인하고 그 칸을 SPDX 이름으로 고치면 됩니다. 다음 `./fishcut licenses`도 그 값을 그대로 씁니다.
- `./fishcut check`는 네트워크 없이 이 파일이 지금 저장소와 같은지, 의존성 라이선스가 허용 목록 안인지 확인합니다.
- 의존성 허용 목록: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, MPL-2.0, Unlicense. 목록 밖이지만 검토해 받아들인 것은 맨 아래 "허용 목록 밖"에 이유와 함께 있습니다.

## 저장소에 들어 있는 자료

### Supertonic 실행 코드

`packages/core/providers/speech/python/supertonic.py`는 Supertone Inc.의 MIT 코드입니다. 고정 원본: https://github.com/supertone-oss-archive/supertonic/blob/1e9799e964ea4c0dad7cde993b65c3c813a7b373/py/helper.py . 원문 라이선스는 `packages/core/providers/speech/python/SUPERTONIC-CODE-LICENSE`에 보존합니다. 별도로 받는 모델 가중치의 OpenRAIL-M과 구분합니다.

### 막대 인물 리그 코드

`packages/core/providers/visual/hyperframes/rig/`의 `rig.js`, `rig-props.js`는 claude-animation-skills의 stick-figure 스킬 코드를 옮겨 고친 것입니다(MIT). 원문 라이선스는 같은 폴더의 `LICENSE`에 보존하고, stick-figure 프리셋 조립(`stick_preset.py`)이 컴포지션에 `engine-LICENSE.txt`로 함께 복사합니다.

### toon3d 엔진 코드

`packages/core/providers/visual/stage3d/toon3d/src/`는 claude-animation-skills의 MIT 코드를 고쳐 포함합니다. 고정 원본: https://github.com/artemnovitckii/claude-animation-skills/tree/5dbea55c23aa6a5c93dc3cfb5583840513b56b94 . 칠한 그림체(`ink.js`, `look.js`, `cards.js`, `toon2d.js`)는 claude-animated-shorts의 MIT 코드를 고쳐 포함합니다. 고정 원본: https://github.com/mromidev/claude-animated-shorts/tree/e3b817b6afc6cd413466d43f11ba31209e034bbf . 원문 라이선스는 `packages/core/providers/visual/stage3d/toon3d/LICENSE`에 보존합니다. three.js는 새로 넣지 않고 `packages/core/templates/compositions/product-stage/assets/vendor/three.min.js`(r181, MIT, 같은 폴더 `THREE-LICENSE.txt`)를 씁니다.

### Quaternius 동작 클립

`packages/core/providers/visual/stage3d/third_party/quaternius-ual/motion.js`와 `walk.js`는 Quaternius Universal Animation Library(Standard, v3.0)의 세 클립에서 관절 값만 옮긴 데이터입니다(CC0 1.0). 출처: https://quaternius.itch.io/universal-animation-library . 원문 라이선스는 같은 폴더의 `LICENSE.txt`, 고른 범위와 원본 zip의 SHA-256은 `SOURCE.md`에 있습니다.

### 시험용 글꼴

`apps/server/test/fixtures/fonts/GowunDodumSubset.ttf`, `.woff`, `.woff2`는 고운돋움(Gowun Dodum, Copyright 2021 The Gowun Dodum Project Authors, github.com/google/fonts `ofl/gowundodum`)에서 시험 글자만 남긴 부분 집합입니다. SIL Open Font License 1.1이고 예약 글꼴 이름이 없습니다. 원문은 같은 폴더의 `OFL.txt`입니다. 시험에만 쓰고 앱에 넣지 않습니다.

### list-card 화면 틀의 글꼴

`packages/core/templates/compositions/list-card/hf/assets/fonts/`의 글꼴은 원본 파일을 바꾸지 않고 포함하며 Fishcut CLI의 `create --frame`이 새 프로젝트로 복사합니다. 둘 다 SIL Open Font License 1.1이고 예약 글꼴 이름이 있어 고친 판에는 원래 이름을 쓰지 않습니다.

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `SourceSerif4-Regular.otf`, `SourceSerif4-It.otf` | Source Serif 4, Adobe (github.com/adobe-fonts/source-serif, release 브랜치 `OTF/`) | OFL-1.1, 예약 글꼴 이름 ‘Source’. 원문 `LICENSE-SourceSerif4.md` |
| `NanumMyeongjo-ExtraBold.ttf` | 나눔명조, NAVER (github.com/google/fonts `ofl/nanummyeongjo`) | OFL-1.1, 예약 글꼴 이름 Nanum 등. 원문 `OFL-NanumMyeongjo.txt` |

### README 시연의 사진과 나레이션

`scripts/readme-demo/project/media/imported/`의 사진 여섯 장은 NASA가 공개한 사진을 9:16으로 자른 것입니다. 조건은 NASA Images and Media Usage Guidelines(https://www.nasa.gov/nasa-brand-center/images-and-media/)입니다. 출처를 적고 쓰며, NASA가 Fishcut을 보증하지 않습니다. 같은 사진이 README의 시연(`docs/assets/readme-demo.gif`, `docs/assets/readme-demo.mp4`)에 나옵니다. 나레이션 `media/speech/narration.flac`은 이 저장소에서 쓴 문장을 Qwen3-TTS의 기본 목소리로 합성한 것입니다. 앱에는 넣지 않습니다.

| 파일 | 출처 | 저작 표시 |
|---|---|---|
| `voyager-model.jpg` | https://images.nasa.gov/details/PIA14111 | NASA/JPL-Caltech |
| `deep-space-antenna.jpg` | https://images.nasa.gov/details/PIA25136 | NASA/JPL-Caltech |
| `voyager-1-launch-1977.jpg` | https://images.nasa.gov/details/PIA21747 | NASA/JPL-Caltech/KSC |
| `jupiter-great-red-spot.jpg` | https://images.nasa.gov/details/PIA01384 | NASA/JPL |
| `pale-blue-dot-1990.jpg` | https://images.nasa.gov/details/PIA23645 | NASA/JPL-Caltech |
| `voyager-interstellar.jpg` | https://images.nasa.gov/details/PIA17462 | NASA/JPL-Caltech |

### 폰트, 모션 미리보기 자료와 그 밖의 파일

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `packages/core/library/animations/title-cards/desert/desert.mp4` | 이 저장소의 scene.py를 Blender로 짓고 Unity로 렌더한 제목 카드 배경 | Apache-2.0, 이 저장소 |
| `packages/core/library/animations/title-cards/desert/plan.json` | 이 저장소에서 만든 제목 카드 배경의 렌더 계획(packages/core/providers/visual/stage3d/render.sh) | Apache-2.0, 이 저장소 |
| `packages/core/library/animations/title-cards/desert/scene.py` | 이 저장소에서 만든 제목 카드 배경의 Blender 장면 코드 | Apache-2.0, 이 저장소 |
| `packages/core/library/fonts/Pretendard-ExtraBold.otf` | Pretendard, Kil Hyung-jin (github.com/orioncactus/pretendard) | OFL-1.1, 원문 `packages/core/library/fonts/OFL.txt` |
| `packages/core/library/fonts/Pretendard-Regular.otf` | Pretendard, Kil Hyung-jin (github.com/orioncactus/pretendard) | OFL-1.1, 원문 `packages/core/library/fonts/OFL.txt` |
| `packages/core/library/fonts/Pretendard-SemiBold.otf` | Pretendard, Kil Hyung-jin (github.com/orioncactus/pretendard) | OFL-1.1, 원문 `packages/core/library/fonts/OFL.txt` |

### 로고(상표)

로고 파일은 들어 있지 않습니다. `packages/core/library/logos/source.json`이 있으면 거기 적힌 곳에서 받습니다.

### 화면 아이콘 그림

웹 화면의 아이콘은 npm 패키지 `react-icons`(MIT)가 묶어 오는 아이콘 세트의 그림입니다. `apps/web/src/shared/ui/icons.tsx`가 가져오는 세트와 그 그림의 라이선스입니다.

| 세트 | 가져오는 곳 | 원본 | 그림 라이선스 |
|---|---|---|---|
| Lucide | `react-icons/lu` | https://lucide.dev | ISC (Lucide Contributors). Feather에서 온 일부 그림은 MIT (Cole Bemis). |
| Simple Icons | `react-icons/si` | https://simpleicons.org | CC0-1.0. 그림은 각 브랜드의 상표이고 아래 표에 따로 적습니다. |
| Tabler Icons | `react-icons/tb` | https://tabler.io/icons | MIT (Paweł Kuna). |

브랜드 로고 아이콘은 각 회사의 상표이고, 이 저장소의 Apache-2.0 라이선스는 로고에 적용되지 않습니다. 화면에서 그 서비스나 에이전트를 가리킬 때만 씁니다.

| 아이콘 | 상표 | 받은 곳 | 메모 |
|---|---|---|---|
| `SiCursor` | Cursor | https://simpleicons.org | Trademark of Anysphere. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiDeepseek` | DeepSeek | https://simpleicons.org | Trademark of DeepSeek. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiFacebook` | Facebook | https://simpleicons.org | Trademark of Meta. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiGithubcopilot` | GitHub Copilot | https://simpleicons.org | Trademark of GitHub. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiGooglegemini` | Gemini | https://simpleicons.org | Trademark of Google. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiInstagram` | Instagram | https://simpleicons.org | Trademark of Meta. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiLmstudio` | LM Studio | https://simpleicons.org | Trademark of Element Labs. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiMeta` | Meta | https://simpleicons.org | Trademark of Meta. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiMistralai` | Mistral AI | https://simpleicons.org | Trademark of Mistral AI. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiMoonshotai` | Moonshot AI | https://simpleicons.org | Trademark of Moonshot AI. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiOllama` | Ollama | https://simpleicons.org | Trademark of Ollama. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiOpencode` | OpenCode | https://simpleicons.org | Trademark of Anomaly. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiOpenrouter` | OpenRouter | https://simpleicons.org | Trademark of OpenRouter. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiReddit` | Reddit | https://simpleicons.org | Trademark of Reddit. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiTiktok` | TikTok | https://simpleicons.org | Trademark of ByteDance. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiX` | X | https://simpleicons.org | Trademark of X Corp. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiYoutube` | YouTube | https://simpleicons.org | Trademark of Google. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `SiYoutubeshorts` | YouTube Shorts | https://simpleicons.org | Trademark of Google. Simple Icons (CC0) SVG via react-icons. Identification use only. |
| `TbBrandLinkedin` | LinkedIn | https://tabler.io/icons | Trademark of LinkedIn. Tabler Icons (MIT) SVG via react-icons. Identification use only. |
| `TbBrandOpenai` | OpenAI | https://tabler.io/icons | Trademark of OpenAI. Tabler Icons (MIT) SVG via react-icons. Identification use only. |

### 오디오

효과음과 BGM 파일과 그 메타데이터는 들어 있지 않습니다. 색인이 없으므로 연결하지 말고, 이용 조건을 확인한 효과음 폴더와 BGM 폴더를 `audio_index.py build`로 각각 색인합니다(`README.md`의 시작하기 3).

## 설치해서 쓰는 패키지

저장소에 들어 있지 않고, 처음 쓸 때 bun과 uv가 설치합니다.

### npm: `apps/desktop/electron/bun.lock`

`bun install --frozen-lockfile`이 이 잠금 파일대로 설치합니다. 개발할 때만 쓰는 `devDependencies`는 적지 않습니다. 비고에 플랫폼이 있는 패키지는 그 플랫폼에서만 설치되고, `설치되지 않음`은 bun이 지원하지 않는 플랫폼용이라 어디에도 설치되지 않는 패키지입니다.
`electron`은 빌드 도구가 `devDependencies`에만 받지만 앱이 실행하고 배포하는 패키지라 적습니다.

| 패키지 | 버전 | 라이선스 | 비고 |
|---|---|---|---|
| `@electron-internal/extract-zip` | 1.0.8 | MIT |  |
| `@electron/get` | 5.1.0 | MIT |  |
| `@types/node` | 24.19.2 | MIT |  |
| `debug` | 4.4.3 | MIT |  |
| `electron` | 45.0.0 | MIT |  |
| `env-paths` | 3.0.0 | MIT |  |
| `graceful-fs` | 4.2.11 | ISC |  |
| `ms` | 2.1.3 | MIT |  |
| `progress` | 2.0.3 | MIT |  |
| `semver` | 7.8.5 | ISC |  |
| `sumchecker` | 3.0.1 | Apache-2.0 |  |
| `undici` | 7.30.1 | MIT |  |
| `undici-types` | 7.24.6 | MIT |  |

### npm: `bun.lock`

`bun install --frozen-lockfile`이 이 잠금 파일대로 설치합니다. 개발할 때만 쓰는 `devDependencies`는 적지 않습니다. 비고에 플랫폼이 있는 패키지는 그 플랫폼에서만 설치되고, `설치되지 않음`은 bun이 지원하지 않는 플랫폼용이라 어디에도 설치되지 않는 패키지입니다.

| 패키지 | 버전 | 라이선스 | 비고 |
|---|---|---|---|
| `@anthropic-ai/sdk` | 0.129.0 | MIT |  |
| `@aws-sdk/client-bedrock-runtime` | 3.1127.0 | Apache-2.0 |  |
| `@aws-sdk/core` | 3.981.0 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-env` | 3.972.84 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-http` | 3.972.86 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-ini` | 3.973.30 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-login` | 3.972.92 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-node` | 3.972.82 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-node` | 3.972.97 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-process` | 3.972.84 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-sso` | 3.973.28 | Apache-2.0 |  |
| `@aws-sdk/credential-provider-web-identity` | 3.972.90 | Apache-2.0 |  |
| `@aws-sdk/eventstream-handler-node` | 3.972.42 | Apache-2.0 |  |
| `@aws-sdk/middleware-eventstream` | 3.972.38 | Apache-2.0 |  |
| `@aws-sdk/middleware-websocket` | 3.972.66 | Apache-2.0 |  |
| `@aws-sdk/nested-clients` | 3.998.3 | Apache-2.0 |  |
| `@aws-sdk/signature-v4-multi-region` | 3.996.52 | Apache-2.0 |  |
| `@aws-sdk/token-providers` | 3.1127.0 | Apache-2.0 |  |
| `@aws-sdk/token-providers` | 3.1166.0 | Apache-2.0 |  |
| `@aws-sdk/types` | 3.975.1 | Apache-2.0 |  |
| `@aws-sdk/xml-builder` | 3.972.43 | Apache-2.0 |  |
| `@aws/lambda-invoke-store` | 0.3.0 | Apache-2.0 |  |
| `@babel/runtime` | 7.29.14 | MIT |  |
| `@babel/runtime` | 8.1.0 | MIT |  |
| `@base-ui/react` | 1.9.0 | MIT |  |
| `@base-ui/utils` | 0.5.0 | MIT |  |
| `@earendil-works/pi-agent-core` | 1.10.0 | MIT |  |
| `@earendil-works/pi-ai` | 1.10.0 | MIT |  |
| `@earendil-works/pi-codemode` | 1.10.0 | MIT |  |
| `@earendil-works/pi-coding-agent` | 1.10.0 | MIT |  |
| `@earendil-works/pi-mcp` | 1.10.0 | MIT |  |
| `@earendil-works/pi-schema` | 1.10.0 | MIT |  |
| `@earendil-works/pi-telemetry` | 1.10.0 | MIT |  |
| `@earendil-works/pi-tui` | 1.10.0 | MIT |  |
| `@floating-ui/core` | 1.8.0 | MIT |  |
| `@floating-ui/dom` | 1.8.0 | MIT |  |
| `@floating-ui/react-dom` | 2.1.9 | MIT |  |
| `@floating-ui/utils` | 0.2.12 | MIT |  |
| `@google/genai` | 3.6.1 | Apache-2.0 |  |
| `@isaacs/nonrecursive-glob-match` | 1.1.0 | BlueOak-1.0.0 |  |
| `@protobufjs/aspromise` | 1.1.2 | BSD-3-Clause |  |
| `@protobufjs/base64` | 1.1.2 | BSD-3-Clause |  |
| `@protobufjs/codegen` | 2.0.5 | BSD-3-Clause |  |
| `@protobufjs/eventemitter` | 1.1.1 | BSD-3-Clause |  |
| `@protobufjs/fetch` | 1.1.1 | BSD-3-Clause |  |
| `@protobufjs/float` | 1.0.2 | BSD-3-Clause |  |
| `@protobufjs/path` | 1.1.2 | BSD-3-Clause |  |
| `@protobufjs/pool` | 1.1.0 | BSD-3-Clause |  |
| `@protobufjs/utf8` | 1.1.2 | BSD-3-Clause |  |
| `@silvia-odwyer/photon-node` | 0.3.4 | Apache-2.0 |  |
| `@smithy/core` | 3.41.0 | Apache-2.0 |  |
| `@smithy/credential-provider-imds` | 4.5.2 | Apache-2.0 |  |
| `@smithy/fetch-http-handler` | 5.8.1 | Apache-2.0 |  |
| `@smithy/node-http-handler` | 4.12.1 | Apache-2.0 |  |
| `@smithy/node-http-handler` | 4.14.2 | Apache-2.0 |  |
| `@smithy/signature-v4` | 5.7.5 | Apache-2.0 |  |
| `@smithy/types` | 4.20.0 | Apache-2.0 |  |
| `@stablelib/base64` | 1.0.1 | MIT |  |
| `@types/node` | 26.6.6 | MIT |  |
| `@types/retry` | 0.12.0 | MIT |  |
| `agent-base` | 7.1.4 | MIT |  |
| `agent-base` | 9.0.0 | MIT |  |
| `balanced-match` | 4.0.4 | MIT |  |
| `base64-js` | 1.5.1 | MIT |  |
| `bignumber.js` | 9.3.1 | MIT |  |
| `bowser` | 2.15.0 | MIT |  |
| `brace-expansion` | 5.0.12 | MIT |  |
| `buffer-equal-constant-time` | 1.0.1 | BSD-3-Clause |  |
| `chalk` | 6.0.0 | MIT |  |
| `cross-spawn` | 7.1.2 | MIT |  |
| `data-uri-to-buffer` | 4.0.1 | MIT |  |
| `debug` | 4.4.3 | MIT |  |
| `diff` | 8.0.4 | BSD-3-Clause |  |
| `ecdsa-sig-formatter` | 1.0.11 | Apache-2.0 |  |
| `extend` | 3.0.2 | MIT |  |
| `fast-sha256` | 1.3.0 | Unlicense |  |
| `fetch-blob` | 3.2.0 | MIT |  |
| `formdata-polyfill` | 4.0.10 | MIT |  |
| `gaxios` | 7.3.1 | Apache-2.0 |  |
| `gcp-metadata` | 8.1.2 | Apache-2.0 |  |
| `get-east-asian-width` | 1.6.0 | MIT |  |
| `google-auth-library` | 10.9.1 | Apache-2.0 |  |
| `google-logging-utils` | 1.1.3 | Apache-2.0 |  |
| `graceful-fs` | 4.2.12 | BlueOak-1.0.0 |  |
| `harfbuzzjs` | 1.6.4 | MIT |  |
| `highlight.js` | 10.7.3 | BSD-3-Clause |  |
| `hosted-git-info` | 9.0.3 | ISC |  |
| `http-proxy-agent` | 9.1.0 | MIT |  |
| `https-proxy-agent` | 7.0.6 | MIT |  |
| `https-proxy-agent` | 9.1.0 | MIT |  |
| `ignore` | 7.0.8 | MIT |  |
| `isexe` | 2.0.0 | ISC |  |
| `jiti` | 2.7.0 | MIT |  |
| `json-bigint` | 1.0.0 | MIT |  |
| `json-schema-to-ts` | 3.1.1 | MIT |  |
| `jwa` | 2.0.1 | MIT |  |
| `jws` | 4.0.1 | MIT |  |
| `long` | 5.3.2 | Apache-2.0 |  |
| `lovely-mermaid` | 0.3.3 | Apache-2.0 |  |
| `lru-cache` | 11.5.3 | BlueOak-1.0.0 |  |
| `marked` | 18.0.11 | MIT |  |
| `marked-cjk-friendly` | 0.1.2 | MIT |  |
| `minimatch` | 11.0.9 | BlueOak-1.0.0 |  |
| `ms` | 2.1.3 | MIT |  |
| `node-domexception` | 1.0.0 | MIT |  |
| `node-fetch` | 3.3.2 | MIT |  |
| `openai` | 7.59.0 | Apache-2.0 |  |
| `p-retry` | 4.6.2 | MIT |  |
| `partial-json` | 0.1.7 | MIT |  |
| `path-key` | 3.1.1 | MIT |  |
| `proper-lockfile` | 4.1.2 | MIT |  |
| `protobufjs` | 7.6.6 | BSD-3-Clause |  |
| `proxy-agent-negotiate` | 1.1.0 | MIT |  |
| `qrcode.react` | 4.2.0 | ISC |  |
| `quickjs-wasi` | 3.6.2 | MIT |  |
| `react` | 19.3.0 | MIT |  |
| `react-dom` | 19.3.0 | MIT |  |
| `react-icons` | 5.7.0 | MIT |  |
| `reselect` | 5.3.0 | MIT |  |
| `retry` | 0.12.0 | MIT |  |
| `retry` | 0.13.1 | MIT |  |
| `safe-buffer` | 5.2.1 | MIT |  |
| `scheduler` | 0.28.0 | MIT |  |
| `semver` | 7.8.5 | ISC |  |
| `shebang-command` | 2.0.0 | MIT |  |
| `shebang-regex` | 3.0.0 | MIT |  |
| `signal-exit` | 3.0.7 | ISC |  |
| `standardwebhooks` | 1.3.0 | MIT |  |
| `ts-algebra` | 2.0.0 | MIT |  |
| `tslib` | 2.9.1 | 0BSD |  |
| `typebox` | 1.3.27 | MIT |  |
| `undici` | 8.12.4 | MIT |  |
| `undici-types` | 8.9.0 | MIT |  |
| `use-sync-external-store` | 1.7.0 | MIT |  |
| `web-streams-polyfill` | 3.3.3 | MIT |  |
| `which` | 2.0.2 | ISC |  |
| `woff2-encoder` | 2.0.0 | MIT |  |
| `ws` | 8.23.0 | MIT |  |
| `yaml` | 2.9.0 | ISC |  |

### npm: `packages/core/providers/visual/hyperframes/bun.lock`

`bun install --frozen-lockfile`이 이 잠금 파일대로 설치합니다. 개발할 때만 쓰는 `devDependencies`는 적지 않습니다. 비고에 플랫폼이 있는 패키지는 그 플랫폼에서만 설치되고, `설치되지 않음`은 bun이 지원하지 않는 플랫폼용이라 어디에도 설치되지 않는 패키지입니다.

| 패키지 | 버전 | 라이선스 | 비고 |
|---|---|---|---|
| `@emnapi/runtime` | 1.11.3 | MIT | freebsd 전용 |
| `@esbuild/aix-ppc64` | 0.28.2 | MIT | aix ppc64 전용 |
| `@esbuild/android-arm` | 0.28.2 | MIT | android arm 전용 |
| `@esbuild/android-arm64` | 0.28.2 | MIT | android arm64 전용 |
| `@esbuild/android-x64` | 0.28.2 | MIT | android x64 전용 |
| `@esbuild/darwin-arm64` | 0.28.2 | MIT | darwin arm64 전용 |
| `@esbuild/darwin-x64` | 0.28.2 | MIT | darwin x64 전용 |
| `@esbuild/freebsd-arm64` | 0.28.2 | MIT | freebsd arm64 전용 |
| `@esbuild/freebsd-x64` | 0.28.2 | MIT | freebsd x64 전용 |
| `@esbuild/linux-arm` | 0.28.2 | MIT | linux arm 전용 |
| `@esbuild/linux-arm64` | 0.28.2 | MIT | linux arm64 전용 |
| `@esbuild/linux-ia32` | 0.28.2 | MIT | linux ia32 전용 |
| `@esbuild/linux-loong64` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/linux-mips64el` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/linux-ppc64` | 0.28.2 | MIT | linux ppc64 전용 |
| `@esbuild/linux-riscv64` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/linux-s390x` | 0.28.2 | MIT | linux s390x 전용 |
| `@esbuild/linux-x64` | 0.28.2 | MIT | linux x64 전용 |
| `@esbuild/netbsd-arm64` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/netbsd-x64` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/openbsd-arm64` | 0.28.2 | MIT | openbsd arm64 전용 |
| `@esbuild/openbsd-x64` | 0.28.2 | MIT | openbsd x64 전용 |
| `@esbuild/openharmony-arm64` | 0.28.2 | MIT | 설치되지 않음 |
| `@esbuild/sunos-x64` | 0.28.2 | MIT | sunos x64 전용 |
| `@esbuild/win32-arm64` | 0.28.2 | MIT | win32 arm64 전용 |
| `@esbuild/win32-ia32` | 0.28.2 | MIT | win32 ia32 전용 |
| `@esbuild/win32-x64` | 0.28.2 | MIT | win32 x64 전용 |
| `@hono/node-server` | 2.1.1 | MIT |  |
| `@img/colour` | 1.1.0 | MIT |  |
| `@img/sharp-darwin-arm64` | 0.35.4 | Apache-2.0 | darwin arm64 전용 |
| `@img/sharp-darwin-x64` | 0.35.4 | Apache-2.0 | darwin x64 전용 |
| `@img/sharp-freebsd-wasm32` | 0.35.4 | Apache-2.0 | freebsd 전용 |
| `@img/sharp-libvips-darwin-arm64` | 1.3.3 | LGPL-3.0-or-later | darwin arm64 전용 |
| `@img/sharp-libvips-darwin-x64` | 1.3.3 | LGPL-3.0-or-later | darwin x64 전용 |
| `@img/sharp-libvips-linux-arm` | 1.3.3 | LGPL-3.0-or-later | linux arm 전용 |
| `@img/sharp-libvips-linux-arm64` | 1.3.3 | LGPL-3.0-or-later | linux arm64 전용 |
| `@img/sharp-libvips-linux-ppc64` | 1.3.3 | LGPL-3.0-or-later | linux ppc64 전용 |
| `@img/sharp-libvips-linux-riscv64` | 1.3.3 | LGPL-3.0-or-later | 설치되지 않음 |
| `@img/sharp-libvips-linux-s390x` | 1.3.3 | LGPL-3.0-or-later | linux s390x 전용 |
| `@img/sharp-libvips-linux-x64` | 1.3.3 | LGPL-3.0-or-later | linux x64 전용 |
| `@img/sharp-libvips-linuxmusl-arm64` | 1.3.3 | LGPL-3.0-or-later | linux arm64 전용 |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.3 | LGPL-3.0-or-later | linux x64 전용 |
| `@img/sharp-linux-arm` | 0.35.4 | Apache-2.0 | linux arm 전용 |
| `@img/sharp-linux-arm64` | 0.35.4 | Apache-2.0 | linux arm64 전용 |
| `@img/sharp-linux-ppc64` | 0.35.4 | Apache-2.0 | linux ppc64 전용 |
| `@img/sharp-linux-riscv64` | 0.35.4 | Apache-2.0 | 설치되지 않음 |
| `@img/sharp-linux-s390x` | 0.35.4 | Apache-2.0 | linux s390x 전용 |
| `@img/sharp-linux-x64` | 0.35.4 | Apache-2.0 | linux x64 전용 |
| `@img/sharp-linuxmusl-arm64` | 0.35.4 | Apache-2.0 | linux arm64 전용 |
| `@img/sharp-linuxmusl-x64` | 0.35.4 | Apache-2.0 | linux x64 전용 |
| `@img/sharp-wasm32` | 0.35.4 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | freebsd 전용 |
| `@img/sharp-webcontainers-wasm32` | 0.35.4 | Apache-2.0 | 설치되지 않음 |
| `@img/sharp-win32-arm64` | 0.35.4 | Apache-2.0 AND LGPL-3.0-or-later | win32 arm64 전용 |
| `@img/sharp-win32-ia32` | 0.35.4 | Apache-2.0 AND LGPL-3.0-or-later | win32 ia32 전용 |
| `@img/sharp-win32-x64` | 0.35.4 | Apache-2.0 AND LGPL-3.0-or-later | win32 x64 전용 |
| `@puppeteer/browsers` | 3.2.3 | Apache-2.0 |  |
| `@swc/helpers` | 0.5.23 | Apache-2.0 |  |
| `acorn` | 8.19.0 | MIT |  |
| `adm-zip` | 0.6.1 | MIT |  |
| `ansi-regex` | 6.3.0 | MIT |  |
| `ansi-styles` | 6.2.3 | MIT |  |
| `base64-js` | 1.5.1 | MIT |  |
| `brotli` | 1.3.3 | MIT |  |
| `bundle-name` | 4.1.0 | MIT |  |
| `chromium-bidi` | 17.0.2 | Apache-2.0 |  |
| `citty` | 0.2.2 | MIT |  |
| `cliui` | 9.0.1 | ISC |  |
| `clone` | 2.1.2 | MIT |  |
| `compare-versions` | 6.1.1 | MIT |  |
| `css-tree` | 3.2.1 | MIT |  |
| `debug` | 4.4.3 | MIT |  |
| `default-browser` | 5.5.1 | MIT |  |
| `default-browser-id` | 5.0.1 | MIT |  |
| `define-lazy-prop` | 3.0.0 | MIT |  |
| `detect-libc` | 2.1.2 | Apache-2.0 |  |
| `devtools-protocol` | 0.0.1687809 | BSD-3-Clause |  |
| `dfa` | 1.2.0 | MIT |  |
| `emoji-regex` | 10.6.0 | MIT |  |
| `esbuild` | 0.28.2 | MIT |  |
| `escalade` | 3.2.0 | MIT |  |
| `fast-deep-equal` | 3.1.3 | MIT |  |
| `fontkit` | 2.0.4 | MIT |  |
| `get-caller-file` | 2.0.5 | ISC |  |
| `get-east-asian-width` | 1.7.0 | MIT |  |
| `giget` | 3.3.1 | MIT |  |
| `hono` | 4.13.9 | MIT |  |
| `hyperframes` | 0.9.16 | Apache-2.0 |  |
| `ignore` | 5.3.2 | MIT |  |
| `is-docker` | 3.0.0 | MIT |  |
| `is-inside-container` | 1.0.0 | MIT |  |
| `is-wsl` | 3.1.1 | MIT |  |
| `mdn-data` | 2.27.1 | CC0-1.0 |  |
| `mitt` | 3.0.1 | MIT |  |
| `modern-tar` | 0.8.5 | MIT |  |
| `ms` | 2.1.3 | MIT |  |
| `nanoid` | 3.3.19 | MIT |  |
| `open` | 10.2.0 | MIT |  |
| `pako` | 0.2.9 | MIT |  |
| `pend` | 1.2.0 | MIT |  |
| `picocolors` | 1.1.1 | ISC |  |
| `postcss` | 8.5.28 | MIT |  |
| `puppeteer-core` | 25.12.0 | Apache-2.0 |  |
| `restructure` | 3.0.2 | MIT |  |
| `run-applescript` | 7.1.0 | MIT |  |
| `semver` | 7.8.5 | ISC |  |
| `sharp` | 0.35.4 | Apache-2.0 |  |
| `source-map-js` | 1.2.1 | BSD-3-Clause |  |
| `string-width` | 7.2.0 | MIT |  |
| `string-width` | 8.2.2 | MIT |  |
| `strip-ansi` | 7.2.0 | MIT |  |
| `tiny-inflate` | 1.0.3 | MIT |  |
| `tslib` | 2.8.1 | 0BSD |  |
| `typed-query-selector` | 2.12.2 | MIT |  |
| `undici` | 7.25.0 | MIT |  |
| `unicode-properties` | 1.4.1 | MIT |  |
| `unicode-trie` | 2.0.0 | MIT |  |
| `webdriver-bidi-protocol` | 0.4.3 | Apache-2.0 |  |
| `wrap-ansi` | 9.0.2 | MIT |  |
| `ws` | 8.21.3 | MIT |  |
| `wsl-utils` | 0.1.0 | MIT |  |
| `y18n` | 5.0.8 | ISC |  |
| `yargs` | 18.2.0 | MIT |  |
| `yargs-parser` | 22.0.0 | ISC |  |
| `yauzl` | 3.4.0 | MIT |  |
| `zod` | 3.25.76 | MIT |  |

### npm: `scripts/proof/bench/compositor/bun.lock`

`bun install --frozen-lockfile`이 이 잠금 파일대로 설치합니다. 개발할 때만 쓰는 `devDependencies`는 적지 않습니다. 비고에 플랫폼이 있는 패키지는 그 플랫폼에서만 설치되고, `설치되지 않음`은 bun이 지원하지 않는 플랫폼용이라 어디에도 설치되지 않는 패키지입니다.

| 패키지 | 버전 | 라이선스 | 비고 |
|---|---|---|---|

### Python: 스크립트 머리말(PEP 723)과 잠금 파일

`uv run`이 스크립트를 실행할 때 설치합니다. 직접 선언한 패키지와 `.py.lock`에 고정된 하위 의존성을 적습니다. 잠금 파일이 없는 스크립트의 하위 의존성은 이 표에 포함하지 않습니다. 버전을 정하지 않은 패키지는 `exclude-newer` 날짜(2026-09-24) 전에 올라온 가장 높은 버전에서 라이선스를 봤습니다.

| 패키지 | 선언 | 라이선스를 본 버전 | 라이선스 | 쓰는 스크립트 |
|---|---|---|---|---|
| `audioop-lts` | `audioop-lts==0.2.2` | 0.2.2 | PSF-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `audioread` | `audioread==3.1.0` | 3.1.0 | MIT | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `certifi` | `certifi==2026.10.18` | 2026.10.18 | MPL-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `cffi` | `cffi==2.1.1` | 2.1.1 | MIT-0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `charset-normalizer` | `charset-normalizer==3.5.2` | 3.5.2 | MIT | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `cloudpickle` | `cloudpickle==3.1.2` | 3.1.2 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `decorator` | `decorator==5.3.1` | 5.3.1 | BSD-2-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `demucs` | `demucs==4.1.0` | 4.1.0 | MIT | `packages/core/providers/reference/python/separate_job.py` |
| `idna` | `idna==3.20` | 3.20 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `joblib` | `joblib==1.6.0` | 1.6.0 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `lazy-loader` | `lazy-loader==0.6` | 0.6 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `librosa` | `librosa==0.11.0`, `librosa>=0.10` | 0.11.0 | ISC | `packages/core/providers/visual/hyperframes/python/fit_music.py`, `packages/core/providers/visual/hyperframes/python/fit_music.py.lock`, `scripts/tools/audio_clap.py`, `scripts/tools/audio_index.py` |
| `llvmlite` | `llvmlite==0.50.0` | 0.50.0 | BSD-2-Clause AND Apache-2.0 WITH LLVM-exception | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `mediapipe` | `mediapipe==1.2.3` | 1.2.3 | Apache-2.0 | `packages/core/providers/reference/python/previz_track.py` |
| `mlx-audio` | `mlx-audio==0.4.8` | 0.4.8 | MIT | `packages/core/providers/speech/python/tts_job.py` |
| `msgpack` | `msgpack==1.2.3` | 1.2.3 | Apache-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `narwhals` | `narwhals==2.27.1` | 2.27.1 | MIT | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `numba` | `numba==0.68.0` | 0.68.0 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `numpy` | `numpy`, `numpy==2.5.4` | 2.5.4 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | `packages/core/providers/reference/python/bgm_align_job.py`, `packages/core/providers/reference/python/previz_track.py`, `packages/core/providers/reference/python/scene_detect.py`, `packages/core/providers/reference/python/separate_job.py`, `packages/core/providers/reference/python/sfx_embed_job.py`, `packages/core/providers/speech/python/supertonic_job.py`, `packages/core/providers/visual/hyperframes/python/fit_music.py`, `packages/core/providers/visual/hyperframes/python/fit_music.py.lock`, `packages/core/providers/visual/hyperframes/python/list_card_compose.py`, `packages/core/providers/visual/hyperframes/python/mix_audio.py`, `scripts/proof/fixtures/templates/motion-graphics--product-stage/project/script/build_audio.py`, `scripts/tools/audio_clap.py`, `scripts/tools/audio_index.py` |
| `onnxruntime` | `onnxruntime==1.31.0` | 1.31.0 | MIT | `packages/core/providers/speech/python/supertonic_job.py` |
| `packaging` | `packaging==26.3` | 26.3 | Apache-2.0 OR BSD-2-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `pillow` | `pillow` | 12.3.0 | MIT-CMU | `packages/core/providers/reference/python/previz_track.py`, `packages/core/providers/reference/python/scene_detect.py`, `packages/core/providers/visual/hyperframes/python/list_card.py`, `packages/core/providers/visual/stage3d/kit/labels.py`, `scripts/readme-demo/compose.py`, `scripts/tools/giphy_search.py` |
| `platformdirs` | `platformdirs==4.13.5` | 4.13.5 | MIT | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `pooch` | `pooch==1.9.0` | 1.9.0 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `pycparser` | `pycparser==3.11` | 3.11 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `pyloudnorm` | `pyloudnorm` | 0.2.0 | MIT | `scripts/tools/audio_index.py` |
| `pyyaml` | `pyyaml==6.0.3` | 6.0.3 | MIT | `packages/core/providers/reference/python/separate_job.py` |
| `requests` | `requests==2.34.2` | 2.34.2 | Apache-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `scikit-learn` | `scikit-learn==1.9.1` | 1.9.1 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `scipy` | `scipy==1.18.1` | 1.18.1 | BSD-3-Clause AND BSD-3-Clause-Open-MPI AND GPL-3.0-or-later WITH GCC-exception-3.1 AND LGPL-2.1-or-later | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `soundfile` | `soundfile`, `soundfile==0.14.0` | 0.14.0 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock`, `packages/core/providers/visual/hyperframes/python/list_card_compose.py`, `packages/core/providers/visual/hyperframes/python/mix_audio.py`, `scripts/proof/fixtures/templates/motion-graphics--product-stage/project/script/build_audio.py` |
| `soxr` | `soxr==1.1.0` | 1.1.0 | LGPL-2.1-or-later | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `standard-aifc` | `standard-aifc==3.13.0` | 3.13.0 | PSF-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `standard-chunk` | `standard-chunk==3.13.0` | 3.13.0 | PSF-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `standard-sunau` | `standard-sunau==3.13.0` | 3.13.0 | PSF-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `threadpoolctl` | `threadpoolctl==3.7.0` | 3.7.0 | BSD-3-Clause | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `torch` | `torch`, `torch==2.15.0` | 2.15.0 | Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND ISC AND MIT AND Zlib | `packages/core/providers/reference/python/previz_track.py`, `packages/core/providers/reference/python/scene_detect.py`, `packages/core/providers/reference/python/separate_job.py`, `packages/core/providers/reference/python/sfx_embed_job.py`, `scripts/tools/audio_clap.py` |
| `torchvision` | `torchvision` | 0.29.0 | BSD-3-Clause | `packages/core/providers/reference/python/previz_track.py`, `packages/core/providers/reference/python/scene_detect.py` |
| `transformers` | `transformers>=4.40` | 5.17.0 | Apache-2.0 | `packages/core/providers/reference/python/previz_track.py`, `packages/core/providers/reference/python/scene_detect.py`, `packages/core/providers/reference/python/sfx_embed_job.py`, `scripts/tools/audio_clap.py` |
| `typing-extensions` | `typing-extensions==4.16.0` | 4.16.0 | PSF-2.0 | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |
| `urllib3` | `urllib3==2.8.0` | 2.8.0 | MIT | `packages/core/providers/visual/hyperframes/python/fit_music.py.lock` |

## 앱에 함께 넣는 프로그램

### FFmpeg (ffmpeg, ffprobe)

`fishcut.app`은 저장소의 스크립트(`scripts/ffmpeg/build.sh`)가 고정한 소스로 빌드한 `ffmpeg`, `ffprobe`를 `Contents/Resources/fishcut/ffmpeg/bin/`에 함께 넣고, 개발도 같은 빌드를 씁니다(#1114). 아래 라이브러리를 정적으로 연결하며 libx264와 libx265가 GPL이라 이 구성(`--enable-gpl`) 전체의 라이선스는 GNU GPL 2.0 이상입니다. Fishcut은 이 두 프로그램을 별도 프로그램(명령줄, 파이프)으로만 부르고 libav*를 Fishcut 코드에 연결하지 않습니다.

- 버전, 소스 주소, sha256, configure 옵션의 정본은 `packages/core/ffmpeg/pin.json`입니다.
- 릴리스마다 대응 소스 묶음(모든 소스 tarball, 빌드 스크립트, `pin.json`)과 빌드 스크립트를 함께 올립니다(`scripts/ffmpeg/release-source.sh`).
- 각 소스의 라이선스 원문은 `packages/core/ffmpeg/licenses/`에 있고, 앱에는 `Contents/Resources/fishcut/ffmpeg/licenses/`로 들어갑니다.
- H.264, HEVC, AAC 코덱의 특허 라이선스는 유료 배포 전에 확인합니다(`docs/decisions.md` 2026-11-13의 열린 것).

| 소스 | 버전 | 라이선스 | 소스 주소 | 원문 |
|---|---|---|---|---|
| FFmpeg | 9.0.2 | GPL-2.0-or-later | https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz | `packages/core/ffmpeg/licenses/FFmpeg/COPYING.GPLv2`, `packages/core/ffmpeg/licenses/FFmpeg/COPYING.LGPLv2.1`, `packages/core/ffmpeg/licenses/FFmpeg/LICENSE.md`, `packages/core/ffmpeg/licenses/FFmpeg/CREDITS` |
| x264 | 0.165 stable b35605ac | GPL-2.0-or-later | https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2 | `packages/core/ffmpeg/licenses/x264/COPYING`, `packages/core/ffmpeg/licenses/x264/AUTHORS` |
| x265 | 4.3 | GPL-2.0-or-later | https://github.com/Multicorewareinc/x265/releases/download/4.3/x265_4.3.tar.gz | `packages/core/ffmpeg/licenses/x265/COPYING` |
| libvpx | 1.17.0 | BSD-3-Clause | https://github.com/webmproject/libvpx/archive/refs/tags/v1.17.0.tar.gz | `packages/core/ffmpeg/licenses/libvpx/LICENSE`, `packages/core/ffmpeg/licenses/libvpx/PATENTS`, `packages/core/ffmpeg/licenses/libvpx/AUTHORS` |
| opus | 1.6.1 | BSD-3-Clause | https://downloads.videolan.org/contrib/opus/opus-1.6.1.tar.gz | `packages/core/ffmpeg/licenses/opus/COPYING`, `packages/core/ffmpeg/licenses/opus/AUTHORS` |
| dav1d | 1.5.4 | BSD-2-Clause | https://downloads.videolan.org/pub/videolan/dav1d/1.5.4/dav1d-1.5.4.tar.xz | `packages/core/ffmpeg/licenses/dav1d/COPYING`, `packages/core/ffmpeg/licenses/dav1d/PATENTS` |
| lame | 4.0 | LGPL-2.0-or-later | https://downloads.sourceforge.net/project/lame/lame/4.0/lame-4.0.tar.gz | `packages/core/ffmpeg/licenses/lame/COPYING`, `packages/core/ffmpeg/licenses/lame/LICENSE` |

### GNU General Public License 2.0 전문

`packages/core/ffmpeg/licenses/FFmpeg/COPYING.GPLv2`(FFmpeg 소스의 `COPYING.GPLv2`)와 같은 글입니다.

```text
                    GNU GENERAL PUBLIC LICENSE
                       Version 2, June 1991

 Copyright (C) 1989, 1991 Free Software Foundation, Inc.,
 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.

                            Preamble

  The licenses for most software are designed to take away your
freedom to share and change it.  By contrast, the GNU General Public
License is intended to guarantee your freedom to share and change free
software--to make sure the software is free for all its users.  This
General Public License applies to most of the Free Software
Foundation's software and to any other program whose authors commit to
using it.  (Some other Free Software Foundation software is covered by
the GNU Lesser General Public License instead.)  You can apply it to
your programs, too.

  When we speak of free software, we are referring to freedom, not
price.  Our General Public Licenses are designed to make sure that you
have the freedom to distribute copies of free software (and charge for
this service if you wish), that you receive source code or can get it
if you want it, that you can change the software or use pieces of it
in new free programs; and that you know you can do these things.

  To protect your rights, we need to make restrictions that forbid
anyone to deny you these rights or to ask you to surrender the rights.
These restrictions translate to certain responsibilities for you if you
distribute copies of the software, or if you modify it.

  For example, if you distribute copies of such a program, whether
gratis or for a fee, you must give the recipients all the rights that
you have.  You must make sure that they, too, receive or can get the
source code.  And you must show them these terms so they know their
rights.

  We protect your rights with two steps: (1) copyright the software, and
(2) offer you this license which gives you legal permission to copy,
distribute and/or modify the software.

  Also, for each author's protection and ours, we want to make certain
that everyone understands that there is no warranty for this free
software.  If the software is modified by someone else and passed on, we
want its recipients to know that what they have is not the original, so
that any problems introduced by others will not reflect on the original
authors' reputations.

  Finally, any free program is threatened constantly by software
patents.  We wish to avoid the danger that redistributors of a free
program will individually obtain patent licenses, in effect making the
program proprietary.  To prevent this, we have made it clear that any
patent must be licensed for everyone's free use or not licensed at all.

  The precise terms and conditions for copying, distribution and
modification follow.

                    GNU GENERAL PUBLIC LICENSE
   TERMS AND CONDITIONS FOR COPYING, DISTRIBUTION AND MODIFICATION

  0. This License applies to any program or other work which contains
a notice placed by the copyright holder saying it may be distributed
under the terms of this General Public License.  The "Program", below,
refers to any such program or work, and a "work based on the Program"
means either the Program or any derivative work under copyright law:
that is to say, a work containing the Program or a portion of it,
either verbatim or with modifications and/or translated into another
language.  (Hereinafter, translation is included without limitation in
the term "modification".)  Each licensee is addressed as "you".

Activities other than copying, distribution and modification are not
covered by this License; they are outside its scope.  The act of
running the Program is not restricted, and the output from the Program
is covered only if its contents constitute a work based on the
Program (independent of having been made by running the Program).
Whether that is true depends on what the Program does.

  1. You may copy and distribute verbatim copies of the Program's
source code as you receive it, in any medium, provided that you
conspicuously and appropriately publish on each copy an appropriate
copyright notice and disclaimer of warranty; keep intact all the
notices that refer to this License and to the absence of any warranty;
and give any other recipients of the Program a copy of this License
along with the Program.

You may charge a fee for the physical act of transferring a copy, and
you may at your option offer warranty protection in exchange for a fee.

  2. You may modify your copy or copies of the Program or any portion
of it, thus forming a work based on the Program, and copy and
distribute such modifications or work under the terms of Section 1
above, provided that you also meet all of these conditions:

    a) You must cause the modified files to carry prominent notices
    stating that you changed the files and the date of any change.

    b) You must cause any work that you distribute or publish, that in
    whole or in part contains or is derived from the Program or any
    part thereof, to be licensed as a whole at no charge to all third
    parties under the terms of this License.

    c) If the modified program normally reads commands interactively
    when run, you must cause it, when started running for such
    interactive use in the most ordinary way, to print or display an
    announcement including an appropriate copyright notice and a
    notice that there is no warranty (or else, saying that you provide
    a warranty) and that users may redistribute the program under
    these conditions, and telling the user how to view a copy of this
    License.  (Exception: if the Program itself is interactive but
    does not normally print such an announcement, your work based on
    the Program is not required to print an announcement.)

These requirements apply to the modified work as a whole.  If
identifiable sections of that work are not derived from the Program,
and can be reasonably considered independent and separate works in
themselves, then this License, and its terms, do not apply to those
sections when you distribute them as separate works.  But when you
distribute the same sections as part of a whole which is a work based
on the Program, the distribution of the whole must be on the terms of
this License, whose permissions for other licensees extend to the
entire whole, and thus to each and every part regardless of who wrote it.

Thus, it is not the intent of this section to claim rights or contest
your rights to work written entirely by you; rather, the intent is to
exercise the right to control the distribution of derivative or
collective works based on the Program.

In addition, mere aggregation of another work not based on the Program
with the Program (or with a work based on the Program) on a volume of
a storage or distribution medium does not bring the other work under
the scope of this License.

  3. You may copy and distribute the Program (or a work based on it,
under Section 2) in object code or executable form under the terms of
Sections 1 and 2 above provided that you also do one of the following:

    a) Accompany it with the complete corresponding machine-readable
    source code, which must be distributed under the terms of Sections
    1 and 2 above on a medium customarily used for software interchange; or,

    b) Accompany it with a written offer, valid for at least three
    years, to give any third party, for a charge no more than your
    cost of physically performing source distribution, a complete
    machine-readable copy of the corresponding source code, to be
    distributed under the terms of Sections 1 and 2 above on a medium
    customarily used for software interchange; or,

    c) Accompany it with the information you received as to the offer
    to distribute corresponding source code.  (This alternative is
    allowed only for noncommercial distribution and only if you
    received the program in object code or executable form with such
    an offer, in accord with Subsection b above.)

The source code for a work means the preferred form of the work for
making modifications to it.  For an executable work, complete source
code means all the source code for all modules it contains, plus any
associated interface definition files, plus the scripts used to
control compilation and installation of the executable.  However, as a
special exception, the source code distributed need not include
anything that is normally distributed (in either source or binary
form) with the major components (compiler, kernel, and so on) of the
operating system on which the executable runs, unless that component
itself accompanies the executable.

If distribution of executable or object code is made by offering
access to copy from a designated place, then offering equivalent
access to copy the source code from the same place counts as
distribution of the source code, even though third parties are not
compelled to copy the source along with the object code.

  4. You may not copy, modify, sublicense, or distribute the Program
except as expressly provided under this License.  Any attempt
otherwise to copy, modify, sublicense or distribute the Program is
void, and will automatically terminate your rights under this License.
However, parties who have received copies, or rights, from you under
this License will not have their licenses terminated so long as such
parties remain in full compliance.

  5. You are not required to accept this License, since you have not
signed it.  However, nothing else grants you permission to modify or
distribute the Program or its derivative works.  These actions are
prohibited by law if you do not accept this License.  Therefore, by
modifying or distributing the Program (or any work based on the
Program), you indicate your acceptance of this License to do so, and
all its terms and conditions for copying, distributing or modifying
the Program or works based on it.

  6. Each time you redistribute the Program (or any work based on the
Program), the recipient automatically receives a license from the
original licensor to copy, distribute or modify the Program subject to
these terms and conditions.  You may not impose any further
restrictions on the recipients' exercise of the rights granted herein.
You are not responsible for enforcing compliance by third parties to
this License.

  7. If, as a consequence of a court judgment or allegation of patent
infringement or for any other reason (not limited to patent issues),
conditions are imposed on you (whether by court order, agreement or
otherwise) that contradict the conditions of this License, they do not
excuse you from the conditions of this License.  If you cannot
distribute so as to satisfy simultaneously your obligations under this
License and any other pertinent obligations, then as a consequence you
may not distribute the Program at all.  For example, if a patent
license would not permit royalty-free redistribution of the Program by
all those who receive copies directly or indirectly through you, then
the only way you could satisfy both it and this License would be to
refrain entirely from distribution of the Program.

If any portion of this section is held invalid or unenforceable under
any particular circumstance, the balance of the section is intended to
apply and the section as a whole is intended to apply in other
circumstances.

It is not the purpose of this section to induce you to infringe any
patents or other property right claims or to contest validity of any
such claims; this section has the sole purpose of protecting the
integrity of the free software distribution system, which is
implemented by public license practices.  Many people have made
generous contributions to the wide range of software distributed
through that system in reliance on consistent application of that
system; it is up to the author/donor to decide if he or she is willing
to distribute software through any other system and a licensee cannot
impose that choice.

This section is intended to make thoroughly clear what is believed to
be a consequence of the rest of this License.

  8. If the distribution and/or use of the Program is restricted in
certain countries either by patents or by copyrighted interfaces, the
original copyright holder who places the Program under this License
may add an explicit geographical distribution limitation excluding
those countries, so that distribution is permitted only in or among
countries not thus excluded.  In such case, this License incorporates
the limitation as if written in the body of this License.

  9. The Free Software Foundation may publish revised and/or new versions
of the General Public License from time to time.  Such new versions will
be similar in spirit to the present version, but may differ in detail to
address new problems or concerns.

Each version is given a distinguishing version number.  If the Program
specifies a version number of this License which applies to it and "any
later version", you have the option of following the terms and conditions
either of that version or of any later version published by the Free
Software Foundation.  If the Program does not specify a version number of
this License, you may choose any version ever published by the Free Software
Foundation.

  10. If you wish to incorporate parts of the Program into other free
programs whose distribution conditions are different, write to the author
to ask for permission.  For software which is copyrighted by the Free
Software Foundation, write to the Free Software Foundation; we sometimes
make exceptions for this.  Our decision will be guided by the two goals
of preserving the free status of all derivatives of our free software and
of promoting the sharing and reuse of software generally.

                            NO WARRANTY

  11. BECAUSE THE PROGRAM IS LICENSED FREE OF CHARGE, THERE IS NO WARRANTY
FOR THE PROGRAM, TO THE EXTENT PERMITTED BY APPLICABLE LAW.  EXCEPT WHEN
OTHERWISE STATED IN WRITING THE COPYRIGHT HOLDERS AND/OR OTHER PARTIES
PROVIDE THE PROGRAM "AS IS" WITHOUT WARRANTY OF ANY KIND, EITHER EXPRESSED
OR IMPLIED, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE.  THE ENTIRE RISK AS
TO THE QUALITY AND PERFORMANCE OF THE PROGRAM IS WITH YOU.  SHOULD THE
PROGRAM PROVE DEFECTIVE, YOU ASSUME THE COST OF ALL NECESSARY SERVICING,
REPAIR OR CORRECTION.

  12. IN NO EVENT UNLESS REQUIRED BY APPLICABLE LAW OR AGREED TO IN WRITING
WILL ANY COPYRIGHT HOLDER, OR ANY OTHER PARTY WHO MAY MODIFY AND/OR
REDISTRIBUTE THE PROGRAM AS PERMITTED ABOVE, BE LIABLE TO YOU FOR DAMAGES,
INCLUDING ANY GENERAL, SPECIAL, INCIDENTAL OR CONSEQUENTIAL DAMAGES ARISING
OUT OF THE USE OR INABILITY TO USE THE PROGRAM (INCLUDING BUT NOT LIMITED
TO LOSS OF DATA OR DATA BEING RENDERED INACCURATE OR LOSSES SUSTAINED BY
YOU OR THIRD PARTIES OR A FAILURE OF THE PROGRAM TO OPERATE WITH ANY OTHER
PROGRAMS), EVEN IF SUCH HOLDER OR OTHER PARTY HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGES.

                     END OF TERMS AND CONDITIONS

            How to Apply These Terms to Your New Programs

  If you develop a new program, and you want it to be of the greatest
possible use to the public, the best way to achieve this is to make it
free software which everyone can redistribute and change under these terms.

  To do so, attach the following notices to the program.  It is safest
to attach them to the start of each source file to most effectively
convey the exclusion of warranty; and each file should have at least
the "copyright" line and a pointer to where the full notice is found.

    <one line to give the program's name and a brief idea of what it does.>
    Copyright (C) <year>  <name of author>

    This program is free software; you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation; either version 2 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License along
    with this program; if not, write to the Free Software Foundation, Inc.,
    51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

Also add information on how to contact you by electronic and paper mail.

If the program is interactive, make it output a short notice like this
when it starts in an interactive mode:

    Gnomovision version 69, Copyright (C) year name of author
    Gnomovision comes with ABSOLUTELY NO WARRANTY; for details type `show w'.
    This is free software, and you are welcome to redistribute it
    under certain conditions; type `show c' for details.

The hypothetical commands `show w' and `show c' should show the appropriate
parts of the General Public License.  Of course, the commands you use may
be called something other than `show w' and `show c'; they could even be
mouse-clicks or menu items--whatever suits your program.

You should also get your employer (if you work as a programmer) or your
school, if any, to sign a "copyright disclaimer" for the program, if
necessary.  Here is a sample; alter the names:

  Yoyodyne, Inc., hereby disclaims all copyright interest in the program
  `Gnomovision' (which makes passes at compilers) written by James Hacker.

  <signature of Ty Coon>, 1 April 1989
  Ty Coon, President of Vice

This General Public License does not permit incorporating your program into
proprietary programs.  If your program is a subroutine library, you may
consider it more useful to permit linking proprietary applications with the
library.  If this is what you want to do, use the GNU Lesser General
Public License instead of this License.
```

### uv (uv, uvx)

`fishcut.app`은 uv 0.14.0 공식 배포 파일의 `uv`, `uvx`를 고치지 않고 `Contents/Resources/fishcut/uv/libexec/`에 함께 넣습니다(#2809). 라이선스는 MIT OR Apache-2.0입니다. 저장소에는 들어 있지 않고, 앱을 묶을 때 받습니다.

- 버전, 배포 파일 주소, sha256의 정본은 `apps/desktop/uv.json`입니다. 배포 파일: https://files.pythonhosted.org/packages/4f/b6/53273f03693939d28b735d44d37dadd578187efefab8f91e1b3fdfb5dbfe/uv-0.14.0-py3-none-macosx_11_0_arm64.whl
- 라이선스 원문과 uv에 연결된 Rust 패키지의 목록(이름, 버전, 라이선스, 소스 주소)은 배포 파일에 든 것을 `Contents/Resources/fishcut/uv/licenses/`에 그대로 넣습니다.
- 소스: https://github.com/astral-sh/uv/tree/0.14.0

## 배포하지 않고 부르는 프로그램과 모델

이 저장소는 아래 프로그램과 모델을 포함하거나 배포하지 않습니다. 사용자가 설치하거나 스크립트가 처음 쓸 때 받고, 저장소 스크립트는 따로 실행합니다.

| 이름 | 쓰는 곳 | 받는 방법 | 라이선스 |
|---|---|---|---|
| rsvg-convert (librsvg) | 로고 SVG를 PNG로 바꾸기(`packages/core/templates/guides/frames/canvas/design.md`) | `brew install librsvg` | LGPL-2.1-or-later |
| uv | Python 스크립트 실행과 의존성 설치 | 체크아웃에서는 `brew install uv`. 앱에는 들어 있음(위 「uv (uv, uvx)」) | MIT OR Apache-2.0 |
| Python, RAQM-capable Pillow | list-card 카드, 3D 글자 그림(`list_card.py`, `stage3d/kit/labels.py`) | 외부 `PATH`에 직접 준비 (`brew install python pillow`는 설치 예; 실제 빌드는 `./fishcut check`로 확인) | PSF-2.0, MIT-CMU |
| Bun | HyperFrames 설치, 아이콘 내보내기 | `brew install oven-sh/bun/bun` | MIT |
| Node.js | HyperFrames 실행 | `brew install node` | MIT |
| whispermlx 3.13.1 | 단어 정렬(`packages/core/providers/speech/python/item_timings.py`가 `uvx`로 실행) | 처음 쓸 때 uv가 받음 | BSD-2-Clause |
| shazamio 0.9.0 | 배경음악 인식(current `shazamio` 공급자, `packages/core/providers/music/python/shazam_job.py`). 비공식 Shazam 클라이언트라 Apple 공식 ShazamKit 공급자가 들어오면 교체 | `uv run --with shazamio==0.9.0`이 처음 쓸 때 받음(저장소에 넣지 않음) | MIT. 하위 의존성은 MIT(shazamio-core, aiohttp-retry), Apache-2.0(aiohttp), BSD-3-Clause(idna), PSF-2.0(aiohappyeyeballs, typing-extensions) |
| yt-dlp | 사용자가 고른 링크 한 편의 내려받기와 분석(`reference.download`, `analyze_ref.py`) | 사용자가 설치 | Unlicense |
| GSAP 3.15.0 | HyperFrames 프로젝트의 애니메이션 | 고정 HyperFrames 패키지의 파일을 쓰고, Python 조립기는 없을 때 `gsap.json`이 고정한 jsDelivr 파일을 해시 확인 후 받음 | GreenSock 표준 라이선스(https://gsap.com/standard-license). OSI 라이선스가 아님 |
| Google Chrome | 페이지 캡처 | `brew install --cask google-chrome` | Google Chrome 서비스 약관(독점 소프트웨어) |
| GitHub CLI | 저장소와 이슈 조회 | `brew install gh` | MIT |
| VHS | 터미널 데모 녹화 | `brew install vhs` | MIT |
| ManimGL(3b1b/manim, 커밋 fafa083)과 PyAV | Manim 도표(`packages/core/providers/visual/manim/`) | 처음 쓸 때 uv가 git 커밋과 PyPI에서 받음 | MIT, PyAV는 BSD-3-Clause |

| 모델(Hugging Face, MediaPipe) | 쓰는 곳 | 라이선스 |
|---|---|---|
| `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16, -CustomVoice-bf16, -VoiceDesign-bf16` | 로컬 TTS(`tts.py`) | Apache-2.0 |
| `mlx-community/whisper-large-v3-turbo` | 자막과 단어 정렬 | MIT(원본 openai/whisper-large-v3-turbo) |
| `kresnik/wav2vec2-large-xlsr-korean` | 한국어 단어 정렬(whispermlx) | Apache-2.0 |
| `laion/clap-htsat-unfused` | 효과음 소리 태그(`audio_clap.py`) | Apache-2.0 |
| `Supertone/supertonic-3` | 무료 CPU 한국어 TTS, 선택한 기본 목소리 M1. 설정 화면의 `모델 받기`로 명시 승인 후 준비 | OpenRAIL-M. AI 생성 사실 표시 등 사용 제한. 모델 라이선스는 실행 코드의 MIT와 별개 |
| `Systran/faster-whisper-base` | CPU 한국어 전사 검증과 원대본 단어 정렬. 설정 화면의 `모델 받기`로 명시 승인 후 준비 | MIT(고정 모델 카드 선언). 실제 사용 시 생성/정렬 검증 필요 |
| `PekingU/rtdetr_r50vd, google/owlvit-base-patch32` | 프리비즈 물체 상자(`scene_detect.py`, `previz_track.py`) | Apache-2.0 |
| `MediaPipe pose_landmarker_heavy, hand_landmarker, face_landmarker (float16/1, sha256 in previz-rules.json)` | 프리비즈 사람, 손, 얼굴 추적(`previz_track.py`) | Apache-2.0(모델 카드: BlazePose GHUM 3D, Hand Tracking, Face Mesh V2) |

## 사용자 키로 부르는 원격 서비스

이 저장소는 아래 서비스의 코드, 소리, 모델을 포함하거나 배포하지 않습니다. 사용자가 자기 키를 연결했을 때만 부르고, 이용 조건은 그 서비스와 사용자 사이의 약관을 따릅니다.

| 서비스 | 쓰는 곳 | 공식 문서 | 조건 |
|---|---|---|---|
| Inworld TTS | 목소리 목록과 미리듣기, 나레이션 합성(`packages/core/providers/remote/inworld.ts`, #1276) | https://docs.inworld.ai | 유료 API(사용자 키). 문서가 목록과 미리듣기에는 요금이 없고 샘플을 캐시하라고 안내한다(2026-11-16 확인). 받은 샘플은 사용자 기기 캐시에만 두고 저장소와 앱에 넣지 않는다 |

## 허용 목록 밖

| 패키지 | 허용 목록 밖 라이선스 | 받아들인 이유 |
|---|---|---|
| `@isaacs/nonrecursive-glob-match` 1.1.0 | BlueOak-1.0.0 | Pi SDK의 파일 검색과 캐시에 쓰입니다. 배포본에 각 패키지의 LICENSE.md를 포함합니다. [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0) |
| `graceful-fs` 4.2.12 | BlueOak-1.0.0 | Pi SDK의 파일 검색과 캐시에 쓰입니다. 배포본에 각 패키지의 LICENSE.md를 포함합니다. [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0) |
| `lru-cache` 11.5.3 | BlueOak-1.0.0 | Pi SDK의 파일 검색과 캐시에 쓰입니다. 배포본에 각 패키지의 LICENSE.md를 포함합니다. [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0) |
| `minimatch` 11.0.9 | BlueOak-1.0.0 | Pi SDK의 파일 검색과 캐시에 쓰입니다. 배포본에 각 패키지의 LICENSE.md를 포함합니다. [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0) |
| `@img/sharp-libvips-darwin-arm64` 1.3.3, `@img/sharp-libvips-darwin-x64` 1.3.3, `@img/sharp-libvips-linux-arm` 1.3.3, `@img/sharp-libvips-linux-arm64` 1.3.3, `@img/sharp-libvips-linux-ppc64` 1.3.3, `@img/sharp-libvips-linux-riscv64` 1.3.3, `@img/sharp-libvips-linux-s390x` 1.3.3, `@img/sharp-libvips-linux-x64` 1.3.3, `@img/sharp-libvips-linuxmusl-arm64` 1.3.3, `@img/sharp-libvips-linuxmusl-x64` 1.3.3, `@img/sharp-wasm32` 0.35.4, `@img/sharp-win32-arm64` 0.35.4, `@img/sharp-win32-ia32` 0.35.4, `@img/sharp-win32-x64` 0.35.4 | LGPL-3.0-or-later | sharp(Apache-2.0)가 실행 중에 불러오는 libvips 바이너리입니다. HyperFrames와 함께 설치되고, 이 저장소는 고치거나 배포하지 않습니다 |
| `mdn-data` 2.27.1 | CC0-1.0 | MDN 웹 문서의 데이터입니다. CC0은 저작권을 포기하는 공개 기증입니다 |
| `tslib` 2.9.1, `tslib` 2.8.1 | 0BSD | BSD 계열이고 저작권 고지 의무도 없습니다 |
| `numpy` 2.5.4 | 0BSD, CC0-1.0, Zlib | 본체는 BSD-3-Clause이고, 함께 들어 있는 작은 구성요소가 0BSD, Zlib, CC0-1.0입니다. 모두 허용 목록보다 조건이 적습니다 |
| `torch` 2.15.0 | BSL-1.0, Zlib | 본체는 BSD-3-Clause이고, 함께 들어 있는 구성요소가 Boost(BSL-1.0)와 zlib 라이선스입니다. 둘 다 조건이 MIT와 비슷하거나 더 적습니다(2.15.0에서 zlib가 목록에 더해짐) |
| `pillow` 12.3.0 | MIT-CMU | PIL 라이선스(HPND 계열)입니다. MIT와 같은 수준의 허용 라이선스입니다 |
| `typing-extensions` 4.16.0 | PSF-2.0 | 모델 다운로드 도구의 타입 호환 패키지입니다. Python과 같은 PSF-2.0이며 원문 LICENSE를 유지하는 배포를 허용합니다. 4.16.0의 공식 LICENSE를 검토했고 패키지에만 적용합니다 |
| `audioop-lts` 0.2.2 | PSF-2.0 | librosa가 불러 쓰는 Python 오디오 호환 코드입니다. 0.2.2 wheel의 PSF-2.0 LICENSE를 확인했으며 uv가 설치하고 이 저장소는 배포하지 않습니다 |
| `standard-aifc` 3.13.0 | PSF-2.0 | Python에서 분리된 오디오 표준 모듈입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다 |
| `standard-chunk` 3.13.0 | PSF-2.0 | Python에서 분리된 파일 파서입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다 |
| `standard-sunau` 3.13.0 | PSF-2.0 | Python에서 분리된 오디오 표준 모듈입니다. 3.13.0 wheel의 PSF-2.0 LICENSE를 확인했고 패키지를 고치거나 포함하지 않습니다 |
| `cffi` 2.1.1 | MIT-0 | 오디오 분석 의존성의 C 호출 도구입니다. 2.1.1의 공식 MIT No Attribution LICENSE를 확인했으며 이 패키지에만 적용합니다 |
| `soxr` 1.1.0 | LGPL-2.1-or-later | librosa의 리샘플러입니다. 1.1.0 wheel의 libsoxr/래퍼 LICENSE를 확인했으며 uv가 설치한 원본을 불러 쓰고 이 저장소는 고치거나 배포하지 않습니다 |
| `scipy` 1.18.1 | BSD-3-Clause-Open-MPI, GPL-3.0-or-later, LGPL-2.1-or-later | 음악 분석의 수치 연산 패키지입니다. 1.18.1 wheel의 본체 BSD-3-Clause와 LAPACK, GCC Runtime Library Exception이 붙은 libgfortran, libquadmath 고지를 확인했습니다. 이 저장소는 해당 바이너리를 포함하거나 고치지 않습니다 |
