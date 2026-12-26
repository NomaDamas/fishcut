// 완료 / 진행 중 (#2083): every project is one of the two. The daemon works it out when it lists the projects, from two
// things it has: the 게시 기록 of the project (a `complete` record means the video went out) and the value a person set
// with 완료로 옮기기 or 진행 중으로 되돌리기. The person's value lives in the data folder (`<data>/project-done.json`,
// mode 0600, read and written by packages/core/project-done.ts) and the daemon writes it (`POST /api/projects/:id/done`,
// the screen's menu and `done` of the CLI send it); `workspace adopt`, which runs without a daemon, rewrites the folder
// of a project it moved (#2703).
//   - no value: done exactly when the project has a `complete` publish record (자동 완료);
//   - `done`: done, whatever the records say;
//   - `active`: in progress, until a publish that STARTED after the value was set ends `complete` (`createdAt` later
//     than `at`): a new upload is new proof that the video is finished, so the project is done again. Records that
//     were there when the person reverted never count again; reverting stays in force against them.
// The file is its own file, not a field of `open-projects.json`: 목록에서 빼기 and a project that cannot be opened at
// start take a project out of that list, and a person's choice must outlive both (the folder opens again later).
import {
	type DoneEntry,
	type DoneOverride,
	PROJECT_DONE_FILE,
	ProjectDoneStore,
} from "@fishcut/core/project-done";
import { safeDiagnostic } from "./errors.ts";

export {
	type DoneEntry,
	type DoneOverride,
	PROJECT_DONE_FILE,
	ProjectDoneStore,
};

/** What the daemon says about one project (`done` of the project summary). */
export interface DoneInfo {
	readonly done: boolean;
	/** Why it is done: a `complete` publish record, or the person. Null while in progress. */
	readonly by: "published" | "person" | null;
	/** The person's value, null when there is none. */
	readonly override: DoneOverride | null;
}

/** The part of a publish record the rule reads. */
export interface DoneRecord {
	readonly project: string;
	readonly status: string;
	readonly createdAt: string;
}

/** The rule above, for the project at `path`. `records` may hold the records of every project. */
export function doneInfo(
	path: string,
	records: readonly DoneRecord[],
	entry: Pick<DoneEntry, "state" | "at"> | undefined,
): DoneInfo {
	if (entry?.state === "done")
		return { done: true, by: "person", override: "done" };
	const complete = records.filter(
		(r) => r.project === path && r.status === "complete",
	);
	// a time that cannot be read is not "later": compared as times, not as text (`...00Z` and `...00.000Z` differ as text)
	const since = entry === undefined ? undefined : Date.parse(entry.at);
	const published =
		since === undefined
			? complete.length > 0
			: complete.some((r) => Date.parse(r.createdAt) > since);
	return {
		done: published,
		by: published ? "published" : null,
		override: entry?.state ?? null,
	};
}

/** What the daemon answers with: the store of the person's values and a reader of the 게시 기록 (`Publisher.store.records`). */
export class ProjectDone {
	constructor(
		readonly store: ProjectDoneStore,
		private readonly records: () => readonly DoneRecord[],
		/** Told after a person's value is kept: the start window's tabs and counts follow it. */
		private readonly onChange?: () => void,
	) {}

	/**
	 * One read of the values and the records, then the answer for any number of projects: a list of projects reads the
	 * files once. Records that cannot be read (a damaged file) count as none and a log line says so: the list must
	 * still open, and an unknown publish never makes a project done.
	 */
	snapshot(): (path: string) => DoneInfo {
		return this.snapshots().done;
	}

	/** Builds both project-list lookups from one read of the done file and the publish records. */
	snapshots(): {
		done: (path: string) => DoneInfo;
		published: (path: string) => boolean;
	} {
		const entries = new Map(this.store.read().map((e) => [e.path, e]));
		const records = this.#readRecords();
		const published = new Set(
			records.filter((r) => r.status === "complete").map((r) => r.project),
		);
		return {
			done: (path) => doneInfo(path, records, entries.get(path)),
			published: (path) => published.has(path),
		};
	}

	/**
	 * Whether a `complete` publish record names the project, whatever the person set (a project the person moved to
	 * 완료 by hand has none). 초안 삭제 (#2084) reads it: only a draft whose project went out through Fishcut may be moved to
	 * the Trash. Records that cannot be read count as none.
	 */
	publishedSnapshot(): (path: string) => boolean {
		return this.snapshots().published;
	}

	#readRecords(): readonly DoneRecord[] {
		try {
			return this.records();
		} catch (error) {
			console.error(
				"publish records cannot be read; no project is done by them",
				{
					error: safeDiagnostic(error),
				},
			);
			return [];
		}
	}

	of(path: string): DoneInfo {
		return this.snapshot()(path);
	}

	/** 완료로 옮기기 (`done`), 진행 중으로 되돌리기 (`active`), the person's value cleared (`auto`). */
	set(path: string, state: DoneOverride | "auto", now = new Date()): DoneInfo {
		this.store.set(path, state === "auto" ? undefined : state, now);
		this.onChange?.();
		return this.of(path);
	}
}
