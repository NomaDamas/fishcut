// The state and the requests of 레퍼런스 찾기 (#2717): what the Mac's page (`ui/DiscoveryPage.tsx`) and an allowed phone's
// (`ui/PhoneDiscovery.tsx`) both do with the daemon's `/api/discover`. Each page draws it its own way. Nothing here asks
// for what a phone is refused (datasets, card pictures): the Mac's page asks for those itself.
import {
	type DiscoveryCandidateView as Candidate,
	INSTAGRAM_HASHTAG_PROVIDER,
	type DiscoverySearch as Search,
	TIKTOK_TRENDS_DEFAULT_COUNTRY,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import type { FollowedAccountView as AccountView } from "@fishcut/core/discovery/follow";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, useUnsentInput } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import {
	type DiscoverRefusal,
	discover,
	type ProviderState,
	unreachable,
} from "../lib/discover.ts";
import { latestSearch, temporaryCandidates } from "../lib/discovery-views.ts";
import {
	readMemoDraft,
	savedMemoDraft,
	writeMemoDraft,
} from "../lib/memo-drafts.ts";
import type { ThumbnailsState } from "../lib/picture-requests.ts";

interface Providers {
	providers: ProviderState[];
	store_error: { moved_to: string } | null;
	/** The daemon's queue of card pictures (#2229). */
	thumbnails?: ThumbnailsState;
}

/** The two search refusals the screen words itself; the provider state line shows the quota wait. */
const searchRefusal = ({ code, details }: DiscoverRefusal) =>
	code === "discovery_rate_limited"
		? `${details?.retry_after_s ?? ""}초 뒤 다시 검색`
		: code === "discovery_quota"
			? "검색 한도 초과"
			: undefined;
export const request = <T>(path: string, body?: unknown) =>
	discover<T>(path, body, searchRefusal);
/** Saves or releases a candidate with the memo `user_notes`, attaches it to a project. */
export const candidateRequest = (
	c: Pick<Candidate, "id">,
	action: "save" | "unsave" | "attach",
	body: unknown,
) =>
	request<{ candidate: Candidate }>(
		`candidates/${encodeURIComponent(c.id)}/${action}`,
		body,
	);

/**
 * The lists of the page: the tabs at its top, one panel under them (#1734, #2196). 찾은 후보 is every candidate that is
 * not saved (glossary 임시 후보: the search results and the imported links, newest first); its "마지막 검색만" chip
 * narrows it to the last search's own candidates (#2150 had that as a tab of its own). 데이터셋 is the posts of an
 * installed reference dataset (#2215): its tab comes after the three, only when one is installed, and not on the
 * remote address.
 */
export type DiscoveryTab = "found" | "saved" | "accounts" | "datasets";
/** What the 찾은 후보 tab shows: every unsaved candidate, or the last search's candidates only. */
type FoundScope = "all" | "last";

/** A search another part of the window asks this page to run (the 찾기 창's row); `id` tells two asks apart. */
export interface ReferenceSearch {
	query: string;
	id: number;
}

/** The provider a platform's search names itself (YouTube: the daemon picks one). */
const SEARCH_PROVIDERS: { readonly [platform: string]: string } = {
	instagram: INSTAGRAM_HASHTAG_PROVIDER,
	tiktok: TIKTOK_TRENDS_PROVIDER,
};

/** The wait between two reads of the lists while a search runs: its candidates come in one by one. */
const READ_MS = 1500;

export interface DiscoveryOptions {
	/** The page only looks: an asked search is not sent. */
	readOnly: boolean;
	/** A search to run once, as if typed and sent; `onAskTaken` is told when it has been taken. */
	asked?: ReferenceSearch | null | undefined;
	onAskTaken?: (() => void) | undefined;
	/** The daemon's account of its picture queue, as each providers read has it. It must not change between renders. */
	onThumbs?: (state: ThumbnailsState | null) => void;
	/**
	 * What to say when the Mac cannot be reached, for a page on another device: it stands in place of the browser's own
	 * words, and goes by itself once a read gets through.
	 */
	offline?: string;
	/** The same wait while nothing runs, for a page that pays for what it reads (a phone's mobile data). */
	restMs?: number;
}

