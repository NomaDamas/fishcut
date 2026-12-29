// The 지표 page (#1216, #2657): the card with the period and the one 동기화 button, the read of GET
// /api/publishing/metrics (packages/core/publishing/metrics-read.ts) and what stands while there is nothing to draw. The
// screen itself is `MetricsView`, drawn from `metricsReport`; the phone's frame of it is PhoneMetrics.tsx. A video
// picked in a window stands as a card in the AI 작업실 beside the page (#2658), which the app gives in as `dock`.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type ChannelMetricsRead,
	daemon,
	type MetricsAnswer,
	type PromptAbout,
} from "@/shared/api";
import { errorMessage, onRemoteAddress, openSettings } from "@/shared/lib";
import {
	Button,
	LoaderIcon,
	RefreshIcon,
	SettingsIcon,
	Tabs,
} from "@/shared/ui";
import type { CardStates } from "../lib/card-states.ts";
import { cardWatch } from "../lib/curves.ts";
import {
	metricsReports,
	pickedIn,
	projectPost,
	shownRows,
} from "../lib/picked.ts";
import {
	type MetricsRange,
	openingRange,
	RANGE_OPTIONS,
} from "../lib/range.ts";
import { syncRowSays } from "../lib/sync.ts";
import {
	ChannelSyncPanel,
	LastSync,
	lastSyncLine,
	type SyncFromAfar,
	syncAllHint,
	useChannelSync,
} from "./ChannelSync.tsx";
import { MetricsSkeleton } from "./MetricsSkeleton.tsx";
import { MetricsView, type Pick } from "./MetricsView.tsx";
import { PickedCard } from "./PickedCard.tsx";
import { PostDetail } from "./PostDetail.tsx";
import type { Picked } from "./VideoTable.tsx";

/**
 * On the remote address the page has the numbers and no more (#2520): the channels are connected on the Mac. The one button
 * that syncs them all is in a phone's bar (PhoneMetrics.tsx, #2719).
 */
const onlyReads = () => onRemoteAddress(location);

/** How often the page reads the metrics again while the daemon still fetches pictures (one every two seconds or more). */
const PICTURE_POLL_MS = 15_000;

/** How many videos wait for a picture the daemon fetches; YouTube's needs no fetch. */
const missingPictures = (state: MetricsAnswer | null) =>
	(state?.channel_analysis?.channels ?? []).reduce(
		(sum, channel) =>
			sum +
			channel.videos.filter((v) => v.platform !== "youtube" && !v.picture)
				.length,
		0,
	);

/** What the page reads and the period it shows, for the Mac's frame of it and the phone's (PhoneMetrics.tsx). */
export function useMetricsPage(afar?: SyncFromAfar) {
	const [state, setState] = useState<MetricsAnswer | null>(null);
	const [error, setError] = useState<string | null>(null);
	// the period a person pressed, or the one the page opened on (`openingRange`); neither changes by a later read
	const [keptRange, setRange] = useState<MetricsRange>();
	const range = keptRange ?? (state ? "all" : 7);
	const reports = useMemo(
		() => state && metricsReports(state, range === "all" ? undefined : range),
		[state, range],
	);
	const load = useCallback(
		() =>
			daemon.metrics().then(
				(answer) => {
					setError(null);
					setState(answer);
					setRange((kept) => kept ?? openingRange(answer, Date.now()));
				},
				(e) => setError(errorMessage(e)),
			),
		[],
	);
	useEffect(() => {
		void load();
	}, [load]);
	// the daemon fetches the pictures one by one after it starts and after a sync: they appear while the page is open.
	// Some posts never get one, so two reads in a row without a new picture end it
	const missing = missingPictures(state);
	const fetching = useRef({ missing: -1, idle: 0 });
	useEffect(() => {
		if (!state || missing === 0) return;
		const last = fetching.current;
		fetching.current = {
			missing,
			idle: last.missing === missing ? last.idle + 1 : 0,
		};
		if (fetching.current.idle >= 2) return;
		const timer = setTimeout(() => void load(), PICTURE_POLL_MS);
		return () => clearTimeout(timer);
	}, [state, missing, load]);
	// the sync reads the metrics again when it ends: its new videos and observations are in them
	const sync = useChannelSync(() => void load(), afar);
	const channels = state?.channels ?? [];
	// the chosen channel is the sync's to keep: where its row stands and what it says depend on it
	const channelId = sync.view.chosen;
	const chosen = channels.find((c) => c.id === channelId);
	// the channels whose newest read the head says; undefined for a chosen channel whose numbers are withheld (#336)
	const readFrom = chosen ? (chosen.withheld ? undefined : [chosen]) : channels;
	// the period and what stands beside it, until it is known there is no channel; they need no data to stand. A failed
	// first read leaves them out; a failed later one keeps what was read
	const head = state ? channels.length > 0 : !error;
	// the line of the failed read and its button stay until the answer: a success takes the line away
	const [reading, setReading] = useState(false);
	const { reread } = sync;
	const retry = useCallback(() => {
		setReading(true);
		void Promise.all([load(), reread()]).finally(() => setReading(false));
	}, [load, reread]);
	return {
		state,
		reports,
		load,
		error,
		retry,
		reading,
		range,
		setRange,
		channelId,
		setChannelId: sync.choose,
		readFrom,
		head,
		sync,
	};
}

