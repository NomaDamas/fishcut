// The 동기화 part of the 지표 page (glossary 동기화, #1674, #2197): the toolbar's one button reads every connected channel, the
// time beside it is the newest read, and the rows say what went wrong. The 전체 view lists only the channels whose last sync
// failed or that must be connected again, each with its reason and its own button; a chosen channel has its own row (the
// time of its last sync, what it found, the next automatic sync and its button), which stands above the numbers when
// there is something to act on and under the table otherwise. Where it stands and what is said where is ../lib/sync.ts.
// The state comes from GET /api/publishing/sync (stored files only, so polling it asks no service); a press is POST
// /api/publishing/sync and the answer comes when the reads end. The daemon reads every connected channel every 6 hours.
// A button's hint says how many requests one Instagram sync can send (the toolbar's too when an Instagram channel is
// connected).
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
	type ChannelMetricsRead,
	type ChannelSyncState,
	type ChannelSyncStatus,
	DaemonError,
	daemon,
	unanswered,
} from "@/shared/api";
import {
	CHANNEL_SYNC_INTERVAL_HOURS,
	dayClockText,
	errorMessage,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	isSyncWarning,
	openSettings,
	syncErrorText,
} from "@/shared/lib";
import { Button, LoaderIcon, RefreshIcon, WarningIcon } from "@/shared/ui";
import {
	SYNC_ALL,
	SYNC_VIEW,
	type SyncView,
	syncErrorAbove,
	syncNeedsAttention,
	syncNotice,
	syncStep,
} from "../lib/sync.ts";

/** How often the state is read while something syncs or nothing answers (it reads stored files only). */
const POLL_MS = 2000;

/** What the last sync of a channel did, in one line. */
export function syncStateLine(
	status: Pick<
		ChannelSyncStatus,
		"attemptedAt" | "syncedAt" | "listed" | "added" | "errors"
	>,
	running: boolean,
): string {
	if (running) return "읽는 중...";
	if (!status.attemptedAt) return "아직 동기화하지 않음";
	if (!status.syncedAt)
		return `${dayClockText(status.attemptedAt)}에 시도했지만 영상 목록을 읽지 못함`;
	const read = `${dayClockText(status.syncedAt)}에 읽음 · 영상 ${status.listed ?? 0}개, 새 영상 ${status.added ?? 0}개`;
	return status.attemptedAt > status.syncedAt &&
		status.errors.some((e) => e.scope === "sync")
		? `${read} · ${dayClockText(status.attemptedAt)}에 다시 시도했지만 읽지 못함`
		: read;
}

/** When the daemon's timer syncs the channel next. */
export function syncNextLine(
	status: Pick<ChannelSyncStatus, "nextAutoAt">,
): string {
	return status.nextAutoAt
		? `다음 자동 동기화 ${dayClockText(status.nextAutoAt)}`
		: "자동 동기화가 꺼져 있음";
}

/** How many requests one Instagram sync can send, and for what (the core's numbers). */
const INSTAGRAM_CALLS = `Instagram에는 한 번에 최대 ${INSTAGRAM_SYNC_REQUESTS_MAX}번 묻습니다(게시물 목록 1회, 팔로워 1회, 최근 릴스의 인사이트 릴스마다 ${INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL}회, 최대 ${INSTAGRAM_SYNC_INSIGHTS_MAX}개, 인사이트를 받은 적 없는 옛 게시물 최대 ${INSTAGRAM_BACKFILL_MEDIA_PER_SYNC}개, 계정 인사이트 ${INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS}회, 댓글이 달린 최근 게시물의 댓글 글 최대 ${INSTAGRAM_SYNC_COMMENTS_MAX}회, 서비스가 새 필드를 거절하면 목록과 팔로워를 다시 묻는 ${INSTAGRAM_SYNC_FALLBACK_REQUESTS}회)`;
const READS = `영상 목록, 영상별 지표, 팔로워 수를 서비스에서 다시 읽습니다. 데몬이 켜져 있으면 ${CHANNEL_SYNC_INTERVAL_HOURS}시간마다 스스로 읽습니다`;

