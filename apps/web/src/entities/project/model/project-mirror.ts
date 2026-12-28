// The page's mirror of one open project. The daemon owns the document and its history; the page reads the
// document once, then refetches it on every `committed` and `updated` (gesture) event of the project's stream. Nothing here
// edits the document: edits are daemon commands, and their result comes back through the same stream.
import type { VideoDocument } from "@fishcut/core/document";
import { isFrameRateRenderable, type TextTable } from "@fishcut/core/planner";
import {
	type CommittedEvent,
	DaemonError,
	daemon,
	type FontInfo,
	type ProjectSummary,
	windowEvents,
} from "@/shared/api";
import { errorMessage, Store } from "@/shared/lib";

export interface ProjectView {
	phoneAi?: boolean;
	status: "loading" | "ready" | "error";
	summary: ProjectSummary | null;
	doc: VideoDocument | null;
	/** Text layouts the daemon made for this document revision (planner input). */
	table: TextTable;
	/** Fonts that table was measured with (load them before drawing). */
	fonts: FontInfo[];
	/** Font families a text can pick (the project's fonts, then the library's). */
	families: string[];
	/** Those of them the library has (an online font of the same name is not offered). */
	libraryFamilies: string[];
	error: string | null;
	/** With `error`: the daemon is there and does not have this project open (taken out of the lists). */
	closed?: boolean;
	/** The event stream is connected; false while it reconnects. */
	live: boolean;
	/** The last committed event, for anything that wants to know what changed. */
	last: CommittedEvent | null;
	/**
	 * What the last write of this draft project's CapCut draft warned about (`draft_written`, #1482): part of an edit
	 * is a value CapCut ignores, or an undo brought one back. Empty again after a write without a warning.
	 */
	draftWarnings: readonly string[];
	/**
	 * The folders a stopped write left beside this CapCut draft project's draft (`draft_leftover`, #1478, #1493): each
	 * is what Fishcut set aside before that write (the draft, or the files that write was to change, as they were), and Fishcut never deletes them (PR #1452, #1856). The daemon sends it right
	 * after `hello` and after each `draft_written` while such a folder is there, never for another project, so the list
	 * is cleared on those two and filled again by the event that follows them. Null when there is none.
	 */
	draftLeftover: DraftLeftover | null;
	/**
	 * Counts the `draft_written` events and the stream's `hello`s (each connection, a reconnect too): the draft can be
	 * written without a new revision (a waiting job's result), and events can be missed while the stream is down, so
	 * an answer about the draft taken before either may be old (#1534).
	 */
	draftWrites: number;
	connections: number;
	/** Counts the `video_channel` events: somebody (this window, the CLI, the AI workroom) picked the 올릴 채널 (#2290). */
	channelPicks: number;
}

/** The data of a `draft_leftover` event. */
export interface DraftLeftover {
	draft: string;
	folders: readonly string[];
}

const INITIAL: ProjectView = {
	status: "loading",
	summary: null,
	doc: null,
	table: {},
	fonts: [],
	families: [],
	libraryFamilies: [],
	error: null,
	live: false,
	last: null,
	draftWarnings: [],
	draftLeftover: null,
	draftWrites: 0,
	connections: 0,
	channelPicks: 0,
};

export class ProjectMirror {
	readonly store = new Store<ProjectView>(INITIAL);
	#events: ReturnType<typeof windowEvents> | undefined;
	#loading: Promise<void> | undefined;
	#again = false;
	#stopped = false;
	#generation = 0;
	#closed = false;

	constructor(readonly id: string) {}

