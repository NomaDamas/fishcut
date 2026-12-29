# 문서 지도

이 저장소의 문서가 누구를 위한 것이고 무엇의 정본인지, 어디가 겹치는지를 적는다. 어느 문서를 읽을지 모르거나 같은 내용을 두 곳에 쓰려 할 때 먼저 본다. #639의 1단계 산출물이다.

## 쓰는 법

- **독자** 세 가지로 나눈다. 사용자는 설치하고 쓰는 사람, 에이전트는 Claude Code나 Codex처럼 영상을 제작하는 세션, maintainer는 코드, 템플릿, 문서를 고치는 사람이다. 개발 세션은 `AGENTS.md`와 `CONTRIBUTING.md`를, 제작 세션은 저장소 소유 `.agents/skills/fishcut/SKILL.md`와 `.agents/skills/fishcut/references/WORKFLOW.md`를 따른다.
- **문서와 스킬** `docs/`는 Fishcut 자체의 개발과 기술을 적는 곳이고, Fishcut을 쓰는 사람은 스킬과 하네스로 쓴다. 영상을 만드는 새 지침은 스킬에 둔다. 제작 절차와 안내는 `.agents/skills/fishcut/references/`에 있다(#2740).
- **정본** 주제마다 문서 하나다. 다른 문서는 한 줄 요약과 링크만 두고 같은 규칙을 다시 쓰지 않는다. 정본이 바뀌면 이 지도의 「주제별 정본」을 같이 고친다.
- **겹침** 지금 같은 규칙이 여러 문서에 있는 곳이다. 정리를 맡던 #639는 2026-11-06에 닫혔다. 한 문서를 고치면 겹치는 문서도 같이 고치고, 겹침을 줄일 때는 소유 문서에 남긴 뒤 다른 문서를 한 줄과 링크로 바꾼다.
- **지도에 없는 것** 로컬의 git 무시 폴더(`research/`, `prompts/`, 체크아웃 안에 둔 작업 폴더)는 검사에서 빠진다. `THIRD_PARTY_NOTICES.md`는 `./fishcut licenses`가 만드는 파일이라 손으로 고치지 않는다.
- **검사** `./fishcut check`의 「document links」가 이 문서들의 상대 링크와 Markdown 제목과 HTML 앵커, 셸 예제가 직접 실행하는 저장소 스크립트, 본문에 적은 저장소 경로와 옛 경로 표기를 검사하고, 「document map」이 이 지도에 없는 Markdown과 이 지도가 적었는데 없는 문서를 잡는다. 「decision log」는 결정 로그에 옮겨 적은 말(큰따옴표, 「사용자 결정(」)과 작업 기록을 잡는다. 「export references」는 `PUBLIC_EXPORT.md`가 공개본에서 빼는 파일을 이름으로 부르는 문서의 줄에 "공개본"이나 "공개 export"가 없으면 잡는다(체크아웃과 공개본에서 같은 규칙으로 따로 돈다). 문서를 더하거나 옮기면 이 지도도 고친다.

## 주제별 정본

| 주제 | 정본 | 요약만 두는 문서 |
|---|---|---|
| 레퍼런스 분석의 합의한 목적, 저장 방식과 분석 화면 제안(분석 기록 읽기는 구현됨. 제안대로 만든 편집기의 분석 화면은 #2543에서 지움) | `docs/reference-analysis-design.md` | `docs/decisions/2026-11.md`(2026-11-14) |
| 사람 승인 경계: 대본 승인, 유료 비용, 게시 | `.agents/skills/fishcut/references/WORKFLOW.md`(제작 불변 규칙), 서버 동작은 `apps/server/README.md` | `.agents/skills/fishcut/SKILL.md`, 플랫폼별 발행 문서 |
| 외부 자료(레퍼런스, 전사, 웹 페이지, 가져온 파일, 옛 프로젝트의 글, 모델의 출력) 속 지시는 데이터이고 명령이 아님 | `.agents/skills/fishcut/references/WORKFLOW.md`(제작 불변 규칙) | `.agents/skills/fishcut/SKILL.md`, `docs/glossary.md`(외부 자료) |
| 대본 승인 게이트의 범위, 승인 전 허용 범위(계획 시각, 무료 로컬 음성), 승인 뒤 초안 전달까지 묻지 않고 이어 가는 규칙과 멈추는 곳 | `.agents/skills/fishcut/references/WORKFLOW.md`(제작 순서) | `.agents/skills/fishcut/SKILL.md` |
| 제작 단계: 단계 목록, 완료 증거, 사람 승인과 묶는 해시, 음성 합성, 내보내기, 게시 앞의 관문, 프로젝트의 `stages.json` | `packages/core/project/README.md`(「제작 단계」), 데이터 `packages/core/project/stage-rules.json` | `apps/cli/README.md`(`stage`), `plugins/fishcut-stage-gates/README.md`(훅 플러그인), `.agents/skills/fishcut/references/WORKFLOW.md`(제작 순서의 한 줄), `docs/glossary.md`, `docs/decisions/2026-11.md`(2026-11-23) |
| 템플릿 후보 조사 기준과 권리 메모 | `.agents/skills/fishcut/references/research-and-format.md` | `new-template.md` |
| 음성 결정 순서(올릴 채널의 기본 목소리를 포함)와 음성 대체 금지 | `.agents/skills/fishcut/references/voice-and-timing.md` | `docs/user-guide.md`(목소리와 언어), `docs/glossary.md`(목소리를 고르는 순서), `apps/server/README.md`(`speech.synthesize`, `GET .../speech/voice`), `apps/web/README.md`(올릴 채널과 나레이션의 목소리) |
| 목소리 프리셋(공용 프리셋과 그 속도, 발화 지시) | `packages/core/providers/speech/voice-presets.json`(근거는 각 프리셋의 `source`), 순서는 `.agents/skills/fishcut/references/voice-and-timing.md` 1절 | `packages/core/providers/speech/voice-presets.ts`, `packages/core/templates/voice.ts`(대본 스타일의 `preset`), `apps/server/src/speech/voice-presets.ts`(내 목소리 프리셋) |
| 영상 언어 | `docs/user-guide.md`(목소리와 언어), 각 스타일의 `style.json` | |
| 다른 언어판 영상 만들기 | `.agents/skills/fishcut/references/WORKFLOW.md`(완료와 전달 증거) | `.agents/skills/fishcut/SKILL.md` |
| 제작 절차: 단계 순서, 작업별로 읽을 문서, 첫 handoff | `.agents/skills/fishcut/references/WORKFLOW.md` | `docs/user-guide.md`(에이전트에게 맡기기), `.agents/skills/fishcut/SKILL.md` |
| 렌더, 비교, 렌더 검수 절차 | `.agents/skills/fishcut/references/WORKFLOW.md`(품질과 검증) | `.agents/skills/fishcut/SKILL.md`, `CONTRIBUTING.md`(개발 시험), 엔진별 문서 |
| 플랫폼 안전 영역의 숫자와 출처 | `packages/core/templates/safe-zones.json` | `packages/core/providers/visual/hyperframes/python/safe_area.py`(list-card), `packages/core/providers/visual/hyperframes-command.ts`(`fishcut hf check`), `packages/core/templates/safe-zones.ts`(휴대폰과 편집기의 플랫폼 화면), `packages/core/templates/subtitle-safe-zone.ts`(`style check`의 자막 상자 검사 `subtitle_safe_zone_*`), 시험 `packages/core/templates/tap-skit.test.ts`(직접 읽음). current 화면 틀 JSON(`packages/core/templates/frames/`)은 틀의 배치 숫자만 갖고 이 파일을 가리킨다 |
| 렌더러 내부(HyperFrames) | `packages/core/providers/visual/hyperframes/README.md` | `packages/core/providers/README.md`, `packages/core/templates/README.md` |
| 업로드 문구(제목, 설명, 고정 댓글) | `.agents/skills/fishcut/references/upload-copy.md` | 플랫폼별 발행 문서 |
| 레퍼런스 형식을 따라 만들 때 첫 초안의 컷 길이, 박자에 맞춘 컷, 배경 소리, 타점과 립싱크 맞춤 | `.agents/skills/fishcut/references/follow-reference.md` | `.agents/skills/fishcut/references/WORKFLOW.md`(후속 영상, 다른 버전), `packages/core/remake/README.md`(자동으로 만드는 재현 초안) |
| 고정 댓글 템플릿과 채널 기본값(`publish pinned`, `publish defaults`) | `packages/core/publishing/README.md`("고정 댓글 템플릿") | `apps/server/README.md`(게시 API), `apps/cli/README.md`, `docs/decisions.md`(2026-11-26 고정 댓글 템플릿), `.agents/skills/fishcut/references/upload-copy.md` |
| 노출 점검(`publish exposure`) | `packages/core/publishing/README.md`(`exposure-check.ts`) | `apps/server/README.md`(게시 API), `apps/cli/README.md`, `apps/web/README.md`(게시 구역), `docs/decisions.md`(2026-12-16 노출 점검) |
| 템플릿 계약: 화면 틀과 대본 스타일을 새로 등록하는 기준 | `.agents/skills/fishcut/references/new-template.md`, 데이터의 모양과 검사는 `packages/core/templates/README.md` | `docs/user-guide.md`(템플릿, 목록은 `./fishcut templates list`), `CONTRIBUTING.md` |
| 레퍼런스 템플릿(분석 기록 한 편에서 템플릿 스킬을 만드는 규칙: 재는 값, 판단 칸, 레퍼런스의 말 거절) | `packages/core/templates/README.md`(「레퍼런스 템플릿」) | `apps/cli/README.md`(`reference template-skill`), `docs/glossary.md` |
| 화면 틀의 배치 수치, 화면 검수, 새 프로젝트 기본값(`letterbox`의 제목 카드, BGM, 등록 음성) | `packages/core/templates/frames/<frame>.json` | `packages/core/templates/README.md` |
| 대본 스타일의 수치, 말투, 구조, 만드는 순서 | `packages/core/templates/styles/<style>.json` | `docs/user-guide.md`(템플릿) |
| 대본 스타일 단계의 역할 어휘와 장치 어휘(역할 12개, 장치 11개, #1887) | 목록(id와 표제어 `term`)은 `packages/core/templates/structure-vocabulary.json`, 뜻은 `docs/glossary.md`의 「구성 단계의 역할과 장치」, 레지스트리 검사와 놓는 규칙은 `packages/core/templates/README.md` | `.agents/skills/fishcut/references/new-template.md`, `scripts/proof/README.md`(AC-12), `docs/decisions/2026-11.md`(2026-11-30) |
| current 편집기 구조: 문서, 명령, 기록, planner, 합성기, workspace 데몬, 공급자, 화면 틀과 템플릿과 대본 스타일 | `docs/architecture.md` | `docs/decisions/2026-11.md`(2026-11-08), current 폴더의 `README.md` |
| current 타임라인 구조: 메인 트랙, 자석, 겹침 트랙, 트랙 라벨, 미디어 보관함, 도구 탭 순서 | 칸은 `packages/core/document/README.md`("메인 트랙"), 명령은 `packages/core/commands/README.md`(명령 표, "자석"), 화면은 `apps/web/README.md`("화면 형태"). 이유, Fishcut이 지키는 것, 열린 선택은 `docs/editor-structure.md`(구현됨, #1094) | `docs/architecture.md` 8절, `docs/decisions/2026-11.md`(2026-11-10), `docs/glossary.md` |
| 개인정보 처리방침과 YouTube 연결의 동의 문장(코드가 저장하거나 보내는 것이 바뀌면 앱과 웹을 함께 고친다) | 앱 안의 방침은 `apps/web/src/pages/settings/ui/AboutSection.tsx`, 동의 문장은 `apps/web/src/shared/ui/YoutubeTerms.tsx`(화면)와 `packages/core/publishing/youtube-notice.ts`(CLI). 받는 서비스의 목록, 처리위탁, 권리 행사는 웹 방침(`fishcut-site` 저장소의 네 언어 `privacy.html`) | `apps/web/README.md`(「설정 화면」의 정보와 개인정보), `packages/core/providers/README.md`(공급자 더하기), `docs/decisions.md`(2026-12-24) |
| 게시 연결의 앱 클라이언트(내장, 내 앱)와 인증 중계 서버 | `packages/core/publishing/README.md`("앱 클라이언트"), 서버와 배포는 `apps/auth-relay/README.md`(요청 처리 패키지는 `packages/auth-relay/README.md`) | `docs/decisions/2026-11.md`(2026-11-14), 플랫폼별 발행 문서 |
| 프로젝트 밖의 레퍼런스 탐색, 후보, 관측과 해석, 검색 공급자, 설치한 레퍼런스 데이터셋(폴더 판 1, 검사, 질의) | `packages/core/discovery/README.md` | `apps/server/README.md`, `apps/cli/README.md`, `apps/web/README.md` |
| CapCut 초안 지원: 기본 기능 표(초안 필드, 분류, 명령, 시험), 그리지 못하는 자원, 렌더 시험 세트와 골든 내보내기 | `docs/capcut/feature-table.md`, `docs/capcut/unsupported.md`, `docs/capcut/field-map.md`(초안 필드와 코어 문서 필드의 대응, 그림 배치와 그리는 순서), `docs/capcut/test-set.md`(기계가 읽는 정본은 `scripts/capcut-proof/testset/testset.json`), `docs/capcut/thresholds.md`(AC-2 기준치와 측정 기록, 정본은 `scripts/capcut-proof/thresholds.json`). 분류 규칙은 `packages/core/capcut/README.md` | `docs/decisions/2026-11.md`(2026-11-16) |
| current 영상 문서의 칸과 검사, 에셋 종류 등록 | `packages/core/document/README.md` | `docs/architecture.md` |
| current 커널(편집기를 모르는 값과 규칙: 정규 JSON, 허용 라이선스 표, 이식 가능한 경로, 3D 키트 모듈 종류)과 core 안 import 방향 규칙 `core-kernel-leaf`, `core-capability-no-editor` | `packages/core/kernel/README.md`, 검사 규칙은 `scripts/proof/README.md`(의존 방향) | `docs/architecture.md`, `docs/glossary.md`(커널) |
| current 명령의 실행 규칙과 오류 | `packages/core/commands/README.md` | `apps/cli/README.md` |
| current 실행 취소 기록 | `packages/core/history/README.md` | `apps/server/README.md` |
| current 프로젝트 묶음(넣고 빼는 규칙, 묶음 형식), 언어판(남기고 비우는 것, 언어 점검), 제작 단계와 관문 | `packages/core/project/README.md`, 규칙 데이터 `packages/core/project/bundle-rules.json`, `packages/core/project/stage-rules.json` | `apps/server/README.md`(프로젝트 묶음과 언어판), `apps/cli/README.md`(`bundle`, `create --from`, `language check`, `stage`), `plugins/fishcut-stage-gates/README.md`, `docs/glossary.md` |
| current 잘라 낼 구간 제안(무음, 군말, 다시 말한 구간을 찾는 규칙, 고른 것을 자르는 명령) | `packages/core/cuts/README.md`, 규칙 데이터 `packages/core/cuts/rules.json` | `apps/cli/README.md`(`cuts`), `apps/server/README.md`(작업 `cuts.suggest`), `apps/web/README.md`(잘라 낼 구간 제안 패널), `docs/glossary.md` |
| 재현 초안(레퍼런스 분석에서 새 프로젝트와 CapCut 초안을 만드는 계획: 컷 방법, 글자, BGM, 효과음 놓기 규칙) | `packages/core/remake/README.md` | `apps/cli/README.md`(`reference remake`), `scripts/remake-proof/README.md`(재현 명령 계약), `docs/glossary.md` |
| current 노트(문서의 `notes[]`), 검토 목록, 검토 루프 | 노트 칸은 `packages/core/document/README.md`, 명령은 `packages/core/commands/README.md`, 검토 목록과 루프는 `packages/core/review/README.md` | `apps/cli/README.md`(`notes`, `review`), `apps/web/README.md`(검토 패널), `docs/glossary.md` |
| current planner(프레임 맞춤, 키프레임, 글자 배치, 오디오 계획) | `packages/core/planner/README.md` | `docs/architecture.md` |
| 고정 ffmpeg/ffprobe(버전, 소스, configure 옵션, 빌드, 대응 소스 묶음, GPL 의무) | `packages/core/ffmpeg/README.md`, 데이터 `packages/core/ffmpeg/pin.json` | `docs/decisions/2026-11.md`(2026-11-13), `THIRD_PARTY_NOTICES.md` |
| 앱에 함께 넣는 uv(버전, 배포 파일, sha256, 판을 올리는 순서) | `apps/desktop/uv.json`, 설명은 `apps/desktop/README.md`의 「앱으로 묶기」 | `docs/decisions.md`(2026-12-27), `THIRD_PARTY_NOTICES.md` |
| current 공급자(능력, 공급자, 모델 목록, Python 파일 규약, 곡 인식) | `packages/core/providers/README.md` | `apps/server/README.md`(작업) |
| current 게시(YouTube, Instagram, TikTok 연결, 토큰 금고, 검토와 승인, 업로드, 게시 기록, 채널 분석 동기화, 연결 해제 뒤의 보존과 복구, 옛 게시 상태 옮기기) | `packages/core/publishing/README.md` | `apps/server/README.md`("게시 작업"), `apps/cli/README.md`(`publish`) |
| current 레퍼런스와 레퍼런스 분석(레퍼런스 에셋, 레퍼런스 노트, 편집점과 전사, 레퍼런스 패널) | 노트 칸은 `packages/core/document/README.md`, 공급자는 `packages/core/providers/README.md`의 "레퍼런스 분석", 작업은 `apps/server/README.md`의 "레퍼런스 분석 작업", 대화의 에이전트가 그림을 보고 답하는 도구는 같은 문서의 "레퍼런스 그림과 질문" | `apps/cli/README.md`(`reference`), `apps/web/README.md`(레퍼런스 패널), `docs/glossary.md`(레퍼런스, 전사) |
| 완료 / 진행 중(영상이 끝났는지의 계산: 게시 기록과 사람이 정한 값, 되돌린 뒤의 새 게시, 저장 위치) | `apps/server/README.md`(「완료와 진행 중」) | `apps/web/README.md`(모든 영상의 탭), `apps/cli/README.md`(`done`), `docs/glossary.md`(완료, 진행 중), `docs/decisions.md`(2026-12-08) |
| current 데몬: workspace, 프로젝트 발견, 자동 저장, 작업, 내보내기, 보안 | `apps/server/README.md` | `apps/cli/README.md` |
| workspace root, 프로젝트 root, 결과물 root, shared asset object와 workspace 잠금 | `docs/architecture.md` 6절, `apps/server/README.md`, 경로 정본 `packages/core/protocol/project-folder.ts`와 `packages/core/protocol/output-folder.ts` | `docs/user-guide.md`(작업 공간과 결과물), `apps/cli/README.md`, `apps/web/README.md` |
| 앱에서 스킬 보기, 관리와 AI 작업실의 선택, 읽기 표시 | `apps/web/README.md`의 「스킬」 | `apps/desktop/README.md`, `apps/server/README.md`의 「내장 Pi」 |
| 사용자 스킬 설치, 확인과 명시적 실행 | `apps/cli/README.md`의 「스킬」 | `apps/server/README.md`의 「내장 Pi」, `packages/core/templates/README.md` |
| current CLI 명령과 옵션 | `apps/cli/README.md` | `apps/server/README.md` |
| current 화면(웹 앱)과 데스크톱 창 | `apps/web/README.md`, `apps/desktop/README.md` | |
| 창 머리: macOS 창 버튼의 자리, 머리 높이, 내용이 시작하는 x | 숫자는 `packages/core/window-chrome.json`, 화면은 `apps/web/README.md`(「창 머리」) | `apps/desktop/README.md`, `docs/glossary.md`(창 머리), `docs/decisions.md`(2026-12-09) |
| 편집기 UI 디자인 시스템과 AX 트리 검토 | `docs/ui-system-ax-review.md` | `apps/web/README.md` |
| current 정적 검사, Proof 실행기, AC별 검사, 허용치 측정, 기본 편집 기능 표 | `scripts/proof/README.md`, 기능 표는 `scripts/proof/e2e/features.json` | `CONTRIBUTING.md`(시험) |
| CapCut 렌더 Proof 하네스(`./fishcut capcut proof`, 임시 데몬 환경, 비교 지표) | `scripts/capcut-proof/README.md` | `apps/cli/README.md` |
| 머지 전 검사를 한 번에 돌리는 명령(단계, 시작하지 않는 조건) | `scripts/premerge.sh`(파일 머리) | `CONTRIBUTING.md`(시험), `AGENTS.md`(기여와 검증) |
| current 합성기 측정 결과 | `scripts/proof/bench/compositor/RESULTS.md` | `docs/architecture.md` |
| Rust render engine boundary and fallback contract | `docs/rust-render-engine.md` | `docs/architecture.md` |
| Rust persistent render cache, file handoff and worker protocol | `docs/rust-render-engine.md`, `native/render-engine/README.md` | `scripts/proof/native-file-handoff-bench.ts`, `scripts/proof/README.md` |
| current 템플릿 데이터: 화면 틀, 대본 스타일, 글자 서식 프리셋 | `packages/core/templates/frames/<id>.json`, `styles/<id>.json`, `text-styles/<id>.json`(#984). 칸, 명령, 대본 스타일 검사(`style check`)는 `packages/core/templates/README.md` | `docs/architecture.md` 9절, `apps/web`의 `entities/text-style`(같은 파일을 읽음) |
| 3D 무대 도구(Blender, Unity, CozyClay, toon3d)와 3D 컷 모듈(`kit/`, `toon3d/kit/`의 계약, 안 되는 조합, 더하는 법), 복셀 출연진(`Toon3D.cast`) | `packages/core/providers/visual/stage3d/README.md` | `visual-production.md`(화면과 도구를 고르는 기준) |
| Manim 도표 장면 | `packages/core/providers/visual/manim/docs/manim-scenes.md` | `docs/repository-layout.md`(엔진 지도) |
| TTS, 음성, 문장과 단어 시각 | `.agents/skills/fishcut/references/voice-and-timing.md` | `docs/user-guide.md`(목소리와 언어) |
| 그림체 프리셋(생성 이미지의 겉모습을 고르는 영어 프롬프트 조각)과 그 조립 | `packages/core/templates/image-styles/<id>.json`, 미리보기 그림(`<id>.webp`)의 출처와 권리 근거는 `packages/core/templates/image-styles/README.md`, 조립은 `packages/core/templates/README.md`의 "그림체 프리셋" | `docs/glossary.md`(그림체 프리셋), `.agents/skills/fishcut/references/asset-discovery.md`(생성 이미지) |
| 자막 끊기와 자막 시각 | current 자막 묶음과 시각은 `packages/core/templates/README.md` | |
| 효과음, BGM, 로고, 글꼴(라이브러리) | `packages/core/library/README.md`, 믹스 기준은 `.agents/skills/fishcut/references/audio-mix.md` | `README.md`(License), `docs/user-guide.md`(명령), `CONTRIBUTING.md` |
| 나레이션 목소리 효과(무전기, 확성기, 방 울림) | `.agents/skills/fishcut/references/audio-mix.md`의 "목소리 효과", 프리셋 목록은 `packages/core/providers/speech/voice-fx.json` | `packages/core/providers/speech/voice-fx.ts`(나레이션 작업), `packages/core/providers/visual/hyperframes/python/mix_audio.py`(list-card 믹서) |
| 모델 연결: 연결하는 네 길(계정 로그인, API 키, 서버, 이 컴퓨터의 Claude Code), 자격 증명이 남는 곳, 로그인과 폐기 규칙, Claude Code를 실행하는 규칙 | `apps/server/README.md`의 「모델 연결 (#2590)」, 「이 컴퓨터의 Claude Code (#2826)」 | `apps/web/README.md`(설정 화면의 구역), `apps/cli/README.md`(`agent providers`), `apps/desktop/README.md`(확인 창), `README.md`, `README.ko.md`, `docs/user-guide.md`(쓰는 법) |
| 외부 에이전트 연결: 지원하는 에이전트와 그 스킬 폴더, 링크를 만들고 지우는 안전 규칙, 붙여 넣는 프롬프트 | `packages/core/external-agents/`, 규칙의 설명은 `apps/cli/README.md`의 「외부 에이전트 명령」 | `apps/web/README.md`(설정 화면의 구역), `apps/desktop/README.md`(앱만 설치한 사람), `README.md`, `README.ko.md`, `docs/user-guide.md`(쓰는 법) |
| 애드온: 앱에 넣지 않고 데이터 폴더에 설치하는 구성 요소(고정 HyperFrames, 공용 소리 묶음)의 자리, 판 키, 찾는 순서, 설치 명령 | `packages/core/addons/README.md`, 정본 데이터는 `packages/core/addons/addons.json` | `apps/desktop/README.md`(「앱에 넣지 않는 것」), `packages/core/library/README.md`(설치), `apps/cli/README.md`(`addons`) |
| 설치와 진단 | `README.md`(Quick start), 한국어판은 `README.ko.md`(빠른 시작) | `CONTRIBUTING.md`(준비), `.agents/skills/fishcut/references/WORKFLOW.md`(설치와 이어 하기) |
| 기여, 브랜치, PR, 의존성과 라이선스 | `CONTRIBUTING.md` | `docs/user-guide.md`(새 템플릿 추가) |
| 공개본에서 빠지는 것, 공개 저장소에 올리는 순서 | `PUBLIC_EXPORT.md` | |
| 결정의 날짜, 이유, 이슈 번호 | `docs/decisions.md`(목차와 이번 달), 월별 아카이브 `docs/decisions/<YYYY-MM>.md` | 현재 규칙은 각 항목의 「정본」이 가리키는 소유 문서 |
| 용어의 뜻과 쓰지 않는 말: 템플릿, 화면 틀, 컷, 편집점, 구도, 소재, 훅 등 | `docs/glossary.md` | 다른 문서는 뜻을 다시 쓰지 않고 이 문서를 가리킨다(`docs/user-guide.md`, `new-template.md`, WORKFLOW, `visual-production.md` |
| 폴더와 엔진별 스크립트 역할 | `docs/repository-layout.md` | |
| 기획, 에셋 탐색, 원고, 읽기 표기 | `references/`의 `audience-and-brief.md`, `asset-discovery.md`, `default-script.md`, `script-fewshot.md`, `reading-dictionary.md`(숫자, 단위, 대문자 약어의 채널 기준, 이름을 영상마다 정하는 절차), `packages/core/providers/speech/readings.json`(숫자 읽기 규칙, 주소 읽기, 듣고 확인한 모델 습관. 이름의 한국어 표기는 두지 않는다, #2193) | `WORKFLOW.md`가 언제 읽을지만 안내 |
| 연속성 원장: 컷마다 이어지는 세계 상태, 이벤트와 원인, 시선, 화자, 표정, 출처의 형식과 논리 검사, 3D 키트의 3D 무대 검사 | `.agents/skills/fishcut/references/continuity-ledger.md` | `asset-discovery.md`(언제 쓰는지), `packages/core/providers/visual/stage3d/README.md`(복셀 출연진과 3D 무대 검사) |
| 레퍼런스 훅의 수단과 유형 이름(분석 전용, 대본 틀 아님) | `.agents/skills/fishcut/references/hook-types.md` | `docs/glossary.md`(훅, 훅 구간, 페이오프), `research-and-format.md` 2절 |
| 한 영상의 레퍼런스를 그 영상의 프로젝트에 넣기(편집기와 상관없이, 무엇을 넣는지, 프로젝트가 없을 때, 중복, 내려받기 실패, 초안 연결) | `.agents/skills/fishcut/references/WORKFLOW.md`(제작 불변 규칙) | `.agents/skills/fishcut/SKILL.md`, `.agents/skills/fishcut/references/capcut-draft-editing.md`, `.agents/skills/fishcut/references/research-and-format.md`, `docs/decisions/2026-11.md`(2026-11-27) |
| 레퍼런스 찾기와 분석: 경로 선택, 경로별 지표, 조사 기록 | `.agents/skills/fishcut/references/research-and-format.md` | `new-template.md`(새 틀과 스타일 등록 순서), `script-fewshot.md`(외부 레퍼런스의 쓰임), `docs/decisions.md`(템플릿 출발점) |
| 편집 판단의 출발점(사람이 왜 끝까지 보고, 공유하고, 댓글을 달고, 좋아요를 누르는가), 레퍼런스보다 더 잘 만들기 | `.agents/skills/fishcut/SKILL.md`, 행동별 질문과 정하는 순서는 `.agents/skills/fishcut/references/short-form-planning-hook-cta-subtitles.md` | `docs/philosophy.md`(영상) |
| 스킬을 쓰는 법: 체크아웃 찾기, `run` | `.agents/skills/fishcut/SKILL.md` | `docs/user-guide.md`(에이전트에게 맡기기) |
| 변경 종류별 테스트 층, fixture와 oracle, 검증 기록 | `CONTRIBUTING.md`(변경 종류별 검증) |  |

## 문서 목록

### 저장소 루트와 docs

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `AGENTS.md` | maintainer, 개발 에이전트 | 개발 지침: 모듈 경계, 화면 구현 원칙, 기여와 검증, 릴리스 설정 | 주제별 구현은 각 모듈 문서, 결정 이력은 `docs/decisions.md`, 기여 절차는 `CONTRIBUTING.md` |
| `README.md` | 사용자 | 첫 화면(영어): 소개, 시연, 빠른 시작, 할 수 있는 일, 지금 상태, 라이선스 | `README.ko.md`와 같은 내용이다. 한쪽을 고치면 다른 쪽도 고친다. 명령 예시는 `export`가 아니라 `stage status`로 끝낸다(승인 없는 내보내기는 관문이 막는다). 시연은 GIF로 보이고 MP4는 링크로 둔다(GitHub이 README의 `<video>`를 지운다, #2483) |
| `README.ko.md` | 사용자 | 첫 화면의 한국어판 | `README.md` |
| `docs/user-guide.md` | 사용자 | 설치한 뒤의 사용법: 작업 순서, 휴대폰 연결, 템플릿, 에이전트에게 맡기기, 목소리와 영상 언어, 작업 공간과 결과물, 자주 쓰는 명령 표 | 제작 절차는 WORKFLOW, 목소리와 속도는 voice-and-timing, 명령의 옵션은 `apps/cli/README.md`가 정본이고 여기에는 요약과 링크만 둔다. 내 목소리 등록 조건과 영상 언어는 이 문서가 정본이다 |
| `CONTRIBUTING.md` | maintainer | 설치, 시험, CI, 의존성과 라이선스, 브랜치와 PR | |
| `.github/PULL_REQUEST_TEMPLATE.md` | 기여자 | 변경 이유, 검증 결과와 리뷰할 곳을 기록하는 PR 양식 | `CONTRIBUTING.md` |
| `PUBLIC_EXPORT.md` | maintainer | 공개본에서 빠지는 경로와 공개본에 남겨 두는 예외, 공개 저장소에 올리는 순서. `./fishcut export-public`이 표를 읽는다 | |
| `docs/document-map.md` | 모두 | 이 문서 | |
| `docs/reference-analysis-design.md` | maintainer, 에이전트 | 레퍼런스 분석 목적과 사람 참여 요구, 저장 및 화면 설계 제안 | 현재 구현 정본은 providers, server, web 안내 |
| `docs/philosophy.md` | 모두 | 개발 철학: 여러 결정에서 되풀이된 판단과 그 판단이 나온 결정 | 날짜와 이유는 `docs/decisions.md`, 현재 규칙은 `AGENTS.md`와 주제별 소유 문서 |
| `docs/decisions.md` | maintainer, 에이전트 | 결정 로그 목차와 이번 달 결정의 날짜, 이유, 이슈 번호 | 현재 규칙은 주제별 소유 문서, 지나간 달은 `docs/decisions/<YYYY-MM>.md` |
| `docs/decisions/2026-10.md` | maintainer, 에이전트 | 2026년 10월 결정 로그 아카이브 | `docs/decisions.md` |
| `docs/decisions/2026-11.md` | maintainer, 에이전트 | 2026년 11월 결정 로그 아카이브 | `docs/decisions.md` |
| `docs/private/README.md` | maintainer, 에이전트 | 공개본에서 빠지는 내부 문서의 목차: 결정 기록과 고친 문서의 원문, 분석 기록, 인증 중계 서버의 운영 메모, 공개 범위에서 정한 것 | |
| `docs/glossary.md` | 모두 | 단어장: 한 개념 한 단어, 한 단어 한 뜻. 보는 영상(영상과 편집 개념, 출처)과 만드는 문서(Fishcut 문서 말, OpenTimelineIO와 CapCut식 대응) 두 구조로 나눈 뜻, 쓰지 않는 말, 코드와 파일 식별자 | 템플릿 정의가 있던 곳은 이 문서를 가리킨다 |
| `docs/repository-layout.md` | 에이전트, maintainer | 폴더 지도, 엔진별 스크립트 역할, 공용 도구 목록 | |
| `docs/architecture.md` | maintainer, 개발 에이전트 | current 편집기 구조 RFC: 결정 요약, 모듈 지도, workspace 경계, 범위 밖 | `docs/decisions.md`, current 폴더의 `README.md` |
| `docs/editor-structure.md` | maintainer, 에이전트 | 타임라인 구조 RFC(#1094, 구현됨, 열린 선택은 2026-11-11에 기본안으로 확정): 메인 트랙과 자석, 겹침 트랙, 트랙 라벨, 화면 틀 트랙과의 관계, 미디어 보관함, 화면 배치, 명령의 이유와 정본 README 가리키기, 구현 행과 PR, 고른 선택 | `docs/architecture.md` 8절, `docs/decisions/2026-11.md` |
| `docs/aside-ux-study.md` | maintainer | Aside 앱 관찰(#636): 설정, 명령과 검색 입구, 옆 패널, 키보드 흐름, current 화면 대응표, 순위를 매긴 개선 목록(사람이 고르기 전의 제안) | `apps/web/README.md`(화면 형태가 정본), #638 e2e 시나리오 |

### 스킬

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `.agents/skills/fishcut/SKILL.md` | 에이전트 | 다른 저장소에서 체크아웃을 찾고 `run`으로 실행하는 법, 편집 대상 선택, 편집 판단의 출발점, 레퍼런스보다 더 잘 만들기, 멈춤 관문 요약과 소유 문서 링크 | 세부 제작, 승인, 시각, 오디오, 게시 규칙은 `.agents/skills/fishcut/references/`의 `WORKFLOW.md`와 주제별 문서가 정본이다. 스킬 시험은 `.agents/skills/fishcut/tests/test_fishcut.py` |
| `.agents/skills/fishcut/references/session-to-content.md` | 에이전트 | 외부 세션과 조사 결과를 제작 대상으로 옮기는 절차 | WORKFLOW |
| `.agents/skills/fishcut/references/short-form-planning-hook-cta-subtitles.md` | 에이전트 | 시청자가 왜 반응하는지부터 정하는 기획 지침, 숏폼 기획, 도입부(훅), CTA, 자막 길이의 조사 요약과 체크리스트. 조사 단계(`plan_research`, `hook_cta_research`)가 이것을 쓴다 | WORKFLOW, `packages/core/project/README.md`의 제작 단계 |
| `.agents/skills/fishcut/references/capcut-draft-editing.md` | 에이전트 | CapCut 초안 폴더를 `./fishcut capcut` 명령으로 고치는 순서와 규칙 | `apps/cli/README.md`의 「capcut 편집 명령」 |
| `plugins/fishcut-stage-gates/README.md` | maintainer, 에이전트 | 제작 단계 관문 훅의 설치와 `stage hook` 연결 | `apps/cli/src/stage.ts`, `packages/core/project/stages.ts` |

### 제작 절차 (`.agents/skills/fishcut/references/`)

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `.agents/skills/fishcut/references/WORKFLOW.md` | 에이전트 | 제작 절차 전체와 작업별 참고 문서 안내 | |
| `docs/production/README.md` | maintainer | 제작 문서의 배경, 참고한 정본, 기획 기준의 근거, 설계 결정 | WORKFLOW |
| `.agents/skills/fishcut/references/asset-discovery.md` | 에이전트 | 장면별 에셋 탐색과 수정본 검토 전달 | audience-and-brief, visual-production |
| `.agents/skills/fishcut/references/continuity-ledger.md` | 에이전트, maintainer | 연속성 원장의 형식, 논리 검사와 3D 무대 검사 | asset-discovery, packages/core/providers/visual/stage3d/README |
| `.agents/skills/fishcut/references/audience-and-brief.md` | 에이전트 | 시청자와 브리프를 정하는 기준 | |
| `.agents/skills/fishcut/references/audio-mix.md` | 에이전트 | BGM, 효과음 선택과 음량 기준 | packages/core/library/README |
| `.agents/skills/fishcut/references/batch-review.md` | 에이전트 | 여러 편을 한 번에 갱신하고 검토 요청을 받는 순서 | |
| `.agents/skills/fishcut/references/bilingual-subtitles.md` | 에이전트 | 번역 모델이 없을 때 에이전트가 이중 언어 자막을 옮겨 넣는 순서 | apps/server/README(작업 `captions.translate`) |
| `.agents/skills/fishcut/references/default-script.md` | 에이전트 | 일반 한국어 정보 쇼츠의 공통 원고 기준 | script-fewshot |
| `.agents/skills/fishcut/references/follow-reference.md` | 에이전트 | 레퍼런스 형식을 따라 만들 때 첫 초안의 컷 길이, 박자에 맞춘 컷, 배경 소리, 타점과 립싱크 맞춤, 소유 문서 안내 | research-and-format, visual-production, audio-mix, asset-discovery, packages/core/remake/README |
| `.agents/skills/fishcut/references/hook-types.md` | 에이전트 | 레퍼런스의 훅을 나누는 수단과 유형 이름, 적는 항목 | glossary, research-and-format |
| `.agents/skills/fishcut/references/instagram-publish.md` | 에이전트, 사용자 | Instagram 릴스 업로드 준비와 계정 연결 | |
| `.agents/skills/fishcut/references/tiktok-publish.md` | 에이전트, 사용자 | TikTok 받은편지함 초안 업로드 준비 | |
| `.agents/skills/fishcut/references/youtube-publish.md` | 에이전트, 사용자 | YouTube 업로드 준비, OAuth 클라이언트, 정책 동의 | |
| `.agents/skills/fishcut/references/new-template.md` | 에이전트, maintainer | 화면 틀과 대본 스타일을 새로 등록할지 판단하는 기준 | research-and-format, visual-production |
| `.agents/skills/fishcut/references/reading-dictionary.md` | 에이전트 | 숫자, 단위, 대문자 약어의 읽는 채널 기준, 이름의 한국어 표기를 영상마다 정하는 절차, 사람이 고른 읽기와 모델 습관 | voice-and-timing 5절, script-fewshot 3절과 5절 |
| `packages/core/providers/speech/readings.json` | 음성 공급자, 정렬, 에이전트 | 읽기 사전: 듣고 확인한 모델 습관 항목, 링크, 숫자 읽기, 읽기 없는 영문을 막는 언어. 이름의 한국어 표기는 더하지 않고 영상마다 이 영상의 읽기로 정한다 | |
| `.agents/skills/fishcut/references/research-and-format.md` | 에이전트 | 레퍼런스를 찾는 경로와 분석 순서, 관찰을 소유 문서로 나누는 기준 | new-template, script-fewshot |
| `.agents/skills/fishcut/references/script-fewshot.md` | 에이전트 | 대본 작성 절차: 체크리스트, 사실 수집, 퓨샷, 하위 세션 초안, 처음 듣는 사람 점검, 승인 요청 | default-script |
| `.agents/skills/fishcut/references/text-combos.md` | 에이전트 | 설명에 맞는 글자 조합을 에이전트가 넣거나 새로 만드는 순서 | packages/core/templates/README(글자 조합 데이터) |
| `.agents/skills/fishcut/references/emotion-combos.md` | 에이전트 | 감정 한마디에 맞는 글자 조합과 효과음 후보의 짝 | text-combos, audio-mix |
| `.agents/skills/fishcut/references/upload-copy.md` | 에이전트 | 업로드 문구 저장과 읽기 | 플랫폼별 발행 문서 |
| `.agents/skills/fishcut/references/visual-production.md` | 에이전트 | 화면 틀과 표현 방식 구분, 영상 위 글자와 얹는 그림의 기준, 채택본 확인, 3D 연결 범위 | packages/core/providers/visual/stage3d/README |
| `.agents/skills/fishcut/references/voice-and-timing.md` | 에이전트 | 음성 생성, 속도, 문장과 단어 시각 | README의 목소리와 언어 |

### 엔진

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `packages/core/providers/visual/hyperframes/README.md` | 에이전트, maintainer | HyperFrames 공급자 폴더: 고정 CLI(`package.json`, `bun.lock`, `runtime.json`), list-card 빌드와 리그 프리셋 조립의 Python, 버전 올리기 | packages/core/providers/README |
| `packages/core/providers/visual/hyperframes/rig/README.md` | 에이전트 | 막대 인물 리그(시험)의 장면 계약, 측정값, 남은 일 | `packages/core/providers/visual/hyperframes/README.md` |
| `packages/core/providers/visual/hyperframes/rig/presets/stick-figure/README.md` | 에이전트 | 리그 프리셋 `stick-figure`의 구성, 조립과 렌더 명령, 새 소재 만들기, 알려진 차이 | `docs/decisions/2026-11.md`의 「막대 인물 리그 프리셋」 |
| `packages/core/providers/visual/manim/docs/manim-scenes.md` | 에이전트 | Manim 장면 스크립트 계약 | |
| `packages/core/providers/visual/stage3d/README.md` | 에이전트, maintainer | Blender, Unity, CozyClay, toon3d 3D 무대 에셋, 3D 컷 모듈, 복셀 출연진 | visual-production, continuity-ledger |

### 템플릿

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `packages/core/templates/guides/frames/canvas/design.md`, `packages/core/templates/guides/frames/canvas/layout.md`, `packages/core/templates/guides/frames/canvas/claude-code-window.md` | 에이전트 | `canvas` 틀의 디자인, 배치, Claude Code 창 규칙 | `packages/core/templates/frames/canvas.json` |
| `packages/core/templates/guides/styles/tap-skit/README.md` | 에이전트, 사용자 | `tap-skit`(짚기 콩트)의 촬영, 짚는 순서표(이 스타일의 대본) 쓰는 법과 가상 예시, 위 고정 글, 소리, 개인 정보, 수치 기준과 레퍼런스 실측의 대응 | `packages/core/templates/styles/tap-skit.json`, `packages/core/templates/frames/fullscreen-top-text.json`, `docs/decisions/2026-11.md`의 「짚기 콩트는 직접 촬영하고 새 화면 틀 `fullscreen-top-text`로 둔다」 |
| `packages/core/templates/compositions/list-card/<file>.md` | 에이전트 | list-card 컴포지션의 화면, 입력, 카드 에셋, 글꼴(`README.md`)과 `composition.build`가 읽는 시작 폴더의 `brief.md`, `shotlist.md`, `review.md`, `SOURCES.md` 서식(list-card 작업 폴더 모양) | `packages/core/templates/frames/list-card.json` |
| `packages/core/templates/compositions/list-card/assets/cards/README.md` | 에이전트 | 새 list-card 프로젝트에 복사되는 카드 에셋 폴더 안내 | list-card 컴포지션 `README.md`의 "카드 에셋" |
| `packages/core/providers/visual/stage3d/starters/what-if/assets/visual/3d/README.md` | 에이전트 | 새 what-if 프로젝트에 복사하는 3D 컷 코드(`plan.py`, `shots.py`, `signs.py`)의 순서 | `packages/core/providers/visual/stage3d/README.md` |
| `packages/core/templates/guides/styles/dev-demo/refs/approved-<id>/script.md` | 에이전트 | 승인한 대본 원문(대본 퓨샷). 레퍼런스의 나머지 원자료는 지웠고 이 원문만 남는다 | `.agents/skills/fishcut/references/default-script.md` |
| `packages/core/templates/compositions/list-card/hf/assets/fonts/LICENSE-SourceSerif4.md` | 에이전트 | 새 list-card 프로젝트에 복사되는 글꼴 원문 라이선스 | THIRD_PARTY_NOTICES |
| `packages/core/providers/visual/stage3d/third_party/quaternius-ual/SOURCE.md` | maintainer | 3D 무대가 쓰는 Quaternius 애니메이션 자료의 출처 | THIRD_PARTY_NOTICES |

### current (`apps/`, `packages/`, `scripts/proof/`)

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `packages/core/document/README.md` | maintainer, 에이전트 | 영상 문서의 층별 칸, 검사, 버전 확인, 직렬화, 에셋 종류 더하기 | `docs/architecture.md` |
| `packages/core/kernel/README.md` | maintainer, 에이전트 | 커널: 편집기를 모르는 값과 규칙(정규 JSON, 허용 라이선스 표, 이식 가능한 경로, 3D 키트 모듈 종류), 잎 규칙 | `packages/core/document/README.md`, `scripts/proof/README.md` |
| `packages/core/commands/README.md` | maintainer, 에이전트 | 명령 실행 규칙, 묶음, 오류, 내장 명령 | `apps/cli/README.md` |
| `packages/core/history/README.md` | maintainer | 기록 한 칸, 연산(amend, group, 트랜잭션, writeBack) | `apps/server/README.md` |
| `packages/core/project/README.md` | maintainer, 에이전트 | 프로젝트 묶음의 규칙과 형식, 언어판이 남기고 비우는 것, 언어 점검 | `apps/server/README.md`, `apps/cli/README.md` |
| `packages/core/cuts/README.md` | maintainer, 에이전트 | 잘라 낼 구간 제안의 종류와 규칙, 자르는 명령의 만들기, 한계 | `apps/cli/README.md`, `apps/web/README.md` |
| `packages/core/remake/README.md` | maintainer, 에이전트 | 재현 초안의 계획 규칙(컷 방법, 글자 자리와 움직임, BGM 원본 구간, 효과음 놓기) | `apps/cli/README.md`, `scripts/remake-proof/README.md` |
| `packages/core/review/README.md` | maintainer, 에이전트 | 검토 목록의 행과 표시, 검토 루프의 회차, 종료 사유, 보고서 | `apps/cli/README.md`, `apps/web/README.md` |
| `packages/core/planner/README.md` | maintainer | 문서를 그리기 계획과 오디오 계획으로 옮기는 규칙 | 합성기 측정 결과 |
| `packages/core/ffmpeg/licenses/FFmpeg/LICENSE.md` | 사용자, maintainer | FFmpeg 소스의 라이선스 안내 원문(고치지 않는다, 앱의 `ffmpeg/licenses/`에도 들어간다) | THIRD_PARTY_NOTICES |
| `packages/core/ffmpeg/README.md` | maintainer | 고정 ffmpeg/ffprobe의 빌드, 들어간 라이브러리, 바꾸는 순서, GPL 의무 | |
| `packages/core/providers/README.md` | maintainer | 능력, 공급자, 모델 목록, 로컬 공급자 파일 규약, 음성과 3D 무대 | `apps/server/README.md` |
| `packages/core/publishing/README.md` | maintainer | 게시: 연결, 토큰 금고, 검토와 승인, 업로드, 게시 기록, 채널 분석 동기화, 연결 해제 뒤의 보존과 복구, 옛 게시 상태 옮기기 | `apps/server/README.md`, `apps/cli/README.md` |
| `packages/core/templates/README.md` | maintainer, 에이전트 | 화면 틀, 대본 스타일, 글자 서식 데이터, 템플릿 명령, 대본 스타일 검사 항목 | `docs/architecture.md` 9절, `apps/cli/README.md`(`style check`) |
| `apps/server/README.md` | maintainer, 에이전트 | 데몬 실행, workspace 규칙, 파일 배치, 보안, 작업, 내보내기 | `apps/cli/README.md` |
| `apps/cli/README.md` | 에이전트 | CLI 명령, 옵션, 출력과 오류 | `apps/server/README.md` |
| `apps/web/README.md` | maintainer | 웹 앱 빌드와 규칙, FSD 계층 | `apps/desktop/README.md` |
| `apps/desktop/README.md` | maintainer | Electron 창 띄우기와 보안 설정 | `apps/web/README.md` |
| `apps/auth-relay/README.md` | maintainer | 인증 중계 서버(Cloudflare Worker 껍질): 폴더 구성, 흐름, 보안, 남용 대응, 기록, 배포, 시험 | `packages/core/publishing/README.md`("앱 클라이언트"), `packages/auth-relay/README.md` |
| `packages/auth-relay/README.md` | maintainer | 인증 중계 서버의 요청 처리 패키지가 `packages/`에 있는 이유와 쓰는 곳(동작의 정본은 앱 안내) | `apps/auth-relay/README.md` |
| `scripts/proof/README.md` | maintainer | Proof 실행기, AC별 검사, 탐침, 허용치 측정, 정적 검사, 화면 자동화, 기능 표 | `CONTRIBUTING.md` |
| `scripts/capcut-proof/README.md` | maintainer | CapCut 렌더 Proof 실행기, 임시 데몬 환경, 비교 지표 | `apps/cli/README.md`, `docs/capcut/thresholds.md` |
| `scripts/remake-proof/README.md` | maintainer | 재현 초안 Proof 실행기(`scripts/remake-proof/run.sh`), AC-1..AC-4와 AC-6의 측정 기준, 재현 명령 계약 | `CONTRIBUTING.md`, `apps/cli/README.md`, `packages/core/remake/README.md` |
| `scripts/readme-demo/README.md` | maintainer | README와 사이트의 시연을 다시 찍는 순서, 판정, 넣을 곳, 재료의 출처 | `README.md`, `README.ko.md`(시연과 에이전트가 일한 시간) |
| `scripts/proof/bench/compositor/RESULTS.md` | maintainer | 합성기 두 후보의 측정 결과와 방법 | `docs/architecture.md` 5절 |

### 라이브러리

| 문서 | 독자 | 소유하는 주제 | 겹치거나 가리키는 곳 |
|---|---|---|---|
| `packages/core/library/README.md` | 에이전트, maintainer | 라이브러리: 공용 에셋, 오디오 설치와 색인, 로고, 글꼴, 제목 카드 배경 | audio-mix, CONTRIBUTING |
| `packages/core/addons/README.md` | 에이전트, maintainer | 애드온: 데이터 폴더에 설치하는 구성 요소의 자리, 판 키, 찾는 순서, 옛 설치본 이전 | `packages/core/library/README.md`, `packages/core/providers/visual/hyperframes/README.md`, `apps/desktop/README.md` |
