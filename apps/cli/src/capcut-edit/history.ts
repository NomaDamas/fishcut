// The undo history of CapCut draft edits (#1370, #1376). The daemon owns open documents and their history (AGENTS.md),
// so a draft edit goes into the daemon like any other edit: each draft that `./fishcut capcut` writes has a draft
// project (packages/core/capcut/draft/draft-sync.ts),
//   <data-dir>/capcut-drafts/<sha256(draft folder)[:16]>/document.json   the draft as a core document (daemon-owned)
//   <data-dir>/capcut-drafts/<...>/link.json                             which draft, the sha256 of the timeline file
//                                                                         Fishcut last wrote there, the draft's own id
// An edit is `apply` and `capcut undo|redo` is `undo`/`redo` on that project. The daemon writes the draft before its
// history takes the change (the commit guard), the same way it writes a change made on the screen: a write the draft
// refuses leaves no entry. The daemon also starts the history (#1481, `POST /api/capcut/draft-project`): it names the
// project folder from the draft, and when the draft on disk is not the one the history last wrote (CapCut, or anything
// else, changed it) it imports the draft again and the history starts over, under the project's edit lock. This
// module sends the draft, the draft it read and its CapCut cache folders, and writes none of the project's files
// (docs/architecture.md, the exception under the decision table). When no daemon runs, the CLI starts the one of its
// data folder (`DaemonClient.ensure`); a daemon of an older build that does not know the request is one failure
// (`daemon_outdated`), never a start on the CLI's side. `ensure` replaces an idle daemon of this program folder only,
// so a daemon of another program folder that is older than this CLI answers that way until it is stopped (#1812).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	canonicalPath as canonical,
	DRAFT_DOCUMENT_FILE as DOCUMENT_FILE,
	DRAFT_PROJECTS_DIR,
	draftProjectDir,
	readDraftLink,
	type SyncResult,
	timelineSha,
} from "@fishcut/core/capcut/draft-sync";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import { withTextFonts } from "@fishcut/core/capcut/text-fonts";
import type { CommandInput } from "@fishcut/core/commands";
import { parseDocument, type VideoDocument } from "@fishcut/core/document";
import { truthy } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	type CliFailure,
	capcutFailure,
	DaemonClient,
	defaultEndpoint,
	expectOk,
	failure,
} from "../client.ts";

export { canonical, timelineSha };

export const DRAFTS_DIR = DRAFT_PROJECTS_DIR;

export interface HistoryOptions {
	readonly dataDir?: string | undefined;
	readonly socket?: string | undefined;
	/** One human line (the daemon was started or restarted): the CLI's stderr. */
	readonly notice?: (line: string) => void;
}

/** How the daemon writes this change into the draft (the daemon's `capcut` field of apply, undo, redo). */
export interface DraftWrite {
	readonly backup: "next-to-draft" | "project" | "none";
	readonly backup_dir?: string;
	readonly files?: readonly { readonly rel: string; readonly source: string }[];
	/** This CLI's CapCut cache folders: the daemon writes with the cache the CLI previewed with. */
	readonly cache_roots?: readonly string[];
}

/** A daemon of an older build answered 404 to a request it does not have: one failure, nothing written. */
function outdated(
	dataDir: string,
	o: HistoryOptions,
	what: string,
): CliFailure {
	return failure(
		"daemon_outdated",
		`the running daemon of ${dataDir} is an older build that cannot ${what}; nothing was written. Stop it and try again`,
		{
			retryable: true,
			next: [
				"stop",
				...(o.dataDir ? ["--data-dir", o.dataDir] : []),
				...(o.socket ? ["--socket", o.socket] : []),
			],
		},
	);
}

