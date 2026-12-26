// Reads and writes a CapCut draft folder (goal capcut-render, row 5 part A). Node only: not exported from index.ts.
// Every file is carried: the JSON files the codec reads or writes as lossless trees (json-lossless.ts, `isCodecJsonPath`),
// everything else (covers, media, CapCut's cache folders with their tens of thousands of files, `draft_settings`) by
// its source path, not opened, and copied byte for byte on write, and every empty folder is made again. A draft that is
// read and written unchanged is byte-equal to the source, file by file.
import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { CODECS, codecFor } from "../codecs/registry.ts";
import type { DraftCodec, DraftVersion } from "../codecs/types.ts";
import {
	decodeString,
	type JsonDoc,
	JsonParseError,
	member,
	parseJson,
	serializeJson,
	setStringMember,
	toJs,
} from "../json-lossless.ts";
import { NAMESPACE_FILE } from "../namespace.ts";
import { detectVersion } from "../version.ts";
import { draftPathParts } from "./draft-path.ts";
import {
	CAPCUT_DRAFTS_FOLDER,
	freshDraftIds,
	isProductionDraft,
} from "./draft-production.ts";

export {
	CAPCUT_DRAFTS_FOLDER,
	freshDraftIds,
	isProductionDraft,
	productionDraftPath,
} from "./draft-production.ts";

/** Files above this size are never sniffed for JSON; they are copied. */
const SNIFF_LIMIT = 64 * 1024 * 1024;
/** The reserved prefix for replaceable test drafts. */
export const TEST_DRAFT_PREFIX = "fishcut-test-";

export type DraftFile =
	| { readonly kind: "json"; path: string; doc: JsonDoc }
	| {
			readonly kind: "raw";
			path: string;
			/** Absolute source file, copied on write. */
			source: string;
			bytes: number;
			/** Why a JSON-looking file is carried as raw (undefined for files that are not JSON). */
			note?: string;
	  };

export interface DraftFolder {
	/** The folder this draft was read from. */
	readonly root: string;
	readonly files: DraftFile[];
	readonly version: DraftVersion;
	/** Undefined only when read with `allowUnknownVersion` and no codec knows the version. */
	readonly codec: DraftCodec | undefined;
	/** Relative path of the main timeline's draft_info.json (`Timelines/<id>/draft_info.json`, or the root file). */
	readonly timelinePath: string;
	/** True when the root draft_info.json prints exactly like the main timeline's (the usual case). */
	readonly rootMirrorsTimeline: boolean;
	/** Folders of the draft with nothing in them (relative paths), made again on write. */
	readonly emptyDirs?: readonly string[];
}

/** CapCut's open-draft marker in a draft's root (`draftOpenState` in draft-sync.ts looks for it). */
export const OPEN_MARKER = ".locked";

export class DraftReadError extends Error {}
export class DraftWriteRefused extends Error {}
export class ProductionDraftExists extends DraftWriteRefused {
	constructor(target: string) {
		super(`production draft already exists; choose another version: ${target}`);
	}
}

export interface ReadOptions {
	/** Read a draft whose version no codec knows (the files are still carried byte for byte). */
	allowUnknownVersion?: boolean;
	/**
	 * Open every file and keep each JSON-looking one as a tree, as the reader did before #1717 (the round-trip check of
	 * `./fishcut capcut proof --ac 1` looks at all of them). Off by default: a write never changes a JSON file the codec does
	 * not read or write, so it is not opened, parsed or printed again.
	 */
	allJson?: boolean;
}

/**
 * The JSON files of a draft the codec reads or writes by name, and so the only ones a default read opens as trees: the
 * root `draft_info.json` (version, and the main timeline's copy), `Timelines/project.json` (which timeline is the main
 * one), each `Timelines/<id>/draft_info.json`, `draft_meta_info.json` and Fishcut's own `fishcut.json`. The codec writes
 * the main timeline, the root copy, `draft_meta_info.json` and `fishcut.json` and no other JSON file. A tracking file
 * (`<data_path>/data.json`, motion-data.ts) is read by name through `jsonOf`, which opens it when asked.
 */
