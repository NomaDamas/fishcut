// 레퍼런스 찾기 on a phone the Mac allowed (#2717): one field for a search or a video's link, the candidates in two columns,
// the followed accounts, and a candidate's sheet. It does what the Mac's page does (`model/use-discovery.ts`), laid out
// for a finger. Nothing here reads a dataset: a device is refused.
import type {
	DiscoveryCandidateView as Candidate,
	DiscoveryPlatform,
} from "@fishcut/core/discovery";
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import { type FormEvent, useRef, useState } from "react";
import { errorMessage, serviceName, useStartsOver } from "@/shared/lib";
import {
	BackIcon,
	buttonClass,
	ChevronRightIcon,
	LoaderIcon,
	PhoneButton,
	PhoneRow,
	SearchIcon,
	Skeleton,
	SkeletonCards,
	SkeletonRows,
	Tabs,
	usePhoneNotice,
} from "@/shared/ui";
import {
	cardLine,
	commaWords,
	fieldText,
	providerLine,
	UNSUPPORTED_LINK,
} from "../lib/phone-references.ts";
import type { PhoneVideo } from "../lib/phone-videos.ts";
import { MAC_UNREACHABLE } from "../model/phone-takes.tsx";
import { useDiscovery } from "../model/use-discovery.ts";
import { usePhonePictures } from "../model/use-phone-pictures.ts";
import { accountReadLine, refreshButton } from "./FollowedAccounts.tsx";
import { PhoneCandidateSheet } from "./PhoneCandidateSheet.tsx";
import s from "./PhoneDiscovery.module.css";
import { PhoneThumb } from "./PhoneThumb.tsx";

const PLATFORMS: readonly [DiscoveryPlatform, string][] = [
	["youtube", "YouTube"],
	["instagram", "Instagram 해시태그"],
	["tiktok", "TikTok 인기 영상"],
];

type Tab = "found" | "saved" | "accounts";

/** One read of the lists can be 100 KB, and nothing changes here while no search runs but by the person's own hand. */
const REST_MS = 15_000;

