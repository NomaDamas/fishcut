# 레퍼런스 탐색

프로젝트를 열기 전에 공개 영상 후보를 찾고 저장한다. `DiscoveryCandidate`는 링크와 관측 근거이며 영상 파일이나 영상 문서의 에셋이 아니다. 화면과 CLI는 서버의 같은 탐색 API를 쓴다. 공급자 모델 목록을 읽는 `providers/discovery-types.ts`와 별개다.

## 계약

`index.ts`가 후보, 검색, 공급자와 URL 정규화의 정본이다. YouTube 영상/Shorts, Instagram reel, TikTok video의 공개 URL만 받는다. reel은 사람이 복사해 오는 `/<계정>/reel/<코드>/` 모양도 같은 영상이다. 사진일 수 있는 `/p/`, `/tv/`와 공유 링크는 받지 않는다. 입력과 정규화한 주소는 각각 2,000자까지 받는다. 정규화한 주소로 다시 가져와도 같은 후보를 찾는다. 플랫폼과 원본 id로 중복을 합친다. 리다이렉트 단축 링크, 다른 호스트, 인증 정보, 포트는 받지 않고 URL을 따라가지 않는다.

지표는 실제 관측값 또는 `null`이다. 0은 관측한 0이며 미확인이 아니다. `metrics.observed_at`은 지표를 읽은 시각, `evidence`는 출처와 한계다. `interpretation`은 에이전트 해석, `user_notes`는 사람의 판단이다. 다시 검색해도 두 글과 저장 여부를 보존한다. 화면의 「내 메모」는 `user_notes`이고 휴대폰의 후보 시트와 영상 분석의 출처 아래(#2859)가 같은 칸을 읽고 쓰며, 이 Mac의 창의 보관함은 읽어 보인다. 영상 분석에서 아직 후보가 아닌 링크에 메모를 저장하면 `import` 뒤 `save`해 저장한 후보가 된다. API 공급자가 이미 있는 후보를 다시 찾으면 그 API 관측이 `metrics`/`evidence`가 되고, 다른 출처(에이전트 가져오기, 사람의 조사)가 준 지표, 아웃라이어 배수, 비교 표본, 근거는 덮어쓰지 않고 통째로 `external`(외부 관측)로 옮긴다. API 지표가 있는 후보에 나중에 가져온 관측도 `external`로 가고, 외부 관측은 하나(가장 새로 가져온 것)만 둔다. 다른 출처가 준 제목, 채널, 길이, 게시일, 썸네일도 검색 결과에서 API 값을 대신하지 않고 `external.details`에 둔다. 검색 결과 카드는 API 값만 보이고, 외부 관측의 숫자는 카드의 다른 줄에, 설명 칸은 상세에만 출처를 붙여 보인다(정책 III.C.5, III.E.4.h). API가 아닌 공급자끼리는 다른 출처의 관측과 설명 칸을 그대로 둔다. 외부 지표를 가져올 때는 출처와 확인 시각을 요구하고 Fishcut이 검증하지 않았다는 한계를 남긴다. 아웃라이어 배수는 외부 관측에서만 선택적으로 받으며 조회수/중앙값, 실제 표본 수, 관측 시각, 정의가 필요하다. 값은 조회수/중앙값과 1% 이내로 같아야 한다. 배수만으로 바이럴을 판정하지 않는다.

`DiscoveryRegistry.register()`로 `DiscoveryProvider` 구현을 더한다. 공급자는 프로젝트를 읽거나 수정하지 않고 취소 신호를 받는다. 키가 필요한 공급자는 `keyName`(`providers/api-keys.json`의 이름)을, 하루 한도를 지킬 공급자는 `minIntervalMs`(데몬 전체에서 두 검색 사이의 최소 간격)를 둔다. 다시 시도할 시각이 있는 거절은 `DiscoveryProviderError`의 `retry_at`으로 알리고, 데몬은 그때까지 그 공급자의 모든 검색을 거절한다. 저장한 후보의 데이터를 다시 읽는 `refresh(sourceIds)`는 선택이다. 검색은 후보 배열 또는 `{candidates, warnings}`를 돌려준다. 후자는 일부 결과를 받은 뒤 접근이 막힌 경우처럼 부분 성공을 명시한다. 데몬 확장은 절대 경로를 `FISHCUT_DISCOVERY_MODULES`에 콜론으로 나열한 모듈의 `registerDiscovery(registry)` 함수다. 이 경로는 로컬 실행 코드를 신뢰하는 운영자 설정이며 HTTP로 변경할 수 없다. 기존 기본 공급자를 바꾸지 않고 새 id를 등록한다.

## 기본 공급자

`youtube.ts`의 `youtube-data-api`는 사용자 자신의 키(`YOUTUBE_DATA_API_KEY`, 설정 > API 키)로 공식 YouTube Data API v3를 부른다(`docs/decisions/2026-11.md` 2026-11-15). 검색 한 번은 `search.list`(`type=video`, `videoDuration=short`(4분 미만), 기간을 고르면 `publishedAfter`) 한 번과 그 결과 id를 묶은 `videos.list`(`snippet,statistics,contentDetails`, 50개마다 1 단위) 한 번이다. 기본 일일 한도는 `search.list` 100회다. `videos.list`는 기타 요청의 일일 10,000 단위에서 차감한다. 키는 요청의 `key` 매개변수에만 들어가고 오류, 결과, 로그에는 키도 요청 주소도 남지 않는다. 리다이렉트는 따라가지 않는다.

- 거절: `quotaExceeded`/`dailyLimitExceeded`는 태평양 시간 자정(한도가 다시 차는 때)까지, 429와 `rateLimitExceeded`는 `Retry-After`(없으면 60초)까지 데몬 전체 대기다. 400/401/403은 키 거절(`accessNotConfigured`는 그 키의 Google Cloud 프로젝트에서 API를 켜지 않은 것)이고 대기를 만들지 않는다. 두 검색 사이는 최소 5초다.
- 결과: 링크는 `watch?v=` 형태이고 API가 Shorts 여부를 알려주지 않으므로 `short_form`은 `unknown`이다. 조회수, 좋아요, 댓글은 API가 준 숫자 그대로이고 숨긴 값은 `null`이다. 아웃라이어 배수는 계산하지 않는다(정책 III.E.4.h: API 데이터로 파생 지표를 만들지 않는다). `videos.list`가 실패하면 `search.list` 결과만 지표 없이 돌려주고 `warnings`에 이유를 남긴다.
- 키가 없으면 화면 검색은 꺼지고 키 설정으로 가는 링크만 보인다. 외부 후보 가져오기(`discover import`)는 키 없이 된다. 유료 API는 쓰지 않는다.
- yt-dlp는 탐색에 쓰지 않는다. 쓰는 곳은 둘이다: 사람이 고른 링크 하나를 내려받는 `reference.download`(#904)와, TikTok과 Instagram 카드의 그림 주소 하나를 읽는 데몬의 썸네일 받기(#2229, 아래 「후보 썸네일」)다. 썸네일 받기는 영상을 받지 않는다.
- TikTok Research API는 접근 권한과 승인을 확인하기 전에 부르지 않는다(#1215). 지금 코드에는 이 API를 부르는 곳이 없다.

### Instagram 해시태그

`./fishcut discover search 여행 --platform instagram`은 해시태그 한 개로 인기 게시물 첫 페이지(최대 50개)에서 릴스 링크가 있는 영상을 찾는다. 릴스 후보가 없을 때만 같은 태그의 최신 게시물 첫 페이지(최대 50개)를 한 번 읽는다. `--period`와 `--limit`은 후보를 찾은 뒤에 적용한다. 인기 릴스가 모두 지정한 기간 밖이어도 최신 게시물을 추가로 읽지 않는다. 앞에 `#`을 붙일 때는 셸에서 `'#여행'`처럼 따옴표로 감싼다. 이모지와 공백은 받지 않는다.

- `instagram-hashtag.ts`는 `instagram-hashtag` 공급자다. [게시 연결](../../../.agents/skills/fishcut/references/instagram-publish.md)에서 해시태그 검색을 선택한 첫 계정의 Facebook 사용자 토큰으로 읽는다. Meta 앱 검수에서 `Instagram Public Content Access` 기능과 `instagram_basic` 권한 승인이 필요하다. 권한이나 한도 문제가 생기면 다른 계정으로 넘기지 않는다.
- 계정당 최근 7일 동안 서로 다른 태그 30개까지다. 매번 `recently_searched_hashtags`로 사용량을 먼저 확인한다. 이미 읽은 태그는 그 ID를 쓰고 새 태그는 한도가 남았을 때만 `ig_hashtag_search`로 ID를 찾는다. `top_media`를 정상적으로 읽었으나 릴스 후보가 없으면 같은 ID로 `recent_media`를 한 번 읽는다. 요청이 거절되거나 응답이 잘못되면 멈춘다. 출처(`evidence.source`)는 인기 게시물이 `instagram-hashtag`, 최신 게시물이 `instagram-hashtag:recent_media`다. 같은 태그를 다시 읽어도 7일의 시작 시각은 그대로다. 결과 보기, 저장 목록 열기와 데몬 타이머는 이 API를 부르지 않는다.
- 캡션 첫 줄, 게시일, 좋아요 수와 댓글 수를 저장한다. 작성자, 조회수와 숨긴 수치는 확인할 수 없어 `null`이다. 원본 영상은 받지 않고, 카드의 그림은 이 API가 아니라 데몬이 yt-dlp로 따로 받는다(아래 「후보 썸네일」). 기존 팔로우 계정에서 받은 같은 릴스는 조회수와 계정 정보가 더 있어 그 관측을 유지한다. 30일이 지났거나 Instagram 연결이 모두 끊기면 API가 채운 값을 지우고 링크, 메모와 저장 여부는 남긴다.

### TikTok 인기 영상

검색 플랫폼에서 **TikTok 인기 영상**을 고르거나 `./fishcut discover search '#여행' --platform tiktok --period week --params '{"country_code":"KR"}'`를 쓴다. 특정 계정의 게시물을 구독하는 기능은 제공하지 않는다.

1. `./fishcut publish tiktok-business connect discovery --wait`로 브라우저에서 동의한다. `./fishcut publish tiktok-business choose <연결 ID> <광고주 ID>`로 5분 안에 승인된 광고주 중 하나를 직접 고른다. 한 개만 있어도 선택해야 연결이 끝난다. 선택한 광고주와 탐색용 토큰은 이 작업 공간의 키체인에 보관한다. 광고주를 바꾸려면 `./fishcut publish tiktok-business disconnect discovery`로 먼저 해제한다. [인증과 해제 절차](../publishing/README.md#tiktok-business-분석-선택)는 게시 연결과 분리된다.
    - 탐색 연결이 없는 경우에만 수동 설정을 사용한다. 광고주가 허용한 액세스 토큰을 **설정 > API 키 > TikTok Discovery**(`TIKTOK_DISCOVERY_API_KEY`)에 등록하고 해당 광고주의 숫자 ID를 데몬의 환경변수 `FISHCUT_TIKTOK_ADVERTISER_ID`에 지정한다. 로그인, 게시, 계정 분석에 사용하는 토큰을 대신 쓰지 않는다. 설정 표시만으로 권한, 이용 조건이나 비용을 판단할 수 없다.
2. 국가 코드는 두 글자이며 기본값은 `US`다. `week`(기본, 최근 7일)와 `month`(최근 30일)는 해당 국가에서 인기를 얻은 기간이다. 영상의 게시일은 알 수 없다.
3. 검색 한 번에 인기 태그 목록을 한 번 읽는다(최대 200개). 이름이 일치하고 주요 국가에 해당 국가가 포함된 태그를 고른다. `'*'`로 검색하면 조건에 맞는 앞쪽 태그 10개까지 고른다. 일치하는 태그가 없으면 여기서 끝난다. 있으면 선택한 태그의 영상 링크를 한 번에 요청한다. 태그마다 최대 20편 중 영상 ID가 일치하는 공개 링크만 남기고 여러 태그의 결과를 번갈아 보여 준다. 단축 링크는 따라가지 않는다.
4. 영상을 내려받거나 임베드 주소를 열지 않는다. 새 후보에는 정규화한 영상 링크와 출처, 확인 시각을 남기며 영상별 조회수, 좋아요 등은 `null`이다. 태그 전체의 수치를 영상 지표로 쓰지 않는다. 같은 후보에 직접 넣은 정보와 메모는 지키고, 목록을 열거나 저장해도 TikTok에 다시 요청하지 않는다.

## 대본 스타일과 받은 자리 (#1655)

저장한 후보에는 두 가지 연결을 더 남긴다. 둘 다 이 기기의 데몬 데이터(`reference-discovery.json`, 버전은 그대로 1이고 선택 칸이다)에만 있고, 저장소의 템플릿 JSON에는 남의 영상 링크나 지표를 두지 않는다.

- `styles`(단어장 「스타일 붙임」): 후보에 붙인 대본 스타일 id 목록이다. 저장한 후보에만 붙일 수 있고(`409 not_saved`), 스타일 id는 `packages/core/templates`의 대본 스타일이어야 한다(`400 unknown_style`). 저장을 풀면(`unsave`) 붙임도 풀린다. 사라진 영상의 링크를 지울 때(`#forget`)와 재검색 병합(`#merge`)에서도 남는다.
- `downloads`(단어장 「받은 자리」): 그 후보의 영상을 내려받아 둔 레퍼런스 에셋의 위치(`project_dir`, `asset_id`, `linked_at`)이고 후보마다 최근 10개까지다. 후보와 레퍼런스는 정본 URL로 잇는다: `discoveryIdOfUrl`이 링크를 `<플랫폼>:<영상 id>`로 줄여(`normalizeDiscoveryUrl`과 같은 규칙, 철자가 달라도 같은 영상이면 같은 id, 후보가 될 수 없는 링크는 undefined) 후보 id와 견준다. 짧은 공유 링크(`vm.tiktok.com`, `tiktok.com/t/`, `instagram.com/share/`)는 경로가 공유 한 번을 가리켜 `normalizeDiscoveryUrl`이 거절하고, 다른 링크를 남기는 코드는 `isShareLink`로 먼저 걸러야 한다. 영상 페이지를 읽는 호스트 목록은 `discoveryPlatformOfHost` 한 곳이다. 기록하는 길은 둘이다. 작업 `reference.download`가 끝나면 데몬이 자동으로 남기고(후보가 없으면 아무것도 남기지 않고 내려받기는 그대로 성공한다), 이미 받아 둔 레퍼런스는 `discover link`(`POST /api/discover/link`)가 프로젝트의 레퍼런스 에셋마다 `props.source_url`로 남긴다.

붙임과 받은 자리는 새 프로젝트를 만들 때 쓴다. 대본 스타일로 프로젝트를 시작하면(`frame.apply`에 `style`을 준 첫 시작) 데몬이 그 스타일이 붙은 저장한 후보의 받은 자리에서 영상을 새 프로젝트의 레퍼런스로 복사한다. 그 스타일을 만든 영상(`source_video`)은 분석 프로젝트에서 함께 가져오고, 같은 영상이면 한 번만 넣는다(단어장 「스타일 레퍼런스 넣기」, 규칙은 [서버 안내](../../../apps/server/README.md)의 「스타일 레퍼런스 넣기」). 이 읽기는 `styleCandidates`이고 네트워크를 쓰지 않는다(저장 목록 `saved()`는 30일 규칙 때문에 API 데이터를 다시 읽을 수 있어 쓰지 않는다). 후보의 제목과 지표(API 데이터)는 프로젝트에 가져가지 않고, 받은 자리가 일반 프로젝트면 가져가는 것은 받은 레퍼런스 에셋 자신의 출처 정보(`source_url`, `title` 등 `reference.download`가 남긴 칸)와 노트다. 받은 자리가 분석 프로젝트면 영상과 파일의 숫자, 다시 읽은 영상 링크만 가져가고 노트와 글은 두고 온다(#2905).

내려받기는 후보의 출처를 지우거나 바꾸지 않는다(#1211). 후보에는 받은 자리만 더한다.

## 레퍼런스 보관함 (#2827)

`shelf.ts`는 저장한 후보와 만든 영상의 레퍼런스를 한 목록으로 맞추는 셈이다(단어장 「레퍼런스 보관함」). 순수 함수라 파일과 시계를 읽지 않고, 데몬(`apps/server/src/reference-shelf.ts`)이 읽어 넘긴다. 목록을 저장하지 않으므로 프로젝트를 고치거나 지운 것은 다음 읽기에 그대로 보인다. 읽을 때 만료된 API 데이터를 지우는 것과, `discover saved`와 같은 조건으로 저장한 후보의 오래된 API 데이터를 다시 읽는 것 말고는 아무것도 쓰지 않는다.

- 들어오는 것: 저장한 후보와 프로젝트의 영상 출처(`core/project`의 `sourceLinks`: 템플릿이 나온 영상과 레퍼런스 에셋의 링크). 프로젝트는 열린 목록과 게시 기록이 가리키는 폴더(연결을 끊은 채널의 보관 기록 포함)에서 읽고 분석 프로젝트는 뺀다. 폴더가 없거나 문서를 읽을 수 없으면 그것만 건너뛴다.
- 한 줄: 같은 페이지면 하나다. 영상 페이지는 후보 id(`<플랫폼>:<영상 id>`)로, 그 밖의 `https` 링크는 `link:<다듬은 링크의 sha256 앞 16자>`로 잇는다. 호스트의 다른 이름(`twitter.com`과 `x.com`)을 합친다. 아는 서비스는 페이지를 가르는 값(YouTube의 `v`, `list`, Facebook의 `v`, `story_fbid`, `fbid`, `id`)만 남기고, 모르는 호스트는 추적 값(`utm_*`, `fbclid` 따위)만 뺀다. X는 게시물 번호가 같으면 하나다. `http`, 사용자 정보, 포트, 짧은 공유 링크는 받지 않는다. Instagram 게시물은 `/p/`, `/reel/`, `/reels/`, `/tv/`와 앞에 계정이 붙은 주소가 모두 `instagram:<코드>` 한 줄이고, 보이는 주소는 `reel`이나 `reels`면 `/reel/<코드>/`, 아니면 `/p/<코드>/`다(저장한 후보가 있으면 후보의 주소). 주소에서 게시물을 읽는 규칙(`instagramPostOfPath`)은 지표의 게시물 찾기와 같이 쓰고, 후보로 담을 수 있는 주소(`normalizeDiscoveryUrl`)는 그대로다.
- 제목과 만든 사람: 후보의 것이 먼저이고 없으면 먼저 만든 프로젝트의 레퍼런스가 적은 것이다. `sourceLine`으로 다듬는다.
- 담은 때(`added_at`): 후보를 저장한 때(`saved_at`. 저장하지 않은 후보를 저장할 때 적고, 이 칸이 없는 옛 기록은 `created_at`)와 그 레퍼런스를 가진 프로젝트 폴더를 만든 때 가운데 가장 이른 것이다. 모르면 `null`이고 맨 뒤다. `saved_at`을 모르는 옛 빌드도 저장 파일을 그대로 읽고 다시 쓴다. 옛 빌드가 그 후보를 다시 찾아 새로 쓰면 이 칸이 빠지고, 그때는 `created_at`을 쓴다.
- 만든 영상(`made`): 지표가 세는 영상 한 편(모든 채널, 전체 기간)이 단위다. 새 판과 원래 영상은 한 편이고 언어판은 따로다. 사람이 뗀 게시물은 따로이며 `post`로 가린다. 끝난 게시 기록이나 지표의 게시물이 있으면 `posted`다. 비공개나 일부 공개뿐이거나 숫자를 숨기는 채널(#336), 연결을 끊은 채널의 것이면 `posted`이고 숫자가 없다. 없는 숫자를 0으로 채우지 않는다. 조회가 많은 것, 올렸는데 조회를 모르는 것, 아직 안 올린 것 순이다.
- 거르기와 순서(`filterShelf`): `unused`(만든 영상 없음), `unposted`(올린 것 없음), `posted`(하나라도 올림). 담은 순(새 것 먼저)이 기본이고 `views`는 만든 영상의 조회 가운데 가장 큰 것으로 놓는다.

## 둘러보기 (#2837)

`browse.ts`는 이미 받은 게시물을 한 목록으로 만드는 셈이다(단어장 「둘러보기」, 「적어 둔 말」). 순수 함수라 파일과 시계를 읽지 않고, 데몬(`apps/server/src/reference-browse.ts`)이 읽어 넘긴다. 목록을 저장하지 않는다.

- 모으는 것: 팔로우 계정의 후보, 남아 있는 검색의 후보(링크를 가져올 때 남는 검색 기록 포함), 설치한 데이터셋의 줄. 저장한 후보는 이 셋 가운데 하나에 있을 때만 나온다. 검색이 만료된 저장한 후보는 데이터셋에 같은 게시물이 있을 때만 보인다.
- 한 줄: id는 레퍼런스 보관함과 같다(`shelfLink`). 영상 페이지는 `<플랫폼>:<영상 id>`, 그 밖의 링크는 `link:<16자>`다. 그래서 링크가 있는 X, Reddit, LinkedIn 줄의 id는 데이터셋의 줄 id가 아니다. 링크가 없는 줄과 보관함이 받지 않는 링크의 줄은 `dataset:<데이터셋>:<줄>`이고 다른 것과 합치지 않는다. 같은 게시물을 가진 데이터셋이 둘이면 수집일이 늦은 것의 줄을 쓴다.
- 값: 후보의 값이 먼저이고 없는 칸만 데이터셋의 줄이 채운다. 반응은 조회, 없으면 추천, 없으면 좋아요이고 한 관측을 통째로 쓴다. 후보의 `metrics`, 거기에 없으면 외부 관측(`external`), 그것도 없으면 데이터셋의 줄이며 숫자와 그 숫자를 본 때는 같은 관측의 것이다. 모르면 `null`이고 0으로 적지 않는다. 데이터셋의 출처 해석과 출처 구간은 답에 없다.
- 숫자를 본 쪽: 반응에는 `external`과 `source`가 붙는다. 후보의 지표를 서비스의 API(`api_data.fields`에 `metrics`)나 YouTube 피드가 읽었으면 `external`은 false이고 `source`는 그 공급자 id다. 나머지(가져온 링크와 조사, 후보의 `external` 칸, 데이터셋의 줄)는 true이고 `source`는 그 출처의 이름이다. 화면의 `numbersFrom`과 같은 함수(`follow.ts`의 `numbersSource`)로 가른다. 외부 관측을 서비스의 숫자처럼 읽히게 두지 않는다(YouTube Developer Policies III.C.5, III.E.4.h).
- 먼저와 나머지: 팔로우 계정의 후보와 적어 둔 말의 게시물이 먼저다. `group`이 `follow`나 `word`면 구역은 하나다.
- 반응순: 구역 안에서 서비스마다 반응이 많은 것부터 순위(0부터)를 매기고 `(순위 + 0.5) / 반응을 아는 그 서비스의 수`가 작은 것부터 놓는다. 반응을 모르는 것은 그 수에 넣지 않고 구역의 맨 뒤다. 같은 서비스 안의 조회, 추천, 좋아요는 숫자 크기로 견준다. 최신순은 게시일이 새 것부터이고 모르는 것은 뒤다. 값이 같으면 id 순이라 쪽을 넘겨도 겹치거나 빠지지 않는다.
- 말: 글(후보는 제목), 만든 사람, 커뮤니티에서만 찾는다. 모든 낱말이 있어야 하고, 로마자와 숫자로 시작하는 낱말은 낱말의 앞에서부터, 그 밖(한글 포함)은 글자가 들어 있으면 맞는다. 대소문자와 이어진 빈칸은 같게 본다. 그 말로 한 검색(`searches[].query`, 앞의 `#`은 빼고 견준다)의 후보는 글에 말이 없어도 그 말의 것이다. 링크 가져오기의 검색 기록은 사람이 한 검색이 아니라서 빼고 견준다.
- 거르기: `days`는 오늘(UTC 날짜)에서 7, 30, 90일을 거슬러 센다(그날 전체 포함). 게시일을 모르는 것은 빠진다. 데이터셋 탭의 기간은 수집일부터 세지만 둘러보기는 오늘부터다. `creator`는 후보의 만든 사람, 데이터셋 줄의 작성자나 커뮤니티 이름 전체가 같은 것이다.
- 단추의 수(`groups`, `platforms`)는 쪽을 고르는 것과 같은 셈이라 그 단추를 눌렀을 때의 `total`과 같다. `platforms`에는 모은 게시물이 있는 서비스가 모두 있고 지금 거르기로 0인 것도 있다.
- 줄 하나 읽기(`browsePost`): 목록의 id로 그 줄에 본문 전체 `text`를 더해 읽는다. 거르기와 상관없이 목록에 있는 줄이면 읽힌다. 본문은 데이터셋 줄의 것이고 후보는 본문을 갖고 있지 않아 빈 글이다. 화면이 남이 쓴 글을 프롬프트에 옮겨 적지 않고 대화가 id로 읽게 하려는 길이다(#2660).
- 3만 8천 줄의 데이터셋은 읽은 색인(`DatasetIndex`)마다 id, 찾을 글, 반응을 한 번 만들어 두고, 적어 둔 말이 바뀌면 줄마다 어느 말이 있는지만 다시 센다.

적어 둔 말은 `reference-discovery.json`의 선택 칸 `words`이고 판은 그대로 1이다. 읽을 때 모양이 틀린 말, 대소문자와 빈칸만 다른 말, 스무 개를 넘는 말은 버린다. 이 칸을 모르는 옛 데몬이 파일을 다시 쓰면 적어 둔 말은 사라진다.

## 저장한 API 데이터의 30일 규칙

[YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies) III.E.4(키로 읽은 비인가 데이터는 30일을 넘겨 저장하지 않는다, 그 전에 새로 읽거나 지운다)를 따른다. 저장한 후보의 링크(영상 id)는 남기고, 다시 읽었을 때 사라진 영상만 링크까지 지운다(2026-11-15 결정, `docs/decisions/2026-11.md`).

- API가 채운 칸은 후보의 `api_data`(`provider`, `fetched_at`, `fields`)에 표시한다. 칸은 `DISCOVERY_API_FIELDS`(제목, 채널, 길이, 게시일, 썸네일, 지표)다. 가져오기가 같은 칸을 직접 주면 그 칸은 API 데이터에서 빠진다.
- `fetched_at`이 30일(`DISCOVERY_API_DATA_DAYS`)을 넘으면 데몬이 그 칸을 지우고(`clearApiData`, 제목은 링크로 돌아가고 지표는 `null`, 근거는 `<공급자>:cleared`) 그 사실을 `evidence.limitations`에 남긴 뒤 곧바로 파일에 쓴다. 링크, 사람의 메모와 해석, 저장 여부는 남는다. 외부 관측이 있으면 API 값이 사라진 자리로 돌아가 그 후보의 하나뿐인 관측이 된다(외부 관측이 두 번 보이지 않고, 새로 가져온 관측이 그것을 바꾼다). 외부 관측이 없으면 근거는 그 공급자의 것(`observedBy`)이라 다음 검색이 지표를 다시 채운다. 데몬은 읽을 때마다, 그리고 6시간마다 이 정리를 한다. 손상되어 옮긴 저장 파일(`.corrupt-<시각>`)도 30일이 지나면 지운다.
- 저장한 후보는 지운 칸이 생기기 전에 새로 읽는다. 저장 목록을 볼 때 20일이 넘은 API 데이터를 `videos.list`로 묶어 다시 읽고(1 단위/50개, 실패하면 1시간 뒤 다시), API가 더 돌려주지 않는 영상(삭제, 비공개, 볼 수 없음)은 API 데이터와 함께 링크와 영상 id도 지운다. 사람의 메모와 해석은 새 id(`<플랫폼>:removed-<무작위>`)의 저장한 후보로 남고 제목은 "삭제되었거나 볼 수 없는 영상"이 된다(2026-11-15 결정). 임시 후보는 7일 보존 한도로 먼저 사라진다.
- 프로젝트에 연결한 노트는 프로젝트에 영구히 남으므로 API 데이터를 담지 않는다. 링크, 출처 이름, 사람의 메모와 에이전트 해석만 적는다. API가 아닌 출처의 지표는 전처럼 적는다.
- 화면은 지표 옆에 확인 날짜를 보인다(III.E.4.f).

데몬 저장/보존/API는 [서버 안내](../../../apps/server/README.md), 명령은 [CLI 안내](../../../apps/cli/README.md)가 정본이다.

썸네일 URL은 `DISCOVERY_THUMBNAIL_ORIGINS`의 정확한 HTTPS 출처만 허용하며 공급자와 앱 CSP가 같은 목록을 읽는다. 현재 `i.ytimg.com`만 허용한다. 사용자 정보/다른 포트/외부 호스트는 거절한다. 브라우저가 이 CDN 이미지를 직접 표시하며 데몬은 프록시하거나 파일로 저장하지 않는다(Instagram과 TikTok의 그림은 아래 「후보 썸네일」). 지표를 못 얻은 외부 조사도 `evidence`만 전달해 출처와 시각, 한계를 보존할 수 있다.

## TikTok 공개 영상의 제목과 작성자

한 영상의 공개 링크를 가져올 때만 `./fishcut discover import 'https://www.tiktok.com/@example/video/123' --tiktok-oembed`로 제목과 작성자를 추가로 조회한다. `POST /api/discover/import`에서 한 링크에 `tiktok_oembed`를 `true`로 지정하는 동작이다. 화면에는 이 조회를 부르는 단추가 없다(#2660). 링크 담기와 파일 가져오기는 외부 요청 없이 동작한다.

데몬은 영상 링크에서 추적 값을 제거한 뒤 TikTok의 공개 oEmbed에 한 번 보낸다. 로그인 정보는 보내지 않는다. 제목과 작성자는 응답에 있는 것만 읽어 빈칸에 채운다. 받은 항목은 `api_data`에 표시하며 30일 보존 규칙을 따른다. 이 요청으로 지표나 영상 파일을 가져오지 않는다. 사용자 메모와 별도 조사에서 확인한 지표는 그대로 남는다. 제목과 작성자가 모두 없으면 링크와 그 한계만 남긴다. 응답의 HTML과 썸네일 주소는 사용하지 않는다. 2026-12-16에 확인한 응답(#2229)에는 제목, 작성자, 썸네일 주소가 없고 임베드 칸만 있었다. 지금은 이 조회가 채울 값이 없어 링크만 남을 수 있다(`--tiktok-oembed`는 그대로 두었다). 제목과 작성자는 가져오기 JSON 기록(`discover import --file`)의 칸으로 직접 줄 수 있다. 요청에 실패하면 이번 가져오기는 저장하지 않으므로 링크만 저장할 수 있다.

## 후보 썸네일 (#2150, #2229)

카드의 그림(단어장 「후보 썸네일」)은 아래 셋 가운데 처음 있는 하나다. 화면은 Instagram과 TikTok의 그림 서버 주소를 어떤 경우에도 부르지 않고(앱의 이미지 허용 목록 밖이고 주소가 만료된다) 같은 Origin의 파일만 보인다. 후보에는 주소를 저장하지 않는다. 데몬이 yt-dlp가 알려 준 주소에서 그림 한 장을 받아 파일로 두는 길이 2번에 더해졌다(#2229). 순서와 출처는 코드(`apps/web/src/pages/projects/lib/discovery-views.ts`의 `cardPicture`)가 정하고, 셋 다 없으면 카드는 "미리보기 없음"이다.

| 순서 | 그림 | 어디서 오나 | 저장 |
|---|---|---|---|
| 1 | `thumbnail_url` | YouTube API 공급자가 채운 주소(`DISCOVERY_THUMBNAIL_ORIGINS`, 지금은 `i.ytimg.com`뿐). 팔로우 피드는 영상 id로 같은 주소를 만든다 | 주소만 저장하고 파일은 두지 않는다. Data API가 채운 주소는 API 데이터라 30일 규칙이 지운다(피드가 만든 주소는 아니다) |
| 2 | `preview` 종류 `image` | `discover import --thumbnail <파일>`(또는 가져오기 JSON 기록의 `thumbnail`)로 준 그림 파일, 또는 데몬이 TikTok과 Instagram 카드를 위해 받은 그림 파일(아래 「데몬이 받는 그림」). 데몬이 데이터 폴더 `discovery-thumbnails/`에 두고 같은 Origin의 `GET /api/discover/candidates/:id/thumbnail`로 준다 | 후보의 `thumbnail_file`(데몬이 정한 파일 이름) |
| 3 | `preview` 종류 `video` | 후보의 받은 자리에 있는 레퍼런스 에셋의 영상 파일. 그 프로젝트가 열려 있고 에셋이 아직 있을 때, 브라우저가 프로젝트 미디어(`GET /api/projects/:id/media/:asset`)의 첫 프레임을 그린다 | 저장하지 않는다. 읽을 때마다 `downloads`에서 구한다 |

- **그림 파일 규칙**: Instagram과 TikTok 후보만 받는다(YouTube 후보는 1번의 주소를 쓰고 데몬은 YouTube 그림을 파일로 두지 않으므로 400). 그림은 PNG, JPEG, WebP이고 첫 바이트로 가려(파일 이름이나 확장자는 보지 않는다) 5 MB까지다. 경로는 데몬이 읽는 이 컴퓨터의 파일이므로 소켓(CLI)에서만 받고 포트의 요청은 403 `socket_only`다. 가져오기 묶음은 모든 기록과 그림이 맞을 때만 파일을 둔다(하나라도 틀리면 아무 파일도 남지 않는다).
- **파일 이름**: 데몬이 그림 바이트의 SHA-256 앞 32자와 확장자로 정한다. 같은 그림은 파일 하나이고 파일은 다시 쓰이지 않으며, 클라이언트가 준 이름이나 경로는 디스크에 닿지 않는다. 저장 파일에서 읽은 `thumbnail_file`이 이 모양이 아니면 버린다.
- **수명**: 그림은 후보와 함께 산다. 후보가 만료(임시 후보 7일/200개), 계정 해제, 저장하지 않은 후보 정리로 사라지거나 다른 그림으로 바뀌면 파일도 지운다. 이름을 가진 후보가 하나도 없는 파일은 데몬이 시작할 때와 저장 파일을 쓸 때마다 지우므로, 실패한 가져오기나 옮겨 둔 손상 저장 파일이 남긴 파일도 남지 않는다. 저장한 후보는 자동 만료하지 않으므로 그림도 남는다. 같은 링크를 그림 없이 다시 가져오거나 검색이 다시 찾아도 그림은 남고, 새 그림을 주면 바뀐다. 데몬이 받은 그림도 같은 규칙이다.
- **30일 규칙**: 그림 파일은 API 데이터가 아니라서 30일 규칙(위 「저장한 API 데이터의 30일 규칙」)이 지우지 않는다. 가져올 때 준 파일은 준 쪽이 책임지고, 저장을 금지하는 약관의 검색 결과에서 받은 그림은 넣지 않는다(CLI 안내의 `discover import` 규칙과 같다). 데몬이 받은 그림은 공개 게시물의 링크 하나에서 그 서비스가 로그아웃 상태에 내주는 그림 한 장이다.
- **원격 주소**: 원격 주소의 읽기 요청(`GET /api/discover/*`)은 3번의 `video`만 `preview`로 받는다. 2번의 `image`는 알려 주지 않으므로 읽기만 하는 원격 화면에는 데몬이 가진 그림이 나가지 않고, 그 화면은 그림을 부탁하지도 않는다(데몬도 거절한다, [서버 안내](../../../apps/server/README.md)).
- **허용한 휴대폰**(#2936): Mac이 AI 작업실을 켜 둔 tailnet 기기는 화면에 보이는 카드의 id로 `POST /api/discover/thumbnails`를 부르고, 답의 `picture`가 알려 준 주소에서 2번의 파일을 읽는다. 없는 그림은 데몬이 아래 규칙대로 받는다. 목록이 이미 3번을 알려 준 카드는 묻지 않으므로, 두 그림이 다 있으면 이 Mac은 2번을, 휴대폰은 3번을 보인다. `POST /api/discover/datasets/:id/pictures`는 이 기기에도 닫혀 있다.
- 후보의 API 응답에는 `thumbnail_file`이 없고 `preview`(`DiscoveryPreview`)만 있다. 둘 다 `DiscoveryCandidateView`(`index.ts`)다.

### 데몬이 받는 그림 (#2229)

TikTok과 Instagram 카드에 그림이 없으면 데몬이 한 장을 받아 둔다. 영상은 받지 않는다. 규칙의 정본은 `thumbnail-fetch.ts`(순수: 인자, 호스트, 출력 읽기, 실패 분류)와 데몬의 `apps/server/src/thumbnail-fetcher.ts`(대기열, 실행)다.

- **무엇을 받나**: 화면에 보이고 그림이 없는 카드만 받는다(화면이 `POST /api/discover/thumbnails`나 `POST /api/discover/datasets/:id/pictures`로 카드 id를 알린다. 화면 밖 카드, 읽기만 하는 원격 화면의 카드, 이미 그림이 있는 카드는 받지 않는다). CLI는 `discover thumbnail <후보 id>...`와 `discover dataset thumbnail <데이터셋 id> <줄 id>...`로 같은 일을 한다. 후보는 후보 자신의 링크(`normalizeDiscoveryUrl`을 거친 TikTok `@계정/video/<id>`, Instagram `/reel/`)를, 데이터셋 줄은 `datasetSaveable`과 같은 조건의 링크를 쓴다. 다른 플랫폼과 링크가 없는 줄은 `skipped`다.
- **yt-dlp 실행**: 링크 하나에 한 번, 인자는 정확히 `--ignore-config --no-playlist --skip-download --print thumbnail -- <링크>`다. 쿠키, 로그인, 영상이 없고 링크는 `--` 뒤라서 옵션으로 읽히지 않는다. 부르기 전에 대기열이 링크를 `normalizeDiscoveryUrl`로 다시 읽어 그 작업의 플랫폼 영상 페이지가 아니면(다른 호스트, 다른 플랫폼, 사용자 정보, 포트) yt-dlp에 넘기지 않고 `bad_link`로 끝낸다(`isPlatformLink`, #2287). 부르는 쪽이 정규화를 빠뜨려도 내부망 주소가 yt-dlp의 일반 추출기에 닿지 않게 하는 두 번째 확인이다. 출력의 첫 줄만 읽는다. 실행 파일은 `reference.download`처럼 PATH에서 찾고(`onPath`) 없으면 이 기능이 조용히 꺼져 카드는 "미리보기 없음"이다. 60초 안에 끝나지 않으면 멈춘다. `FISHCUT_API_FAKE_ONLY=1`에서는 PATH의 yt-dlp를 실행하지 않고 그림 서버도 부르지 않는다.
- **그림 가져오기**: 주소는 https이고 호스트가 플랫폼의 그림 서버 아래여야 한다(TikTok `*.tiktokcdn.com`, `*.tiktokcdn-us.com`, Instagram `*.cdninstagram.com`, `*.fbcdn.net`. 사용자 정보, 포트, 공백은 거절). 쿠키 없이(`credentials: omit`) 부르고, 리다이렉트는 같은 호스트의 https만 최대 3번 따른다(그 밖은 `redirect_refused`). 받는 도중 바이트를 세어 5 MB를 넘으면 끊는다. 첫 바이트가 PNG, JPEG, WebP가 아니면 버린다. 주소는 서명되어 만료되므로 후보, 데이터셋, 로그, 응답 어디에도 남기지 않고 실패 이유도 코드로만 말한다(`THUMBNAIL_REASONS`).
- **저장**: 후보는 `discovery-thumbnails/`와 `thumbnail_file`(위 2번)로, 데이터셋 줄은 그 데이터셋 폴더 안의 `pictures/<SHA-256 앞 32자>.<확장자>`와 `pictures.json`(줄 id에서 파일 이름)으로 둔다. 데이터셋을 제거하면 그림도 같이 지워지고, `replace`로 다시 설치하면 그 데이터셋의 그림은 비워진다. 화면은 데이터셋 그림을 `GET /api/discover/datasets/:id/rows/:row/picture?f=<이름>`(소켓과 창 전용)으로 본다. 이름이 그 줄의 현재 그림과 다르면 404다. 파일 쓰기와 `thumbnail_file` 지정은 한 번에 끝나서 저장 파일 정리가 방금 받은 파일을 지울 틈이 없다. 그 사이 카드가 사라졌거나(`gone`) 다른 길로 그림이 생겼으면 받은 그림은 버린다.
- **간격과 멈춤**: 플랫폼마다 한 번에 하나씩, 하나가 끝나면 2초를 쉰다. 대기열은 플랫폼마다 200개까지(넘으면 `queue_full`)이고 같은 카드를 또 부르면 같은 일로 본다. 실패한 링크는 24시간 동안 다시 묻지 않는다. 그림 서버의 429, 403은 상태 코드라서 그 플랫폼의 모든 카드를 바로 1시간 쉰다. yt-dlp의 429, 403, 로그인, 확인(challenge, captcha, checkpoint) 문구는 말만 보고 고른 거절이라(로그아웃 상태로 볼 수 없는 Instagram 게시물 하나에도 yt-dlp가 빈 응답과 함께 쿠키, 로그인을 쓰라는 문구를 내고, 삭제된 게시물 하나에도 비슷한 문구가 나온다, #2256) 그 카드만 1시간 다시 묻지 않고(`failed`, `reason`은 `rate_limited`, `login_required`, `blocked`) 다음 카드는 계속 받는다. 한 플랫폼에서 이런 거절이 그림을 하나도 받지 못한 채 3번 이어지면 그 플랫폼의 모든 카드를 1시간 쉰다. 그림을 하나 받으면 세던 수는 0이 되고, 링크 자체의 실패(`no_address`, `tool_failed`, `not_a_picture` 등)는 수를 올리지도 지우지도 않는다. 쉬기로 하면 수도 0이 되어 쉼이 끝난 뒤 다시 3번을 센다. 쉴 때 화면이 "TikTok 그림 받기를 15:30까지 쉽니다. ..."처럼 한 줄로 알린다. 실패 기억과 쉬는 시각은 메모리에만 있어서 데몬을 다시 켜면 한 번씩 다시 묻는다.
- **알려 주는 상태**: 요청의 답은 카드마다 `stored`(받았거나 이미 있음), `queued`(`wait`가 `true`이면 최대 120초 기다린 뒤에도 안 끝난 것), `failed`(`reason`), `paused`(`reason`, `until`), `skipped`, `unavailable`(yt-dlp 없음, FAKE_ONLY), `queue_full`, `not_found`(없는 후보나 줄, 없어진 데이터셋은 `reason` `no_such_dataset`)다. `GET /api/discover/providers`의 `thumbnails`(`available`, `pending`, `paused`)도 같은 상태를 준다.
- **확인한 것과 못 한 것**: 2026-12-16에 로그아웃 상태의 yt-dlp가 공개 TikTok 영상은 2초, 공개 Instagram 릴스는 6초에 그림 주소를 준다는 것을 실제 호출 한 번씩으로 확인했다(#2229를 열 때와 이 구현의 마지막 점검. 이 저장소의 시험은 가짜 yt-dlp와 가짜 그림 서버만 쓴다). 그 서비스들이 이 길을 막지 않을지, 호출이 몰리면 어떻게 거절하는지는 확인하지 못했다. 그래서 간격, 실패 기억, 쉬는 규칙이 있다. 쉬는 규칙의 "3번"(옵션 `pauseAfter`)은 한 번의 실제 관찰(2026-12-17 Instagram 한 장을 받은 뒤 다음 카드가 빈 응답 문구로 거절됐다. 같은 화면의 Instagram 게시물 12개를 로그아웃 상태로 따로 받아 보니 2개는 다시 받아도 같은 문구로 거절됐고 10개는 받아졌다. 게시물 하나의 거절이었다)에서 에이전트가 정한 값이다.

## 팔로우 계정 (#1650)

계정을 등록해 두고 그 계정의 새 영상을 후보로 받는다(단어장 "팔로우 계정", RSS 구독처럼). 서비스에서 실제로 팔로우하지 않는다. 팔로우 계정은 검색 공급자(`DiscoveryRegistry`)와 별개의 읽기 길이다. 비즈니스 디스커버리는 계정별 새로 고침에서만, 해시태그 공급자는 명시한 검색에서만 호출한다. 읽은 후보는 같은 후보 저장소에 들어가 같은 중복 합치기(플랫폼과 원본 id), 저장, 연결, `external` 규칙을 쓴다. 정본 코드는 `follow.ts`(모양, 한도, 링크 읽기), `youtube-feed.ts`, `instagram-follow.ts`이고 데몬 쪽은 `apps/server/src/followed-accounts.ts`다.

읽는 길은 아래 표의 공식 길뿐이다. 비공식 엔드포인트, RSSHub, yt-dlp로 목록 모으기, 헤드리스 브라우저, User-Agent 바꾸기는 쓰지 않는다(#1650).

| 서비스 | 읽는 길 | 언제 | 읽는 칸 |
|---|---|---|---|
| YouTube | 채널의 공개 Atom 피드 `https://www.youtube.com/feeds/videos.xml?channel_id=UC...`(키 없음, 최근 15편) | 등록할 때, 사람이 새로 고침할 때, 데몬이 켜져 있는 동안 마지막 시도 6시간 뒤(실패하면 1시간 뒤). 시도 시각을 저장하므로 재시작이 읽기를 몰아 부르지 않는다 | 제목, 채널 이름, 게시일, 조회수, 링크 형태(`/shorts/`면 숏폼 `confirmed`). 좋아요, 댓글, 길이는 피드에 없다(`null`). 썸네일은 피드의 주소(`i1`..`i4.ytimg.com`)가 앱의 이미지 허용 목록(`i.ytimg.com`)에 없어서 영상 id로 `https://i.ytimg.com/vi/<id>/hqdefault.jpg`를 만든다(같은 그림) |
| Instagram | 게시 연결(Page 토큰)로 Graph API 비즈니스 디스커버리: `GET /{ig-user-id}?fields=business_discovery.username(<이름>){username,name,media_count,media.limit(25){id,permalink,media_type,media_product_type,caption,timestamp,like_count,comments_count,view_count}}` | 사람이 그 계정의 새로 고침을 누를 때만, 계정당 호출 한 번. 등록, 목록 보기, 데몬의 타이머는 호출하지 않는다 | 릴스만(`media_product_type`이 `REELS`이고 `/reel/` 링크): 캡션 첫 줄, 게시일, 조회수(`view_count`), 좋아요, 댓글. 계정이 숨긴 수는 `null`. 길이와 썸네일은 받지 않는다 |
| TikTok | 없다. 다른 계정을 읽는 공식 길이 없다 | 읽지 않는다. 사람이 열기 링크로 보고 새 영상 링크를 `discover import`로 넣고, 계정을 "확인함으로 표시"한다 | 계정 이름, 열기 링크, 마지막으로 사람이 확인한 날짜만 |

- **링크 읽기**(`parseFollowTarget`): YouTube는 `/channel/UC...`, 피드 주소, 맨 `UC...` id를 받는다. `@핸들` 링크는 피드가 채널 id로 주소를 정해서 핸들을 채널 id로 바꿔야 하는데, 이는 공식 Data API `channels.list`의 `forHandle`(1 단위)로만 하고 사용자의 `YOUTUBE_DATA_API_KEY`가 있어야 한다. 키가 없으면 채널 링크를 붙여 넣으라는 안내와 함께 거절한다. 채널 페이지의 HTML에서 canonical 링크를 읽는 길은 스크래핑이라 쓰지 않는다. 영상, 재생목록, 옛 `/c/`, `/user/` 링크는 채널을 알 수 없어 거절한다. Instagram은 `instagram.com/<이름>`, TikTok은 `tiktok.com/@<이름>`이고 이름은 소문자로 합친다. 릴스나 영상 링크, 사용자 정보나 포트가 든 링크, 다른 호스트는 거절한다.
- **등록**: YouTube는 등록할 때 피드를 한 번 읽어 없는 채널을 등록하지 않고 처음 15편을 바로 받는다. Instagram과 TikTok은 호출 없이 등록한다. 같은 계정을 다시 등록하면 아무것도 바꾸지 않는다. 최대 50개다.
- **새 영상**: 계정마다 이미 알린 후보 id를 200개까지 기억한다(`seen`). 읽었을 때 그 안에 없던 id만 "새 영상"(`added`)이고, 피드가 늘 같은 15편을 돌려줘도 두 번째 읽기는 0개를 알린다. 후보가 지워졌다가 피드에 다시 보이면 다시 들어오지만 새 영상으로 세지 않는다.
- **후보에서 바로 팔로우**(#2717): `candidateAccount`가 후보의 계정과 팔로우할 링크를 말한다. 계정 읽기가 만든 후보는 `account`, YouTube 검색 후보는 Data API가 준 채널 id로 만든 `channel_url`, TikTok 후보는 영상 링크의 이름을 쓴다. Instagram 릴스의 링크에는 계정이 없으므로 말하지 못한다.
- **보관**: 후보의 `account`가 계정 id를 가리킨다. 표시는 계정 읽기가 새로 만든 후보에만 붙고, 읽기 전에 이미 있던 후보(검색 결과, 가져오기, 저장한 후보)는 그대로 두며 검색이나 새로 읽기가 같은 후보를 다시 찾아도 표시를 더하거나 빼지 않는다. 저장하지 않은 후보는 임시 후보의 7일/200개 한도 밖에서 계정마다 가장 최근 게시 30개만 둔다(검색 결과가 밀려나지 않게). 계정을 해제하면 그 계정의 읽기가 만든 후보 가운데 저장하지 않았고 메모와 해석도 없는 것만 지우고, 사람이 저장했거나 메모를 쓴 후보는 `account` 표시만 잃는다. 기본 임시 목록(`GET /api/discover/results`)에는 계정 후보가 나오지 않고 계정의 후보 목록(`GET /api/discover/accounts/:id/candidates`)에 나온다.
- **다른 출처와 합치기**: 이미 있는 후보를 피드가 다시 읽으면 그 후보의 관측 규칙을 따른다. 가져온 링크(지표 없음)와 30일이 지나 API 칸이 지워진 후보(근거가 `<공급자>:cleared`, 지표가 모두 `null`)는 빈 관측이라 피드 값으로 채워지고 메모와 저장 여부는 남는다. 에이전트나 사람이 준 지표, YouTube Data API가 채운 칸은 피드가 덮어쓰지 않는다(그 후보의 `api_data` 표시도 그대로 두어 30일 규칙이 계속 돈다: 합치기에서 `api_data`가 사라지던 길을 이번에 고쳤다). API 검색이 나중에 같은 영상을 찾으면 피드의 관측은 `external`로 간다. 피드와 Instagram의 지표는 카드에 "YouTube 피드", "Instagram"이라는 이름으로 보이고 "외부 관측"이 아니다.

### 보존과 약관

- **YouTube 피드**: YouTube API Services가 아니라 YouTube 채널 페이지가 공개하는 피드라서 위 "저장한 API 데이터의 30일 규칙"의 API 데이터로 보지 않는다(`api_data`를 달지 않는다). 후보에는 출처(`youtube-channel-feed`)와 읽은 시각, 피드가 말해 주지 않는 것(좋아요, 댓글, 길이는 없음, 조회수는 읽은 시각의 값)을 `evidence.limitations`에 남긴다. 이 해석은 확정이 아니다(`docs/decisions/2026-11.md` 2026-11-24). 더 보수적으로 가려면 피드 후보에도 `api_data`를 달면 된다(새로 읽지 못한 후보는 30일 뒤 제목과 지표가 지워진다).
- **Instagram 비즈니스 디스커버리**: Meta 플랫폼 데이터라서 `api_data`(`instagram-business-discovery`, 칸은 제목, 채널, 게시일, 지표)를 달아 같은 30일 규칙으로 지운다. Meta 플랫폼 약관 3.d(2026-02-03 판, 2026-11-24에 읽음)는 고정 일수를 두지 않고 "적법한 비즈니스 목적에 더 필요 없으면, 데이터를 얻은 서비스가 끝나면, 사용자가 삭제를 요청하면 합당한 시일 안에 삭제"를 요구한다. 30일은 그 요구와 YouTube의 규칙에 맞춘 Fishcut의 보수적 선택이지 약관의 숫자가 아니다. 새로 고침하면 `fetched_at`이 갱신된다. 데몬은 Instagram 읽기를 다시 부르지 않으므로(`refresh`를 두지 않는다) 새로 고침하지 않은 데이터는 30일에 지워지고 링크와 메모만 남는다. 지울 때의 말은 "30일이 지나 Instagram API 데이터를 지웠습니다. 계정을 새로 고침하면 다시 읽습니다."다.
- **연결이 끝나면 지운다**: 연결된 Instagram 게시 채널이 없어지면(연결 해제) 다음 읽기에서 그 데이터를 모두 지우고, Meta가 토큰을 거절하면(`token_rejected`, 사람이 앱 접근을 뺀 경우) 바로 지운다. Meta 데이터를 가진 후보가 하나도 없으면 연결을 확인하지 않는다(키체인을 읽는 `security` 프로세스를 읽기마다 띄우지 않으려는 것이고, 확인에 실패하면 "연결 없음"이 아니라 "모름"으로 보아 지우지 않는다). 저장한 후보의 메모와 링크는 남는다. 프로젝트에 연결한 노트에는 API 데이터를 적지 않는다는 기존 규칙이 그대로 적용된다.
- **저장 파일**: 계정 목록은 후보와 같은 `<data>/reference-discovery.json`의 `accounts` 키다. 버전은 1 그대로이고 한 줄이 읽히지 않으면 그 줄만 버린다(저장 후보까지 손상 사본으로 옮기지 않는다). 옛 데몬은 이 키를 무시하고 다음 저장에서 지운다.

### 한계와 확인하지 못한 것

- Instagram: 실제 호출은 하지 않았다(자동화 최소화 규칙). 비즈니스 디스커버리의 필요 권한은 `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement`이고(Meta 문서 `ig-user/business_discovery`, 2026-11-24에 읽음) `oauth.json`의 필수 권한 목록은 바꾸지 않았다. `instagram_manage_insights`는 `.agents/skills/fishcut/references/instagram-publish.md`가 이미 구성에 넣으라고 한 지표용 권한이고 연결 검사(`missing`)에는 필수가 아니다. 그 권한이 없는 연결은 Graph 코드 10이나 200번대로 거절되어 `scope_missing`("다시 연결")이 된다. 문서의 토큰은 "Facebook 사용자 토큰"인데 저장된 연결 토큰은 Page 토큰이다(개요 표는 "Facebook 사용자 또는 Page 토큰"). Page 토큰으로 실제 호출이 되는지는 확인하지 못했다. 프로페셔널 계정이 아니거나 없는 계정의 거절 코드(110으로 알려짐)와 `view_count`가 v26.0에서 열려 있는지도 확인하지 못했다. `view_count` 거절에 대비한 두 번째 호출은 계정당 한 번 규칙 때문에 두지 않는다. 요청은 Meta 예시의 필드 가운데 썸네일을 빼고 `view_count`를 더했다(썸네일은 저장하지 않고, 조회수는 비즈니스 디스커버리에서만 열린다고 문서가 적었다).
- Instagram 썸네일과 TikTok 썸네일의 주소는 앱의 이미지 허용 목록(`DISCOVERY_THUMBNAIL_ORIGINS`) 밖이라 화면이 부르지 않고, Graph API 응답에서도 받지 않는다. 카드의 그림은 가져올 때 준 그림 파일, 데몬이 yt-dlp로 받아 둔 그림 파일, 받은 자리의 첫 프레임이고, 셋 다 없으면 "미리보기 없음"이다(위 「후보 썸네일」).
- 비즈니스 디스커버리는 연령 제한 계정의 데이터를 돌려주지 않는다(Meta 문서).

## 레퍼런스 데이터셋 (#2215)

사람이 이 기기에 설치한 공개 게시물 묶음(단어장 「레퍼런스 데이터셋」)을 레퍼런스 찾기의 「둘러보기」에서 다른 게시물과 함께 보고 찾는다. 줄의 본문 전체, 출처 해석, 구간과 거르기(라벨, 역할, 장치)는 CLI(`discover dataset`)가 읽는다(#2660). 레퍼런스 후보 저장소(`reference-discovery.json`)와 따로 있고, 줄 하나를 책갈피로 담아야 후보가 된다. Fishcut은 출처에서 직접 모으지 않고 변환기도 없다. 폴더를 설치할 뿐이다. 정본 코드는 `dataset.ts`(순수: 모양, 한도, 줄 검사, 질의, 후보 기록)와 `dataset-store.ts`(`node:fs`: 설치, 목록, 읽기, 제거)이고 데몬 쪽은 `apps/server/src/reference-datasets.ts`다. 2026-12-16 결정은 `docs/decisions.md`에 있다.

- **저장소에 두지 않는다**: 실제 데이터와 출처의 이름은 저장소, 시험 고정 자료, 배포본에 없다. 시험은 지어낸 값만 쓴다(`packages/core/test/fixtures/reference-dataset.ts`). 설치한 데이터는 데몬 데이터 폴더의 `reference-datasets/<id>/`(폴더 0700, 파일 0600)에만 있다.
- **판 1의 폴더**: `manifest.json`(`schema` `fishcut.reference-dataset`, `version` 1, `id`, `name`, `source`{`name`, `url`, `collected_at`}, `limitations`, `count`)와 `rows.jsonl`(한 줄에 JSON 하나). `id`는 소문자, 숫자, `.`, `_`, `-` 64자 이하이고 폴더 이름이 된다. 매니페스트는 256 KB, 줄 하나는 512 KB, `rows.jsonl`은 128 MB, 줄은 10만 개까지다.
- **줄의 칸**: `id`(`<플랫폼>:<출처의 id>`), `platform`, `url`, `author`, `community`, `text`, `published_at`, `seconds`, `vertical`, `metrics`{`views`, `likes`, `comments`, `shares`, `upvotes`, `followers`}, `rank`(출처의 순위 0~1, Fishcut의 값이 아니다), `reading`(출처 해석: `why`, `hook`, `niche`, `topics`), `beats[]`(출처 구간: `at`, `start_s`, `end_s`, `label`, `what`, `role`, `devices`). 값이 없으면 `null`이거나 없다.
- **플랫폼과 id 모양**: `tiktok`(숫자 25자 이하), `youtube`(11자 `[\w-]`), `instagram`(`[\w-]` 40자 이하), `x`(숫자 25자 이하), `reddit`(소문자와 숫자 12자 이하), `linkedin`(`[\w-]` 64자 이하). 모양은 코드(`ID_SHAPE`)가 정하고 서비스가 공개한 것보다 좁게 짐작하지 않았다. YouTube만 정확히 11자인 까닭은 카드의 그림 주소를 이 id로 만들기 때문이다.
- **설치 때의 검사**(`installDataset`): 폴더를 읽어 줄마다 `parseDatasetRow`로 거른 값을 정리해 새로 쓴다(원본 줄을 복사하지 않는다). 줄을 버리는 이유는 `not_object`, `bad_json`, `bad_platform`, `bad_id`, `line_too_long`, `duplicate_id`이고 버린 수와 처음 10개의 예를 `InstallReport`에 담아 돌려준다(한 줄이 나빠도 설치 전체를 거절하지 않는다). 남은 줄이 없으면 422 `dataset_empty`다. 줄은 남기고 칸만 고치는 경우도 센다: 링크가 `https`가 아니거나 그 플랫폼의 호스트(`DATASET_HOSTS`)가 아니거나 계정 정보, 포트, 공백이 있으면 링크만 버리고(`links_dropped`) 줄은 둔다. 구성 단계 어휘(`structure-vocabulary.json`)에 없는 `role`, `device`는 그 값만 버린다(`roles_dropped`, `devices_dropped`). 글에서 제어 문자와 방향 덮어쓰기 문자를 지우고 한도에서 자른다. 정리를 한 번 더 해도 같은 줄이 나온다. 매니페스트의 `count`는 출처가 말한 수가 아니라 남긴 줄 수다.
- **설치 방법**: 임시 폴더(`.installing-*`)에 쓴 뒤 이름을 바꿔 넣으므로 중간에 끊겨도 반쯤 쓴 데이터셋이 목록에 나오지 않는다. 같은 `id`가 이미 있으면 409 `dataset_exists`이고 `replace`를 주면 교체한다(옛것은 `.removing-*`로 옮겼다가 지운다). 한 시간 지난 임시 폴더는 다음 설치가 지운다. 2000줄마다 이벤트 루프를 내준다. 읽을 때(`readDataset`)는 모든 줄을 다시 검사하므로 손으로 고친 파일도 화면에 날것으로 나가지 않는다.
- **질의**(`queryDataset`): 거르는 칸은 `platform`, `q`(공백으로 나눈 낱말이 모두 본문, 작성자, 커뮤니티, 주제, 출처 해석의 `why`에 있어야 한다. 대소문자 구분 없음), `niche`와 `hook`(출처의 라벨과 정확히 같은 것), `role`과 `device`(출처 구간의 규칙 대응), `period`, `sort`다. 정렬은 `rank`(기본), `views`, `likes`(`likes`가 없으면 `upvotes`), `published`이고 값이 없는 줄은 맨 뒤, 같은 값은 `id` 순이다. 쪽은 `offset`과 `limit`(기본 24, 최대 100)이다. 거르는 칸마다 값별 개수(최대 100개)를 함께 돌려주는데, 그 칸 자신을 뺀 나머지 거르기를 적용한 개수라서 고른 값 옆의 다른 값도 몇 건인지 보인다.
- **게시 기간**: `week`, `month`, `year`는 오늘이 아니라 `source.collected_at`의 UTC 날짜에서 7, 30, 365일을 거슬러 센다(그날 전체 포함). 데이터셋은 그때의 스냅샷이라서 오늘 기준이면 몇 달 지난 묶음이 늘 비어 보인다. 둘러보기의 기간은 이와 달리 오늘부터 센다(위 「둘러보기」).
- **메모리**: 줄은 첫 질의 때 한 번 읽어 데몬이 메모리에 둔다. 목록은 매니페스트만 읽는다. 10분 동안 질의가 없으면 메모리에서 내린다(타이머는 `unref`, `stop()`이 끈다).
- **그림**: YouTube 줄은 `https://i.ytimg.com/vi/<id>/hqdefault.jpg`를 그린다(`datasetPicture`, `sanitizeDiscoveryThumbnail`이 같은 허용 목록으로 한 번 더 거른다). TikTok과 Instagram 줄은 화면에 보이고 링크가 있을 때 데몬이 yt-dlp로 받아 데이터셋 폴더에 둔 같은 Origin의 파일을 보이고(위 「데몬이 받는 그림」, #2229), 받기 전이나 못 받으면 글 카드다. 다른 플랫폼은 그림 없이 글 카드다. 출처의 그림 서버 주소와 미리보기 영상은 읽지도 부르지도 않고 앱의 CSP(`APP_CSP`)는 그대로다. 앱 안에 임베드하지 않는다. 원본은 "원본 열기" 링크(`target="_blank"`, `rel="noopener noreferrer"`)로 새 창에서 연다.
- **후보로 저장**(`datasetRowCandidate`): 줄의 링크가 `normalizeDiscoveryUrl`을 거쳐 후보 id가 줄 id와 같은 TikTok, YouTube, Instagram 영상 줄만 저장할 수 있다(`datasetSaveable`, 아니면 422 `dataset_not_saveable`). 기존 `POST /api/discover/import` 길을 지나므로 중복 합치기와 저장 한도를 그대로 따른다. 후보의 지표는 `views`, `likes`, `comments`이고 `observed_at`은 `source.collected_at`이다. 근거(`evidence`)는 출처 이름과 데이터셋 id("`<출처> (레퍼런스 데이터셋 <id>)`"), 관측 시각, 한계("Fishcut이 확인하지 않은 값"과 매니페스트의 `limitations`)다. 이 관측은 단어장의 「외부 관측」이다(YouTube API가 아닌 출처의 값). 그 영상에 API 지표가 없으면 후보의 `metrics`와 `evidence` 칸에 들어가고(시험이 이 칸을 읽는다), API 지표가 이미 있으면 기존 병합 규칙이 `external` 칸으로 옮긴다(이 경우는 데이터셋 경로의 시험이 없고 `apps/server/test/reference-discovery.test.ts`의 병합 시험이 본다). API 데이터가 아니라서 30일 규칙의 대상이 아니다. 출처 해석(`reading`)은 후보의 `interpretation`으로 복사하지 않는다. 그 칸은 사람과 에이전트가 쓰는 곳이고 출처가 붙인 해석은 데이터셋 줄에 남아 상세에서 읽는다.
- **원격 주소**: 데몬의 원격 허용 목록(`apps/server/src/remote-access.ts`)에 데이터셋 줄이 없어서 모두 403 `remote_route_forbidden`이다. 화면은 원격 주소에서 데이터셋을 묻지 않고 탭을 그리지 않는다. 설치와 제거는 그 밖에 소켓(CLI)만 받는다(`socket_only`). 설치가 이 Mac의 폴더를 읽고 제거가 폴더를 지우기 때문이다.

### 한계와 확인하지 못한 것

- 지표는 출처가 `collected_at`에 관측한 값이고 Fishcut이 확인하지 않았다. 순위(`rank`)는 출처의 값이고 아웃라이어 배수가 아니다. 출처가 글을 잘라 두었을 수 있다.
- 줄의 링크가 지금도 열리는지, 영상이 지워졌는지는 확인하지 않는다. 링크가 없는 줄(설치 때 버린 링크 포함)은 상세에 "링크 없음"이 보이고 후보로 저장할 수 없다.
- 출처 구간의 규칙 대응(`role`, `devices`)은 출처가 아니라 데이터셋을 만든 쪽이 구성 단계 어휘로 옮긴 값이다. 어휘에 없는 값은 설치 때 버린다.
- 줄의 공개 게시물을 이 기기에 모아 두는 일이 출처의 약관에 맞는지는 설치하는 사람이 정한다. 이 저장소는 데이터를 담지 않는다.
