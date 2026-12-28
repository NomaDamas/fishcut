// Keep the disclosure aligned with the publishing, discovery and auth-relay contracts.
// Describing a use is not consent, an OAuth grant or an app-review result.
import {
	DISCOVERY_API_DATA_DAYS,
	DISCOVERY_UNSAVED_DAYS,
} from "@fishcut/core/discovery";
import { FOLLOW_KEEP_PER_ACCOUNT } from "@fishcut/core/discovery/follow";
import {
	PRESERVE_DAYS,
	YOUTUBE_READ_DAYS,
} from "@fishcut/core/publishing/preserve";
import { useCli } from "@/shared/api";
import {
	FISHCUT_PRIVACY_URL,
	GOOGLE_PERMISSIONS_URL,
	PRIVACY_CONTACT,
} from "@/shared/lib";
import { inEnglish, tr } from "@/shared/lib/page-language.ts";
import { ExternalLink, YoutubeTerms } from "@/shared/ui";
import { SettingCard } from "./SettingRow.tsx";

const GOOGLE_DATA_POLICY =
	"https://developers.google.com/terms/api-services-user-data-policy";

export function AboutSection() {
	const en = inEnglish();
	const cli = useCli();
	return (
		<div data-testid="settings-about">
			<SettingCard
				title={tr("Fishcut 개인정보 처리방침", "Fishcut privacy policy")}
			>
				<article
					className="policy"
					data-testid="privacy-policy"
					lang={en ? "en" : "ko"}
				>
					<p>
						{tr("운영자는 ", "Fishcut is operated by ")}
						<ExternalLink href="https://www.aidenahn.com/business">
							{tr("에이든(대표 안승원)", "Aiden (Seungwon Ahn)")}
						</ExternalLink>
						{tr(
							`입니다. 개인정보 문의는 ${PRIVACY_CONTACT}으로 보내 주세요.`,
							`. For privacy questions or complaints, contact ${PRIVACY_CONTACT}.`,
						)}
					</p>
					<p>
						<ExternalLink
							href={en ? FISHCUT_PRIVACY_URL.en : FISHCUT_PRIVACY_URL.ko}
						>
							{tr("웹 개인정보처리방침", "Online privacy policy")}
						</ExternalLink>
						{" / "}
						<ExternalLink
							href={
								en
									? "https://fishcut.nomadamas.org/en/terms/"
									: "https://fishcut.nomadamas.org/terms/"
							}
						>
							{tr("Fishcut 이용약관", "Fishcut terms of use")}
						</ExternalLink>
					</p>
					<p>
						{tr(
							"처리위탁과 국외 이전, 열람과 삭제를 요청하는 방법은 웹 개인정보처리방침에 있습니다.",
							"The online privacy policy covers the companies that process data for the operator, transfers abroad, and how to ask for access or deletion.",
						)}
					</p>
					<h4>YouTube API Services</h4>
					<ul>
						<li>
							{tr(
								"연결한 채널과 영상 정보를 읽고(youtube.readonly), YouTube Data API로 영상, 제목, 설명, 태그와 공개 설정을 보내거나 썸네일을 올립니다(youtube.upload). 레퍼런스 찾기에서는 등록한 API 키로 검색어를 보냅니다.",
								"Fishcut reads your channel and videos (youtube.readonly) and uses the YouTube Data API to send videos, titles, descriptions, tags, visibility settings and thumbnails (youtube.upload). Reference searches send your query using your API key.",
							)}
						</li>
						<li>
							{tr(
								"YouTube Analytics API와 Reporting API로 조회수, 시청 시간, 시청 유지율, 썸네일 노출 수와 클릭률, 유입 경로와 시청자 분포(국가, 연령대와 성별, 구독 여부)를 읽습니다(yt-analytics.readonly). 노출 수를 받으려고 채널에 보고서 작업을 만듭니다.",
								"Fishcut uses the YouTube Analytics and Reporting APIs for views, watch time, audience retention, thumbnail impressions and click-through rates, traffic sources, and audience breakdowns by country, age, gender and subscription (yt-analytics.readonly). To receive impressions, it creates a report job on your channel.",
							)}
						</li>
						<li>
							{tr(
								"연결할 때 선택한 경우에만 영상별 수익 읽기(yt-analytics-monetary.readonly)와 게시물 관리(youtube.force-ssl) 권한을 각각 요청합니다. 게시물 관리는 영상 정보와 예약 공개 시각 수정, 자막 추가, 댓글 작성과 검토에 씁니다.",
								"Two permissions are optional at connection. Select yt-analytics-monetary.readonly for per-video revenue or youtube.force-ssl to edit video details and scheduled releases, add captions, and post or moderate comments.",
							)}
						</li>
					</ul>
					<YoutubeTerms kind="policy" data-testid="policy-youtube-terms" />

					<h4>
						{tr(
							"Google Drive와 Instagram 공유",
							"Google Drive sharing for Instagram",
						)}
					</h4>
					<p>
						{tr(
							"Drive는 별도로 연결합니다(drive.file). Fishcut은 연결한 계정의 이름과 이메일을 읽습니다. Drive를 연결하면 Instagram 릴스를 보낼 때 Drive에 영상 사본을 만들거나 같은 사본을 재사용합니다. 링크가 있는 모든 사용자가 볼 수 있게 공유하고 Meta에 링크를 보냅니다. 이전에 공유를 껐던 파일도 재사용할 때 다시 공유합니다.",
							"Drive connects separately (drive.file). Fishcut reads the connected account’s name and email. When you send an Instagram Reel with Drive connected, Fishcut creates or reuses a matching copy in Drive, shares it with anyone who has the link and sends the link to Meta. Reusing a file turns link sharing back on even if you previously disabled it.",
						)}
					</p>
					<p>
						{tr(
							"Google API에서 받은 정보의 이용과 전달에는 제한적 사용(Limited Use) 요건을 포함한 ",
							"Fishcut’s use and transfer of information received from Google APIs follows the ",
						)}
						<ExternalLink href={GOOGLE_DATA_POLICY}>
							{tr(
								"Google API 서비스 사용자 데이터 정책",
								"Google API Services User Data Policy",
							)}
						</ExternalLink>
						{tr(
							"이 적용됩니다. 이 정보는 사용자가 선택한 기능에만 사용하며 판매, 광고, 신용 평가, 범용 AI 모델 학습에 쓰지 않습니다. AI 에이전트에게 지표가 필요한 질문이나 일을 맡기면 그 내용은 고른 모델의 서비스로 전송됩니다.",
							", including the Limited Use requirements. Fishcut uses this data only for the features you choose, never for sale, ads, credit scoring or training general-purpose AI models. If you give an AI agent a question or task that needs your metrics, they are sent to the service of the model you choose.",
						)}
					</p>

					<h4>{tr("Instagram과 TikTok", "Instagram and TikTok")}</h4>
					<ul>
						<li>
							{tr(
								"Instagram은 연결한 Facebook 페이지와 프로 계정을 확인하고 릴스와 게시 글을 Meta에 보냅니다. 허용한 권한에 따라 인사이트와 댓글을 읽고, 요청한 답글이나 댓글 관리 작업을 보냅니다. 레퍼런스 찾기는 지정한 프로 계정과 해시태그의 공개 게시물을 조회합니다.",
								"Fishcut identifies your Facebook Page and Instagram professional account and sends Reels and captions to Meta. With permission, it reads insights and comments and sends your replies or moderation requests. Reference searches read public posts for the professional accounts and hashtags you specify.",
							)}
						</li>
						<li>
							{tr(
								"TikTok에서 프로필, 공개 영상과 지표를 읽습니다. 기본은 받은편지함에 초안을 보내는 방식(video.upload)입니다. 직접 게시(video.publish)는 별도 권한이 있어야 하며 공개 범위와 게시 설정을 함께 보냅니다. 영상 링크의 공개 정보는 TikTok에 조회합니다. 추가 분석과 트렌드 검색에는 각각 별도 Business 접근 권한이 필요합니다.",
								"Fishcut reads your TikTok profile, public videos and statistics. Uploads go to your inbox as drafts by default (video.upload). Direct Post (video.publish) requires separate permission and sends your visibility and posting choices. Fishcut can look up public video links. Additional analytics and trend searches require separate Business access.",
							)}
						</li>
						<li>
							{tr(
								"내장 앱으로 Instagram과 TikTok에 연결하면 인증 중계 서버가 로그인 코드와 토큰을 처리합니다. 사용량 기록에는 서비스와 요청 종류, 결과 코드, 계정과 기기의 가명 ID가 남습니다. 영상과 Google 로그인 토큰은 이 서버를 거치지 않습니다.",
								"For built-in Instagram and TikTok connections, the authentication relay processes sign-in codes and tokens. Usage records include the service, request type, result code and pseudonymous account and device IDs. Videos and Google sign-in tokens do not pass through this relay.",
							)}
						</li>
					</ul>
					<p>
						<ExternalLink href="https://www.facebook.com/privacy/policy/">
							{tr("Meta 개인정보처리방침", "Meta Privacy Policy")}
						</ExternalLink>
						{" / "}
						<ExternalLink href="https://www.tiktok.com/legal/page/row/privacy-policy/en">
							{tr("TikTok 개인정보처리방침", "TikTok Privacy Policy")}
						</ExternalLink>
					</p>

					<h4>{tr("AI 작업실의 모델", "AI workspace models")}</h4>
					<ul>
						<li>
							{tr(
								"AI 작업실에서 나눈 대화와 답에 쓴 내용(프로젝트 정보, 연결한 채널의 지표, 저장한 레퍼런스와 메모, 받아 둔 공개 게시물, 적어 둔 말, 에이전트가 읽은 파일과 명령 결과, 첨부했거나 에이전트가 본 그림)을 고른 모델의 서비스로 보냅니다. 직접 등록한 모델 서버를 고르면 그 서버로 보냅니다.",
								"The AI workspace sends your conversation and what it uses to answer (project details, your connected channels’ metrics, saved references and your notes on them, public posts already on this device, your saved words, files and command results the agent reads, images you attach or the agent looks at) to the service of the model you choose. If you choose a model server you added, it goes to that server.",
							)}
						</li>
						<li>
							{tr(
								"ChatGPT로 로그인하면 OpenAI에 앱 이름과 이 기기의 Pi 설치 식별자를 보내고, 이름과 이메일 확인 권한(openid, profile, email)과 모델 사용 권한을 요청합니다. Fishcut은 받은 로그인 토큰과 그에 딸린 정보(클라이언트 ID, 권한 목록, 만료 시각)를 이 기기에 저장합니다.",
								"When you sign in with ChatGPT, Fishcut sends OpenAI the app’s name and an ID of this device’s Pi installation, and asks for permission to see your name and email (openid, profile, email) and to use models. Fishcut stores the sign-in tokens it receives and their details (client ID, granted permissions and expiry time) on this device.",
							)}
						</li>
						<li>
							{tr(
								"GitHub Copilot, Grok, Kimi, Meta로 로그인하면 그 서비스의 로그인 화면을 브라우저에서 엽니다. GitHub에는 프로필 읽기 권한(read:user), xAI(Grok)에는 이름과 이메일 확인 권한(openid, profile, email)과 모델 사용 권한을 요청합니다. Kimi와 Meta에는 앱 식별자만 보냅니다. GitHub, Kimi, Meta에 보내는 앱 식별자는 Fishcut이 아니라 그 회사 도구의 것이고, xAI에 보내는 식별자는 AI 작업실을 움직이는 Pi에 든 것입니다. GitHub Copilot은 계정에서 아직 켜지 않은 모델도 켭니다. Fishcut은 받은 로그인 토큰과 만료 시각을 이 기기에 저장하고, GitHub Copilot은 쓸 수 있는 모델 목록도 저장합니다.",
								"When you sign in with GitHub Copilot, Grok, Kimi or Meta, Fishcut opens that service’s sign-in page in your browser. It asks GitHub for permission to read your profile (read:user), and xAI (Grok) for permission to see your name and email (openid, profile, email) and to use models. It sends Kimi and Meta only an app ID. The app IDs sent to GitHub, Kimi and Meta are those of each company’s own tool, not Fishcut’s, and the one sent to xAI comes with Pi, the program that runs the AI workspace. For GitHub Copilot, it also turns on models that are not yet enabled in your account. Fishcut stores the sign-in tokens it receives and their expiry times on this device and, for GitHub Copilot, the list of models you can use.",
							)}
						</li>
					</ul>

					<h4>
						{tr(
							"제작 기능과 외부 서비스",
							"Creation tools and outside services",
						)}
					</h4>
					<ul>
						<li>
							{tr(
								"나레이션, 이미지와 영상을 만들고, 사진과 소리를 찾고, 레퍼런스를 분석할 때 필요한 내용을 그 일을 하는 서비스로 보냅니다. 읽을 문장, 프롬프트, 검색어, 영상 주소, 장면 그림, 소리가 든 영상 조각과 화질을 낮춘 전체 영상, 받아 적은 대사, 소리에서 뽑은 특징값이 여기에 들어갑니다. 에이전트에게 맡긴 일은 보낼 때마다 다시 묻지 않을 수 있습니다. 서비스마다 보내는 내용은 웹 개인정보처리방침에 있습니다.",
								"When you make narration, images or video, look for pictures and sounds, or analyze a reference, Fishcut sends what the task needs to the service that does it: the lines to read, prompts, search words, video links, frames, clips with sound, a lower-resolution copy of a whole video, its transcribed speech, and features computed from the sound. When you give the work to an agent, it may send without asking you each time. The online privacy policy lists what each service receives.",
							)}
						</li>
						<li>
							{tr(
								"Fishcut을 실행하는 동안 연결한 채널의 지표와 팔로우한 YouTube 계정의 공개 피드를 주기적으로 읽습니다. 화면에 보이는 게시물과 레퍼런스의 그림은 YouTube, TikTok, Instagram에서 받습니다.",
								"While running, Fishcut periodically reads your connected channels’ metrics and the public feeds of YouTube accounts you follow. Pictures of the posts and references on screen come from YouTube, TikTok and Instagram.",
							)}
						</li>
						<li>
							{tr(
								"AI 작업실을 쓰는 동안 연결한 모델 서비스의 새 모델 목록을 Pi의 서버(pi.dev)에서 받습니다. 어느 서비스인지, Pi와 Bun(앱을 움직이는 프로그램)의 버전, 운영체제와 CPU의 종류를 보내고 키나 로그인 정보, 대화는 보내지 않습니다. OpenRouter와 Radius처럼 계정마다 모델이 다른 서비스를 연결했으면, 쓸 수 있는 모델을 그 서비스의 키나 로그인 정보로 그 서비스에 묻습니다.",
								"While you use the AI workspace, Fishcut gets new model lists for your connected model services from Pi’s server (pi.dev). It sends which service it asks about, the versions of Pi and Bun (the program that runs the app), and the type of operating system and CPU, and never your keys, sign-ins or conversations. If you connected a service whose models differ by account, such as OpenRouter or Radius, it asks that service, with your key or sign-in for it, which models you can use.",
							)}
						</li>
						<li>
							{tr(
								"인증 중계 서버의 사용량 기록 말고는 사용 통계나 오류 보고서를 운영자에게 보내지 않습니다.",
								"Other than the authentication relay’s usage records, Fishcut sends no usage statistics or error reports to the operator.",
							)}
						</li>
					</ul>

					<h4>{tr("휴대폰과 다른 기기", "Phones and other devices")}</h4>
					<ul>
						<li>
							{tr(
								"같은 Wi-Fi에서 QR 코드로 연결한 휴대폰은 암호화되지 않은 연결(HTTP)로 접속하므로 신뢰하는 Wi-Fi에서만 쓰세요. 이 휴대폰에서는 프로젝트를 보고 편집하고 AI 작업실을 쓸 수 있습니다.",
								"A phone paired by QR code on the same Wi-Fi uses an unencrypted connection (HTTP), so use it only on Wi-Fi you trust. This phone can view and edit projects and use the AI workspace.",
							)}
						</li>
						<li>
							{tr(
								"Tailscale 주소로 열면 연결이 암호화됩니다. 로그인이 달라도 이 주소에 접속할 수 있는 기기는 모두 프로젝트를 보고 편집하고, 레퍼런스의 검색 기록과 후보, 팔로우한 계정을 볼 수 있습니다. AI 작업실과 지표는 이 Mac과 같은 Tailscale 로그인의 기기에만 열립니다.",
								"The Tailscale address is encrypted. Any device that can reach it, even with a different login, can view and edit projects and see reference searches, candidates and followed accounts. The AI workspace and metrics open only for devices with the same Tailscale login as this Mac.",
							)}
						</li>
						<li>
							{tr(
								"휴대폰과 다른 기기에서 보낸 대화도 이 Mac에 연결된 모델의 서비스로 갑니다. AI 작업실은 처음부터 켜져 있고 설정 > 휴대폰 연결에서 기기마다 끌 수 있습니다. 끈 Tailscale 기기에서는 지표도 볼 수 없습니다.",
								"What you send from a phone or another device also goes to the model services connected on this Mac. The AI workspace starts enabled; turn it off for a device in Settings > Phone connection. A Tailscale device you turn off cannot see metrics either.",
							)}
						</li>
						<li>
							{tr(
								"QR 코드로 연결한 휴대폰은 이름, 만료 시각과 연결한 Wi-Fi의 정보(이 Mac의 주소와 네트워크 식별값)를 이 Mac에 저장합니다. 연결을 해제하면 그 휴대폰의 기록을 지우고, 마지막으로 QR 코드를 띄웠을 때의 Wi-Fi 정보는 남습니다. 같은 로그인의 Tailscale 기기는 기기 ID, 이름, 로그인, 처음과 마지막으로 연 시각을 저장합니다.",
								"For a phone paired by QR code, this Mac stores its name, its expiry time and the Wi-Fi it paired on (this Mac’s address and a network identifier). Disconnecting the phone deletes its record; the details of the Wi-Fi in use when you last showed a QR code remain. For a Tailscale device with the same login, it stores the device ID, name, login, and when it first and last connected.",
							)}
						</li>
						<li>
							{tr(
								"이 컴퓨터에 설치된 Claude Code를 연결하면, Claude를 고른 대화에서 Fishcut이 Claude Code를 실행합니다. 대화와 답에 쓴 내용은 Claude Code가 자기가 로그인한 계정으로 Anthropic에 보내고, 클라우드 공급자로 설정했으면 그 공급자에 보냅니다. Claude Code에는 앱 이름과 버전도 알립니다. Fishcut은 Claude Code의 로그인 정보를 읽거나 저장하지 않고, 설치된 버전과 로그인 방식(구독 이름)만 확인합니다. Claude Code는 이 기기의 자기 폴더에 대화 기록을 따로 남깁니다.",
								"When you connect the Claude Code installed on this computer, Fishcut runs it for the conversations where you choose Claude. Claude Code sends your conversation and what it uses to answer to Anthropic with the account it is signed in to, or to the cloud provider it is set up with. Fishcut also tells Claude Code the app’s name and version. Fishcut never reads or stores Claude Code’s sign-in: it checks only the installed version and how it is signed in (the plan’s name). Claude Code keeps its own record of the conversation in its folder on this device.",
							)}
						</li>
					</ul>

					<h4>{tr("기기에 저장하는 정보", "Data on this device")}</h4>
					<ul>
						<li>
							{tr(
								"로그인 토큰과 앱에 등록한 API 키는 macOS 키체인에 저장합니다. AI 작업실의 모델 연결(구독 로그인 토큰과 모델 서비스의 API 키)은 이 기기의 Pi 설정 파일에 저장합니다. Instagram은 페이지 토큰을 저장하며 음원이나 해시태그 검색을 선택하면 Facebook 사용자 토큰도 저장합니다. 로컬 편집기 창은 세션 쿠키로 이 기기의 데몬에 연결합니다.",
								"The macOS keychain holds sign-in tokens and API keys saved in the app. Model connections for the AI workspace (subscription sign-in tokens and model API keys) are stored in Pi’s settings file on this device. Instagram saves a Page token and, if you choose audio or hashtag search, a Facebook User token. The local editor uses a session cookie to connect to the daemon on this device.",
							)}
						</li>
						<li>
							{tr(
								`Fishcut 데이터 폴더에 계정 정보, 게시 글과 예약, 게시 기록, 지표와 분석을 저장합니다. YouTube 지표와 분석, Instagram 댓글 글은 읽은 지 ${YOUTUBE_READ_DAYS}일이 지나면 정리 대상입니다. AI 작업실의 대화에 남은 지표는 이 정리에 들어가지 않습니다.`,
								`Fishcut stores account details, copy, schedules, publish records, metrics and analysis in its data folder. YouTube metrics and analysis and Instagram comment text expire ${YOUTUBE_READ_DAYS} days after retrieval. This does not cover metrics that remain in AI workspace conversations.`,
							)}
						</li>
						<li>
							{tr(
								"AI 에이전트에게 지표가 필요한 질문이나 일을 맡기면 에이전트가 지표를 읽고, 그 모델의 서비스가 읽은 내용을 받습니다. Fishcut은 토큰을 에이전트에 넘기지 않습니다. 다만 권한 모드를 YOLO로 바꾸거나 프로젝트 밖의 파일과 명령을 허용한 에이전트, CLI로 호출한 에이전트는 모델 연결 정보를 포함해 이 Mac의 다른 파일을 읽을 수 있습니다.",
								"If you give an AI agent a question or task that needs your metrics, it reads them and its model’s service receives what it reads. Fishcut does not pass tokens to agents. However, an agent can read other files on this Mac, including your model connections, if you set the permission mode to YOLO, allow files and commands outside the project, or run the agent through the CLI.",
							)}
						</li>
						<li>
							{tr(
								`검색 기록, 적어 둔 말(다시 보려고 남긴 검색어), 영상 후보의 링크와 메모도 저장합니다. 검색 기록과 저장하지 않은 후보는 ${DISCOVERY_UNSAVED_DAYS}일이 지나면 지우고, 팔로우한 계정의 후보는 계정마다 최근 ${FOLLOW_KEEP_PER_ACCOUNT}개를 둡니다. 적어 둔 말은 지울 때까지 남습니다. API에서 받은 후보 정보는 ${DISCOVERY_API_DATA_DAYS}일 안에 다시 읽지 않으면 정리 대상입니다.`,
								`Search history, saved words (searches you keep to look at again), candidate links and notes are also stored. Fishcut deletes searches, and candidates you have not saved, after ${DISCOVERY_UNSAVED_DAYS} days, and keeps the latest ${FOLLOW_KEEP_PER_ACCOUNT} candidates of each account you follow. Saved words stay until you remove them. Candidate fields from APIs expire after ${DISCOVERY_API_DATA_DAYS} days unless refreshed.`,
							)}
						</li>
					</ul>
					<h4>{tr("연결 해제와 삭제", "Disconnecting and deleting data")}</h4>
					<ul>
						<li>
							{tr(
								"설정 > 게시에서 연결 해제 방법을 확인하세요. 연결을 해제하면 이 기기에서 채널 토큰과 채널에 저장한 기본값(설명, 태그 등)을 삭제하고 대기 중인 게시 예약을 취소합니다. YouTube와 TikTok에는 권한 취소를 요청합니다. Instagram 권한은 Facebook 설정에서 직접 취소하세요. 이미 게시한 영상이나 YouTube에서 예약한 공개 시각은 바뀌지 않습니다.",
								"See Settings > Publishing for disconnect instructions. Disconnecting removes the channel token and the defaults saved for the channel, such as its description and tags, and cancels waiting Fishcut uploads. Fishcut requests revocation for YouTube and TikTok. Revoke Instagram access in Facebook settings. Existing posts and releases scheduled on YouTube are unaffected.",
							)}
						</li>
						<li>
							{tr(
								`같은 계정으로 다시 연결할 때 복원할 게시 기록과 분석은 YouTube ${PRESERVE_DAYS.youtube}일, Instagram ${PRESERVE_DAYS.instagram}일, TikTok ${PRESERVE_DAYS.tiktok}일 동안 보존합니다. YouTube에서 읽은 지 ${YOUTUBE_READ_DAYS}일이 지난 지표는 그 안에서도 지웁니다. Instagram 댓글 글은 보존하지 않습니다. 계정 정보가 없는 채널의 데이터는 바로 지웁니다.`,
								`For recovery on reconnecting the same account, Fishcut keeps publish records and analysis for ${PRESERVE_DAYS.youtube} days for YouTube, ${PRESERVE_DAYS.instagram} for Instagram and ${PRESERVE_DAYS.tiktok} for TikTok. The ${YOUTUBE_READ_DAYS}-day limit on YouTube metrics still applies. Instagram comment text and data for channels with no account ID are excluded from recovery.`,
							)}
						</li>
						<li>
							{tr(
								"기한이 지나면 데몬을 시작하거나 관련 데이터를 읽을 때 정리합니다. 기기가 꺼져 있거나 잠자기 중이면 정리가 늦어질 수 있습니다. 직접 등록한 API 키와 TikTok Business 토큰은 설정 > API 키에서 별도로 지우세요.",
								"Cleanup runs on daemon startup or when reading the relevant data. Shutdown or sleep can delay cleanup. Remove manually entered API keys and TikTok Business tokens separately in Settings > API keys.",
							)}
						</li>
						<li>
							{tr(
								"AI 작업실의 모델 연결은 설정 > 모델과 연결에서 해제합니다. 해제하면 이 기기에서 지웁니다. ChatGPT로 로그인한 연결이면 OpenAI에도 권한 취소를 요청합니다. 그 밖의 서비스의 권한은 그 서비스의 계정 설정에서 직접 취소하세요. Claude Code의 연결을 해제하면 Fishcut은 Claude Code를 더 실행하지 않고, Claude Code의 로그인과 대화 기록은 그대로 둡니다.",
								"Disconnect AI workspace models in Settings > Models and connections. This deletes the connection from this device. If the connection was made by signing in with ChatGPT, Fishcut also asks OpenAI to revoke access. For other services, revoke access in that service’s account settings. Disconnecting Claude Code stops Fishcut from running it and leaves its sign-in and records as they are.",
							)}
						</li>
						<li data-testid="policy-delete-conversations">
							{cli.withMenuNote(
								tr(
									`AI 작업실의 대화는 자동으로 지우지 않습니다. 지우려면 앱을 닫고 터미널에서 ${cli.command("stop")}을 실행한 뒤 Fishcut 데이터 폴더(기본 ~/.fishcut)의 pi-sessions 폴더를 지우세요. Claude Code가 답한 대화는 Claude Code의 폴더(기본 ~/.claude/projects)에도 남으므로 거기서도 지워야 합니다. 모델의 서비스로 이미 보낸 대화는 그 서비스에서 관리합니다.`,
									`Fishcut does not delete AI workspace conversations by itself. To delete them, quit the app, run ${cli.command("stop")} in Terminal and delete the pi-sessions folder in the Fishcut data folder (~/.fishcut by default). Conversations that Claude Code answered are also kept in its own folder (~/.claude/projects by default), so delete them there too. Conversations already sent to a model’s service are managed by that service.`,
								),
							)}
						</li>
						<li>
							{tr(
								"내 목소리로 등록한 녹음과 대본도 자동으로 지우지 않습니다. 목소리 폴더(기본 ~/.local/share/tts/voices)에서 그 목소리의 폴더를 지우세요.",
								"Recordings and scripts you register as your own voice are not deleted automatically either. Delete that voice’s folder in the voices folder (~/.local/share/tts/voices by default).",
							)}
						</li>
						<li>
							{tr(
								"TikTok Business는 설정 > 게시에서 계정 영상 분석과 광고주 인기 영상 검색을 따로 연결합니다. 인증 중계 서버가 승인과 권한 취소를 처리하며 연결 정보는 키체인에 저장합니다. 이 기기에서만 지우면 TikTok에 권한이 남습니다.",
								"In Settings > Publishing, connect TikTok Business video insights and advertiser trend search separately. The authentication relay handles authorization and revocation. The keychain stores the grants. Local removal leaves access enabled on TikTok.",
							)}
						</li>
						<li>
							{tr(
								"Drive 연결 해제는 이 기기의 토큰과 계정 정보만 지웁니다. Drive의 파일과 링크 공유는 직접 관리하세요. Google 접근 권한은 다음 페이지에서 취소할 수 있습니다.",
								"Disconnecting Drive removes only the local Drive token and account details. Manage copies and link sharing in Drive. You can revoke Google access here.",
							)}{" "}
							<ExternalLink href={GOOGLE_PERMISSIONS_URL}>
								{tr(
									"Google 계정의 앱 권한 페이지",
									"Google Account permissions",
								)}
							</ExternalLink>
						</li>
					</ul>
				</article>
			</SettingCard>
		</div>
	);
}
