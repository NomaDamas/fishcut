# apps/auth-relay

Fishcut 인증 중계 서버(단어장 "인증 중계 서버", #1121)다. Cloudflare Worker 하나이고 주소는 `packages/core/publishing/oauth.json`의 `authRelayUrl` 하나다(메인테이너가 운영한다, #1128). 앱과 Worker가 같은 값을 읽고, `wrangler.toml`의 사용자 지정 도메인은 그 호스트와 같아야 한다(시험이 확인한다). Instagram과 TikTok을 Fishcut 내장 앱 클라이언트로 연결할 때 Fishcut의 Meta 앱과 TikTok 앱 비밀을 가진 유일한 곳이다. 결정은 `docs/decisions/2026-11.md` 2026-11-14(#1121, #1128), 앱 쪽은 `packages/core/publishing/relay.ts`, 앱과 함께 쓰는 로그인 값(Graph 버전, Meta 권한, TikTok 범위)은 `packages/core/publishing/oauth.json` 하나다.

- 하는 일: 로그인 동의 화면으로 보내기, Meta의 HTTPS 복귀를 받아 그 자리에서 코드를 장기 토큰으로 바꾸고 그 답을 데몬의 일회용 키로 암호화해 사람 컴퓨터의 데몬(127.0.0.1)으로 넘기기, TikTok Business의 별도 동의와 코드 교환 결과를 같은 기기로 암호화해 넘기기, TikTok 코드 교환에 client secret 더하기(TikTok은 TikTok이 데몬으로 바로 보낸다), TikTok의 토큰 갱신과 폐기.
- 하지 않는 일: 토큰, 코드, 개인정보를 저장하지 않는다(저장소 바인딩이 없다). 영상은 거치지 않는다(업로드는 앱이 서비스로 직접 보낸다). 요청 내용을 기록하지 않는다. 남는 것은 경로별 요청 수와 결과 코드, 계정과 기기의 가명 ID뿐이다(아래 "기록하는 것과 기록하지 않는 것").
- 서버가 없어도 앱은 돈다: 고급 설정의 내 앱 클라이언트(`publish app set`)로 연결하면 이 서버를 거치지 않는다. 앱에서 `FISHCUT_AUTH_RELAY_URL=off`로 끌 수 있다.

## 폴더 구성

이 폴더는 배포하는 껍질이다: Worker 진입점(`src/index.ts`, 9줄), `wrangler.toml`, 배포와 운영 스크립트(`scripts/`), 그 스크립트와 배포 설정의 시험(`test/`). 요청을 처리하는 코드(`handle`, 보안 검사, 사용량 집계)는 요청 처리 패키지 `packages/auth-relay/src/relay.ts`에 있고 `src/index.ts`와 `scripts/`가 패키지 이름 `@fishcut/auth-relay-handler`로 가져온다. 처리 코드를 `apps/`에 두지 않은 이유는 `packages/core/publishing/test/fake-relay.ts`가 시험에서 진짜 처리 코드를 쓰기 때문이다. 처리 코드가 `apps/`에 있으면 그 import가 의존 검사(`packages-no-apps`, 시험 파일도 검사한다)에 걸린다. 걸리지 않게 `packages/core`의 시험을 `apps/`로 옮기면 중계 서버 흐름이 `packages/core/publishing/test/publishing.test.ts` 끝의 토큰 유출 검사 밖으로 나간다. `packages/core` 안에 두지 않은 이유는 그 폴더가 데스크톱 앱에 실리고 데몬 빌드 표식에 들어가는데, 중계 서버는 비밀을 가진 별도 배포라 둘 다에 들지 않아야 하기 때문이다(결정은 `docs/decisions/2026-11.md` 2026-11-25).

- 두 폴더는 워크스페이스 멤버다(`@fishcut/auth-relay`, `@fishcut/auth-relay-handler`). 껍질은 처리 패키지를 `package.json` 의존성(`workspace:*`)으로 두고 패키지 이름으로 가져온다. 다른 앱이 `@fishcut/core`를 가져오는 방식과 같다. 그래서 wrangler 번들과 `scripts/`는 저장소 루트에서 `bun install`을 한 체크아웃에서 돈다. 처리 패키지는 외부 의존성이 없고 `packages/core/publishing/oauth.json`만 상대 경로로 가져온다(`packages/core`를 의존성으로 두지 않으려고). `packages/core`, `apps/server`, `apps/cli`는 이 둘을 `package.json` 의존성으로 두지 않는다(데스크톱 앱에 싣는 폴더에 중계 서버가 들어가지 않게 한다). 시험 파일 `packages/core/publishing/test/fake-relay.ts`만 처리 코드를 상대 경로로 가져온다.
- 처리 코드의 시험은 `packages/auth-relay/test/relay.test.ts`이고, `wrangler.toml`을 읽는 시험과 스크립트 시험은 이 폴더의 `test/`다(아래 "시험").

## 흐름

Instagram(Meta):

```
앱(데몬)                         브라우저                         중계 서버                            Meta
일회용 ECDH P-256 키 쌍(K)
listenOnce 127.0.0.1:P  ->  GET /v1/instagram/authorize?port=P&state=S&ecdh=K.pub
                                                   -> 서명한 state(R: P, S, K.pub, 만료)로 302 -> 동의 화면(app id, config id,
                                                                                        redirect_uri=/v1/instagram/callback)
                                                                                     사람이 허용 -> /v1/instagram/callback?code&state=R
                                                   R 확인 -> 그 자리에서 코드 교환(app secret) -> debug_token 확인 -> 장기 토큰
                                                   -> 답을 K.pub에 암호화(T)
                            <- 302 http://127.0.0.1:P/relay/callback?state=S&tokens=T   (코드도, 읽을 수 있는 토큰도 없다)
K.priv로 T를 연다 -> Page 목록은 앱이 Meta에 직접
```

TikTok(데스크톱 앱):

```
앱(데몬)                         브라우저                         중계 서버                            TikTok
listenOnce 127.0.0.1:P  ->  GET /v1/tiktok/authorize?port=P&state=S&code_challenge=H(hex)
                                                   -> 302 ->                      동의 화면(client key, redirect_uri=http://127.0.0.1:P/callback/, H)
                            <- 302 http://127.0.0.1:P/callback/?state=S&code  <-   사람이 허용
POST /v1/tiktok/token {code, code_verifier, port: P, device_key_hash}
                                                   -> 코드 교환(client secret, code_verifier, redirect_uri) -> TikTok이 verifier를 H와 맞춰 봄
<- access_token, sealed_refresh_token, open_id     <- refresh token을 open_id와 device_key_hash에 봉인
POST /v1/tiktok/{refresh,revoke} {sealed_refresh_token, open_id, device_key}
                                                   -> 봉인이 열릴 때만 갱신(새 refresh token을 다시 봉인) / 갱신한 그 연결의 access token만 폐기
```

### TikTok API for Business (#1771)

계정 소유자(`accounts`)는 자신이 게시한 동영상의 지표 조회에 동의한다. 광고주(`discovery`)는 인기 해시태그와 영상 링크 조회에 동의한다. 두 경로는 Login Kit 연결과 독립적이다. Business 앱이 발급한 ID와 비밀 변수는 일반 TikTok 앱과 공유하지 않는다.

1. 데몬이 일회용 ECDH 키와 기기 키를 만들고 `GET /v1/tiktok-business/authorize`에 종류, 로컬 포트, state, 공개키와 기기 키의 해시를 보낸다. 서버는 5분 동안 유효한 서명과 브라우저 전용 쿠키(`Secure`, `HttpOnly`, `SameSite=Lax`)를 발급한다. 외부 동의 화면에는 서명만 전달한다.
2. 사람이 동의하면 양쪽 모두 `GET /v1/tiktok-business/callback/`으로 돌아온다. 끝의 슬래시도 등록 주소의 일부다. 같은 브라우저에서 쿠키와 state가 일치해야 하며 계정 소유자는 `code`, 광고주는 `auth_code`만 교환한다. 동의를 거절하면 교환하지 않고 데몬에 사유 코드만 보낸다.
3. 서버는 일회용 공개키로 결과를 암호화해 `127.0.0.1`의 `/relay/callback`으로 보낸다. 추가 인증 데이터는 `tiktok-business|<mode>|<state>`다. 계정 소유자의 갱신 토큰은 별도로 봉인한다. 데몬은 채널 소유권을 확인하거나 사람이 승인 목록에서 광고주를 고른 뒤에만 키체인에 저장한다.
4. 계정 갱신은 `POST /v1/tiktok-business/refresh`, 두 종류의 권한 폐기는 `POST /v1/tiktok-business/revoke`를 쓴다. 기기 키가 해당 연결에 속해야 한다. 로컬 정보만 제거한 경우 TikTok의 권한은 유지된다.

- 복귀 방식은 loopback(`http://127.0.0.1:<port>/...`)이다. 데몬이 이미 YouTube와 내 앱 TikTok에 쓰는 일회용 서버(`loopback.ts`)를 그대로 쓰고, 데스크톱 창 없이 CLI만 쓰는 사람도 같은 길로 돌아온다. 사용자 지정 스킴(`fishcut://`)은 데스크톱 앱이 등록해야 해서 CLI와 직접 빌드에서 동작하지 않고, macOS에서는 다른 앱도 같은 스킴을 가질 수 있다. RFC 8252 7.3이 권하는 방식도 loopback이다. 중계 서버가 보내는 곳은 `http://127.0.0.1:<1024-65535>/relay/callback`(Meta와 TikTok Business 뒤)과 `http://127.0.0.1:<1024-65535>/callback/`(TikTok의 redirect_uri)뿐이라 열린 리다이렉트가 되지 않는다.
- Meta 서명한 state: `base64url(JSON{v:2, f:"instagram", p:포트, s:앱의 state, e:앱의 ECDH 공개키, x:만료})` + `.` + HMAC-SHA256. 저장 없이 한 로그인을 묶고, 만료는 10분이다. callback은 서명, 종류(`f`), 버전, 모양, 만료를 모두 본다.
- Meta 답의 암호화: 중계 서버가 로그인마다 새 ECDH P-256 키 쌍을 만들고, 앱의 공개키와 ECDH, HKDF-SHA256(salt: 중계 서버의 공개키, info `fishcut-auth-relay|tokens|v1`)으로 AES-256-GCM 키를 만든다. 추가 인증 데이터는 `instagram|<앱의 state>`다. 형식은 `base64url(중계 서버 공개키 65바이트 || iv 12바이트 || 암호문과 태그)`이다. 개인키는 그 로그인을 시작한 데몬의 메모리에만 있다.
- TikTok은 내장 앱도 데스크톱 앱이다. TikTok Login Kit은 데스크톱 앱에 PKCE를 요구하고(challenge는 verifier SHA-256의 hex), redirect URI로 `127.0.0.1`과 와일드카드 포트만 받는다([Login Kit for Desktop](https://developers.tiktok.com/doc/login-kit-desktop), [토큰 교환의 `code_verifier`](https://developers.tiktok.com/doc/oauth-get-a-user-access-token): "Required for mobile and desktop apps"). 웹 흐름 문서([Login Kit for Web](https://developers.tiktok.com/doc/login-kit-web))에는 PKCE가 없어 쓰지 않는다. verifier는 데몬이 만들고 데몬이 가진다(중계 서버가 만들어 state에 숨기는 방식이 아니다). 중계 서버는 TikTok 로그인에 state를 만들지 않는다.
- Instagram 토큰: 코드 -> 단기 사용자 토큰 -> `debug_token`(유효, 이 앱, USER, `user_id` 있음) -> 차단 목록과 계정당 제한 -> 장기 토큰. 암호화하는 답은 `{access_token, expires_in?, scopes, missing}`이고 Page 목록은 앱이 읽는다.
- TikTok 토큰: `POST /v1/tiktok/token {code, code_verifier, port, device_key_hash}`, `/refresh {sealed_refresh_token, open_id, device_key}`, `/revoke {sealed_refresh_token, open_id, device_key}`. token과 refresh의 답은 `access_token`, `sealed_refresh_token`과 TikTok이 준 칸 가운데 `open_id`, `scope`, `expires_in`, `refresh_expires_in`만이다. TikTok의 refresh token 원문은 앱에 가지 않는다. 갱신의 답이 다른 `open_id`면 `token_rejected`로 거절한다. revoke의 답은 `{revoked}`다.
- 키: 모든 키는 `STATE_KEY`에서 HKDF-SHA256(salt `fishcut-auth-relay`)으로 용도마다 따로 만든다. `instagram-state|v2`는 state의 HMAC 키, `tiktok-refresh-token|v2`는 refresh token 봉인 키다. HMAC 확인은 `crypto.subtle.verify`로 한다.
- 오류: `{error: {code, message}}`. 문구는 고정이고 입력, 토큰, 서비스의 말을 담지 않는다. 코드는 `bad_params`, `bad_state`, `state_expired`, `bad_binding`(403), `blocked`(403, 차단 목록), `code_rejected`, `token_rejected`, `bad_answer`, `service_unreachable`, `rate_limited`, `paused`(503), `not_configured`, `not_found`. Meta callback의 오류는 127.0.0.1 주소의 `error=<코드>`로 간다. 앱은 `bad_binding`을 다시 연결(`token_rejected`)로, `paused`와 `blocked`를 내 앱 클라이언트 안내로 보여 준다.

## 보안

중계 서버는 아무것도 저장하지 않으므로 묶음은 모두 `STATE_KEY`에서 나온 서명이나 암호문이다. 자동 보안 검토 세 번과 독립 리뷰(#1125)가 찾은 것을 이렇게 막았다. 각 검사는 그것을 지우면 실패하는 시험이 있다(아래 "시험"의 변이 검사).

1. 코드를 그 로그인에 묶는다.
    - Meta: 서비스 쪽 PKCE가 없다(아래 남는 위험의 문서). 그래서 중계 서버가 callback에서 그 자리에서 코드를 바꾼다. Meta는 코드를 한 번만 받으므로, 나중에 브라우저 기록 같은 데서 읽은 코드를 자기 authorize의 새 state로 callback에 다시 내도 Meta가 거절한다(`code_rejected`). 답은 그 로그인을 시작한 데몬의 일회용 ECDH 키로만 열리므로, 127.0.0.1 주소(브라우저 기록에 남는다)에는 코드도 읽을 수 있는 토큰도 없다. 2차 수정에서 넣었던 코드 해시 재서명(`k:"c"`/`h`)과 Meta token 경로, 앱 쪽 PKCE 확인은 이 방식으로 바뀌어 지웠다.
    - TikTok: 서비스 쪽 PKCE. 데몬이 만든 verifier의 challenge가 동의 주소에 들어가고, TikTok은 토큰 교환 때 그 verifier가 아니면 코드를 바꿔 주지 않는다(`code_rejected`). verifier는 데몬 밖으로는 HTTPS로 중계 서버의 token 호출에만 나간다.
2. TikTok refresh token은 봉인해서만 내준다(단어장 "연결 묶음"). 앱이 연결마다 임의의 기기 키(32바이트, base64url 43자)를 만들어 그 해시만 token에 보낸다. 중계 서버는 TikTok이 준 refresh token을 AES-256-GCM으로 암호화해 `sealed_refresh_token`으로 돌려준다. 추가 인증 데이터는 `tiktok-refresh|v2|<open_id>|<sha256(device_key)>`, 형식은 `base64url(iv 12바이트 || 암호문과 태그)`다.
    - `/refresh`와 `/revoke`는 봉인된 값과 `open_id`, 기기 키 원문만 받고, 그 셋으로 봉인이 열릴 때만 TikTok을 부른다. 다른 기기 키, 다른 `open_id`, 바뀐 바이트, 다른 `STATE_KEY`의 봉인, refresh token 원문은 모두 `bad_binding`(403)이거나 형식 오류(400)이고 TikTok은 불리지 않는다. 그래서 남의 refresh token 원문을 훔친 사람이 자기 연결의 기기 키를 내도 쓸 수 없다(원문을 받는 칸이 없다).
    - `/revoke`는 access token을 이름으로 받지 않는다. 봉인을 연 refresh token으로 갱신해 받은 그 연결의 access token만 폐기한다.
    - 앱은 봉인된 값을 `Credentials.refreshToken`에, 기기 키와 연결할 때의 중계 서버 주소를 `Credentials.relay`(`deviceKey`, `url`)에 두고 키체인에만 둔다. 갱신과 폐기는 그 주소로만 가고, 앱은 https 주소(이 기기의 http만 예외)만 받는다.
3. 남용 대응은 아래 "남용 대응".

남는 위험(사람이 정할 일):

- Meta 코드를 callback보다 먼저 가로채기: Meta가 브라우저를 callback으로 보내는 주소(`<authRelayUrl>/v1/instagram/callback?code=...&state=...`)를 피해자의 요청보다 먼저 읽고 쓸 수 있는 사람(악성 확장 프로그램, 그 기기의 악성 프로그램)은 자기 authorize로 새 state를 받아 그 코드를 먼저 바꿀 수 있다. 그러면 피해자의 장기 토큰을 얻고, 피해자의 연결은 `code_rejected`로 실패한다. 기록에서 나중에 읽은 코드는 이미 쓰였으므로 통하지 않는다. 사용자는 이 위험을 아래 방어를 모두 둔 채 받아들이기로 했다(#1128). 이 경쟁을 없애려면 서비스 쪽 PKCE가 필요한데 Meta 문서상 Facebook Login의 수동 흐름에는 PKCE가 없고([Manually Build a Login Flow](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow)), PKCE는 OIDC 코드 흐름에만 있다([OIDC Code Flow with PKCE](https://developers.facebook.com/documentation/facebook-login/guides/advanced/oidc-token): `openid` 범위 필요, "still in testing", Facebook Login for Business `config_id`, Page 권한, 장기 토큰 교환은 문서에 없음). Meta OIDC PKCE가 `config_id`와 Page 권한으로 되는지는 실서비스로 확인해야 한다.
- 연결 묶음은 refresh token만 새어 나간 경우와 남의 기기 키로 여는 경우를 막는다. 키체인 항목 전체(봉인된 값과 기기 키)를 가진 사람은 그 연결을 쓸 수 있다. 내 앱 클라이언트의 토큰과 같은 수준이다.
- `STATE_KEY`를 바꾸면 진행 중인 Meta 로그인과 모든 봉인된 TikTok refresh token이 무효가 되어 사람마다 TikTok을 다시 연결해야 한다. 키를 바꾸는 일은 새어 나갔을 때만 한다.
- 영역 단위 기록: 서버가 있는 Cloudflare 영역에 Logpush나 Log Explorer가 켜져 있으면 callback 주소(Meta 코드가 쿼리에 있다)가 영역 로그에 남는다. 코드는 callback에서 바로 쓰이므로 다시 쓸 수 없지만 남지 않게 하는 것이 맞다(아래 "배포" 4번).

## 남용 대응

공개 중계 서버는 Fishcut의 Meta 앱과 TikTok 앱을 사실상 공개 클라이언트로 만든다. 누구나 Fishcut 앱으로 로그인하고 토큰을 받아 그 토큰으로 스팸을 올릴 수 있고, 서비스가 Fishcut 앱을 정지하면 모든 사용자의 내장 연결이 멈춘다. 사용자는 이 위험을 아래 방어를 모두 둔 채 받아들이기로 했다(#1128). 모두 무료 범위다(새 유료 요금제 없음).

- Cloudflare 쪽 주소당 제한: 영역의 요청 한도 규칙 하나(Free 플랜은 영역에 1개)를 `scripts/waf.ts`가 만든다. 중계 서버 경로(`packages/auth-relay/src/relay.ts`의 `ROUTES`)에 한 주소가 10초에 10번을 넘으면 10초 동안 막는다. Worker가 돌기 전에 막으므로 폭주가 Worker의 하루 요청 한도와 아래 제한을 쓰지 않는다. Free 플랜 규칙은 경로만 볼 수 있어(호스트를 못 본다) 정확한 경로 목록으로 쓴다. 영역에 이미 다른 요청 한도 규칙이 있으면 스크립트가 바꾸지 않고 멈춘다.
- 주소당 제한: `RATE_LIMITER`, 위치마다 클라이언트 주소당 60초에 20번(브라우저 경로와 토큰 경로 따로). 로그인 한 번은 2-3번이다.
- 계정당 제한: `ACCOUNT_LIMITER`, Meta 사용자(debug_token의 `user_id`)와 TikTok `open_id`마다 60초에 5번. Meta가 `user_id`를 주지 않으면 거절한다(`code_rejected`). TikTok 갱신과 폐기는 봉인을 연 뒤 TikTok을 부르기 전에 센다. 바인딩이 없을 때(시험, 로컬)의 같은 수는 `FALLBACK_LIMITS`이고, 시험이 `wrangler.toml`과 같은지 본다.
- 차단 목록(단어장 "차단 목록"): Worker 비밀 변수 `BLOCKLIST`. 항목은 가명 ID(단어장 "가명 ID"), `instagram:<Meta 사용자 id>`, `tiktok:<open_id>`, `tiktok-business:<open_id>`, `tiktok-business:advertiser:<광고주 ID>`이고 쉼표, 공백, 줄바꿈으로 나눈다. 기기는 가명 ID로만 적는다. 맞으면 403 `blocked`이고 그 계정이나 기기에는 토큰을 주지 않는다. 확인하는 곳: TikTok token(기기는 TikTok을 부르기 전, 계정은 TikTok이 `open_id`를 답한 뒤 토큰을 내주기 전), refresh와 revoke(봉인을 연 뒤 TikTok을 부르기 전, 계정과 기기), Meta callback(`debug_token` 뒤 장기 토큰 교환 전). 차단된 사람은 내 앱 클라이언트로 연결할 수 있고, TikTok 앱 권한은 TikTok 설정에서 직접 지울 수 있다. 배포 없이 이 비밀 변수만 바꾸며, 목록 전체를 새로 넣는다. 신고받은 계정의 가명 ID는 `scripts/usage.ts pseudonym <instagram|tiktok> <id>`가 `STATE_KEY`로 구한다.
- 차단 스위치: `RELAY_PAUSED`(`all`, 또는 `instagram`, `tiktok`, `tiktok-business`를 쉼표로). 그 플랫폼의 로그인과 갱신이 503 `paused`로 멈추고 폐기는 계속된다. 바꾸는 법: `wrangler.toml`의 `[vars]`를 고쳐 배포하거나, 대시보드의 Worker 설정에서 변수만 바꾼다(코드를 다시 올리지 않는다. 다음 `deploy`가 `wrangler.toml` 값으로 덮어쓰므로 toml도 같이 고친다).
- 주간 사용량 요약: `scripts/usage.ts`가 두 곳을 읽는다(모두 읽기만 한다). (1) 영역의 HTTP 요청 분석(GraphQL `httpRequestsAdaptiveGroups`, Free 플랜에서 30일까지): 이 서버 호스트의 날짜별 요청 수와 경로, 응답 상태별 수(403 차단이나 거절, 429 제한, 503 멈춤). 경로만이고 쿼리 문자열은 없다. (2) 아래 "기록하는 것"의 집계(Analytics Engine SQL API): 경로, 플랫폼, 결과별 수와 요청이 많은 계정과 기기의 가명 ID. 계정 키로 (2)를 읽을 수 없으면 그렇다고 적고 (1)로 요약한다. 하루가 다른 날 중앙값의 3배를 넘고 50번 이상이면(급증), 403, 429, 503 응답이나 `blocked`, `rate_limited`, `paused`가 있으면, 한 계정이나 기기가 50번을 넘으면 `ALERT`로 적는다. 출력에 키, 이메일, 계정과 영역 ID가 없다. 운영자가 주 1회 돌린다.
- 서비스 쪽 감시: Meta 앱 대시보드의 앱 사용량, 경고 알림, 앱 검수 상태와 TikTok 개발자 포털의 앱 상태와 API 사용량을 주 1회 본다. 서비스가 경고하거나 요약이 `ALERT`면 그 계정을 차단 목록에 넣거나 `RELAY_PAUSED`로 그 플랫폼을 멈추고, 원인을 본 뒤 다시 연다.
- 한계: Rate Limiting 바인딩은 위치마다 세어 정확한 전역 한도가 아니다. 하루 단위 계정 한도는 없다(바인딩의 기간은 10초나 60초뿐이다). 대신 주간 요약이 많이 쓴 계정을 보여 준다.

## 입력 검사와 요청 제한

- 모든 입력을 정규식으로 본다: state(base64url 16-128자), TikTok challenge(hex 64자), ECDH 공개키(base64url 87자, P-256 점인지 가져와 확인), verifier와 기기 키(43-128자), code(보이는 ASCII 2048자 이하), 봉인된 refresh token(base64url 40-6000자), 기기 키 해시(43자). 본문은 `application/json` 객체, 8192바이트 이하(선언한 `Content-Length`를 먼저 보고 읽은 뒤 다시 본다).
- 경로는 `GET /health`, `GET /v1/{instagram,tiktok}/authorize`, `GET /v1/instagram/callback`, `POST /v1/tiktok/{token,refresh,revoke}`, 위 Business 경로 네 개뿐이고 나머지는 404다. CORS 헤더가 없어 다른 사이트의 페이지가 답을 읽지 못한다.
- 서비스가 3xx로 답하면 답이 없는 것으로 본다(`service_unreachable`).
- 답에는 `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`를 붙인다.

## 기록하는 것과 기록하지 않는 것

기록하지 않는 것: Worker 코드(`src/`와 `packages/auth-relay/src/`)에 `console` 호출이 없고 `wrangler.toml`이 Workers Logs(`observability`)를 끈다. 코드와 토큰은 쿼리와 본문에 있어 요청 기록에 남을 수 있기 때문이다. `wrangler tail`도 쓰지 않는다. 로컬 `wrangler dev`는 경로만 찍고 쿼리는 찍지 않는다(스모크 시험에서 확인). 영역 단위 Logpush와 Log Explorer는 Worker 설정 밖이라 "배포" 4번에서 확인한다.

기록하는 것(사용량 집계, #1128): `/v1` 경로 요청 하나마다 Workers Analytics Engine 데이터셋(`wrangler.toml`의 `USAGE`, `fishcut_auth_relay`)에 점 하나를 쓴다. 칸은 경로(`authorize`, `callback`, `token`, `refresh`, `revoke`), 플랫폼, 결과 코드(`ok` 또는 오류 코드), 계정의 가명 ID, 기기의 가명 ID뿐이다. 쿼리, 본문, 주소(IP), 계정 ID 원문, 코드, 토큰은 쓰지 않는다(시험이 확인한다). `/health`와 없는 경로는 세지 않는다. 가명 ID는 `STATE_KEY`에서 HKDF(`pseudonym|v1`)로 만든 키의 HMAC-SHA256 앞 16바이트(base64url 22자)라 `STATE_KEY` 없이는 누구의 것인지 알 수 없지만, 같은 계정은 같은 값이라 한 사람의 사용 횟수가 이어진다. Analytics Engine은 3개월 동안 둔다. 쓰기가 실패해도 요청은 그대로 답한다. 개인정보처리방침의 중계 서버 문장에 이 집계를 적는다.

## 비밀 변수와 설정 (이름만)

| 이름 | 종류 | 뜻 |
|---|---|---|
| `META_APP_ID` | 비밀 | Fishcut Meta 앱 ID |
| `META_CONFIG_ID` | 비밀 | Facebook Login for Business 구성 ID |
| `META_APP_SECRET` | 비밀 | Meta 앱 시크릿 코드 |
| `TIKTOK_CLIENT_KEY` | 비밀 | TikTok 앱 Client key |
| `TIKTOK_CLIENT_SECRET` | 비밀 | TikTok 앱 Client secret |
| `TIKTOK_BUSINESS_APP_ID` | 비밀(선택) | Business 앱의 ID. 계정과 광고주 동의 화면에서 같은 값이다 |
| `TIKTOK_BUSINESS_APP_SECRET` | 비밀(선택) | 승인한 Business 앱의 비밀키. 두 값 중 하나라도 없으면 Business 로그인을 시작할 수 없다 |
| `STATE_KEY` | 비밀 | 모든 키의 원천(HKDF), 32자 이상 난수. 운영 스크립트는 `FISHCUT_RELAY_STATE_KEY`라는 이름으로 읽는다. 바꾸면 모든 TikTok 연결을 다시 해야 하고 가명 ID가 모두 바뀐다 |
| `BLOCKLIST` | 비밀(선택) | 차단 목록(위 "남용 대응"). 없으면 아무도 막지 않는다 |
| `RELAY_PAUSED` | `wrangler.toml` vars | 차단 스위치(위 "남용 대응"). 비어 있으면 켜짐 |
| `RATE_LIMITER`, `ACCOUNT_LIMITER` | `wrangler.toml` ratelimits | 주소당, 계정당 제한 |
| `USAGE` | `wrangler.toml` analytics_engine_datasets | 사용량 집계(위 "기록하는 것") |

ID는 비밀이 아니지만 저장소에 적지 않으려고 비밀 변수로 둔다. 이 서버의 주소는 `oauth.json`의 `authRelayUrl`이라 운영에는 `PUBLIC_URL`을 두지 않는다. 시험용 `PUBLIC_URL`, `META_DIALOG_URL`, `META_GRAPH_URL`, `TIKTOK_AUTHORIZE_URL`, `TIKTOK_API_URL`은 운영에서 두지 않는다.

Business 사용자 로그인은 위 Business 변수 두 개가 있어야 시작된다. 일반 TikTok 키만 등록한 환경에서는 기존 게시 연결을 계속 쓸 수 있다.

## 배포

Fishcut 앱이 쓰는 서버는 메인테이너가 자기 Cloudflare 계정에 배포하고 운영한다. 그 순서와 값을 두는 곳은 비공개 개발 저장소의 `docs/private/auth-relay.md`에 있고 공개본에는 없다. `scripts/`의 `deploy.sh`, `wrangler.ts`, `waf.ts`, `usage.ts`는 그 계정에서 쓰는 도구라 메인테이너의 키 보관 도구를 전제한다.

자기 Meta, TikTok 앱으로 게시하려는 사람에게는 이 서버가 필요 없다(고급 설정의 내 앱 클라이언트). 이 서버를 자기 계정에 따로 띄우려면 이 폴더에서 다음을 한다.

1. `packages/core/publishing/oauth.json`의 `authRelayUrl`과 `wrangler.toml`의 `[[routes]]`를 자기 도메인으로 바꾼다. 두 호스트가 같아야 한다(시험이 확인한다). `custom_domain = true`라서 배포하면 Cloudflare가 그 영역에 DNS 레코드(프록시됨)와 인증서를 만든다. 같은 이름의 레코드가 이미 있으면 배포가 멈춘다.
2. 위 표의 비밀 변수를 `bunx wrangler@4.156.0 secret put <이름>`으로 넣는다. 값은 명령이 묻는 칸에만 적는다. 명령줄에 적으면 셸 기록에 남는다.
3. `bunx wrangler@4.156.0 deploy`로 배포하고 `<authRelayUrl>/health`가 답하는지 본다.
4. 그 영역의 Logpush(HTTP requests 데이터셋)와 Log Explorer가 꺼져 있는지 본다. 켜져 있으면 이 호스트를 빼거나 쿼리 문자열을 남기지 않게 한다. Meta callback 주소에는 코드가 쿼리로 들어 있다(코드는 그 자리에서 쓰이지만 기록에 남기지 않는다).

- Rate Limiting 바인딩의 `namespace_id`(`11210`, `11211`)는 계정 안에서 겹치지 않는 숫자면 된다. 이미 쓰는 숫자면 바꾼다.
- Workers의 Custom Domains에서 도메인을 지우면 DNS 레코드도 지워진다.

## 서비스 쪽 설정

- Meta 앱: Facebook 로그인 설정의 "유효한 OAuth 리디렉션 URI"에 `<authRelayUrl>/v1/instagram/callback`을 등록한다. Facebook Login for Business 구성(사용자 액세스 토큰, 권한은 `oauth.json`의 `metaPermissions`)의 ID가 `META_CONFIG_ID`다. 선택 권한 `metaOptionalPermissions`(`instagram_manage_insights`, `instagram_manage_comments`, #1771)도 같은 구성에 넣어야 쓸 수 있다. 중계 서버는 필수 목록만 검사하므로 선택 권한 없이 로그인해도 거절하지 않고, 권한을 더해도 중계 서버를 다시 배포하지 않아도 된다. 앱 설정의 "App Secret 필요"(appsecret_proof 강제)는 끈다: 앱은 비밀이 없어 Graph 호출에 proof를 붙일 수 없다.
- TikTok Business 앱은 광고주와 계정 소유자의 복귀 주소를 모두 `<authRelayUrl>/v1/tiktok-business/callback/`으로 등록한다. `oauth.json`의 `tiktokBusinessScopes`와 포털에서 부여받은 계정 권한을 대조한다. 광고주에게는 별도 Discovery 권한이 필요하다.
- TikTok 앱은 Login Kit의 Desktop 플랫폼 Redirect URI에 `http://127.0.0.1:*/callback/`을 등록한다(내 앱 TikTok 안내와 같은 값, `.agents/skills/fishcut/references/tiktok-publish.md`). 데스크톱 앱은 일반 TikTok의 Web 복귀 주소나 중계 서버 주소를 쓰지 않는다. 범위는 `oauth.json`의 `tiktokScopes`(Direct Post 승인 뒤 `tiktokDirectPostScopes`)다. 팔로워 수의 `user.info.stats`(#1750)와 소개글, 인증 배지, 프로필 링크를 채널 설정에 보이는 `user.info.profile`(#1871)이 앱의 Scopes에 없으면 TikTok이 로그인을 `invalid_scope`로 거절한다. 중계 서버는 이 범위를 배포한 코드의 `oauth.json`에서 읽으므로 범위를 바꾸는 변경은 중계 서버를 배포해야 동의 화면에 닿는다(앱만 바꾸면 중계 서버를 거치는 내장 앱 연결은 옛 범위로 열린다).
- 개인정보 처리방침에 중계 서버를 적는다.

## 시험

로컬 Worker 시험은 일반 로그인과 함께 Business 두 경로를 검사한다. TikTok으로 이동하기 직전에 주소와 쿠키를 확인한 뒤, 동의를 거절하는 응답을 로컬에서 보내 쿠키가 없는 복귀 요청이 차단되는지와 데몬으로 거절 결과만 돌아가는지 검사한다. 실제 사용자 동의와 운영 키 검증은 별도다.

| 명령 | 확인 |
|---|---|
| `bun test packages/auth-relay` (`test/relay.test.ts`, 처리 코드) | 가짜 Meta/TikTok 엔드포인트로(가짜 Meta는 코드를 한 번만 받고, 가짜 TikTok은 코드마다 PKCE challenge와 redirect URI를 기억하고 확인). Meta: 동의 주소, callback에서 바로 교환, 127.0.0.1에는 state와 암호문만, 답은 그 로그인의 키와 state로만 열림, 기록에서 읽은 코드를 새 state로 다시 내면 `code_rejected`, state 검사(틀린 MAC, 다른 `STATE_KEY`, 다른 종류와 버전, 모양, 만료), debug_token의 유효/앱/종류/`user_id`, 3xx는 답 없음, 잘못된 ECDH 키(곡선 밖 점 포함), Meta token 경로 없음. TikTok: 데스크톱 흐름(hex challenge, TikTok callback 없음), 로그인 A의 코드를 B의 verifier로 내면 TikTok이 거절, refresh token은 봉인으로만, 다른 기기 키와 다른 open_id와 바뀐 바이트와 다른 `STATE_KEY`와 원문의 갱신과 폐기 거절(TikTok 호출 없음), 다른 계정을 답한 갱신 거절, 폐기는 그 연결의 access token만. 공통: 본문 검사(형식, 선언 길이와 실제 길이, 모양), 차단 스위치, 차단 목록(TikTok token, refresh, revoke의 계정과 기기, Meta 사용자, id와 가명 ID, 다른 항목은 막지 않음, 기기를 부르기 전에 막음), 가명 ID(22자, 종류와 `STATE_KEY`마다 다름), 계정당과 주소당 제한, 사용량 집계(경로, 플랫폼, 결과, 가명 ID만, 원문 ID와 코드와 토큰과 주소 없음, health와 없는 경로는 세지 않음, 쓰기 실패에도 답함), 배포처럼 `PUBLIC_URL` 없이 Meta redirect URI가 `oauth.json` 주소, `ROUTES`만 답함, 404, `STATE_KEY` 길이와 설정 없음, 어떤 답에도 비밀 없음 |
| `bun test apps/auth-relay/test/wrangler-config.test.ts` | 배포 설정(`wrangler.toml`): 사용자 지정 도메인이 `oauth.json`의 호스트, 운영에 `PUBLIC_URL` 없음, 처리 코드의 `AUTH_RELAY_URL`이 `oauth.json`의 주소, 바인딩 한도가 `FALLBACK_LIMITS`와 같음, 사용량 데이터셋이 묶여 있음 |
| `bun test apps/auth-relay/test/scripts.test.ts` | 가짜 Cloudflare API로 운영 스크립트. `usage.ts`: 이 영역의 HTTP 분석을 이 서버 호스트로, `wrangler.toml`의 데이터셋을 계정 키로 묻고, 급증과 거절 응답과 많이 쓴 계정을 `ALERT`로, Analytics Engine을 못 읽으면 그렇다고 적고 영역 수로 요약, 조용한 주는 알림 없음, Cloudflare 거절은 상태와 오류 번호만, 출력에 키와 이메일과 계정, 영역 ID 없음, `pseudonym`이 `FISHCUT_RELAY_STATE_KEY`로 중계 서버와 같은 가명 ID. `waf.ts`: 규칙이 `ROUTES` 경로와 주소당 10초를 씀, `--apply` 없이는 쓰지 않음, 진입점 만들기와 더하기와 자기 규칙 고치기, 남이 만든 규칙은 바꾸지 않고 멈춤. 둘 다 계정 키를 Cloudflare 헤더로만 보냄 |
| `bun apps/auth-relay/test/wrangler-smoke.ts` | 고정 wrangler의 `wrangler dev --local`(workerd, `oauth.json`을 묶은 번들)로 실제 Workers 런타임에서 Meta 로그인 한 번(callback 교환, 암호문만 127.0.0.1로, 이 스크립트의 키로 열림, 같은 코드 재사용 거절)과 TikTok 연결 한 번(데스크톱 리다이렉트와 PKCE, 다른 verifier 거절, 봉인, 다른 기기 키 거절, `BLOCKLIST` 비밀 변수의 기기 거절, 갱신과 다시 봉인, 폐기, 집계 데이터셋 바인딩). 가짜 값, 가짜 서비스, 로그인과 배포 없음. 출력에 비밀, 코드, 토큰 없음 |
| `packages/core/publishing/test/publishing.test.ts`, `apps/cli/test/publishing.e2e.test.ts`, `apps/web/test/publishing.e2e.test.ts` | 이 코드를 127.0.0.1에 띄우고(`test/fake-relay.ts`) 데몬, CLI, 화면이 Instagram과 TikTok을 내장 앱 클라이언트로 연결함. 브라우저가 지난 주소에 코드와 토큰이 없음, 저장한 중계 서버 주소로만 갱신, https가 아닌 주소 거절 |
| 변이 검사(PR 본문) | 보안 검사를 하나씩 지우고 위 시험을 돌려 매번 하나 이상 실패하는지 본다(state HMAC, 종류, 버전, 만료, ECDH 모양, debug_token 세 검사, 3xx, `STATE_KEY` 길이, 봉인의 open_id와 기기 키, 갱신 계정, 차단 스위치, 계정당과 주소당 제한, 선언 길이, 폐기 대상, 답 암호화와 그 추가 인증 데이터, TikTok challenge, 포트, ECDH 키 확인, 앱의 저장 주소, https 검사, 앱의 추가 인증 데이터. #1128에서 더한 것: 차단 목록의 가명 ID 항목, id 항목, 기기는 가명 ID로만, TikTok token의 기기와 계정, refresh와 revoke의 기기와 계정, Meta 사용자, Meta `user_id` 필수, 가명 ID의 종류와 `STATE_KEY`, 집계에 원문 ID 없음, health와 없는 경로 안 셈, 집계 쓰기 실패, 거절 코드 집계, 바인딩 한도와 `FALLBACK_LIMITS`, 기본 주소, 사용자 지정 도메인과 `oauth.json`, `ROUTES`의 메서드, 앱의 `blocked` 안내, `waf.ts`의 남의 규칙 보존과 기본 미적용과 경로 목록, `usage.ts`의 급증, 거절, 많이 쓴 계정 알림과 오류 번호만 출력) |

폴더 전체는 `bun test apps/auth-relay`다. 표에 없는 `test/deploy.test.ts`는 가짜 명령으로 `deploy.sh secrets`가 업로드 실패에서 멈추고 값을 출력하지 않는지 본다. `bun test packages`는 처리 코드의 시험을, `bun test apps`는 이 폴더의 시험을 함께 돌린다(루트 `package.json`의 `test`는 `bun test packages/core`라 둘 다 돌리지 않는다).

스모크 시험이 처음 찾은 런타임 차이 두 가지: Workers의 `fetch`는 `redirect: "error"`를 받지 않고(`manual`로 받고 3xx를 실패로 본다), 다른 객체에 붙여 부르면 "Illegal invocation"이 난다(기본 `deps.fetch`를 감쌌다).
