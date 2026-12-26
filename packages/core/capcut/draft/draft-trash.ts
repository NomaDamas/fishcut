// 초안 삭제 (#2084): moving one finished CapCut draft folder to the macOS Trash. This file holds the part that needs no
// daemon: what a draft folder must look like before Fishcut may move it (`checkTrashTarget`), and the record that the
// draft was moved (`draft-trashed.json` in the draft project folder, `readDraftTrashed`, `writeDraftTrashed`).
// The rules are the ones the user decided (docs/decisions.md 2026-12-08, #2084), all of them fail closed:
//   - the folder named by `link.json` must be a real folder (not a symbolic link, no symbolic link on the way to it);
//   - it must be a direct child of a folder named `com.lveditor.draft` (CapCut's drafts root) whose `root_meta_info.json`
//     names that same folder as its `root_path`;
//   - it must hold a readable `draft_meta_info.json`;
//   - a draft CapCut keeps in its cloud (`tm_draft_cloud_entry_id` set in `draft_meta_info.json`) is never moved.
// `root_meta_info.json` is read and never written: CapCut's own list of drafts is CapCut's state. Node only.

import {
	lstatSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { systemCause } from "../../protocol/failure.ts";
import { isObj } from "../obj.ts";
import { CAPCUT_DRAFTS_FOLDER } from "./draft-production.ts";

export const DRAFT_TRASHED_FILE = "draft-trashed.json";
export const DRAFT_TRASHED_SCHEMA = "fishcut.capcut-draft-trashed";

/** Why a draft folder is not moved. The daemon turns each into its own 409 code. */
export type DraftTrashRefusalCode =
	| "missing"
	| "target_invalid"
	| "cloud_synced";

export class DraftTrashRefusal extends Error {
	constructor(
		readonly code: DraftTrashRefusalCode,
		message: string,
	) {
		super(message);
	}
}

/** The draft folder as it really is, and the drafts root that holds it. */
export interface DraftTrashTarget {
	readonly draft: string;
	readonly root: string;
}

function readJson(file: string): unknown {
	return JSON.parse(readFileSync(file, "utf8"));
}

/** Whether the file is not there or is there and could not be read, with the cause. */
const unreadable = (file: string, error: unknown): string => {
	const why = systemCause(error);
	return why === "ENOENT"
		? `${file} is missing`
		: `${file} cannot be read (${why ?? "cause not reported"})`;
};

/** `tm_draft_cloud_entry_id` of a draft that is set (not absent, null, "", 0 or "0"): the draft lives in CapCut's cloud too. */
function cloudEntry(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value === "string") return value !== "" && value !== "0";
	if (typeof value === "number") return value !== 0;
	return true;
}

/**
 * Checks the folder `link.json` names (`draft`) and returns where it really is. Throws `DraftTrashRefusal` (`missing`,
 * `target_invalid`, `cloud_synced`) for anything it cannot be sure of, including a file it cannot read. Reads only.
 */
