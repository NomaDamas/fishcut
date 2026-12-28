# packages/core/kernel

편집기를 모르는 값과 규칙이다. 여러 core 모듈이 같이 쓰고, 영상 문서(`packages/core/document`)나 명령, 공급자를 읽지 않는다. 그래서 커널의 기호 하나만 필요한 모듈(게시, 제작 단계, 공급자, 데몬 폴더 규칙)이 편집기(문서 검사기, CapCut 코덱)를 함께 불러오지 않는다(#1872).

## 원칙

- **잎이다.** 커널 파일(시험 포함)은 `packages/core`의 다른 모듈을 import하지 않는다. 같은 커널 안의 파일만 가져온다. `bash scripts/check.sh`의 의존 방향 검사 규칙 `core-kernel-leaf`가 어기면 실패한다(`scripts/proof/README.md`).
- **브라우저에서도 돈다.** `apps/web`이 값으로 import해도 되도록 `node:`를 import하지 않는다(`web-node-free`가 같이 지킨다).
- **옛 자리에 별칭을 두지 않는다.** 여기로 옮긴 기호를 `document`가 다시 내보내지 않는다. 가져오는 쪽은 `packages/core/kernel/index.ts`(패키지 이름 `@fishcut/core/kernel`)에서 바로 가져온다.
- **편집기와 무관한 것만 둔다.** 문서 타입(`Asset`, `Segment`, `Provenance`)을 읽는 함수는 문서 쪽에 남는다. 예: `sourceRecordOf`는 `document/source-record.ts`에 있고, 그 결과의 모양 `SourceRecord`만 여기 있다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `json.ts` | `Json` 타입, 키 정렬 `sortKeys`, 정규 해시의 입력인 `canonicalJson`(키를 정렬한 압축 JSON). 문서 해시(`hashDocument`)와 승인 해시가 같은 바이트를 만든다 |
| `license.ts` | 허용 라이선스 표(단어장 "허용 라이선스"): `ALLOWED_LICENSES`, 묶음 `LICENSE_GROUPS`(`LicenseGroup`)와 기본값 `DEFAULT_LICENSE_GROUPS`, `LicenseInfo`, 조건 문구 `SHARE_ALIKE_CONDITION`, `NON_COMMERCIAL_CONDITION`, 조회 `licenseInfoOf`, `licenseGroupOf`. 출처 기록(단어장)의 모양 `SourceRecord` |
| `optional.ts` | 객체에 펼쳐 넣을 선택 필드를 고른다. `defined`는 `undefined`인 키를, `truthy`는 거짓 값인 키를 뺀다. 인자를 먼저 읽으므로 값이 있을 때만 읽을 수 있는 식에는 쓰지 않는다 |
| `portable-path.ts` | `isPortablePath`: 루트, 드라이브 글자, `\`, 빈 칸, `.`, `..`이 없는 상대 경로 |
| `post-text.ts` | `POST_TEXT_MAX`: 레퍼런스에 남기는 글(`description`)의 최대 길이. 공급자가 자르고 문서 검사가 같은 값으로 확인한다 |
| `unseen-text.ts` | 그려지지 않는 글자(Unicode `Default_Ignorable_Code_Point`)와 제어 문자를 다룬다. 밖에서 온 글(영상 제목, 말, 에이전트의 답)을 거절하는 `hasHidden`, 비교 전에 지우는 `stripUnseen`, 보관할 한 줄로 만드는 `plainLine` |
| `stage3d-module-kinds.ts` | `STAGE3D_MODULE_KINDS`(`Stage3dModuleKind`): 3D 키트 모듈의 종류 다섯(단어장 "키트 모듈") |

`STAGE3D_MODULE_KINDS`는 편집기와 무관하지만 범용 도구도 아니다. 문서 스키마(`segment.stage3d_cut`), 3D 컷 명령(`commands/stage3d.ts`), 키트의 모양(`providers/visual/stage3d-kit-schema.ts`), 키트를 읽는 공급자(`providers/visual/stage3d-kit.ts`)가 같이 이름을 대는 닫힌 목록이라서, 모두의 아래에 두려고 여기 있다. 키트의 폴더(`kit/<종류 폴더>/`)와 `registry.py`가 모듈의 모양을 소유한다.

## 규칙의 정본

- 허용 라이선스의 범위와 결정 날짜는 단어장 "허용 라이선스"와 `docs/decisions/2026-11.md`(2026-11-15, 2026-11-16)에 있다. 표를 고치면 단어장, 이 표를 쓰는 검색 공급자(`providers/media-search.ts`), 출처 표기(`publishing/credits.ts`)를 함께 본다.
- 정규 JSON의 바이트는 바꾸지 않는다. 문서 해시, 실행 취소의 시작 해시, 게시 승인 해시가 이 문자열의 sha256이라서, 바뀌면 저장된 해시와 승인이 모두 어긋난다. 시험 `kernel.test.ts`가 고정한 바이트와 해시로 지킨다.

시험: `kernel.test.ts`.
