// `capcut resources` and AC-3 share this: read draft_info.json files and run the core classifier with this Mac's CapCut
// cache roots. Reads files only; it does not talk to the daemon.
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import {
	classifyDraft,
	type DraftResources,
	RESOURCE_CLASSES,
	type ResourceClass,
	type ResourceRecord,
	zeroCounts,
} from "@fishcut/core/capcut";
import {
	mainTimelinePath,
	readDraftJsonFile,
} from "@fishcut/core/capcut/draft-folder";
import { effectBundleIn, thisMacCache } from "@fishcut/core/capcut/draft-sync";
import { readImageSize } from "@fishcut/core/capcut/image-size";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import {
	contentProblem,
	head,
	locateMedia,
} from "@fishcut/core/capcut/media-check";
import { researchRoot } from "@fishcut/core/research-root";

// the codec's reads of this Mac's cache: one copy, the one the daemon's draft write uses
export { defaultCacheRoots, effectBundleIn, thisMacCache };

/** A draft folder or file to inspect; a folder selects the same main timeline as import. */
export function draftInfoPath(input: string): string {
	if (!existsSync(input)) throw new Error(`no such draft: ${input}`);
	if (!statSync(input).isDirectory()) return input;
	if (!existsSync(join(input, "draft_info.json")))
		throw new Error(`no draft_info.json in ${input}`);
	return join(input, mainTimelinePath(input));
}

export function rootOfTimeline(file: string): string {
	const folder = dirname(file);
	const timelines = dirname(folder);
	const root = dirname(timelines);
	return basename(timelines) === "Timelines" &&
		existsSync(join(root, "draft_info.json"))
		? root
		: folder;
}

interface ClassifyFileOptions {
	readonly cacheRoots?: readonly string[];
	readonly rejected?: (path: string) => string | undefined;
	/** Where draft-relative files start, even when the timeline is under Timelines/. */
	readonly draftRoot?: string;
}

export function classifyFile(
	file: string,
	{
		cacheRoots = defaultCacheRoots(),
		rejected,
		draftRoot = rootOfTimeline(file),
	}: ClassifyFileOptions = {},
): DraftResources {
	return classifyDraft(JSON.parse(readFileSync(file, "utf8")), {
		...thisMacCache(cacheRoots),
		readDraftJson: (path) => readDraftJsonFile(draftRoot, path),
		reverseFile: (path) => {
			const found = locateMedia(path, draftRoot);
			return (
				found.status === "ok" &&
				contentProblem(found.real, "video") === undefined
			);
		},
		// as import reads a sticker: a media file by its path rules, with a picture header it knows the size of
		stillPicture: (path) => {
			const found = locateMedia(path, draftRoot);
			return (
				found.status === "ok" &&
				readImageSize(head(found.real, 1 << 16)) !== undefined
			);
		},
		...(rejected ? { rejected } : {}),
	});
}

export type ClassCounts = Record<ResourceClass, number>;

export function countClasses(records: readonly ResourceRecord[]): ClassCounts {
	const c = zeroCounts();
	for (const r of records) c[r.class]++;
	return c;
}

export const countsLine = (c: ClassCounts): string =>
	RESOURCE_CLASSES.map((k) => `${k}=${c[k]}`).join(" ");

/** The newest snapshot folder (one with manifest.json) under the snapshot root, or null. */
export function newestSnapshot(root: string): string | null {
	if (!existsSync(root)) return null;
	const names = readdirSync(root)
		.filter(
			(n) =>
				!n.endsWith(".partial") && existsSync(join(root, n, "manifest.json")),
		)
		.sort();
	const last = names[names.length - 1];
	return last === undefined ? null : join(root, last);
}

export function defaultSnapshotRoot(): string {
	return (
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR ??
		join(researchRoot(), "capcut-snapshot")
	);
}

export interface UnsupportedRow {
	/** Feature ids of the first column. */
	readonly features: readonly string[];
	/** The draft fields column of the table. */
	readonly fields: string;
	readonly reason: string;
}

/** The table rows of docs/capcut/unsupported.md: `| \`feature\`, ... | fields | reason |`. */
export function unsupportedRows(doc: string): UnsupportedRow[] {
	const rows: UnsupportedRow[] = [];
	for (const line of doc.split("\n")) {
		if (!line.startsWith("| `")) continue;
		const cells = line.split("|").map((c) => c.trim());
		const features = [
			...(cells[1] ?? "").matchAll(/`([a-z]+(?:-[a-z]+)*)`/g),
		].map((m) => m[1] as string);
		if (features.length === 0) continue;
		rows.push({ features, fields: cells[2] ?? "", reason: cells[3] ?? "" });
	}
	return rows;
}

/**
 * Whether the table documents this not-supported record: a row for its feature whose fields column names the kind
 * (the last part of `drafts/videos` is `videos`; a braced list `{a,b}` names both) and that has a reason.
 */