/** What `capcut cover set` asks the daemon to write (`POST /api/capcut/draft-cover`). */
export interface DraftCoverWrite {
	/** The draft the CLI read: the one written in place, or the source of `target`. */
	readonly draft: string;
	/** The new draft folder of `--out`. */
	readonly target?: string;
	/** The JPEG the CLI made; it stays until the answer comes. */
	readonly cover: string;
	/** `draftReadStamp` of the draft the CLI read: an in-place write of a draft saved since is refused. */
	readonly read_stamp: string;
	/** `--backup-dir`, absolute. */
	readonly backup_dir?: string;
}

/**
 * `capcut cover set` (#1516): the daemon writes the cover the CLI made into the draft, under the draft's edit lock, with
 * the backup an in-place write makes; no history takes it. Starts the daemon of the data folder like `open`.
 */
export async function writeDraftCover(
	write: DraftCoverWrite,
	o: HistoryOptions,
): Promise<{ target: string; backup: string | null }> {
	const endpoint = DraftHistory.endpoint(o);
	const client = new DaemonClient(endpoint);
	await client.ensure({
		start: true,
		...(o.notice ? { notice: o.notice } : {}),
	});
	const answer = await client.request("POST", "/api/capcut/draft-cover", {
		...write,
	});
	if (!answer.ok && answer.error.code === "not_found")
		throw outdated(endpoint.dataDir, o, "write a CapCut draft's cover");
	const written = expectOk(answer);
	return {
		target: written.target as string,
		backup: (written.backup ?? null) as string | null,
	};
}

/** The draft project of one draft folder, open in the daemon. */
export class DraftHistory {
	private constructor(
		readonly client: DaemonClient,
		/** The draft folder the history writes. */
		readonly draft: string,
		/** The draft project folder. */
		readonly dir: string,
		readonly projectId: string,
		/** The history started here: the draft was new to it, or changed outside it. */
		readonly restarted: boolean,
	) {}

	/** The draft project folder of a draft folder (whether or not it exists): the daemon names it the same way. */
	static dirOf(dataDir: string, draft: string): string {
		return draftProjectDir(dataDir, draft);
	}

	static endpoint(o: HistoryOptions) {
		return defaultEndpoint({
			...truthy({ dataDir: o.dataDir, socket: o.socket }),
		});
	}

	/**
	 * Opens the history of `draft` (the folder the edit writes) in the daemon, which starts it over when it no longer
	 * describes `source` (the draft the edit read; another folder for a `--out` edit): `POST /api/capcut/draft-project`
	 * with this CLI's CapCut cache folders, so the daemon reads the draft into the document this CLI previewed.
	 */
	static async open(
		draft: string,
		source: DraftFolder,
		o: HistoryOptions,
	): Promise<DraftHistory> {
		const endpoint = DraftHistory.endpoint(o);
		const client = new DaemonClient(endpoint);
		await client.ensure({
			start: true,
			...(o.notice ? { notice: o.notice } : {}),
		});
		const answer = await client.request("POST", "/api/capcut/draft-project", {
			draft: resolve(draft),
			source: source.root,
			cache_roots: defaultCacheRoots(),
		});
		if (!answer.ok && answer.error.code === "not_found")
			// a daemon of an older build: it has no such request (an idle one of this program folder was replaced by ensure above)
			throw outdated(endpoint.dataDir, o, "start a CapCut draft's history");
		const started = expectOk(answer);
		const project = started.project as { id: string };
		return new DraftHistory(
			client,
			canonical(draft),
			DraftHistory.dirOf(endpoint.dataDir, draft),
			project.id,
			started.started === true,
		);
	}