export function useDiscovery({
	readOnly,
	asked = null,
	onAskTaken,
	onThumbs,
	offline,
	restMs = READ_MS,
}: DiscoveryOptions) {
	const [query, setQuery] = useState("");
	const [period, setPeriod] = useState("all");
	const [platform, setPlatform] = useState<Search["platform"]>("youtube");
	const [country, setCountry] = useState(TIKTOK_TRENDS_DEFAULT_COUNTRY);
	const [tab, setTab] = useState<DiscoveryTab>("found");
	const [scope, setScope] = useState<FoundScope>("all");
	const [search, setSearch] = useState<Search | null>(null);
	const [results, setResults] = useState<Candidate[]>([]);
	const [temporary, setTemporary] = useState<Candidate[]>([]);
	const [saved, setSaved] = useState<Candidate[]>([]);
	const [accounts, setAccounts] = useState<AccountView[]>([]);
	const [accountId, setAccountId] = useState<string | null>(null);
	const [accountRows, setAccountRows] = useState<Candidate[]>([]);
	/** What the last account action did, shown in the accounts panel (the detail sheet may be closed). */
	const [notice, setNotice] = useState("");
	const accountRef = useRef<string | null>(null);
	const [selected, setSelected] = useState<Candidate | null>(null);
	/** The same for an answer that comes back later: it opens no sheet, and takes none the person has opened since. */
	const selectedRef = useRef(selected);
	selectedRef.current = selected;
	/** The person's 내 메모 being written; the agent's 해석 is never edited here (glossary 레퍼런스 탐색). */
	const [notes, setNotes] = useState("");
	const { busy, error, setError, run } = useWork();
	const [loading, setLoading] = useState(true);
	/** The lists have been read once: until then their tabs say no number, an unknown one is not 0. */
	const [counted, setCounted] = useState(false);
	const [link, setLink] = useState("");
	const [message, setMessage] = useState("");
	const active = useRef(true);
	const restored = useRef(false);
	/** The reads asked for so far, and whether the newest of them is still on its way. */
	const reads = useRef(0);
	const reading = useRef(false);
	const [providers, setProviders] = useState<ProviderState[]>([]);
	const instagram = platform === "instagram";
	const tiktok = platform === "tiktok";
	const provider =
		tiktok || instagram
			? providers.find((p) => p.id === SEARCH_PROVIDERS[platform])
			: (providers.find((p) => p.id.startsWith("youtube")) ?? providers[0]);
	const [storeError, setStoreError] = useState<string | null>(null);
	/**
	 * Reads the lists. The newest read counts: what an older one still brings, or why it failed, may be from before a press.
	 * True when this one was it.
	 */
	const refresh = useCallback(async () => {
		const mine = ++reads.current;
		reading.current = true;
		const counts = () => active.current && reads.current === mine;
		try {
			const [a, b, c, f, t] = await Promise.all([
				request<{ searches: Search[] }>("searches"),
				request<{ candidates: Candidate[] }>("saved"),
				request<Providers>("providers"),
				request<{ accounts: AccountView[] }>("accounts"),
				request<{ candidates: Candidate[] }>("results"),
			]);
			if (!counts()) return false;
			const pool = temporaryCandidates(t.candidates);
			setSaved(b.candidates);
			setTemporary(pool);
			setAccounts(f.accounts);
			setCounted(true);
			const open = accountRef.current;
			if (open && f.accounts.some((x) => x.id === open)) {
				const rows = await request<{ candidates: Candidate[] }>(
					`accounts/${encodeURIComponent(open)}/candidates`,
				);
				if (!counts()) return false;
				if (accountRef.current === open) setAccountRows(rows.candidates);
			} else if (open) {
				accountRef.current = null;
				setAccountId(null);
				setAccountRows([]);
			}
			setProviders(c.providers);
			setStoreError(c.store_error?.moved_to ?? null);
			onThumbs?.(c.thumbnails ?? null);
			// a link import leaves a search record too: it is not the last search (its candidates are in 찾은 후보)
			const latest = latestSearch(a.searches);
			if (!restored.current) {
				restored.current = true;
				if (latest) {
					if (latest.provider === INSTAGRAM_HASHTAG_PROVIDER)
						setPlatform("instagram");
					if (latest.provider === TIKTOK_TRENDS_PROVIDER) {
						setPlatform("tiktok");
						setCountry(latest.country_code ?? TIKTOK_TRENDS_DEFAULT_COUNTRY);
					}
					setQuery(latest.query);
					setPeriod(latest.period);
				}
			}
			let searched: Candidate[] = [];
			setSearch(latest ?? null);
			if (!latest) setResults([]);
			else {
				const r = await request<{ candidates: Candidate[] }>(
					`results?search_id=${encodeURIComponent(latest.id)}`,
				);
				if (!counts()) return false;
				searched = r.candidates;
				setResults(r.candidates);
			}
			setSelected((previous) =>
				previous
					? ([...searched, ...pool, ...b.candidates].find(
							(c) => c.id === previous.id,
						) ?? previous)
					: null,
			);
			return true;
		} catch (e) {
			if (counts()) throw e;
			return false;
		} finally {
			if (counts()) {
				reading.current = false;
				setLoading(false);
			}
		}
	}, [onThumbs]);
	/** What the last request that failed said, on a page that takes it back (`offline`). */
	const failedRead = useRef<string | null>(null);
	/** A read no press waits for. */
	const look = useCallback(
		() =>
			refresh().then(
				(read) => {
					const said = failedRead.current;
					if (!read || !said) return;
					failedRead.current = null;
					setError((now) => (now === said ? null : now));
				},
				(e) => {
					const said = offline && unreachable(e) ? offline : errorMessage(e);
					failedRead.current = offline ? said : null;
					setError(said);
				},
			),
		[refresh, setError, offline],
	);
	useEffect(() => {
		active.current = true;
		void look();
		return () => {
			active.current = false;
		};
	}, [look]);
	// a page that waits for something, or for the Mac to be back, does not sit out the long wait
	const waits =
		search?.status === "running" || (!!offline && error === offline);
	const every = waits ? READ_MS : restMs;
	useEffect(() => {
		const timer = setInterval(() => {
			if (!reading.current) void look();
		}, every);
		const seen = () => {
			if (!document.hidden) void look();
		};
		document.addEventListener("visibilitychange", seen);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", seen);
		};
	}, [look, every]);
	/** `useWork`'s run, answering what the work had to tell when it got that far, or null. */
	const perform = async <T>(
		work: (tell: (value: T) => void) => Promise<void>,
	): Promise<T | null> => {
		let told: { value: T } | null = null;
		await run(async () => {
			try {
				await work((value) => {
					told = { value };
				});
			} catch (e) {
				if (!offline || !unreachable(e)) throw e;
				failedRead.current = offline;
				throw new Error(offline);
			}
		});
		return (told as { value: T } | null)?.value ?? null;
	};
	const start = (text = query, target = platform, when = period) =>
		perform<true>(async (tell) => {
			if (!text.trim()) throw new Error("검색어를 입력해 주세요");
			const r = await request<{ search: Search }>("search", {
				query: text.trim(),
				platform: target,
				provider: SEARCH_PROVIDERS[target],
				country_code: target === "tiktok" ? country : undefined,
				period: when,
				limit: 12,
			});
			tell(true);
			setSearch(r.search);
			setResults([]);
			// a search just sent is what the person wants to see: its own candidates
			setTab("found");
			setScope("last");
			await refresh();
		});
	// a search the 찾기 창 asked for: put in the field and sent once, as the person would type and send it. The asked
	// text wins over the last search the page puts back when it opens. The remote address only looks: nothing is sent.
	const took = useRef<number | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new ask (its id) is what runs it, once
	useEffect(() => {
		if (!asked || took.current === asked.id) return;
		took.current = asked.id;
		onAskTaken?.();
		if (readOnly) return;
		restored.current = true;
		setQuery(asked.query);
		setTab("found");
		setPlatform("youtube");
		void start(asked.query, "youtube");
	}, [asked?.id]);
	const cancelSearch = () =>
		perform<true>(async () => {
			if (!search) return;
			await request(`searches/${search.id}/cancel`, {});
			await refresh();
		});
	const choose = (c: Candidate) => {
		setSelected(c);
		setNotes(readMemoDraft(c.id) ?? c.user_notes);
		setMessage("");
	};
	/** A change in the memo field: kept as the candidate's draft (`memo-drafts.ts`) until it is saved or is what is saved. */
	const writeNotes = (c: Candidate, text: string) => {
		setNotes(text);
		writeMemoDraft(c.id, text === c.user_notes ? null : text);
	};
	/** The memo field holds text that is not what the candidate has saved. */
	const memoUnsaved = selected !== null && notes !== selected.user_notes;
	/** What a save sends of the memo: a list that is out of date does not write its old memo over the saved one. */
	const unsavedNotes = memoUnsaved ? notes : undefined;
	/** Saves or releases the candidate. What is typed in the memo while that is on its way stays, as a draft. */
	const keep = async (
		c: Candidate,
		action: "save" | "unsave",
		words: string,
	) => {
		const { candidate } = await candidateRequest(c, action, {
			user_notes: unsavedNotes,
		});
		savedMemoDraft(c.id, notes);
		if (selectedRef.current?.id !== c.id) return;
		setSelected(candidate);
		setNotes((now) => (now === notes ? candidate.user_notes : now));
		setMessage(words);
	};
	/** Saves or releases the candidate with the memo as it is written now (the bookmark in the sheet's head). */
	const toggleSave = (c: Candidate) =>
		perform<string>(async (tell) => {
			const words = c.saved ? "저장 해제함" : "저장함";
			await keep(c, c.saved ? "unsave" : "save", words);
			tell(words);
			await refresh();
		});
	/**
	 * 메모와 후보 저장 (#2420, the button the sheet had before #2196): saves the candidate with the memo as it is written
	 * now. Leaving the field saves nothing; the typed text stays as a draft (`memo-drafts.ts`) until this button, the
	 * bookmark or 가져가 분석 saves it.
	 */
	const saveMemo = (c: Candidate) =>
		perform<string>(async (tell) => {
			await keep(c, "save", "메모 저장함");
			tell("메모 저장함");
			await refresh();
		});
	const pickAccount = (id: string) => {
		if (accountRef.current !== id) {
			accountRef.current = id;
			setAccountId(id);
			setAccountRows([]);
			setSelected(null);
		}
		void look();
	};
	/** Back to every followed account. */
	const closeAccount = () => {
		accountRef.current = null;
		setAccountId(null);
		setAccountRows([]);
	};
	const importLink = (metadata: boolean, url = link) =>
		perform<true>(async (tell) => {
			const at = selectedRef.current?.id;
			const { candidate } = await request<{ candidate: Candidate }>("import", {
				url: url.trim(),
				...(metadata ? { tiktok_oembed: true } : {}),
			});
			await request(`candidates/${candidate.id}/save`, {});
			tell(true);
			setLink("");
			setTab("saved");
			if (selectedRef.current?.id === at) choose(candidate);
			await refresh();
		});
	/** `show: false` leaves the page where it is (a follow from a candidate's own sheet). */
	const follow = (url: string, { show = true } = {}) =>
		perform<string>(async (tell) => {
			const r = await request<{
				account: AccountView;
				added: number;
				existing: boolean;
			}>("accounts", { url });
			if (show) pickAccount(r.account.id);
			const words = r.existing
				? "이미 팔로우한 계정입니다"
				: r.account.platform === "youtube"
					? `팔로우함 · 새 영상 ${r.added}개`
					: r.account.platform === "instagram"
						? "팔로우함 · 새로 고침을 누르면 읽습니다"
						: "팔로우함 · TikTok은 영상 링크를 직접 가져와 넣습니다";
			setNotice(words);
			tell(words);
			await refresh();
		});
	const readAccount = (a: AccountView) =>
		perform<string>(async (tell) => {
			const r = await request<{ added: number }>(
				`accounts/${encodeURIComponent(a.id)}/refresh`,
				{},
			);
			const words =
				a.platform === "tiktok"
					? "확인함으로 표시"
					: `새로 고침 · 새 영상 ${r.added}개`;
			setNotice(words);
			tell(words);
			pickAccount(a.id);
			await refresh();
		}).finally(() => void refresh().catch(() => {}));
	const unfollowAccount = (a: Pick<AccountView, "id">) =>
		perform<string>(async (tell) => {
			await request(`accounts/${encodeURIComponent(a.id)}/unfollow`, {});
			if (accountRef.current === a.id) closeAccount();
			setNotice("팔로우 해제함");
			tell("팔로우 해제함");
			await refresh();
		});
	useUnsentInput(memoUnsaved);
	/** What the person puts into the search stays: the last search does not come back over it. */
	const own =
		<T>(set: (value: T) => void) =>
		(value: T) => {
			restored.current = true;
			set(value);
		};
	/** A search cannot be sent now: something runs, or its provider cannot search. */
	const cannotSearch =
		busy ||
		search?.status === "running" ||
		((instagram || tiktok) && !provider) ||
		(tiktok && !/^[A-Z]{2}$/.test(country)) ||
		(!!provider && !provider.available);

	return {
		query,
		setQuery: own(setQuery),
		period,
		setPeriod: own(setPeriod),
		platform,
		setPlatform: own(setPlatform),
		country,
		setCountry: own(setCountry),
		tab,
		setTab,
		scope,
		setScope,
		search,
		results,
		temporary,
		saved,
		accounts,
		accountId,
		accountRows,
		notice,
		selected,
		setSelected,
		notes,
		memoUnsaved,
		unsavedNotes,
		busy,
		error,
		setError,
		loading,
		counted,
		link,
		setLink,
		message,
		setMessage,
		/** False once the page is gone. */
		active,
		providers,
		provider,
		storeError,
		cannotSearch,
		look,
		refresh,
		perform,
		start,
		cancelSearch,
		choose,
		writeNotes,
		toggleSave,
		saveMemo,
		importLink,
		pickAccount,
		closeAccount,
		follow,
		readAccount,
		unfollowAccount,
	};
}