export function isCodecJsonPath(path: string): boolean {
	return (
		path === "draft_info.json" ||
		path === "draft_meta_info.json" ||
		path === NAMESPACE_FILE ||
		path === "Timelines/project.json" ||
		/^Timelines\/[^/]+\/draft_info\.json$/.test(path)
	);
}

function sniffJson(path: string, size: number): string | undefined {
	if (size === 0 || size > SNIFF_LIMIT) return undefined;
	const buf = readFileSync(path);
	for (const b of buf) {
		if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
		if (b !== 0x7b && b !== 0x5b) return undefined;
		break;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			buf,
		);
	} catch {
		return undefined;
	}
}

/** A file of the draft and its size. */
interface Walked {
	readonly path: string;
	readonly size: number;
}

function walk(
	root: string,
	dir: string,
	out: Walked[],
	emptyDirs: string[] = [],
): void {
	const names = readdirSync(dir).sort();
	if (names.length === 0 && dir !== root)
		emptyDirs.push(relative(root, dir).split(sep).join("/"));
	for (const name of names) {
		const abs = join(dir, name);
		const st = lstatSync(abs);
		if (st.isSymbolicLink())
			throw new DraftReadError(`symbolic link in draft folder: ${abs}`);
		if (st.isDirectory()) walk(root, abs, out, emptyDirs);
		else if (st.isFile())
			out.push({
				path: relative(root, abs).split(sep).join("/"),
				size: st.size,
			});
	}
}

function loadFile(
	root: string,
	path: string,
	size = statSync(join(root, path)).size,
): DraftFile {
	const source = join(root, path);
	const text = sniffJson(source, size);
	if (text === undefined) return { kind: "raw", path, source, bytes: size };
	try {
		const doc = parseJson(text);
		if (serializeJson(doc) !== text)
			return {
				kind: "raw",
				path,
				source,
				bytes: size,
				note: "re-print differs",
			};
		return { kind: "json", path, doc };
	} catch (e) {
		if (e instanceof JsonParseError)
			return { kind: "raw", path, source, bytes: size, note: e.message };
		throw e;
	}
}

function draftFileSize(root: string, path: string): number | undefined {
	const parts = draftPathParts(path);
	if (!parts) return undefined;
	let dir = root;
	for (const part of parts.slice(0, -1)) {
		dir = join(dir, part);
		if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
			return undefined;
	}
	const file = lstatSync(join(dir, parts[parts.length - 1] as string), {
		throwIfNoEntry: false,
	});
	return file?.isFile() ? file.size : undefined;
}

function readDraftJsonDoc(root: string, path: string): JsonDoc | undefined {
	return readDraftJsonDocState(root, path).doc;
}

export interface DraftJsonReadResult {
	readonly doc?: JsonDoc;
	readonly error?: DraftReadError;
}

/** Distinguishes a missing optional JSON file from one that could not be read or parsed. */
export function readDraftJsonDocState(
	root: string,
	path: string,
): DraftJsonReadResult {
	try {
		const size = draftFileSize(root, path);
		if (size === undefined) return {};
		const f = loadFile(root, path, size);
		if (f.kind !== "json")
			return { error: new DraftReadError("draft JSON is not plain JSON") };
		return { doc: f.doc };
	} catch (error) {
		return {
			error:
				error instanceof DraftReadError
					? error
					: new DraftReadError("draft JSON could not be read"),
		};
	}
}

/** Read one regular JSON file inside the draft without walking unrelated files or following symlinks. */
export function readDraftJsonFile(root: string, path: string): unknown {
	const file = readDraftJsonDoc(root, path);
	return file ? toJs(file.root) : undefined;
}

function timelinePathOf(
	project: JsonDoc | undefined,
	hasFile: (path: string) => boolean,
): string {
	if (project?.root.t !== "obj") return "draft_info.json";
	const id = member(project.root, "main_timeline_id")?.value;
	if (id?.t !== "str") return "draft_info.json";
	const path = `Timelines/${decodeString(id.raw)}/draft_info.json`;
	return hasFile(path) ? path : "draft_info.json";
}

