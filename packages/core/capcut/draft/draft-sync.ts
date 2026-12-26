// Writing a draft project's document back into its CapCut draft (#1370, #1376). A draft project is a Fishcut project
// folder that holds one CapCut draft's history: the daemon owns its document like any project's, and every change it
// commits is written into the draft by the codec (`syncDraft`), from the screen and from `./fishcut capcut` alike.
//   <project>/document.json   the draft as a core document (the daemon's)
//   <project>/link.json       which draft, the sha256 of the timeline file Fishcut last wrote there (or found on import),
//                             the id the draft itself gives the document, and for a draft not written yet its source
//   <project>/edit.lock       pid of the one process writing the draft or restarting its history
//   <project>/backups/        backups the daemon makes (the first write of each daemon session)
//   <project>/media/          links to the draft's media files, so the screen can play them (`linkDraftMedia`)
// Rules: a draft that changed after Fishcut last wrote it (CapCut saved it) is never overwritten; a draft CapCut has
// open (`.locked`, or a process with its files open) is never written; the written draft is read back and compared.
// Node only.

import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	cpSync,
	existsSync,
	constants as fsConstants,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { withCause } from "../../protocol/failure.ts";
import { type Holder, holdersOf, lookupHolders } from "./draft-holders.ts";

export type { Holder } from "./draft-holders.ts";

import type { Command } from "../../commands/index.ts";
import { REVERSE_PROVIDER } from "../../commands/segment-tools.ts";
import { serializeDocument, type VideoDocument } from "../../document/index.ts";
import { sha256FileSync } from "../../file-hash.ts";
import { SAVED_HISTORY_FILE } from "../../history/saved.ts";
import {
	DOCUMENT_FILE,
	DRAFT_LINK_FILE,
	DRAFT_LOCK_FILE,
	LOCK_BREAK_SUFFIX,
} from "../../project/guarded-names.ts";
import {
	DraftNamespaceUnknown,
	DraftWriteUnsupported,
	documentToDraft,
	draftToDocument,
	type MediaResolver,
} from "../document.ts";
import { capcutFonts } from "../font-files.ts";
import { CAPCUT_ID, derivedId } from "../ids.ts";
import { readImageSize } from "../image-size.ts";
import { serializeJson } from "../json-lossless.ts";
import { defaultCacheRoots } from "../lut-files.ts";
import { WRITABLE_KINDS } from "../mapping.ts";
import { locateMedia } from "../media-check.ts";
import { jsonEquals } from "../namespace.ts";
import { entryPathOf } from "../new-entries.ts";
import { draftPath } from "../readable-media.ts";
import type { CacheCheck } from "../resources.ts";
import { withTextFonts } from "../text-fonts.ts";
import {
	DraftBackupError,
	PARTIAL_BACKUP_SUFFIX,
	type PartialBackupPlan,
	planPartialBackup,
	type RestoreResult,
	restoreFromBackup,
	walkSizes,
	writePartialBackup,
} from "./draft-backup.ts";
import {
	type DraftBatch,
	type DraftBatchIo,
	draftBatch,
} from "./draft-batch.ts";
import {
	alive,
	checkTarget,
	type DraftFolder,
	DraftWriteRefused,
	DraftWriteUnverified,
	OPEN_MARKER,
	readDraftFolder,
	type WriteOptions,
	writeDraftFolder,
} from "./draft-folder.ts";
import {
	type DraftField,
	type DraftWriteReason,
	judgeDraftWrite,
} from "./draft-judgement.ts";
import { readDraftTrashed } from "./draft-trash.ts";
import {
	DraftWriteBrokeOff,
	draftInPlaceWritable,
	writeDraftInPlace,
} from "./draft-write-in-place.ts";

export { DRAFT_LINK_FILE };
export const DRAFT_DOCUMENT_FILE = DOCUMENT_FILE;
/** CapCut's cover picture of a draft (`draft_meta_info.json` names it as `draft_cover`): `capcut cover set` writes it. */
export const DRAFT_COVER_FILE = "draft_cover.jpg";
/** How long a lock file without a pid counts as being written (by an older Fishcut) rather than left over. */
const LOCK_SETTLE_MS = 10_000;
const NAMESPACE = "fishcut.json";

/**
 * Why a draft was not written. The daemon answers 409 with the code; the CLI turns it into its own failure.
 * `draft_unverified`: the written draft did not read back as intended and the draft was put back as it was.
 * `draft_rollback_failed` (#1857): a write in place broke off and the draft could not be put back, so it may be written
 * in part; the message names the backup that holds the files as they were.
 */
export class DraftSyncError extends Error {
	constructor(
		readonly code:
			| "draft_changed"
			| "draft_open"
			| "draft_busy"
			| "draft_refused"
			| "draft_unsupported"
			| "draft_namespace_unknown"
			| "draft_unverified"
			| "draft_rollback_failed"
			| "draft_missing"
			| "draft_unchecked",
		message: string,
		/** The refused settings by node (the judgement's `fields`), for a screen that names them itself. */
		readonly fields?: readonly DraftField[],
	) {
		super(message);
	}
}

export interface DraftLink {
	readonly schema: "fishcut.capcut-draft-link";
	/** The draft folder this history writes. */
	readonly draft: string;
	/** sha256 of the timeline file of the draft as Fishcut last wrote it (or of `source` when `draft` is not there yet). */
	readonly timeline_sha256: string;
	/** The id the draft itself gives the document (the writer writes it; the history's own id only tells projects apart). */
	readonly document_id?: string;
	/** The draft a `--out` history reads from until its first write makes `draft`. */
	readonly source?: string;
}

/** A link file exists but cannot be trusted as a draft-project marker. */
export class DraftLinkReadError extends Error {
	readonly code = "draft_link_corrupt" as const;
}

export interface DraftLinkReadResult {
	readonly link?: DraftLink;
	readonly error?: DraftLinkReadError;
}

/** Distinguishes a missing link from a present link that is unreadable or malformed. */
export function readDraftLinkState(projectDir: string): DraftLinkReadResult {
	const file = join(projectDir, DRAFT_LINK_FILE);
	if (!existsSync(file)) return {};
	try {
		const value = JSON.parse(readFileSync(file, "utf8")) as DraftLink;
		if (value.schema !== "fishcut.capcut-draft-link")
			return {
				error: new DraftLinkReadError(
					"the draft project link file is not a Fishcut draft link",
				),
			};
		return { link: value };
	} catch (error) {
		return {
			error: new DraftLinkReadError(
				withCause(
					"the draft project link file is unreadable or malformed",
					error,
				),
			),
		};
	}
}

export function readDraftLink(projectDir: string): DraftLink | undefined {
	return readDraftLinkState(projectDir).link;
}

/**
 * The one place that decides the fields of a draft project's `link.json` (#1516): the draft the history writes, the
 * sha256 of the timeline of `folder` (the draft as it is now: the one just read, or just written), the draft's own
 * document id, and `source` while the history reads another folder than `draft` (a `--out` edit before its first
 * write). Every writer of `link.json` (the start, the daemon's start over, the write) builds it here.
 */
export function draftLinkOf(
	draft: string,
	folder: DraftFolder,
	documentId: string | undefined,
): DraftLink {
	const target = canonicalPath(draft);
	const source = canonicalPath(folder.root);
	return {
		schema: "fishcut.capcut-draft-link",
		draft: target,
		timeline_sha256: timelineSha(folder.root, folder.timelinePath) ?? "",
		...(documentId !== undefined ? { document_id: documentId } : {}),
		...(source !== target ? { source } : {}),
	};
}

export function writeDraftLink(projectDir: string, link: DraftLink): void {
	writeFileSync(
		join(projectDir, DRAFT_LINK_FILE),
		`${JSON.stringify(link, null, 2)}\n`,
	);
}

/**
 * Starts the history of a draft over: `doc` (the draft as it is now, read from `source`) becomes the project's
 * document, the saved history goes, and the link names the draft, its timeline and the draft's own document id. The
 * caller holds the edit lock and has closed the project in the daemon (the daemon owns an open project's files).
 */
export function startDraftProject(
	projectDir: string,
	o: {
		/** The draft folder the history writes (it may not exist yet: a `--out` edit). */
		readonly draft: string;
		/** The draft the history reads until its first write. */
		readonly source: DraftFolder;
		readonly doc: VideoDocument;
		/** The id the draft itself gives the document. */
		readonly documentId: string;
	},
): void {
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(
		join(projectDir, DRAFT_DOCUMENT_FILE),
		serializeDocument(o.doc),
	);
	rmSync(join(projectDir, SAVED_HISTORY_FILE), { force: true });
	writeDraftLink(projectDir, draftLinkOf(o.draft, o.source, o.documentId));
}