export function PhoneDiscovery({ videos }: { videos: readonly PhoneVideo[] }) {
	const d = useDiscovery({
		readOnly: false,
		offline: MAC_UNREACHABLE,
		restMs: REST_MS,
	});
	const pictures = usePhonePictures();
	const notify = usePhoneNotice();
	const tab: Tab = d.tab === "datasets" ? "found" : d.tab;
	/** The text of the search field has been sent (the last search comes back into it as sent) and nobody is at it again. */
	const [sent, setSent] = useState(true);
	const [badLink, setBadLink] = useState(false);
	const [accountLink, setAccountLink] = useState("");
	const field = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	useStartsOver(list, d.accountId);
	const composing = useRef(false);

	const say = (words: string | null) => {
		if (words) notify({ text: commaWords(words) });
	};
	const typed = fieldText(d.query);
	const stopped =
		d.search?.status === "failed" || d.search?.status === "canceled";
	const unsent = typed.kind !== "empty" && (!sent || stopped);

	async function find(event: FormEvent) {
		event.preventDefault();
		if (composing.current || typed.kind === "empty") return;
		if (typed.kind === "unsupported") return setBadLink(true);
		if (typed.kind === "video") {
			if (d.busy) return;
			field.current?.blur();
			if (await d.importLink(false, typed.url)) d.setQuery("");
			return;
		}
		if (d.cannotSearch) return;
		field.current?.blur();
		setSent(true);
		// the period the Mac's page starts with; a phone asks for none
		const period = d.platform === "tiktok" ? "week" : "all";
		if (!(await d.start(typed.query, d.platform, period))) setSent(false);
	}
	async function follow(event: FormEvent) {
		event.preventDefault();
		const link = accountLink.trim();
		if (composing.current || !link || d.busy) return;
		field.current?.blur();
		const words = await d.follow(link);
		if (words) setAccountLink("");
		say(words);
	}
	const open = (candidate: Candidate) => {
		d.setError(null);
		d.choose(candidate);
	};
	const ime = {
		onCompositionStart: () => {
			composing.current = true;
		},
		onCompositionEnd: () => {
			composing.current = false;
		},
		onKeyDown: (event: {
			key: string;
			keyCode: number;
			nativeEvent: { isComposing: boolean };
			preventDefault(): void;
		}) => {
			// Enter that ends a Korean syllable sends nothing
			if (
				event.key === "Enter" &&
				(composing.current ||
					event.nativeEvent.isComposing ||
					event.keyCode === 229)
			)
				event.preventDefault();
		},
	};

	const line = providerLine(d.platform, d.provider, d.providers.length > 0);
	const running = d.search?.status === "running";
	const noResult =
		d.search?.status === "completed" && d.results.length === 0
			? d.search.query
			: undefined;
	// an open sheet says what failed itself: the page under it cannot be read then
	const errors = [
		d.selected ? null : d.error,
		tab === "found" && d.search?.status === "failed" ? d.search.error : null,
		d.storeError && `저장 파일을 읽지 못해 옮겼습니다: ${d.storeError}`,
	].filter((text): text is string => !!text);
	const account = d.accounts.find((a) => a.id === d.accountId);

	const grid = (candidates: readonly Candidate[]) => (
		<>
			{pictures.rests && (
				<p className={s.line} role="status">
					{pictures.rests}
				</p>
			)}
			<ul className={s.grid}>
				{candidates.map((c) => (
					<li key={c.id}>
						<button
							type="button"
							className={s.card}
							aria-haspopup="dialog"
							data-candidate-id={c.id}
							onClick={() => open(c)}
						>
							<PhoneThumb
								className={s.thumb}
								candidate={c}
								pictures={pictures}
							/>
							<strong>{c.title}</strong>
							<small>{cardLine(c)}</small>
						</button>
					</li>
				))}
			</ul>
		</>
	);

	return (
		<>
			{tab === "accounts" ? (
				<form className={s.field} onSubmit={(e) => void follow(e)}>
					<label>
						<input
							ref={field}
							type="text"
							inputMode="url"
							enterKeyHint="go"
							autoCapitalize="none"
							autoCorrect="off"
							spellCheck={false}
							aria-label="팔로우할 계정 링크"
							placeholder="팔로우할 계정 링크"
							value={accountLink}
							onChange={(e) => setAccountLink(e.currentTarget.value)}
							{...ime}
						/>
					</label>
					<PhoneButton
						type="submit"
						variant="primary"
						disabled={d.busy || !accountLink.trim()}
					>
						팔로우
					</PhoneButton>
				</form>
			) : (
				<form className={s.field} onSubmit={(e) => void find(e)}>
					<label>
						<SearchIcon size={18} />
						<input
							ref={field}
							type="search"
							inputMode="search"
							enterKeyHint="search"
							autoCapitalize="none"
							aria-label="검색어나 영상 링크"
							placeholder="검색어나 영상 링크"
							value={d.query}
							// the same words can be sent again
							onFocus={() => setSent(false)}
							onChange={(e) => {
								d.setQuery(e.currentTarget.value);
								setSent(false);
								setBadLink(false);
							}}
							{...ime}
						/>
					</label>
					{unsent && (
						<PhoneButton
							type="submit"
							variant="primary"
							disabled={typed.kind === "search" ? d.cannotSearch : d.busy}
						>
							찾기
						</PhoneButton>
					)}
				</form>
			)}
			{tab !== "accounts" && (
				<>
					{badLink && (
						<p className={s.badLink} role="alert">
							{UNSUPPORTED_LINK}
						</p>
					)}
					<fieldset className={s.platforms} aria-label="검색 플랫폼">
						{PLATFORMS.map(([id, name]) => (
							<button
								type="button"
								key={id}
								aria-pressed={d.platform === id}
								onClick={() => {
									d.setPlatform(id);
									setSent(false);
								}}
							>
								{name}
							</button>
						))}
					</fieldset>
					{line && (
						<p className={s.line} role="status">
							{line}
						</p>
					)}
				</>
			)}
			<Tabs<Tab>
				look="page"
				ariaLabel="보기"
				testId="discovery-tabs"
				value={tab}
				onValueChange={d.setTab}
				items={[
					{ id: "found", name: "찾은 후보", size: d.temporary.length },
					{ id: "saved", name: "저장한 후보", size: d.saved.length },
					{ id: "accounts", name: "팔로우 계정", size: d.accounts.length },
				].map(({ id, name, size }) => ({
					id: id as Tab,
					// an unread list is not an empty one: its tab says no number
					label: d.counted ? `${name} ${size}` : name,
					testId: `discovery-tab-${id}`,
				}))}
			/>
			<div ref={list} className={s.scroll} tabIndex={-1}>
				{errors.map((text) => (
					<p key={text} className={s.error} role="alert">
						{text}
					</p>
				))}
				{tab === "found" &&
					d.search?.warnings?.map((warning) => (
						<p key={warning} className={s.warning} role="status">
							일부 결과: {warning}
						</p>
					))}
				{d.loading ? (
					<Skeleton label="목록 불러오는 중" className={s.waiting}>
						{tab === "accounts" ? (
							<SkeletonRows />
						) : (
							<SkeletonCards min={150} />
						)}
					</Skeleton>
				) : !d.counted ? null : tab === "found" ? (
					<>
						{running && d.search && (
							<div className={s.running}>
								<LoaderIcon spinning />
								<span role="status">
									Mac이 {serviceName(d.search.platform)}에서 찾는 중
								</span>
								<PhoneButton onClick={() => void d.cancelSearch()}>
									멈추기
								</PhoneButton>
							</div>
						)}
						{noResult !== undefined && (
							<p className={s.line} role="status">
								「{noResult}」 결과 없음
							</p>
						)}
						{d.temporary.length > 0
							? grid(d.temporary)
							: !running &&
								noResult === undefined && (
									<p className={s.empty}>
										찾거나 링크를 넣으면 여기에 후보가 나옵니다.
									</p>
								)}
					</>
				) : tab === "saved" ? (
					d.saved.length > 0 ? (
						grid(d.saved)
					) : (
						<p className={s.empty}>저장한 후보 없음</p>
					)
				) : account ? (
					<>
						<Account
							account={account}
							busy={d.busy}
							onBack={d.closeAccount}
							onRefresh={() => void d.readAccount(account).then(say)}
							onUnfollow={() => void d.unfollowAccount(account).then(say)}
						/>
						{d.accountRows.length > 0 ? (
							grid(d.accountRows)
						) : (
							<p className={s.empty}>이 계정의 후보 없음</p>
						)}
					</>
				) : d.accounts.length > 0 ? (
					<ul className={s.accounts}>
						{d.accounts.map((a) => (
							<li key={a.id}>
								<button
									type="button"
									className={s.account}
									data-account-id={a.id}
									onClick={() => d.pickAccount(a.id)}
								>
									<strong>{a.name ?? a.account_id}</strong>
									<small>{accountLine(a)}</small>
									<ChevronRightIcon />
								</button>
							</li>
						))}
					</ul>
				) : (
					<p className={s.empty}>팔로우한 계정 없음</p>
				)}
			</div>
			{d.selected && (
				<PhoneCandidateSheet
					key={d.selected.id}
					discovery={d}
					pictures={pictures}
					candidate={d.selected}
					videos={videos}
					onClose={() => d.setSelected(null)}
				/>
			)}
		</>
	);
}

