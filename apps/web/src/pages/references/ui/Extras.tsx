// The second row of buttons: what can be done with the choice above (the followed accounts, a creator, a searched or
// kept word).
import {
	INSTAGRAM_HASHTAG_PROVIDER,
	INSTAGRAM_HASHTAG_QUOTA,
	INSTAGRAM_HASHTAG_WINDOW_DAYS,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import { BROWSE_LIMITS, browseWord } from "@fishcut/core/discovery/browse";
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import { accountReadLine, refreshButton } from "@/entities/reference";
import type { ProviderState } from "@/shared/api";
import { dayClockText, errorMessage, openSettings } from "@/shared/lib";
import { Button, buttonClass } from "@/shared/ui";
import type { SearchService } from "../lib/search.ts";
import { Chip } from "./Chips.tsx";
import s from "./references.module.css";

const LOCAL_ONLY = "서비스에서 실제로 팔로우하지 않고 이 앱에만 등록합니다";

export function AccountChips({
	accounts,
	picked,
	busy,
	onPick,
	onRefreshFeeds,
}: {
	accounts: readonly FollowedAccountView[];
	picked: string | undefined;
	busy: boolean;
	onPick(account: FollowedAccountView | null): void;
	onRefreshFeeds(): void;
}) {
	if (accounts.length === 0)
		return (
			<p className={s.hint} data-testid="references-no-account">
				팔로우한 계정이 없습니다. 위 칸에 채널이나 프로필 링크를 붙이세요.{" "}
				{LOCAL_ONLY}.
			</p>
		);
	const account = accounts.find((a) => a.id === picked);
	return (
		<>
			<div className={s.chips} data-testid="references-accounts">
				{accounts.map((a) => (
					<Chip
						key={a.id}
						pressed={a.id === picked}
						count={a.candidates}
						hint={accountReadLine(a)}
						testId={`follow-account-${a.id}`}
						onPress={() => onPick(a.id === picked ? null : a)}
					>
						{a.name ?? a.account_id}
					</Chip>
				))}
				<Chip
					disabled={busy}
					hint="YouTube 채널 피드를 읽습니다. Instagram 계정은 계정을 골라 새로 고침을 눌러야 읽습니다"
					testId="references-refresh-feeds"
					onPress={onRefreshFeeds}
				>
					새로 고침
				</Chip>
			</div>
			{account && <AccountLine account={account} />}
		</>
	);
}

function AccountLine({ account }: { account: FollowedAccountView }) {
	return (
		<div className={s.line} data-testid="references-account">
			<span data-testid={`follow-read-${account.id}`}>
				{accountReadLine(account)}
			</span>
			{account.error && (
				<span role="alert" className={s.alert}>
					{errorMessage(account.error)}
				</span>
			)}
			<a
				href={account.profile_url}
				className={buttonClass()}
				target="_blank"
				rel="noopener noreferrer"
				data-testid={`follow-open-${account.id}`}
			>
				프로필 열기
			</a>
		</div>
	);
}

/** What the picked account can do: read it now, or stop following it. */
export function AccountActions({
	account,
	busy,
	onRefresh,
	onUnfollow,
}: {
	account: FollowedAccountView;
	busy: boolean;
	onRefresh(): void;
	onUnfollow(): void;
}) {
	const refresh = refreshButton(account);
	return (
		<div className={s.line}>
			<Button
				disabled={busy || refresh.disabled}
				focusableWhenDisabled
				title={refresh.hint ?? undefined}
				data-testid={`follow-refresh-${account.id}`}
				onClick={onRefresh}
			>
				{refresh.label}
			</Button>
			<Button
				disabled={busy}
				focusableWhenDisabled
				data-testid={`follow-remove-${account.id}`}
				onClick={onUnfollow}
			>
				팔로우 해제
			</Button>
			{refresh.hint && <span className={s.hint}>{refresh.hint}</span>}
		</div>
	);
}

export function CreatorActions({
	name,
	followed,
	followable,
	busy,
	onDrop,
	onFollow,
	onUnfollow,
}: {
	name: string;
	followed: boolean;
	followable: boolean;
	busy: boolean;
	onDrop(): void;
	onFollow(): void;
	onUnfollow(): void;
}) {
	return (
		<div className={s.chips} data-testid="references-creator">
			<Chip testId="references-creator-drop" onPress={onDrop}>
				{name} 빼기
			</Chip>
			{followed ? (
				<Chip disabled={busy} onPress={onUnfollow}>
					팔로우 해제
				</Chip>
			) : followable ? (
				<Chip
					disabled={busy}
					hint={LOCAL_ONLY}
					testId="references-creator-follow"
					onPress={onFollow}
				>
					팔로우
				</Chip>
			) : null}
		</div>
	);
}

const SOURCES = [
	{
		service: "instagram",
		provider: INSTAGRAM_HASHTAG_PROVIDER,
		label: "Instagram 해시태그로도 찾기",
		hint: `해시태그 한 개를 읽습니다. ${INSTAGRAM_HASHTAG_WINDOW_DAYS}일에 새 태그 ${INSTAGRAM_HASHTAG_QUOTA}개까지`,
		connect:
			"Instagram 해시태그로 찾으려면 설정에서 Instagram 채널을 연결하세요.",
	},
	{
		service: "tiktok",
		provider: TIKTOK_TRENDS_PROVIDER,
		label: "TikTok 인기 영상에서도 찾기",
		hint: "인기 해시태그 한 개나 *로 찾습니다. 영상별 지표는 없습니다",
		connect:
			"TikTok 인기 영상에서 찾으려면 설정에서 TikTok Business를 연결하세요.",
	},
] as const;

export function SearchActions({
	word,
	kept,
	providers,
	ran,
	days,
	country,
	onCountry,
	busy,
	onKeep,
	onAlso,
	onClear,
}: {
	/** The searched words. */
	word: string;
	/** The word is already one of the kept words. */
	kept: boolean;
	providers: readonly ProviderState[];
	/** The screen's period; unset for all of it. */
	days: number | undefined;
	/** Where it has been searched already. */
	ran: readonly SearchService[];
	country: string;
	onCountry(code: string): void;
	busy: boolean;
	onKeep(): void;
	onAlso(service: SearchService): void;
	onClear(): void;
}) {
	const youtube = providers.find((p) => p.id.startsWith("youtube"));
	// the daemon keeps shorter words than it searches
	const long = browseWord(word) === undefined;
	const sources = SOURCES.map((source) => ({
		...source,
		state: providers.find((p) => p.id === source.provider),
	}));
	return (
		<>
			<div className={s.chips} data-testid="references-search-actions">
				{!kept && (
					<Chip
						disabled={busy || long}
						hint={
							long
								? `남겨 두는 말은 ${BROWSE_LIMITS.word}자까지입니다`
								: "다음에도 단추로 보이고, 전체에서 먼저 나옵니다"
						}
						testId="references-keep-word"
						onPress={onKeep}
					>
						이 말 남겨 두기
					</Chip>
				)}
				{sources.map(({ service, label, hint, state }) =>
					state?.state === "ready" && !ran.includes(service) ? (
						<Chip
							key={service}
							// TikTok's trends go back a month at most, whatever longer period the screen shows
							hint={
								service === "tiktok" && days !== 7 && days !== 30
									? `${hint}. 최근 30일`
									: hint
							}
							disabled={
								busy || (service === "tiktok" && !/^[A-Z]{2}$/.test(country))
							}
							testId={`references-also-${service}`}
							onPress={() => onAlso(service)}
						>
							{label}
						</Chip>
					) : null,
				)}
				{sources.some(
					(x) => x.service === "tiktok" && x.state?.state === "ready",
				) && (
					<input
						className={s.country}
						aria-label="TikTok 국가 코드"
						title="TikTok 국가 코드 두 글자"
						value={country}
						maxLength={2}
						onChange={(event) => onCountry(event.target.value.toUpperCase())}
					/>
				)}
				<Chip testId="references-clear-search" onPress={onClear}>
					검색 지우기
				</Chip>
			</div>
			{youtube && youtube.state !== "ready" && (
				<p className={s.line} role="status" data-testid="references-youtube">
					<span>
						{youtube.state === "key_missing"
							? "YouTube 키가 없습니다."
							: youtube.state === "cooldown" && youtube.retry_at
								? `${youtube.name} 검색 한도를 넘었습니다. ${dayClockText(youtube.retry_at)}부터 다시 검색합니다.`
								: `${youtube.name}을 지금 쓸 수 없습니다.`}
					</span>
					{youtube.state === "key_missing" && (
						<Button
							data-testid="references-key-setting"
							onClick={() =>
								openSettings("keys", youtube.key_name ?? undefined)
							}
						>
							API 키 설정
						</Button>
					)}
				</p>
			)}
			{sources.some((x) => x.state && x.state.state !== "ready") && (
				<div className={s.line} data-testid="references-connect">
					{sources.map(({ service, connect, state }) =>
						state && state.state !== "ready" ? (
							<span key={service}>
								{state.state === "cooldown" && state.retry_at
									? `${state.name} 검색 한도를 넘었습니다. ${dayClockText(state.retry_at)}부터 다시 검색합니다.`
									: connect}
							</span>
						) : null,
					)}
					<Button onClick={() => openSettings("publishing")}>게시 설정</Button>
				</div>
			)}
		</>
	);
}