export const RANGE_ITEMS = RANGE_OPTIONS.map((option) => ({
	id: String(option),
	label: option === "all" ? "전체" : `${option}일`,
	ariaLabel:
		option === "all" ? "가져온 전체 기간" : `최근 ${option}일 게시 영상`,
	testId: `metrics-range-${option}`,
}));
export const rangeOf = (id: string): MetricsRange =>
	id === "all" ? "all" : (Number(id) as MetricsRange);

/** What the app puts beside the page: the AI 작업실 (widgets/ai-dock), which this page does not know. */
export interface MetricsDock {
	toggle: ReactNode;
	/** The column or the drawer; `video` is the picked one with its card. */
	panel(video: DockVideo | undefined): ReactNode;
}

export interface DockVideo {
	/** The ids of all of its posts, the first published first. */
	posts: readonly string[];
	/** What a prompt about it says: the first post of its row on screen, and the chosen channel and period. */
	about: PromptAbout;
	card: ReactNode;
}

/** What the card's buttons do, where this window may make and open projects (not on the remote address). */
export interface VideoActions {
	/** Makes a 새 판 of the project that published `post`; rejects as the daemon does. */
	makeEdition(asked: {
		video: DockVideo["posts"];
		post: string;
		picture: string | undefined;
		withoutDraftChanges: boolean;
	}): Promise<void>;
	/** Opens the project that published `post` in the editor, at a second of it when one is given. */
	openProject(post: ChannelMetricVideo, second?: number): Promise<void>;
	/** The 새 판 last made of this video in this window, unless the dock shows its conversation. */
	made(video: DockVideo["posts"]): { name: string; show(): void } | undefined;
}