export function isDocumented(
	rows: readonly UnsupportedRow[],
	record: { readonly feature: string; readonly kind: string },
): boolean {
	const kind = record.kind.split("/").pop() ?? record.kind;
	return rows.some(
		(r) =>
			r.features.includes(record.feature) &&
			r.reason !== "" &&
			new RegExp(`(?<![a-z_])${kind}(?![a-z_])`).test(r.fields),
	);
}

/** Minimum number of plain drafts in the versioned round-trip and resource-classification snapshot. */
export const MIN_SNAPSHOT_DRAFTS = 49;
/** At least one draft must have been saved by this CapCut version or a newer one. */
export const MIN_SAVED_BY_VERSION = "9.8.0";

const versionKey = (v: string): number[] =>
	v.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : 0));

export function versionAtLeast(version: string, min: string): boolean {
	const a = versionKey(version);
	const b = versionKey(min);
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const x = a[i] ?? 0;
		const y = b[i] ?? 0;
		if (x !== y) return x > y;
	}
	return true;
}

export interface SnapshotCheck {
	readonly ok: boolean;
	readonly problems: readonly string[];
	readonly drafts: number;
	readonly files: number;
	readonly savedBy98: number;
}

function walkFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir).sort()) {
		const full = join(dir, name);
		const st = lstatSync(full);
		if (st.isDirectory()) out.push(...walkFiles(full));
		else out.push(full);
	}
	return out;
}

/**
 * A snapshot is read only when it is the one its manifest describes: the draft folders on disk are exactly the manifest's
 * drafts (and at least MIN_SNAPSHOT_DRAFTS), every file is listed with the sha256 and size on disk and no file is
 * unlisted, and a draft saved by MIN_SAVED_BY_VERSION or newer is among them. Every problem is named (first 8 shown).
 */
export function verifySnapshot(snapshot: string): SnapshotCheck {
	const problems: string[] = [];
	const fail = (drafts = 0, files = 0, savedBy98 = 0): SnapshotCheck => ({
		ok: false,
		problems,
		drafts,
		files,
		savedBy98,
	});
	let manifest: {
		draft_count?: number;
		drafts?: {
			folder: string;
			last_modified_app_version?: string;
			files?: Record<string, { sha256: string; bytes: number }>;
		}[];
	};
	try {
		manifest = JSON.parse(
			readFileSync(join(snapshot, "manifest.json"), "utf8"),
		);
	} catch (error) {
		problems.push(`manifest.json is not readable JSON: ${String(error)}`);
		return fail();
	}
	const listed = manifest.drafts;
	if (!Array.isArray(listed) || listed.length === 0) {
		problems.push("manifest.json lists no drafts");
		return fail();
	}
	const draftsDir = join(snapshot, "drafts");
	const onDisk = existsSync(draftsDir)
		? readdirSync(draftsDir).filter((n) =>
				statSync(join(draftsDir, n)).isDirectory(),
			)
		: [];
	if (manifest.draft_count !== listed.length)
		problems.push(
			`manifest draft_count ${String(manifest.draft_count)} differs from its ${listed.length} listed drafts`,
		);
	if (listed.length < MIN_SNAPSHOT_DRAFTS)
		problems.push(
			`${listed.length} drafts, at least ${MIN_SNAPSHOT_DRAFTS} expected`,
		);
	const names = new Set(listed.map((d) => d.folder));
	for (const n of onDisk)
		if (!names.has(n))
			problems.push(`draft folder ${n} is not in the manifest`);
	let files = 0;
	let savedBy98 = 0;
	for (const d of listed) {
		const dir = join(draftsDir, d.folder);
		if (!onDisk.includes(d.folder)) {
			problems.push(`draft folder ${d.folder} listed but missing`);
			continue;
		}
		if (
			d.last_modified_app_version &&
			versionAtLeast(d.last_modified_app_version, MIN_SAVED_BY_VERSION)
		)
			savedBy98++;
		const expected = d.files ?? {};
		const actual = new Set(walkFiles(dir).map((f) => relative(dir, f)));
		for (const rel of actual)
			if (!(rel in expected))
				problems.push(`${d.folder}/${rel} is on disk but not in the manifest`);
		for (const [rel, want] of Object.entries(expected)) {
			files++;
			const file = join(dir, rel);
			if (!actual.has(rel)) {
				problems.push(`${d.folder}/${rel} is listed but missing`);
				continue;
			}
			const bytes = readFileSync(file);
			if (bytes.length !== want.bytes)
				problems.push(
					`${d.folder}/${rel} has ${bytes.length} bytes, manifest ${want.bytes}`,
				);
			else if (createHash("sha256").update(bytes).digest("hex") !== want.sha256)
				problems.push(`${d.folder}/${rel} differs from its manifest sha256`);
		}
	}
	if (savedBy98 === 0)
		problems.push(
			`no draft saved by CapCut ${MIN_SAVED_BY_VERSION} or newer in the snapshot`,
		);
	return {
		ok: problems.length === 0,
		problems:
			problems.length > 8
				? [...problems.slice(0, 8), `... +${problems.length - 8} more`]
				: problems,
		drafts: listed.length,
		files,
		savedBy98,
	};
}