/** What a channel's button says, and whether and why it cannot be pressed. */
export function syncButton(
	status: Pick<ChannelSyncStatus, "platform">,
	now: { running: boolean; pressing: boolean; connected: boolean },
): { label: string; disabled: boolean; hint: string } {
	const disabled = now.running || now.pressing || !now.connected;
	return {
		label: "동기화",
		disabled,
		hint: now.connected
			? `${READS}${status.platform === "instagram" ? `. ${INSTAGRAM_CALLS}` : ""}`
			: "연결이 필요합니다(설정의 게시 채널)",
	};
}

/** The toolbar button's hint: every connected channel, and Instagram's request count when one is connected. */
export function syncAllHint(
	channels: readonly Pick<ChannelMetricsRead, "platform" | "connected">[],
): string {
	const instagram = channels.some(
		(channel) => channel.platform === "instagram" && channel.connected,
	);
	return `연결한 모든 채널의 ${READS}${instagram ? `. ${INSTAGRAM_CALLS}` : ""}`;
}

/** The newest time a channel in view had its video list read; null when none was. */
export function lastSyncedAt(
	state: ChannelSyncState | null,
	channels: readonly Pick<ChannelMetricsRead, "id" | "withheld">[],
): string | null {
	const times = (state?.channels ?? []).flatMap(({ channelId, syncedAt }) =>
		channels.some((c) => c.id === channelId && !c.withheld)
			? syncedAt || []
			: [],
	);
	return times.sort().at(-1) ?? null;
}

/** Said where the page waits for the sync state, once the daemon refused or did not answer that read. */
const SYNC_UNREAD = "동기화 상태를 읽지 못함";

/** The line beside the toolbar's button. `failed`: there is no state and nothing to wait for. */
export function lastSyncLine(
	state: ChannelSyncState | null,
	channels: readonly Pick<ChannelMetricsRead, "id" | "withheld">[],
	failed = false,
): string {
	if (!state) return failed ? SYNC_UNREAD : "불러오는 중...";
	const last = lastSyncedAt(state, channels);
	return last
		? `마지막으로 읽음 ${dayClockText(last)}`
		: "아직 동기화하지 않음";
}

/** `lastSyncLine`, with a turning icon while the state is on its way: the toolbar, and under the name on a phone. */
export const LastSync = ({
	sync,
	channels,
}: {
	sync: Pick<SyncView, "state" | "unread">;
	channels: readonly Pick<ChannelMetricsRead, "id" | "withheld">[];
}) => (
	<>
		{sync.state || sync.unread ? null : (
			<>
				<LoaderIcon spinning inline size={12} />{" "}
			</>
		)}
		{lastSyncLine(sync.state, channels, !!sync.unread)}
	</>
);

/** The channels a sync reads now or still has to. */
export const channelsLeft = (state: ChannelSyncState | null): number =>
	new Set([...(state?.running ?? []), ...(state?.queued ?? [])]).size;

/** What a phone's bar says while a sync runs, in place of `LastSync`: its button turns beside it (#2719). */
export function phoneSyncLine({
	state,
	pressed,
}: Pick<ChannelSyncControl, "state" | "pressed">): string | undefined {
	const left = channelsLeft(state);
	if (left > 0) return `채널 ${left}개 읽는 중`;
	return pressed === null ? undefined : "읽는 중";
}

/** The daemon's own sentence for a refusal, else (the daemon did not answer) `otherwise`. */
const sentence = (error: unknown, otherwise: string) =>
	error instanceof DaemonError ? errorMessage(error) : otherwise;

/**
 * Whether the daemon had a press whose answer was lost (a phone that slept): it reads on, or it tried a channel of the
 * press since `before`, the state as the press began.
 */
