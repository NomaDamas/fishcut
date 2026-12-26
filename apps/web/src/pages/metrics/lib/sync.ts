// What the 지표 page shows of the sync besides each channel's state (#2655): whether the chosen channel's row stands
// above the numbers, what that row says of its own press and what is said above the numbers. One value and one function
// of an event, so the rules are tested without a page; ui/ChannelSync.tsx feeds it the events.
//
// The row's button does not move from under the pointer (#2655, #2657). A press on the row does not lift it: not while
// it runs, not for what it brought. It puts no new line above the numbers either; what it has to say goes to the row.
import type {
	ChannelSyncAnswer,
	ChannelSyncResult,
	ChannelSyncState,
	ChannelSyncStatus,
} from "@/shared/api";
import { syncErrorText } from "@/shared/lib";

/** The "press" that was made without a channel (the toolbar's button). */
export const SYNC_ALL = "__sync_all__";

/**
 * Whether the channel's sync has something for the person to do: its last sync failed in part or in full, or it must be
 * connected again to read a part (`needs_reconnect` is a note, not a warning, but its row carries the way to the 게시
 * 채널 settings). The 전체 view lists these channels.
 */
export function syncNeedsAttention(
	status: Pick<ChannelSyncStatus, "attemptedAt" | "syncedAt" | "errors">,
): boolean {
	return status.errors.length > 0 || (!!status.attemptedAt && !status.syncedAt);
}

/** What a press did, in one line (the answer's counts). */
export function syncNotice(answer: ChannelSyncAnswer): string {
	const read = answer.results.filter(
		(r) => r.status === "synced" || r.status === "partial",
	);
	const count = (status: string) =>
		answer.results.filter((r) => r.status === status).length;
	const failed = count("failed");
	const skipped = count("skipped");
	const added = read.reduce((sum, r) => sum + r.added, 0);
	const parts = [
		read.length === 0
			? "읽은 채널이 없습니다"
			: `${read.length}개 채널을 읽었습니다. 새 영상 ${added}개`,
	];
	if (failed)
		parts.push(`읽지 못한 채널 ${failed}개(이유는 채널 줄에 있습니다)`);
	if (skipped) parts.push(`건너뜀 ${skipped}개(다른 작업이 채널을 쓰는 중)`);
	return parts.join(". ");
}

/** The line above the numbers that says what a press did, and the channels it did not read. */
export interface Said {
	readonly text: string;
	readonly unread: readonly string[];
}

/**
 * The line above the numbers once a press is answered. `row`: the channel whose own row was pressed and is still on
 * screen. The row says what was read and what was not, so no line is made. An earlier line stays, unless it says this
 * channel was not read and now all of it was.
 */
export function saidAfter(
	before: Said | null,
	answer: ChannelSyncAnswer,
	row?: string,
): Said | null {
	if (row) {
		const all =
			answer.results.length > 0 &&
			answer.results.every((r) => r.status === "synced");
		return all && before?.unread.includes(row) ? null : before;
	}
	return {
		text: syncNotice(answer),
		unread: answer.results.flatMap((r) =>
			r.status === "failed" || r.status === "skipped" ? [r.channelId] : [],
		),
	};
}

export interface SyncView {
	/** The chosen channel; undefined for 모든 채널. */
	readonly chosen: string | undefined;
	/** Null until the first read of the state that succeeded. */
	readonly state: ChannelSyncState | null;
	/** The press that waits for its answer; `channel` is `SYNC_ALL` for the toolbar's. */
	readonly press: {
		readonly channel: string;
		readonly ownRow: boolean;
	} | null;
	/** The chosen channel's row stands above the numbers. It stays there while the channel is chosen. */
	readonly above: boolean;
	/** The last press on the chosen channel's own row, once it ended. */
	readonly held: {
		readonly channel: string;
		/** The attempt times that press made or saw; a state with one of them does not lift the row. */
		readonly attempts: readonly (string | null)[];
		/** The channel's part of the answer, or why the press was refused. */
		readonly result?: ChannelSyncResult;
		readonly refused?: string;
	} | null;
	/** Above the numbers: what a press did, and why one was refused. */
	readonly notice: Said | null;
	readonly refused: string | null;
	/** Why the last read of the state failed. `onRow`: the failing began while the chosen row was pressed, so the row says it. */
	readonly unread: { readonly why: string; readonly onRow: boolean } | null;
}

export const SYNC_VIEW: SyncView = {
	chosen: undefined,
	state: null,
	press: null,
	above: false,
	held: null,
	notice: null,
	refused: null,
	unread: null,
};