/** Find the same main timeline as readDraftFolder, reading only its selection metadata. */
export function mainTimelinePath(root: string): string {
	return timelinePathOf(
		readDraftJsonDoc(root, "Timelines/project.json"),
		(path) => draftFileSize(root, path) !== undefined,
	);
}

/** Reads a draft folder: every file, the version, the codec, and where the main timeline lives. */
export function readDraftFolder(
	dir: string,
	options: ReadOptions = {},
): DraftFolder {
	const root = resolve(dir);
	if (!existsSync(join(root, "draft_info.json")))
		throw new DraftReadError(
			`not a CapCut draft folder (no draft_info.json): ${root}`,
		);
	const walked: Walked[] = [];
	const emptyDirs: string[] = [];
	walk(root, root, walked, emptyDirs);
	const files = walked.map(({ path, size }) =>
		options.allJson === true || isCodecJsonPath(path)
			? loadFile(root, path, size)
			: ({
					kind: "raw",
					path,
					source: join(root, path),
					bytes: size,
				} satisfies DraftFile),
	);
	const rootInfo = files.find((f) => f.path === "draft_info.json");
	if (rootInfo?.kind !== "json")
		throw new DraftReadError(
			`draft_info.json is not plain JSON (encrypted or damaged): ${root}`,
		);
	const version = detectVersion(rootInfo.doc.root);
	const codec = codecFor(version);
	if (!codec && !options.allowUnknownVersion)
		throw new DraftReadError(
			`no codec for draft version new_version=${version.newVersion ?? "?"} app=${version.lastModifiedApp ?? "?"} (known: ${CODECS.map((c) => c.newVersionMajor.join("-")).join(", ")}); read with allowUnknownVersion to carry it unchanged`,
		);
	const project = files.find((f) => f.path === "Timelines/project.json");
	const timelinePath = timelinePathOf(
		project?.kind === "json" ? project.doc : undefined,
		(path) => files.some((f) => f.path === path),
	);
	const tl = files.find((f) => f.path === timelinePath);
	const rootMirrorsTimeline =
		tl?.kind === "json" &&
		serializeJson(tl.doc) === serializeJson(rootInfo.doc);
	return {
		root,
		files,
		version,
		codec,
		timelinePath,
		rootMirrorsTimeline,
		...(emptyDirs.length > 0 ? { emptyDirs } : {}),
	};
}

export function fileOf(
	draft: DraftFolder,
	path: string,
): DraftFile | undefined {
	return draft.files.find((f) => f.path === path);
}

/** The trees of files a default read left unopened, opened when asked for (`jsonOf`). */
const opened = new WeakMap<DraftFile, JsonDoc | undefined>();

/**
 * The JSON tree of a file, or undefined when absent or not JSON. A file the read did not open (`isCodecJsonPath`) is
 * opened now, for a reader that names it: the tracking data of motion-data.ts.
 */
export function jsonOf(draft: DraftFolder, path: string): JsonDoc | undefined {
	const f = fileOf(draft, path);
	if (f?.kind === "json") return f.doc;
	if (f?.kind !== "raw" || f.note !== undefined) return undefined;
	if (!opened.has(f)) {
		const read = loadFile(dirname(f.source), basename(f.source), f.bytes);
		opened.set(f, read.kind === "json" ? read.doc : undefined);
	}
	return opened.get(f);
}

