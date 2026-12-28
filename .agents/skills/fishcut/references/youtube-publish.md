# YouTube에 올리기

화면의 게시 패널이나 CLI(`./fishcut publish`)로 최종 영상을 YouTube 채널에 올리는 순서다. Instagram은 `references/instagram-publish.md`, TikTok은 `references/tiktok-publish.md`다. 올리려면 채널 연결이 있어야 한다. `fishcut.app`은 Fishcut 내장 앱 클라이언트(Google 데스크톱 OAuth 클라이언트)를 갖고 있어 키 없이 동의만 하면 된다. 직접 빌드한 앱이나 자기 클라이언트를 쓰려는 사람만 아래 2절의 내 앱 클라이언트를 만든다(#1120). 공개 데이터용 API 키는 받지 않는다. 브라우저가 필요한 단계는 아래 「브라우저로 할 때」를 따른다.

## 목차

- 승인
- 미검증 앱과 추천 노출 위험
- 1. 지금 상태 보기
- 2. 내 앱 클라이언트 만들기(고급 설정)
- 3. 테스트 사용자와 게시 상태(내 앱 클라이언트)
- 4. 채널 연결
- 예약 공개 준비
- 5. 올리기
- 올린 영상과 예약 관리
- 지표 읽기 (#745)
- 브라우저로 할 때

## 승인

- 내 앱 클라이언트를 만들면 쓰는 Google 계정에 프로젝트 1개, YouTube Data API v3 사용 설정, 동의 화면, 데스크톱 클라이언트 1개가 남는다. 사용자 계정에 남는 변경이다.
- 앱 설정에는 약관과 사용자 데이터 정책 동의, 확인되지 않은 앱 경고 통과, 테스트 사용자 추가, 프로덕션 게시 단계가 있다.
- 업로드는 사용자가 요청하면 에이전트가 끝까지 진행하고 결과를 보고한다. 화면에서는 게시 패널에서 검토를 연 뒤 보낸다. CLI에서는 `./fishcut publish review <채널>`가 반환한 영상 SHA-256, 문구, 채널과 공개 범위를 확인하고, 사용자의 업로드 요청이 있을 때만 그 해시로 `./fishcut publish upload <채널> --approve <해시>`를 실행해 전송한다. 올린 영상은 되돌릴 수 없는 외부 게시다.

## 미검증 앱과 추천 노출 위험

- YouTube, Instagram, TikTok의 미검증 앱/API 업로드와 브라우저 자동화는 계정 신뢰와 추천 노출에 영향을 줄 가능성을 운영 위험으로 취급한다. 미검증 앱이라는 사실만으로 봇 판정이나 노출 감소를 단정하지 않는다.
- 앱 검증/심사에 따른 기능·공개 범위 제한, 계정 제재와 추천 노출은 구분한다. 비공개 업로드나 초안 전송 성공은 추천 노출 안전을 검증한 결과가 아니다.
- 이 위험을 확인하려고 공개 테스트나 반복 업로드를 하지 않는다. 공개 전송은 정확한 영상, 계정, 문구와 공개 범위를 밝힌 검토로만 진행한다.

## 1. 지금 상태 보기

`./fishcut publish status`는 앱 클라이언트(새 연결이 쓸 출처: Fishcut 내장 앱 클라이언트나 내 앱 클라이언트, 비밀이 있는지)와 연결된 채널을 보여 준다. 비밀과 토큰은 출력하지 않는다. `youtube`가 ready이고 채널이 있으면 새 연결을 만들지 않고 올리기로 간다. `not set up`이면 이 빌드에 내장 앱 클라이언트가 없으니 2절로 간다.

## 2. 내 앱 클라이언트 만들기(고급 설정)

내장 앱 클라이언트가 있으면 건너뛴다. 직접 빌드한 앱처럼 내장 앱 클라이언트가 없거나 자기 클라이언트로 연결하려면 채널을 가진 Google 계정으로 Google Cloud 콘솔에서 만든다. 내 앱 클라이언트가 있으면 새 연결은 그것을 쓰고, `./fishcut publish app clear youtube`로 지우면 내장 앱 클라이언트로 돌아간다. 이미 연결한 채널은 연결할 때의 클라이언트로만 갱신되므로 클라이언트를 바꾸면 다시 연결한다.

1. 새 프로젝트를 만든다.
2. API 라이브러리에서 YouTube Data API v3, YouTube Analytics API, YouTube Reporting API를 사용 설정한다. Analytics API가 꺼져 있으면 업로드는 되지만 시청 시간과 유지율 관측이 `api_disabled`로 비어 있고(#745), Reporting API가 꺼져 있으면 노출 수와 썸네일 클릭률이 `reach: api_disabled`로 비어 있다(#1771).
3. Google 인증 플랫폼에서 동의 화면을 만든다. 대상은 **외부**이고, 지원 이메일과 연락처는 채널 계정이다. 데이터 액세스(범위)에 `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`를 더한다(`yt-analytics.readonly`는 Cloud 콘솔이 민감하지 않은 범위로 표시한다. 2026-11-25 콘솔을 본 사람이 확인했다). 영상 정보와 예약을 고치거나 자막과 댓글을 관리하려면 `youtube.force-ssl`을 더한다. 수익을 읽을 사람은 `yt-analytics-monetary.readonly`도 더한다(민감한 범위라 검증 전에는 확인되지 않은 앱 경고가 뜬다).
4. 클라이언트를 만든다. 유형은 **데스크톱 앱**이다. 데몬은 임의 포트의 `127.0.0.1` 주소로 인증 결과를 받는데, 웹 애플리케이션 클라이언트는 등록한 주소와 포트가 정확히 같아야 해서 쓸 수 없다.
5. 만든 직후 뜨는 창에서 JSON을 받는다.
6. `./fishcut publish app import-google --file <client_secret.json>`으로 넣는다. id는 데몬 데이터 폴더의 `publishing/apps.json`, 비밀은 키체인(`FISHCUT_YOUTUBE_CLIENT_SECRET`)에 간다. 받은 파일은 지운다. 클라이언트를 바꾼 뒤에는 채널을 다시 연결한다.

## 3. 테스트 사용자와 게시 상태(내 앱 클라이언트)

- 내장 앱 클라이언트의 동의 화면과 검증은 Fishcut이 관리한다. 아래는 내 앱 클라이언트일 때다.
- 동의 화면이 **테스트** 상태면 연결할 채널 계정을 대상 화면에서 테스트 사용자로 추가한다. 빠지면 연결이 `403 access_denied`로 끝난다.
- 테스트 상태의 연결은 7일 뒤 만료된다. 업로드가 연결 오류로 멈추면 채널 화면에서 다시 연결한다.
- 만료를 없애려면 프로덕션으로 게시한다. 게시에는 브랜딩의 공개 홈페이지와 개인정보처리방침 주소가 필요하다. Google 검증 전까지는 동의 화면에 확인되지 않은 앱 경고가 계속 뜬다.

## 4. 채널 연결

연결하기 전에 사용자에게 알린다: 연결하면 [YouTube 서비스 약관](https://www.youtube.com/t/terms)과 [Fishcut 개인정보처리방침](https://fishcut.nomadamas.org/privacy/)에 동의하는 것이다. `--wait`은 로그인이 끝난 뒤에야 출력을 돌려주므로 명령의 출력으로 대신하지 않는다.

`./fishcut publish connect youtube --wait`(화면은 게시 패널의 채널 연결)를 부르면 데몬이 기본 브라우저에 Google 로그인을 연다. 사람이 계정을 고르고, 확인되지 않은 앱 경고를 넘기고, 권한을 허용한다. `./fishcut publish channels`에 채널 이름과 ID가 나오면 연결된 것이다.

관리 권한은 선택 사항이다. `./fishcut publish connect youtube --wait --params '{"manage":true}'`로 연결할 때 사람이 동의하면 `youtube.force-ssl`을 쓸 수 있다. 수익도 필요하면 같은 연결에서 `{"manage":true,"revenue":true}`를 쓴다. 재연결할 때마다 필요한 권한을 고른다. 채널 연결, Google의 앱 검증, YouTube API 할당량 증설 심사는 각각 따로 확인한다. 공개 업로드에 성공해도 검증과 심사를 통과했는지는 알 수 없다.

## 예약 공개 준비

예약 요청은 아래 순서로 준비하고, 조회를 마친 뒤 최종 검토 화면을 연다.

1. `./fishcut publish records`로 기존 업로드를, `./fishcut publish channels`로 게시할 채널을 확인한다. 이미 전송한 기록이 있으면 그 결과부터 조회해 중복 업로드를 피한다.
2. 그 채널에 로그인된 브라우저로 실제 채널을 확인하고 YouTube Studio의 기존 예약을 조회한다. 날짜만 보이면 예약 상세 정보에서 정확한 공개 시각과 시간대를 읽는다.
3. 기존 예약과 겹치지 않는 다음 빈 시각을 고른다. YouTube Studio를 확인하지 못한 범위는 밝히고, 임의의 시각을 채널 기본값으로 취급하지 않는다. 날짜 없이 시각만 말하면 현재 시계를 먼저 보고 지금 이후 가장 가까운 그 시각을 첫째로 권한다(새벽이면 당일, 다음 날은 둘째 선택지. 2026-12-21 사용자 교정).
4. 검토와 업로드에 같은 `--params '{"privacy":"private","publish_at":"2030-01-02T09:00:00+09:00"}'`를 준다. 예시 시각을 실제 **미래 시각**으로 바꾸고 시간대(`+09:00` 또는 UTC의 `Z`)를 반드시 적는다. 과거 시각은 YouTube에서 즉시 공개될 수 있어 Fishcut이 거절한다. YouTube에는 지금 비공개로 올리고 공개를 맡긴다. 데몬이 전송할 시각을 정하는 `--at`은 붙이지 않는다.
5. 그 시각으로 `./fishcut publish review`를 열어 영상, 채널과 문구를 확인한다. 최종 전송 버튼을 누르는 동안에는 미확인된 예약 충돌이 남지 않게 한다.

## 5. 올리기

1. 최종 영상을 확인한다. `publish upload`는 `--file`을 생략하면 `renders/`의 완성 MP4와 이전 기본 경로에서 이 프로젝트의 완료 기록(`.fishcut/exports.jsonl`)으로 확인한 MP4 중 수정 시각이 가장 최근인 파일을 보낸다. 검토한 파일의 sha256이 승인 해시에 들어간다. 검수본과 같은지 `shasum -a 256`으로 비교하고, 다르면 `./fishcut compare`로 차이를 본다.

    CapCut 등에서 내보낸 다른 영상을 고를 때는 `--file <경로>`를 쓴다. CLI는 프로젝트 밖의 파일을 해당 프로젝트 결과물의 `publish/`에 복사하고 `imported A -> B`로 알린다. 원본은 그대로 두고, 같은 이름에 다른 내용이면 `-2`를 붙인 새 이름으로 가져온다. 내용이 같으면 기존 복사본을 다시 쓴다. 데몬은 이 폴더와 파일 이름으로 복사본을 찾는다.

2. 영상 문구는 프로젝트에 저장한 게시 글(`./fishcut publish copy`)이다. 비어 있으면 `references/upload-copy.md`대로 써서 `publish copy --params`로 먼저 저장한다. 올리기 직전 확인(링크, 명령어, 값)도 같은 문서를 따른다. 공개 범위(`privacy`)는 요청받은 값으로 맞춘다. 화면의 **YouTube 콘텐츠 설정**에서 아동용 여부(`made_for_kids`)와 실제처럼 보이거나 들리는 변경 또는 합성 콘텐츠 여부(`contains_synthetic_media`)를 고른다. CLI에서는 두 값을 `--params`에 참 또는 거짓으로 준다. 기본값은 둘 다 거짓이다. 검토 줄 `made for kids:`와 `contains synthetic media:`에 선택한 값이 보인다. 값을 바꾸면 다시 검토한다. 검토 params `ai_generated`는 Instagram과 TikTok의 표시라 YouTube는 보내지 않고, 켜면 검토 줄 `ai generated: not sent`가 그렇게 말한다.
3. `./fishcut publish review <채널>`(화면은 게시 패널의 검토)로 보낼 내용을 풀어 쓴 줄과 승인 해시를 받는다. 영상 sha256, 채널, 문구(설명의 줄바꿈은 `description:` 아래 들여쓴 줄로 보이고 앞 200자까지다), 공개 범위를 확인하고 YouTube 약관 고지와 저작권/개인정보 주의 문구를 본다. 사용자의 업로드 요청이 있을 때만 `./fishcut publish upload <채널> --approve <해시>`로 보낸다. 검토에 준 `--file`과 `--params`(공개 범위, `contains_synthetic_media` 등)를 업로드에도 똑같이 준다. `--params`를 빼면 다른 검토로 계산되어 `approval_mismatch`로 거절되고, `--file`을 빼면 1번의 최신 렌더를 고른다(렌더가 없으면 `no_file`). 둘 다 아무것도 보내지 않는다.
4. `./fishcut publish records`로 결과를 다시 읽고, 결과 링크의 YouTube Studio에서 공개 범위와 처리 상태를 본다. 예약은 비공개 상태와 정확한 공개 예정 시각을 한국 시간으로 대조해 확인한다. 결과를 모르는 기록(`uncertain`)은 다시 보내지 않고 서비스에서 확인한다. `failed`(게시되지 않음)는 종료 코드 1, `uncertain`(게시 여부를 모름)은 종료 코드 4이고 마지막 줄은 `done 100%`가 아니라 그 결과다. 여러 채널에 이어 보내는 스크립트는 4에서 멈춘다. 실패는 단계, 이유, 게시 여부, 재시도 가능 여부와 Google의 HTTP 상태, 이유 낱말을 말한다.
5. 올리기가 끝나면 고정 댓글 문구가 표시된다. 댓글은 YouTube에서 직접 달거나 아래 절차로 따로 검토하고 보낸다. 댓글 고정은 YouTube에서 직접 한다. 게시 기록은 데몬이 남기므로 따로 옮겨 적지 않는다(`references/upload-copy.md`의 게시 기록).

## 올린 영상과 예약 관리

연결한 채널이 소유한 영상만 다룬다. `./fishcut publish records --json`에서 영상 ID(`postId`)와 기록된 공개 예정 시각(`publishAt`, UTC ISO 8601)을 찾는다. 예전 기록에 시각이 없거나 Studio에서 직접 바꿨을 수 있으므로 현재 상태는 YouTube에서 다시 읽는다. `publish schedule list`에는 데몬이 맡은 게시 예약만 나온다.

- 영상 정보와 현재 공개 예정 시각은 `./fishcut publish manage get <채널> --params '{"action":"video_get","video_id":"<영상 ID>"}'`로 읽는다. 응답의 `publish_at`이 `null`이면 YouTube가 공개 예정 시각을 반환하지 않은 것이다.
- 댓글은 `./fishcut publish manage get <채널> --params '{"action":"comments_list","video_id":"<영상 ID>"}'`로 읽는다. 다음 페이지는 `next_page_token`을 `page_token`에 넣는다. 답글 목록은 `parent_id`에 원댓글 ID를 넣는다. 검토 대기 댓글은 관리 권한으로 `"status":"heldForReview"`를 지정한다. 답글과 상태 필터는 함께 쓰지 않는다.

변경할 때는 `./fishcut publish manage review <채널> --params '<JSON>'`으로 채널, 영상, 할 일을 확인한다. 사용자가 그 변경을 승인한 뒤 같은 `--params`와 같은 파일로 `./fishcut publish manage apply <채널> --params '<JSON>' --approve <해시>`를 실행한다. 승인 해시는 10분 동안 한 번만 쓸 수 있다. 파일이 필요하면 두 명령에 같은 `--file <경로>`를 붙인다. CLI는 20 MiB까지 받는다. 전송 후 결과를 다시 읽어 확인하지 못하면 CLI와 데몬이 `action_uncertain`을 알린다. 다시 보내지 않고 Studio에서 확인한다.

모든 변경의 JSON에는 `action`과 `video_id`를 넣는다. 썸네일 설정은 기존 업로드 권한으로 할 수 있다. 나머지 변경에는 관리 권한이 필요하다.

| `action` | 함께 줄 값과 결과 |
|---|---|
| `schedule_set` | 아직 공개한 적 없는 비공개 영상에 시간대를 포함한 미래 시각 `publish_at`을 지정하거나 바꾼다. |
| `schedule_cancel` | 공개 예약을 취소하고 영상을 비공개로 유지한다. 영상은 지우지 않는다. |
| `metadata_update` | 바꿀 `title`, `description`, `tags`(배열), `category_id`(숫자로 된 문자열)만 준다. 나머지 정보와 공개 설정은 유지한다. |
| `thumbnail_set` | YouTube가 영상 처리를 완료하면(`processing_status`가 `succeeded`) `--file`로 JPEG나 PNG 한 장을 준다. CLI가 `image_base64`를 채운다. Shorts에도 쓸 수 있다. 제목과 썸네일 A/B 테스트는 Fishcut에서 지원하지 않는다. YouTube Studio의 고급 기능을 쓸 수 있는 일반 영상에서 직접 진행하며 Shorts는 대상에서 빠진다. |
| `caption_add` | `language`(한국어는 `ko`)와 선택 항목인 `name`을 준다. CLI가 `--file`로 받은 시간 정보가 있는 UTF-8 SRT 또는 WebVTT 파일을 `text`에 넣는다. 자막을 추가한 뒤 YouTube 처리 상태도 확인한다. |
| `comment_add` | `text`에 글을 넣는다. `parent_id`를 주면 해당 원댓글에 답글을 단다. |
| `comment_moderate` | `comment_id`와 `status`로 검토 대기(`heldForReview`), 공개(`published`), 거부(`rejected`)를 고른다. **거부는 되돌릴 수 없고 원댓글을 거부하면 답글도 숨긴다.** 실행 전에 대상과 영향을 사용자에게 확인받는다. |

## 지표 읽기 (#745)

`./fishcut publish metrics`가 올린 연결로 영상의 수치를 읽어 업로드 기록 옆에 관측으로 쌓는다. `videos.list`가 조회수, 좋아요, 댓글을 주고, YouTube Analytics API가 게시일부터 오늘까지의 계속 시청(engagedViews), 총 시청 시간(estimatedMinutesWatched), 평균 시청 시간과 시청률, 공유, 구독 증감을 준다. 둘 다 `youtube.readonly` 범위로 읽힌다(Analytics API가 이 범위를 받는다. 2026-11-04 기존 연결로 확인). 공개 수치는 YouTube Studio보다 몇 시간 늦다.

- Analytics 수치가 `api_disabled`로 빠지면 앱 클라이언트의 Cloud 프로젝트에서 YouTube Analytics API를 켠다(내 앱 클라이언트는 2절, 내장 앱 클라이언트는 Fishcut 쪽 설정이라 이슈로 알린다). `scope_missing`은 토큰이 범위를 잃은 경우라 채널을 다시 연결한다. 어느 쪽도 업로드와 기본 수치는 막지 않는다.
- Analytics 보고서는 게시 뒤 하루쯤 지나야 채워진다. 그 전에는 `videos.list` 수치만 있고 Analytics 열은 비어 있다.

### 노출 수, 썸네일 클릭률, 수익 (#1771)

채널 분석 동기화(`./fishcut publish sync`, 6시간마다 스스로도)가 하루에 한 번쯤 아래를 더 읽는다. 읽은 값은 채널 분석이 아니라 채널마다 파일 하나(`<게시 폴더>/channel-insights/<채널 id>.json`, 단어장 "채널 상세")의 칸으로 30일 동안 둔다. 이 파일은 이 컴퓨터를 떠나지 않는다(`packages/core/publishing/README.md`의 "새 권한이 필요한 읽기").

- **노출 수와 썸네일 클릭률.** YouTube Reporting API의 `channel_reach_basic_a1`을 읽는다. 채널마다 일감을 처음 한 번 만들고, YouTube는 첫 보고서를 24시간에서 48시간 뒤에 낸다(문서가 두 곳에서 다르게 말한다. 만들 때 앞 30일치가 따라온다). 그동안은 오류가 아니라 조용한 상태다. `yt-analytics.readonly` 범위가 필요하고 기본 로그인에 들어 있다. Cloud 콘솔은 이 범위를 민감하지 않다고 표시하므로 검증 절차가 따로 없다. 이 범위를 넣기 전에 연결한 채널은 동기화가 `reach: needs_reconnect`("다시 연결하면 읽음", 알림이라 동기화는 `partial`이 아니다)를 보이므로 채널을 한 번 다시 연결한다(동의 화면에 "YouTube Analytics 보고서 보기"가 새로 뜬다). `reach: api_disabled`는 앱 클라이언트의 Google 프로젝트에서 YouTube Reporting API를 켠다(2절).
- **수익.** `yt-analytics-monetary.readonly`는 민감한 범위이고 Fishcut은 검증을 받지 않았으므로 기본 로그인에 넣지 않는다. 읽고 싶을 때만 `./fishcut publish connect youtube --wait --params '{"revenue":true}'`로 다시 연결한다. 화면에서는 **채널 연결 옵션**에서 **YouTube 수익**을 고른다. 확인되지 않은 앱 경고를 읽고 동의할지는 사용자가 결정한다. 선택한 권한을 받지 못하면 기존 연결을 유지한다. 이 연결의 동기화가 영상별 수익(`estimatedRevenue` 외 7개 지표, 달러)을 읽어 읽을 때마다 한 줄씩 쌓는다(월말에 수치가 바뀌므로 덮어쓰지 않는다). 파트너 프로그램이 아닌 채널은 `revenue: not_monetized`이고 일주일 뒤에 다시 묻는다. 다시 연결할 때 `revenue`를 주지 않으면 수익 권한이 빠진다.


## 브라우저로 할 때

- 화면을 조작하기 전에 사용할 브라우저 도구의 안내를 읽는다. 호출이 끝나면 자기가 연 탭을 닫는 도구가 있으므로, 사용자에게 남길 검토 화면은 닫히지 않는 탭에서 연다.
- Google Cloud와 YouTube Studio는 그 채널의 계정으로 로그인된 브라우저 프로필에서 연다.
- 화면 주소(`./fishcut web-url`)의 토큰은 출력하지 않는다. 주소는 본인만 읽을 수 있는 파일(권한 0600)에 두고 브라우저 도구가 그 파일에서 읽게 한다.