/**
 * A path with its folder's links resolved (macOS: /tmp is /private/tmp, the temp folder under /var is /private/var):
 * the daemon names project folders that way, and a draft folder that does not exist yet gets the name it will have.
 */
export function canonicalPath(p: string): string {
	const abs = resolve(p);
	try {
		return realpathSync(abs);
	} catch {
		try {
			return join(realpathSync(dirname(abs)), basename(abs));
		} catch {
			return abs;
		}
	}
}

/** The folder of a daemon's data folder that holds the draft projects. */
export const DRAFT_PROJECTS_DIR = "capcut-drafts";

/** The draft project folder of a draft folder (whether or not either exists): one per draft, named by its path. */
export function draftProjectDir(dataDir: string, draft: string): string {
	const key = createHash("sha256")
		.update(canonicalPath(draft))
		.digest("hex")
		.slice(0, 16);
	return join(dataDir, DRAFT_PROJECTS_DIR, key);
}

/** The document id of a draft's project: one per draft folder, so the daemon can hold several drafts of one source. */
export function draftProjectDocumentId(draft: string): string {
	return derivedId("capcut-draft-project", canonicalPath(draft)).toLowerCase();
}

/** sha256 of a draft's timeline file, or undefined when it is not there. */
export function timelineSha(
	root: string,
	timelinePath: string,
): string | undefined {
	const file = join(root, timelinePath);
	if (!existsSync(file)) return undefined;
	return sha256FileSync(file);
}

/**
 * Makes `file` holding this process's pid, or throws EEXIST. The pid is written into a file of this process first and
 * linked into place, so the file never exists without its pid (a reader in between would take an empty lock for a
 * dead one).
 */
function createWithPid(file: string): void {
	const mine = `${file}.${process.pid}-${randomUUID().slice(0, 8)}`;
	writeFileSync(mine, `${process.pid}\n`, { flag: "wx" });
	try {
		linkSync(mine, file);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
		// a volume without hard links (exFAT, some network mounts): the exclusive create, whose short gap before the
		// pid is covered by the settle rule of `heldBy`
		writeFileSync(file, `${process.pid}\n`, { flag: "wx" });
	} finally {
		unlinkSync(mine);
	}
}

/**
 * Who holds a lock file: `live` (a pid that runs, or no pid yet and young: its writer may be between create and
 * write), `stale` (its process is gone), or undefined when the file is gone (it moved while it was read).
 */
function heldBy(
	file: string,
): { live: boolean; pid: number | undefined } | undefined {
	try {
		const n = Number.parseInt(readFileSync(file, "utf8"), 10);
		const pid = Number.isInteger(n) && n > 0 ? n : undefined;
		if (pid !== undefined) return { live: alive(pid), pid };
		return {
			live: Date.now() - statSync(file).mtimeMs < LOCK_SETTLE_MS,
			pid,
		};
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw e;
	}
}

