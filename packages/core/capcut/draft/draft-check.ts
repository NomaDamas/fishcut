// 초안 넘김 점검 (#2444): the files of a written CapCut draft that decide whether CapCut opens it, read before the draft is
// handed to a person. It only reads: nothing is written, moved or deleted. Node only.
//
// Two groups of checks, one PASS or FAIL line (a `CheckLine`) each:
//   1. One timeline id. The `id` of the root `draft_info.json` is the reference. The folder `Timelines/<id>/`, the `id` of
//      that folder's `draft_info.json`, `main_timeline_id` of `Timelines/project.json` and a `timelineIds` list of
//      `timeline_layout.json` must hold the same value. A write that left one of them at the old id gave a draft CapCut
//      would not open (#1923).
//   2. The media paths. Every `path` of the lists in `MEDIA_LISTS` of the root `draft_info.json` AND of its copy
//      `Timelines/<id>/draft_info.json` must be a file that exists, outside the temporary folders, outside any other draft
//      and, when media roots are given, inside the draft or one of them (a scratch path or a path into the draft a
//      copy came from opens empty in CapCut, #2065).
//
// This is not `media-check.ts`. That file decides what an import may COPY (extension allow-list, `..` and links that leave
// the folder, content read by ffprobe): the question here is whether CapCut can find the file, so a file with any
// extension, or one a link leads to, passes when it exists and lies in an allowed place. The placeholder prefix and the
// meaning of "inside the draft" for a placeholder or relative path are the same as there.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { systemCause } from "../../protocol/failure.ts";
import { PLACEHOLDER } from "../media-check.ts";
import { isObj, type Obj } from "../obj.ts";

/** The `materials` lists whose items carry the path of a file that was supplied to the draft. */
export const MEDIA_LISTS = ["videos", "audios", "stickers"] as const;
/** A folder holding one of these files is a CapCut draft. */
const DRAFT_MARKERS = ["draft_info.json", "draft_content.json"] as const;
/** Folders the system keeps scratch files in, before their real paths are added (`/tmp` is `/private/tmp` on a Mac). */
const SYSTEM_SCRATCH = ["/tmp", "/var/tmp", "/var/folders"] as const;
/** Paths a failing media line lists; the rest is counted. */
export const LISTED_LIMIT = 10;
/** The longest value of a draft file a line quotes. */
const QUOTED_LIMIT = 80;

export type CheckId =
	| "draft-folder"
	| "draft-info"
	| "timeline-folder"
	| "timeline-info"
	| "main-timeline"
	| "timeline-layout"
	| "media-paths";

export interface CheckLine {
	/** Which check this is; one name for its PASS and its FAIL, for scripts. */
	readonly id: CheckId;
	readonly ok: boolean;
	readonly text: string;
	/** Lines under a failing check (the media paths that are not usable). */
	readonly details: readonly string[];
	/** The media check only: every media path that is not usable and why (`details` lists the first ones). */
	readonly unusable?: readonly { path: string; problem: string }[];
}

export interface DraftCheck {
	/** The folder checked, as given (made absolute by the caller). */
	readonly draft: string;
	/** Every check passed. */
	readonly ready: boolean;
	readonly checks: readonly CheckLine[];
}

export interface DraftCheckOptions {
	/**
	 * Folders media may lie in besides the draft itself (the video's project folder). Empty: media may lie anywhere outside
	 * the temporary folders and other drafts.
	 */
	readonly mediaRoots?: readonly string[];
	/** The temporary folders. Default `temporaryFolders()`; a test whose drafts lie in the system's own one passes its own. */
	readonly scratchRoots?: readonly string[];
}

/** The real path of a folder or file that may not exist: the part that exists is resolved, the rest is kept. */
export function resolveLoose(path: string): string {
	const rest: string[] = [];
	let current = resolve(path);
	for (;;) {
		try {
			return join(realpathSync.native(current), ...rest);
		} catch {
			const parent = dirname(current);
			if (parent === current) return resolve(path);
			rest.unshift(basename(current));
			current = parent;
		}
	}
}

