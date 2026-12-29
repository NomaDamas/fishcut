// 레퍼런스 찾기 on this Mac (#2660): one input for links and words, 둘러보기 (everything already received, as one list)
// and 보관함 (what was kept, with the videos made from it). The daemon filters and orders 둘러보기 and joins 보관함; this
// screen draws what it answers. The remote address and a phone keep their own look (pages/projects).
import { TIKTOK_TRENDS_DEFAULT_COUNTRY } from "@fishcut/core/discovery";
import type { BrowseRow, BrowseSort } from "@fishcut/core/discovery/browse";
import {
	filterShelf,
	type ShelfEntry,
	type ShelfPlatform,
	type ShelfSort,
	type ShelfState,
} from "@fishcut/core/discovery/shelf";
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { pauseLine } from "@/entities/reference";
import { openSettings } from "@/shared/lib";
import { Button, PlusIcon, Tabs } from "@/shared/ui";
import { isWriting } from "../lib/card.ts";
import { browseFilter, type Choice, choiceOfAccount } from "../lib/choice.ts";
import { sameWord, tooLong } from "../lib/input.ts";
import * as api from "../lib/requests.ts";
import { periodOf, type SearchService } from "../lib/search.ts";
import { type Maker, narrowedShelf } from "../lib/shelf.ts";
import { useActions } from "../model/use-actions.ts";
import { useBrowse } from "../model/use-browse.ts";
import { useKeptFocus } from "../model/use-kept-focus.ts";
import { usePictures } from "../model/use-pictures.ts";
import { useRead } from "../model/use-read.ts";
import { useWordSearch } from "../model/use-search.ts";
import { ASK_ID, AskBar } from "./AskBar.tsx";
import { Browse } from "./Browse.tsx";
import { BrowseHead } from "./BrowseHead.tsx";
import type { CardTools } from "./card-tools.ts";
import { KeptLine } from "./KeptLine.tsx";
import { Orders, type Period } from "./Orders.tsx";
import { ReadError } from "./ReadError.tsx";
import s from "./references.module.css";
import { SearchResults } from "./SearchResults.tsx";
import { type ShelfTools, ShelfWall } from "./Shelf.tsx";
import { ShelfHead } from "./ShelfHead.tsx";
import { WallWait } from "./Wall.tsx";

/** A search another part of the window asks this page to run (the 찾기 창's row); `id` tells two asks apart. */
export interface AskedSearch {
	query: string;
	id: number;
}

export interface ReferencesPageProps {
	asked?: AskedSearch | null | undefined;
	onAskTaken?: (() => void) | undefined;
	/** Counts the answers of the AI dock that ended while this window lives. */
	answered: number;
	/** Attaches a writing of 둘러보기 to the AI dock. */
	onAttach(row: BrowseRow): void;
	/** 새 영상: the app's one way to start a project. */
	newVideo: {
		busy: boolean;
		error: string | null;
		start(): void;
		/** An error of a start belongs to the screen it happened on. */
		clear(): void;
	};
	/**
	 * 영상 분석 of this link: its analysis as it is, or a new one with the link as the first message. Answers why not,
	 * when it cannot open it now.
	 */
	onAnalyse(url: string): string | undefined;
	/** 지표 with the video that holds this post. */
	onPosted(post: string): void;
	/** The editor of a video's project. */
	onProject(projectId: string): void;
	/** The 프로젝트 포스터 of an open project. */
	posterOf(projectId: string): string | undefined;
	/** The AI dock: its toolbar button and its panel, made by the app. */
	dock?: { toggle: ReactNode; panel: ReactNode } | undefined;
}

