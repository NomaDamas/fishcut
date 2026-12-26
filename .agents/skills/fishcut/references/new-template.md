# 새 템플릿 추가

용어는 [단어장](../../../../docs/glossary.md)을 따른다. 템플릿은 포맷 하나를 재현하는 화면 틀(`packages/core/templates/frames/<id>.json`)과 대본 스타일(`packages/core/templates/styles/<id>.json`)의 묶음이다. 화면 틀은 배너, 제목/글쓴이, 자막과 콘텐츠 영역의 위치, 크기, 겹침 순서이며 시간순 컷이나 Blender 장면 파일이 아니다. 시각 표현, 대본과 제작 도구는 별도로 선택한다.

새 배치가 필요한지 판단하거나 기존 화면 틀과 대본 스타일의 등록 계약을 고칠 때 읽는다. 표현 방식의 설계와 재사용은 `references/visual-production.md`의 해당 절을 따른다. 기존 스타일 ID와 프로젝트 설정은 유지하며, 이 구분만으로 등록 구조나 실행값을 바꾸지 않는다.

## 목차

- 무엇을 새로 만들지 판단하기
- 순서
- 기록 위치와 기존 실행 계약
- 엔진 고르기
- 템플릿 데이터와 안내

## 무엇을 새로 만들지 판단하기

현재 등록된 화면 틀과 대본 스타일을 `./fishcut templates list`로 확인한다. 관련 작업이 다른 브랜치나 worktree에서 진행 중이면 그 범위도 확인하고, 같은 배치나 ID를 중복 생성하지 않는다. 진행 중인 구현을 현재 체크아웃의 지원 기능으로 안내하지 않는다.

| 바꾸려는 것 | 처리 | 새 등록이 필요한 조건 |
|---|---|---|
| 화면 배치 | 기존 화면 틀과 지원하는 배치 값을 먼저 사용한다 | 배너, 글쓴이, 제목, 자막과 콘텐츠 영역의 배치가 기존 틀로 충족되지 않을 때만 `packages/core/templates/frames/<id>.json`을 만든다 |
| 표현 방식 | 같은 배치 안에서 사물/재질, 조명, 카메라, 움직임과 전환을 고른다 | 표현 변경만으로 화면 틀이나 대본 스타일을 만들지 않는다. 프로젝트의 기본 표현과 장면별 예외, 재사용할 구현을 기록한다 |
| 대본/제작 절차 | 공통 원고 기준과 기존 스타일의 언어, 음성, 소재/실행 계약을 사용한다 | 실제로 별도 원고/제작 계약이 필요한 경우에만 `packages/core/templates/styles/<id>.json`을 만든다. 새 화면 틀에는 호환되는 기존 `default_style`을 연결할 수 있다 |
| 주제/내용 | 프로젝트의 사실, 대본, 소재와 장면 코드를 바꾼다 | 브라우저 요청, CPU 캐시, 제품 소개처럼 주제만 달라지는 것은 새 템플릿의 근거가 아니다 |
| 제작 도구 | 선택한 표현을 만들 수 있는 실제 지원 경로를 확인한다 | Blender, Unity, CozyClay 등 도구 교체만으로 화면 틀이나 스타일을 만들지 않는다 |

예를 들어 커뮤니티 상하 배너와 글쓴이/자막 자리를 유지한 채 콘텐츠 영역을 공간 도식으로 바꾸는 것은 표현 변경이다. 전체 화면 영상 위에 자막만 두는 배치는 별도 화면 틀의 대상이며, 기존 또는 진행 중인 같은 틀을 먼저 재사용한다. 영상 내내 고정된 글 한 덩어리(위 고정 글)를 얹는 무성 포맷은 `fullscreen`을 고치지 않고 `fullscreen-top-text`를 쓴다. 배너 색만 바꾸는 작업은 해당 틀의 디자인 수정이지 새 대본 스타일 추가가 아니다.

## 순서

