# TikTok에 올리기

화면의 게시 패널이나 CLI(`./fishcut publish`)로 최종 영상을 TikTok 계정의 받은편지함에 초안으로 보내는 순서다. TikTok Content Posting API의 Upload(`video.upload`)를 쓴다. 데몬은 영상만 보내고, 캡션과 공개 범위는 사람이 TikTok 앱에서 정해 게시한다. 프로필에 바로 게시하는 Direct Post(`video.publish`)는 TikTok 감사를 통과해야 공개로 올라가므로 기본값이 아니고, 업로드마다 사람이 켜는 선택 경로다(아래 "Direct Post 설정").

## 목차

- 승인과 계정 안전
- 1. 지금 상태 보기
- 2. 심사 전에 알아 둘 것
- 내장 앱 클라이언트(기본, #1121)
- 3. TikTok 앱 만들기(내 앱 클라이언트)
- 4. 앱 정보 넣기(내 앱 클라이언트)
- 5. 계정 연결
- 6. 보내기
- 첫 시험에서 확인할 것
- Direct Post 설정
- 지표 읽기 (#745)
- 다시 연결이 필요할 때
- TikTok Business 분석 (선택)

## 승인과 계정 안전

- 미검증 앱/API 업로드와 추천 노출은 `references/youtube-publish.md`의 "미검증 앱과 추천 노출 위험" 기준을 따른다. 받은편지함 초안 도착은 직접 게시나 추천 노출 검증이 아니다. [미심사 Direct Post의 비공개 제한](https://developers.tiktok.com/doc/content-posting-api-get-started/)도 현재 사용하는 `video.upload` 초안 경로와 구분한다.
- TikTok 개발자 앱 만들기, Sandbox 대상 사용자 추가, TikTok 로그인 동의는 사람이 한다. 에이전트는 이 화면들을 브라우저 자동화로 조작하지 않는다. 여러 계정을 한 브라우저에서 자동화로 다루면 플랫폼이 봇으로 보고 계정을 정지할 수 있다.
- Client secret은 대화로 받지 않는다. 사람이 키체인에 직접 넣는다.
- 앱 준비와 계정 연결은 사람이 한다. 에이전트는 상태 조회, 화면 안내와 업로드 검토, 전송을 맡으며 로그인/동의와 시크릿 입력을 대신 실행하지 않는다. 에이전트의 전송은 `./fishcut publish review`와 `publish upload --approve`(`apps/cli/README.md`)로 한다.
- 보내기는 사용자가 업로드를 요청하면 에이전트가 영상 파일과 계정을 확인해 진행하고 결과를 보고한다. 화면에서는 게시 패널에서 검토를 연 뒤 보낸다. CLI에서는 `./fishcut publish review <채널>`가 반환한 영상 SHA-256, 계정과 캡션을 확인하고, 사용자의 업로드 요청이 있을 때만 `./fishcut publish upload <채널> --approve <해시>`로 받은편지함에 보낸다. 보낸 초안은 앱에서 게시하기 전까지 공개되지 않는다.

## 1. 지금 상태 보기

`./fishcut publish status`는 TikTok 앱(id가 어디서 왔는지와 비밀이 있는지)과 연결된 계정을 보여 준다. 비밀과 토큰은 출력하지 않는다. 앱과 계정이 다 있으면 6단계로 간다.

## 2. 심사 전에 알아 둘 것

TikTok의 프로덕션 심사는 이 쓰임을 받지 않을 가능성이 크다. 앱 심사 가이드는 "Apps must not be for private or personal use."라고 하고, Direct Post 가이드는 받지 않는 예로 "A utility tool to help upload contents to the account(s) you or your team manages."를 든다. 그래서 심사 없이 쓰는 Sandbox로 시작한다. 심사를 넣을지는 Sandbox에서 초안이 도착하는지 본 뒤 사용자가 정한다. 심사에는 공개 웹사이트, 약관과 개인정보처리방침 주소, Sandbox로 찍은 시연 영상이 필요하다.

## 내장 앱 클라이언트(기본, #1121)

Fishcut의 TikTok 앱으로 연결하면 3, 4절이 필요 없다. Client secret은 Fishcut 인증 중계 서버(`apps/auth-relay`, 주소는 `packages/core/publishing/oauth.json`의 `authRelayUrl`)에만 있고, 그 서버는 코드 교환, 토큰 갱신, 폐기만 하며 토큰과 개인정보를 저장하지 않는다. Fishcut의 TikTok 앱도 데스크톱 앱이라 로그인은 이 컴퓨터(127.0.0.1)로 바로 돌아오고, refresh 토큰은 중계 서버가 봉인한 값으로만 키체인에 남는다. 영상은 데몬이 TikTok으로 직접 보낸다. `./fishcut publish status`의 `tiktok`이 `ready (Fishcut's built-in app client)`이면 5절로 간다. 직접 등록한 앱으로 연결하려면(고급 설정) 아래 3, 4절대로 하고, 내 앱 클라이언트가 있으면 새 연결은 그것을 쓴다. 이미 연결한 계정은 연결할 때의 앱 클라이언트로만 갱신되므로 바꾸면 다시 연결한다.

## 3. TikTok 앱 만들기(내 앱 클라이언트)

TikTok for Developers(`developers.tiktok.com`)에서 만든다.

1. 앱을 만들고 **Sandbox**를 하나 만든다. Sandbox는 앱 정보와 제품을 따로 설정하고("Configure the sandbox as desired by editing App details and adding products."), 프로덕션 설정을 복제해 시작할 수도 있다. 아래 2~6번은 Sandbox에 한다.
2. 제품 **Login Kit**과 **Content Posting API**를 넣는다.
3. Login Kit 설정의 데스크톱 리디렉션 URI에 `http://127.0.0.1:*/callback/`을 넣는다. 데몬은 연결할 때마다 이 컴퓨터의 빈 포트로 결과를 받는다. TikTok은 데스크톱 앱에 `127.0.0.1`과 와일드카드 포트(`*`)를 허용한다.
4. 권한(scope)은 `user.info.basic`, `video.upload`와 지표용 `video.list`(#745), `user.info.profile`(소개글, 인증 배지, 프로필 링크를 채널 설정에서 보이는 용도, 읽기만, #1871, 로그인이 요청한다. `oauth.json`의 `tiktokScopes`가 이것을 더했다), `user.info.stats`(팔로워 수, #871, 로그인이 요청한다. `packages/core/publishing/oauth.json`의 `tiktokScopes`는 #1750에서 이것을 더했다)다. `user.info.basic`은 Login Kit에 기본으로 붙고, `video.list`, `user.info.profile`, `user.info.stats`는 Sandbox 화면의 **Scopes > Add scopes**에서 고른다(`video.list`는 2026-11-06 콘솔 확인, 제품을 더 넣지 않아도 나왔다. Fishcut 앱은 2026-11-25에 Sandbox와 Production(심사 중) 모두 `user.info.stats`가 켜져 있음을 확인했다). 내 앱 클라이언트를 쓰면 TikTok 앱에 `user.info.stats`나 `user.info.profile`이 없는 한 로그인이 `invalid_scope`로 거절되므로 먼저 더한다. 사람이 동의 화면에서 `user.info.stats`만 빼고 연결해도 올리기와 영상 목록은 되고 팔로워 수만 `scope_missing`이다. `user.info.profile`을 빼면 채널 설정이 소개글, 인증 배지, 프로필 링크 대신 같은 계정을 다시 연결하라고 안내한다. 이 권한이 없던 때에 연결한 채널도 같다. 고친 뒤 **Apply changes**로 저장한다. 앱에 없는 권한을 로그인에 요청하면 TikTok이 `invalid_scope`로 거절한다. 받은편지함 초안만 보낼 때는 Content Posting API에서 Direct Post를 켜지 않는다. Direct Post를 쓰려면 아래 "Direct Post 설정"을 먼저 읽는다.
5. 올릴 계정을 대상 사용자(target user)로 넣는다. Sandbox 설정의 **Target users**에서 그 계정으로 로그인해 추가하고, 10명까지다. **Add account**는 새 창으로 `www.tiktok.com/logout`을 먼저 열어 그 브라우저의 TikTok 로그인을 끊고 다시 로그인하게 한다. Sandbox는 심사 없이 쓸 수 있고, 로그인은 대상 사용자로 한다.
6. Content Posting API를 넣으면 Sandbox에서도 URL 확인을 요구할 수 있다(공식 문서: "For Sandbox environments, URL verification is only required for Content Posting API."). 요구하면 DNS 레코드나 서명 파일로 도메인 소유를 확인한다. DNS 변경은 사용자 승인 뒤에 한다.
7. Sandbox 쪽 앱 정보에서 **Client key**와 **Client secret**을 확인한다. Sandbox와 프로덕션의 값이 다른지는 공식 문서로 확인하지 못했다. 로그인 창이 앱 정보 오류로 끝나면 Sandbox 쪽 값인지부터 본다.

## 4. 앱 정보 넣기(내 앱 클라이언트)

`./fishcut publish app set tiktok --params '{"clientKey":"<Client key>"}'`로 id를 넣는다(데몬 데이터 폴더의 `publishing/apps.json`). Client secret은 사람이 키체인에 키 이름 `FISHCUT_TIKTOK_CLIENT_SECRET`으로 넣는다(`security add-generic-password -U -s fishcut -a FISHCUT_TIKTOK_CLIENT_SECRET -w`). 환경변수 `FISHCUT_TIKTOK_CLIENT_KEY`가 있으면 파일보다 먼저 쓴다. 앱을 바꾼 뒤에는 계정을 다시 연결한다.

## 5. 계정 연결

1. `./fishcut publish connect tiktok --wait`(화면은 게시 패널의 채널 연결)를 부르면 데몬이 기본 브라우저에 TikTok 로그인을 연다. 대상 사용자 계정으로 5분 안에 끝낸다. 지나면 다시 부른다.
2. 권한을 모두 허용한다. 영상 업로드 권한을 빼면 연결하지 않는다. 영상 목록 권한(`video.list`)을 빼면 연결은 되지만 지표를 읽을 수 없다. 프로필 권한(`user.info.profile`)을 빼면 연결은 되지만 채널 설정에 소개글, 인증 배지, 프로필 링크가 보이지 않는다.
3. 로그인 창이 `127.0.0.1`의 일회용 페이지로 돌아오면 연결이 끝난다(내장 앱 클라이언트도 TikTok에서 바로 돌아오고, 코드 교환만 중계 서버가 한다). `./fishcut publish channels`에 계정 이름이 나오면 연결된 것이다.
4. 데몬은 갱신 토큰(365일)을 키체인에 두고, 보낼 때마다 그것으로 접근 토큰(24시간)을 새로 받는다. TikTok이 새 갱신 토큰을 주면 곧바로 바꿔 저장한다.

## 6. 보내기

1. 최종 영상 확인은 YouTube와 같다(`references/youtube-publish.md`의 5절 1번).
2. 캡션은 프로젝트의 게시 글(`./fishcut publish copy`)의 제목 한 줄, 빈 줄, 설명이다. 초안 업로드는 캡션을 보내지 못한다. 이 캡션은 사람이 앱에서 붙여 넣을 문구이고, 2,200자를 넘으면 검토하지 않는다. TikTok에서만 다르게 말하려면 게시 글의 TikTok 덮어쓰기를 쓴다. 태그는 YouTube 검색어라 TikTok에 붙지 않는다.
    - 검토의 `caption` 줄은 캡션의 앞 200자만 보인다(`--json`의 `lines`도 같은 줄이다, #1593). 사람에게 줄 캡션은 그 줄을 옮기지 않고 `./fishcut publish copy --json`으로 만든다: `copy.title`, 빈 줄, `copy.description`(TikTok 덮어쓰기가 있으면 그 값), 이어서 `credits.required`의 줄 가운데 설명에 없는 것, 채널 공통 설명이 있으면 그것이다. 표기 조건이 있는 줄을 빼면 이용 조건을 어긴다(`upload-copy.md`의 「기준」).
3. AI 생성 표시는 TikTok `video.upload` 요청에 해당 필드가 없어 보낼 수 없다. TikTok 앱에서 게시할 때 사람이 직접 설정한다.
4. TikTok이 받는 영상은 10분 이하, 23~60fps, 가로와 세로 360~4096픽셀, 4GB 이하다. MP4와 H.264를 권한다. 데몬은 이 규격을 미리 검사하지 않는다. TikTok이 처리하다 거절하면 결과에 이유가 나온다.
5. 올리기 전에 받은편지함 초안(`tiktok_mode` `inbox`, TikTok 앱에서 게시)과 직접 게시(`direct`) 중 무엇으로 보낼지 먼저 묻는다. 사용자가 브라우저에서 직접 올리기로 했으면 API 업로드를 함께 보내지 않는다(받은편지함 초안이 남아 두 번 올라갈 수 있다). 이미 보낸 받은편지함 초안이 있으면 버리라고 알린다. `./fishcut publish review <채널>`로 검토하고, 사용자의 업로드 요청이 있을 때만 `./fishcut publish upload <채널> --approve <해시>`로 보낸다. 검토에 준 `--file`과 `--params`를 업로드에도 똑같이 준다([게시 행](WORKFLOW.md)). 사용자가 시각을 정해 주면 같은 승인 해시에 `--at <시각>`을 붙여 데몬에 맡긴다(게시 예약, `./fishcut publish schedule list`). 이 서비스는 예약 게시를 받지 않으므로 데몬이 그 시각에 보내고, 30분 넘게 늦거나 파일과 글이 바뀌었으면 보내지 않는다. 데몬은 영상을 보내고 받은편지함에 들어갈 때까지 상태를 본다.
6. 끝나면 사용자가 TikTok 앱에서 받은편지함 알림을 열어 캡션을 붙여 넣고 공개 범위를 골라 게시한다. 사용자가 게시를 요청했고 에이전트가 휴대폰을 조작할 수 있으면 에이전트가 이 단계까지 하고, 공개 프로필에 올라왔는지 확인해 보고한다. 앱에서 겪은 일(2026-11-27~30):
    - 알림은 받은편지함의 System notifications에 "Your content from Fishcut Publishing is ready"로 온다. 첫 알림의 View more가 편집 화면을 연다. 어떤 영상인지는 열어서 확인한다.
    - 앱이 연결한 계정과 다른 계정으로 로그인돼 있으면 이 알림이 보이지 않는다. 프로필 이름 옆 계정 전환에서 연결한 계정으로 바꾼다.
    - 알림이 몇 시간 늦게 올 수 있다. 18:04에 보내 `complete`로 끝난 초안의 알림이 21:47에 왔다. 늦는다고 다시 보내지 않는다(8번). 다시 보내면 Fishcut이 같은 영상의 두 번째 초안을 `duplicate`로 거절한다.
    - 게시 화면의 캡션 칸에는 `#FishcutPublishing`이 미리 들어 있다. 2번의 캡션으로 바꾼다.
    - 캡션에 TikTok 영상 주소를 붙여 넣으면 앱이 그 주소를 링크 칩으로 바꾸고, 캡션에 칩만 남은 적이 있다(1회). 출처가 TikTok 영상이면 주소 대신 작품 이름과 만든 사람을 적은 캡션이 그대로 들어갔다.
7. 24시간 안에 앱에서 게시하지 않은 초안이 5개면 TikTok이 더 받지 않는다("There may be at most 5 pending shares within any 24-hour period."). 앱에서 초안을 게시하거나 지운 뒤 다시 보낸다.
8. 영상은 갔는데 받은편지함에 들어갔는지 확인하지 못하면 `uncertain`으로 남기고 다시 보내지 않는다. 다시 보내면 초안이 두 개 생긴다. TikTok 앱의 받은편지함을 확인한다. `failed`(게시되지 않음)는 종료 코드 1, `uncertain`(게시 여부를 모름)은 종료 코드 4이고 마지막 줄은 `done 100%`가 아니라 그 결과다. 여러 채널에 이어 보내는 스크립트는 4에서 멈춘다. 실패는 단계, 이유, 게시 여부, 재시도 가능 여부와 TikTok의 오류 낱말, `log_id`를 말한다.
9. 고정 댓글은 앱에서 게시한 뒤 사용자가 직접 달고 고정한다.

## 첫 시험에서 확인할 것

- Sandbox 대상 사용자의 받은편지함에 초안이 도착하는지. 공식 문서에 이 문장이 없고, 도착한다는 제3자 보고만 있다.
- 받은 초안을 앱에서 공개로 게시할 수 있는지. Sandbox 문서는 "Sandbox mode does not offer access to Content Posting API for public videos or Data Portability API."라고 한다. 공개 게시가 막히면 프로덕션 심사 없이는 공개로 올릴 수 없다는 뜻이니 사용자에게 알리고 심사 여부를 묻는다.
- 초안이 받은편지함에 얼마나 남는지. 공식 문서에 기간이 없다. 2026-11-30에는 이틀 전 알림의 초안도 열려 게시됐다.

## Direct Post 설정

Direct Post는 영상을 TikTok 프로필에 바로 게시한다(`video.publish`, #409, #1884). 사용자가 직접 게시를 선택한 영상에만 쓴다. 게시 패널에서 직접 게시를 고르거나 CLI의 검토와 업로드 양쪽에 `--params`로 `"tiktok_mode":"direct"`와 아래 설정을 준다. `tiktok_mode`를 빼거나 `inbox`로 두면 받은편지함에 초안을 보낸다. 초안에 직접 게시 전용 설정이 섞였거나 모드 이름이 잘못됐으면 거절한다.

### 앱 심사와 계정 동의

TikTok 개발자 콘솔에서 앱의 Direct Post를 켜고 `video.publish` 권한을 승인받아야 한다. 이어서 `./fishcut publish connect tiktok --params '{"direct_post":true}'`로 연결하고, 사람이 해당 계정의 동의 화면에서 이 권한을 허용한다. 초안 권한(`video.upload`)만 있는 계정은 직접 게시 권한을 포함해 다시 연결한다.

### 공개 게시 감사

공개 게시에는 앱의 별도 감사가 필요하다. 감사 전에는 비공개 계정에서 `SELF_ONLY`(나만 보기)만 쓸 수 있다. 공개 계정이면 TikTok이 `unaudited_client_can_only_post_to_private_accounts`로 거절할 수 있다. 감사용 Sandbox 시연 영상과 심사 제출은 사람이 맡는다. Fishcut의 계정 연결 상태나 검토 결과만으로 감사 통과 여부를 알 수 없다.

### 권한과 설정 확인

CLI에서 `./fishcut publish manage get <채널> --params '{"action":"creator_info"}'`로 계정 닉네임, 공개 범위, 댓글, 듀엣, 스티치와 최대 길이를 먼저 확인할 수 있다. 검토할 때, 게시 예약을 걸 때, 실제로 보낼 때마다 갱신한 계정 권한을 확인한다. `video.publish`가 없으면 `scope_missing`으로 멈춘다. 권한이 있으면 TikTok의 Query Creator Info에서 계정의 최신 설정을 읽는다. 아래 조건을 충족하지 못하면 보내지 않는다. 실패해도 받은편지함 초안으로 바꾸지 않는다.

| 설정 | 규칙 |
|---|---|
| 게시 계정 | 화면과 검토에 TikTok이 알려 준 닉네임을 보여 준다 |
| 공개 범위(`tiktok_privacy`) | 기본값이 없다. `PUBLIC_TO_EVERYONE`(모두), `MUTUAL_FOLLOW_FRIENDS`(친구), `FOLLOWER_OF_CREATOR`(팔로워), `SELF_ONLY`(나만 보기) 중 계정에 허용된 범위만 고를 수 있다 |
| 댓글, 듀엣, 스티치 허용 | `allow_comment`, `allow_duet`, `allow_stitch`는 모두 기본값이 `false`다. 계정에서 허용하는 항목만 켤 수 있다 |
| 상업적 콘텐츠 | 내 브랜드 홍보는 `brand_organic_toggle`, 유료 파트너십은 `brand_content_toggle`을 `true`로 둔다. 둘 다 고를 수 있다. 기본값은 둘 다 `false`다. 유료 파트너십은 모두 또는 친구에게만 공개할 수 있다 |
| 동의(`tiktok_consent`) | 게시마다 사람이 TikTok 음악 사용 확인에 동의해야 한다. 유료 파트너십은 브랜드 콘텐츠 정책에도 동의해야 한다. 사람이 동의한 뒤에만 `true`로 둔다. 이 값은 승인 해시에 포함하고 TikTok에 보내지 않는다 |
| 커버(`video_cover_timestamp_ms`) | 영상 시작부터 경과한 밀리초를 0 이상의 정수로 준다. 생략하면 첫 프레임이다. 영상 길이를 읽었으면 끝 시각과 같거나 더 늦은 값은 거절한다 |
| 영상 길이 | 계정의 최대 길이(`max_video_post_duration_sec`)를 초로 보여 준다. `ffprobe`가 영상 길이를 읽지 못하거나 계정의 최대 길이를 넘으면 직접 게시를 거절한다 |
| AI 생성 표시 | `ai_generated`가 `true`이면 `is_aigc`를 켜서 보낸다. 초안은 사람이 TikTok 앱에서 정한다 |

### 검토와 게시 예약

`publish review`로 계정, 영상, 캡션과 설정을 확인한다. 사용자가 게시를 요청하면 같은 `--file`, `--params`와 승인 해시로 `publish upload <채널> --approve <해시>`를 실행한다. 시각을 지정하면 `--at <시각>`을 붙여 데몬에 맡긴다. 동의 기록이 없는 옛 Direct Post 예약은 실행할 수 없다. 사용자의 동의를 받은 뒤 검토부터 다시 진행한다.

### 결과 확인

`publish schedule list`에서 예약 결과를, `publish records`에서 게시 기록을 본다. 공개 범위는 모두에게 공개한 경우만 `public`으로 남기고 나머지는 `private`으로 묶는다. 전송 후 게시 여부를 알 수 없으면 `uncertain`으로 남긴다. 다시 보내지 말고 TikTok 앱에서 먼저 확인한다. 같은 영상과 계정에 이미 보낸 초안이나 게시가 있으면 Direct Post도 중복으로 거절한다.

## 지표 읽기 (#745)

받은편지함 초안은 보통 `publish_id`만 남는다. Fishcut은 초안이 도착하면 확인을 끝내므로 사람이 나중에 앱에서 게시한 영상의 id를 자동으로 연결하지 않는다. 직접 게시도 TikTok의 공개 검토가 끝나기 전에는 영상 id가 없을 수 있다. 게시 기록에 영상 id가 없으면 지표는 `no_post_id`로 비어 있다. 영상 id가 있는 기록은 `./fishcut publish metrics`가 Display API `video/query`(권한 `video.list`)로 조회, 좋아요, 댓글, 공유 수를 읽어 스냅샷으로 쌓는다. 시청 시간과 유지율은 이 API에 없다.

`video.list` 없이 연결한 계정은 관측이 `scope_missing`으로 비어 있다. `publish connect tiktok`으로 다시 연결하고 권한을 모두 허용한다. Sandbox 키에서는 대상 사용자 계정의 영상만 읽힌다.

## 다시 연결이 필요할 때

- 연결 만료(갱신 토큰 365일), 비밀번호 변경, 앱 권한 해제 뒤에는 `publish connect tiktok`으로 다시 연결한다.
- `./fishcut publish disconnect <채널>`은 TikTok의 `POST /v2/oauth/revoke/`로 이 앱의 권한 취소를 요청한 뒤 로컬 연결을 지운다. 취소를 확인하지 못해도 로컬 연결은 지우며(그 채널의 게시 기록, 관측, 채널 분석은 지우지 않고 같은 TikTok 계정에 묶어 30일 보존하며 같은 계정을 다시 연결하면 이어 붙는다, #1769), 화면이 알려 주면 TikTok 앱의 설정에서 이 앱의 권한을 직접 제거한다. 같은 TikTok 계정을 다른 채널도 연결하고 있으면 권한 취소를 요청하지 않고 이 채널의 연결만 지운다(#941, `apps/server/README.md`).
- TikTok이 연결한 계정과 다른 계정으로 답하면 데몬은 보내지 않는다. 올릴 계정으로 다시 연결한다.

## TikTok Business 분석 (선택)

시청 시간, 완주율, 도달, 저장, 팔로우, 프로필 방문, 유입 경로 등을 더 읽는다. 이 기능은 TikTok for Business에서 Accounts API 권한을 승인받고 계정 사용자가 분석을 허용한 경우에만 쓴다. 게시 연결과 별도이며 Fishcut은 Business 앱 심사, 동의 또는 토큰 발급과 갱신을 대신하지 않는다.

1. `./fishcut publish channels`에서 이미 연결한 TikTok 채널 ID를 확인한다. 데몬 실행 환경에 `FISHCUT_TIKTOK_BUSINESS_CHANNEL_ID`로 지정한다. 한 데몬에 한 채널만 지정할 수 있다.
2. 같은 계정으로 Business 앱에서 받은 Accounts API 사용자 ID(`business_id`)를 데몬 실행 환경의 `FISHCUT_TIKTOK_BUSINESS_ID`로 지정한다. 두 변수는 데몬을 시작할 때 적용된다.
3. 설정의 API 키 목록에서 TikTok Business에 해당 Business 계정의 액세스 토큰을 등록한다. CLI는 `./fishcut keys set TIKTOK_BUSINESS_API_KEY`의 표준 입력으로 받는다. 토큰을 명령 인자, 문서, 로그에 남기지 않는다.
4. `./fishcut publish sync <채널>`에서 `tiktok_business` 오류를 확인한다. `business_setup`이면 두 ID와 등록한 토큰을 확인한다. `token_rejected`이면 발급처에서 새로 받은 토큰을 등록한다. `./fishcut publish sync insights <채널>`에서 영상별 상세 표를 본다.
5. 지표 화면에서 해당 TikTok 채널을 고른다. 영상 아래의 **시청 분석**을 펼치면 가져온 지표만 표시된다. 계정이 분석 권한을 허용하지 않았다면 TikTok Business에서 권한을 확인한다.

사용을 마칠 때는 데몬 설정에서 두 ID를 빼고 등록한 키를 제거한다. 일반 TikTok 게시 연결을 해제해도 별도로 등록한 Business 키는 남는다.
