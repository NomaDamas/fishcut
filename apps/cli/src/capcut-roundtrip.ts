// Raw-stage round trip of CapCut draft folders (AC-1, stage 1): reader -> writer into a temp folder, then every file
// of the source compared with its copy. It never goes through the core document; that is the core stage (row 5 part B).
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import {
	canonicalJson,
	type JsonNode,
	parseJson,
	unsafeNumbers,
} from "@fishcut/core/capcut";
import {
	documentToDraft,
	draftToDocument,
	type MediaResolver,
} from "@fishcut/core/capcut/document";
import {
	type DraftFolder,
	readDraftFolder,
	writeDraftFolder,
} from "@fishcut/core/capcut/draft-folder";

export type Stage = "raw" | "core";

/** Media the proof treats as present: files on disk, and the synthetic drafts' made-up folder. */
export const proofMedia: MediaResolver = (ref) =>
	existsSync(ref.path) || ref.path.startsWith("/synthetic-media/")
		? {
				rel: `media/${ref.name || "file"}`,
				sha256: "0".repeat(64),
			}
		: undefined;

export interface DraftRoundTrip {
	readonly draft: string;
	readonly files: number;
	readonly json: number;
	readonly raw: number;
	/** Files whose bytes differ from the source. */
	readonly changed: string[];
	/** Of those, files whose JSON is equal after canonical key ordering (layout or spelling only). */
	readonly canonicalOnly: string[];
	/** Source files missing from the copy plus leaf fields of a changed JSON file missing from its copy. */
	readonly lostFields: number;
	readonly unsafeNumbers: number;
	readonly rootMirrorsTimeline: boolean;
	readonly codec: string;
	readonly error?: string;
}

function listFiles(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const n of readdirSync(dir).sort()) {
			const abs = join(dir, n);
			if (lstatSync(abs).isDirectory()) walk(abs);
			else out.push(relative(root, abs).split(sep).join("/"));
		}
	};
	walk(root);
	return out;
}

function leaves(n: JsonNode, path: string, into: Set<string>): void {
	if (n.t === "obj") {
		for (const m of n.members) leaves(m.value, `${path}/${m.key}`, into);
		if (n.members.length === 0) into.add(`${path}{}`);
	} else if (n.t === "arr") {
		n.items.forEach((e, i) => {
			leaves(e.value, `${path}[${i}]`, into);
		});
		if (n.items.length === 0) into.add(`${path}[]`);
	} else into.add(path);
}

function tryJson(file: string) {
	try {
		return parseJson(readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

/** Reads one draft folder, writes it to `outDir`, compares every file. */
export function roundTripDraft(
	source: string,
	outDir: string,
	stage: Stage = "raw",
): DraftRoundTrip {
	const name = relative(join(source, ".."), source);
	let draft: DraftFolder;
	try {
		draft = readDraftFolder(source, {
			allowUnknownVersion: stage === "raw",
			allJson: true,
		});
	} catch (e) {
		return {
			draft: name,
			files: 0,
			json: 0,
			raw: 0,
			changed: [],
			canonicalOnly: [],
			lostFields: 0,
			unsafeNumbers: 0,
			rootMirrorsTimeline: false,
			codec: "-",
			error: (e as Error).message,
		};
	}
	let toWrite = draft;
	if (stage === "core") {
		try {
			const { doc } = draftToDocument(draft, { media: proofMedia });
			// the document goes through JSON like the project file does
			toWrite = documentToDraft(JSON.parse(JSON.stringify(doc)), draft);
		} catch (e) {
			return {
				draft: name,
				files: 0,
				json: 0,
				raw: 0,
				changed: [],
				canonicalOnly: [],
				lostFields: 0,
				unsafeNumbers: 0,
				rootMirrorsTimeline: draft.rootMirrorsTimeline,
				codec: draft.codec?.id ?? "none",
				error: `core stage: ${(e as Error).message}`,
			};
		}
	}
	writeDraftFolder(toWrite, outDir);
	const srcFiles = listFiles(source);
	const have = new Set(listFiles(outDir));
	const changed: string[] = [];
	const canonicalOnly: string[] = [];
	let lost = 0;
	let unsafe = 0;
	for (const f of srcFiles) {
		const a = readFileSync(join(source, f));
		if (!have.has(f)) {
			lost++;
			changed.push(f);
			continue;
		}
		const b = readFileSync(join(outDir, f));
		const sj = draft.files.find((x) => x.path === f);
		if (sj?.kind === "json") unsafe += unsafeNumbers(sj.doc.root).length;
		if (a.equals(b)) continue;
		changed.push(f);
		const da = tryJson(join(source, f));
		const db = tryJson(join(outDir, f));
		if (da && db) {
			if (canonicalJson(da) === canonicalJson(db)) canonicalOnly.push(f);
			const la = new Set<string>();
			const lb = new Set<string>();
			leaves(da.root, "", la);
			leaves(db.root, "", lb);
			for (const x of la) if (!lb.has(x)) lost++;
		} else lost++;
	}
	return {
		draft: name,
		files: srcFiles.length,
		json: draft.files.filter((x) => x.kind === "json").length,
		raw: draft.files.filter((x) => x.kind === "raw").length,
		changed,
		canonicalOnly,
		lostFields: lost,
		unsafeNumbers: unsafe,
		rootMirrorsTimeline: draft.rootMirrorsTimeline,
		codec: draft.codec?.id ?? "none",
	};
}

/** Every folder under `draftsDir` that holds a draft_info.json. */
export function draftFolders(draftsDir: string): string[] {
	if (!existsSync(draftsDir)) return [];
	return readdirSync(draftsDir)
		.sort()
		.map((n) => join(draftsDir, n))
		.filter((d) => existsSync(join(d, "draft_info.json")));
}

export interface RoundTripTotals {
	readonly drafts: number;
	readonly files: number;
	readonly json: number;
	readonly raw: number;
	readonly changed: number;
	readonly canonicalOnly: number;
	readonly lostFields: number;
	readonly unsafeNumbers: number;
	readonly mirrored: number;
	readonly errors: number;
	/** Drafts whose version no codec knows (carried unchanged all the same). */
	readonly noCodec: number;
	readonly results: DraftRoundTrip[];
}

/** Round-trips every draft folder under `draftsDir`, one temp folder at a time (removed after each). */
export function roundTripAll(
	draftsDir: string,
	stage: Stage = "raw",
): RoundTripTotals {
	const results: DraftRoundTrip[] = [];
	const tmp = mkdtempSync(join(tmpdir(), "fishcut-capcut-rt-"));
	try {
		for (const d of draftFolders(draftsDir)) {
			const out = join(tmp, "out");
			try {
				results.push(roundTripDraft(d, out, stage));
			} finally {
				rmSync(out, { recursive: true, force: true });
			}
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
	const sum = (f: (r: DraftRoundTrip) => number) =>
		results.reduce((s, r) => s + f(r), 0);
	return {
		drafts: results.length,
		files: sum((r) => r.files),
		json: sum((r) => r.json),
		raw: sum((r) => r.raw),
		changed: sum((r) => r.changed.length),
		canonicalOnly: sum((r) => r.canonicalOnly.length),
		lostFields: sum((r) => r.lostFields),
		unsafeNumbers: sum((r) => r.unsafeNumbers),
		mirrored: results.filter((r) => r.rootMirrorsTimeline).length,
		errors: results.filter((r) => r.error !== undefined).length,
		noCodec: results.filter((r) => r.error === undefined && r.codec === "none")
			.length,
		results,
	};
}