- [ ] 1. 레퍼런스를 찾고 분석한다: `references/research-and-format.md` 1~3절
- [ ] 2. 위 판단표로 배치, 표현, 대본, 주제, 도구 중 바뀌는 것을 구분하고 보존할 계약을 정한다. 일반 정보 영상은 화면 틀을 먼저 고르고 기존 제작 절차를 연결한다. 새 틀을 제안하기 전에 `references/visual-production.md`의 "기존 틀 재사용과 새 틀 판단"으로 채택 화면, 현재 등록과 관련 작업 중 구현을 대조한다. 재사용할 틀이 없을 때만 엔진을 골라(아래 표) 새 화면 틀을 만든다
- [ ] 3. 실제로 필요한 정본만 고친다. 새 화면 틀은 `packages/core/templates/frames/<id>.json`과 필요한 `packages/core/templates/compositions/<id>/`를 만들고, 새 화면만 필요하면 기존 대본 스타일을 유지하고 화면 틀과 렌더 샘플을 만든다. 별도 대본 계약이 필요한 경우에만 `packages/core/templates/styles/<id>.json`을 만든다. 표현 선택은 기존 `brief.md`와 장면 계획에 기록한다
- [ ] 4. 등록이나 구현을 바꾸면 `bun test packages/core/templates`로 계약을 확인한다. 문구만 고치면 정의, 분기, 참조와 실제 CLI 계약을 대조하며 미디어를 재생성하지 않는다
- [ ] 5. 새 화면의 샘플은 `./fishcut create --frame <frame>`로 만든다. `default_style`이 없거나 명시 선택이 필요하면 `--style <스타일>`을 사용한다. 그 틀의 만들기 단계(`./fishcut templates steps <frame>`)와 `./fishcut export`를 따르고, 공통 승인/제작/검수는 `.agents/skills/fishcut/references/WORKFLOW.md`를 따른다. 기존 화면/표현의 수정은 승인된 대본, 내레이션과 정렬을 재사용해 `./fishcut export --out <새 파일>`로 비교본을 만든다
- [ ] 6. 실제 화면을 바꿨으면 대표 장면부터 검수하고 전체 샘플로 확인한다. `WORKFLOW.md`의 품질 기준에 따라 1초 시트, 연속 움직임, 핵심 프레임과 소리를 검사하고, 배치와 바꾸지 않은 영역을 이전 샘플과 비교한다
- [ ] 7. 채택한 샘플과 재현 입력은 변경 소유 문서에 연결한다. 스타일의 대표 예시를 바꾼 경우에만 예시 포스터(`packages/core/templates/posters/`)를 다시 만든다. 새 대본 스타일은 예시 포스터와 그 시료 쌍(`scripts/proof/fixtures/templates/manifest.json`, 기준 렌더가 없으면 `status`가 `sample`)을 함께 더한다: `bun scripts/proof/lib/style-posters.ts --render --only <id>`(무거운 작업이라 `scripts/proof/lib/with-heavy-lock.sh` 아래에서 돌린다). 스타일 파일, 틀 파일, 시료 쌍 중 하나라도 고치면 포스터 도장이 낡아 `bash scripts/check.sh`가 실패하므로 마지막에 다시 렌더한다.
- [ ] 8. 등록/구현 변경은 커밋 전과 머지 전에 `bun test packages/core/templates`와 `./fishcut check`를 통과시킨다. 지침 반영, 렌더 검증과 사용자 채택을 구분해 보고하고, Git 작업은 승인된 범위에서 진행한다
## 기록 위치와 기존 실행 계약

| 문서 | 담는 것 |
|---|---|
| 화면 틀 `packages/core/templates/frames/<id>.json`과 안내 `packages/core/templates/guides/frames/<id>/` | 배너, 제목/글쓴이, 콘텐츠와 자막 영역의 위치, 크기, 겹침 순서, 트랙과 역할, 기본 소리, 컴포지션 시작 폴더. 틀 자체의 기본 디자인은 여기에 둔다 |
| 대본 스타일 `packages/core/templates/styles/<id>.json`과 안내 `packages/core/templates/guides/styles/<id>/` | 원고 구조(단계마다 역할 `role`이 필수이고 장치 `devices`는 선택이다. 어휘는 `packages/core/templates/structure-vocabulary.json`, 뜻은 단어장 「구성 단계의 역할과 장치」), 길이, 말투, 언어와 음성, 소재/오디오, 검수 목록. 필요한 화면 틀과 표현 구현은 참조하며 별도 표현의 정본으로 쓰지 않는다 |
| 프로젝트 `brief.md`와 기존 장면 계획 | 내용/사실, 영상의 기본 표현, 장면별 표현 예외와 이유, 적용 범위와 채택본. 표현을 실제로 만드는 코드/에셋의 위치를 연결한다 |
| 기존 라이브러리/공용 구현과 그 문서 | 검증된 재질, 카메라, 동작과 전환의 입력/지원 범위. 한 편의 값과 장면 코드는 프로젝트에 두며 표현별 새 레지스트리를 가정하지 않는다 |

- 문서의 `frame`은 시작한 화면 틀이고, 대본 스타일은 `create --style`로 정한 값이다(`style check`가 `--style` 없이 쓴다). 표현 선택을 문서에 없는 칸이나 CLI 옵션으로 추가하지 않는다.
- 한 화면 틀을 여러 스타일이 함께 쓴다(`letterbox`는 `dev-demo`, `fact-narration`, `post-story`, `twist-tale`. `fullscreen`은 `what-if`, `hey-claude`의 틀이고 `explainer`도 얹을 수 있다. `fullscreen-top-text`는 `tap-skit` 하나의 틀이다). 화면 틀을 고치면 그 틀을 쓰는 스타일의 샘플을 다시 내보내 `./fishcut compare`로 비교한다.
- 화면만 다른 조합은 새 스타일을 만들지 않고 프로젝트마다 `--frame`을 준다. 스타일이 선언한 틀(`frame`, `frames`)에만 얹을 수 있다.