export function pressArrived(
	before: ChannelSyncState | null,
	now: ChannelSyncState | null,
	channel?: string,
): boolean {
	if (channelsLeft(now) > 0) return true;
	if (!before) return false;
	const tried = new Map(
		before.channels.map((c) => [c.channelId, c.attemptedAt ?? ""]),
	);
	return (now?.channels ?? []).some(
		({ channelId, attemptedAt }) =>
			(channel === undefined || channelId === channel) &&
			(attemptedAt ?? "") > (tried.get(channelId) ?? ""),
	);
}

/** A page on another device than the daemon's (#2719), whose network comes and goes. */
export interface SyncFromAfar {
	/** Says what a press did, in place of the lines above the numbers: the button is in sight where those are not. */
	say(words: string, failed: boolean): void;
}

/** What a panel of sync rows shows and presses. */
export interface ChannelSyncControl {
	/** The state of every channel; null until the first read. */
	readonly state: ChannelSyncState | null;
	/** The channel id (or `SYNC_ALL`) of the press that waits for its answer; null when none. */
	readonly pressed: string | null;
	readonly notice: string | null;
	readonly error: string | null;
	/**
	 * Presses a sync: one channel, or without a channel every channel. `ownRow`: from the row of the chosen channel.
	 * Ignored while one runs.
	 */
	sync(channel?: string, ownRow?: boolean): Promise<void>;
}

/**
 * The sync state, the press and what the page shows of them (`view`). `onSynced` runs after a press ends and after a
 * sync the daemon's timer ran ended (the numbers on the page changed), so the page reads its metrics again once; with
 * `afar` also as soon as the daemon answers again after it did not.
 */
export function useChannelSync(onSynced: () => void, afar?: SyncFromAfar) {
	const [view, send] = useReducer(syncStep, SYNC_VIEW);
	const pressedRef = useRef(false);
	const stateRef = useRef<ChannelSyncState | null>(null);
	const onSyncedRef = useRef(onSynced);
	onSyncedRef.current = onSynced;
	const afarRef = useRef(afar);
	afarRef.current = afar;
	/** Nothing answered the last read from afar: the state is asked for until something does. */
	const [away, setAway] = useState(false);
	const awayRef = useRef(false);
	const gone = useCallback((now: boolean) => {
		awayRef.current = now;
		setAway(now);
	}, []);

	const load = useCallback(async () => {
		try {
			const next = await daemon.channelSyncStatus();
			const ended =
				!!stateRef.current?.running.length && next.running.length === 0;
			const back = awayRef.current;
			stateRef.current = next;
			gone(false);
			send({ type: "read", state: next });
			// the daemon's timer finished a sync, or a phone is back, whatever the daemon does now (a press reads the
			// metrics itself)
			if ((ended || back) && !pressedRef.current) onSyncedRef.current();
		} catch (e) {
			gone(!!afarRef.current && unanswered(e));
			send({
				type: "unread",
				why: sentence(e, "동기화 상태를 읽지 못했습니다."),
			});
		}
	}, [gone]);
	useEffect(() => {
		void load();
	}, [load]);
	const busy =
		view.press !== null ||
		away ||
		!!view.state?.running.length ||
		!!view.state?.queued?.length;
	useEffect(() => {
		if (!busy) return;
		const timer = setInterval(() => void load(), POLL_MS);
		return () => clearInterval(timer);
	}, [busy, load]);

	const sync = useCallback(
		async (channel?: string, ownRow?: boolean) => {
			if (pressedRef.current) return;
			pressedRef.current = true;
			send({ type: "press", channel, ownRow });
			// from afar the answer may be lost, and what the daemon had tried as the press began tells whether it arrived. It
			// is read now: the daemon's timer may have tried the channels since the page last asked
			const before =
				afarRef.current && daemon.channelSyncStatus().catch(() => null);
			const end = await daemon.syncChannels(channel).then(
				(answer) => ({ type: "answered" as const, answer }),
				(e) => ({
					type: "refused" as const,
					why: sentence(e, "동기화를 시작하지 못했습니다."),
					lost: unanswered(e),
				}),
			);
			// the press reads the state and the metrics once itself; while it is still pressed, a read of the state that
			// sees the running syncs end (the poll, or this one) does not read the metrics again
			await load();
			if (end.type === "answered")
				afarRef.current?.say(syncNotice(end.answer), false);
			else {
				// only the answer was lost when the daemon has the press: the page shows what it read, now or when the poll
				// sees its end
				const arrived =
					end.lost &&
					!awayRef.current &&
					pressArrived((await before) ?? null, stateRef.current, channel);
				if (!arrived) afarRef.current?.say(end.why, true);
			}
			send(end);
			onSyncedRef.current();
			pressedRef.current = false;
		},
		[load],
	);
	const choose = useCallback(
		(channel: string | undefined) => send({ type: "choose", channel }),
		[],
	);
	return {
		view,
		state: view.state,
		pressed: view.press?.channel ?? null,
		// said in the phone's notice; a state that cannot be read is said above the numbers there too
		notice: afar ? null : (view.notice?.text ?? null),
		error: afar ? (view.unread?.why ?? null) : syncErrorAbove(view),
		sync,
		choose,
		reread: load,
	};
}

