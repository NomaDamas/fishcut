# 사용 안내

설치를 마친 뒤 fishcut을 쓰는 법을 모았습니다. 설치와 첫 실행은 [README의 빠른 시작](../README.ko.md#빠른-시작), 명령마다의 옵션은 [CLI 안내](../apps/cli/README.md)에 있습니다.

## 작업 순서

자주 쓰는 순서는 다음과 같습니다.

```text
자료와 원고 확인 -> 화면에서 초안 편집 -> 사람 검토와 승인 -> 음성 합성 -> 내보내기와 검수 -> 게시 요청
```

대본 승인, 유료 생성 비용, 실제 게시 요청은 서로 다른 관문입니다. 자세한 규칙은 [제작 절차](../.agents/skills/fishcut/references/WORKFLOW.md)에 있습니다.

## 레퍼런스 찾기

사이드바의 **레퍼런스 찾기**에서 입력 칸 하나에 링크나 말을 넣습니다.

- **영상 링크**(YouTube, Instagram 릴스, TikTok)를 넣고 **담기**를 누르면 **보관함**에 담깁니다.
- **채널이나 프로필 링크**를 넣고 **팔로우**를 누르면 이 앱에만 등록합니다. 서비스에서 팔로우하지 않습니다.
- **말**을 넣고 **찾기**를 누르면 가지고 있는 자료와 YouTube에서 찾습니다. 자주 찾는 말은 **이 말 남겨 두기**로 단추로 남깁니다. 남긴 말을 고르고 **YouTube에서 새로 찾기**를 누르면 그때 다시 찾습니다. YouTube 검색에는 자신의 YouTube Data API 키가 필요하고 **설정 > API 키**에 넣습니다.

**둘러보기**는 받아 둔 게시물을 반응순이나 최신순으로 보입니다. 숫자 옆의 **외부 관측**은 서비스가 아니라 다른 곳에서 본 숫자라는 뜻이고, 숫자에 마우스를 올리면 누가 언제 보았는지 나옵니다. 카드의 **영상 분석에서 열기**를 누르면 보관함에 담고 그 영상의 분석을 엽니다. X, Reddit, LinkedIn 글 카드의 **AI 작업실에 붙이기**를 누르면 그 글이 AI 작업실 위에 서고 입력칸에서 그 글에 대해 말합니다. **Esc**나 작업실의 닫기 단추로 떼면 평소의 대화로 돌아갑니다. **보관함**에는 담은 것과 내 영상에 넣은 레퍼런스가 모이고, 그걸로 만든 영상을 누르면 지표나 편집기로 갑니다.

## 휴대폰에서 작업 공간 열기

Mac에서 **설정 > 휴대폰 연결**을 열고 휴대폰 카메라로 QR 코드를 찍습니다. QR 코드가 여는 곳은 HTTPS 주소를 설정했는지에 따라 다릅니다.

- **Tailscale 주소로 연결**: 아래 순서로 HTTPS 주소를 설정했으면 QR 코드가 그 주소의 **홈**을 엽니다. 통신이 암호화되고 Mac과 다른 네트워크에서도 열립니다. 휴대폰에서 Tailscale을 켜고 Mac과 같은 tailnet에 연결합니다. 이때 같은 Wi-Fi용 QR 코드는 나오지 않습니다.
- **같은 Wi-Fi에서 QR 연결**: HTTPS 주소가 없을 때 나옵니다. Mac과 휴대폰을 신뢰하는 같은 Wi-Fi에 연결한 뒤 **QR 코드 발급**을 누릅니다. 일회용 코드를 찍고 브라우저에서 연결하면 Mac에 열려 있는 모든 프로젝트를 고르고 편집할 수 있습니다. 이 방식은 암호화되지 않는 로컬 HTTP를 사용합니다. 여럿이 쓰는 Wi-Fi에서는 쓰지 마세요. 접근을 끊으려면 Mac의 같은 화면에서 해당 휴대폰의 **연결 해제**를 누릅니다.

휴대폰에서는 AI에게 시켜서 만들고 고칩니다.

- **홈**: 맨 아래 입력창에 만들 영상을 적어 보내면 AI가 구성을 묻고 새 영상을 만듭니다. 입력창의 **새 영상**을 눌러 있는 영상을 고르면 그 영상에 바로 시킵니다. 위쪽의 **이어서 만들기**에는 영상마다 AI가 일하는지, 승인을 기다리는지, 새 답이 왔는지가 나옵니다.
- **영상**: 누르면 미리보기와 **AI 작업실** 대화가 열립니다. AI가 마지막으로 고친 것은 답 아래의 **실행 취소**로 되돌립니다. 재생을 멈춘 자리는 입력창에 붙어서 "자막이 겹쳐"처럼만 적어도 AI가 어디인지 압니다.
- **다른 언어로**: 영상의 대화에 “영어판으로 만들어 줘”라고 보내면 AI가 영어판을 새 영상으로 만듭니다. 원래 영상은 바뀌지 않습니다. 답 아래의 카드로 새 영상을 열고 **대본을 영어로**부터 시키면 됩니다.
- **영상의 메뉴**: 영상 화면 오른쪽 위의 **⋯**에서 이름을 바꾸고, 끝난 영상을 완료로 옮기고, 목록에서 뺍니다. 목록에서 빼도 파일은 Mac에 그대로 있습니다. 다시 넣으려면 Mac의 Fishcut에서 **기존 폴더 열기**로 그 폴더를 엽니다.
- **레퍼런스 찾기**: 사이드바에서 엽니다. 검색어를 넣어 찾거나 YouTube, Instagram 릴스, TikTok의 영상 링크를 붙여 넣습니다. 후보를 누르면 저장하고 메모를 남기고 그 계정을 팔로우할 수 있습니다. **가져가 분석**을 누르고 영상을 고르면 Mac이 그 레퍼런스를 내려받고, 그 영상의 대화에서 “이 자막 모양으로 바꿔 줘”처럼 이어서 시킵니다. 내려받는 동안 화면을 닫아도 됩니다.
- **사이드바**: 홈 왼쪽 위의 단추로 모든 영상, 레퍼런스 찾기, 지표, 최근 대화를 엽니다. 지표의 오른쪽 위 **동기화**를 누르면 Mac이 연결한 채널의 숫자를 다시 읽습니다. 채널 연결, 게시, 내보내기 창, API 키와 모델 연결은 Mac에서 합니다.
- **설정**: 사이드바 맨 아래에서 화면 테마와 AI 작업실의 **기본 모델**, **기본 추론 강도**를 바꿉니다. Mac의 AI 작업실도 같은 기본값을 씁니다. 대화 하나에서만 바꾸려면 그 대화의 **⋯**에서 고릅니다.

같은 Wi-Fi로 연결한 휴대폰에서는 Mac에 있는 영상을 골라 시킬 수 있고, 새 영상, AI 상태, 사이드바, **실행 취소** 단추, 이름 바꾸기와 목록 정리, 언어판 만들기는 없습니다. 되돌리기도 AI에게 요청합니다.

AI 작업실은 처음부터 켜져 있습니다. 어떤 휴대폰에서 쓰지 않으려면 Mac의 **설정 > 휴대폰 연결**에서 그 기기의 **AI 작업실 허용**을 끕니다. 입력창의 **+**로 휴대폰의 사진이나 영상을 붙이고 “이 사진을 첫 장면에 넣어 줘”라고 함께 보낼 수 있습니다. 새 영상을 시작할 때도 됩니다. 보내기 전에는 입력창에서 다시 뺄 수 있습니다. 검색한 스톡 자료와 GIF를 가져오거나 설정된 모델로 이미지와 영상을 생성할 수도 있습니다. 생성에 비용이 들면 **1회 승인**을 묻습니다.

휴대폰의 홈 화면에 두려면 연결을 마친 뒤 나오는 Fishcut의 **홈**에서 iPhone Safari의 **공유 > 홈 화면에 추가 > 웹 앱으로 열기** 또는 Android Chrome 메뉴의 **앱 설치**를 선택합니다. 같은 Wi-Fi의 일반 HTTP 주소에서는 브라우저에 따라 바로가기만 제공됩니다. 편집하려면 Mac과의 연결이 필요합니다. [설치와 오프라인 동작](../apps/web/README.md)

처음 설정할 때 Tailscale을 사용한다면 휴대폰을 Mac과 같은 tailnet에 연결합니다. Mac에서 Tailscale Serve를 켜고, 표시된 HTTPS 주소를 `FISHCUT_PUBLIC_URL`에 넣어 데몬을 시작합니다.

```sh
tailscale serve --bg --https=8444 http://127.0.0.1:58817
export FISHCUT_PORT=58817
export FISHCUT_PUBLIC_URL='https://<기기>.<tailnet>.ts.net:8444'  # 위에 표시된 주소로 바꿉니다
./fishcut stop
./fishcut health
./fishcut web-url --json | jq -r .public_url
```

마지막 명령에서 설정한 HTTPS 주소를 확인한 뒤 **설정 > 휴대폰 연결 > Tailscale 주소로 연결**에 표시된 링크를 엽니다. 데몬은 이 설정(`FISHCUT_PORT`, `FISHCUT_PUBLIC_URL`)을 데이터 폴더의 `remote.json`에 기억합니다. 그래서 값 없이 `./fishcut stop` 뒤 `./fishcut health`로 다시 시작해도, 다른 CLI가 데몬을 다시 띄워도 같은 주소로 접속할 수 있습니다. 지금 모드는 `./fishcut health --json | jq -r .public_url`로 확인합니다(로컬 모드는 `null`). 원격 모드를 끄려면 `./fishcut stop` 뒤 `FISHCUT_PUBLIC_URL= ./fishcut health`로 시작합니다. 빈 값이 로컬 모드이고 `remote.json`이 지워집니다. 원격 모드는 시작 키 없이 열리며, tailnet에서 이 서비스에 접근할 수 있는 기기가 같은 편집기를 사용합니다. 재생 단추를 누르면 소리가 납니다. 휴대폰에서는 편집을 AI 작업실에 요청하고, PC나 태블릿의 브라우저에서는 캔버스와 타임라인에서 탐색, 분할, 자르기, 삭제, 실행 취소도 직접 할 수 있습니다.

### 같은 Wi-Fi에서 프로젝트 하나만 공유하기

화면에는 프로젝트 하나만 휴대폰에 공유하는 곳이 없습니다(#2166). 휴대폰 공유는 **설정 > 휴대폰 연결**에서 작업 공간 전체로 합니다. 한 프로젝트로 좁혀 연결해야 하면 CLI를 씁니다.

1. Mac과 휴대폰을 신뢰하는 같은 Wi-Fi에 연결합니다. 프로젝트 폴더에서 `./fishcut phone pair --project <폴더>`로 일회용 등록 주소를 발급합니다. 명령은 QR 코드 없이 주소만 출력하므로, 그 주소를 휴대폰 브라우저에서 엽니다.
2. 휴대폰 이름을 넣고 **이 휴대폰 연결**을 누릅니다. 이 연결은 그 프로젝트 하나만 엽니다.
3. 등록한 기기는 `./fishcut phone devices --project <폴더>`로 보고, `./fishcut phone revoke <기기 id> --project <폴더>`로 접근을 끊습니다. 이 연결은 로컬 네트워크에서 HTTP를 사용하므로 두 기기가 함께 쓰는 신뢰할 수 있는 네트워크에서만 켜세요. Mac과 Fishcut 데몬이 실행 중이어야 합니다.

## 지표에서 영상 골라 고치기

Mac의 **지표** 화면에서 막대, 캘린더의 그림, 표의 줄을 누르면 오른쪽 **AI 작업실**에 그 영상의 카드가 뜹니다. 카드에서 평소와 견준 숫자, 게시물마다의 조회와 원본 링크를 보고 **숫자 더 보기**로 나머지를 폅니다. 고르기만 해서는 AI가 말하지 않습니다. 물을 것이 있으면 아래 입력창에 적습니다. 영상마다 대화가 따로이고, 창을 닫으면 그 대화는 화면에서 다시 볼 수 없습니다. 새 판을 만들면 나눈 말이 새 판의 대화로 가서 그 뒤에도 남습니다. 지표의 작업실은 처음에는 닫혀 있습니다. 같은 것을 다시 누르거나 `Esc`, 작업실의 닫기 단추로 놓으면 고르기 전의 모습으로 돌아갑니다. 작업실이 열린 뒤에는 막대를 차례로 눌러 견주어도 화면은 움직이지 않습니다.

Fishcut 프로젝트에서 올린 영상의 카드에는 단추 둘이 있습니다. **새 판 만들기**는 프로젝트를 복사하고 작업실을 새 판의 대화로 옮깁니다. 그 영상을 다시 고르면 카드에 새 판의 이름과 **새 판의 대화 보기**가 있습니다. **편집기에서 열기**는 그 프로젝트를 엽니다. 다시 올리는 일은 사람이 합니다. 휴대폰에서는 지금처럼 줄 아래에 숫자가 열립니다.

## 템플릿

템플릿은 포맷 하나를 재현하는 화면 틀과 대본 스타일의 묶음입니다(용어의 뜻은 [단어장](glossary.md)). 화면 틀은 배너, 제목/글쓴이, 자막과 콘텐츠 영역을 배치하고, 그 안에서 내용을 보여주는 시각 표현(재질, 조명, 카메라, 움직임 등)은 별도로 고르며, 영상 기본 표현 하나에 필요한 장면별 예외를 둡니다. 주제나 제작 도구만 달라졌다고 새 템플릿을 만들지는 않습니다. 선택과 재사용 기준은 [시각 표현 안내](../.agents/skills/fishcut/references/visual-production.md)에 있습니다.

일반 한국어 정보 쇼츠는 `도입 -> 본론 -> 마무리`로 구성합니다. 소개, 목록, 비교, 실제 사용 경험은 소재에 맞게 본론에 넣고 CTA는 목적에 맞을 때 붙일 수 있습니다. 원고 기준과 승인 예시는 [기본 원고 안내](../.agents/skills/fishcut/references/default-script.md)에 있습니다.

화면 틀은 `./fishcut templates list`로 보고 `./fishcut create --frame <틀>`로 시작합니다. 대본 스타일은 문서가 지키는 수치 규칙이며 `./fishcut style check`가 검사합니다. 표현 선택은 기존 브리프와 장면 계획에 기록하는 제작 지침이며 별도 CLI 옵션이 아닙니다.

모션그래픽의 구성과 제작 순서, 3D 무대 배치는 `packages/core/templates/README.md`를 따릅니다.

### 새 템플릿 추가

레퍼런스 영상과 함께 에이전트에게 맡기면 저장소의 [새 템플릿 제작 안내](../.agents/skills/fishcut/references/new-template.md) 순서로 진행합니다. 기존 틀로 충족되지 않는 배치가 필요할 때만 화면 틀(`packages/core/templates/frames/<id>.json`)을 더합니다. 표현 방식, 주제나 도구만 바뀌면 기존 틀을 사용하며, 별도 대본/제작 계약이 필요한 경우에만 대본 스타일(`packages/core/templates/styles/<id>.json`)을 만듭니다. 데이터의 모양은 `packages/core/templates/README.md`에 있습니다.

## 에이전트에게 맡기기

터미널에서 `./fishcut`을 실행하면 앱의 AI 작업실과 같은 Pi 에이전트가 열립니다. 프로젝트를 만들기 전에 기획을 의논할 수 있습니다. `/new`로 새 대화를 시작하고 `/exit`로 종료합니다.

AI 작업실이 쓸 모델은 앱 설정의 「모델과 연결」에서 연결합니다. 「서비스 연결」을 눌러 ChatGPT, GitHub Copilot, Grok, Kimi, Meta 구독으로 로그인하거나, API 키를 별도 연결로 넣거나, Ollama와 LM Studio처럼 내 컴퓨터에서 도는 서버를 고르세요. ChatGPT 구독과 OpenAI API 키는 함께 연결할 수 있고 모델도 따로 고릅니다. 연결한 뒤 같은 화면의 「기본 모델」에서 새 대화에 쓸 모델을 고릅니다. 목록에는 최신 모델만 나오고, 새로 나온 모델은 앱을 업데이트하지 않아도 더해집니다. 목록에 없는 모델은 터미널에서 `./fishcut agent prompt --model <모델 ID>`로 부릅니다. 터미널에서는 `./fishcut agent providers login openai --wait`로 ChatGPT에 로그인하고(다른 구독은 `github-copilot`, `xai`, `kimi-coding`, `meta`), API 키와 서버는 `./fishcut agent providers register`로 연결합니다. Pi에 이미 연결한 서비스는 그대로 나옵니다. Pi의 Claude 로그인만은 쓰지 않습니다. GitHub Copilot, Kimi, Meta는 Fishcut 대신 그 회사 도구의 이름으로 로그인하므로, 회사가 막으면 연결이 끊기거나 계정이 제한될 수 있습니다. 연결의 규칙은 [데몬 안내](../apps/server/README.md#모델-연결-2590)에 있습니다.

Claude 구독은 앱에 따라 쓰는 길이 다릅니다. 「서비스 연결」의 Claude에 「이 컴퓨터의 Claude Code로 실행」이라고 적혀 있으면 누르세요. 설치, 업데이트, 로그인 가운데 먼저 할 일을 알려 주고, 마치면 「연결」이 나옵니다. 로그인은 Claude Code에서 하고 Fishcut은 로그인 정보를 읽지 않습니다. 터미널에서는 `./fishcut agent providers login claude-code --wait`를 실행합니다. 연결한 뒤 모델 목록에서 Claude를 고르면 Claude Code가 그 대화의 일을 합니다. 휴대폰에서는 쓸 수 없으니 다른 모델을 고르세요. 그 문구가 없는 앱은 Claude Code를 실행하지 않습니다. Anthropic API 키로 연결하거나 아래처럼 Claude Code에 Fishcut을 연결하세요.

내 컴퓨터에서 쓸 스킬은 `~/.fishcut/skills/<이름>/SKILL.md`에 둡니다. `./fishcut skills list`로 확인합니다. 영상 템플릿을 만들 때는 기본 `letterbox` 스킬의 `assets/`를 참고하세요. [스킬의 구조와 실행 범위](../apps/cli/README.md#스킬)와 [템플릿 데이터](../packages/core/templates/README.md)에 예시가 있습니다. 사용자 템플릿의 설정을 저장하는 문서는 18판입니다. 새로 저장한 영상을 여는 기기에도 18판을 읽는 Fishcut이 필요합니다.

3D 렌더러를 포함한 템플릿은 코드를 확인한 뒤 `./fishcut skills install <폴더> --allow-renderer`로 설치하면 됩니다. 설치만으로 코드를 실행하지 않습니다. [스킬의 3D 렌더러](../apps/cli/README.md#스킬의-3d-렌더러)에 장면 작성과 렌더 명령 예시가 있습니다.

Claude Code, Codex, Cursor, Gemini CLI 같은 외부 에이전트에서 Fishcut을 쓰려면 한 번 연결합니다. 앱 설정의 「외부 에이전트 연결」에서 그 에이전트의 「연결」을 누르면 됩니다. 브라우저에서 열었으면 「프롬프트 복사」로 받은 글을 에이전트에 붙이고, 터미널에서는 `./fishcut external-agents connect <id>`(앱만 설치했다면 `fishcut`)를 실행합니다. 연결한 뒤에는 에이전트의 새 세션에서 "fishcut으로 쇼츠 만들어 줘"처럼 부탁하세요. 에이전트의 스킬 폴더에 `fishcut` 링크 하나가 생기고, `external-agents disconnect <id>`로 지웁니다. 자세한 규칙은 [CLI 안내](../apps/cli/README.md)의 「외부 에이전트 명령」에 있습니다.

저장소에서 개발 작업을 맡길 때는 [개발 지침](../AGENTS.md)과 [기여 안내](../CONTRIBUTING.md)를 따릅니다. 영상 제작 요청은 저장소 소유 [fishcut 스킬](../.agents/skills/fishcut/SKILL.md)에서 시작하고, 그 스킬이 [제작 절차](../.agents/skills/fishcut/references/WORKFLOW.md)로 연결합니다. 체크아웃에서 스킬의 실행 대상은 `python3 .agents/skills/fishcut/scripts/fishcut.py locate --json`으로 확인합니다. 다른 체크아웃을 지정할 때는 `--repo <체크아웃>` 또는 `FISHCUT_REPO`를 씁니다. 우선순위는 `--repo`, `FISHCUT_REPO`, 스킬 원본 체크아웃 순입니다.

새 영상은 레퍼런스 유무와 관계없이 누구에게 무엇을 전할지 한 문장으로 먼저 보여드리고, 사용자가 그 문장을 확정하면 만들기 시작합니다. 기존 영상을 고칠 때는 저장된 문서와 승인된 원고, 음성을 다시 쓰고 요청한 범위만 바꿉니다. 단계와 승인, CapCut으로 받는 방법은 [제작 절차](../.agents/skills/fishcut/references/WORKFLOW.md)에 있습니다.

- "'<주제>' 소개 쇼츠 만들어줘. 커뮤니티 화면(post-app)으로"
- "내가 테스트한 '<내용>'으로 쇼츠 만들어줘. letterbox 화면으로"
- "'<벤치마크나 가격 비교>'를 전체 화면(fullscreen)으로 설명해줘"
- "'<제품이나 신기능>' 소개 쇼츠를 영어판으로 만들어줘"
- "'<제품>'을 모션그래픽으로 만들어줘"
- "내가 만든 프로젝트를 다시 내보내 줘"
- "고른 장면 효과음을 더 짧은 걸로 바꿔줘" (`fishcut` 스킬이 CLI 명령으로 실행한다. 명령은 [CLI 안내](../apps/cli/README.md))
- "이 레퍼런스 영상들로 새 템플릿 만들어줘: <URL>"
- "올린 쇼츠의 지표 읽어 줘" (`./fishcut publish metrics <기록>`이 올린 기록의 지표를 서비스에서 읽어 쌓는다)
- "제목을 다르게 올린 이 두 게시물은 같은 영상이야" (`./fishcut publish join <게시물> <게시물>`이 지표에서 한 편으로 센다. 떼기는 `publish apart`, 되돌리기는 `publish regroup`이다. 서비스에는 아무것도 보내지 않는다)
- "채널 분석을 최신으로 맞춰 줘" (`./fishcut publish sync`가 연결한 채널(YouTube, TikTok, Instagram)의 영상 목록과 숫자를 다시 읽어 지표 화면에 합친다. 데몬이 켜져 있으면 6시간마다 스스로도 읽는다)

## 목소리와 언어

- 게시 채널마다 기본 목소리를 정해 두면, 그 채널에 올릴 영상의 나레이션을 그 목소리로 읽습니다. 만들기의 나레이션 단계에서 **올릴 채널**을 고르고, 기본 목소리는 그 자리나 설정의 게시에서 정합니다. 터미널에서는 `./fishcut publish channel <채널>`과 `./fishcut publish defaults <채널> --params '{"voice_preset":"<목소리 프리셋 id>"}'`입니다. 대본과 언어가 다르면 쓰지 않고, 이미 만든 나레이션은 바뀌지 않습니다.
- 채널에 정한 목소리가 없으면 대본 스타일(`packages/core/templates/styles/<style>.json`)의 목소리로 읽습니다. 지원 언어도 대본 스타일이 정합니다. 이 영상에만 쓸 목소리는 나레이션 단계의 **목소리**에서 고릅니다. 어느 목소리가 왜 읽는지는 `./fishcut speech voice`가 알려 줍니다.
- 새 한국어 템플릿의 기본은 무료 Supertonic 3의 M1입니다. 개인 음성 등록이나 API 키가 필요하지 않습니다. 언어마다의 기본 목소리와 속도, 고르는 순서는 [음성 안내](../.agents/skills/fishcut/references/voice-and-timing.md)에 있습니다. 영상/채널에서 명시한 음성과 이미 저장한 문서의 목소리는 바꾸지 않습니다.
- 내 목소리를 쓰려면 음성 설정에서 **개인 복제 음성**을 고른 뒤 마이크로 녹음합니다. 본인 또는 사용 권한이 있는 목소리의 3~30초 오디오(50MiB 이하), 정확한 발화 원문과 사용 동의가 필요합니다. 등록 데이터는 로컬 `TTS_VOICE_DIR` 또는 `~/.local/share/tts/voices/`에만 보관하며 프로젝트/Git에 복사하거나 외부 TTS 공급자에 보내지 않습니다. 중복 이름은 덮어쓰지 않습니다.
- 복제 합성은 macOS Apple Silicon의 Qwen3-TTS Base를 사용합니다. 무료 M1은 보이스 클로닝 모델이 아닙니다. 등록은 음성 합성이나 모델 다운로드를 시작하지 않으며, 설정 반영과 생성 승인은 별도로 진행합니다.
- Typecast, ElevenLabs, Inworld는 유료라서 사람이 계획을 보고 승인한 뒤 만듭니다. API 모델은 기본값이 아니며 `speech synthesize --params`에 모델 이름이나 그 모델을 담은 목소리 프리셋을 적어야 돕니다. 채널의 기본 목소리로 정한 API 모델은 나레이션을 만들 때마다 확인을 받습니다. 키는 키체인이나 같은 이름의 환경변수(`TYPECAST_API_KEY`, `ELEVENLABS_API_KEY`, `INWORLD_API_KEY`)에 두고 `./fishcut keys`로 이름과 있음 여부만 봅니다. 새 요청에 필요한 키가 없으면 다른 공급자로 자동 전환하지 않고 멈춥니다.
- 영상 언어는 한국어가 기본이고, 대본 스타일(`style.json`의 `langs`)이 허용할 때만 영어입니다. 기존 영상의 언어판은 `./fishcut create --from <프로젝트> --lang en`으로 새 프로젝트를 만들고 `./fishcut language check`로 틀린 언어의 글자를 확인합니다.

## 작업 공간과 결과물

기본 작업 공간은 `~/.fishcut`입니다. Mac의 데몬 하나가 여러 프로젝트를 관리하므로 휴대폰과 CLI에서 같은 프로젝트를 열 수 있습니다.

| 기본 위치 | 저장하는 내용 |
|---|---|
| `~/.fishcut/projects/<프로젝트>/` | 쇼츠 한 편의 편집 문서(`document.json`), 에셋 경로, 작업 기록 |
| `~/.fishcut/assets/objects/<sha256>` | 여러 프로젝트가 같은 내용으로 가져온 에셋의 공유 원본 |
| `~/Movies/Fishcut/<프로젝트>/renders/` | 내보낸 영상과 별도 오디오 파일, 프로젝트 묶음 |
| `~/Movies/Fishcut/<프로젝트>/covers/` | 기본 경로로 내보낼 때 만든 커버 이미지 |
| `~/Movies/Fishcut/<프로젝트>/publish/` | 게시하려고 외부에서 가져온 영상 파일 |

`./fishcut create`는 만든 프로젝트 폴더를 출력합니다. 이름이 있으면 `<yymmdd>-<이름>`, 없으면 `<yymmdd>-<hhmm>` 형식입니다. 일반 영상 제작은 프로젝트 폴더에서 진행하고, Git worktree는 Fishcut 코드, 템플릿, 공용 에셋과 문서를 고칠 때 사용합니다.

기본 프로젝트 폴더 밖의 프로젝트는 경로가 다른 동명의 프로젝트와 결과물이 섞이지 않도록 결과물 폴더 이름에 경로 해시를 붙입니다. 저장 위치는 내보내기 창에서도 확인할 수 있습니다.

`./fishcut export --wait`는 제작 단계의 화면 점검과 초안 승인이 기록된 뒤에 실행됩니다(`./fishcut stage status`로 확인하고, 시험용으로 건너뛰려면 `--skip-stage-check`를 붙입니다). `renders/`에 `<이름>-r<리비전>.mp4`를 쓰고 실제 경로를 출력합니다. `--out`은 프로젝트 기준 상대 경로, `--folder`는 직접 고른 저장 위치입니다. 이렇게 저장 위치를 지정한 경우 커버는 영상 옆에 둡니다. 검수 완료와 게시 승인은 따로 기록합니다.

`./fishcut workspace status`로 이 기기의 저장 위치를 확인합니다. 기존 프로젝트가 `~/Movies/Fishcut`에 있으면 `./fishcut workspace adopt`로 옮길 목록을 먼저 확인합니다. 데몬을 멈춘 뒤 `./fishcut workspace adopt --apply`를 실행하면 편집 파일을 작업 공간으로 옮기고 결과물은 결과물 폴더에 보관합니다. [CLI 안내](../apps/cli/README.md#작업-공간-명령)

## 저장소에 없는 자원

개인 음성, API 키, 업로드 연결 정보와 팀 오디오 릴리스는 저장소에 들어 있지 않습니다. CapCut 서버 자원은 사용자의 Mac에 이미 있는 캐시만 사용하며 저장소나 릴리스에 재배포하지 않습니다. 공개본에는 오디오 색인이 없습니다(`PUBLIC_EXPORT.md`).

## 명령

자주 쓰는 명령입니다. 전체 목록과 옵션은 `./fishcut --help`와 [CLI 안내](../apps/cli/README.md)에 있습니다. 이 표의 명령은 `library usage`만 빼고 앱의 `fishcut`에도 있습니다.

| 명령 | 하는 일 |
|---|---|
| `./fishcut create [<폴더>] [--frame <틀>] [--name <이름>]` | 새 프로젝트(`document.json`)를 만들고 엽니다. `--frame`은 그 틀의 트랙과 캔버스를 같은 호출에서 얹습니다 |
| `./fishcut create --from <프로젝트> --lang <ko\|en>` | 언어판을 새 프로젝트로 만듭니다. 원본은 바꾸지 않습니다 |
| `./fishcut create --from <프로젝트> --edition` | 올린 영상을 고쳐 다시 올릴 새 판을 만듭니다. 원본은 바꾸지 않습니다. 프로젝트 대신 `--post <게시물>`로 올린 게시물을 가리킬 수 있습니다. AI 대화에서 「이 영상 고쳐서 다시 올리자」라고 해도 됩니다. 그 말은 새 판의 대화에서 이어지고, 원래 영상의 대화와 편집 창은 그대로입니다 |
| `./fishcut templates list` | 화면 틀과 대본 스타일 목록 |
| `./fishcut show [--doc]` | 프로젝트 요약, `--doc`은 문서 |
| `./fishcut apply <json>` | 명령 하나나 묶음(배열)을 전부 아니면 전무로 적용합니다. `undo`, `redo`로 되돌립니다 |
| `./fishcut notes`, `review` | 타임라인 노트와 검토 루프 |
| `./fishcut reference add\|download\|analyze\|separate` | 레퍼런스 영상을 넣고 편집점과 전사를 노트로 남깁니다 |
| `./fishcut cuts suggest\|show\|apply` | 무음, 군말, 다시 말한 구간을 찾는 잘라 낼 구간 제안 |
| `./fishcut speech synthesize\|align [--params JSON]` | 나레이션 합성과 단어 정렬. API 모델은 `--params`에 이름을 적어야 합니다 |
| `./fishcut style check` | 문서가 대본 스타일의 수치 규칙과 화면 틀을 지키는지 검사 |
| `./fishcut export [--name <이름>] [--folder <폴더>]` | 영상 파일로 내보내기. 화면의 내보내기 창과 같은 설정을 씁니다 |
| `./fishcut frames [--at <초>,<초>]` | 내보내지 않고 초안의 고른 시각을 그림과 시트로 봅니다 |
| `./fishcut stage status\|start\|done\|approve` | 제작 단계의 상태를 보고 완료 증거와 사람 승인을 기록합니다. 음성 합성, 내보내기, 게시 앞의 관문이 이 기록을 봅니다([제작 단계](../packages/core/project/README.md#제작-단계)) |
| `./fishcut bundle export\|import` | 프로젝트 묶음을 만들고 새 프로젝트로 엽니다 |
| `./fishcut language check` | 틀린 언어의 글자가 든 줄과 화면 확인 |
| `./fishcut publish <하위 명령>` | YouTube, Instagram, TikTok 연결, 문구, 검토와 승인, 업로드, 지표. 검토와 승인 해시 없이는 보내지 않습니다 |
| `./fishcut keys`, `models` | API 키의 이름과 있음 여부, 모델 목록과 준비 상태. 값은 보이지 않습니다 |
| `./fishcut 3d <list\|check\|render> ...` | 카메라, 모션, 재질, 소품, 배경 세트 모듈을 고른 3D 컷을 렌더합니다([3D 키트 명령](../apps/cli/README.md#3d-키트-명령)) |
| `./fishcut library install\|check\|link <폴더>` | 공용 오디오 묶음을 받아 설치하거나 이미 있는 폴더를 연결합니다 |
| `./fishcut addons [install hyperframes]` | 애드온(고정 HyperFrames, 공용 소리 묶음)의 설치 여부를 보고 HyperFrames를 설치합니다 |
| `./fishcut hf <lint\|check\|snapshot\|render> ...` | 고정 HyperFrames를 텔레메트리 없이 실행합니다 |
| `./fishcut library usage show\|add\|edit\|remove` | 효과음 사용 메모를 읽고 씁니다 |

`compare`, `continuity`, `motion`, `pii`, `check`, `licenses`, `export-public`은 체크아웃에만 있는 저장소 도구입니다. 하는 일은 [저장소 지도](repository-layout.md), 언제 돌리는지는 [기여 안내](../CONTRIBUTING.md#변경-종류별-검증)에 있습니다.
