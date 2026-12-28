# packages/auth-relay

Fishcut 인증 중계 서버(단어장 "인증 중계 서버")의 요청 처리 패키지다. `src/relay.ts`의 `handle`이 요청을 받고, `src/business.ts`가 TikTok Business의 계정 분석과 광고주 탐색 인증을 처리한다. `src/transport.ts`는 서비스 호출과 오류 처리를 맡는다. 기존 로그인과 Business 연결은 토큰을 별도로 봉인한다. 배포하는 Worker 껍질은 `apps/auth-relay/`다. 동작, 보안, 남용 대응, 배포, 시험 목록의 정본은 [`apps/auth-relay/README.md`](../../apps/auth-relay/README.md)이고 여기에 다시 쓰지 않는다.

- 왜 `apps/`가 아니라 여기인가: `packages/core/publishing/test/fake-relay.ts`가 시험에서 이 코드를 그대로 띄운다. `packages/core`는 `apps/`를 import하지 않으므로(`bash scripts/check.sh`의 의존 방향 검사) 처리 코드는 `packages/` 아래에 있어야 한다.
- 왜 `packages/core` 안이 아닌가: `packages/core`는 데스크톱 앱에 실리고 데몬 빌드 표식에 들어간다. 중계 서버는 둘 다에 들지 않는다.
- 의존성이 없다. `packages/core/publishing/oauth.json`(앱과 중계 서버가 같이 읽는 로그인 값)만 상대 경로로 가져온다. Cloudflare Workers에서 돌아야 하므로 `node:` 모듈을 import하지 않는다.
- 이 패키지를 쓰는 곳: 껍질 `apps/auth-relay/src/index.ts`와 `apps/auth-relay/scripts/`는 패키지 이름 `@fishcut/auth-relay-handler`로(껍질의 `package.json` 의존성), 시험 `packages/core/publishing/test/fake-relay.ts`는 상대 경로로 가져온다(`packages/core`가 이 패키지를 의존성으로 두지 않게).
- 결정의 날짜와 이유는 `docs/decisions/2026-11.md` 2026-11-25다.
- `bun test packages/auth-relay`로 시험한다. `test/business.test.ts`는 두 가지 Business 인증과 기존 TikTok 로그인 토큰의 호환성을 검사한다.