/** Platform, and who read the account and when. */
const accountLine = (a: FollowedAccountView): string =>
	`${serviceName(a.platform)}, ${commaWords(accountReadLine(a))}`;

/** One followed account: the way back to all of them, what it can do, and over its candidates. */
function Account({
	account,
	busy,
	onBack,
	onRefresh,
	onUnfollow,
}: {
	account: FollowedAccountView;
	busy: boolean;
	onBack(): void;
	onRefresh(): void;
	onUnfollow(): void;
}) {
	const refresh = refreshButton(account);
	return (
		<div className={s.head}>
			<PhoneRow icon={<BackIcon />} onClick={onBack}>
				모든 팔로우 계정
			</PhoneRow>
			<h2>{account.name ?? account.account_id}</h2>
			<p>{accountLine(account)}</p>
			{account.error && (
				<p className={s.error} role="alert">
					{errorMessage(account.error)}
				</p>
			)}
			<div className={s.actions}>
				<PhoneButton disabled={busy || refresh.disabled} onClick={onRefresh}>
					{refresh.label}
				</PhoneButton>
				<a
					className={buttonClass({ className: s.profile ?? "" })}
					href={account.profile_url}
					target="_blank"
					rel="noopener noreferrer"
				>
					프로필 열기
				</a>
				<PhoneButton disabled={busy} onClick={onUnfollow}>
					팔로우 해제
				</PhoneButton>
			</div>
			{refresh.hint && <p>{commaWords(refresh.hint)}</p>}
		</div>
	);
}