/** The picked video as the dock takes it: its posts and its card. */
function useDockVideo(
	page: ReturnType<typeof useMetricsPage>,
	pick: Picked | undefined,
	actions: VideoActions | undefined,
	cards: CardStates,
): DockVideo | undefined {
	const { state, reports, channelId, range } = page;
	const picked = pick?.key;
	// the page is drawn for more than its numbers, and finding the places a video lost is not free
	const found = useMemo(() => {
		if (!state || !reports || picked === undefined) return undefined;
		const { selected, report, rows } = shownRows(state, reports, channelId);
		const video = pickedIn(state, rows, picked);
		return (
			video && {
				selected,
				report,
				video,
				watch: cardWatch(reports, selected?.id, video),
			}
		);
	}, [state, reports, channelId, picked]);
	if (!state || !found) return undefined;
	const { selected, report, video, watch } = found;
	const [first] = video.posts;
	const [shown] = video.row.video.posts;
	if (!first || !shown) return undefined;
	const posts = video.posts.map((post) => post.id);
	const source = projectPost(video.posts);
	return {
		posts,
		// the daemon reads the numbers over this channel and period, so the talk says what the card does
		about: {
			post: shown.id,
			channel: selected?.id,
			days: range === "all" ? undefined : range,
		},
		card: (
			<PickedCard
				key={first.id}
				video={video}
				channels={state.channels}
				usual={report.usual}
				usualWord={selected ? "채널 평소" : "전체 평소"}
				watch={watch}
				at={pick?.at}
				buttons={
					actions && {
						any: source.any,
						there: !!source.post,
						state: cards.of(posts),
						made: actions.made(posts),
						onEdition: (withoutDraftChanges) => {
							const post = source.post;
							if (post)
								cards.press(posts, "edition", () =>
									actions.makeEdition({
										video: posts,
										post: post.id,
										picture: video.row.video.picture,
										withoutDraftChanges,
									}),
								);
						},
						onOpen: (second) => {
							// a second is one of the post the curve is of, which need not be the newest one
							const post =
								second === undefined || !watch || "none" in watch
									? source.post
									: watch.post;
							if (post)
								cards.press(posts, "open", () =>
									actions.openProject(post, second),
								);
						},
						onLeave: () => cards.say(posts, {}),
					}
				}
			/>
		),
	};
}

/** The 지표 page's card; the app draws the start window's frame and sidebar around it (widgets/workspace-nav). */
export function MetricsPage({
	pick,
	dock,
	actions,
	cards,
	reads = 0,
}: {
	pick?: Pick;
	dock?: MetricsDock;
	actions?: VideoActions | undefined;
	cards: CardStates;
	/** Counts the reasons to read the numbers again (a response of the dock ended). */
	reads?: number;
}) {
	const page = useMetricsPage();
	const { state, range, setRange, readFrom, head, sync, load } = page;
	const channels = state?.channels ?? [];
	// the screen stays as it is while the numbers are read: no skeleton, and the pick holds
	const read = useRef(reads);
	useEffect(() => {
		if (read.current === reads) return;
		read.current = reads;
		void load();
	}, [reads, load]);
	const video = useDockVideo(page, pick?.value, actions, cards);
	const whole = pick?.value?.whole;
	useEffect(() => {
		if (whole) setRange("all");
	}, [whole, setRange]);

	return (
		<div className="mac-card">
			<main className="mac-main">
				<header className="mac-toolbar metrics-toolbar">
					<h1 className="mac-title">지표</h1>
					<div className="mac-toolbar-actions">
						{head ? (
							<>
								<Tabs
									look="segmented"
									ariaLabel="기간"
									testId="metrics-range"
									value={String(range)}
									onValueChange={(id) => setRange(rangeOf(id))}
									items={RANGE_ITEMS}
								/>
								<span
									className="metrics-sync-last"
									data-testid="metrics-sync-last"
								>
									{state && readFrom ? (
										<LastSync sync={sync.view} channels={readFrom} />
									) : null}
								</span>
								{onlyReads() ? null : (
									<Button
										icon={
											sync.pressed === null ? (
												<RefreshIcon />
											) : (
												<LoaderIcon spinning />
											)
										}
										data-testid="metrics-sync-all"
										disabled={!state || sync.pressed !== null}
										// a narrow toolbar hides the newest read, so the hint says it too
										title={
											state
												? [
														readFrom &&
															lastSyncLine(
																sync.view.state,
																readFrom,
																!!sync.view.unread,
															),
														syncAllHint(channels),
													]
														.filter(Boolean)
														.join("\n")
												: undefined
										}
										onClick={() => void sync.sync()}
									>
										{sync.pressed === null ? "동기화" : "동기화 중..."}
									</Button>
								)}
							</>
						) : null}
						{dock?.toggle}
					</div>
				</header>
				<div className="mac-page metrics-page">
					<MetricsBody page={page} pick={pick} />
				</div>
			</main>
			{dock?.panel(video)}
		</div>
	);
}

