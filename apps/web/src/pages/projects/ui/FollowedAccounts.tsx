// The "팔로우 계정" tab of the remote address' 레퍼런스 찾기 (glossary 팔로우 계정, #1650): one row per followed account
// with its last read, its new videos and an open link. Nothing here follows or reads; an allowed phone's page
// (`PhoneDiscovery.tsx`) does, with the same words (`entities/reference`).
import {
	type DiscoveryCandidate as Candidate,
	INSTAGRAM_HASHTAG_PROVIDER,
	INSTAGRAM_HASHTAG_RECENT_SOURCE,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import {
	INSTAGRAM_FOLLOW_PROVIDER,
	numbersSource,
	YOUTUBE_FEED_PROVIDER,
} from "@fishcut/core/discovery/follow";
import {
	type AccountView,
	accountReadLine,
	refreshButton,
} from "@/entities/reference";
import { errorMessage, serviceName } from "@/shared/lib";
import { buttonClass } from "@/shared/ui";

export { type AccountView, accountReadLine, refreshButton };

/** Whose numbers a candidate shows. The feed and Instagram are not "외부 관측" (an agent's or a person's own research). */
export function numbersFrom(c: Candidate): string {
	const { external, source } = numbersSource(c);
	if (external) return "외부 관측";
	if (
		source === INSTAGRAM_FOLLOW_PROVIDER ||
		source === INSTAGRAM_HASHTAG_PROVIDER
	)
		return "Instagram";
	return source === YOUTUBE_FEED_PROVIDER ? "YouTube 피드" : "YouTube";
}

/** The source line of the detail pane. */
export function sourceLabel(c: Candidate): string {
	if (c.evidence.source === TIKTOK_TRENDS_PROVIDER && !c.api_data)
		return "TikTok 인기 영상";
	if (c.api_data?.provider === INSTAGRAM_HASHTAG_PROVIDER)
		return c.evidence.source === INSTAGRAM_HASHTAG_RECENT_SOURCE
			? "Instagram 해시태그 최신 게시물"
			: "Instagram 해시태그 인기 게시물";
	if (c.api_data)
		return c.api_data.provider === INSTAGRAM_FOLLOW_PROVIDER
			? "Instagram 비즈니스 디스커버리"
			: c.api_data.provider === "youtube-data-api"
				? "YouTube Data API"
				: c.api_data.provider;
	return c.evidence.source === YOUTUBE_FEED_PROVIDER
		? "YouTube 채널 피드"
		: "가져온 링크";
}

export function FollowedAccounts({
	read = true,
	accounts,
	selected,
	onSelect,
}: {
	/** The list was read: only then does an empty one mean that no account is followed. */
	read?: boolean;
	accounts: AccountView[];
	selected: string | null;
	onSelect(id: string): void;
}) {
	return (
		<div className="discovery-follow" data-testid="follow-accounts">
			<p className="dim">
				서비스에서 실제로 팔로우하지 않고 이 앱에만 등록합니다. YouTube는 공개
				채널 피드를 읽고, Instagram은 연결한 계정으로 새로 고침을 누를 때만
				읽고, TikTok은 읽을 수 없습니다.
			</p>
			{read && accounts.length === 0 && (
				<p className="dim">팔로우한 계정 없음</p>
			)}
			<ul className="discovery-accounts">
				{accounts.map((a) => (
					<li
						key={a.id}
						data-testid={`follow-account-${a.id}`}
						data-platform={a.platform}
					>
						<button
							type="button"
							className="discovery-account"
							aria-pressed={selected === a.id}
							onClick={() => onSelect(a.id)}
						>
							<strong>{a.name ?? a.account_id}</strong>
							<span>
								{serviceName(a.platform)} · {a.account_id}
							</span>
							<small data-testid={`follow-read-${a.id}`}>
								{accountReadLine(a)}
								{a.candidates ? ` · 후보 ${a.candidates}개` : ""}
							</small>
							{a.error && (
								<small role="alert" className="reference-error">
									{errorMessage(a.error)}
								</small>
							)}
						</button>
						<div className="discovery-account-actions">
							<a
								href={a.profile_url}
								className={buttonClass()}
								target="_blank"
								rel="noopener noreferrer"
								data-testid={`follow-open-${a.id}`}
							>
								프로필 열기
							</a>
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