export interface WriteOptions {
	/** Replace an existing draft folder named `fishcut-test-*` (the only kind that may be replaced). */
	replace?: boolean;
	/**
	 * Point `draft_meta_info.json` at the new folder: `draft_name`, `draft_fold_path`, `draft_root_path`. Off by default,
	 * so an unchanged draft stays byte-equal. Only these three strings change; the file layout stays.
	 */
	relocateMeta?: boolean;
	/**
	 * Replace the draft the `DraftFolder` was read from, in its own folder (the edit commands' `--in-place`). Only the
	 * caller that has made a backup and checked that CapCut does not have the draft open may set it. The swap keeps the
	 * old folder until the new one is in place, so a failure leaves the draft as it was.
	 */
	inPlace?: boolean;
	/**
	 * Reads the written folder back once it is in place, before the folder it replaced is removed. A failure puts the
	 * folder back as it was (or removes the new folder when there was none) and throws `DraftWriteUnverified`.
	 */
	check?: (target: string) => { ok: true } | { ok: false; why: string };
}

/** The written folder did not read back as intended (`WriteOptions.check`); the target is as it was before. */
export class DraftWriteUnverified extends Error {
	constructor(readonly why: string) {
		super(why);
	}
}

export interface WriteResult {
	readonly target: string;
	readonly files: number;
	readonly bytes: number;
}

function isDraftLike(dir: string): boolean {
	return (
		existsSync(join(dir, "draft_info.json")) ||
		existsSync(join(dir, "draft_meta_info.json")) ||
		existsSync(join(dir, "Timelines"))
	);
}

export function checkTarget(
	draft: DraftFolder,
	target: string,
	options: WriteOptions,
): void {
	const name = basename(target);
	const isTest = name.startsWith(TEST_DRAFT_PREFIX);
	if (options.inPlace) {
		if (target !== draft.root)
			throw new DraftWriteRefused(
				`in-place writing replaces the source draft itself, not ${target}`,
			);
		return;
	}
	if (
		target === draft.root ||
		target.startsWith(draft.root + sep) ||
		draft.root.startsWith(target + sep)
	)
		throw new DraftWriteRefused(`target overlaps the source draft: ${target}`);
	if (basename(target) === CAPCUT_DRAFTS_FOLDER)
		throw new DraftWriteRefused(
			`choose a new draft inside the CapCut drafts folder: ${target}`,
		);
	const production = isProductionDraft(target);
	if (
		target.includes(`${sep}${CAPCUT_DRAFTS_FOLDER}${sep}`) &&
		!isTest &&
		!production
	)
		throw new DraftWriteRefused(
			`only production drafts named fishcut-yymmdd-<topic> or test drafts named ${TEST_DRAFT_PREFIX}* may be written into the CapCut drafts folder: ${target}`,
		);
	if (production && lstatSync(target, { throwIfNoEntry: false }))
		throw new ProductionDraftExists(target);
	if (!existsSync(target)) return;
	const entries = readdirSync(target);
	if (entries.length === 0) return;
	if (!isTest)
		throw new DraftWriteRefused(
			isDraftLike(target)
				? `refusing to overwrite an existing draft (only ${TEST_DRAFT_PREFIX}* drafts can be replaced): ${target}`
				: `refusing to write into a non-empty folder: ${target}`,
		);
	if (!options.replace)
		throw new DraftWriteRefused(
			`target exists; pass replace to replace a ${TEST_DRAFT_PREFIX}* draft: ${target}`,
		);
	if (!isDraftLike(target))
		throw new DraftWriteRefused(
			`target is not a draft folder, not replacing: ${target}`,
		);
}

/**
 * The text a file of a draft is written as: a JSON file prints from its tree (`relocateMeta` points the meta file at
 * `target`); undefined for a raw file, which is copied. The one place that says it, for the new folder and the in-place
 * write (draft-write-in-place.ts).
 */
export function draftFileText(
	f: DraftFile,
	target: string,
	options: WriteOptions,
): string | undefined {
	if (f.kind !== "json") return undefined;
	if (
		options.relocateMeta &&
		f.path === "draft_meta_info.json" &&
		f.doc.root.t === "obj"
	) {
		// edit a copy of the print, not the draft's own tree
		const copy = parseJson(serializeJson(f.doc));
		if (copy.root.t === "obj") {
			setStringMember(copy.root, "draft_name", basename(target));
			setStringMember(copy.root, "draft_fold_path", target);
			setStringMember(copy.root, "draft_root_path", dirname(target));
		}
		return serializeJson(copy);
	}
	return serializeJson(f.doc);
}