/**
 * Sync rows. `single`: the chosen channel's row, always. Otherwise (the 전체 view) only the channels that need attention
 * (`syncNeedsAttention`) and a line while the daemon reads; nothing when all is well. `quiet`: a row under the table,
 * without the box.
 */
export function ChannelSyncPanel({
	channels,
	control,
	single,
	readOnly = false,
	inBar = false,
	importedAt,
	readFailed,
	said,
	quiet = false,
}: {
	channels: readonly ChannelMetricsRead[];
	control: ChannelSyncControl;
	single: boolean;
	/** The rows say the same and have no button (the remote address, #2520). */
	readOnly?: boolean;
	/** The page's bar says how far a sync is (a phone, #2719): only the rows are left here. */
	inBar?: boolean;
	/** When the v1 channel analysis of the chosen channel was imported (#1216); shown on its row. */
	importedAt?: string;
	/** The state was never read and the read failed (the page says why elsewhere). */
	readFailed?: boolean;
	/** What the chosen channel's own press brought that its state does not keep (`syncRowSays`). */
	said?: string;
	quiet?: boolean;
}) {
	const statuses = new Map(
		(control.state?.channels ?? []).map((c) => [c.channelId, c]),
	);
	const running = new Set(control.state?.running ?? []);
	const queued = new Set(control.state?.queued ?? []);
	const pressing = control.pressed !== null;
	const shown = channels.filter((channel) => !channel.withheld);
	const rows = single
		? shown
		: shown.filter((channel) => {
				const status = statuses.get(channel.id);
				return status ? syncNeedsAttention(status) : false;
			});
	const reading = shown.filter((channel) => running.has(channel.id)).length;
	const waiting = shown.filter((channel) => queued.has(channel.id)).length;
	// a press for a channel this panel does not list (the chosen channel's own button) is that channel's row's to say
	const asked =
		control.pressed === SYNC_ALL ||
		shown.some((channel) => channel.id === control.pressed);
	// the 전체 view hides the rows of channels that are fine, so what a sync does now is one line here
	const progress =
		single || inBar
			? ""
			: [
					reading ? `${reading}개 채널 읽는 중...` : "",
					waiting ? `${waiting}개 대기` : "",
				]
					.filter(Boolean)
					.join(" · ") || (asked ? "동기화 요청 중..." : "");
	if (!rows.length && !progress && !control.notice && !control.error)
		return null;

	return (
		<section
			className={quiet ? "metrics-sync is-quiet" : "metrics-sync"}
			data-testid="metrics-sync"
			aria-label="동기화"
		>
			{progress ? (
				<p className="metrics-muted" data-testid="metrics-sync-progress">
					<LoaderIcon spinning inline size={12} /> {progress}
				</p>
			) : null}
			{control.notice ? (
				<p
					className="metrics-muted"
					role="status"
					data-testid="metrics-sync-notice"
				>
					{control.notice}
				</p>
			) : null}
			{control.error ? (
				<p role="alert" className="metrics-sync-error">
					{control.error}
				</p>
			) : null}
			{rows.length ? (
				<ul>
					{rows.map((channel) => {
						const status = statuses.get(channel.id);
						const isRunning = running.has(channel.id);
						const isQueued = queued.has(channel.id) && !isRunning;
						// a chosen channel's row turns from the press on, before the daemon's state says it is being read
						const isReading =
							isRunning ||
							(single &&
								!isQueued &&
								(control.pressed === channel.id ||
									(control.pressed === SYNC_ALL && channel.connected)));
						const button = status
							? syncButton(status, {
									running: isRunning,
									pressing: pressing || queued.has(channel.id),
									connected: channel.connected,
								})
							: null;
						const warned = !!status?.errors.some(isSyncWarning);
						return (
							<li
								key={channel.id}
								data-testid={`metrics-sync-${channel.id}`}
								data-own={single || undefined}
								className={warned ? "is-warned" : undefined}
							>
								<div className="metrics-sync-text">
									{single ? null : (
										<strong
											className={warned ? "metrics-sync-warned" : undefined}
										>
											{warned ? <WarningIcon inline /> : null}
											{channel.name}
										</strong>
									)}
									{status ? (
										<>
											<span className="metrics-muted">
												{isReading || isQueued ? (
													<>
														<LoaderIcon spinning inline size={12} />{" "}
													</>
												) : null}
												{/* the chosen channel's row is where its read is said, so a screen reader hears it change */}
												<span role={single ? "status" : undefined}>
													{isQueued ? "동기화 대기 · " : ""}
													{syncStateLine(status, isReading)}
												</span>
												{single ? ` · ${syncNextLine(status)}` : ""}
											</span>
											{status.errors.length ? (
												<ul className="metrics-sync-errors">
													{status.errors.map((e) => (
														<li key={`${e.scope}:${e.reason}`}>
															{syncErrorText(e)}
														</li>
													))}
												</ul>
											) : null}
										</>
									) : (
										<span className="metrics-muted">
											{control.error || readFailed ? (
												SYNC_UNREAD
											) : (
												<>
													<LoaderIcon spinning inline size={12} /> 불러오는
													중...
												</>
											)}
										</span>
									)}
									{single && said ? (
										<span role="alert" className="metrics-sync-error">
											{said}
										</span>
									) : null}
									{single && importedAt ? (
										<span
											className="metrics-muted"
											data-testid="metrics-imported-at"
										>
											채널 분석 가져온 시각{" "}
											{new Date(importedAt).toLocaleString("ko-KR")}
										</span>
									) : null}
								</div>
								{readOnly ? null : (
									<div className="metrics-sync-actions">
										{status?.errors.some(
											(error) =>
												error.reason === "needs_reconnect" ||
												(error.reason === "scope_missing" &&
													error.scope !== "tiktok_business"),
										) ? (
											<Button
												variant="ghost"
												onClick={() => openSettings("publishing")}
											>
												게시 채널 설정
											</Button>
										) : null}
										{button ? (
											<Button
												icon={<RefreshIcon />}
												data-testid={`metrics-sync-button-${channel.id}`}
												disabled={button.disabled}
												// the focus stays on the pressed button while its channel is read
												focusableWhenDisabled
												title={button.hint}
												onClick={() => void control.sync(channel.id, single)}
											>
												{button.label}
											</Button>
										) : null}
									</div>
								)}
							</li>
						);
					})}
				</ul>
			) : null}
		</section>
	);
}
