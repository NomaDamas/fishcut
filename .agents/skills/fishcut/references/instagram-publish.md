# Instagram에 올리기

화면의 게시 패널이나 CLI(`./fishcut publish`)로 최종 영상을 Instagram 프로 계정에 릴스로 올리는 순서다. 데몬은 이 컴퓨터에서 돌아 Instagram이 영상을 가져갈 공개 주소가 없다. 그래서 비즈니스용 Facebook 로그인으로 받은 페이지 토큰으로 영상을 Meta의 업로드 서버(`rupload.facebook.com`)에 직접 보낸다. Facebook 페이지에는 아무것도 게시하지 않는다. 페이지는 Instagram 계정에 닿는 열쇠다.

## 목차

- 승인과 계정 안전
- 1. 지금 상태 보기
- 2. Instagram 계정과 Facebook 페이지
- 내장 앱 클라이언트(기본, #1121)
- 3. Meta 앱 만들기(내 앱 클라이언트)
- 4. 앱 정보 넣기(내 앱 클라이언트)
- 5. 계정 연결
- 6. 올리기
- 첫 시험에서 확인할 것
- 지표 읽기 (#745)
- 다시 연결이 필요할 때

## 승인과 계정 안전

- 미검증 앱/API 업로드와 추천 노출은 `references/youtube-publish.md`의 "미검증 앱과 추천 노출 위험" 기준을 따른다. 개발 단계 앱이나 Trial Reels를 비공개 게시로 취급하지 않는다. Trial Reels도 비팔로워에게 노출된다([공식 게시 가이드](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing/)).
- 앱 준비, 계정 연결, 로그인 동의와 시크릿 입력은 사람이 한다. 에이전트는 상태 조회와 화면 안내를 맡으며 이 조작을 대신 실행하지 않는다. 기존 앱을 재사용하도록 지정했으면 새 앱을 만들지 않는다.
- 앱 시크릿과 로그인 완료 주소의 토큰은 대화, 로그, Git에 출력하지 않는다.
- 브라우저 안내는 `references/youtube-publish.md`의 서비스별 절차를 따르되, 비밀번호 입력, 2단계 인증, CAPTCHA와 권한 동의는 사람이 완료한다.
- 게시는 사용자가 업로드를 요청하면 에이전트가 영상 파일, 계정, 캡션을 확인해 끝까지 진행하고 결과를 보고한다. 화면에서는 게시 패널에서 검토를 연 뒤 보낸다. CLI에서는 `./fishcut publish review <채널>`가 반환한 영상 SHA-256, 계정과 캡션을 확인하고, 사용자의 업로드 요청이 있을 때만 그 해시로 `./fishcut publish upload <채널> --approve <해시>`를 실행해 전송한다. 일반 릴스와 트라이얼 릴스 모두 게시 기록(`publish records`)의 `privacy`는 `public`이다. 트라이얼 릴스는 먼저 비팔로워에게 보인다. Fishcut에서 시각을 예약하면 데몬이 그때 영상을 전송한다. 게시한 릴스를 지우려면 Instagram 앱에서 지운다.

## 1. 지금 상태 보기

`./fishcut publish status`는 Meta 앱(id가 어디서 왔는지와 비밀이 있는지)과 연결된 계정을 보여 준다. 비밀과 토큰은 출력하지 않는다. 앱과 계정이 다 있으면 6단계로 간다.

## 2. Instagram 계정과 Facebook 페이지

- 올릴 계정은 Instagram 프로 계정(비즈니스 또는 크리에이터)이어야 한다.
- 계정마다 Facebook 페이지가 하나 필요하다. 데몬은 페이지마다 그 페이지에 연결된 Instagram 계정 하나(`instagram_business_account`)를 본다. 계정 둘을 올리려면 페이지도 둘 있어야 한다.
- 로그인할 Facebook 사용자는 그 페이지에서 콘텐츠를 만들 수 있어야 한다(`MANAGE` 또는 `CREATE_CONTENT` 작업). 페이지 역할을 비즈니스 관리자(비즈니스 포트폴리오)에서 받았으면 권한 `ads_management`, `ads_read`가 더 필요하다. 그때는 3절 3번의 구성에 두 권한을 더한다.
- 페이지가 게시 인증(Page Publishing Authorization)을 요구하면 끝내기 전까지 게시되지 않는다. 필요한지 미리 알 방법이 없어 Meta는 먼저 끝내 두기를 권한다.
- 페이지가 2단계 인증을 요구하면 로그인할 Facebook 사용자도 2단계 인증을 켜 두어야 한다. 아니면 게시 요청이 실패한다.

## 내장 앱 클라이언트(기본, #1121)

Fishcut의 Meta 앱으로 연결하면 3, 4절이 필요 없다. 앱 시크릿은 Fishcut 인증 중계 서버(`apps/auth-relay`, 주소는 `packages/core/publishing/oauth.json`의 `authRelayUrl`)에만 있고, 그 서버는 코드를 토큰으로 바꿀 뿐 토큰과 개인정보를 저장하지 않는다. `./fishcut publish status`의 `instagram`이 `ready (Fishcut's built-in app client)`이면 5절의 연결에서 주소를 붙여 넣지 않는다: 동의하면 브라우저가 중계 서버를 거쳐 데몬(127.0.0.1)으로 돌아오고, 계정이 둘 이상이면 `publish complete <연결> --params '{"ig_user_id":"<id>"}'`(화면은 계정 단추)로 고른다. 직접 등록한 앱으로 연결하려면(고급 설정) 아래 3, 4절대로 하고, 내 앱 클라이언트가 있으면 새 연결은 그것을 쓴다. 중계 서버를 쓰지 않으려면 데몬 환경에 `FISHCUT_AUTH_RELAY_URL=off`.

## 3. Meta 앱 만들기(내 앱 클라이언트)

Meta for Developers(`developers.facebook.com`)에서 만든다.

1. 앱 유형은 **비즈니스**다. Instagram 제품은 비즈니스 앱에만 붙는다.
2. 사용 사례에서 Instagram API의 **Facebook 로그인으로 API 설정**을 고른다. 한 앱에 설정은 하나만 넣을 수 있다.
3. **비즈니스용 Facebook 로그인**에서 구성(configuration)을 만든다. 토큰 유형은 **사용자 액세스 토큰**이고, 권한은 `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`, `pages_show_list`와 지표용 `instagram_manage_insights`(#745), 댓글 조회와 관리용 `instagram_manage_comments`(#1771)다. 마지막 두 권한이 빠진 로그인도 게시는 되고, 인사이트와 댓글 조회, 관리에서 `scope_missing`이 발생할 수 있다(코드의 `oauth.json`에서 앞의 넷이 필수 `metaPermissions`이고 뒤의 둘은 선택 `metaOptionalPermissions`다. 인증 중계 서버는 필수 목록만 검사한다). 대시보드가 기본으로 넣는 `business_management`는 뺀다. 코드가 쓰지 않고, 남겨 두면 Facebook 로그인 동의 화면에 비즈니스 관리 권한이 따로 떠서 검수 요청 권한 5개와 어긋난다(2026-11-04 구성을 고쳐 확인했고 구성 ID는 그대로였다). Graph API 탐색기에서는 Permissions 모드가 `business_management`를 다시 넣으므로 Configurations를 골라 토큰을 만든다. 만든 구성의 번호가 **구성 ID**다.
4. 데몬의 연결은 비즈니스용 Facebook 로그인이 `https://www.facebook.com/connect/login_success.html`로 돌아온 주소를 사람이 붙여 넣는 방식이다(`packages/core/publishing/instagram.ts`). 이 주소로 돌아오는 로그인이 실제 앱 설정에서 거부된 기록이 있으니, 첫 연결에서 되는지 확인한다(아래 "첫 시험에서 확인할 것"). 앱 도메인에 `facebook.com`을 더하거나 같은 주소를 반복 등록하지 않는다.
5. 로그인할 Facebook 사용자를 앱 역할(관리자, 개발자, 테스터)에 넣는다. 앱 역할이 있는 사용자가 자기 계정에 올리는 데는 앱 검수와 비즈니스 인증이 필요 없다(Standard Access).
6. 앱 설정의 기본 설정에서 **앱 ID**와 **앱 시크릿 코드**를 확인한다.

## 4. 앱 정보 넣기(내 앱 클라이언트)

`./fishcut publish app set instagram --params '{"appId":"<앱 ID>","configId":"<구성 ID>"}'`로 id를 넣는다(데몬 데이터 폴더의 `publishing/apps.json`). 앱 시크릿 코드는 사람이 키체인에 키 이름 `FISHCUT_INSTAGRAM_APP_SECRET`으로 넣는다(`security add-generic-password -U -s fishcut -a FISHCUT_INSTAGRAM_APP_SECRET -w`). 환경변수 `FISHCUT_INSTAGRAM_APP_ID`, `FISHCUT_INSTAGRAM_CONFIG_ID`가 있으면 파일보다 먼저 쓴다. 앱을 바꾼 뒤에는 계정을 다시 연결한다.

## 5. 계정 연결

1. `./fishcut publish connect instagram --wait`(화면은 게시 패널의 채널 연결)를 부르면 데몬이 기본 브라우저에 비즈니스용 Facebook 로그인을 연다. 3절 3번의 구성으로 로그인하고, 올릴 계정이 연결된 페이지와 Instagram 계정에 대한 권한을 허용한다.
2. 내 앱 클라이언트일 때만: 로그인이 끝난 페이지의 주소 전체를 복사해 `./fishcut publish complete <연결> --redirect "<주소>"`(화면은 붙여 넣기 칸)로 넣는다. 그 연결의 로그인 state가 든 주소만 받고, 다른 주소나 토큰만 붙여 넣으면 `not_this_sign_in`으로 거절한다. 주소에는 토큰이 있으니 채팅, 로그, 문서에 붙여 넣지 않는다.
3. 데몬이 토큰의 앱과 권한을 확인하고 장기 토큰으로 바꾼 뒤 페이지와 Instagram 계정을 찾는다. 계정이 둘 이상이면 연결이 `choose` 상태가 되고, 고른 계정으로 `--params '{"ig_user_id":"<id>"}'`를 더해 다시 완료한다.
4. `./fishcut publish channels`에 계정 이름과 ID가 나오면 연결된 것이다. 계정 연결과 영상 게시 승인은 별개다. 기본 연결은 페이지 토큰만 키체인에 저장한다.
5. 음원 검색을 쓰려면 계정 연결 때 `./fishcut publish connect instagram --params '{"audio":true}' --wait`를 쓴다. 음원이나 해시태그 검색을 선택할 때만 키체인에 Facebook 사용자 토큰을 함께 저장한다. 음원 검색에는 게시에 쓰는 `instagram_basic`, `instagram_content_publish` 권한이 필요하다. 기존 연결에서 `needs_reconnect`가 뜨면 음원 검색에 동의한 뒤 위 명령으로 다시 연결한다.

공개 릴스의 해시태그 검색은 `./fishcut publish connect instagram --params '{"hashtags":true}' --wait`로 연결한다. 두 검색을 모두 쓰려면 `{"audio":true,"hashtags":true}`를 한 번에 준다. 해시태그 검색은 Meta 앱 검수에서 `Instagram Public Content Access`와 `instagram_basic`을 승인받아야 한다. 채널 연결만으로 앱 검수 상태를 알 수 없다. [탐색 안내](../../../../packages/core/discovery/README.md)의 한도와 수집 범위를 따른다.

## 6. 올리기

1. 최종 영상 확인은 YouTube와 같다(`references/youtube-publish.md`의 5절 1번).
2. 캡션은 프로젝트의 게시 글(`./fishcut publish copy`)의 제목 한 줄, 빈 줄, 설명이다. 태그는 YouTube 검색어라 Instagram에 붙지 않고, 해시태그는 설명에 있어야 캡션에 들어간다. 문구 기준은 `references/upload-copy.md`다. 캡션은 2,200자, 해시태그 30개, @멘션 20개까지다. Instagram에서만 다르게 말하려면 게시 글의 Instagram 덮어쓰기를 쓴다. 검토 줄 `caption:`은 캡션의 줄바꿈마다 들여쓴 한 줄로 보이고(앞 200자까지), 줄바꿈은 보내는 그대로다.
3. AI 생성 표시는 검토 params `ai_generated`다. 켜면 릴스 컨테이너 생성 요청에 `is_ai_generated=true`를 보내고, 끄면 그 필드를 보내지 않는다. 검토 줄 `ai generated: yes`나 `ai generated: no`에 그 값이 보인다. 3D 렌더(Blender, Unity, CozyClay, Manim)를 표시할지는 Meta의 AI 콘텐츠 정의를 확인한 뒤 사람이 정한다.
4. 파일은 300MB까지 받는다. `moov`가 파일 앞에 있는 MP4(`-movflags +faststart`)여야 Meta가 받는다. 프로젝트 밖의 파일을 `publish review --file <경로>`로 주면 CLI가 해당 프로젝트 결과물의 `publish/`에 복사하고, 필요한 경우 고정 ffmpeg로 `moov`를 앞으로 옮긴다. 원본은 바꾸지 않는다.
5. `./fishcut publish review <채널>`로 검토하고, 사용자의 업로드 요청이 있을 때만 `./fishcut publish upload <채널> --approve <해시>`로 보낸다. 검토에 준 `--file`과 `--params`를 업로드에도 똑같이 준다([게시 행](WORKFLOW.md)). 사용자가 시각을 정해 주면 같은 승인 해시에 `--at <시각>`을 붙여 데몬에 맡긴다(게시 예약, `./fishcut publish schedule list`). 이 서비스는 예약 게시를 받지 않으므로 데몬이 그 시각에 보내고, 30분 넘게 늦거나 파일과 글이 바뀌었으면 보내지 않는다.
    - 예약은 그 시각에 데몬이 보내므로 항상 켜 둔 컴퓨터의 데몬에 건다. 예약과 기록은 그 데몬의 `publish schedule list`와 `publish records`가 정본이고, 다른 컴퓨터의 목록에는 나오지 않는다.
    - 프로젝트가 다른 컴퓨터에 있으면 그 컴퓨터에서 먼저 `./fishcut show`로 문서가 열리는지 본다. `document_invalid`에 `newer than this build`가 나오면 그 빌드는 이 문서를 열 수 없다. 빌드를 올리는 일은 사용자 승인이 따로 필요하다.
    - 열 수 없으면 그 컴퓨터에서 `./fishcut create <폴더> --name <이름>`으로 빈 프로젝트를 만들고, 최종 MP4만 복사해 SHA-256이 같은지 대조한 뒤 그 프로젝트에서 `publish review`와 `publish upload --at`을 같은 `--file`, `--params`로 부른다.
    - 빈 프로젝트에는 단계 기록이 없어 `stage check --for publish.upload`가 `visual_check`, `draft_approval`로 막는다. 그 기록은 원래 컴퓨터의 프로젝트에 있다. 막힌 이유를 사용자에게 보여 주고 답을 받은 뒤에만 `--at`을 걸고, 막힌 채로 실행했다고 보고한다. `stages.json`을 복사하거나 고쳐 통과시키지 않는다.
6. 데몬은 컨테이너를 만들고 영상을 통째로 보낸 뒤, 처리가 끝나면(`FINISHED`) 게시하고 릴스 주소를 기록에 남긴다. 게시 요청이 거절되거나 답이 끊기면 컨테이너 상태로 게시 여부를 다시 보고, 그래도 모르면 `uncertain`으로 남기고 다시 보내지 않는다. 번호로 거절됐고 컨테이너가 아직 게시 전(`FINISHED`)이면 "게시되지 않았을 가능성이 크다"고 말하지만 이것도 `uncertain`이다. 어느 경우든 Instagram 앱에서 확인하기 전에는 다시 보내지 않는다. `failed`(게시되지 않음)는 종료 코드 1, `uncertain`(게시 여부를 모름)은 종료 코드 4이고 마지막 줄은 `done 100%`가 아니라 그 결과다. 여러 채널에 이어 보내는 스크립트는 4에서 멈춘다.
7. 고정 댓글은 직접 달고 고정한다. 영상 업로드가 댓글을 자동으로 달지는 않는다.

### 릴스 설정

`publish review`와 `publish upload`의 `--params`에 같은 값을 넣는다. 설정을 바꾸면 다시 검토한다.

| 설정 | 입력과 결과 |
|---|---|
| 트라이얼 릴스 | `{"trial_params":{"graduation_strategy":"MANUAL"}}`이면 비팔로워에게 먼저 공개하고 Instagram 앱에서 직접 전체 공개로 전환한다. `SS_PERFORMANCE`를 고르면 성과에 따라 Instagram이 전체 공개로 전환할 수 있다. `trial_params`를 빼면 일반 릴스로 게시한다. 어느 계정이든 사용자가 따로 말하지 않으면 트라이얼 릴스(`MANUAL`)로 올리고, 일반 업로드는 사용자가 명시할 때만 한다(2026-12-16, 2026-12-21 결정). 무엇을 트라이얼로 올릴지는 [아래 절](#트라이얼-릴스로-올릴-것-고르기)을 따른다. 계정에 따라 Meta가 `trial_params`가 든 컨테이너 생성을 코드 10, 하위 코드 2207081(Meta 오류 문서에 없는 번호)로 거절한다. 아무것도 보내기 전이라 `upload_not_started`로 끝난다. 같은 앱의 다른 계정에서는 같은 요청이 통하고 `ai_generated`는 그 계정에서도 통해서, 그 계정이 API 트라이얼을 받지 않는 것으로 본다. 이 번호로 거절된 계정에서 닷새 뒤 같은 설정이 통한 적이 있다(2026-12-21). 한 번의 거절을 그 계정의 영구한 불가로 적지 않고, 보낸 결과로 판단한다. 이때는 사람에게 알리고, `trial_params`를 뺀 일반 릴스로 다시 검토하거나 Instagram 앱에서 직접 트라이얼로 올릴지 고르게 한다. |
| 커버 | `cover_url`에 Instagram이 읽을 수 있는 공개 HTTPS 이미지 주소(인증 정보, 쿼리, 조각 식별자 제외)를 넣거나 `thumb_offset`에 영상 안의 시각을 정수 밀리초로 넣는다. 둘 중 하나만 쓴다. |
| 공동 작업자 | `collaborators`에 `@`를 뺀 사용자 이름을 최대 3개까지 배열로 넣는다. |
| 피드 공유 | `share_to_feed`에 `true` 또는 `false`를 넣는다. |
| 음원 | `{"audio_configuration":{"audio_id":"12345","audio_volume":30,"video_volume":100}}`처럼 검색 결과의 음원 ID, 음원 음량, 원본 음량을 넣는다. 각 음량은 1~100 사이의 정수이고 생략하면 100이다. Instagram이 게시할 때 믹스하므로 Fishcut 미리듣기에는 반영되지 않는다. |

`./fishcut publish manage get <채널> --params '{"action":"audio_search","audio_type":"music","search_query":"jazz"}'`로 음악을 찾는다. 릴스 원본 오디오는 `audio_type`에 `original_sound`를 넣는다. 검색어를 빼면 인기 음원이 나온다. Instagram이 외부 앱에 사용을 허용한 음원만 받을 수 있다.

올릴 계정의 음원 목록이 저작권 무료 음원만 보여 주면 음원 후보는 그 목록 안에서 고른다. 음원을 추천하기 전에 그 계정의 목록 범위를 확인한다(위 `audio_search`의 결과가 앱의 음원 목록과 같은 범위인지는 확인하지 못했다). 목록에 없는 상용곡은 검색되지 않을 수 있고, 게시한 뒤 음소거될 수 있다.

### 트라이얼 릴스로 올릴 것 고르기

트라이얼 릴스는 **구조가 다른 영상**의 반응을 비교할 때 쓴다. 문구만 바꾼 같은 영상을 여러 편 올려 비교하지 않는다. 조사일은 2026-12-16이고 근거 등급은 [숏폼 조사 요약](short-form-planning-hook-cta-subtitles.md)의 등급을 쓴다.

| 바꾼 것 | 트라이얼 릴스 여러 편으로 비교 |
|---|---|
| 도입부 장면, 컷 구성, 다른 테이크, 전개 순서, 길이와 리듬을 함께 바꾼 영상 | 한다 |
| 글자, 캡션, 배경 음악만 바꾼 같은 영상 | 하지 않는다. 올리기 전에 문구 하나를 고른다 |
| 이미 올린 릴스와 같은 영상 | 하지 않는다 |

- **반복 콘텐츠.** Instagram 도움말은 이미 공유한 콘텐츠로 감지되면 트라이얼 릴스의 도달이 제한될 수 있으니 새 릴스를 만들라고 안내한다(공식. [도움말](https://help.instagram.com/1013292530224018) 원문은 조사 때 열리지 않아 [인용한 글](https://crownmediacreative.com/instagram-trials-growth-tool/)로 확인했다). 같은 글은 Instagram 책임자가 하루에 여러 편은 괜찮지만 똑같은 릴스를 여러 번 트라이얼로 올리지 말라고 했다고 전한다.
- **얼마나 달라야 하는지는 공개되지 않았다.** 캡션이나 음악만 바꾸는 것으로는 부족하고 컷이나 도입부가 달라야 한다는 것은 [업체의 조언](https://metrik.social/blog/instagram-trial-reels)이다(업체). 위 표는 이 조언과 도움말을 합친 추론이다.
- **하루 개수.** Instagram은 트라이얼 릴스의 하루 한도를 공개하지 않았다. 약 20편이라는 숫자는 크리에이터 보고이고, [5편에서 25편까지 보고가 갈린다](https://trialreel.com/remix/trial-reels-limit-per-day)(관행). 한도를 되풀이해 넘기면 최대 30일 막혔다는 보고도 있다. 이 숫자를 한도로 단정해 말하지 않는다.
- **API 게시 한도는 다른 값이다.** [Meta 문서](https://developers.facebook.com/docs/instagram-platform/content-publishing/)는 24시간에 API 게시물 100편이라고 적고, 같은 문서의 캐러셀 절은 50편이라고 적는다(공식). 트라이얼 릴스만의 숫자나 오류 번호는 [오류 코드 문서](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/error-codes/)에 없다.
- **간격.** 같은 콘텐츠를 짧은 간격으로 올리면 스팸으로 막힐 수 있다는 [업체 안내](https://help.metricool.com/instagram-posting-errors-troubleshooting-fkhpc)가 있다(업체). 여러 편을 한꺼번에 보내지 않고, 한 편의 기록이 `complete`인 것을 확인한 뒤 다음 편을 보낸다. `failed`나 `uncertain`이 나오면 거기서 멈춘다.
- 사용자가 문구만 바꾼 여러 편을 트라이얼 릴스로 올려 달라고 하면 이 내용을 먼저 알리고, 문구 하나를 고르거나 구조가 다른 판을 만드는 안을 함께 낸다. 올릴지는 사용자가 정한다.

## 첫 시험에서 확인할 것

조사로 확인하지 못한 것이 있다. 첫 게시는 사용자와 함께 한 편으로 하고 아래를 본다.

- `login_success.html`로 돌아오는 비즈니스용 Facebook 로그인이 이 앱 설정에서 되는지, 연결 뒤 `publish channels`의 계정 ID가 고른 계정과 같은지 확인한다. 이 확인은 실제 업로드/공개/추천 노출 검증이 아니다.
- 앱 역할 사용자만으로 비즈니스용 Facebook 로그인이 되는지. 앱을 라이브로 바꿔야 한다는 보고가 있다.
- 페이지 토큰으로 컨테이너 만들기, 업로드, 게시가 되는지. Meta 문서는 콘텐츠 게시 가이드의 표에서 페이지 토큰을, 참조 문서와 예제에서 사용자 토큰을 쓴다. 데몬은 릴스를 올리는 모든 단계에서 페이지 토큰을 사용한다. 음원 검색과 해시태그 검색에는 사용자 토큰을 쓴다.
- 게시한 릴스가 로그아웃한 브라우저나 다른 계정에서 보이는지. 개발 단계 앱의 게시물이 공개되지 않는다는 보고가 있다.
- 처리 실패(`ProcessingFailedError`)가 나면 소리와 화면의 길이 차이부터 본다. 1초 넘게 다르면 Meta가 받지 않는다는 보고가 있다.
- 컨테이너를 만드는 첫 요청을 Meta가 거절하면(아무것도 보내기 전이라 `failed`이고 같은 렌더를 다시 보낼 수 있다) 오류에 Meta의 번호가 남는다. `upload_not_started`는 `(Meta code N, subcode M)`을 문구에 넣는다. 코드 25와 하위 코드 2207050은 `account_restricted`다: Meta 문서가 말하는 "계정이 비활성, 체크포인트, 제한 상태"이고, 사람이 Instagram 앱에서 로그인해 요구하는 조치를 마쳐야 풀린다. 다시 시도해도 풀리지 않는다. Meta가 준 문장은 우리 설명과 섞지 않고 "서비스의 말"(CLI는 `it said`)로 따로 보이며 토큰은 가린다.
- 모든 실패는 실패한 단계, 이유, 게시 여부(예/아니요/모름), 다시 보내도 되는지와 Meta의 번호(HTTP 상태, 코드, 하위 코드, `fbtrace_id`)를 말한다(#2223). CLI는 `./fishcut publish records`와 `--json`의 `failure`, 화면은 게시 패널에서 보인다. `unmapped`는 Meta가 번호로 거절했지만 공식 문서에서 뜻을 찾지 못했다는 말이다. 뜻을 추측하지 않고 번호로 [Meta의 오류 코드 표](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes)를 다시 찾는다.
- 트라이얼 릴스 한도에 대해 알려진 것은 [위 절](#트라이얼-릴스로-올릴-것-고르기)에 있다. 코드 10, 하위 코드 2207081은 실제로 받은 번호지만 Meta 문서에 없어 `unmapped`로 나온다. 트라이얼 릴스를 여러 편 보낼 때는 한 편의 결과를 보고 다음 편을 보낸다.

## 지표 읽기 (#745)

`./fishcut publish metrics`가 저장된 페이지 토큰으로 게시한 릴스의 수치를 읽어 업로드 기록 옆에 관측으로 쌓는다. 좋아요와 댓글 수는 `instagram_basic`으로 오고, 조회수(`views`), 도달, 저장, 공유, 평균 시청 시간(`ig_reels_avg_watch_time`), 총 시청 시간은 미디어 인사이트라 `instagram_manage_insights`가 필요하다. 인사이트는 최대 48시간 늦고 2년까지만 남는다.

- 권한 없이 연결한 계정은 인사이트가 `scope_missing`으로 빠진다. 3절 3번의 구성에 권한을 더하고 5절대로 새 토큰으로 다시 연결한다. 그 전까지 게시와 좋아요, 댓글 수는 그대로 된다.
- 레퍼런스 탐색의 팔로우 계정(#1650)이 Instagram 계정을 읽는 Graph API 비즈니스 디스커버리도 같은 `instagram_manage_insights`(와 `instagram_basic`, `pages_read_engagement`)를 요구한다(Meta 문서 `ig-user/business_discovery`). 이 권한이 없는 연결은 새로 고침이 `scope_missing`("다시 연결")으로 거절된다. 코드는 연결 검사의 필수 권한을 바꾸지 않았다. 프로페셔널(비즈니스, 크리에이터) 계정만 읽히고, 호출은 사람이 그 계정의 새로 고침을 누를 때 한 번뿐이다.

### 댓글 글 (#1771)

채널 분석 동기화가 댓글이 달린 최근 게시물(한 번에 최대 10개, 게시물마다 첫 답의 최대 50개)의 댓글 글, 시각, 좋아요 수, 가려졌는지를 `GET /{media}/comments`로 읽어 하루에 한 번쯤(사람이 동기화를 누르면 그때도) 채널별 분석 파일(`<게시 폴더>/channel-insights/<채널 id>.json`)에 둔다. 쓴 사람의 이름은 묻지도 두지도 않는다. 다른 사람이 쓴 글이므로 지표 화면, 채널 분석, 동기화 답, 로그, AI 공급자에는 넣지 않고, 저장한 댓글은 `publish sync insights <채널>`에서 확인한다. 읽은 지 30일이 지나면 지우고 연결을 해제하면 바로 지운다. 이 권한 없이 연결한 계정은 동기화가 `comments: scope_missing`을 보이므로 3절 3번의 구성에 `instagram_manage_comments`를 더하고 5절대로 다시 연결한다. Fishcut 내장 앱의 구성에는 이미 들어 있다(2026-11-25 콘솔을 본 사람이 확인했다. 구성 상태는 테스트 준비 완료이고 앱 검수는 아직 내지 않았다). 내 앱의 구성은 Meta 대시보드의 설정이라 코드가 바꾸지 못한다. 개발 모드의 앱이 검수 없이 자기 계정의 댓글을 읽을 수 있는지는 Meta 문서가 분명하지 않아 확인하지 못했다. 사람이 처음 읽을 때 확인한다.

### 댓글 관리

연결한 채널이 소유한 게시물에서 `instagram_manage_comments` 권한으로 댓글을 관리한다. 게시 승인과 댓글 변경 승인은 별개다.

1. `./fishcut publish manage get <채널> --params '{"action":"comments_list","media_id":"12345"}'`로 게시물의 댓글을 최대 50개까지 읽고 대상 ID를 확인한다.
2. `./fishcut publish manage review <채널> --params '{"action":"reply","media_id":"12345","comment_id":"67890","message":"감사합니다."}'`로 검토한다. 답글은 2,200자까지다. 숨기기(`hide`), 다시 보이기(`unhide`), 영구 삭제(`delete`)는 `message`를 뺀다. 삭제는 첫 페이지에 해당 댓글이 있고 댓글이 50개 미만이며 다음 페이지가 없을 때만 진행한다.
3. 채널, 게시물, 댓글과 변경 내용을 확인하고 승인한 뒤 `./fishcut publish manage apply <채널> --params '<검토와 같은 JSON>' --approve <해시>`를 실행한다. 해시는 10분 동안 한 번만 쓸 수 있다. 데몬이 변경한 결과를 다시 읽어 확인한다. `action_uncertain`이면 재시도하지 않고 Instagram에서 확인한다.

## 다시 연결이 필요할 때

- 연결 만료나 해제(오류 190), 비밀번호 변경, 앱 권한 해제 뒤에는 `publish connect instagram`으로 다시 연결한다.
- `./fishcut publish disconnect <채널>`은 이 컴퓨터의 연결만 지운다(그 채널의 게시 기록, 관측, 채널 분석은 지우지 않고 같은 Instagram 계정에 묶어 30일 보존하며 같은 계정을 다시 연결하면 이어 붙는다, #1769). 음원이나 해시태그 검색을 켠 경우에도 Meta 쪽 권한은 유지되므로, 앱을 완전히 빼려면 Facebook 설정에서 직접 제거한다(설정 및 개인정보 > 설정 > 비즈니스 통합). 같은 Instagram 계정을 다른 채널도 연결하고 있으면 Facebook 설정에서 앱을 지우지 않는다. 그 채널도 끊긴다(#941).
- Meta는 사용자가 앱을 마지막으로 쓴 지 90일이 지나면 데이터 접근을 만료한다. 만료되지 않는 권한 목록에 Instagram 권한이 없으니, 오래 쓰지 않았다가 게시가 막히면 다시 연결한다.