	#eventJson<T>(event: Event): T | null {
		try {
			return JSON.parse((event as MessageEvent<string>).data) as T;
		} catch (error) {
			const detail = errorMessage(error);
			this.store.set((v) => ({
				...v,
				error: `데몬이 보낸 알림을 해석하지 못했습니다: ${detail}`,
			}));
			return null;
		}
	}

	start(): void {
		this.#stopped = false;
		this.#events = windowEvents(daemon.eventsUrl(this.id));
		this.#events.addEventListener("hello", () => {
			this.#closed = false;
			// a draft_leftover follows at once when a left folder is still there
			this.store.set((v) => ({
				...v,
				live: true,
				draftLeftover: null,
				connections: v.connections + 1,
			}));
			void this.refresh(); // covers commits made while the stream was down
		});
		this.#events.addEventListener("phone_permissions", () => {
			this.#generation++;
			this.store.set((view) => ({ ...view, phoneAi: false }));
			void this.refresh();
		});
		this.#events.addEventListener("committed", (e) => {
			const last = this.#eventJson<CommittedEvent>(e);
			if (!last) return;
			this.store.set((v) => ({ ...v, last }));
			void this.refresh();
		});
		// every write of the draft, whatever made it (an edit, an undo, a drag, a job's result), says what it warned about
		this.#events.addEventListener("draft_written", (e) => {
			const data = this.#eventJson<{ warnings?: string[] }>(e);
			if (!data) return;
			const { warnings } = data as {
				warnings?: string[];
			};
			this.store.set((v) => ({
				...v,
				draftWarnings: warnings ?? [],
				draftLeftover: null,
				draftWrites: v.draftWrites + 1,
			}));
		});
		this.#events.addEventListener("draft_leftover", (e) => {
			const data = this.#eventJson<DraftLeftover>(e);
			if (!data) return;
			const { draft, folders } = data;
			this.store.set((v) => ({
				...v,
				draftLeftover: folders.length > 0 ? { draft, folders } : null,
			}));
		});
		this.#events.addEventListener("video_channel", () =>
			this.store.set((v) => ({ ...v, channelPicks: v.channelPicks + 1 })),
		);
		// A drag in progress (this window's or another's) and its cancel: redraw, nothing was recorded.
		this.#events.addEventListener("updated", () => void this.refresh());
		this.#events.addEventListener(
			"gesture_canceled",
			() => void this.refresh(),
		);
		this.#events.addEventListener("revoked", () =>
			this.#end("이 휴대폰의 연결이 해제되었습니다."),
		);
		this.#events.addEventListener("closed", () => {
			this.#closed = true;
			this.#end("데몬에서 프로젝트가 닫혔습니다.", true);
		});
		this.#events.onerror = () =>
			this.store.set((v) => ({
				...v,
				live: false,
				// a page without the document says already why there is none (the Mac disconnected this phone): the stream
				// tries again and again, and must not write over it
				error:
					(v.status === "error" && v.error) ||
					"데몬과의 연결이 끊겼습니다. 데몬을 확인한 뒤 다시 시도하세요.",
			}));
	}

	/**
	 * Opens the event stream again (the leftover band's 다시 확인): the daemon tells a stream it opens whether a left
	 * folder is still there, so a folder the person removed drops off without waiting for the next write.
	 */
	recheck(): void {
		this.#events?.close();
		this.start();
	}

	/** A second open request must refresh a closed mirror, while a healthy editor keeps its state. */
	reopenIfClosed(): void {
		if (this.#closed) {
			this.recheck();
			void this.refresh();
		}
	}

	/** Drops the document, says why, and asks the daemon nothing more until `recheck`. */
	#end(error: string, closed = false): void {
		this.stop();
		this.store.set({ ...INITIAL, status: "error", error, closed });
	}

	stop(): void {
		this.#generation++;
		this.#stopped = true;
		this.#events?.close();
		this.#events = undefined;
	}

	/** Reads the document and its text layouts; a refresh asked for while one runs runs once more after it. */
	refresh(): Promise<void> {
		if (this.#loading) {
			this.#again = true;
			return this.#loading;
		}
		this.#loading = (async () => {
			do {
				this.#again = false;
				await this.#load();
			} while (this.#again && !this.#stopped);
		})().finally(() => {
			this.#loading = undefined;
		});
		return this.#loading;
	}

	async #load(): Promise<void> {
		const generation = this.#generation;
		try {
			const { project, doc, ai_enabled } = await daemon.getProject(this.id);
			if (this.#stopped || this.#generation !== generation) return;
			// The table must belong to the same revision; an edit in between makes the loop read again.
			// An older document can still be read and corrected when its rate cannot be planned.
			const layout = isFrameRateRenderable(doc.canvas.fps)
				? await daemon.textLayout(this.id)
				: null;
			if (layout && layout.revision !== project.revision) {
				this.#again = true;
				return;
			}
			if (this.#stopped || this.#generation !== generation) return;
			this.store.set((v) => ({
				...v,
				status: "ready",
				summary: project,
				phoneAi: ai_enabled === true,
				doc,
				table: layout?.table ?? {},
				fonts: layout?.fonts ?? [],
				families: layout?.families ?? [],
				libraryFamilies: layout?.library_families ?? [],
				error: null,
				closed: false,
			}));
		} catch (error) {
			if (this.#stopped || this.#generation !== generation) return;
			// the Mac disconnected this phone. Its stream is refused too, and each new try would write 끊겼습니다 over the reason
			if (
				error instanceof DaemonError &&
				error.code === "phone_access_required"
			)
				return this.#end(error.message);
			this.store.set((v) => ({
				...v,
				status: v.doc ? v.status : "error",
				error: errorMessage(error),
				closed:
					error instanceof DaemonError && error.code === "project_not_open",
			}));
		}
	}
}
