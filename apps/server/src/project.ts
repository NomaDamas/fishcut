// One open project: the only owner of its document and its undo history. Every client (the CLI, any number of
// windows) goes through this object, so there is one writer per project. Methods are synchronous from reading
// the request to saving the result, so two requests never interleave inside an edit.
//
// Project folder layout:
//   <project>/document.json         the video document (serializeDocument: sorted keys, 2-space indent)
//   <project>/.fishcut/daemon.lock  pid of the daemon that has the project open (removed on close)
//   <project>/.document.json.*.tmp  short-lived temp file of an atomic save
//   <project>/.fishcut/history.json  managed and draft projects' undo and redo entries (packages/core/history/saved.ts)
//
// A draft project (a `link.json` from `./fishcut capcut`, packages/core/capcut/draft/draft-sync.ts) holds one CapCut draft's
// history: every change the history commits is first written into the draft (the history's commit guard), so a write
// the draft refuses (CapCut changed it or has it open) leaves the history as it was and the client gets the reason.
// Its history is kept on disk, so undo goes on after the daemon restarts, and its media are linked into the folder.

import { AsyncLocalStorage } from "node:async_hooks";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { seededResult } from "@fishcut/core/capcut/draft-batch";
import {
	type DraftFolder,
	isProductionDraft,
	leftoverOldFolders,
	readDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import {
	canonicalPath,
	checkDraftTarget,
	DRAFT_LINK_FILE,
	type DraftGround,
	type DraftLink,
	DraftSyncError,
	type DraftWriteReason,
	draftBatchFor,
	draftHolders,
	draftLinkOf,
	draftOpenState,
	draftProjectDir,
	draftProjectDocumentId,
	type Holder,
	keepDraftFonts,
	linkDraftMedia,
	lockDraftProject,
	mediaByStat,
	outsideDraftMessage,
	planDraftWrite,
	readDraftGround,
	readDraftLink,
	readDraftLinkState,
	type SyncOptions,
	type SyncResult,
	segmentsOutsideDraft,
	startDraftProject,
	syncDraft,
	thisMacCache,
	timelineSha,
	writeDraftLink,
} from "@fishcut/core/capcut/draft-sync";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import { resultPlaceRefusal } from "@fishcut/core/capcut/seed-for";
import { withTextFonts } from "@fishcut/core/capcut/text-fonts";
import type {
	Actor,
	ApplyResult,
	Command,
	CommandInput,
	CommandRunner,
	SegmentProposal,
} from "@fishcut/core/commands";
import {
	type Asset,
	createDocument,
	parseDocument,
	readDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type CommitReason,
	type CommittedEvent,
	History,
	type HistoryEntry,
	HistoryError,
} from "@fishcut/core/history";
import {
	loadHistory,
	SAVED_HISTORY_FILE,
	saveHistory,
} from "@fishcut/core/history/saved";
import type { Json } from "@fishcut/core/kernel";
import { DOCUMENT_FILE } from "@fishcut/core/project";
import { projectsRoot } from "@fishcut/core/protocol/project-folder";
import {
	frameOfDocument,
	frameTitleText,
	styleOfDocument,
} from "@fishcut/core/templates";
import { ApiError, apiError, safeDiagnostic } from "./errors.ts";
import { projectOutputFolder } from "./output.ts";
import { displayPath } from "./paths.ts";
import type { ProjectRegistry } from "./projects.ts";
import { acquirePidLock, atomicWriteFile, releasePidLock } from "./storage.ts";

export { DOCUMENT_FILE };
export const LOCK_FILE = join(".fishcut", "daemon.lock");
export const HISTORY_FILE = SAVED_HISTORY_FILE;

/**
 * What the real apply of one case would answer for the draft (#1534, `Project.judgeDraft`): `refused` where it would
 * answer 409 `draft_*`, `error` where the document itself rejects the commands (its 422), else the warnings it would
 * write with.
 */
export interface DraftVerdict {
	refused?: { code: string; message: string; fields?: Json; details?: Json };
	error?: { code: string; message: string };
	warnings: string[];
}

/** What a client asks of the draft write of one change (`./fishcut capcut`: where the backup goes, files). */
export interface DraftWriteRequest {
	readonly backup?: "next-to-draft" | "project" | "none";
	readonly backupDir?: string;
	readonly files?: readonly { readonly rel: string; readonly source: string }[];
	/** The CapCut cache folders the client read (the CLI's own), so the write is the one it previewed. */
	readonly cacheRoots?: readonly string[];
}

export interface ProjectEvent {
	readonly event: string;
	readonly data: Json;
}

export interface EntrySummary {
	readonly id: string;
	readonly actor: Actor;
	readonly label: string;
	readonly group: string | null;
	readonly commands: readonly string[];
}

function summarize(e: HistoryEntry): EntrySummary {
	return {
		id: e.id,
		actor: e.actor,
		label: e.label,
		group: e.group ?? null,
		commands: e.commands,
	};
}

export interface ApplyRequest {
	readonly commands: CommandInput;
	readonly actor: Actor;
	readonly label: string;
	readonly group?: string;
	readonly dryRun?: boolean;
	/** Fold this change into the top history entry when that entry has this id, was made by the same actor, and
	 *  the document has not changed since (the screen's arrow-key nudges: a run of presses is one entry). Any other
	 *  case makes a new entry as usual. */
	readonly amendEntry?: string;
	/** A draft project: how this change is written into the draft. */
	readonly draft?: DraftWriteRequest;
	/** The base the caller read the document at (`Project.baseRevision`, #1889). The project is not at that base any
	 *  more: nothing changes and the request ends with 409 `revision_changed`. Left out: no condition. */
	readonly baseRevision?: string;
}

/** The shape of a base (`Project.baseRevision`): `<instance>#<revision>`. */
export const BASE_REVISION_PATTERN = /^[0-9a-f]{8}#[0-9]+$/;

/** A gesture with no update, commit or cancel for this long is cancelled, so a closed window cannot hold the
 *  history busy (CLI edits answer `history_busy` while a gesture is open). */
export const GESTURE_IDLE_MS = 10_000;
/** `FISHCUT_GESTURE_IDLE_MS` overrides it (tests). */
export const gestureIdleMs = (): number =>
	Number(process.env.FISHCUT_GESTURE_IDLE_MS) || GESTURE_IDLE_MS;

/**
 * A draft project's request waits at most this long for its turn (`Project.draftTurn`), then gets 503
 * `draft_turn_wait` (retryable). Tests set `FISHCUT_DRAFT_TURN_WAIT_MS`.
 */
const DRAFT_TURN_WAIT_MS = 10_000;
/**
 * A turn is held at most this long (the `lsof` lookup has its own 8 s limit); then the request gets 503
 * `draft_turn_timeout`, the next one goes on, and a change the late request still tries to commit is refused.
 * Tests set `FISHCUT_DRAFT_TURN_HOLD_MS`.
 */
const DRAFT_TURN_HOLD_MS = 30_000;
/** How long an answer of `lsof` counts for a write outside a request (a job's result, a system edit). */
const HOLDERS_FRESH_MS = 10_000;
const draftTurnWaitMs = (): number =>
	Number(process.env.FISHCUT_DRAFT_TURN_WAIT_MS) || DRAFT_TURN_WAIT_MS;
const draftTurnHoldMs = (): number =>
	Number(process.env.FISHCUT_DRAFT_TURN_HOLD_MS) || DRAFT_TURN_HOLD_MS;
/**
 * A waiting job's result refused with `draft_busy` (another Fishcut write holds the draft's edit lock, for the length
 * of one write: about 6 ms on the synthetic draft, longer on a large one) is tried again this often, at most this many
 * times and for at most this long; then the refusal is reported once and the result waits for the next written change.
 * Tests set `FISHCUT_DRAFT_RETRY_MS`, `FISHCUT_DRAFT_RETRIES` and `FISHCUT_DRAFT_RETRY_LIMIT_MS`.
 */
const DRAFT_RETRY_MS = 250;
const DRAFT_RETRIES = 20;
const DRAFT_RETRY_LIMIT_MS = 10_000;
const draftRetryMs = (): number =>
	Number(process.env.FISHCUT_DRAFT_RETRY_MS) || DRAFT_RETRY_MS;
const draftRetries = (): number =>
	Number(process.env.FISHCUT_DRAFT_RETRIES) || DRAFT_RETRIES;
const draftRetryLimitMs = (): number =>
	Number(process.env.FISHCUT_DRAFT_RETRY_LIMIT_MS) || DRAFT_RETRY_LIMIT_MS;

/** The turn a request of a draft project holds: what `lsof` said just before, and whether the turn ran out. */
interface DraftTurn {
	holders: readonly Holder[] | undefined;
	expired: boolean;
}
/** The turn of the request running now (its commit guard reads it), across the request's awaits. */
const turns = new AsyncLocalStorage<DraftTurn>();

/**
 * Where a draft project starts from: the draft folder its history writes, the draft it reads (another one for a
 * `--out` edit until the first write makes `draft`), and the CapCut cache folders to read it with (the client's own,
 * so the document is the one the client previewed).
 */
export interface DraftStart {
	readonly draft: string;
	readonly source: string;
	readonly cacheRoots?: readonly string[];
}

/** Takes the edit lock of a draft project, with its refusal as the API's (409, retryable). */
export function lockDraft(dir: string, holder: string): () => void {
	try {
		return lockDraftProject(dir, holder);
	} catch (error) {
		if (error instanceof DraftSyncError)
			throw apiError(409, error.code, error.message, { retryable: true });
		throw error;
	}
}

/** The draft a project starts from, read (not imported yet). */
export function readDraftSource(root: string): DraftFolder {
	if (!existsSync(root))
		throw apiError(
			404,
			"draft_missing",
			`the draft ${root} is not there (moved or deleted?)`,
		);
	try {
		return readDraftFolder(root);
	} catch (error) {
		throw apiError(
			422,
			"draft_unreadable",
			`the draft ${root} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * `draftOpenState` for an `lsof` answer that may be missing (`found` undefined): the `.locked` marker can still say
 * open, and without it nobody knows (`unchecked`).
 */
export function draftOpenOrUnchecked(
	draft: string,
	found: readonly Holder[] | undefined,
) {
	if (found !== undefined) return draftOpenState(draft, found);
	const marked = draftOpenState(draft, []);
	return marked.open
		? marked
		: { open: true, reasons: [], unchecked: true as const };
}

/**
 * The draft as a document, the way every draft project starts (its id is the draft's own). The fonts its texts are drawn
 * in go into the draft project `dir` with it, where drawing reads them.
 */
function importDraftFolder(
	dir: string,
	folder: DraftFolder,
	target: string,
	cacheRoots?: readonly string[],
): VideoDocument {
	const fonts = capcutFonts(cacheRoots);
	let doc: VideoDocument;
	try {
		doc = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, {
					media: mediaByStat,
					cache: thisMacCache(cacheRoots),
					fonts: fonts.lookup,
				}).doc,
			),
		) as VideoDocument;
	} catch (error) {
		throw apiError(
			422,
			"draft_unreadable",
			`the draft ${folder.root} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	fonts.copyInto(dir, { replace: true });
	// A new production copy starts its edit history with the name CapCut displays.
	return canonicalPath(folder.root) !== canonicalPath(target) &&
		isProductionDraft(target)
		? { ...doc, name: basename(target) }
		: doc;
}

/**
 * Whether the draft project in `dir` still describes `draft` read from `folder`: its link names that draft, the draft
 * is the one it reads, its timeline is the one Fishcut last wrote, and the document is there.
 */
function draftProjectCurrent(
	dir: string,
	draft: string,
	folder: DraftFolder,
): boolean {
	const link = readDraftLink(dir);
	const onDisk = timelineSha(folder.root, folder.timelinePath);
	return (
		link !== undefined &&
		link.document_id !== undefined &&
		link.source === undefined &&
		canonicalPath(link.draft) === canonicalPath(draft) &&
		canonicalPath(folder.root) === canonicalPath(draft) &&
		onDisk !== undefined &&
		link.timeline_sha256 === onDisk &&
		existsSync(join(dir, DOCUMENT_FILE))
	);
}

/**
 * Opens the draft project of `start.draft` for a `./fishcut capcut` edit (`POST /api/capcut/draft-project`), starting
 * its history over when it no longer describes the draft. The daemon names the folder
 * (`<data-dir>/capcut-drafts/<key>`); nothing outside it is written.
 *
 * - Open in this daemon: in its turn, `restartDraft` (the same start-over as the screen's re-import; the project
 *   stays open and its windows get `committed` with reason `reset`).
 * - Not open: under the edit lock, a project that no longer describes the draft (or whose document does not read) is
 *   written new (`startDraftProject`: document, no saved history, link) and opened. Between the check, the write and
 *   the open there is no await, so no other request of this daemon (an open of the same folder) runs in between; the
 *   lock keeps other processes out.
 */
export async function openDraftProject(
	projects: ProjectRegistry,
	dataDir: string,
	start: DraftStart,
): Promise<{ project: Project; opened: boolean; started: boolean }> {
	const dir = draftProjectDir(dataDir, start.draft);
	const open = projects
		.list()
		.find((p) => canonicalPath(p.dir) === canonicalPath(dir));
	if (open) {
		const started = await open.draftTurn(false, async () =>
			open.restartDraft(start),
		);
		return { project: open, opened: false, started };
	}
	const release = lockDraft(dir, canonicalPath(start.draft));
	try {
		const folder = readDraftSource(start.source);
		const fresh = (): void => {
			const doc = importDraftFolder(dir, folder, start.draft, start.cacheRoots);
			startDraftProject(dir, {
				draft: start.draft,
				source: folder,
				doc: { ...doc, id: draftProjectDocumentId(start.draft) },
				documentId: doc.id,
			});
		};
		if (!draftProjectCurrent(dir, start.draft, folder)) {
			fresh();
			return { ...projects.open(dir), started: true };
		}
		try {
			return { ...projects.open(dir), started: false };
		} catch (error) {
			// a document that does not read is no history to keep: the draft starts it over
			if (
				!(error instanceof ApiError && error.body.code === "document_invalid")
			)
				throw error;
			fresh();
			return { ...projects.open(dir), started: true };
		}
	} finally {
		release();
	}
}

/**
 * How a draft project asks which processes have the draft's files open: `draftHolders` (`lsof`). The daemon takes
 * another one only from its own options (`DaemonOptions.draftHolders`): tests hold the answer back to see the moments
 * before it comes.
 */
export type HolderLookup = (
	draftDir: string,
) => Promise<readonly Holder[] | undefined>;

export interface GestureRequest {
	readonly actor: Actor;
	readonly label: string;
}

interface OpenGesture {
	readonly id: string;
	readonly actor: Actor;
	readonly label: string;
	timer: ReturnType<typeof setTimeout>;
	/** The last update's commands: a draft project's commit puts new 조각 into the draft from them (`draftBatchFor`). */
	commands?: CommandInput;
}

/**
 * Undo, redo and a job's result replay what the history already holds: never refused by the judgement (#1482). The
 * codec write before the judgement can still refuse one (#1561).
 */
function judgedAs(reason: CommitReason): DraftWriteReason {
	return reason === "undo" || reason === "redo" || reason === "write_back"
		? "replay"
		: "change";
}

/**
 * The codec's cause for a 조각 it refuses for having no CapCut fields (from-document.ts documentToDraft), as its
 * `draft_unsupported` message carries it. A test pins it, so a change of the codec's wording fails there.
 */
export const CODEC_NO_FIELDS = "a 조각 without CapCut fields";

/**
 * The assets the draft batch deletes that the caller never deletes: the pool assets it swaps for their seeded copies
 * (`draftBatchFor`). An asset the caller deletes too is left out, so a failure there stays the batch's own error.
 */
function addedDeletes(
	sent: readonly Command[],
	rewritten: readonly Command[],
): Set<unknown> {
	const deleted = (list: readonly Command[]) =>
		list
			.filter((c) => c.type === "asset.delete")
			.map((c) => (c.params as { asset_id?: unknown }).asset_id);
	const own = new Set(deleted(sent));
	return new Set(deleted(rewritten).filter((id) => !own.has(id)));
}

/** What the project list shows about a frame project (#1012): its frame and title lines, so its poster is not the empty document's. */
export function frameFacts(doc: VideoDocument): {
	frame: string | null;
	style: string | null;
	title: Json;
} {
	const frame = frameOfDocument(doc);
	return {
		frame: frame?.id ?? null,
		style: styleOfDocument(doc)?.id ?? null,
		title: (frame && frameTitleText(doc, frame)) ?? null,
	};
}

export class Project {
	readonly #history: History;
	readonly #keepHistory: boolean;
	#gesture: OpenGesture | undefined;
	readonly #listeners = new Set<(e: ProjectEvent) => void>();
	/** The listeners that are a phone's stream. */
	readonly #phones = new Set<(e: ProjectEvent) => void>();
	#revision = 0;
	/**
	 * This Project instance, for `baseRevision`: the revision counts from 0 in every instance (a daemon start, a
	 * folder opened again after a close), so the number alone could name another document state (#1889).
	 */
	readonly #instance = crypto.randomUUID().slice(0, 8);
	#savedRevision = 0;
	/** When a client last opened this project (a daemon start or a later open of the same folder), #1733. */
	#openedAt = new Date();
	#appOpenedAt: Date | undefined;
	#lastSaveError: string | null = null;
	#historySaveError: string | null = null;
	#historyWarning: string | null = null;
	#draftWriteError: string | null = null;
	#mediaLinkError: string | null = null;
	#holderLookupError: string | null = null;
	/** A draft project: it has a link.json (set at open). */
	readonly #draft: boolean;
	/** The draft write the current request asks for (undefined: the screen's default). */
	#draftRequest: DraftWriteRequest | undefined;
	/** The last draft write of this request. */
	#lastWrite: SyncResult | undefined;
	/** Draft writes of this daemon session: a judge request stops when one comes between its cases. */
	#draftWrites = 0;
	/** The screen's backup is made once per daemon session (the first write), in the project's backups/ folder. */
	#sessionBackup = false;
	/**
	 * The draft was written (or kept as a start backup) since the history started: the next write is not a start, even
	 * when it records no entry (a job's result) or the start had nothing to write. Cleared when the history starts over
	 * (`reset`); unknown after a daemon restart (false), where a history with saved entries is not a start anyway.
	 */
	#writtenSinceStart = false;
	/**
	 * The last answer of `lsof` and when it came; undefined until the first lookup finishes (nobody knows yet who has
	 * the draft open). A write outside a request uses it only while it is fresh, with the `.locked` marker checked live.
	 */
	#known:
		| { readonly holders: readonly Holder[]; readonly at: number }
		| undefined;
	/** The newest `lsof` lookup (`holdersLookedUp`); it answers undefined when `lsof` gave no answer. */
	#lookup: Promise<readonly Holder[] | undefined> | undefined;
	/** A job's result is in the history but not in the draft yet: the next lookup that answers writes it. */
	#writeWaits = false;
	/** The tries again of a waiting result refused with `draft_busy`: how many, since when, the next one's timer. */
	#busyRetry:
		| { tries: number; since: number; timer?: ReturnType<typeof setTimeout> }
		| undefined;
	/** Closed: nothing is written any more (a lookup that answers late, a retry). */
	#closed = false;
	readonly #findHolders: HolderLookup;
	/** The requests of a draft project that change its history wait here in arrival order (`draftTurn`). */
	#queue: Promise<void> = Promise.resolve();

	private constructor(
		readonly dir: string,
		readonly runner: CommandRunner,
		doc: VideoDocument,
		findHolders: HolderLookup,
		managed: boolean,
		previousDocument?: VideoDocument,
	) {
		this.#findHolders = findHolders;
		this.#history = new History(runner, doc);
		const draftLink = readDraftLinkState(dir);
		if (draftLink.error)
			throw apiError(
				409,
				"draft_link_corrupt",
				"this project's link.json is unreadable or malformed; repair or remove it before opening the project",
				{ retryable: false },
			);
		this.#draft = draftLink.link !== undefined;
		this.#keepHistory = managed || this.#draft;
		if (this.#keepHistory) this.#restoreHistory(doc, previousDocument);
		if (this.#draft) {
			this.#history.setCommitGuard((next, reason) =>
				this.#writeDraft(next, reason),
			);
			this.#keepFonts();
			this.#linkMedia();
			void this.#lookupHolders().catch(() => {});
		}
		this.#history.on("committed", (e) => this.#onCommitted(e));
		// Uncommitted changes (a drag in progress, its cancel): windows redraw, nothing is saved.
		this.#history.on("updated", (e) =>
			this.emit("updated", {
				revision: this.#revision,
				changed_ids: e.changed_ids as unknown as Json,
				gesture: this.#gesture?.id ?? null,
			}),
		);
	}

	get id(): string {
		return this.#history.doc.id;
	}
	get documentPath(): string {
		return join(this.dir, DOCUMENT_FILE);
	}
	get doc(): VideoDocument {
		return this.#history.doc;
	}
	/** A drag is open (gesture/begin without commit or cancel yet). */
	get gestureOpen(): boolean {
		return this.#gesture !== undefined;
	}

	/** The newest revision is not on disk: the last autosave failed (last_save_error). */
	get unsaved(): boolean {
		return this.#savedRevision !== this.#revision;
	}

	/**
	 * Told after every committed state (`committed`), without being a listener: a listener counts as an open window
	 * (`listenerCount`, `activity.streams`). The daemon uses it to tell the start window that the project list changed.
	 */
	onCommitted: (() => void) | undefined;

	/** A client opened this project (`ProjectRegistry.open`): the start window's 마지막으로 연 시각 and its order. */
	markOpened(now: Date = new Date()): void {
		this.#openedAt = now;
	}

	get openedAt(): Date {
		return this.#openedAt;
	}

	/**
	 * A person opened it in the app (#2656): a window or the remote page asked, not the CLI. The home's 이어서 만들기 줄
	 * puts these first; a project no person opened there has no time.
	 */
	markAppOpened(now: Date = new Date()): void {
		this.#appOpenedAt = now;
	}

	get appOpenedAt(): Date | undefined {
		return this.#appOpenedAt;
	}

	/** Open event streams of this project (windows on its editor page). */
	get listenerCount(): number {
		return this.#listeners.size - this.#phones.size;
	}

	/** Those of them on a phone, which connect again by themselves after a restart (`activity.phones`, #2509). */
	get phoneCount(): number {
		return this.#phones.size;
	}

	get revision(): number {
		return this.#revision;
	}
	/**
	 * The base of the document as it is now: `<instance>#<revision>` (#1889). A client that read the document hands it
	 * back to `apply`, `undo` or `redo` (`base_revision`) and the change lands only on that document. The instance part
	 * is new for every Project instance, so a token read before a daemon restart (the revision counts from 0 again) or
	 * before the folder was closed and opened again never fits. A later `open` of the folder that is already open keeps
	 * the instance (`markOpened` only moves `opened_at`), so a token stays good across it.
	 */
	get baseRevision(): string {
		return `${this.#instance}#${this.#revision}`;
	}
	/** 409 `revision_changed` (retryable) unless the project is at `base`. Reads only: nothing is changed. */
	#checkBase(base: string): void {
		if (base === this.baseRevision) return;
		throw apiError(
			409,
			"revision_changed",
			`the project is not at base ${base} any more (it is at ${this.baseRevision}); read the project again and rebuild the request`,
			{ retryable: true },
		);
	}
	get history(): History {
		return this.#history;
	}
	get isClosed(): boolean {
		return this.#closed;
	}
	/** A draft project (`./fishcut capcut`): changes are written into its CapCut draft. */
	get isDraft(): boolean {
		return this.#draft;
	}

	/** Runs `fn` with the draft write this request asks for; returns its result and the write (when there was one). */
	withDraftWrite<T>(
		request: DraftWriteRequest | undefined,
		fn: () => T,
	): { value: T; draft: SyncResult | undefined } {
		this.#draftRequest = request;
		this.#lastWrite = undefined;
		try {
			const value = fn();
			return { value, draft: this.#lastWrite };
		} finally {
			this.#draftRequest = undefined;
			this.#lastWrite = undefined;
		}
	}

	/**
	 * Runs `fn` in this draft project's turn (#1376): requests that change its history (apply, undo, redo, a drag's
	 * begin, update, commit and cancel, a job's start, re-import) run one at a time in arrival order, so a commit that
	 * is still checking the draft is never overtaken by a drag that begins after it. The caller has read and checked
	 * the request body already: nothing untrusted is read while the turn is held. `lookup`: the request may commit, so
	 * first ask `lsof`, without blocking the daemon, which processes have the draft's files open (about half a second on
	 * any draft); its write uses that answer. The wait for the turn and the turn itself are bounded (503).
	 */
	async draftTurn<T>(lookup: boolean, fn: () => Promise<T>): Promise<T> {
		const previous = this.#queue;
		let done!: () => void;
		this.#queue = new Promise<void>((resolve) => {
			done = resolve;
		});
		let waiting: ReturnType<typeof setTimeout> | undefined;
		const late = await Promise.race([
			previous.then(() => false),
			new Promise<boolean>((resolve) => {
				waiting = setTimeout(() => resolve(true), draftTurnWaitMs());
			}),
		]);
		clearTimeout(waiting);
		if (late) {
			// this place in line passes on once the earlier requests are done
			void previous.then(done);
			throw apiError(
				503,
				"draft_turn_wait",
				`the draft project is busy with earlier changes (waited ${draftTurnWaitMs() / 1000}s); nothing was changed, try again`,
				{ retryable: true },
			);
		}
		const turn: DraftTurn = { holders: undefined, expired: false };
		let holding: ReturnType<typeof setTimeout> | undefined;
		try {
			const run = turns.run(turn, async () => {
				if (lookup) turn.holders = await this.#lookupHolders();
				return fn();
			});
			run.catch((error) => {
				if (error instanceof ApiError) return;
				this.#logFailure("late draft turn failed", error);
				this.emit("draft_turn_failed", {
					message:
						"a draft operation continued after its request timed out and failed; try the operation again",
				});
			}); // after a timeout its result has nobody waiting
			const expired = new Promise<never>((_, reject) => {
				holding = setTimeout(() => {
					turn.expired = true;
					reject(
						apiError(
							503,
							"draft_turn_timeout",
							`the change took longer than ${draftTurnHoldMs() / 1000}s and was not kept; try again`,
							{ retryable: true },
						),
					);
				}, draftTurnHoldMs());
			});
			return await Promise.race([run, expired]);
		} finally {
			clearTimeout(holding);
			done();
		}
	}

	/**
	 * Whether the turn of the request running now ran out (`draftTurn` answered 503 `draft_turn_timeout`): a write
	 * outside the history (`capcut cover set`, draft-cover.ts) checks it before it writes, as `#writeDraft` does.
	 */
	turnExpired(): boolean {
		return turns.getStore()?.expired === true;
	}

	/** Asks `lsof` (without blocking) which processes have the draft's files open, and remembers the answer. */
	#lookupHolders(): Promise<readonly Holder[] | undefined> {
		const link = readDraftLink(this.dir);
		const lookup = (link ? this.#findHolders(link.draft) : Promise.resolve([]))
			.then((holders) => {
				// no answer is unknown, not "nobody": an older answer no longer counts either
				this.#known =
					holders === undefined ? undefined : { holders, at: Date.now() };
				if (holders !== undefined) this.#holderLookupError = null;
				if (holders !== undefined) this.#flushWaiting();
				return holders;
			})
			.catch((error) => {
				this.#holderLookupError =
					"Fishcut could not check whether CapCut has this draft open; try again in a moment";
				this.#logFailure("draft holder lookup failed", error);
				return undefined;
			});
		this.#lookup = lookup;
		return lookup;
	}

	/**
	 * Resolves once the newest `lsof` lookup has answered, and what waited on it (a postponed job result) has run; at
	 * once when there is none. Tests wait on it instead of on a guess of how long `lsof` takes.
	 */
	async holdersLookedUp(): Promise<void> {
		await this.#lookup?.catch(() => {});
	}

	/**
	 * Who has the draft open, for the write running now: the answer its turn asked for, else the last answer while it
	 * is fresh. Undefined when nobody knows (a write outside a request before a fresh lookup): the write must not go.
	 */
	#holdersNow(): readonly Holder[] | undefined {
		const turn = turns.getStore();
		if (turn?.holders !== undefined) return turn.holders;
		const known = this.#known;
		if (known && Date.now() - known.at < HOLDERS_FRESH_MS) return known.holders;
		return undefined;
	}

	/**
	 * A job's result that could not be written yet (no fresh `lsof` answer): written once a lookup answers. A lookup
	 * without an answer leaves it waiting (not refused); the next one, or the next written change, writes it.
	 */
	#postponeWrite(): void {
		this.#writeWaits = true;
		void this.#lookupHolders().catch(() => {});
	}

	/**
	 * Writes a waiting job's result once nothing holds it back: no drag open (its commit writes the whole document, its
	 * cancel must not leave its changes in the draft) and an `lsof` answer at hand (else one is asked for).
	 */
	#flushWaiting(): void {
		if (this.#closed || !this.#writeWaits || this.#history.busy) return;
		if (this.#holdersNow() === undefined) {
			void this.#lookupHolders().catch(() => {});
			return;
		}
		try {
			this.#writeDraft(this.#history.doc, "write_back");
		} catch (error) {
			this.#reportDraftWriteFailure(error, "write_back");
		}
	}

	/** The daemon log line of a failure the project does not answer to a client: its id, what `extra` adds, the cause. */
	#logFailure(what: string, error: unknown, extra = {}): void {
		console.error(what, {
			project: this.id,
			...extra,
			error: safeDiagnostic(error),
		});
	}

	#reportDraftWriteFailure(error: unknown, reason: CommitReason): void {
		if (error instanceof ApiError) return;
		const message =
			"Fishcut could not update the CapCut draft because a local write failed; check daemon.log and try again";
		this.#draftWriteError = message;
		this.#logFailure("draft write failed", error, { reason });
		this.emit("draft_refused", {
			code: "draft_write_failed",
			message,
			reason,
		});
	}

	/**
	 * A draft project starts over from its CapCut draft as it is now (the way out of `draft_changed`: CapCut saved the
	 * draft after Fishcut last wrote it; the screen's 초안 다시 불러오기). The draft is imported again, the history is
	 * emptied (its entries describe the old draft), and the link records the draft's timeline as it is. Nothing is
	 * written into the draft.
	 */
	reimportDraft(): void {
		const link = this.#linkOfDraft();
		this.#startOver(link.draft, () => {
			const root = existsSync(link.draft) ? link.draft : link.source;
			if (root === undefined || !existsSync(root))
				throw apiError(
					404,
					"draft_missing",
					`the draft ${link.draft} is not there (moved or deleted?)`,
				);
			return {
				start: { draft: link.draft, source: root },
				onlyWhenStale: false,
			};
		});
	}

	/**
	 * The start of a `./fishcut capcut` edit on this open draft project (`openDraftProject`): when the history no longer
	 * describes `start` (the draft changed outside Fishcut, or the edit reads another draft), it starts over the way
	 * `reimportDraft` does. True when it started over.
	 */
	restartDraft(start: DraftStart): boolean {
		this.#linkOfDraft();
		return this.#startOver(start.draft, () => ({ start, onlyWhenStale: true }));
	}

	#linkOfDraft(): DraftLink {
		const link = readDraftLink(this.dir);
		if (!this.#draft || !link)
			throw apiError(
				409,
				"not_a_draft_project",
				`${this.dir} is not a CapCut draft project`,
			);
		return link;
	}

	/** The one way an open draft project starts over: under the edit lock, the draft read again, the history reset. */
	#startOver(
		holder: string,
		what: () => { start: DraftStart; onlyWhenStale: boolean },
	): boolean {
		if (this.#history.busy)
			throw apiError(
				409,
				"history_busy",
				"close the drag before re-importing the draft",
				{ retryable: true },
			);
		const release = lockDraft(this.dir, holder);
		try {
			const { start, onlyWhenStale } = what();
			const folder = readDraftSource(start.source);
			if (onlyWhenStale && draftProjectCurrent(this.dir, start.draft, folder))
				return false;
			const imported = importDraftFolder(
				this.dir,
				folder,
				start.draft,
				start.cacheRoots,
			);
			// a job's result waiting to be written (for lsof, or tried again after draft_busy) belongs to the old
			// document: the new one is the draft itself
			this.#writeWaits = false;
			this.#stopRetry();
			// The document and the history go to disk first, the link last: a link that names the draft as it is now
			// beside an older document.json (a failed save, a crash in between) would let the next write overwrite
			// CapCut's change with that older document.
			this.#history.reset({ ...imported, id: this.id });
			if (this.#lastSaveError !== null)
				throw apiError(
					500,
					"save_failed",
					`the re-imported draft could not be saved (${this.#lastSaveError}); nothing is written into the draft until a re-import is saved, try again`,
					{ retryable: true },
				);
			writeDraftLink(this.dir, draftLinkOf(start.draft, folder, imported.id));
			return true;
		} finally {
			release();
		}
	}

	/** The commit guard of a draft project: the draft is written before the history takes the change. */
	#writeDraft(next: VideoDocument, reason: CommitReason): void {
		const r = this.#draftRequest;
		// the first write since the history started: the draft is as CapCut or the person left it (nothing to undo or
		// redo, and no write yet that records no entry: a job's result, a start with nothing to write)
		const start =
			!this.#writtenSinceStart &&
			this.#history.entries.length === 0 &&
			this.#history.redoEntries.length === 0;
		const options: SyncOptions = {
			backup: r?.backup ?? (start || !this.#sessionBackup ? "project" : "none"),
			...(start ? { start: true } : {}),
			...(r?.backupDir !== undefined ? { backupDir: r.backupDir } : {}),
			...(r?.files !== undefined ? { files: r.files } : {}),
			...(r?.cacheRoots !== undefined ? { cacheRoots: r.cacheRoots } : {}),
		};
		if (turns.getStore()?.expired)
			throw apiError(
				503,
				"draft_turn_timeout",
				"the change took too long and its turn ran out; it was not kept, try again",
				{ retryable: true },
			);
		let result: SyncResult;
		// a job's result was waiting before this try: this write carries it into the draft
		let waited = false;
		try {
			const holders = this.#holdersNow();
			if (holders === undefined) {
				void this.#lookupHolders().catch(() => {});
				throw new DraftSyncError(
					"draft_unchecked",
					"Fishcut has not checked yet whether another program (CapCut) has the draft open, so nothing was written and the change was not kept; try again in a moment",
				);
			}
			// one try per waiting result: a refusal is reported once, not again on every later lsof answer
			waited = this.#writeWaits;
			this.#writeWaits = false;
			result = syncDraft(this.dir, next, {
				...options,
				holders,
				reason: judgedAs(reason),
				// a request's write that carries a waiting result: judge the request's own change only
				...(waited && reason !== "write_back"
					? { judgeFrom: this.#history.committedDoc }
					: {}),
			});
		} catch (error) {
			if (error instanceof DraftSyncError) {
				// draft_busy is another Fishcut write holding the lock for one write: a result this try carried (its own
				// write_back, or a request's write it waited for) keeps waiting and is tried again; any other refusal
				// consumes the wait. A request's refusal is reported as before, a result's only when it is not tried again.
				const carried = reason === "write_back" || waited;
				const again =
					carried && error.code === "draft_busy" && this.#retryLater();
				if (carried && !again) this.#stopRetry();
				// the judgement refused this request's own change (#1482): the result it carried keeps its turn and goes
				// into the draft without it
				if (
					waited &&
					reason !== "write_back" &&
					error.code === "draft_unsupported"
				) {
					this.#writeWaits = true;
					const timer = setTimeout(() => this.#flushWaiting(), 0);
					timer.unref?.();
				}
				const refusal = this.#refusal(error, next);
				if (reason !== "write_back" || !again) {
					this.emit("draft_refused", {
						code: error.code,
						message: refusal.message,
						reason,
						...(refusal.details !== undefined
							? { details: refusal.details }
							: {}),
					});
				}
				// a write that broke off and could not be put back keeps the folder it set aside (#1856) and answers
				// `draft_rollback_failed`; the other refusals left the draft as it was, so there is nothing new to report
				if (error.code === "draft_rollback_failed") this.#reportLeftovers();
				throw apiError(409, error.code, refusal.message, {
					retryable:
						error.code === "draft_open" ||
						error.code === "draft_busy" ||
						error.code === "draft_unchecked",
					...(refusal.details !== undefined
						? { details: refusal.details }
						: {}),
				});
			}
			// a write that broke off (a swap that could not be put back, an old folder that could not be removed) can
			// leave a folder beside the draft, and no draft_written follows to report it (#1493)
			this.#reportLeftovers();
			throw error;
		}
		if (result.backup !== null && r?.backup === undefined)
			this.#sessionBackup = true;
		if (result.written || (start && result.backup !== null))
			this.#writtenSinceStart = true;
		// the whole document went in, a waiting result with it
		this.#stopRetry();
		this.#draftWriteError = null;
		this.#lastWrite = result;
		if (result.written) {
			this.#draftWrites++;
			this.emit("draft_written", {
				target: result.target,
				backup: result.backup,
				...(result.backup_kind !== undefined
					? { backup_kind: result.backup_kind }
					: {}),
				files: result.files as unknown as Json,
				reason,
				warnings: result.warnings as unknown as Json,
			});
			const left = this.#leftovers();
			if (left) this.emit("draft_leftover", left);
		}
	}

	get #reimportPath(): string {
		return `/api/projects/${this.id}/draft/reimport`;
	}

	/**
	 * The answer to a refused draft write of `next`, the same for a real write and a verdict. A changed draft names the
	 * way out (POST .../draft/reimport, the screen's 초안 다시 불러오기). A refusal while 조각 of the committed document
	 * are outside the draft (#1561) and one of them is still in `next` names all of them, with their ids; a 조각 the
	 * refused edit itself adds keeps the codec's message.
	 */
	#refusal(
		error: DraftSyncError,
		next: VideoDocument,
	): { message: string; details?: Json; fields?: Json } {
		if (error.code === "draft_changed")
			return {
				message: error.message,
				details: { reimport: this.#reimportPath },
			};
		if (error.code === "draft_unsupported") {
			// all of them are named, so deleting one of two is refused with both and not with the other alone; only when
			// the codec's own refusal names one of them for that cause (its wording changed: the codec's message stands)
			const found = segmentsOutsideDraft(this.#history.committedDoc);
			const still = new Set(segmentsOutsideDraft(next).map((s) => s.id));
			if (
				found.some(
					(s) =>
						still.has(s.id) &&
						error.message.includes(`${s.id}: ${CODEC_NO_FIELDS}`),
				)
			)
				return this.#outsideDraft(found);
		}
		return {
			message: error.message,
			...(error.fields !== undefined
				? { fields: error.fields as unknown as Json }
				: {}),
		};
	}

	#outsideDraft(found: ReturnType<typeof segmentsOutsideDraft>): {
		message: string;
		details: Json;
	} {
		return {
			message: outsideDraftMessage(found, this.#reimportPath),
			details: {
				segments: found.map((s) => s.id),
				reimport: this.#reimportPath,
			},
		};
	}

	/**
	 * What a real apply of each case would answer for the draft, judged without writing (#1534): the screen asks it
	 * to dim a control before it is pressed. Each case runs the steps of a real apply (the draft batch, the commands,
	 * `planDraftWrite`) against the committed document and the draft read once. Nothing is written, no event is sent,
	 * no lock is taken and `lsof` is not asked, so `draft_open` is never a verdict: the commit guard stays the last
	 * judge. A state of the whole draft (missing, changed, a target that cannot be written) is one 409 for the
	 * request. Before each case the event loop runs; an edit committed or a draft written meanwhile (a waiting job
	 * result) ends the request with 409 `revision_changed`, and the client asks again. A cover written by
	 * `capcut cover set` does not stop it (the timeline stays byte for byte).
	 */
	async judgeDraft(
		cases: readonly (readonly [string, readonly Command[]])[],
		actor: Actor,
	): Promise<{ revision: number; verdicts: { [key: string]: DraftVerdict } }> {
		const link = this.#draft ? readDraftLink(this.dir) : undefined;
		if (!link)
			throw apiError(
				409,
				"not_a_draft_project",
				`${this.dir} is not a draft project: there is no CapCut draft to judge an edit for`,
			);
		const revision = this.#revision;
		const writes = this.#draftWrites;
		let ground: DraftGround;
		try {
			ground = readDraftGround(link, this.dir);
			checkDraftTarget(ground);
		} catch (error) {
			if (!(error instanceof DraftSyncError)) throw error;
			const refusal = this.#refusal(error, this.#history.committedDoc);
			throw apiError(409, error.code, refusal.message, {
				...(refusal.details !== undefined ? { details: refusal.details } : {}),
			});
		}
		const committed = this.#history.committedDoc;
		// a job's result waits to be written: a real write then judges the request's own change only (#writeDraft)
		const judgeFrom = this.#writeWaits ? committed : undefined;
		// no prototype: a case key "__proto__" is a key like any other
		const verdicts: { [key: string]: DraftVerdict } = Object.create(null);
		for (const [key, commands] of cases) {
			// the draft read and each case take a turn of their own
			await new Promise((r) => setImmediate(r));
			// a commit, or a write of the draft without one (a waiting job result): the read is not the draft any more
			if (
				this.#revision !== revision ||
				this.#draftWrites !== writes ||
				this.#closed
			)
				throw apiError(
					409,
					"revision_changed",
					`the project or its draft changed while its edits were judged (revision ${revision} -> ${this.#revision}); ask again`,
					{ retryable: true },
				);
			verdicts[key] = this.#verdict(
				ground,
				committed,
				commands,
				actor,
				judgeFrom,
			);
		}
		return { revision, verdicts };
	}

	#verdict(
		ground: DraftGround,
		committed: VideoDocument,
		commands: readonly Command[],
		actor: Actor,
		judgeFrom: VideoDocument | undefined,
	): DraftVerdict {
		let batch: CommandInput;
		try {
			batch = this.#draftBatch(committed, commands, actor, true, ground.donor);
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			const { code, message, details } = error.body;
			return {
				refused: {
					code,
					message,
					...(details !== undefined ? { details: details as Json } : {}),
				},
				warnings: [],
			};
		}
		const applied = this.runner.apply(committed, batch, { actor });
		if (!applied.ok) {
			const first = applied.errors[0];
			return {
				error: {
					code: "batch_rejected",
					message: first?.message ?? "the batch was rejected",
				},
				warnings: [],
			};
		}
		// nothing changes: the real apply records nothing and writes nothing
		if (applied.doc === committed) return { warnings: [] };
		try {
			const plan = planDraftWrite(this.dir, ground, applied.doc, {
				reason: "change",
				...(judgeFrom !== undefined ? { judgeFrom } : {}),
			});
			return { warnings: [...plan.warnings] };
		} catch (error) {
			if (!(error instanceof DraftSyncError)) throw error;
			const refusal = this.#refusal(error, applied.doc);
			return {
				refused: {
					code: error.code,
					message: refusal.message,
					...(refusal.fields !== undefined ? { fields: refusal.fields } : {}),
					...(refusal.details !== undefined
						? { details: refusal.details }
						: {}),
				},
				warnings: [],
			};
		}
	}

	/**
	 * Keeps a waiting result refused with `draft_busy` waiting and tries it again after `draftRetryMs` (through
	 * `#flushWaiting`: not during a drag, only with a fresh `lsof` answer). False when the count or the time limit is
	 * used up: the caller reports the refusal.
	 */
	#retryLater(): boolean {
		const now = Date.now();
		const r = this.#busyRetry ?? { tries: 0, since: now };
		if (r.tries >= draftRetries() || now - r.since >= draftRetryLimitMs())
			return false;
		r.tries++;
		this.#writeWaits = true;
		// one timer at a time: a try before it fired (a lookup's answer, a request's write) sets the next one
		if (r.timer) clearTimeout(r.timer);
		const timer = setTimeout(() => {
			if (this.#busyRetry) this.#busyRetry.timer = undefined;
			this.#flushWaiting();
		}, draftRetryMs());
		// a retry never keeps the daemon running
		timer.unref?.();
		r.timer = timer;
		this.#busyRetry = r;
		return true;
	}

	#stopRetry(): void {
		if (this.#busyRetry?.timer) clearTimeout(this.#busyRetry.timer);
		this.#busyRetry = undefined;
	}

	/** Puts the saved history back when it ends at the document on disk (else it describes another state: dropped). */
	#restoreHistory(doc: VideoDocument, previousDocument?: VideoDocument): void {
		const file = join(this.dir, HISTORY_FILE);
		let contents: string;
		try {
			const fd = openSync(
				file,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				if (!fstatSync(fd).isFile())
					throw new Error("saved history is not a regular file");
				contents = readFileSync(fd, "utf8");
			} finally {
				closeSync(fd);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			this.#historyWarning =
				"Saved undo history could not be read; new edits start a new history";
			console.error("saved history not used", safeDiagnostic(error));
			return;
		}
		const why = this.#unusableHistory(contents, doc, previousDocument);
		if (typeof why !== "string") {
			this.#history.restore(why.undo, why.redo);
			return;
		}
		// the file is the daemon's own, but it is on disk: a stale or edited one never puts a document in place
		this.#historyWarning =
			"Saved undo history was discarded because it could not be restored; new edits start a new history";
		console.error("saved history not used", safeDiagnostic(file), why);
		try {
			rmSync(file, { force: true });
		} catch (error) {
			console.error(
				"discarded history could not be removed",
				safeDiagnostic(error),
			);
		}
	}

	/**
	 * The saved history's entries when they can be put back, or why not. Every snapshot (not only the newest, which
	 * must be the document on disk) passes the same check as a document opened from disk (`readDocument` with the
	 * runner's kinds). Each snapshot must read back unchanged, or with its backdrop repaired or a draft's font names
	 * brought up to date.
	 */
	#unusableHistory(
		text: string,
		doc: VideoDocument,
		previousDocument?: VideoDocument,
	): string | { undo: HistoryEntry[]; redo: HistoryEntry[] } {
		const saved = loadHistory(text);
		if (!saved) return "not a saved history";
		const latest = saved.undo.at(-1)?.after ?? saved.redo.at(-1)?.before;
		if (!latest) return saved;
		if (
			serializeDocument(latest) !== serializeDocument(previousDocument ?? doc)
		)
			return `it ends at another document than ${DOCUMENT_FILE}`;
		const repaired = new Map<VideoDocument, VideoDocument>();
		// the document's own catching up with the draft's fonts at the open (`Project.open`), for every state undo gives
		const fonts = this.#draft
			? capcutFonts(undefined, this.dir).lookup
			: undefined;
		const snapshots = new Set<VideoDocument>();
		for (const e of [...saved.undo, ...saved.redo]) {
			snapshots.add(e.before);
			snapshots.add(e.after);
		}
		for (const snap of snapshots) {
			let parsed: ReturnType<typeof readDocument>;
			try {
				parsed = readDocument(snap, { kinds: this.runner.kinds });
			} catch (error) {
				return `a snapshot cannot be read: ${error instanceof Error ? error.message : String(error)}`;
			}
			if (!parsed.ok)
				return `a snapshot is not a valid document: ${parsed.errors
					.slice(0, 3)
					.map((e) => `${e.path} ${e.message}`)
					.join("; ")}`;
			const state = fonts ? withTextFonts(parsed.doc, fonts) : parsed.doc;
			if (parsed.repaired_backdrops || state !== parsed.doc)
				repaired.set(snap, state);
		}
		if (repaired.size === 0) return saved;
		if (
			serializeDocument(repaired.get(latest) ?? latest) !==
			serializeDocument(doc)
		)
			return `it ends at another document than ${DOCUMENT_FILE}`;
		const repair = (entry: HistoryEntry): HistoryEntry => {
			const before = repaired.get(entry.before) ?? entry.before;
			const after = repaired.get(entry.after) ?? entry.after;
			return { ...entry, before, after };
		};
		// Parse validated each snapshot separately. Re-intern equal nodes before the history calculates changes by identity.
		return (
			loadHistory(
				saveHistory(
					saved.undo.map(repair),
					saved.redo.map(repair),
					saved.undo.length,
				),
			) ?? "repaired snapshots cannot be restored"
		);
	}

	#saveHistory(): void {
		try {
			mkdirSync(join(this.dir, ".fishcut"), { recursive: true });
			atomicWriteFile(
				join(this.dir, HISTORY_FILE),
				saveHistory(this.#history.entries, this.#history.redoEntries),
			);
			this.#historySaveError = null;
		} catch (error) {
			this.#historySaveError =
				"Fishcut could not save undo history; it may be empty after the daemon restarts";
			this.#logFailure("history save failed", error);
			this.emit("save_failed", {
				revision: this.#revision,
				scope: "history",
				message: this.#historySaveError,
			});
		}
	}

	/** The fonts of the draft's texts as the document has them now, in the project's `fonts/` (`keepDraftFonts`). */
	#keepFonts(): void {
		try {
			keepDraftFonts(
				this.dir,
				this.#history.doc,
				this.#draftRequest?.cacheRoots,
			);
		} catch (error) {
			this.#logFailure("draft fonts not kept", error);
		}
	}

	#linkMedia(): void {
		try {
			// never a link into the projects folder (~/.fishcut/projects by default) or any Fishcut project
			let refuse: string[] = [];
			try {
				refuse = [projectsRoot(process.env, process.env.HOME || homedir())];
			} catch {
				// a projects folder setting the daemon cannot read: the project markers still refuse
			}
			linkDraftMedia(this.dir, this.#history.doc, refuse);
			this.#mediaLinkError = null;
		} catch (error) {
			this.#mediaLinkError =
				"Some CapCut media could not be linked into the project; check the media paths and try again";
			this.#logFailure("draft media link failed", error);
			this.emit("media_link_failed", { message: this.#mediaLinkError });
		}
	}

	/** Open the project in `dir`, creating `document.json` when `create` is set and none exists. */
	static open(
		dir: string,
		runner: CommandRunner,
		options: {
			create?: boolean;
			name?: string;
			managed?: boolean;
			/** Original spelling for a recovery command when the requested folder does not exist. */
			requestedPath?: string;
			/** Default `draftHolders` (`lsof`). */
			draftHolders?: HolderLookup;
		} = {},
	): Project {
		const file = join(dir, DOCUMENT_FILE);
		let doc: VideoDocument;
		let previousDocument: VideoDocument | undefined;
		let fresh = false;
		if (existsSync(file)) {
			if (options.create)
				throw apiError(409, "project_exists", `${file} already exists`, {
					next: ["open", dir],
				});
			const text = readFileSync(file, "utf8");
			const parsed = parseDocument(text, { kinds: runner.kinds });
			if (!parsed.ok)
				throw apiError(
					422,
					"document_invalid",
					`${file} is not a valid document`,
					{ details: parsed.errors as unknown as Json },
				);
			doc = parsed.doc;
			// Compare the history's original tip to the original file before repairing any snapshots.
			if (parsed.repaired_backdrops)
				previousDocument = JSON.parse(text) as VideoDocument;
			// a draft read before its fonts were (#2712), or whose fonts came to this Mac or left it since
			if (existsSync(join(dir, DRAFT_LINK_FILE))) {
				const named = withTextFonts(doc, capcutFonts(undefined, dir).lookup);
				if (named !== doc) previousDocument ??= doc;
				doc = named;
			}
		} else {
			if (!options.create) {
				const requested = existsSync(dir)
					? dir
					: (options.requestedPath ?? dir);
				throw apiError(
					404,
					"project_not_found",
					`no ${DOCUMENT_FILE} in ${requested}`,
					{
						next: ["create", requested],
					},
				);
			}
			mkdirSync(dir, { recursive: true });
			doc = createDocument({
				name:
					options.name ?? dir.split("/").filter(Boolean).at(-1) ?? "untitled",
			});
			fresh = true;
		}
		const holder = acquirePidLock(join(dir, LOCK_FILE));
		if (holder !== undefined)
			throw apiError(
				409,
				"project_locked",
				`another daemon (pid ${holder}) has ${dir} open`,
				{ retryable: true },
			);
		let project: Project;
		try {
			project = new Project(
				dir,
				runner,
				doc,
				options.draftHolders ?? draftHolders,
				options.managed === true,
				previousDocument,
			);
		} catch (error) {
			releasePidLock(join(dir, LOCK_FILE));
			throw error;
		}
		if (fresh) {
			try {
				project.#saveOrThrow();
			} catch (error) {
				project.close();
				throw error;
			}
		}
		return project;
	}

	/** Explicit close retries an unsuccessful autosave while the project still owns its lock. */
	savePending(): void {
		if (!this.unsaved) return;
		this.#saveOrThrow();
		if (this.#keepHistory) this.#saveHistory();
	}

	close(): void {
		this.#closed = true;
		this.#stopRetry();
		if (this.#gesture) clearTimeout(this.#gesture.timer);
		this.#gesture = undefined;
		this.#listeners.clear();
		this.#phones.clear();
		releasePidLock(join(this.dir, LOCK_FILE));
	}

	subscribe(listener: (e: ProjectEvent) => void, phone = false): () => void {
		this.#listeners.add(listener);
		if (phone) this.#phones.add(listener);
		// a window that opens the project learns at once of what a stopped write left beside the draft
		const left = this.#leftovers();
		if (left) listener({ event: "draft_leftover", data: left });
		return () => {
			this.#phones.delete(listener);
			this.#listeners.delete(listener);
		};
	}

	/** Tells every window about the folders a stopped write left (`draft_leftover`); a failed look-up is not reported. */
	#reportLeftovers(): void {
		let left: Json | undefined;
		try {
			left = this.#leftovers();
		} catch {
			// the write's own error is the one to answer
		}
		if (left) this.emit("draft_leftover", left);
	}

	/**
	 * The folders a stopped write left beside this project's draft (`leftoverOldFolders`), as the data of the
	 * `draft_leftover` event; undefined when there are none or this is not a draft project.
	 */
	#leftovers(): Json | undefined {
		if (!this.#draft) return undefined;
		const link = readDraftLink(this.dir);
		if (!link) return undefined;
		const folders = leftoverOldFolders(link.draft);
		if (folders.length === 0) return undefined;
		return {
			draft: link.draft,
			folders,
			message:
				"folders a stopped write left beside the draft: each is what Fishcut set aside before that write (the draft, or the files that write was to change, as they were), and Fishcut never deletes them. Check them, and delete them yourself if they are not needed",
		};
	}

	emit(event: string, data: Json): void {
		for (const l of this.#listeners) l({ event, data });
	}

	/** The full summary used by an editor and project-specific API routes. */
	summary(): Json {
		return this.#summary(true);
	}

	/** The card-only summary used by the workspace project list. */
	listSummary(): Json {
		return this.#summary(false);
	}

	/** `false` is the card contract. It avoids building editor diagnostics and history for every listed project. */
	#summary(includeHistory: boolean): Json {
		const baseRevision = this.baseRevision;
		return {
			id: this.id,
			name: this.doc.name,
			path: this.dir,
			publish_dir: projectOutputFolder(this.dir, "publish"),
			display_path: displayPath(this.dir),
			output_path: projectOutputFolder(this.dir),
			opened_at: this.#openedAt.toISOString(),
			...(this.#appOpenedAt
				? { app_opened_at: this.#appOpenedAt.toISOString() }
				: {}),
			...frameFacts(this.doc),
			// 프로젝트 포스터 (#1957): the card's real frame; the query changes with every committed state, so a card
			// asks again after an edit (the route serves the committed document as it is when asked)
			poster_url: `/api/projects/${encodeURIComponent(this.id)}/poster?base=${encodeURIComponent(baseRevision)}`,
			document_path: this.documentPath,
			revision: this.#revision,
			saved_revision: this.#savedRevision,
			last_save_error: this.#lastSaveError,
			draft_project: this.#draft,
			...(includeHistory
				? {
						base_revision: baseRevision,
						history_save_error: this.#historySaveError,
						history_warning: this.#historyWarning,
						draft_write_error: this.#draftWriteError,
						media_link_error: this.#mediaLinkError,
						draft_holder_error: this.#holderLookupError,
						can_undo: this.#history.canUndo,
						can_redo: this.#history.canRedo,
						undo: this.#history.entries.map(summarize) as unknown as Json,
						redo: this.#history.redoEntries.map(summarize) as unknown as Json,
						gesture: this.#gesture
							? {
									id: this.#gesture.id,
									actor: this.#gesture.actor,
									label: this.#gesture.label,
								}
							: null,
					}
				: {}),
		};
	}

	apply(req: ApplyRequest): ApplyResult & { entry?: EntrySummary } {
		// first, and with no await before `history.apply`: nothing can change the project between the check and the
		// edit, and a stale batch costs no draft work (#1889)
		if (req.baseRevision !== undefined) this.#checkBase(req.baseRevision);
		let result: ReturnType<History["apply"]>;
		const top = this.#history.entries.at(-1);
		const amend =
			req.amendEntry !== undefined &&
			top?.id === req.amendEntry &&
			top.actor === req.actor;
		const commands = this.#draft
			? this.#draftBatch(
					this.#history.doc,
					req.commands,
					req.actor,
					req.dryRun === true,
				)
			: req.commands;
		try {
			result = this.#history.apply(commands, {
				actor: req.actor,
				label: req.label,
				...(req.group !== undefined ? { group: req.group } : {}),
				...(req.dryRun ? { dryRun: true } : {}),
				...(amend ? { amend: true } : {}),
			});
		} catch (error) {
			throw this.#busy(error);
		}
		const { entry, ...rest } = result;
		return entry ? { ...rest, entry: summarize(entry) } : rest;
	}

	/** With `base` (`baseRevision`), only the entry the caller saw on top is undone or redone (409 `revision_changed`). */
	undo(base?: string): EntrySummary[] {
		if (base !== undefined) this.#checkBase(base);
		try {
			return this.#history.undo().map(summarize);
		} catch (error) {
			throw this.#busy(error);
		}
	}

	redo(base?: string): EntrySummary[] {
		if (base !== undefined) this.#checkBase(base);
		try {
			return this.#history.redo().map(summarize);
		} catch (error) {
			throw this.#busy(error);
		}
	}

	// ---------- gestures: one drag = one history entry, over several requests ----------

	/** Open a gesture; returns its id. Every later call names it, so a stale window cannot touch another one. */
	beginGesture(req: GestureRequest): string {
		try {
			this.#history.begin({ actor: req.actor, label: req.label });
		} catch (error) {
			throw this.#busy(error);
		}
		const id = `gst_${crypto.randomUUID()}`;
		this.#gesture = {
			id,
			actor: req.actor,
			label: req.label,
			timer: this.#idleTimer(id),
		};
		return id;
	}

	/** Replace the gesture's state with these commands run against the document at begin. A rejected update keeps
	 *  the last good state and is returned (not thrown): mid-drag positions that overlap are normal. */
	updateGesture(id: string, commands: CommandInput): ApplyResult {
		const g = this.#openGesture(id);
		clearTimeout(g.timer);
		g.timer = this.#idleTimer(id);
		const result = this.#history.update(commands);
		if (result.ok) g.commands = commands;
		return result;
	}

	/** Close the gesture as one entry (none when nothing changed). */
	commitGesture(id: string): EntrySummary | undefined {
		const g = this.#openGesture(id);
		clearTimeout(g.timer);
		this.#gesture = undefined;
		try {
			// a draft project: the drag's new 조각 get their CapCut seeds and the layers CapCut gives (as `apply`)
			if (this.#draft && g.commands !== undefined) {
				let batch: CommandInput;
				try {
					// the gesture's base as the history holds it now (a job's result may have filled it during the drag)
					batch = this.#draftBatch(
						this.#history.committedDoc,
						g.commands,
						g.actor,
					);
				} catch (error) {
					this.#history.cancel();
					throw error;
				}
				if (JSON.stringify(batch) !== JSON.stringify(g.commands)) {
					// the rewritten batch must apply, or the unseeded drag would be committed (its new 조각 only in
					// fishcut.json): the drag ends like a refused one, with the command's own reason
					const updated = this.#history.update(batch);
					if (!updated.ok) {
						this.#history.cancel();
						const first = updated.errors[0];
						throw apiError(
							409,
							first?.code ?? "conflict",
							first?.message ??
								"the drag's new 조각 cannot be put into CapCut's draft",
							{ details: updated.errors as unknown as Json },
						);
					}
				}
			}
			const entry = this.#history.commit();
			return entry ? summarize(entry) : undefined;
		} finally {
			// a gesture that changed nothing wrote nothing: a result that waited for it goes now
			this.#flushWaiting();
		}
	}

	/** Drop the gesture: the document goes back to what it was at begin, no entry. */
	cancelGesture(id: string, reason = "cancel"): void {
		const g = this.#openGesture(id);
		clearTimeout(g.timer);
		this.#gesture = undefined;
		this.#history.cancel();
		this.#flushWaiting();
		this.emit("gesture_canceled", { id, reason });
	}

	#openGesture(id: string): OpenGesture {
		const g = this.#gesture;
		if (!g || g.id !== id)
			throw apiError(
				409,
				"gesture_not_open",
				g
					? `gesture ${id} is not the open one (${g.id} is)`
					: `gesture ${id} is not open (committed, cancelled, or idle for ${gestureIdleMs() / 1000}s)`,
			);
		return g;
	}

	#idleTimer(id: string): ReturnType<typeof setTimeout> {
		const timer = setTimeout(() => {
			if (this.#gesture?.id === id) this.cancelGesture(id, "idle");
		}, gestureIdleMs());
		timer.unref?.();
		return timer;
	}

	/**
	 * Whether the batch fails at a pool asset swap a 조각 outside the draft blocks (#1561): the `asset.delete`
	 * `draftBatchFor` added for an asset such a 조각 uses is the command the document refuses. The batch is applied
	 * only in a project that has such a 조각 on such an asset; any other failure is the batch's own error.
	 */
	#swapRefused(
		doc: VideoDocument,
		sent: readonly Command[],
		rewritten: readonly Command[],
		actor: Actor,
	): boolean {
		const outside = new Set(segmentsOutsideDraft(doc).map((s) => s.id));
		const blocked = new Set(
			doc.tracks.flatMap((t) =>
				t.segments.filter((s) => outside.has(s.id)).map((s) => s.asset_id),
			),
		);
		const added = [...addedDeletes(sent, rewritten)].filter((id) =>
			blocked.has(id as string),
		);
		if (added.length === 0) return false;
		const r = this.runner.apply(doc, [...rewritten], { actor });
		if (r.ok) return false;
		return r.errors.some((e) => {
			const c = rewritten[e.index];
			return (
				c?.type === "asset.delete" &&
				added.includes((c.params as { asset_id?: unknown }).asset_id)
			);
		});
	}

	/**
	 * A draft project's batch as the codec rewrites it (#1482, `draftBatchFor`): a new 조각 gets its CapCut seed, a pool
	 * asset placed by id its seeded copy, the picture tracks the layers CapCut gives. A batch with an asset the document
	 * cannot seed is refused (409 `draft_unsupported`) before anything is applied.
	 */
	#draftBatch(
		doc: VideoDocument,
		input: CommandInput,
		actor: Actor,
		dryRun = false,
		/** The draft as a judge request read it once (`judgeDraft`). */
		read?: DraftFolder,
	): CommandInput {
		const commands: readonly Command[] = Array.isArray(input)
			? input
			: [input as Command];
		const link = readDraftLink(this.dir);
		const root = link && existsSync(link.draft) ? link.draft : link?.source;
		if (!link || root === undefined || !existsSync(root)) return input;
		// read only when the batch places a new 조각 (a draft that cannot be read: the write reports it)
		let donor: DraftFolder | undefined;
		const r = this.#draftRequest;
		const batch = draftBatchFor(doc, commands, {
			apply: (d, c) => {
				const x = this.runner.apply(d, [...c], { actor });
				return x.ok ? x.doc : undefined;
			},
			donor: () => {
				donor ??= read ?? readDraftFolder(root);
				return donor;
			},
			...(link.document_id !== undefined
				? { documentId: link.document_id }
				: {}),
			projectDir: this.dir,
			...(r?.cacheRoots !== undefined ? { cacheRoots: r.cacheRoots } : {}),
		});
		// placing a pool asset a 조각 outside the draft uses (#1561): the batch puts the asset in again with its seed,
		// which the commands refuse while that 조각 uses it; the answer is the one every edit gets in that state
		const refusal =
			batch.refused.length > 0
				? {
						message: `CapCut's draft cannot take this edit yet: ${batch.refused.join("; ")}`,
					}
				: this.#swapRefused(doc, commands, batch.commands, actor)
					? this.#outsideDraft(segmentsOutsideDraft(doc))
					: undefined;
		if (refusal !== undefined) {
			// a dry run (a card's preview) only answers: the windows' band is for edits
			if (!dryRun)
				this.emit("draft_refused", {
					code: "draft_unsupported",
					message: refusal.message,
					reason: "commit",
					...("details" in refusal ? { details: refusal.details } : {}),
				});
			throw apiError(409, "draft_unsupported", refusal.message, {
				...("details" in refusal ? { details: refusal.details } : {}),
			});
		}
		// nothing rewritten: the caller's input as it came
		return JSON.stringify(batch.commands) === JSON.stringify(commands)
			? input
			: [...batch.commands];
	}

	/**
	 * A finished job puts its asset into the document and every snapshot that holds the placeholder. In a draft project
	 * the asset first gets its seed (`seededResult`, #1554), so the snapshots carry it and undo, redo and later writes
	 * give the same CapCut entries; the 조각 gets the entry's core values under what the job proposed. An asset CapCut's
	 * draft cannot take fails the job here, before anything is committed.
	 */
	writeBack(
		placeholderId: string,
		asset: Asset,
		proposal?: SegmentProposal,
	): Json {
		let placed = asset;
		let proposed = proposal;
		// a placeholder no snapshot places stays a pool asset (fishcut.json keeps it); one a 조각 holds in any snapshot
		// becomes an entry, so an undo that brings back a deleted placeholder 조각 writes it with its seed
		const h = this.#history;
		const places = (d: VideoDocument) =>
			d.tracks.some((t) =>
				t.segments.some((s) => s.asset_id === placeholderId),
			);
		const snapshots = [
			h.doc,
			h.committedDoc,
			...[...h.entries, ...h.redoEntries].flatMap((e) => [e.before, e.after]),
		];
		const placedOnTimeline = snapshots.some(places);
		if (this.#draft && placedOnTimeline) {
			// every 조각 on the placeholder in every committed snapshot (a moved or pasted one too) sits where the result
			// can be written: otherwise the codec refuses that snapshot's write, or writes layers the document does not
			// have. An open drag's own placement is not one: its commit judges it again on the filled document
			for (const d of snapshots.slice(1))
				for (const t of d.tracks)
					for (const s of t.segments) {
						if (s.asset_id !== placeholderId) continue;
						const why = resultPlaceRefusal(t, asset.kind);
						if (why !== undefined)
							throw new Error(
								`CapCut's draft cannot take this result: its placeholder 조각 ${s.id} sits where the result cannot be written (${why}). Move the placeholder back to a track the draft holds and run the job again`,
							);
					}
			const made = seededResult(asset, this.#history.doc.canvas);
			if (made !== undefined && "refused" in made)
				throw new Error(
					`CapCut's draft cannot take this result: ${made.refused}`,
				);
			if (made !== undefined) {
				placed = made.asset;
				proposed = {
					...proposal,
					props: { ...made.segment, ...(proposal?.props ?? {}) },
				};
			}
		}
		return this.#history.writeBack(
			placeholderId,
			placed,
			proposed,
		) as unknown as Json;
	}

	#busy(error: unknown): unknown {
		if (error instanceof HistoryError)
			return apiError(409, "history_busy", error.message, { retryable: true });
		return error;
	}

	#onCommitted(e: CommittedEvent): void {
		// the history starts over (a re-import): its first write is a start again
		if (e.reason === "reset") this.#writtenSinceStart = false;
		this.#revision++;
		this.#save();
		if (this.#draft) {
			// a job's result (write_back) has no guard: written here, and a refusal is only reported. A reset is the
			// draft read again: nothing to write. During a drag the document holds changes not committed yet: the result
			// waits; the drag's commit writes the whole document, and a cancel or an empty commit writes it then (the
			// daemon keeps no transaction open across requests).
			if (e.reason === "write_back" && this.#history.busy)
				this.#writeWaits = true;
			else if (e.reason === "write_back") {
				if (this.#holdersNow() === undefined) this.#postponeWrite();
				else
					try {
						this.#writeDraft(e.doc, e.reason);
					} catch (error) {
						this.#reportDraftWriteFailure(error, e.reason);
					}
			}
		}
		// Leave the last restorable history with the on-disk document if the new document write failed.
		if (this.#keepHistory && !this.unsaved) this.#saveHistory();
		if (this.#draft) {
			this.#keepFonts();
			this.#linkMedia();
		}
		this.emit("committed", {
			revision: this.#revision,
			base_revision: this.baseRevision,
			saved: this.#savedRevision === this.#revision,
			reason: e.reason,
			changed_ids: e.changed_ids,
			entry: e.entry ? (summarize(e.entry) as unknown as Json) : null,
		});
		this.onCommitted?.();
	}

	#saveOrThrow(): void {
		this.#save();
		if (this.#lastSaveError !== null)
			throw apiError(
				500,
				"save_failed",
				`the project document could not be saved: ${this.#lastSaveError}`,
				{ retryable: true },
			);
	}

	#save(): void {
		try {
			// never a drag's or a transaction's change: a cancel would leave it on disk, and a restart would take it as kept
			atomicWriteFile(
				this.documentPath,
				serializeDocument(this.#history.committedDoc),
			);
			this.#savedRevision = this.#revision;
			this.#lastSaveError = null;
		} catch (error) {
			this.#lastSaveError =
				error instanceof Error ? error.message : String(error);
			this.emit("save_failed", {
				revision: this.#revision,
				message: this.#lastSaveError,
			});
		}
	}
}
