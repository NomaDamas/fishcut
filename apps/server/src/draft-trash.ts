// 초안 삭제 (#2084): a finished CapCut draft folder moved to the macOS Trash, from the card menu of a 완료 영상, from
// `./fishcut capcut trash` and from the daemon's `POST /api/projects/:id/capcut-trash`, all through `DraftTrash.run`.
// The user decided it (docs/decisions.md 2026-12-08): never automatic, one confirmed action per draft, only for a draft
// whose draft project has a `complete` publish record, and only while CapCut is closed. Closed, because a folder
// removed while CapCut runs leaves its entry in CapCut's `root_meta_info.json` and CapCut does not clean it up (test of
// 2026-12-08). Fishcut never edits `root_meta_info.json` and never uses CapCut's own `.recycle_bin`.
//   - the video went out through Fishcut: a `complete` publish record of the draft project or of an open Fishcut project
//     linked to the draft (`draft_links`);
//   - the target is only ever what `link.json` of the draft project names, checked by `checkTrashTarget` (core);
//   - the process check and the move go through `DraftTrashDeps`, so tests inject both (daemons the tests spawn read
//     `FISHCUT_PS_COMMAND` and `FISHCUT_TRASH_COMMAND`, test only: real use never sets them);
//   - with the draft project open the request takes its turn (`draftTurn`), then the edit lock, and every check and the
//     move run inside the lock;
//   - the draft project folder stays (`capcut-drafts/<key>/`); `draft-trashed.json` in it says the draft went to the
//     Trash and when, so the card says "CapCut 초안 삭제됨" and a later edit is refused with that reason.
// Every refusal leaves the draft as it was. Node only.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { basename } from "node:path";
import {
	canonicalPath,
	draftHolders,
	type Holder,
	readDraftLinkState,
} from "@fishcut/core/capcut/draft-sync";
import {
	checkTrashTarget,
	DraftTrashRefusal,
	type DraftTrashTarget,
	readDraftTrashed,
	writeDraftTrashed,
} from "@fishcut/core/capcut/draft-trash";
import { ApiError, apiError } from "./errors.ts";
import { draftOpenOrUnchecked, lockDraft, type Project } from "./project.ts";
import type { ProjectDone } from "./project-done.ts";
import type { ProjectRegistry } from "./projects.ts";

/** Where macOS keeps its own trash tool (the macOS the app ships for). Never searched for on PATH. */
export const SYSTEM_TRASH = "/usr/bin/trash";
const SYSTEM_PS = "/bin/ps";

/** What the move needs from the system; tests give their own. */
export interface DraftTrashDeps {
	/** Whether a CapCut process runs. Undefined: the process list could not be read (counts as running). */
	capcutRunning(): boolean | undefined;
	/** Moves the folder to the Trash; throws when it cannot. */
	trash(path: string): void;
}

/**
 * True when a line of `ps -axo comm=` is a program of the CapCut app (the app, its helpers, its crash handler): its
 * path runs through `CapCut.app/Contents/`, or the program is called `CapCut`.
 */
export function isCapcutProcess(command: string): boolean {
	const line = command.trim();
	return line.includes("/CapCut.app/Contents/") || basename(line) === "CapCut";
}

/** The system's own check and Trash. `env` names other programs only for tests (`FISHCUT_PS_COMMAND`, `FISHCUT_TRASH_COMMAND`). */
export function systemTrashDeps(
	env: { [key: string]: string | undefined } = process.env,
): DraftTrashDeps {
	return {
		capcutRunning() {
			const r = spawnSync(
				env.FISHCUT_PS_COMMAND || SYSTEM_PS,
				["-axo", "comm="],
				{
					encoding: "utf8",
					timeout: 8000,
				},
			);
			if (r.error || r.status !== 0 || typeof r.stdout !== "string")
				return undefined;
			return r.stdout.split("\n").some(isCapcutProcess);
		},
		trash(path) {
			const program = env.FISHCUT_TRASH_COMMAND || SYSTEM_TRASH;
			if (!existsSync(program))
				throw new Error(
					`${program} is not there (macOS ships it), so the draft cannot be moved to the Trash`,
				);
			const r = spawnSync(program, [path], {
				encoding: "utf8",
				timeout: 120_000,
			});
			if (r.error) throw r.error;
			if (r.status !== 0)
				throw new Error(
					`${program} exited with ${r.status}${r.stderr ? `: ${r.stderr.trim()}` : ""}`,
				);
		},
	};
}