/** The folders the system keeps scratch files in: the usual ones, the system's own temporary folder, and their real paths. */
export function temporaryFolders(): string[] {
	const roots = new Set<string>();
	for (const name of [...SYSTEM_SCRATCH, tmpdir()]) {
		roots.add(name);
		try {
			roots.add(realpathSync.native(name));
		} catch {
			// not there on this system
		}
	}
	return [...roots];
}

/** Whether `path` is `root` or lies inside it, by whole path parts (`/tmpfoo` is not inside `/tmp`). */
function underRoot(path: string, root: string): boolean {
	return (
		path === root ||
		root === sep ||
		path.startsWith(root.endsWith(sep) ? root : root + sep)
	);
}

const under = (path: string, roots: readonly string[]): boolean =>
	roots.some((root) => underRoot(path, root));

class DraftFileError extends Error {}

const quoted = (value: unknown): string => {
	const text = JSON.stringify(value) ?? String(value);
	return text.length > QUOTED_LIMIT
		? `${text.slice(0, QUOTED_LIMIT)}...`
		: text;
};

/** A JSON file of the draft that must hold an object. The error says which file and why, never what is in it. */
function readObject(file: string, label: string): Obj {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			readFileSync(file),
		);
	} catch (error) {
		if (systemCause(error) === "ENOENT")
			throw new DraftFileError(`${label} is missing`);
		throw new DraftFileError(
			`${label} cannot be read${error instanceof TypeError ? " (not UTF-8)" : ` (${systemCause(error) ?? "read error"})`}`,
		);
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new DraftFileError(
			`${label} cannot be read (${error instanceof SyntaxError ? "not JSON" : "read error"})`,
		);
	}
	if (!isObj(value)) throw new DraftFileError(`${label} is not a JSON object`);
	return value;
}

const line = (
	id: CheckId,
	ok: boolean,
	text: string,
	details: readonly string[] = [],
): CheckLine => ({ id, ok, text, details });

/** One field of a JSON file must hold `expected`. */
function fieldCheck(
	id: CheckId,
	file: string,
	label: string,
	key: string,
	expected: string,
): CheckLine {
	let value: unknown;
	try {
		value = readObject(file, label)[key];
	} catch (error) {
		if (error instanceof DraftFileError) return line(id, false, error.message);
		throw error;
	}
	if (value === expected)
		return line(id, true, `${label} ${key} is ${expected}`);
	return line(
		id,
		false,
		`${label} ${key} is ${value === undefined ? "missing" : quoted(value)}, not ${expected}`,
	);
}

/** `timeline_layout.json` lists the timeline in one of its dock items. */
function layoutCheck(draft: string, timeline: string): CheckLine {
	let layout: Obj;
	try {
		layout = readObject(
			join(draft, "timeline_layout.json"),
			"timeline_layout.json",
		);
	} catch (error) {
		if (error instanceof DraftFileError)
			return line("timeline-layout", false, error.message);
		throw error;
	}
	const listed: unknown[] = [];
	if (Array.isArray(layout.dockItems))
		for (const item of layout.dockItems)
			if (isObj(item) && Array.isArray(item.timelineIds))
				listed.push(...item.timelineIds);
	if (listed.includes(timeline))
		return line(
			"timeline-layout",
			true,
			`timeline_layout.json lists ${timeline}`,
		);
	return line(
		"timeline-layout",
		false,
		`timeline_layout.json does not list ${timeline} (it lists ${listed.length > 0 ? quoted(listed) : "nothing"})`,
	);
}

const isDirectory = (path: string): boolean =>
	statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** A timeline id names a folder under `Timelines/`, so it must be one path part and nothing that leaves the folder. */
const isFolderName = (id: string): boolean =>
	id !== "." && id !== ".." && !/[/\\\0]/.test(id);