/**
 * What the syncs have to say, in its two places: above the numbers the channels that need attention and what a press of
 * the toolbar's button or theirs did, and the chosen channel's own row, which says its own press (../lib/sync.ts).
 */
function syncSlots(
	answer: MetricsAnswer,
	sync: ReturnType<typeof useChannelSync>,
	selected: ChannelMetricsRead | undefined,
	phone: boolean,
) {
	const analysis = answer.channel_analysis;
	const imported = analysis?.channels.some(
		(channel) => channel.channelId === selected?.id,
	);
	const above = !!selected && sync.view.above;
	const own = selected ? (
		<ChannelSyncPanel
			channels={[selected]}
			// a press from elsewhere is said once, above; this row's own press is `said` and the state's errors
			control={{ ...sync, notice: null, error: null }}
			said={syncRowSays(sync.view)}
			readFailed={!sync.state && !!sync.view.unread}
			single
			quiet={!above}
			readOnly={onlyReads()}
			importedAt={imported ? analysis?.importedAt : undefined}
		/>
	) : null;
	return {
		above: (
			<>
				<ChannelSyncPanel
					channels={answer.channels.filter((c) => c.id !== selected?.id)}
					control={sync}
					single={false}
					readOnly={onlyReads()}
					inBar={phone}
				/>
				{above ? own : null}
			</>
		),
		below: above ? null : own,
	};
}

/** Everything under the page's head: the screen, under the line of a later read that failed. */
export function MetricsBody({
	page,
	phone = false,
	pick,
}: {
	page: ReturnType<typeof useMetricsPage>;
	/** The videos are lines, not a table. */
	phone?: boolean;
	pick?: Pick | undefined;
}) {
	const { state, error, retry, reading } = page;
	const failed = error ? (
		<p
			role="alert"
			className="metrics-state metrics-failed"
			data-phone={phone || undefined}
		>
			지표를 불러오지 못했습니다: {error}
			<Button
				icon={reading ? <LoaderIcon spinning /> : <RefreshIcon />}
				disabled={reading}
				// the focus stays on the button while its read is on the way
				focusableWhenDisabled
				onClick={retry}
			>
				다시 읽기
			</Button>
		</p>
	) : null;
	if (!state) return failed ?? <MetricsSkeleton phone={phone} />;
	return (
		<>
			{failed}
			<MetricsScreen page={page} state={state} phone={phone} pick={pick} />
		</>
	);
}

function MetricsScreen({
	page: { sync, error, range, reports, channelId, setChannelId },
	state,
	phone,
	pick,
}: {
	page: ReturnType<typeof useMetricsPage>;
	state: MetricsAnswer;
	phone: boolean;
	pick: Pick | undefined;
}) {
	if (state.channels.length === 0)
		return (
			<div className="metrics-state metrics-first">
				<p>연결된 채널이 없습니다.</p>
				{onlyReads() ? (
					<p>게시 채널은 Mac의 Fishcut 설정에서 연결하세요.</p>
				) : (
					<Button
						icon={<SettingsIcon />}
						data-testid="metrics-connect"
						onClick={() => openSettings("publishing")}
					>
						설정에서 게시 채널 연결
					</Button>
				)}
			</div>
		);
	// on a phone the line of the failed read says that the Mac does not answer, for the sync too
	const control = phone && error ? { ...sync, error: null } : sync;
	return reports ? (
		<MetricsView
			answer={state}
			reports={reports}
			pick={pick}
			days={range === "all" ? undefined : range}
			phone={phone}
			channelId={channelId}
			onChannel={setChannelId}
			onConnect={onlyReads() ? undefined : () => openSettings("publishing")}
			notes={(selected) => syncSlots(state, control, selected, phone)}
			post={(post) => <PostDetail video={post} />}
		/>
	) : null;
}
