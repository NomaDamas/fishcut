// The page's one way to change a document: daemon commands (POST /apply), undo/redo, and gestures (a drag sends
// many updates and ends as one history entry). The result comes back through the project's event stream, so
// this class keeps no document of its own; it only reports the last error and whether a gesture is open.
import type { Json } from "@fishcut/core/kernel";
import { desktopMediaKind } from "@fishcut/core/protocol/media-import";
import {
	type CommandJson,
	DaemonError,
	daemon,
	type ImportAnswer,
	runJob,
} from "@/shared/api";
import { errorMessage, errorSentence, Store } from "@/shared/lib";
import { type DraftRefusal, draftSegmentsOf } from "./draft-verdicts.ts";

export interface EditState {
	/** Last refused edit (or a warning about one that was taken, #1814), shown in the warning band until the next edit works. */
	error: string | null;
	/**
	 * The last edit was refused because CapCut changed this project's draft after Fishcut last wrote it
	 * (`draft_changed`, #1376): the band offers to re-import the draft (`reimportDraft`).
	 */
	draftChanged: boolean;
	/**
	 * The 조각 the last refusal names as outside the CapCut draft (`details.segments` of a `draft_unsupported`, #1561,
	 * #1534): the band offers to select them. Empty for any other refusal.
	 */
	draftSegments: readonly string[];
	/** A drag of this window is open (undo waits for it). */
	dragging: boolean;
	/** Requests in flight (the toolbar shows a busy mark). */
	pending: number;
}

/**
 * The warning band's line for a refused edit: the table's sentence for the daemon's code, else the first reason a
 * rejected batch names (`details[0]`, the command's own sentence), else the daemon's sentence. Never the code.
 */
function describe(error: unknown): string {
	if (error instanceof DaemonError && errorSentence(error.code) === undefined) {
		const details = (error.body as { details?: { message?: string }[] })
			.details;
		const first = Array.isArray(details) ? details[0]?.message : undefined;
		if (first) return first;
	}
	return errorMessage(error);
}

/** The file picker accepts known desktop extensions and media MIME hints; the daemon verifies the content. */
export function isMediaFile(file: { name: string; type: string }): boolean {
	return (
		desktopMediaKind(file.name) !== undefined ||
		/^(image|video|audio)\//.test(file.type)
	);
}

/** One open drag. Updates are coalesced: one request in flight, the latest waiting one replaces older ones. */
export class Gesture {
	#inflight: Promise<unknown> | undefined;
	#queued: CommandJson | CommandJson[] | undefined;
	#closed = false;
	/** True once the daemon took at least one update. */
	accepted = false;
	/**
	 * Why the daemon refused the last update it answered, or undefined when it took that one (or none was refused). A drag
	 * that ends on a refused update lands the last one the daemon took, so the screen can say why it stopped (#1814).
	 */
	refusal: string | undefined;

	constructor(
		private readonly projectId: string,
		private readonly id: Promise<string>,
		private readonly onError: (e: unknown) => void,
		private readonly onEnd: () => void,
	) {}

