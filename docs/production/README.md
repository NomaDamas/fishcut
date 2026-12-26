# Maintainer notes

저장소의 `.agents/skills/fishcut/` 스킬과 선택적 전역 링크는 어느 작업 세션에서든 이 저장소의 제작 절차로 연결한다. AI가 따를 제작 규칙은 그 스킬의 [`references/WORKFLOW.md`](../../.agents/skills/fishcut/references/WORKFLOW.md)와 같은 폴더의 주제별 안내가 정본이고, 이 파일은 사람용 배경이다.

## 구성

- 일반 정보 쇼츠는 화면 틀을 고르면 `default_style`이 제작 절차를 연결한다. 기존 스타일 ID와 명시 `--style` 선택은 언어, 음성과 제작 계약을 유지한다.
- tips(`packages/core/templates/styles/tips.json`)는 화면 틀 `packages/core/templates/frames/post-app.json`에 올라간다(`./fishcut create --frame post-app --style tips`).
- 렌더러는 공급자(`packages/core/providers/`), 저장소 도구는 `scripts/tools/`, 공용 에셋은 라이브러리(`packages/core/library/`)에 있다.

## 참고한 정본

- 단어 정렬: WhisperX(`whispermlx`, wav2vec2 강제 정렬)
- 아이콘: react-icons (https://react-icons.github.io/react-icons/)
- 저장소 소개 카드: GitHub Open Graph 이미지 (opengraph.githubassets.com)
- 움짤: GIPHY API (https://developers.giphy.com/docs/api/endpoint#search)

## 기획 기준의 근거

공통 기획의 판단은 [대상과 브리프](../../.agents/skills/fishcut/references/audience-and-brief.md)에 있다. 책의 마케팅/서비스 기획 원리를 쇼츠에 적용한 것이며, 특정 채널의 성과가 검증됐다는 뜻은 아니다.

- 세스 고딘, 《마케팅이다》: 우선 대상, 세계관과 욕구, 이해 가능한 언어와 신뢰. 확인한 PDF47/50/60쪽.
- Philip Kotler, Kevin Lane Keller, 《Marketing Management》14판: 심리적 세분화, 유효한 대상 구분, 편집 결정을 안내하는 포지셔닝. 인쇄226/231/276쪽.
- 매슈 스위지, 《콘텍스트 마케팅 혁명》: 트리거와 시청 상황에 옮겨볼 관점, 다음 경험, 작은 가정의 반복 검증. PDF74/88/262쪽.
- 이미준, 《서비스 기획 스쿨》: 목적과 지표 충돌, 가설과 결과 해석, 실제 사용자와 기존 맥락. PDF85/97/273쪽.
- [YouTube 콘텐츠 성과 안내](https://support.google.com/youtube/answer/16559650?hl=en): 시청 선택, 참여 유지, 만족과 도입의 약속.
- [YouTube 추천 시스템 안내](https://support.google.com/youtube/answer/16533387?hl=en): 관심사와 시청 습관, 언어와 상황, 채널 약속.
- 책 원문은 저장소에 복제하지 않았다.

## 설계 결정

- 대본은 규칙 요약이 아니라 레퍼런스 원문 퓨샷으로 쓴다. 규칙으로 옮기면 속도감, 훅, 한국어가 떨어졌다.
- 효과음은 균등하게 쓰지 않고 화면 변화와 짝으로만 쓴다. BGM은 항상 깐다.
- 감정, 반응 장면은 아이콘 + 라벨 카드 대신 움짤로 한다. 카드는 자막과 중복되고 상황을 전하지 못했다.
- 나열 항목 시각은 쉼 검출과 슬라이스 전사를 거쳐 WhisperX 정렬로 정했다. 앞의 두 방식은 최대 0.4초 틀렸다.

## 편집기와 언어

현재 개발 정본은 [NomaDamas/fishcut-dev](https://github.com/NomaDamas/fishcut-dev)다. 사용 명령은 `./fishcut`이다. 에이전트의 편집 순서와 명령은 [CLI 안내](../../apps/cli/README.md)를 따른다.

화면 언어는 `apps/web`의 설정이 정한다. 공개본에는 `PUBLIC_EXPORT.md`에 따라 프로젝트, 연구 기록과 레퍼런스 원자료를 포함하지 않는다.