function unlinkIfThere(file: string): void {
	try {
		unlinkSync(file);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
}

/**
 * Removes the stale lock `file`, one process at a time: under `<file>.break` (made like a lock), and only if the
 * lock is still stale when read again under it. Two processes that both read the same dead pid would otherwise both
 * remove "the stale lock", the second one removing the first one's new lock. False when another process is taking
 * it over right now.
 */
function breakStaleLock(file: string): boolean {
	const brk = `${file}${LOCK_BREAK_SUFFIX}`;
	try {
		createWithPid(brk);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		const holder = heldBy(brk);
		if (holder?.live) return false;
		// left by a process that died while taking over (or gone already): removed, and the caller tries again. Its
		// removal is not guarded itself; it needs a crash inside the takeover and a second race on the same lock.
		if (holder !== undefined) unlinkIfThere(brk);
		return true;
	}
	try {
		const now = heldBy(file);
		if (now !== undefined && !now.live) unlinkIfThere(file);
	} finally {
		unlinkIfThere(brk);
	}
	return true;
}

/**
 * Takes the edit lock of a draft project folder; returns the release. A lock whose process is gone is taken over.
 * `holder` names the draft in the refusal. Every refusal is a `draft_busy`, also when the lock keeps moving.
 */
export function lockDraftProject(
	projectDir: string,
	holder: string,
): () => void {
	mkdirSync(projectDir, { recursive: true });
	const file = join(projectDir, DRAFT_LOCK_FILE);
	for (let tries = 0; tries < 5; tries++) {
		try {
			createWithPid(file);
			return () => {
				try {
					if (readFileSync(file, "utf8").trim() === String(process.pid))
						unlinkSync(file);
				} catch {
					// already gone
				}
			};
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		}
		const held = heldBy(file);
		if (held === undefined) continue; // it moved: try again
		if (held.live)
			throw new DraftSyncError(
				"draft_busy",
				held.pid !== undefined
					? `another Fishcut process is writing ${holder} (pid ${held.pid}); wait for it to finish`
					: `another Fishcut process is taking the edit lock of ${holder}; try again in a moment`,
			);
		if (!breakStaleLock(file))
			throw new DraftSyncError(
				"draft_busy",
				`another Fishcut process is taking over the stale edit lock of ${holder}; try again in a moment`,
			);
	}
	throw new DraftSyncError(
		"draft_busy",
		`could not take the edit lock ${file}; try again in a moment`,
	);
}

// ---- is CapCut holding the draft open? ------------------------------------------------------------------------------
// Found by looking at a running CapCut 9.8.0 (read only, 2026-11-17): the app creates an empty `.locked` file in the
// root of the draft it has open and keeps it open (`lsof` shows the CapCut process with a descriptor on it); the file
// is absent for drafts that are not open. A crash can leave a stale `.locked`; writing is refused anyway and the
// message says which file to look at, because a refusal costs one deleted file and a wrong guess costs a draft that
// CapCut then overwrites with its in-memory copy.
//
// A file of the draft held open is not always CapCut: macOS's own indexers (Spotlight's `mdworker_shared` and the like)
// open freshly written files for a moment, and a write right after another one was refused because of it, then passed
// a few seconds later (#1513). So a draft with no `.locked` whose only holders are those indexers is looked at again
// for a bounded time (`INDEXER_WAIT_MS`) before it counts as open. `.locked`, a CapCut process or any other process
// refuses at once.

/**
 * The processes that may hold a draft's files without being a program that edits it: the macOS Spotlight workers that
 * read a file once after it is written (`mdworker`, `mdworker_shared`) and the daemons behind them (`mds`,
 * `mds_stores`). The names are the exact command names `lsof` prints (#1513). Quick Look is not in the list: its
 * process names were not seen holding a draft, so they are not guessed. The one list the open check reads.
 */
export const INDEXER_COMMANDS: ReadonlySet<string> = new Set([
	"mdworker",
	"mdworker_shared",
	"mds",
	"mds_stores",
]);

/**
 * How long a check that finds only indexers holds the draft looks again (`INDEXER_WAIT_MS`, every `INDEXER_POLL_MS`),
 * then refuses as if CapCut had it open. The reporter's retries every 3 s all passed (#1513); 8 s stays under the
 * daemon's own wait for a request's turn (10 s, `DRAFT_TURN_WAIT_MS` in apps/server/src/project.ts) and costs nothing
 * when no indexer holds the draft. Tests set `FISHCUT_INDEXER_WAIT_MS` and `FISHCUT_INDEXER_POLL_MS`.
 */
export const INDEXER_WAIT_MS = 8000;
export const INDEXER_POLL_MS = 1000;

export interface IndexerWait {
	readonly waitMs: number;
	readonly pollMs: number;
}

/** `INDEXER_WAIT_MS` and `INDEXER_POLL_MS`, or the environment's values when they are set (tests). */
export function indexerWait(): IndexerWait {
	const from = (name: string, fallback: number): number => {
		const text = process.env[name];
		const n = text === undefined || text === "" ? Number.NaN : Number(text);
		return Number.isFinite(n) && n >= 0 ? n : fallback;
	};
	return {
		waitMs: from("FISHCUT_INDEXER_WAIT_MS", INDEXER_WAIT_MS),
		pollMs: from("FISHCUT_INDEXER_POLL_MS", INDEXER_POLL_MS),
	};
}

export interface OpenState {
	readonly open: boolean;
	/** One sentence per sign found. */
	readonly reasons: readonly string[];
	/** `lsof` gave no answer and there is no `.locked`: nobody knows whether a program has the draft open. */
	readonly unchecked?: true;
	/** There is no `.locked` and every process holding a file of the draft is an indexer (`INDEXER_COMMANDS`). */
	readonly indexersOnly?: true;
}

/** `pid (command)` for each holder, the way the refusal names them. */
const namedHolders = (holders: readonly Holder[]): string =>
	holders
		.map((h) => (h.command ? `${h.pid} (${h.command})` : h.pid))
		.join(", ");

/** Holders that are all indexers: something to wait for, not a refusal yet. */
const onlyIndexers = (holders: readonly Holder[] | undefined): boolean =>
	holders !== undefined &&
	holders.length > 0 &&
	holders.every((h) => INDEXER_COMMANDS.has(h.command));

/**
 * Whether a draft counts as open now, from one look: `.locked`, and the processes with a file of it open. It does not
 * wait; `draftOpenStateSettled` (a CLI that may block) and `draftHolders` (the daemon's lookup) wait for indexers.
 */
export function draftOpenState(
	draftDir: string,
	/** Processes found with files of the draft open just before (`draftHolders`); default: looked up now. */
	found?: readonly Holder[],
): OpenState {
	const reasons: string[] = [];
	const marker = join(draftDir, OPEN_MARKER);
	const marked = existsSync(marker);
	const holders = found ?? holdersOf(draftDir);
	if (marked) {
		reasons.push(
			holders !== undefined && holders.length > 0
				? `CapCut has the draft open: ${marker} exists and process ${namedHolders(holders)} holds it`
				: `${marker} exists (CapCut's open-draft marker; delete it only if CapCut is closed and the file is left over)`,
		);
	} else {
		if (holders === undefined)
			return {
				open: true,
				reasons: [
					"Fishcut could not check whether another program (CapCut) has the draft open (lsof gave no answer)",
				],
				unchecked: true,
			};
		if (holders.length > 0)
			reasons.push(
				`process ${namedHolders(holders)} has files of this draft open`,
			);
	}
	return {
		open: reasons.length > 0,
		reasons,
		...(!marked && onlyIndexers(holders)
			? { indexersOnly: true as const }
			: {}),
	};
}

/**
 * `draftOpenState` for a process that may block (the CLI, one edit at a time): while only indexers hold the draft it
 * looks again every `wait.pollMs` for at most `wait.waitMs`, then answers with what it last saw. `.locked`, a CapCut
 * process, any other process and an `lsof` without an answer end it at once.
 */
export function draftOpenStateSettled(
	draftDir: string,
	wait: IndexerWait = indexerWait(),
): OpenState {
	const until = Date.now() + wait.waitMs;
	for (;;) {
		const state = draftOpenState(draftDir);
		if (!state.indexersOnly || Date.now() + wait.pollMs > until) return state;
		sleepSync(wait.pollMs);
	}
}

/** Blocks the calling thread (a CLI process has nothing else to do while it waits for an indexer). */
function sleepSync(ms: number): void {
	if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The full recursive holder check, without blocking the daemon. The daemon runs it before the write and passes the result in
 * (`SyncOptions.holders`). The `.locked` marker is still looked at during the write. Empty when the folder is not
 * there; undefined when `lsof` gives no answer (not there, killed, out of time). While there is no `.locked` and only
 * indexers hold the draft it asks again every `wait.pollMs` for at most `wait.waitMs` (the event loop is free
 * meanwhile) and answers with the last look.
 */
export async function draftHolders(
	dir: string,
	wait: IndexerWait = indexerWait(),
): Promise<Holder[] | undefined> {
	if (!existsSync(dir)) return [];
	const until = Date.now() + wait.waitMs;
	for (;;) {
		const found = await lookupHolders(dir);
		if (
			!onlyIndexers(found) ||
			existsSync(join(dir, OPEN_MARKER)) ||
			Date.now() + wait.pollMs > until
		)
			return found;
		await new Promise((later) => setTimeout(later, wait.pollMs));
	}
}

// ---- backups ---------------------------------------------------------------------------------------------------------

/**
 * Where the next backup of the draft `root` goes: `<name>.fishcut-backup-<timestamp>` next to it (or in `backupDir`).
 * A second one in the same second gets one more than the highest number any backup of that second has: -2, -3 ...
 * The number counts the bare, `-start` and `-partial` names alike and never goes back to a lower one that a removed
 * backup left free, so the names of one second follow the order the backups were made in (the pruning goes by that
 * order, #1839). Throws `DraftSyncError` (draft_refused) when the folder is inside the draft or the numbers run out.
 */
function nextBackupPath(root: string, backupDir?: string): string {
	const d = new Date();
	const two = (n: number) => String(n).padStart(2, "0");
	const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
	const parent = backupDir ?? dirname(root);
	const prefix = `${basename(root)}.fishcut-backup-${stamp}`;
	const first = join(parent, prefix);
	let highest = 0;
	let names: string[] = [];
	try {
		names = readdirSync(parent);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	for (const name of names) {
		if (!name.startsWith(prefix)) continue;
		const m = /^(?:-(\d+))?(?:-start|-partial)?$/.exec(
			name.slice(prefix.length),
		);
		if (m) highest = Math.max(highest, Number(m[1] ?? 1));
	}
	const dest = highest === 0 ? first : `${first}-${highest + 1}`;
	if (dest === root || dest.startsWith(root + sep))
		throw new DraftSyncError(
			"draft_refused",
			`the backup folder must be outside the draft: ${parent}`,
		);
	if (highest >= 999)
		throw new DraftSyncError(
			"draft_refused",
			`backup folder already exists: ${dest}`,
		);
	mkdirSync(parent, { recursive: true });
	return dest;
}

/**
 * Copies the draft folder next to it (or into `backupDir`) as `<name>.fishcut-backup-<timestamp>` (see
 * `nextBackupPath`) and checks the copy. Throws `DraftSyncError` (draft_refused) when it cannot.
 */
export function backupDraft(root: string, backupDir?: string): string {
	const dest = nextBackupPath(root, backupDir);
	// CapCut's open-draft marker is not copied: a backup is not a draft CapCut has open (#1503)
	cpSync(root, dest, {
		filter: (from) => from !== join(root, OPEN_MARKER),
		recursive: true,
		errorOnExist: true,
		force: false,
		mode: fsConstants.COPYFILE_FICLONE,
	});
	const a = walkSizes(root);
	const b = walkSizes(dest);
	if (a.size !== b.size || [...a].some(([k, v]) => b.get(k) !== v))
		throw new DraftSyncError(
			"draft_refused",
			`the backup copy does not match the draft, nothing was changed: ${dest}`,
		);
	return dest;
}

// ---- reading and writing a draft --------------------------------------------------------------------------------------

/**
 * The folder of a CapCut effect bundle (an animation, a transition) in this Mac's CapCut cache, or undefined when the
 * cache does not have it: `<User Data>/Cache/effect/<resource id>/<one folder>`.
 */
export function effectBundleIn(
	cacheRoots: readonly string[] = defaultCacheRoots(),
): (resourceId: string) => string | undefined {
	return (resourceId) => {
		if (!/^\d+$/.test(resourceId)) return undefined;
		for (const root of cacheRoots) {
			if (!root.endsWith("User Data")) continue;
			const dir = join(root, "Cache/effect", resourceId);
			if (!existsSync(dir)) continue;
			const sub = readdirSync(dir, { withFileTypes: true }).find((e) =>
				e.isDirectory(),
			);
			if (sub) return join(dir, sub.name);
		}
		return undefined;
	};
}

/** This Mac's CapCut cache as the core asks for it: the classifier, the import and the writer read the same folders. */
export function thisMacCache(
	cacheRoots: readonly string[] = defaultCacheRoots(),
): CacheCheck {
	return { cacheRoots, exists: existsSync };
}

/** The first 64 KiB of a file (enough for every picture header readImageSize knows). */
function headOf(file: string): Uint8Array {
	const fd = openSync(file, "r");
	try {
		const b = new Uint8Array(65_536);
		return b.subarray(0, readSync(fd, b, 0, b.length, 0));
	} finally {
		closeSync(fd);
	}
}

/**
 * Media of a draft without copying: the same path rules as import (media-check.ts), a digest of path, size and
 * modification time as the hash (the document needs one; it is not written into the draft), and the locator
 * `media/<digest>-<name>` that `linkDraftMedia` makes a link at.
 */
export const mediaByStat: MediaResolver = (ref) => {
	const at = locateMedia(ref.path, ref.draftRoot);
	if (at.status === "missing") return undefined;
	if (at.status === "rejected") return { rejected: at.why };
	const st = statSync(at.real);
	const sha256 = createHash("sha256")
		.update(`${at.real}\0${st.size}\0${st.mtimeMs}`)
		.digest("hex");
	const safe = basename(at.real).replace(/[^A-Za-z0-9._-]/g, "_");
	// a picture's size comes from its first bytes (a sticker's entry has none), as `capcut import` reads it
	const size =
		ref.kind === "photo" ? readImageSize(headOf(at.real)) : undefined;
	return {
		rel: `media/${sha256.slice(0, 16)}-${safe}`,
		sha256,
		bytes: st.size,
		...(size ?? {}),
	};
};

/**
 * The draft as the codec writes it from the document (`DraftWriteUnsupported` when CapCut's fields cannot take it).
 * `cacheRoots`: this Mac's CapCut cache folders (default: `defaultCacheRoots()`). `projectDir`: the draft project of
 * the document, whose kept fonts count too (font-files.ts).
 */
export function draftOfDocument(
	doc: VideoDocument,
	donor: DraftFolder,
	cacheRoots: readonly string[] = defaultCacheRoots(),
	projectDir?: string,
): DraftFolder {
	return documentToDraft(doc, donor, {
		effectBundle: effectBundleIn(cacheRoots),
		cache: thisMacCache(cacheRoots),
		fonts: capcutFonts(cacheRoots, projectDir).lookup,
		fontNamesFollow: true,
	});
}

/**
 * A stamp of a draft as one read saw it (#1416, #1516): the paths of all its files and empty folders, and the parsed
 * content (printed again) of the files the folder reader keeps as JSON: the ones the codec reads or writes
 * (`isCodecJsonPath`). A file it carries raw contributes only its path: media and pictures, CapCut's cache files and
 * any other JSON-looking file the codec does not read (#1717), and a codec file it does not keep as JSON (its re-print
 * differs, it is too large, it does not parse). Two reads with the same stamp hold the same paths and the same parsed
 * JSON files, so a write planned on the first read drops nothing another writer saved in those files in between
 * (`capcut cover set`: the CLI reads, the daemon writes). A raw file's bytes are not compared: a write copies those from
 * the draft as it is, so what another writer saved in one of them is kept.
 */
export function draftReadStamp(folder: DraftFolder): string {
	const lines = [
		...folder.files.map((f) =>
			f.kind === "json" ? `${f.path}\u0000${serializeJson(f.doc)}` : f.path,
		),
		...(folder.emptyDirs ?? []).map((d) => `${d}/`),
	].sort();
	return createHash("sha256").update(lines.join("\u0001")).digest("hex");
}

/** JSON files of `out` that differ from `draft`, by their printed JSON (unchanged trees print byte for byte). */
export function changedDraftFiles(
	draft: DraftFolder,
	out: DraftFolder,
): string[] {
	const before = new Map<string, string>();
	for (const f of draft.files)
		if (f.kind === "json") before.set(f.path, serializeJson(f.doc));
	const paths: string[] = [];
	const kept = new Set<string>();
	for (const f of out.files) {
		kept.add(f.path);
		if (f.kind !== "json") continue;
		if (before.get(f.path) !== serializeJson(f.doc)) paths.push(f.path);
	}
	// a set, not a scan of `out.files` per file: a draft can hold tens of thousands of JSON files
	for (const f of draft.files)
		if (f.kind === "json" && !kept.has(f.path)) paths.push(f.path);
	return paths.sort();
}

/** A draft with extra files beside CapCut's JSON (a copied clip, a sticker image): path in the draft -> file. */
export function withDraftFiles(
	out: DraftFolder,
	files: readonly { readonly rel: string; readonly source: string }[],
): DraftFolder {
	if (files.length === 0) return out;
	const have = new Set(out.files.map((f) => f.path));
	return {
		...out,
		files: [
			...out.files,
			...files
				.filter((f) => !have.has(f.rel))
				.map((f) => ({
					kind: "raw" as const,
					path: f.rel,
					source: f.source,
					bytes: statSync(f.source).size,
				})),
		],
	};
}

/** The id a node has in the draft: CapCut's own, or the one the writer derives for a node the core made. */
export function draftIdOfNode(
	doc: VideoDocument,
	id: string,
	purpose: "seg" | "track",
): string {
	if (CAPCUT_ID.test(id)) return id;
	const draftId = typeof doc.capcut?.id === "string" ? doc.capcut.id : "";
	return derivedId(purpose, draftId, id);
}

/** The picture values an edit sets that must read back from CapCut's own fields. */
const READ_BACK_PROPS = [
	"x",
	"y",
	"scale_x",
	"scale_y",
	"rotation",
	"opacity",
] as const;

function shapeOf(doc: VideoDocument): string[] {
	const c = doc.canvas;
	const lines = [`canvas ${c.width}x${c.height} ${c.fps.num}/${c.fps.den}`];
	// a track is named by what it holds, not by its place in the list: moving a track rewrites the list
	for (const t of doc.tracks) {
		const held = t.segments
			.map((s) => `${s.kind}|${s.at_us}|${s.duration_us}`)
			.join(",");
		for (const s of t.segments)
			lines.push(`[${held}]|${s.kind}|${s.at_us}|${s.duration_us}`);
	}
	return lines.sort();
}

/**
 * CapCut trusts its own speed fields, not the source/target ratio the document derives its speed from: a constant
 * speed must stand in the 조각's `speed` and in its `speeds` entry. Returns what differs, or undefined.
 */
export function speedFieldsWhy(
	target: string,
	timelinePath: string,
	expected: VideoDocument,
): string | undefined {
	const text = readFileSync(join(target, timelinePath), "utf8");
	type Raw = {
		tracks?: {
			segments?: {
				id?: string;
				speed?: unknown;
				extra_material_refs?: string[];
				source_timerange?: { duration?: number } | null;
				target_timerange?: { duration?: number };
			}[];
		}[];
		materials?: { speeds?: { id?: string; mode?: unknown; speed?: unknown }[] };
	};
	const raw = JSON.parse(text) as Raw;
	const entries = new Map((raw.materials?.speeds ?? []).map((e) => [e.id, e]));
	const rawSegs = new Map(
		(raw.tracks ?? []).flatMap((t) => t.segments ?? []).map((s) => [s.id, s]),
	);
	for (const t of expected.tracks)
		for (const s of t.segments) {
			if (!s.source || s.keyframes?.speed || s.duration_us <= 0) continue;
			if (s.kind !== "video" && s.kind !== "audio") continue;
			const got = rawSegs.get(draftIdOfNode(expected, s.id, "seg"));
			if (!got) continue;
			const want = (s.source.out_us - s.source.in_us) / s.duration_us;
			// CapCut keeps both lengths in whole microseconds, so a 조각 it cut itself can be 1 us off the exact
			// product (166666 source in 166667 target at speed 1): that rounding moves the ratio by up to
			// (1 + speed) / target length, which is far more than 1e-6 on a short 조각
			const tolerance =
				1e-6 * Math.max(1, Math.abs(want)) +
				(1 + Math.abs(want)) / s.duration_us;
			const close = (v: unknown) =>
				typeof v === "number" && Math.abs(v - want) <= tolerance;
			if (!close(got.speed))
				return `${s.id} has speed ${String(got.speed)} in its CapCut field after the write, the document plays it at ${want}x`;
			for (const ref of got.extra_material_refs ?? []) {
				const e = entries.get(ref);
				if (e && e.mode === 0 && !close(e.speed))
					return `${s.id} has speed ${String(e.speed)} in its speeds entry after the write, the document plays it at ${want}x`;
			}
		}
	return undefined;
}

/**
 * Reads the written draft back and compares it with the document that was written: the 조각 (track, kind, start,
 * length), the canvas, every picture track's layer, and the picture and sound values that have CapCut fields. When it
 * matches, `folder` is the read it compared (the draft as it is now), so the caller need not read the folder again.
 */
export function verifyWrittenDraft(
	target: string,
	expected: VideoDocument,
	cacheRoots: readonly string[] = defaultCacheRoots(),
): { ok: true; folder: DraftFolder } | { ok: false; why: string } {
	try {
		const draft = readDraftFolder(target);
		const back = JSON.parse(
			JSON.stringify(
				draftToDocument(draft, {
					media: mediaByStat,
					cache: thisMacCache(cacheRoots),
				}).doc,
			),
		) as VideoDocument;
		const a = shapeOf(expected);
		const b = shapeOf(back);
		if (!(a.length === b.length && a.every((x, i) => x === b[i]))) {
			const only = a.find((x, i) => x !== b[i]) ?? "";
			return { ok: false, why: `first difference near ${only}` };
		}
		const layers = new Map(
			back.tracks
				.filter((t) => t.type === "visual")
				.map((t) => [t.id.toLowerCase(), t.layer]),
		);
		for (const t of expected.tracks) {
			if (t.type !== "visual") continue;
			const id = draftIdOfNode(expected, t.id, "track").toLowerCase();
			const got = layers.get(id);
			if (got !== undefined && got !== t.layer)
				return {
					ok: false,
					why: `track ${id} draws at layer ${got} after the write, the document has ${t.layer}`,
				};
		}
		const tracksOf = (doc: VideoDocument) => [
			...doc.tracks,
			...doc.assets.flatMap((a) => a.timeline?.tracks ?? []),
		];
		const backSegs = new Map(
			tracksOf(back)
				.flatMap((t) => t.segments)
				.map((s) => [s.id, s]),
		);
		for (const t of tracksOf(expected))
			for (const s of t.segments) {
				const got =
					backSegs.get(s.id) ??
					backSegs.get(draftIdOfNode(expected, s.id, "seg"));
				if (
					(s.source_clock || got?.source_clock) &&
					!jsonEquals(s.source_clock, got?.source_clock)
				)
					return {
						ok: false,
						why: `${s.id} split source clock differs after the write`,
					};
			}
		const speedWhy = speedFieldsWhy(target, draft.timelinePath, expected);
		if (speedWhy) return { ok: false, why: speedWhy };
		for (const t of expected.tracks)
			for (const s of t.segments) {
				const got = backSegs.get(draftIdOfNode(expected, s.id, "seg"));
				if (!got) continue;
				for (const k of [...READ_BACK_PROPS, "volume", "pan"]) {
					const v = s.props[k];
					if (typeof v !== "number") continue;
					const r = got.props[k];
					if (typeof r !== "number" || Math.abs(r - v) > 1e-6)
						return {
							ok: false,
							why: `${s.id} ${k} is ${typeof r === "number" ? r : "missing"} after the write, the document has ${v}`,
						};
				}
			}
		return { ok: true, folder: draft };
	} catch (e) {
		return { ok: false, why: e instanceof Error ? e.message : String(e) };
	}
}

/** How many backups a draft project keeps in its own `backups/` folder (the newest), start backups apart. */
export const PROJECT_BACKUPS_KEPT = 5;

/**
 * How many start backups a draft project keeps (the newest), apart from `PROJECT_BACKUPS_KEPT`. A start backup is the
 * one made before Fishcut's first write of the draft since a history started: the draft as CapCut or the person
 * left it. It outlives any number of later edits, so that state stays when the history can no longer take it back
 * (CapCut saved the draft since).
 */
export const PROJECT_START_BACKUPS_KEPT = 3;

/** The end of a start backup's name: `<name>.fishcut-backup-<timestamp>[-k]-start`. */
export const START_BACKUP_SUFFIX = "-start";

/** A draft project's own backups folder: the screen's first write of a daemon session and every CLI in-place edit. */
export function projectBackupsDir(projectDir: string): string {
	return join(projectDir, "backups");
}

/**
 * What a backup folder's name says (`<name>.fishcut-backup-<timestamp>[-k][-start|-partial]`), undefined for any other
 * name. Only a start backup is kept apart; a partial backup counts with the full ones that are not start backups.
 */
function backupKeyOf(
	name: string,
): { stamp: string; k: number; start: boolean } | undefined {
	const m = /\.fishcut-backup-(\d{8}-\d{6})(?:-(\d+))?(-start|-partial)?$/.exec(
		name,
	);
	return m
		? {
				stamp: m[1] as string,
				k: Number(m[2] ?? 1),
				start: m[3] === START_BACKUP_SUFFIX,
			}
		: undefined;
}

/**
 * Prunes a draft project's `backups/` folder (the daemon's own folder; a backup beside the draft or in a folder the
 * person named is the person's and is never removed): start backups to `PROJECT_START_BACKUPS_KEPT`, the others to
 * `PROJECT_BACKUPS_KEPT`, neither counted against the other. Of `made`'s kind it keeps `made`, the one just made, and
 * the newest of the rest. Names sort by their local-time stamp, so `made` is kept by path: a clock that reads earlier
 * than the stamps already there would otherwise sort it oldest and remove the only copy of the draft before this write.
 */
export function pruneProjectBackups(dir: string, made: string): void {
	const backups = readdirSync(dir)
		.map((name) => ({ name, key: backupKeyOf(name) }))
		.filter((b) => b.key !== undefined)
		.filter((b) => join(dir, b.name) !== made)
		.sort(
			(a, b) =>
				(a.key?.stamp ?? "").localeCompare(b.key?.stamp ?? "") ||
				(a.key?.k ?? 0) - (b.key?.k ?? 0),
		);
	const madeIsStart = made.endsWith(START_BACKUP_SUFFIX);
	for (const start of [false, true]) {
		const kind = backups.filter((b) => b.key?.start === start);
		const kept =
			(start ? PROJECT_START_BACKUPS_KEPT : PROJECT_BACKUPS_KEPT) -
			(madeIsStart === start ? 1 : 0);
		for (const b of kind.slice(0, Math.max(0, kind.length - kept)))
			rmSync(join(dir, b.name), { recursive: true, force: true });
	}
}

/**
 * Marks `made`, a backup in `dir` just made before a write that went through, as a start backup (a rename in the same
 * folder) and prunes again; returns its new path. Only a write that went through gets the mark, so a refused first write
 * leaves an ordinary backup and does not use up a start slot.
 */
function markStartBackup(dir: string, made: string): string {
	const start = `${made}${START_BACKUP_SUFFIX}`;
	renameSync(made, start);
	pruneProjectBackups(dir, start);
	return start;
}

/** Whether `dir` (a draft project's `backups/`) holds a start backup: the draft whole, from before a history's first write. */
function holdsStartBackup(dir: string): boolean {
	try {
		return readdirSync(dir).some((name) => backupKeyOf(name)?.start === true);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw e;
	}
}

/**
 * Makes the partial backup of the draft `root` in `dir` (name: the next backup name, then `-partial`): only the files of
 * `plan` and the manifest (draft-backup.ts). Throws `DraftSyncError` (draft_refused) when it cannot.
 */
function partialBackupDraft(
	root: string,
	plan: PartialBackupPlan,
	dir: string,
): string {
	const dest = `${nextBackupPath(root, dir)}${PARTIAL_BACKUP_SUFFIX}`;
	try {
		writePartialBackup(root, plan, dest, root);
	} catch (e) {
		if (e instanceof DraftBackupError)
			throw new DraftSyncError("draft_refused", e.message);
		throw e;
	}
	return dest;
}

/**
 * Puts the draft `draft` back as the backup folder `backup` holds it (draft-backup.ts: a full backup replaces the whole
 * folder, a partial one puts its files back and removes what its write created). Refused with a `DraftSyncError` when
 * CapCut has the draft open (`draft_open`; `draft_unchecked` when `lsof` gives no answer), when the backup cannot be
 * applied or is not this draft's (`draft_refused`: a partial backup names its draft; a full one counts only in the
 * `backups/` folder of the project whose `link.json` names `draft`), and, given `projectDir` (the draft's project in the
 * data folder), while another Fishcut process writes the draft (`draft_busy`). `link.json` stays as it is: it no longer names
 * the draft's timeline, so the next edit starts the history again from the restored draft, with a new start backup.
 */
export function restoreDraft(
	backup: string,
	draft: string,
	options: {
		readonly projectDir?: string;
		/** Processes with files of the draft open, found just before (`draftHolders`); default: looked up now. */
		readonly holders?: readonly Holder[];
	} = {},
): RestoreResult {
	const target = canonicalPath(draft);
	const release =
		options.projectDir !== undefined
			? lockDraftProject(options.projectDir, target)
			: () => {};
	try {
		if (existsSync(target)) {
			const state = draftOpenState(target, options.holders);
			if (state.unchecked)
				throw new DraftSyncError(
					"draft_unchecked",
					`${state.reasons.join("; ")}, so nothing was restored; try again in a moment`,
				);
			if (state.open)
				throw new DraftSyncError(
					"draft_open",
					`CapCut has the draft open, so nothing was restored: ${state.reasons.join("; ")}. Close the draft in CapCut and do it again`,
				);
		}
		return restoreFromBackup(backup, target, (projectDir) => {
			const link = readDraftLink(projectDir);
			return link === undefined ? undefined : canonicalPath(link.draft);
		});
	} catch (e) {
		if (e instanceof DraftBackupError)
			throw new DraftSyncError("draft_refused", e.message);
		throw e;
	} finally {
		release();
	}
}

// ---- the one write path -----------------------------------------------------------------------------------------------

export interface SyncOptions {
	/**
	 * `next-to-draft`: a backup beside the draft (or in `backupDir`, `./fishcut capcut --backup-dir`), never pruned;
	 * `project`: one in the draft project's `backups/` folder, pruned to `PROJECT_BACKUPS_KEPT` (the CLI's default for an
	 * in-place edit, and the screen's): the draft whole for the first write of a history (`start`) and while the folder
	 * holds no start backup, otherwise a partial backup (only the files this write changes); `none`: no backup.
	 */
	readonly backup: "next-to-draft" | "project" | "none";
	readonly backupDir?: string;
	/** Files the written draft holds beside CapCut's JSON: path in the draft -> file. */
	readonly files?: readonly { readonly rel: string; readonly source: string }[];
	/**
	 * This Mac's CapCut cache folders the codec reads (effect bundles, cached resources). Default: the writing process's
	 * own (`defaultCacheRoots()`); the CLI sends its own, so an edit writes what the CLI previewed.
	 */
	readonly cacheRoots?: readonly string[];
	/** Processes with files of the draft open, found just before (`draftHolders`); default: looked up during the write. */
	readonly holders?: readonly Holder[];
	/**
	 * This is the first write of the draft since its history started (the daemon knows): with `backup: "project"` its backup is a start
	 * backup, kept apart (`PROJECT_START_BACKUPS_KEPT`), and made even when the draft already says what the document
	 * says. The daemon sets it.
	 */
	readonly start?: boolean;
	/**
	 * Why the document is written (#1482): a `change` (an edit, a drag's commit) that would put a setting only into
	 * fishcut.json is refused; a `replay` (undo, redo, a job's result) passes the judgement with a warning (the codec
	 * write before it can still refuse one, #1561). Default `change`.
	 */
	readonly reason?: DraftWriteReason;
	/**
	 * The document the history holds now, when the draft on disk lags behind it (a job's result waits to be written):
	 * the judgement then looks at this change only, the draft of `judgeFrom` against the draft of `doc`.
	 */
	readonly judgeFrom?: VideoDocument;
}

export interface SyncResult {
	/** False when the draft already says what the document says (nothing was written). */
	readonly written: boolean;
	readonly target: string;
	readonly backup: string | null;
	/**
	 * What `backup` holds: the draft `full`, or only the files this write changes (`partial`, draft-backup.ts). Not
	 * there when there is no backup.
	 */
	readonly backup_kind?: "full" | "partial";
	/** Files of the draft that changed. */
	readonly files: readonly string[];
	readonly verified: boolean;
	/** What the write could not put where CapCut reads it (draft-judgement.ts): told, not refused. */
	readonly warnings: readonly string[];
}

/**
 * Files a draft project's document names inside the draft that the draft folder does not have yet (#1482): a file
 * placed from the screen is named by its copy inside the draft (`seedFromAsset`), and the copy is made at the write
 * that needs it, from the project's own file. Taken from the draft's state at each write, so a write refused before
 * the copy (CapCut had the draft open), an undo then redo, or a daemon restart still copies it.
 */
export function draftCopyIns(
	doc: VideoDocument,
	projectDir: string,
	draftRoot: string,
): { rel: string; source: string }[] {
	const prefix = draftPath("");
	const out = new Map<string, string>();
	for (const a of doc.assets) {
		// a reversal's copy is the entry's `reverse_path` (`nativeReverseAsset`); the entry's own path is the original
		const reverse = a.capcut?.reverse_path;
		const path =
			a.provenance?.provider === REVERSE_PROVIDER && typeof reverse === "string"
				? reverse
				: entryPathOf(a);
		if (!path?.startsWith(prefix) || a.source?.root !== "project") continue;
		const rel = path.slice(prefix.length);
		const source = join(projectDir, a.source.path);
		if (
			!out.has(rel) &&
			!existsSync(join(draftRoot, rel)) &&
			existsSync(source)
		)
			out.set(rel, source);
	}
	return [...out].map(([rel, source]) => ({ rel, source }));
}

/**
 * The draft a write starts from, read once (#1534): the draft itself, or the source of a draft not written yet. Refused
 * when it is not there (`draft_missing`) or when it changed after Fishcut last wrote it (`draft_changed`). `syncDraft`
 * reads it under the project's lock; the daemon's judge reads it without one and writes nothing.
 */
export interface DraftGround {
	readonly link: DraftLink;
	/** Where the draft is written. */
	readonly target: string;
	/** The target is there (an in-place write); false for a draft not written yet. */
	readonly exists: boolean;
	readonly donor: DraftFolder;
}

export function readDraftGround(
	link: DraftLink,
	/** The draft project folder: when it holds a record that Fishcut moved the draft to the Trash (#2084), the refusal says so. */
	projectDir?: string,
): DraftGround {
	const target = canonicalPath(link.draft);
	const exists = existsSync(target);
	const trashed =
		!exists && projectDir !== undefined
			? readDraftTrashed(projectDir, target)
			: undefined;
	if (trashed)
		throw new DraftSyncError(
			"draft_missing",
			`the draft ${target} was moved to the Trash by Fishcut (초안 삭제, ${trashed.at}); nothing was written. Put it back from the Trash to go on editing it`,
		);
	const donorRoot = exists ? target : link.source;
	if (donorRoot === undefined || !existsSync(donorRoot))
		throw new DraftSyncError(
			"draft_missing",
			`the draft ${target} is not there (moved or deleted?); nothing was written`,
		);
	const donor = readDraftFolder(donorRoot);
	const sha = timelineSha(donor.root, donor.timelinePath);
	if (sha !== link.timeline_sha256)
		throw new DraftSyncError(
			"draft_changed",
			`${donor.root} changed after Fishcut last wrote it (CapCut saved it?), so it was not overwritten and this change was not kept. To go on, re-import the draft: the history starts again from the draft as it is now (on the screen: 초안 다시 불러오기; from the CLI: the next ./fishcut capcut edit of the draft does it)`,
		);
	return { link, target, exists, donor };
}

function groundWriteOptions(ground: DraftGround): WriteOptions {
	return ground.exists ? { inPlace: true } : { relocateMeta: true };
}

/** Whether the target may be written at all (`draft_refused` when not); reads only. */
export function checkDraftTarget(ground: DraftGround): void {
	try {
		checkTarget(ground.donor, ground.target, groundWriteOptions(ground));
	} catch (e) {
		if (e instanceof DraftWriteRefused)
			throw new DraftSyncError("draft_refused", e.message);
		throw e;
	}
}

/** The kind of a 조각 that stands in for a job's result until it arrives (`segment.add` of a voice, render, 3D job). */
const PLACEHOLDER_KIND = "placeholder";

/**
 * The document as CapCut's draft gets it (#1554): without the placeholder 조각 of jobs still running, the
 * placeholder assets and the tracks a job's batch made that hold nothing but placeholders (no `capcut`). A track the
 * draft gave (`capcut`) stays, empty if only placeholders are left on it, as the document without the placeholder
 * writes it. A job's result is written when it arrives, with its seed; until then the draft does not change by one
 * byte for it. The same document as given when there is no placeholder.
 */
export function draftSideOf(doc: VideoDocument): VideoDocument {
	// a placeholder only in the pool too (its 조각 deleted while the job runs, or left by a failed job)
	const has =
		doc.assets.some((a) => a.kind === PLACEHOLDER_KIND) ||
		doc.tracks.some((t) => t.segments.some((s) => s.kind === PLACEHOLDER_KIND));
	if (!has) return doc;
	const tracks = doc.tracks.flatMap((t) => {
		const kept = t.segments.filter((s) => s.kind !== PLACEHOLDER_KIND);
		if (kept.length === t.segments.length) return [t];
		return kept.length === 0 && t.capcut === undefined
			? []
			: [{ ...t, segments: kept }];
	});
	const used = new Set(
		tracks.flatMap((t) => t.segments.map((s) => s.asset_id)),
	);
	return {
		...doc,
		tracks,
		assets: doc.assets.filter(
			(a) => a.kind !== PLACEHOLDER_KIND || used.has(a.id),
		),
	};
}

export interface DraftPlan {
	/**
	 * The document the plan writes (`draftSideOf` of the one asked about), made once: the codec's write, the copy-ins,
	 * the judgement and the read-back check of `syncDraft` all take this one.
	 */
	readonly doc: VideoDocument;
	/** The draft the write would leave, with the files it copies in. */
	readonly out: DraftFolder;
	/** Files of the draft the write changes. */
	readonly files: readonly string[];
	readonly warnings: readonly string[];
}

/**
 * What writing `doc` over `ground` would do, judged (#1482) and nothing written: the codec's draft of the document
 * (`draft_unsupported` when CapCut's fields cannot take it, `draft_namespace_unknown`), the files it changes, and the
 * judgement (`draft_unsupported` with its `fields` for a refused change). `syncDraft` writes the plan; the daemon's
 * judge (#1534) only answers it, so a verdict and a real write cannot disagree.
 */
export function planDraftWrite(
	projectDir: string,
	ground: DraftGround,
	asked: VideoDocument,
	options: Pick<SyncOptions, "files" | "cacheRoots" | "reason" | "judgeFrom">,
): DraftPlan {
	const { link, donor, target } = ground;
	const doc = draftSideOf(asked);
	const judgeFrom =
		options.judgeFrom === undefined
			? undefined
			: draftSideOf(options.judgeFrom);
	let out: DraftFolder;
	try {
		out = draftOfDocument(
			{ ...doc, id: link.document_id ?? doc.id },
			donor,
			options.cacheRoots,
			projectDir,
		);
	} catch (e) {
		if (e instanceof DraftWriteUnsupported)
			throw new DraftSyncError(
				"draft_unsupported",
				`CapCut's draft cannot take this edit yet: ${e.causes.join("; ")}`,
			);
		if (e instanceof DraftNamespaceUnknown)
			throw new DraftSyncError("draft_namespace_unknown", e.message);
		throw e;
	}
	const given = options.files ?? [];
	const copies = draftCopyIns(doc, projectDir, target).filter(
		(c) => !given.some((f) => f.rel === c.rel),
	);
	out = withDraftFiles(out, [...given, ...copies]);
	const files = [
		...new Set([
			...changedDraftFiles(donor, out),
			...[...given, ...copies].map((f) => f.rel),
		]),
	].sort();
	const judgement = judgeDraftWrite({
		...judgedAgainst(projectDir, judgeFrom, donor, out, files, link, options),
		reason: options.reason ?? "change",
	});
	if (judgement.refused !== undefined)
		throw new DraftSyncError(
			"draft_unsupported",
			judgement.refused,
			judgement.fields,
		);
	return { doc, out, files, warnings: judgement.warnings };
}

/** A 조각 the document holds that CapCut's draft does not (#1561): no CapCut fields, so no write can carry it. */
export interface SegmentOutsideDraft {
	readonly id: string;
	/** Its track's name, or the track's id when it has none. */
	readonly track: string;
	readonly at_us: number;
	readonly duration_us: number;
}

/**
 * The 조각 of `doc` the codec cannot write because they have no CapCut fields (the codec refuses each of them, so
 * every write of `doc` is refused while one is there). A screen build before #1482 placed such 조각. A 조각 without
 * CapCut fields on an asset the codec writes as an entry is a new 조각 the codec writes, not one of them.
 */
export function segmentsOutsideDraft(
	doc: VideoDocument,
): SegmentOutsideDraft[] {
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	// mirrors the codec: a 조각 without CapCut fields is written as new when its asset has an entry list or is given
	// one (new-entries.ts withNewEntries, the asset map and `isNewSeg`: a `capcut.new_entry` seed as `seedOf` reads
	// it, or a text without CapCut fields); any other is refused (from-document.ts documentToDraft, "a 조각 without
	// CapCut fields"). A test in apps/server/test/capcut-draft-judge.test.ts holds the copy to the codec.
	const entered = (id: string): boolean => {
		const a = assets.get(id);
		if (!a) return false;
		const capcut = a.capcut as
			| { list?: unknown; new_entry?: { entry?: unknown } }
			| undefined;
		return (
			typeof capcut?.list === "string" ||
			typeof capcut?.new_entry?.entry === "string" ||
			(capcut === undefined && a.kind === "text")
		);
	};
	return doc.tracks.flatMap((t) =>
		t.segments
			.filter(
				(s) => WRITABLE_KINDS.has(s.kind) && !s.capcut && !entered(s.asset_id),
			)
			.map((s) => ({
				id: s.id,
				track: t.name || t.id,
				at_us: s.at_us,
				duration_us: s.duration_us,
			})),
	);
}

const seconds = (us: number) => `${Number((us / 1_000_000).toFixed(2))}s`;

/**
 * The one answer to an edit refused because the project already holds 조각 outside the draft (#1534), from either
 * path that meets them: the codec's write and placing an asset such a 조각 uses. `reimport` is the way to re-import.
 */
export function outsideDraftMessage(
	found: readonly SegmentOutsideDraft[],
	reimport: string,
): string {
	const one = found.length === 1;
	const list = found
		.map(
			(s) =>
				`${s.id} (track ${s.track}, ${seconds(s.at_us)}-${seconds(s.at_us + s.duration_us)})`,
		)
		.join(", ");
	const it = one ? "it" : "them";
	return `${one ? "a 조각 of this project is" : `${found.length} 조각 of this project are`} not in CapCut's draft: ${list}. ${one ? "It has" : "They have"} no CapCut fields (for example, placed on the screen by a Fishcut build before #1482), and while ${one ? "it is" : "they are"} in the project no edit can be written into the draft. Two ways out: delete ${it} (that delete cannot be undone while the draft project is in this state), or re-import the draft (on the screen: 초안 다시 불러오기; or POST ${reimport}): the history starts again from the draft as it is, without ${it}`;
}

/**
 * Writes `doc` into the draft of the draft project `projectDir`, under the project's edit lock: refused (and nothing
 * written) when the draft changed after Fishcut last wrote it, when CapCut has it open, when the target cannot be
 * written, or when CapCut's fields cannot take the document. After the write the draft is read back and compared, and
 * `link.json` records the new timeline.
 */
export function syncDraft(
	projectDir: string,
	doc: VideoDocument,
	options: SyncOptions,
): SyncResult {
	const link = readDraftLink(projectDir);
	if (!link)
		throw new DraftSyncError(
			"draft_missing",
			`${projectDir} is not a draft project (no ${DRAFT_LINK_FILE})`,
		);
	const release = lockDraftProject(projectDir, link.draft);
	try {
		const ground = readDraftGround(link, projectDir);
		const { target, exists } = ground;
		const writeOptions = groundWriteOptions(ground);
		if (exists) {
			const state = draftOpenState(target, options.holders);
			if (state.unchecked)
				throw new DraftSyncError(
					"draft_unchecked",
					`${state.reasons.join("; ")}, so nothing was written and the change was not kept; try again in a moment`,
				);
			if (state.indexersOnly)
				throw new DraftSyncError(
					"draft_open",
					`only a macOS indexer (Spotlight) has the draft open (${state.reasons.join("; ")}), so it was not written and the edit was not kept; it lets go within seconds, do it again in a moment`,
				);
			if (state.open)
				throw new DraftSyncError(
					"draft_open",
					`CapCut has the draft open, so it was not written and the edit was not kept: ${state.reasons.join("; ")}. Close the draft in CapCut and do it again`,
				);
		}
		checkDraftTarget(ground);
		// before any backup: a refused change leaves the draft project as it was
		const plan = planDraftWrite(projectDir, ground, doc, options);
		const { out, files, warnings } = plan;
		const startBackup =
			exists && options.start === true && options.backup === "project";
		if (exists && files.length === 0) {
			if (!startBackup)
				return {
					written: false,
					target,
					backup: null,
					files,
					verified: false,
					warnings,
				};
			// nothing to write, but the draft as it is now is where this history starts: keep it like any start
			const dir = projectBackupsDir(projectDir);
			const made = markStartBackup(dir, backupDraft(target, dir));
			return {
				written: false,
				target,
				backup: made,
				backup_kind: "full",
				files,
				verified: false,
				warnings,
			};
		}
		let backup: string | null = null;
		let backupKind: "full" | "partial" | undefined;
		// Set when the write goes into the draft file by file (#1839, #1856): the draft is not new, the history's whole copy
		// exists (or no backup is asked for), and nothing the write does is outside what its partial backup names.
		let inPlace: PartialBackupPlan | undefined;
		if (exists && options.backup !== "none") {
			const dir =
				options.backup === "project"
					? projectBackupsDir(projectDir)
					: options.backupDir;
			// Only the first write of a history keeps the draft whole (#1717): a later one keeps what it can change. The
			// history's whole copy must exist for that: a project that holds no start backup (the first write went to
			// `--backup-dir`, or the start backup is gone) keeps this draft whole too.
			const partial =
				options.backup === "project" &&
				!startBackup &&
				dir !== undefined &&
				holdsStartBackup(dir)
					? planPartialBackup(ground.donor, out, files)
					: undefined;
			// A write with a plan that cannot say it all (`draftInPlaceWritable`) keeps the draft whole and writes the old
			// way: a partial backup is only the way back for a write that stays inside it.
			if (partial && draftInPlaceWritable(ground.donor, out, partial))
				inPlace = partial;
			backup = inPlace
				? partialBackupDraft(target, inPlace, dir as string)
				: backupDraft(target, dir);
			backupKind = inPlace ? "partial" : "full";
		} else if (exists && options.start !== true) {
			// no backup asked for (the screen's writes after a daemon session's first, #1856): the write still changes only
			// its own files and sets them aside first, instead of copying the draft into a new folder. A history's first
			// write keeps the new-folder way whatever its backup option says.
			const plan = planPartialBackup(ground.donor, out, files);
			if (plan && draftInPlaceWritable(ground.donor, out, plan)) inPlace = plan;
		}
		// a start backup is pruned once it is marked (after the write), so it never pushes out an ordinary one
		if (backup !== null && options.backup === "project" && !startBackup)
			pruneProjectBackups(projectBackupsDir(projectDir), backup);
		// the read the check made: the draft as it is after the write, which `link.json` records
		let written: DraftFolder | undefined;
		try {
			// the document the plan wrote: one without a running job's placeholders reads back as itself
			const check = (t: string) => {
				const checked = verifyWrittenDraft(t, plan.doc, options.cacheRoots);
				if (checked.ok) written = checked.folder;
				return checked;
			};
			if (inPlace !== undefined)
				writeDraftInPlace(out, target, inPlace, backup ?? undefined, { check });
			else writeDraftFolder(out, target, { ...writeOptions, check });
		} catch (e) {
			// the write did not go through: the backup stays an ordinary one
			if (startBackup && backup !== null)
				pruneProjectBackups(projectBackupsDir(projectDir), backup);
			if (e instanceof DraftWriteRefused)
				throw new DraftSyncError("draft_refused", e.message);
			if (e instanceof DraftWriteUnverified)
				throw new DraftSyncError(
					"draft_unverified",
					`the written draft did not read back as intended (${e.why}), so ${exists ? "the draft was put back as it was" : `the new draft ${target} was not left`} and this change was not kept`,
				);
			if (e instanceof DraftWriteBrokeOff)
				throw new DraftSyncError(
					"draft_rollback_failed",
					`${e.message}, so the draft may be written in part and this change was not kept. The backup ${e.backup} holds the files as they were: close the draft in CapCut and put them back with restoreDraft (apps/cli/README.md, 「백업으로 되돌리기」)`,
				);
			throw e;
		}
		if (startBackup && backup !== null)
			backup = markStartBackup(projectBackupsDir(projectDir), backup);
		// the draft now is the one just written: no other folder to read from
		writeDraftLink(
			projectDir,
			draftLinkOf(target, written ?? readDraftFolder(target), link.document_id),
		);
		return {
			written: true,
			target,
			backup,
			...(backupKind !== undefined ? { backup_kind: backupKind } : {}),
			files,
			verified: true,
			warnings,
		};
	} finally {
		release();
	}
}

/**
 * What the judgement compares: the draft on disk against the written one, or, while a job's result waits to be
 * written (`judgeFrom`), the draft of the history's document against the written one, so only this change is judged.
 */
function judgedAgainst(
	projectDir: string,
	judgeFrom: VideoDocument | undefined,
	donor: DraftFolder,
	out: DraftFolder,
	files: readonly string[],
	link: DraftLink,
	options: Pick<SyncOptions, "cacheRoots">,
): { donor: DraftFolder; out: DraftFolder; changed: readonly string[] } {
	if (judgeFrom === undefined) return { donor, out, changed: files };
	let base: DraftFolder;
	try {
		base = draftOfDocument(
			{ ...judgeFrom, id: link.document_id ?? judgeFrom.id },
			donor,
			options.cacheRoots,
			projectDir,
		);
	} catch {
		// the waiting result cannot be written itself: judge against the draft on disk
		return { donor, out, changed: files };
	}
	return { donor: base, out, changed: changedDraftFiles(base, out) };
}

/** Files whose folders mark Fishcut's own data: a project (`document.json`) or a daemon's data folder (`daemon.json`). */
const FISHCUT_MARKERS = [DRAFT_DOCUMENT_FILE, "daemon.json"];

/** Whether `file` is inside one of `roots`, or inside a folder that is a Fishcut project or data folder. */
function insideFishcut(file: string, roots: readonly string[]): boolean {
	for (const root of roots) {
		let real: string;
		try {
			real = realpathSync(root);
		} catch {
			real = resolve(root);
		}
		if (file === real || file.startsWith(real + sep)) return true;
	}
	for (let dir = dirname(file); ; dir = dirname(dir)) {
		if (FISHCUT_MARKERS.some((m) => existsSync(join(dir, m)))) return true;
		if (dirname(dir) === dir) return false;
	}
}

/**
 * Links the draft's media into the draft project, so the screen can play them: every asset whose locator is under
 * `media/` and missing there gets a link to its file, when that file passes the import's path rules
 * (`locateMedia`: a media file, inside the draft for a relative path) and is not Fishcut's own data: not inside
 * `refuse` (the daemon passes its projects folder, `~/.fishcut/projects` by default) and not inside any Fishcut project or
 * data folder. A draft is untrusted input, and a link would let the screen read that file. Nothing is copied.
 * Returns how many links were made.
 */
export function linkDraftMedia(
	projectDir: string,
	doc: VideoDocument,
	refuse: readonly string[] = [],
): number {
	const link = readDraftLink(projectDir);
	if (!link) return 0;
	const draftRoot = existsSync(link.draft) ? link.draft : link.source;
	if (draftRoot === undefined) return 0;
	let made = 0;
	for (const a of doc.assets) {
		const src = a.source;
		if (src?.root !== "project" || !src.path.startsWith("media/")) continue;
		const at = join(projectDir, src.path);
		if (!at.startsWith(join(projectDir, "media") + sep)) continue;
		try {
			lstatSync(at);
			continue; // already there (a file or a link)
		} catch {
			// missing: link it
		}
		// A native reverse import uses the cached video, although CapCut's original path stays in the entry.
		const reverse = a.capcut?.reverse_path;
		const reversed =
			a.kind === "video" && typeof reverse === "string"
				? mediaByStat({
						path: reverse,
						kind: "video",
						name: a.name ?? "",
						draftRoot,
					})
				: undefined;
		const path =
			typeof reverse === "string" &&
			(a.provenance?.provider === REVERSE_PROVIDER ||
				(reversed && "rel" in reversed && reversed.rel === src.path))
				? reverse
				: entryPathOf(a);
		if (path === undefined) continue;
		const found = locateMedia(path, draftRoot);
		if (found.status !== "ok") continue;
		if (insideFishcut(found.real, refuse)) continue;
		mkdirSync(dirname(at), { recursive: true });
		symlinkSync(found.real, at);
		made++;
	}
	return made;
}

/**
 * Keeps the fonts the texts of `doc` are drawn in inside the draft project (`fonts/`), where drawing reads them: a
 * font CapCut or the person takes off this Mac later stays drawable. Returns the files copied.
 */
export function keepDraftFonts(
	projectDir: string,
	doc: VideoDocument,
	cacheRoots?: readonly string[],
): string[] {
	const fonts = capcutFonts(cacheRoots, projectDir);
	withTextFonts(doc, fonts.lookup);
	return fonts.copyInto(projectDir, { replace: true });
}

export {
	CANVAS_RATIO_WARNING,
	type DraftJudgement,
	judgeDraftWrite,
} from "./draft-judgement.ts";
export type { DraftBatch, DraftWriteReason };
export { NAMESPACE as DRAFT_NAMESPACE_FILE };

/**
 * `draftBatch` with the codec's own write and read-back (#1482): the one call of the daemon (every forward path of a
 * draft project) and of the CLI (its preview), so both put a new 조각 into the draft the same way.
 */
export function draftBatchFor(
	doc: VideoDocument,
	commands: readonly Command[],
	o: {
		readonly apply: DraftBatchIo["apply"];
		/**
		 * The draft as it is on disk (the writer starts from it). Asked for only when the batch places a new 조각 on a
		 * picture track, so an edit that places nothing reads the draft no more than its write does.
		 */
		readonly donor: () => DraftFolder;
		/** The id the draft itself gives the document (`link.json`). */
		readonly documentId?: string;
		readonly cacheRoots?: readonly string[];
		/** The draft project's folder, when there is one: its kept fonts count too. */
		readonly projectDir?: string;
	},
): DraftBatch {
	return draftBatch(doc, commands, {
		apply: o.apply,
		fonts: capcutFonts(o.cacheRoots, o.projectDir).lookup,
		// a running job's placeholder is not in the draft (#1554): the read-back measures the draft as it is written
		write: (d) =>
			draftOfDocument(
				{ ...draftSideOf(d), id: o.documentId ?? d.id },
				o.donor(),
				o.cacheRoots,
				o.projectDir,
			),
		read: (out) =>
			draftToDocument(out, {
				media: mediaByStat,
				cache: thisMacCache(o.cacheRoots),
			}).doc as VideoDocument,
	});
}