	update(commands: CommandJson | CommandJson[]): void {
		if (this.#closed) return;
		this.#queued = commands;
		if (!this.#inflight) this.#pump();
	}

	#pump(): void {
		const next = this.#queued;
		if (next === undefined) return;
		this.#queued = undefined;
		this.#inflight = this.id
			.then((gid) => daemon.gestureUpdate(this.projectId, gid, next))
			.then((r) => {
				if (r.accepted) this.accepted = true;
				// an answer without `errors` (a refusal with no reason, or a stand-in daemon) leaves no sentence, not a throw
				this.refusal = r.accepted ? undefined : r.errors?.[0]?.message;
			})
			.catch(this.onError)
			.finally(() => {
				this.#inflight = undefined;
				this.#pump();
			});
	}

	async #drain(): Promise<void> {
		while (this.#inflight || this.#queued !== undefined) {
			if (!this.#inflight) this.#pump();
			await this.#inflight;
		}
	}

	/** Ends the drag as one history entry (none when no update was taken). */
	async commit(): Promise<void> {
		if (this.#closed) return;
		try {
			await this.#drain();
			this.#closed = true;
			await daemon.gestureCommit(this.projectId, await this.id);
		} catch (e) {
			this.onError(e);
		} finally {
			this.#closed = true;
			this.onEnd();
		}
	}

	/** Drops the drag: the document goes back to where it was at begin. */
	async cancel(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#queued = undefined;
		try {
			await this.#inflight;
			await daemon.gestureCancel(this.projectId, await this.id);
		} catch (e) {
			this.onError(e);
		} finally {
			this.onEnd();
		}
	}
}

/** The band's state when no refusal is shown. */
const NO_ERROR = { error: null, draftChanged: false, draftSegments: [] };

/** Presses of one run (arrow-key nudges of one segment) closer together than this are one history entry. */
export const RUN_GAP_MS = 600;

/** An open run of small edits to one target that the daemon keeps as one history entry (`amend_entry`). */
interface EditRun {
	key: string;
	/** The entry the first edit of the run made; later edits fold into it. */
	entry: string | undefined;
	/** When the last edit of the run was asked for (ms of `now`). */
	last: number;
	inflight: Promise<unknown> | undefined;
	queued: { commands: CommandJson | CommandJson[]; label: string } | undefined;
}

export class DocumentEditor {
	readonly store = new Store<EditState>({
		...NO_ERROR,
		dragging: false,
		pending: 0,
	});
	#editRun: EditRun | undefined;
	/** Why the daemon refuses these commands in a CapCut draft project, when it was asked (#1534); null otherwise. */
	#refusalOf: ((commands: CommandJson[]) => DraftRefusal | null) | undefined;

	constructor(
		readonly projectId: string,
		private readonly now: () => number = () => performance.now(),
	) {}

	async #run<T>(work: () => Promise<T>): Promise<T | undefined> {
		this.store.set((s) => ({ ...s, pending: s.pending + 1 }));
		try {
			const result = await work();
			this.clearError();
			return result;
		} catch (error) {
			this.#refused(error);
			return undefined;
		} finally {
			this.store.set((s) => ({ ...s, pending: s.pending - 1 }));
		}
	}

	/**
	 * Every edit the controls send passes here (`apply`, `runEdit`): commands the daemon already said it refuses for
	 * this draft project are not sent, and the reason shows in the warning band (#1534). The commit guard stays the
	 * last judge of everything else.
	 */
	setDraftRefusal(
		refusalOf: ((commands: CommandJson[]) => DraftRefusal | null) | undefined,
	): void {
		this.#refusalOf = refusalOf;
	}

	/** True (after showing why) when the daemon refuses these commands. */
	#refusedByDraft(commands: CommandJson | CommandJson[]): boolean {
		const why = this.#refusalOf?.(
			Array.isArray(commands) ? commands : [commands],
		);
		if (why) this.refuse(why);
		return !!why;
	}

	/** One command or an atomic batch as one history entry. Empty batches send nothing. */
	apply(commands: CommandJson | CommandJson[], label: string) {
		if (Array.isArray(commands) && commands.length === 0)
			return Promise.resolve(undefined);
		if (this.#refusedByDraft(commands)) return Promise.resolve(undefined);
		this.#endRun();
		return this.#run(() => daemon.apply(this.projectId, commands, label));
	}

	/** True while a run with this key is open: its last edit was asked for less than RUN_GAP_MS ago. */
	runOpen(key: string): boolean {
		const r = this.#editRun;
		return !!r && r.key === key && this.now() - r.last < RUN_GAP_MS;
	}

	/**
	 * One edit of a run (an arrow-key nudge): the first edit of a run is a new history entry, and every later one
	 * with the same key less than RUN_GAP_MS after the previous folds into that entry (the daemon's `amend_entry`),
	 * so a burst of presses is one undo step. The commands carry absolute values (the caller adds the run up), so
	 * only the latest waiting edit is sent. Any other edit, undo, redo or drag ends the run.
	 */
	runEdit(
		key: string,
		commands: CommandJson | CommandJson[],
		label: string,
	): void {
		if (this.#refusedByDraft(commands)) return;
		if (!this.runOpen(key))
			this.#editRun = {
				key,
				entry: undefined,
				last: 0,
				inflight: undefined,
				queued: undefined,
			};
		const run = this.#editRun as EditRun;
		run.last = this.now();
		run.queued = { commands, label };
		if (!run.inflight) this.#pumpRun(run);
	}

	#pumpRun(run: EditRun): void {
		const next = run.queued;
		if (!next) return;
		run.queued = undefined;
		run.inflight = this.#run(() =>
			daemon.apply(this.projectId, next.commands, next.label, {
				...(run.entry ? { amendEntry: run.entry } : {}),
			}),
		)
			.then((r) => {
				if (r?.entry) run.entry = r.entry.id;
			})
			.finally(() => {
				run.inflight = undefined;
				this.#pumpRun(run);
			});
	}

	/** Ends the open run; a nudge still waiting to be sent is dropped. */
	#endRun(): void {
		if (this.#editRun) this.#editRun.queued = undefined;
		this.#editRun = undefined;
	}

	/**
	 * A daemon job that ends in one edit (the timeline menu's 정지 화면, 거꾸로 재생, 편집점으로 나누기, #1168): the job makes
	 * the file and applies one command batch, so it is one history entry. Undefined when it fails (the error shows).
	 */
	job(type: string, params: { [key: string]: Json }) {
		this.#endRun();
		return this.#run(() => runJob(this.projectId, type, params, () => {}));
	}

	/** Shows why the daemon refuses an edit the screen held back (#1534), with the 조각 it names. */
	refuse(refusal: DraftRefusal): void {
		this.store.set((s) => ({
			...s,
			error: refusal.reason,
			draftChanged: false,
			draftSegments: refusal.segments ?? [],
		}));
	}

	/** Show a message in the edit error band (a menu item that could not run). */
	fail(message: string): void {
		this.store.set((s) => ({ ...s, error: message }));
	}

	undo() {
		this.#endRun();
		return this.#run(() => daemon.undo(this.projectId));
	}

	redo() {
		this.#endRun();
		return this.#run(() => daemon.redo(this.projectId));
	}

	importMedia(file: File): Promise<ImportAnswer | undefined> {
		// #1010: a file that is no picture, clip or sound (a dropped .txt) is turned away here, in words, before the
		// daemon copies it into the project and answers with ffprobe's error
		if (!isMediaFile(file)) {
			this.fail(`${file.name}: 영상, 사진, 오디오 파일만 넣을 수 있습니다`);
			return Promise.resolve(undefined);
		}
		return this.#run(() => daemon.importMedia(this.projectId, file));
	}

	/** Open a drag. The begin request starts now; updates wait for its id. */
	gesture(label: string): Gesture {
		this.#endRun();
		this.store.set((s) => ({ ...s, dragging: true }));
		const id = daemon
			.gestureBegin(this.projectId, label)
			.then((r) => r.gesture_id);
		const onError = (e: unknown) => this.#refused(e);
		id.catch(onError);
		return new Gesture(this.projectId, id, onError, () =>
			this.store.set((s) => ({ ...s, dragging: false })),
		);
	}

	clearError(): void {
		this.store.set((s) => ({ ...s, ...NO_ERROR }));
	}

	/**
	 * Starts this draft project over from its CapCut draft as it is now: the draft's own change stays, the undo list
	 * is emptied (its entries describe the old draft). The way out the band offers after `draft_changed`.
	 */
	reimportDraft() {
		this.#endRun();
		return this.#run(() => daemon.reimportDraft(this.projectId));
	}

	#refused(error: unknown): void {
		const draftChanged =
			error instanceof DaemonError && error.code === "draft_changed";
		const segments =
			error instanceof DaemonError && error.code === "draft_unsupported"
				? draftSegmentsOf(error.body)
				: [];
		this.store.set((s) => ({
			...s,
			error: describe(error),
			draftChanged,
			draftSegments: segments,
		}));
	}
}