export type SyncEvent =
	| { readonly type: "choose"; readonly channel: string | undefined }
	| { readonly type: "read"; readonly state: ChannelSyncState }
	| { readonly type: "unread"; readonly why: string }
	| {
			readonly type: "press";
			readonly channel?: string;
			readonly ownRow?: boolean;
	  }
	// the end of a press, after the read of the state that follows it
	| { readonly type: "answered"; readonly answer: ChannelSyncAnswer }
	| { readonly type: "refused"; readonly why: string };

const statusOf = (view: SyncView, channel: string | undefined) =>
	view.state?.channels.find((c) => c.channelId === channel);
const rowPressed = (view: SyncView) =>
	!!view.press?.ownRow && view.press.channel === view.chosen;
const heldRow = (view: SyncView) =>
	view.held && view.held.channel === view.chosen ? view.held : null;

function after(view: SyncView, event: SyncEvent): SyncView {
	switch (event.type) {
		case "choose": {
			if (event.channel === view.chosen) return view;
			const status = statusOf(view, event.channel);
			return {
				...view,
				chosen: event.channel,
				// a newly chosen row starts above the numbers when there is something to act on, whatever brought it
				above: !!status && syncNeedsAttention(status),
				held: null,
				unread: view.unread && { ...view.unread, onRow: false },
			};
		}
		case "read":
			return { ...view, state: event.state, unread: null };
		case "unread":
			return {
				...view,
				unread: {
					why: event.why,
					// a line that already stands keeps its place while reads go on failing
					onRow: view.unread ? view.unread.onRow : rowPressed(view),
				},
			};
		case "press":
			return {
				...view,
				press: {
					channel: event.channel ?? SYNC_ALL,
					ownRow: !!event.ownRow && !!event.channel,
				},
				// what the row said of its earlier press goes; that press's attempts still do not lift it
				held: view.held && {
					channel: view.held.channel,
					attempts: view.held.attempts,
				},
				// the row's own press leaves the lines above the numbers: one leaving would move its button
				refused: event.ownRow ? view.refused : null,
				notice: event.channel ? view.notice : null,
			};
		default: {
			if (!view.press) return view;
			// the pressed row is on screen only while its channel is still the chosen one
			const row =
				view.press.ownRow && view.press.channel === view.chosen
					? view.chosen
					: undefined;
			const answer = event.type === "answered" ? event.answer : undefined;
			const why = event.type === "refused" ? event.why : undefined;
			const ended = {
				...view,
				press: null,
				notice: answer
					? saidAfter(view.notice, answer, row)
					: row
						? view.notice
						: null,
			};
			if (!row) return { ...ended, refused: why ?? null };
			const result = answer?.results.find((r) => r.channelId === row);
			return {
				...ended,
				held: {
					channel: row,
					attempts: [
						statusOf(view, row)?.attemptedAt ?? null,
						...(result ? [result.attemptedAt] : []),
					],
					result,
					refused: why,
				},
			};
		}
	}
}

export function syncStep(view: SyncView, event: SyncEvent): SyncView {
	const next = after(view, event);
	const status = statusOf(next, next.chosen);
	// something to act on lifts the chosen row, unless the row's own press is running or brought it
	const lifts =
		!!status &&
		syncNeedsAttention(status) &&
		!rowPressed(next) &&
		!heldRow(next)?.attempts.includes(status.attemptedAt);
	return lifts && !next.above ? { ...next, above: true } : next;
}

/** What the chosen channel's row says beyond its state: what its own press brought that the state does not keep. */
export function syncRowSays(view: SyncView): string | undefined {
	const held = heldRow(view);
	if (held?.refused) return held.refused;
	const result = held?.result;
	if (result?.status === "skipped")
		return "다른 작업이 채널을 쓰는 중이라 건너뛰었습니다.";
	if (result && result.status !== "synced") {
		// why it was not read is in the state (under the row's errors), unless the daemon could not store this attempt
		const stored = statusOf(view, view.chosen)?.attemptedAt;
		if (!stored || stored < result.attemptedAt)
			return result.errors.map(syncErrorText).join(", ");
	}
	return view.unread?.onRow ? view.unread.why : undefined;
}

/** The line above the numbers about what did not work: a refused press, else a state that could not be read. */
export function syncErrorAbove(view: SyncView): string | null {
	return (
		view.refused ?? (view.unread && !view.unread.onRow ? view.unread.why : null)
	);
}