	/** Opens the history of a draft for undo or redo: it must exist and the draft must be the one it last wrote. */
	static async existing(
		draft: string,
		timelinePath: string,
		o: HistoryOptions,
	): Promise<DraftHistory> {
		const endpoint = DraftHistory.endpoint(o);
		const dir = DraftHistory.dirOf(endpoint.dataDir, draft);
		const link = readDraftLink(dir);
		if (!link || !existsSync(join(dir, DOCUMENT_FILE)))
			throw capcutFailure(
				"not_found",
				`no Fishcut edit history for ${resolve(draft)} (an edit made with ./fishcut capcut starts one)`,
			);
		const onDisk = timelineSha(draft, timelinePath);
		if (onDisk !== link.timeline_sha256)
			throw failure(
				"conflict",
				`${resolve(draft)} changed after Fishcut last wrote it (CapCut saved it?); its Fishcut history no longer describes it and is not used. The next capcut edit starts a new one`,
				{ next: ["capcut", "show"] },
			);
		const client = new DaemonClient(endpoint);
		await client.ensure({
			start: true,
			...(o.notice ? { notice: o.notice } : {}),
		});
		const opened = await client.requestOk("POST", "/api/projects/open", {
			path: dir,
		});
		const id = (opened.project as { id: string }).id;
		return new DraftHistory(client, canonical(draft), dir, id, false);
	}

	/** The document of the history of `draft` when it describes `source` as it is now (read only: a dry run). */
	static peek(
		draft: string,
		source: DraftFolder,
		o: HistoryOptions,
	): VideoDocument | undefined {
		const dir = DraftHistory.dirOf(DraftHistory.endpoint(o).dataDir, draft);
		const link = readDraftLink(dir);
		if (
			!link ||
			canonical(link.draft) !== canonical(draft) ||
			canonical(source.root) !== canonical(draft) ||
			link.timeline_sha256 !== timelineSha(source.root, source.timelinePath)
		)
			return undefined;
		try {
			const parsed = parseDocument(
				readFileSync(join(dir, DOCUMENT_FILE), "utf8"),
				{ kinds: createDefaultKinds() },
			);
			// as the daemon opens it: with the font names the draft's texts have on this Mac now
			return parsed.ok
				? withTextFonts(parsed.doc, capcutFonts(undefined, dir).lookup)
				: undefined;
		} catch {
			return undefined;
		}
	}

	get #base(): string {
		return `/api/projects/${encodeURIComponent(this.projectId)}`;
	}

	/** The document the daemon holds now. */
	async doc(): Promise<VideoDocument> {
		const a = await this.client.requestOk("GET", this.#base);
		return a.doc as VideoDocument;
	}

	/**
	 * One history entry: the daemon writes the draft first (`write`), and keeps the entry only when the draft took it.
	 * Returns the write.
	 */
	async apply(
		commands: readonly CommandInput[],
		label: string,
		write: DraftWrite,
	): Promise<SyncResult | undefined> {
		const a = await this.client.requestOk("POST", `${this.#base}/apply`, {
			commands,
			actor: "ai",
			label,
			capcut: write,
		});
		return a.draft as SyncResult | undefined;
	}

	/** How many entries there are to undo and to redo. */
	async counts(): Promise<{ undo: number; redo: number }> {
		const a = await this.client.requestOk("GET", this.#base);
		const p = a.project as { undo?: unknown[]; redo?: unknown[] };
		return { undo: (p.undo ?? []).length, redo: (p.redo ?? []).length };
	}

	/**
	 * Undo or redo one entry; the daemon writes the draft first and moves the history only when the draft took it.
	 * The labels of the entries it moved (empty: nothing to move) and the write.
	 */
	async move(
		way: "undo" | "redo",
		write: DraftWrite,
	): Promise<{ moved: string[]; draft: SyncResult | undefined }> {
		const a = await this.client.requestOk("POST", `${this.#base}/${way}`, {
			capcut: write,
		});
		const list = (a.undone ?? a.redone) as { label: string }[];
		return {
			moved: list.map((e) => e.label),
			draft: a.draft as SyncResult | undefined,
		};
	}
}

/** Stops the daemon of `o` when one runs (a throwaway data folder of a Proof item). */
export async function stopDaemon(o: HistoryOptions): Promise<void> {
	const client = new DaemonClient(DraftHistory.endpoint(o));
	if (await client.health()) await client.request("POST", "/api/shutdown");
}