/** What the project summary says about 초안 삭제 (`capcut_trash`): cheap facts only, no process or `lsof` lookup. */
export interface DraftTrashFacts {
	/** A `complete` publish record names the project: the draft may be moved (when the checks of `run` pass too). */
	readonly published: boolean;
	/** When the draft went to the Trash by Fishcut and no folder is there now (ISO), else null. */
	readonly trashed_at: string | null;
}

/** The answer of `check`: whether the draft would be moved now, and if not, why. */
export type DraftTrashCheck =
	| { readonly can: true; readonly draft: string }
	| {
			readonly can: false;
			readonly code: string;
			readonly message: string;
	  };

export interface DraftTrashResult {
	readonly draft: string;
	readonly trashed_at: string;
}

export class DraftTrash {
	constructor(
		private readonly deps: DraftTrashDeps,
		private readonly done: ProjectDone,
		private readonly projects: ProjectRegistry,
		/** Told after a draft went to the Trash: the project's card menu and `capcut_trash` follow it. */
		private readonly onChange?: () => void,
	) {}

	/**
	 * Whether the video of the draft went out through Fishcut: a `complete` publish record names the draft project, or a
	 * Fishcut project the daemon has open that is linked to the draft (`capcut link`, the document's `draft_links`:
	 * the production workflow publishes through that project). `published` is `done.publishedSnapshot()`. A project the
	 * person only moved to 완료 has no record and does not count.
	 */
	#published(
		project: Project,
		draft: string,
		published: (path: string) => boolean,
	): boolean {
		if (published(project.dir)) return true;
		return this.projects
			.list()
			.some(
				(p) =>
					p !== project &&
					published(p.dir) &&
					(p.doc.draft_links ?? []).some((l) => l.path === draft),
			);
	}

	/** The summary's facts for a draft project (undefined for a project that is not one). `published` is `done.publishedSnapshot()`. */
	facts(
		project: Project,
		published: (path: string) => boolean,
	): DraftTrashFacts | undefined {
		if (!project.isDraft) return undefined;
		const link = readDraftLinkState(project.dir).link;
		const draft = link ? canonicalPath(link.draft) : undefined;
		return {
			published:
				draft !== undefined && this.#published(project, draft, published),
			trashed_at:
				(draft !== undefined && readDraftTrashed(project.dir, draft)?.at) ||
				null,
		};
	}

	/** Whether the draft would be moved now, with the first reason when it would not. Reads only. */
	async check(project: Project): Promise<DraftTrashCheck> {
		try {
			const target = await this.#decide(project);
			return { can: true, draft: target.draft };
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			return { can: false, code: error.body.code, message: error.body.message };
		}
	}

	/** Moves the draft to the Trash and records it, or refuses with a 409 that leaves everything as it was. */
	async run(project: Project, now = new Date()): Promise<DraftTrashResult> {
		const go = async (): Promise<DraftTrashResult> => {
			const target = await this.#decide(project);
			this.#refuseLate(project);
			const release = lockDraft(project.dir, target.draft);
			try {
				// what was checked before the lock may have changed while another writer held it
				const again = checkOrRefuse(target.draft);
				this.#refuseWhileCapcutRuns();
				this.#refuseOpen(again.draft, await this.#holders(again.draft));
				// the turn ran out while `lsof` was asked: the client has its 503 (`draft_turn_timeout`, "not kept"), so
				// nothing is moved (the same check `draft-cover.ts` makes before it writes)
				this.#refuseLate(project);
				try {
					this.deps.trash(again.draft);
				} catch (error) {
					throw apiError(
						500,
						"draft_trash_failed",
						`the draft ${again.draft} could not be moved to the Trash: ${(error as Error).message}`,
					);
				}
				// the program said it moved the folder: the folder must be gone, or nothing is recorded
				if (lstatSync(again.draft, { throwIfNoEntry: false }) !== undefined)
					throw apiError(
						500,
						"draft_trash_failed",
						`the Trash program finished but the draft ${again.draft} is still there; nothing was recorded`,
					);
				try {
					writeDraftTrashed(project.dir, again.draft, now);
				} catch (error) {
					throw apiError(
						500,
						"draft_trash_unrecorded",
						`the draft ${again.draft} was moved to the Trash, but the record in ${project.dir} could not be written: ${(error as Error).message}`,
					);
				}
				this.onChange?.();
				return { draft: again.draft, trashed_at: now.toISOString() };
			} finally {
				release();
			}
		};
		return this.projects.list().includes(project)
			? project.draftTurn(false, go)
			: go();
	}

	/** Every check that does not need the lock, in the order the refusals are worth reading. Throws the 409. */
	async #decide(project: Project): Promise<DraftTrashTarget> {
		if (!project.isDraft)
			throw apiError(
				409,
				"not_a_draft_project",
				`${project.dir} is not a CapCut draft project`,
			);
		const state = readDraftLinkState(project.dir);
		if (state.error)
			throw apiError(409, "draft_link_corrupt", state.error.message);
		const link = state.link;
		if (!link)
			throw apiError(
				409,
				"not_a_draft_project",
				`${project.dir} is not a CapCut draft project`,
			);
		const trashed = readDraftTrashed(project.dir, canonicalPath(link.draft));
		if (trashed)
			throw apiError(
				409,
				"draft_trash_done",
				`the draft ${trashed.draft} was already moved to the Trash by Fishcut (${trashed.at})`,
			);
		if (
			!this.#published(
				project,
				canonicalPath(link.draft),
				this.done.publishedSnapshot(),
			)
		)
			throw apiError(
				409,
				"draft_trash_not_published",
				"only the draft of a video that went out through Fishcut (a complete publish record of the draft's project, or of a Fishcut project linked to the draft) is moved to the Trash",
			);
		const target = checkOrRefuse(link.draft);
		this.#refuseWhileCapcutRuns();
		this.#refuseOpen(target.draft, await this.#holders(target.draft));
		return target;
	}

	#refuseLate(project: Project): void {
		if (project.turnExpired())
			throw apiError(
				503,
				"draft_turn_timeout",
				"the move took too long and its turn ran out; the draft was not moved, try again",
				{ retryable: true },
			);
	}

	#refuseWhileCapcutRuns(): void {
		const running = this.deps.capcutRunning();
		if (running === undefined)
			throw apiError(
				409,
				"draft_trash_capcut_unchecked",
				"Fishcut could not tell whether CapCut is running, so the draft was not moved; quit CapCut and try again",
				{ retryable: true },
			);
		if (running)
			throw apiError(
				409,
				"draft_trash_capcut_running",
				"CapCut is running. Quit CapCut first (a draft removed while it runs stays in CapCut's list), then try again",
				{ retryable: true },
			);
	}

	async #holders(draft: string): Promise<readonly Holder[] | undefined> {
		return (this.projects.draftHolders ?? draftHolders)(draft);
	}

	/** Refuses a draft that something has open, and one that nobody can say about: without an answer the draft stays. */
	#refuseOpen(draft: string, found: readonly Holder[] | undefined): void {
		const state = draftOpenOrUnchecked(draft, found);
		if (state.unchecked)
			throw apiError(
				409,
				"draft_trash_unchecked",
				"Fishcut could not check whether another program has the draft open (lsof gave no answer), so the draft was not moved; try again",
				{ retryable: true },
			);
		if (state.open)
			throw apiError(
				409,
				"draft_trash_open",
				`the draft is open, so it was not moved: ${state.reasons.join("; ")}`,
				{ retryable: true },
			);
	}
}

function checkOrRefuse(draft: string): DraftTrashTarget {
	try {
		return checkTrashTarget(draft);
	} catch (error) {
		if (!(error instanceof DraftTrashRefusal)) throw error;
		if (error.code === "missing")
			throw apiError(409, "draft_missing", error.message);
		if (error.code === "cloud_synced")
			throw apiError(409, "draft_trash_cloud_synced", error.message);
		throw apiError(409, "draft_trash_target_invalid", error.message);
	}
}
