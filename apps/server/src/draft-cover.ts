// `./fishcut capcut cover set` written by the daemon (#1516): the CLI makes the picture and asks; the daemon takes the
// draft's edit lock, checks that the draft is still the one the CLI read, refuses a draft CapCut has open, backs the
// draft up in its project's backups folder (pruned) or exactly in --backup-dir, and writes the cover. The cover is not
// a document change: nothing enters a history, no project is opened and no link.json or document is written (the
// draft's project folder can appear, empty or with backups/, because the lock and the backups live there), and the
// draft's timeline bytes stay as they were (link.json stays valid, the next edit goes on with its history). With the draft's project open, the write
// takes that project's turn, so it queues with the project's own requests.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { draftToDocument } from "@fishcut/core/capcut/document";
import {
	checkTarget,
	type DraftFolder,
	DraftWriteRefused,
	DraftWriteUnverified,
	readDraftFolder,
	writeDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import {
	backupDraft,
	canonicalPath,
	DRAFT_COVER_FILE,
	DraftSyncError,
	draftHolders,
	draftProjectDir,
	draftReadStamp,
	type Holder,
	mediaByStat,
	projectBackupsDir,
	pruneProjectBackups,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { apiError } from "./errors.ts";
import { draftOpenOrUnchecked, lockDraft, readDraftSource } from "./project.ts";
import type { ProjectRegistry } from "./projects.ts";

export interface DraftCoverRequest {
	/** The draft the CLI read (and writes, without `target`). */
	readonly draft: string;
	/** The new draft folder of a `--out` cover set. */
	readonly target?: string;
	/** The JPEG the CLI made. */
	readonly cover: string;
	/** `draftReadStamp` of the draft as the CLI read it, before it made the picture. */
	readonly readStamp: string;
	/** `--backup-dir`: the backup goes exactly there and is never pruned. */
	readonly backupDir?: string;
}

export interface DraftCoverResult {
	readonly target: string;
	readonly backup: string | null;
	readonly verified: true;
}

/** True when `file` is a file that starts like a JPEG (FF D8 FF). */
export function looksLikeJpeg(file: string): boolean {
	let fd: number | undefined;
	try {
		if (!statSync(file).isFile()) return false;
		fd = openSync(file, "r");
		const head = Buffer.alloc(3);
		return (
			readSync(fd, head, 0, 3, 0) === 3 &&
			head[0] === 0xff &&
			head[1] === 0xd8 &&
			head[2] === 0xff
		);
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

export async function writeDraftCover(
	projects: ProjectRegistry,
	dataDir: string,
	given: DraftCoverRequest,
): Promise<DraftCoverResult> {
	// an in-place write reads, checks and writes the draft where it really is (#1565), as an edit's write does
	// (`syncDraft`): a draft given through a symbolic link is written through it, and the link stays a link. A `--out`
	// copy reads the draft as given and writes the new folder at the path given.
	const request: DraftCoverRequest =
		given.target === undefined
			? { ...given, draft: canonicalPath(given.draft) }
			: given;
	const target = request.target ?? request.draft;
	const dir = draftProjectDir(dataDir, target);
	const open = projects
		.list()
		.find((p) => canonicalPath(p.dir) === canonicalPath(dir));
	const run = async (): Promise<DraftCoverResult> => {
		// who has the draft open, asked without blocking the daemon (an in-place write only)
		const found =
			request.target === undefined
				? await (projects.draftHolders ?? draftHolders)(request.draft)
				: undefined;
		// the turn ran out while lsof was asked: the client has its 503 draft_turn_timeout, so nothing is written
		if (open?.turnExpired())
			throw apiError(
				503,
				"draft_turn_timeout",
				"the cover took too long and its turn ran out; nothing was written, try again",
				{ retryable: true },
			);
		return coverUnderLock(dir, request, found);
	};
	return open ? open.draftTurn(false, run) : run();
}

function refused(error: DraftSyncError, retryable: boolean) {
	return apiError(409, error.code, error.message, { retryable });
}

function coverUnderLock(
	dir: string,
	request: DraftCoverRequest,
	found: readonly Holder[] | undefined,
): DraftCoverResult {
	const inPlace = request.target === undefined;
	const target = request.target ?? request.draft;
	const release = lockDraft(dir, canonicalPath(target));
	try {
		const now = readDraftSource(request.draft);
		// the draft was read before the picture was made, outside the lock: another writer may have saved it since
		if (inPlace && draftReadStamp(now) !== request.readStamp)
			throw apiError(
				409,
				"draft_changed",
				"the draft changed while the cover was being made (another write saved it), so nothing was written; try again",
				{ retryable: true },
			);
		const options = inPlace ? { inPlace: true } : { relocateMeta: true };
		try {
			checkTarget(now, target, options);
		} catch (error) {
			if (error instanceof DraftWriteRefused)
				throw apiError(409, "draft_refused", error.message);
			throw error;
		}
		let backup: string | null = null;
		if (inPlace) {
			refuseOpen(request.draft, found);
			try {
				if (request.backupDir !== undefined)
					backup = backupDraft(request.draft, request.backupDir);
				else {
					const backups = projectBackupsDir(dir);
					backup = backupDraft(request.draft, backups);
					pruneProjectBackups(backups, backup);
				}
			} catch (error) {
				if (error instanceof DraftSyncError) throw refused(error, false);
				throw error;
			}
		}
		const out: DraftFolder = {
			...now,
			files: [
				...now.files.filter((f) => f.path !== DRAFT_COVER_FILE),
				{
					kind: "raw" as const,
					path: DRAFT_COVER_FILE,
					source: request.cover,
					bytes: statSync(request.cover).size,
				},
			],
		};
		try {
			writeDraftFolder(out, target, { ...options, check: verifyCover });
		} catch (error) {
			if (error instanceof DraftWriteRefused)
				throw apiError(409, "draft_refused", error.message);
			if (error instanceof DraftWriteUnverified)
				throw apiError(
					409,
					"draft_unverified",
					`the written draft did not read back as intended (${error.why}); ${inPlace ? "the draft was put back as it was" : `nothing was written to ${target}`}`,
				);
			throw error;
		}
		return { target, backup, verified: true };
	} finally {
		release();
	}
}

/** Refuses a draft CapCut (or another program) has open, as an in-place edit does. */
function refuseOpen(draft: string, found: readonly Holder[] | undefined): void {
	const state = draftOpenOrUnchecked(draft, found);
	if (state.unchecked)
		throw apiError(
			409,
			"draft_unchecked",
			"Fishcut could not check whether CapCut has the draft open (lsof gave no answer), so nothing was written; try again, or write a copy with --out",
			{ retryable: true },
		);
	if (state.indexersOnly)
		throw apiError(
			409,
			"draft_open",
			`only a macOS indexer (Spotlight) has the draft open (${state.reasons.join("; ")}), so nothing was written; it lets go within seconds, try again in a moment, or write a copy with --out`,
		);
	if (state.open)
		throw apiError(
			409,
			"draft_open",
			`refusing to edit a draft CapCut has open: ${state.reasons.join("; ")}. Close the draft in CapCut, or write a copy with --out`,
		);
}

/** The written draft holds a JPEG cover and still reads as a draft. */
function verifyCover(
	target: string,
): { ok: true } | { ok: false; why: string } {
	try {
		if (!looksLikeJpeg(`${target}/${DRAFT_COVER_FILE}`))
			return { ok: false, why: `${DRAFT_COVER_FILE} is not a JPEG` };
		draftToDocument(readDraftFolder(target), {
			media: mediaByStat,
			cache: thisMacCache(),
		});
		return { ok: true };
	} catch (e) {
		return { ok: false, why: e instanceof Error ? e.message : String(e) };
	}
}