/** Whether a process with this id exists (a process of another user counts: `EPERM`). */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

export type StagingKind = "writing" | "old" | "restored" | "aside";

/**
 * The folders a write of `target` keeps beside it: `writing` (the new draft being made) and `old` (the draft set aside
 * while the new one takes its place). A write in place that makes no backup keeps `aside` (#1856): the files it will
 * change, as they were, in the shape of a partial backup (draft-backup.ts); `leftoverOldFolders` reports one a stopped
 * write left, as it does `old`. A restore of a partial backup keeps `restored`: only the files it replaced, which
 * `leftoverOldFolders` does not report (the restore is the way back, and running it again converges). `run` is
 * `<pid>-<8 hex>`, of that write alone.
 */
export function stagingPath(
	target: string,
	kind: StagingKind,
	run: string,
): string {
	return join(dirname(target), `.${basename(target)}.fishcut-${kind}-${run}`);
}

/** The `kind` staging folders beside `target`, with the pid of the process that made each. */
function stagingFolders(
	target: string,
	kind: StagingKind,
): { path: string; pid: number }[] {
	const parent = dirname(target);
	const prefix = `.${basename(target)}.fishcut-${kind}-`;
	const out: { path: string; pid: number }[] = [];
	for (const name of readdirSync(parent)) {
		if (!name.startsWith(prefix)) continue;
		const m = /^(\d+)-[0-9a-f]{8}$/.exec(name.slice(prefix.length));
		if (m) out.push({ path: join(parent, name), pid: Number(m[1]) });
	}
	return out;
}

/**
 * The folders a write stopped half way left beside `target`, that no write is using: the swap folders
 * (`.<name>.fishcut-old-<pid>-<id>`), each the draft as it was before the write, and the folders a write in place set
 * aside (`.<name>.fishcut-aside-<pid>-<id>`, #1856), each the files that write would change as they were (a partial
 * backup `restoreDraft` takes). Either may be the only copy. Fishcut never removes or moves them; callers report them.
 * A folder of another process that is alive is not reported: its write may be running. This process's own are
 * reported: a write here is synchronous, so none of them is in use while this runs. The pid-less name that Fishcut used
 * before #1416 (`.<name>.fishcut-old`) is reported too.
 */
export function leftoverOldFolders(target: string): string[] {
	const t = resolve(target);
	if (!existsSync(dirname(t))) return [];
	const found = [...stagingFolders(t, "old"), ...stagingFolders(t, "aside")]
		.filter(({ pid }) => pid === process.pid || !alive(pid))
		.map(({ path }) => path);
	const older = join(dirname(t), `.${basename(t)}.fishcut-old`);
	if (existsSync(older)) found.push(older);
	return found.sort();
}

/**
 * Removes the staging folders (`.<name>.fishcut-writing-<pid>-<id>`, a full copy of the draft) that a write killed
 * midway left beside `target`, when their process is gone. A swap folder (`fishcut-old-...`) is never removed: it is
 * the draft as it was before a killed write, and may be the only copy even when something is at `target` again.
 */
export function removeDeadStaging(target: string): void {
	for (const { path, pid } of stagingFolders(target, "writing"))
		if (!alive(pid)) rmSync(path, { recursive: true, force: true });
}

/**
 * Writes the draft into a new folder `target` (created next to a temp folder, then renamed into place). Refuses an
 * existing draft unless it is a `fishcut-test-*` draft and `replace` is set, and refuses anything inside the CapCut
 * drafts folder except a new dated production draft or a test draft. The source folder is never touched.
 */