export function ReferencesPage({
	asked,
	onAskTaken,
	answered,
	onAttach,
	newVideo,
	onAnalyse,
	onPosted,
	onProject,
	posterOf,
	dock,
}: ReferencesPageProps) {
	const [tab, setTab] = useState<"browse" | "shelf">("browse");
	const [choice, setChoice] = useState<Choice>({ group: "all" });
	const [service, setService] = useState<ShelfPlatform>();
	const [period, setPeriod] = useState<Period>("30");
	const [sort, setSort] = useState<BrowseSort>("reaction");
	const [shelfState, setShelfState] = useState<ShelfState>();
	const [shelfSort, setShelfSort] = useState<ShelfSort>("added");
	const [shelfCreator, setShelfCreator] = useState<Maker>();
	const [all, setAll] = useState(false);
	const [country, setCountry] = useState(TIKTOK_TRENDS_DEFAULT_COUNTRY);

	const days = period === "all" ? undefined : Number(period);
	const { clear: clearStartError } = newVideo;
	useEffect(clearStartError, [clearStartError]);
	const search = useWordSearch();
	const filter = browseFilter({
		q: search.word ?? undefined,
		choice,
		service,
		days,
		sort,
	});
	// the picked word is gone when this is called: the agent or the terminal took it away
	const list = useBrowse(filter, () => setChoice({ group: "all" }));
	const shelf = useRead(async () => (await api.shelf()).entries);
	const accounts = useRead(async () => (await api.accounts()).accounts);
	const providers = useRead(api.providers);
	const datasets = useRead(async () => (await api.datasets()).datasets);
	const pictures = usePictures(() => void shelf.reload());

	const refresh = () => {
		void list.reload();
		void accounts.reload();
		return shelf.reload();
	};
	// the AI may have kept, followed or installed something: read as soon as its answer ends
	const answersRead = useRef(answered);
	useEffect(() => {
		if (answered === answersRead.current) return;
		answersRead.current = answered;
		void list.reread();
		void shelf.reload();
		void accounts.reload();
		void providers.reload();
		void datasets.reload();
	}, [
		answered,
		list.reread,
		shelf.reload,
		accounts.reload,
		providers.reload,
		datasets.reload,
	]);

	const entries = shelf.data;
	const byId = useMemo(
		() => new Map((entries ?? []).map((entry) => [entry.id, entry])),
		[entries],
	);
	const words = list.counts?.groups.words ?? [];

	// what the searches bring joins 둘러보기 too: it is read again as they come in
	const arrived = Object.values(search.runs)
		.map((run) => `${run.done}:${run.candidates.length}`)
		.join();
	const { reload: reloadList } = list;
	const { reload: reloadProviders } = providers;
	useEffect(() => {
		if (!arrived) return;
		void reloadList();
		void reloadProviders();
	}, [arrived, reloadList, reloadProviders]);

	/** A search's section shows under its own service only: another pressed one is let go of. */
	const searchAt = (next: SearchService, word: string) => {
		setService((now) => (now === next ? now : undefined));
		void search.run(
			next,
			word,
			periodOf(days, next),
			next === "tiktok" ? country : undefined,
		);
	};
	const searchWord = (word: string) => {
		search.begin(word);
		searchAt("youtube", word);
	};
	const searchFor = (text: string) => {
		setTab("browse");
		const saved = words.find(({ word }) => sameWord(word, text));
		if (saved) {
			search.clear();
			setChoice({ group: "word", word: saved.word });
			return;
		}
		setChoice({ group: "all" });
		searchWord(text);
	};
	const actions = useActions({
		refresh,
		byId,
		onShow: (account) => {
			search.clear();
			setTab("browse");
			setChoice(choiceOfAccount(account));
		},
		onWords: (text) => searchFor(text),
		onAnalyse,
	});
	const { busy } = actions;
	// another tab, choice or search is another list, read from its top; reading again, 더 보기 and a bookmark keep the
	// key, so the list stays where it is
	const page = useRef<HTMLDivElement>(null);
	const listKey = JSON.stringify([
		tab,
		choice,
		search.word,
		service,
		period,
		sort,
		shelfState,
		shelfSort,
		shelfCreator,
	]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key is what runs it
	useLayoutEffect(() => {
		const list = page.current;
		if (!list) return;
		list.scrollTop = 0;
		// a narrow window scrolls as a whole: it moves only when the list's start is above what it shows
		const whole = list.closest(".mac-window");
		if (
			whole &&
			list.getBoundingClientRect().top < whole.getBoundingClientRect().top
		)
			whole.scrollTop = 0;
	}, [listKey]);
	const keptFocus = useKeptFocus(() => document.getElementById(ASK_ID));
	// a search the 찾기 창 asked for runs as if typed and sent, once, after the kept words are known
	const took = useRef<number | null>(null);
	const listed = list.page !== null || list.error !== null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new ask (its id) is what runs it, once
	useEffect(() => {
		if (!asked || !listed || took.current === asked.id) return;
		took.current = asked.id;
		onAskTaken?.();
		const long = tooLong(asked.query.trim());
		if (long) actions.say(long);
		else searchFor(asked.query);
	}, [asked?.id, listed]);

	// until 보관함 is read it is not known what a press on a bookmark would do
	const unread = !entries && shelf.error;
	const notYet = entries
		? undefined
		: unread
			? "보관함을 읽지 못해 지금은 담거나 뺄 수 없습니다"
			: "보관함을 읽는 중입니다";
	const cards: CardTools = {
		pictures: pictures.pictures,
		askPicture: pictures.ask,
		keepOf: (row) => {
			const entry = byId.get(row.id);
			const saved = entries ? !!entry : row.saved;
			// 영상 분석 cannot open it, so it cannot be kept either: the daemon takes video links only
			if (!saved && (!row.video || isWriting(row))) return undefined;
			const removable = entries ? !!entry?.candidate : row.saved;
			return {
				saved,
				removable,
				busy: busy || !entries,
				why: notYet,
				onToggle: () =>
					saved ? actions.unsave(row.id, entry) : actions.keepRow(row),
			};
		},
		actionOf: (row) => {
			// a writing has nothing to analyse: it is talked about
			if (isWriting(row))
				return { label: "AI 작업실에 붙이기", onPress: () => onAttach(row) };
			return row.video && row.url
				? {
						label: "영상 분석에서 열기",
						hint: REFERENCE_RIGHTS_NOTICE,
						onPress: () => void actions.analyseRow(row),
					}
				: undefined;
		},
		onCreator: (row) => {
			if (!row.creator) return;
			search.clear();
			setChoice({
				group: "all",
				creator: { name: row.creator, platform: row.platform },
			});
		},
	};

	const shelfTools: ShelfTools = {
		pictures: pictures.pictures,
		askPicture: (entry: ShelfEntry) => pictures.ask({ id: entry.id }),
		// only a saved candidate leaves: one that is here for a video made from it stays
		keepOf: (entry) => ({
			saved: true,
			removable: !!entry.candidate,
			busy,
			onToggle: () => actions.unsave(entry.id, entry),
		}),
		analyse: (entry) => actions.analyse(entry.url),
		onCreator: setShelfCreator,
		onPosted,
		onProject,
		posterOf,
	};

	// the key a YouTube search waits for
	const youtube = providers.data?.providers.find((p) =>
		p.id.startsWith("youtube"),
	);
	const youtubeKey =
		youtube?.state === "key_missing"
			? (youtube.key_name ?? undefined)
			: undefined;
	const creator = search.word ? undefined : choice.creator;
	// a picked creator's service shows as picked: the list goes by it
	const browseService = creator?.platform ?? service;
	const shelfService = shelfCreator
		? (shelfCreator.platform ?? undefined)
		: service;
	const narrowed = narrowedShelf(entries ?? [], service, shelfCreator);
	const shelved = filterShelf(narrowed, {
		state: shelfState,
		sort: shelfSort,
	});
	const pause = pauseLine(pictures.paused ?? providers.data?.thumbnails);
	const moved = providers.data?.store_error?.moved_to;

	const chooseTab = (next: "browse" | "shelf") => {
		setTab(next);
		setService(undefined);
		setShelfCreator(undefined);
		setChoice((now) =>
			now.creator && !now.creator.account ? { group: "all" } : now,
		);
	};
	const chooseGroup = (next: Choice) => {
		search.clear();
		actions.quiet();
		setChoice(next);
	};

	return (
		<div className="mac-card">
			<main className="mac-main" data-testid="references-page" {...keptFocus}>
				<header className={`mac-toolbar ${s.bar}`}>
					<h1 className={`mac-title ${s.title}`}>레퍼런스 찾기</h1>
					<Tabs
						look="segmented"
						ariaLabel="보기"
						testId="references-tabs"
						value={tab}
						onValueChange={chooseTab}
						items={[
							{ id: "browse", label: "둘러보기", testId: "references-browse" },
							{
								id: "shelf",
								label: entries ? `보관함 ${entries.length}` : "보관함",
								testId: "references-shelf",
							},
						]}
					/>
					<Orders
						tab={tab}
						sort={sort}
						onSort={setSort}
						period={period}
						onPeriod={setPeriod}
						shelfSort={shelfSort}
						onShelfSort={setShelfSort}
					/>
					<div className="mac-toolbar-actions">
						<Button
							variant="primary"
							className="mac-new"
							icon={<PlusIcon />}
							disabled={newVideo.busy}
							data-testid="toolbar-new-project"
							onClick={newVideo.start}
						>
							새 영상
						</Button>
						{dock?.toggle}
					</div>
				</header>
				<div className={s.head}>
					<AskBar busy={busy} onSend={actions.send} />
					{newVideo.error && (
						<p className={s.alert} role="alert" data-testid="open-error">
							{newVideo.error}
						</p>
					)}
					{actions.failure && (
						<p className={s.alert} role="alert" data-testid="references-error">
							{actions.failure}
						</p>
					)}
					{actions.notice && (
						<p className={s.hint} role="status" data-testid="references-notice">
							{actions.notice}
						</p>
					)}
					{moved && (
						<p className={s.alert} role="status">
							저장 파일을 읽지 못해 옮겼습니다: {moved}
						</p>
					)}
					{pause && (
						<p className={s.hint} role="status" data-testid="thumbnail-pause">
							{pause}
						</p>
					)}
					{actions.kept && (
						<KeptLine
							kept={actions.kept}
							onAnalyse={() =>
								actions.analyse(actions.kept?.candidate.url ?? "")
							}
							onClose={actions.dismissKept}
						/>
					)}
					{tab === "browse" && unread && (
						<ReadError
							words={`보관함을 읽지 못했습니다: ${unread}`}
							under
							testId="shelf-read-error"
							onRetry={() => void shelf.reload()}
						/>
					)}
					{tab === "browse" ? (
						<BrowseHead
							counts={list.counts}
							search={search}
							choice={choice}
							onChoice={setChoice}
							onGroup={chooseGroup}
							service={browseService}
							onService={(next) => {
								// another service has other makers
								if (creator) setChoice({ group: choice.group });
								setService(next);
							}}
							accounts={accounts}
							providers={providers.data?.providers ?? []}
							days={days}
							country={country}
							onCountry={setCountry}
							onSearch={(next) => searchAt(next, search.word ?? "")}
							onSearchWord={(word) => {
								actions.quiet();
								searchWord(word);
							}}
							actions={actions}
						/>
					) : (
						<ShelfHead
							entries={entries ?? []}
							narrowed={narrowed}
							state={shelfState}
							onState={setShelfState}
							service={shelfService}
							onService={(next) => {
								setShelfCreator(undefined);
								setService(next);
							}}
							creator={shelfCreator}
							onCreator={setShelfCreator}
						/>
					)}
				</div>
				<div ref={page} className={`mac-page ${s.page}`}>
					{tab === "shelf" ? (
						shelf.error && !entries ? (
							<div className={s.message} role="alert">
								<p className="warn">{shelf.error}</p>
								<Button onClick={() => void shelf.reload()}>다시 읽기</Button>
							</div>
						) : !entries ? (
							<WallWait label="보관함 불러오는 중" />
						) : entries.length === 0 ? (
							<div className={s.message} data-testid="shelf-empty">
								<p>보관함이 비어 있습니다.</p>
								<p className={s.hint}>
									위 칸에 영상 링크를 붙여 담거나, 둘러보기에서 책갈피를
									누르세요. 영상에 넣은 레퍼런스도 여기에 모입니다.
								</p>
							</div>
						) : shelved.length === 0 ? (
							<p className={s.hint}>여기에 해당하는 레퍼런스가 없습니다.</p>
						) : (
							<ShelfWall
								entries={shelved}
								tools={shelfTools}
								all={all}
								onAll={() => setAll(true)}
							/>
						)
					) : search.word ? (
						<SearchResults
							list={list}
							runs={search.runs}
							tools={cards}
							service={service}
							days={days}
							onStop={(which) => void search.stop(which)}
							onAgain={(which) => searchAt(which, search.word ?? "")}
						/>
					) : (
						<Browse
							list={list}
							tools={cards}
							words={{
								first: "팔로우 계정과 적어 둔 말",
								rest: "그 밖의 영상과 글",
								one:
									creator?.name ??
									(choice.group === "follow"
										? "팔로우 계정"
										: (choice.word ?? "영상과 글")),
							}}
							mine={(accounts.data?.length ?? 0) > 0 || words.length > 0}
							days={days}
							onAllDays={() => setPeriod("all")}
							datasets={
								creator || choice.group === "follow"
									? []
									: (datasets.data ?? [])
							}
							emptyHint={
								creator || service ? null : choice.group === "follow" ? (
									<p className={s.hint}>
										Instagram 계정은 계정을 골라 새로 고침을 눌러야 읽고, TikTok
										계정은 읽지 못합니다.
									</p>
								) : choice.group === "all" ? (
									<>
										<p className={s.hint}>
											위 칸에 영상 링크를 붙이면 보관함에 담고, 채널이나 프로필
											링크를 붙이면 팔로우합니다. 말을 적으면 YouTube에서
											찾습니다.
										</p>
										{youtubeKey && (
											<Button onClick={() => openSettings("keys", youtubeKey)}>
												YouTube API 키 설정
											</Button>
										)}
									</>
								) : null
							}
						/>
					)}
				</div>
			</main>
			{dock?.panel}
		</div>
	);
}
