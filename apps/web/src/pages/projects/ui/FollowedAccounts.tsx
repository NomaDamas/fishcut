// The "팔로우 계정" tab of 레퍼런스 찾기 (glossary 팔로우 계정, #1650): a form to follow an account by its profile link,
// and one row per followed account with its last read, its new videos, an open link and the account's own refresh.
// The rows never read by themselves: YouTube is read by the daemon, Instagram only by the button here (one call), TikTok
// not at all. The words say that, because the person decides when an Instagram call is made.
import {
	type DiscoveryCandidate as Candidate,
	INSTAGRAM_HASHTAG_PROVIDER,
	INSTAGRAM_HASHTAG_RECENT_SOURCE,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import {
	type FollowedAccountView,
	INSTAGRAM_FOLLOW_PROVIDER,
	numbersSource,
	YOUTUBE_FEED_PROVIDER,
} from "@fishcut/core/discovery/follow";
import { useState } from "react";
import { dayClockText, errorMessage, serviceName } from "@/shared/lib";
import { Button, buttonClass } from "@/shared/ui";

export type AccountView = FollowedAccountView;

/** Who read this account and when: one line under its name. */
export function accountReadLine(a: AccountView): string {
	if (a.platform === "tiktok")
		return a.checked_at
			? `마지막으로 직접 확인함 ${dayClockText(a.checked_at)}`
			: "아직 확인하지 않음";
	if (!a.checked_at) return "아직 읽지 않음";
	return `${dayClockText(a.checked_at)}에 읽음 · 새 영상 ${a.added}개`;
}

/** What the account's own button says, and whether it can be pressed. */
export function refreshButton(a: AccountView): {
	label: string;
	disabled: boolean;
	hint: string | null;
} {
	if (a.platform === "tiktok")
		return {
			label: "확인함으로 표시",
			disabled: false,
			hint: "TikTok은 다른 계정의 영상을 읽을 수 없습니다. 열어서 본 뒤 새 영상은 링크를 넣어 가져오세요",
		};
	if (a.platform === "instagram")
		return {
			label: "새로 고침 (Instagram 1회 호출)",
			disabled: !a.ready,
			hint: a.ready
				? "누를 때만 Instagram에 한 번 묻습니다. 프로페셔널(비즈니스, 크리에이터) 계정만 읽힙니다"
				: "Instagram 연결이 필요합니다(설정의 게시 채널)",
		};
	return {
		label: "새로 고침",
		disabled: false,
		hint: "YouTube 채널 피드를 읽습니다. 데몬이 켜져 있으면 6시간마다 스스로 읽습니다",
	};
}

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
	readOnly = false,
	accounts,
	selected,
	busy,
	onSelect,
	onFollow,
	onRefresh,
	onUnfollow,
	notice,
}: {
	/** The list was read: only then does an empty one mean that no account is followed. */
	read?: boolean;
	/** The remote address (#2150): the list and the profile links only, no form and no button that writes. */
	readOnly?: boolean;
	accounts: AccountView[];
	selected: string | null;
	busy: boolean;
	onSelect(id: string): void;
	onFollow(link: string): Promise<boolean>;
	onRefresh(account: AccountView): void;
	onUnfollow(account: AccountView): void;
	/** What the last action did. */
	notice: string;
}) {
	const [link, setLink] = useState("");
	return (
		<div className="discovery-follow" data-testid="follow-accounts">
			{!readOnly && (
				<form
					className="discovery-controls"
					onSubmit={(e) => {
						e.preventDefault();
						if (!link.trim()) return;
						void onFollow(link.trim()).then((ok) => {
							if (ok) setLink("");
						});
					}}
				>
					<label className="discovery-query">
						계정 링크
						<input
							type="text"
							aria-label="팔로우할 계정 링크"
							data-testid="follow-link"
							value={link}
							onChange={(e) => setLink(e.target.value)}
							placeholder="YouTube 채널, Instagram, TikTok 프로필 링크"
						/>
					</label>
					<Button
						variant="primary"
						type="submit"
						disabled={busy || !link.trim()}
						data-testid="follow-add"
					>
						팔로우
					</Button>
				</form>
			)}
			<p className="dim">
				서비스에서 실제로 팔로우하지 않고 이 앱에만 등록합니다. YouTube는 공개
				채널 피드를 읽고, Instagram은 연결한 계정으로 새로 고침을 누를 때만
				읽고, TikTok은 읽을 수 없습니다.
			</p>
			{notice && (
				<p className="dim" role="status" data-testid="follow-notice">
					{notice}
				</p>
			)}
			{read && accounts.length === 0 && (
				<p className="dim">팔로우한 계정 없음</p>
			)}
			<ul className="discovery-accounts">
				{accounts.map((a) => {
					const refresh = refreshButton(a);
					return (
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
								{!readOnly && (
									<>
										<Button
											disabled={busy || refresh.disabled}
											title={refresh.hint ?? undefined}
											data-testid={`follow-refresh-${a.id}`}
											onClick={() => onRefresh(a)}
										>
											{refresh.label}
										</Button>
										<Button
											disabled={busy}
											data-testid={`follow-remove-${a.id}`}
											onClick={() => onUnfollow(a)}
										>
											팔로우 해제
										</Button>
									</>
								)}
							</div>
							{!readOnly && refresh.hint && (
								<small className="dim">{refresh.hint}</small>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