export function writeDraftFolder(
	draft: DraftFolder,
	targetDir: string,
	options: WriteOptions = {},
): WriteResult {
	const target = resolve(targetDir);
	checkTarget(draft, target, options);
	// a file path comes from the draft's own tree walk; it must still stay a plain relative path inside the folder
	for (const path of [
		...draft.files.map((f) => f.path),
		...(draft.emptyDirs ?? []),
	])
		if (
			path === "" ||
			isAbsolute(path) ||
			path.split("/").some((p) => p === ".." || p === "")
		)
			throw new DraftWriteRefused(`unsafe file path in the draft: ${path}`);
	mkdirSync(dirname(target), { recursive: true });
	removeDeadStaging(target);
	// names of this write alone: another process may be writing the same draft (the daemon writes, #1516; the CLI of an
	// older build still writes `cover set` itself)
	const run = `${process.pid}-${randomUUID().slice(0, 8)}`;
	const tmp = stagingPath(target, "writing", run);
	mkdirSync(tmp);
	let files = 0;
	let bytes = 0;
	try {
		for (const f of draft.files) {
			// CapCut's open-draft marker belongs to the folder CapCut has open, not to a copy of it (#1503): carried into
			// a new draft it would make every later edit of the copy look open. An in-place write keeps its own folder's.
			if (f.path === OPEN_MARKER && !options.inPlace) continue;
			const dest = join(tmp, f.path);
			mkdirSync(dirname(dest), { recursive: true });
			const text = draftFileText(f, target, options);
			if (text !== undefined) {
				writeFileSync(dest, text, "utf8");
				bytes += Buffer.byteLength(text);
			} else if (f.kind === "raw") {
				// a copy-on-write clone where the volume has them, the plain copy where it has not (as `backupDraft` does)
				copyFileSync(f.source, dest, constants.COPYFILE_FICLONE);
				bytes += f.bytes;
			}
			files++;
		}
		for (const d of draft.emptyDirs ?? [])
			mkdirSync(join(tmp, d), { recursive: true });
		const old = stagingPath(target, "old", run);
		const production = !options.inPlace && isProductionDraft(target);
		if (production) {
			freshDraftIds(tmp);
			checkTarget(draft, target, options);
		}
		// Publish a new production copy with one rename. A concurrent nonempty draft wins and is never swapped out.
		const replacing = !production && existsSync(target);
		// the new folder goes back to the temp name (removed below) and the old one returns
		const putBack = () => {
			renameSync(target, tmp);
			if (replacing) renameSync(old, target);
		};
		if (replacing) {
			renameSync(target, old);
			try {
				renameSync(tmp, target);
			} catch (e) {
				renameSync(old, target);
				throw e;
			}
		} else {
			try {
				renameSync(tmp, target);
			} catch (e) {
				const code = (e as NodeJS.ErrnoException).code;
				if (production && (code === "ENOTEMPTY" || code === "EEXIST"))
					throw new ProductionDraftExists(target);
				throw e;
			}
		}
		let checked: { ok: true } | { ok: false; why: string };
		try {
			checked = options.check?.(target) ?? { ok: true };
		} catch (e) {
			putBack();
			throw e;
		}
		if (!checked.ok) {
			putBack();
			throw new DraftWriteUnverified(checked.why);
		}
		if (replacing) rmSync(old, { recursive: true, force: true });
	} catch (e) {
		rmSync(tmp, { recursive: true, force: true });
		throw e;
	}
	return { target, files, bytes };
}

/** Replaces the main timeline's tree; the root draft_info.json follows when it was a byte copy of it. */
export function replaceTimeline(draft: DraftFolder, doc: JsonDoc): void {
	const i = draft.files.findIndex((f) => f.path === draft.timelinePath);
	if (i < 0) throw new DraftReadError(`no timeline file ${draft.timelinePath}`);
	draft.files[i] = { kind: "json", path: draft.timelinePath, doc };
	if (draft.rootMirrorsTimeline && draft.timelinePath !== "draft_info.json") {
		const j = draft.files.findIndex((f) => f.path === "draft_info.json");
		if (j >= 0)
			draft.files[j] = {
				kind: "json",
				path: "draft_info.json",
				doc: parseJson(serializeJson(doc)),
			};
	}
}