export function checkTrashTarget(draft: string): DraftTrashTarget {
	const named = resolve(draft);
	let info: ReturnType<typeof lstatSync>;
	try {
		info = lstatSync(named);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			throw new DraftTrashRefusal(
				"missing",
				`the draft ${named} is not there (moved or deleted?)`,
			);
		throw new DraftTrashRefusal(
			"target_invalid",
			`the draft ${named} cannot be looked at (${(error as Error).message})`,
		);
	}
	if (info.isSymbolicLink() || !info.isDirectory())
		throw new DraftTrashRefusal(
			"target_invalid",
			`${named} is not a draft folder (a symbolic link or not a folder)`,
		);
	let real: string;
	try {
		real = realpathSync(named);
	} catch (error) {
		throw new DraftTrashRefusal(
			"target_invalid",
			`the draft ${named} cannot be resolved (${(error as Error).message})`,
		);
	}
	// a symbolic link on the way to the folder would make "the draft" a different place than the one the link names
	if (real !== named)
		throw new DraftTrashRefusal(
			"target_invalid",
			`${named} is reached through a symbolic link (it is ${real}), so it is not moved`,
		);
	const root = dirname(real);
	if (basename(root) !== CAPCUT_DRAFTS_FOLDER || basename(real) === "")
		throw new DraftTrashRefusal(
			"target_invalid",
			`${real} is not directly inside a CapCut drafts folder (${CAPCUT_DRAFTS_FOLDER})`,
		);
	const rootMeta = join(root, "root_meta_info.json");
	let rootPath: unknown;
	try {
		const meta = readJson(rootMeta);
		rootPath = isObj(meta) ? meta.root_path : undefined;
	} catch (error) {
		throw new DraftTrashRefusal(
			"target_invalid",
			`${unreadable(rootMeta, error)}, so ${root} is not known to be CapCut's drafts folder`,
		);
	}
	if (typeof rootPath !== "string" || rootPath === "")
		throw new DraftTrashRefusal(
			"target_invalid",
			`${rootMeta} names no root_path`,
		);
	let rootReal: string | undefined;
	try {
		rootReal = realpathSync(rootPath);
	} catch {
		rootReal = undefined;
	}
	if (rootReal !== root)
		throw new DraftTrashRefusal(
			"target_invalid",
			`the root_path of ${rootMeta} (${rootPath}) is not the folder that holds the draft (${root})`,
		);
	const draftMeta = join(real, "draft_meta_info.json");
	let meta: unknown;
	try {
		meta = readJson(draftMeta);
	} catch (error) {
		throw new DraftTrashRefusal(
			"target_invalid",
			`${unreadable(draftMeta, error)}, so ${real} is not known to be a CapCut draft`,
		);
	}
	if (!isObj(meta))
		throw new DraftTrashRefusal(
			"target_invalid",
			`${draftMeta} is not a draft's meta file`,
		);
	if (cloudEntry(meta.tm_draft_cloud_entry_id))
		throw new DraftTrashRefusal(
			"cloud_synced",
			`the draft ${real} is also in CapCut's cloud (tm_draft_cloud_entry_id is set); delete it in CapCut`,
		);
	return { draft: real, root };
}

/** What `draft-trashed.json` of a draft project says: which draft folder went to the Trash, and when. */
export interface DraftTrashed {
	readonly schema: typeof DRAFT_TRASHED_SCHEMA;
	readonly draft: string;
	/** ISO time of the move. */
	readonly at: string;
}

/**
 * Whether the draft project's draft was moved to the Trash by Fishcut and is still gone: the record names `draft` and
 * no folder is there now. A draft put back from the Trash (the folder is there again) is no longer "trashed", so the
 * old record stops counting without anything being rewritten. Undefined when there is no such record.
 */
export function readDraftTrashed(
	projectDir: string,
	draft: string,
): DraftTrashed | undefined {
	let value: unknown;
	try {
		value = readJson(join(projectDir, DRAFT_TRASHED_FILE));
	} catch {
		return undefined;
	}
	if (
		!isObj(value) ||
		value.schema !== DRAFT_TRASHED_SCHEMA ||
		typeof value.draft !== "string" ||
		typeof value.at !== "string" ||
		value.draft !== draft
	)
		return undefined;
	if (lstatSync(draft, { throwIfNoEntry: false }) !== undefined)
		return undefined;
	return { schema: DRAFT_TRASHED_SCHEMA, draft, at: value.at };
}

/**
 * Writes the record (atomically: a temporary file in the same folder, then a rename). A failure throws; the caller has
 * already moved the draft and says so.
 */
export function writeDraftTrashed(
	projectDir: string,
	draft: string,
	at: Date,
): void {
	const file = join(projectDir, DRAFT_TRASHED_FILE);
	const temp = `${file}.${process.pid}.tmp`;
	const record: DraftTrashed = {
		schema: DRAFT_TRASHED_SCHEMA,
		draft,
		at: at.toISOString(),
	};
	writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
	renameSync(temp, file);
}