/**
 * The id of the root `draft_info.json` is the reference; the four other places that name the timeline must hold it too.
 * `timeline` is undefined when the root file gives no usable id (the media check then does not run).
 */
function idChecks(draft: string): {
	checks: CheckLine[];
	timeline: string | undefined;
} {
	let info: Obj;
	try {
		info = readObject(join(draft, "draft_info.json"), "draft_info.json");
	} catch (error) {
		if (error instanceof DraftFileError)
			return {
				checks: [line("draft-info", false, error.message)],
				timeline: undefined,
			};
		throw error;
	}
	const id = info.id;
	if (typeof id !== "string" || id === "")
		return {
			checks: [line("draft-info", false, "draft_info.json has no id")],
			timeline: undefined,
		};
	if (!isFolderName(id))
		return {
			checks: [
				line(
					"draft-info",
					false,
					`draft_info.json id ${quoted(id)} cannot name a folder under Timelines/`,
				),
			],
			timeline: undefined,
		};
	const timelines = join(draft, "Timelines");
	const folder = join(timelines, id);
	let folderLine: CheckLine;
	if (isDirectory(folder))
		folderLine = line("timeline-folder", true, `Timelines/${id}/ exists`);
	else {
		let found: string[] = [];
		try {
			found = readdirSync(timelines)
				.filter((name) => isDirectory(join(timelines, name)))
				.sort();
		} catch {
			// no Timelines/ at all: it has no folder
		}
		folderLine = line(
			"timeline-folder",
			false,
			`Timelines/ has no folder ${id} (it has ${found.length > 0 ? found.join(", ") : "no folder"})`,
		);
	}
	return {
		checks: [
			line("draft-info", true, `draft_info.json id is ${id}`),
			folderLine,
			fieldCheck(
				"timeline-info",
				join(folder, "draft_info.json"),
				`Timelines/${id}/draft_info.json`,
				"id",
				id,
			),
			fieldCheck(
				"main-timeline",
				join(timelines, "project.json"),
				"Timelines/project.json",
				"main_timeline_id",
				id,
			),
			layoutCheck(draft, id),
		],
		timeline: id,
	};
}

/** The paths of the media lists of one `draft_info.json`, in the order the file has them. */
function mediaPaths(info: Obj): string[] {
	const found: string[] = [];
	const materials = info.materials;
	for (const kind of MEDIA_LISTS) {
		const items = isObj(materials) ? materials[kind] : undefined;
		if (!Array.isArray(items)) continue;
		for (const item of items) {
			const path = isObj(item) ? item.path : undefined;
			if (typeof path === "string" && path !== "") found.push(path);
		}
	}
	return found;
}

/** Where the draft says the file is: a placeholder or relative path is inside the draft folder, an absolute one is as written. */
function locate(raw: string, draft: string): string {
	const placeholder = PLACEHOLDER.exec(raw);
	if (placeholder) return resolve(draft, raw.slice(placeholder[0].length));
	return isAbsolute(raw) ? raw : resolve(draft, raw);
}

interface MediaContext {
	readonly draft: string;
	readonly draftReal: string;
	readonly mediaRoots: readonly string[];
	readonly scratchRoots: readonly string[];
	/** Whether a folder holds a draft marker; asked once per folder. */
	readonly draftFolders: Map<string, boolean>;
}

function holdsDraft(dir: string, context: MediaContext): boolean {
	const known = context.draftFolders.get(dir);
	if (known !== undefined) return known;
	const holds = DRAFT_MARKERS.some(
		(marker) =>
			statSync(join(dir, marker), { throwIfNoEntry: false })?.isFile() === true,
	);
	context.draftFolders.set(dir, holds);
	return holds;
}