## 화면을 그리는 방법 고르기 (새 화면 틀을 만들 때)

| 방법 | 맞는 형식 | 화면을 만드는 방법 |
|---|---|---|
| 트랙만 쓰는 틀 | 준비된 캡처, 사진, 장면 이미지/영상(3D 컷 포함) 위에 자막과 제목을 얹는 화면(게시글, 레터박스, 전체 화면 배치) | 틀 JSON의 트랙, 영역, 제목 카드와 글자 서식. 합성기가 문서를 그대로 그린다 |
| HyperFrames 컴포지션 | HTML 요소나 준비된 장면 영상을 타임라인에 놓는 화면 | `packages/core/templates/compositions/<id>/`의 시작 폴더를 `composition.start`가 프로젝트에 복사하고, HyperFrames 공급자(`packages/core/providers/visual/hyperframes/`)가 렌더한 영상이 화면 트랙에 놓인다 |
| ManimGL 도표 | 3Blue1Brown식 수학 도표가 화면 전체인 형식(`manim-dark`) | Manim 공급자(`packages/core/providers/visual/manim/`)가 그린 영상이 화면 트랙에 놓이고 자막과 소리는 문서가 얹는다 |

- 지금 방법으로 표현할 수 없는 화면이 있으면 공급자나 합성기를 고친다. 고친 뒤 그 시험을 돌리고, 기존 샘플을 다시 내보내 `./fishcut compare`로 이전 결과와 비교한다.
- 수학 도표가 한두 장면뿐이면 새 화면 틀을 만들지 않고 Manim 클립을 영상 에셋으로 넣는다(`packages/core/providers/visual/manim/docs/manim-scenes.md`의 "클립").
- 컷 mp4를 만드는 3D 무대 도구(Blender, Unity, CozyClay)는 `packages/core/providers/visual/stage3d/`다. 이 도구들을 추가 템플릿으로 세지 않는다.

## 템플릿 데이터와 안내

화면 틀, 대본 스타일, 글자 서식은 `packages/core/templates/`의 JSON(`frames/<id>.json`, `styles/<id>.json`, `text-styles/<id>.json`)이 정본이다. 칸의 뜻, 레지스트리가 읽는 규칙과 계약 시험은 `packages/core/templates/README.md`에 있고 `bun test packages/core/templates`가 검사한다. 사람이 읽을 긴 안내(배치 그림, 장면 예시, 승인 원문)는 `packages/core/templates/guides/`에 둔다. 에이전트가 읽게 하려면 `apps/server/src/pi-production-guide.ts`의 표에 등록한다. 등록한 파일만 `fishcut_guide`의 제작 안내가 되어 앱에 실리고 기본 스킬의 `references/`로도 복사된다. 등록하지 않은 파일, `prompts/`의 대화 기록, `refs/`의 승인 원문은 앱에도 스킬에도 실리지 않는다.

- 수치 기준은 `references/research-and-format.md` 4절대로 레퍼런스 실측으로 채우고 스타일 JSON의 `numeric`에 둔다. 공통 단계와 완료/전달 기준은 `.agents/skills/fishcut/references/WORKFLOW.md`를 참조하고, 스타일에는 그 단계에서 달라지는 계약만 적는다.
- 화면 틀의 시작 명령은 `./fishcut create --frame <frame>`이며 필요할 때 `--style <스타일>`을 붙인다. 기존 대상의 편집/검수에는 신규 생성 단계를 강제하지 않는다.
- 내보내기는 `./fishcut export --out <새 파일>`, HyperFrames 명령은 `./fishcut hf`로 적는다.
- 목소리와 언어는 문서(`language`)와 대본 스타일의 `voice`에서 읽고, 사람의 실행, 비용, 결과 적용 승인을 우회하지 않는다.
- 요청된 전달만 공통 WORKFLOW까지 연결한다. 업로드 문구를 요청받으면 `references/upload-copy.md`에 따라 게시 글로 저장한 제목/설명/고정 댓글을 전달하고, 게시 검토는 해당 플랫폼 지침을 따른다. 편집/검수만 요청한 작업에 업로드나 문구 준비를 자동으로 붙이지 않는다.
- 새 HyperFrames 화면 틀의 컴포지션 시작 폴더는 틀 JSON의 배치를 구현한다. 기존 컴포지션은 배치와 입력 계약이 맞을 때만 재사용하며, 전체 화면 영상 틀에 Canvas의 중앙 카드 구조를 복사하지 않는다. 같은 배치의 틀이 이미 있으면 새 틀 대신 그것을 사용한다.