/** The nearest folder of another draft that holds `real`, or undefined when it lies in this draft or in no draft. */
function foreignDraft(real: string, context: MediaContext): string | undefined {
	if (underRoot(real, context.draftReal) && real !== context.draftReal)
		return undefined;
	for (let dir = dirname(real); ; dir = dirname(dir)) {
		if (holdsDraft(dir, context)) return dir;
		if (dirname(dir) === dir) return undefined;
	}
}

/** Why CapCut cannot use this media path, or undefined when it can. */
function mediaProblem(raw: string, context: MediaContext): string | undefined {
	let real: string;
	try {
		real = realpathSync.native(locate(raw, context.draft));
	} catch (error) {
		const why = systemCause(error);
		return why === "ENOENT" || why === "ENOTDIR" || why === undefined
			? "missing"
			: `cannot be read (${why})`;
	}
	if (statSync(real, { throwIfNoEntry: false })?.isFile() !== true)
		return "not a file";
	if (under(real, context.scratchRoots)) return "in a temporary folder";
	const other = foreignDraft(real, context);
	if (other !== undefined) return `inside another draft (${basename(other)})`;
	if (
		context.mediaRoots.length > 0 &&
		!under(real, [context.draftReal, ...context.mediaRoots])
	)
		return "outside the draft and the --media-root folders";
	return undefined;
}

/** Every media path of the root `draft_info.json`, and of its copy under `Timelines/`, must be a file CapCut can read. */
function mediaCheck(
	draft: string,
	timeline: string,
	options: Required<DraftCheckOptions>,
): CheckLine {
	const context: MediaContext = {
		draft,
		draftReal: resolveLoose(draft),
		mediaRoots: options.mediaRoots,
		scratchRoots: options.scratchRoots,
		draftFolders: new Map(),
	};
	const raws: string[] = [];
	for (const [file, label] of [
		[join(draft, "draft_info.json"), "draft_info.json"],
		[
			join(draft, "Timelines", timeline, "draft_info.json"),
			`Timelines/${timeline}/draft_info.json`,
		],
	] as const) {
		try {
			raws.push(...mediaPaths(readObject(file, label)));
		} catch (error) {
			// a file that is missing or unreadable is the id checks' to report
			if (!(error instanceof DraftFileError)) throw error;
		}
	}
	const distinct = [...new Set(raws)];
	const unusable: { path: string; problem: string }[] = [];
	for (const path of distinct) {
		const problem = mediaProblem(path, context);
		if (problem !== undefined) unusable.push({ path, problem });
	}
	if (unusable.length === 0)
		return line(
			"media-paths",
			true,
			`media paths: ${distinct.length} checked, all exist and lie ${
				options.mediaRoots.length > 0
					? "inside the draft or a --media-root folder"
					: "outside temporary folders and other drafts"
			}`,
		);
	const details = unusable
		.slice(0, LISTED_LIMIT)
		.map(({ path, problem }) => `${path} (${problem})`);
	if (unusable.length > LISTED_LIMIT)
		details.push(`and ${unusable.length - LISTED_LIMIT} more`);
	return {
		...line(
			"media-paths",
			false,
			`media paths: ${unusable.length} of ${distinct.length} not usable`,
			details,
		),
		unusable,
	};
}

/** Checks the draft folder `draft` (an absolute or relative path). Never throws for what the draft holds; never writes. */
export function checkDraft(
	draft: string,
	options: DraftCheckOptions = {},
): DraftCheck {
	const resolved: Required<DraftCheckOptions> = {
		mediaRoots: (options.mediaRoots ?? []).map(resolveLoose),
		scratchRoots: options.scratchRoots ?? temporaryFolders(),
	};
	const checks: CheckLine[] = [];
	if (isDirectory(draft)) {
		const { checks: ids, timeline } = idChecks(draft);
		checks.push(...ids);
		if (timeline !== undefined)
			checks.push(mediaCheck(draft, timeline, resolved));
	} else checks.push(line("draft-folder", false, `${draft} is not a folder`));
	return { draft, ready: checks.every((c) => c.ok), checks };
}
