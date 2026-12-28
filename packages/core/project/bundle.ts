// Project bundle (glossary 프로젝트 묶음, #673): one file that moves a project to another machine or data folder.
// This file is the pure half: which assets go in and which stay out (bundle-rules.json), the manifest the bundle
// carries, and the check of a manifest read back. Reading and writing files is the daemon's (apps/server/src/
// bundle.ts). A bundle is an uncompressed tar:
//   manifest.json      BundleManifest (below)
//   document.json      the document as the daemon saved it (serializeDocument), so the hash is the same after import
//   files/<sha256>     each bundled asset file once, by content
import {
	AUDIO_EXTENSIONS,
	IMAGE_EXTENSIONS,
	SNIFFED_EXTENSIONS,
	VIDEO_EXTENSIONS,
} from "../capcut/media-extensions.ts";
import {
	type Asset,
	REFERENCE_KIND,
	referenceAssets,
	STEMS,
	type VideoDocument,
} from "../document/index.ts";
import { isPortablePath } from "../kernel/index.ts";
import {
	type DesktopMediaKind,
	desktopMediaKind,
	MEDIA_IMPORT_FOLDER,
} from "../protocol/media-import.ts";
import rules from "./bundle-rules.json" with { type: "json" };
import { foldName, orderName, ownedName } from "./guarded-names.ts";

export const BUNDLE_RULES = rules;
export const BUNDLE_SCHEMA = rules.schema;
export const BUNDLE_VERSION = rules.version;
/** File name ending of a bundle. */
export const BUNDLE_EXTENSION = rules.extension;
export const BUNDLE_MANIFEST = "manifest.json";
export const BUNDLE_DOCUMENT = "document.json";
/** Folder of the asset files inside the tar. */
export const BUNDLE_FILES = "files";

/** Why an asset file is not in the bundle: an exclude rule id, or `missing` (the file was not there at export). */
export type LeftOutReason = string;

/** One asset file in the bundle. */
export interface BundleFile {
	readonly sha256: string;
	readonly bytes: number;
	/** Every asset that points at these bytes, with its path in the project. */
	readonly assets: readonly { readonly id: string; readonly path: string }[];
}

/** An asset whose file is not in the bundle, and why. Import reports these by sha256 and never swaps them. */
export interface LeftOutAsset {
	readonly asset_id: string;
	readonly name?: string;
	readonly root: string;
	readonly path: string;
	readonly sha256: string;
	readonly bytes?: number;
	readonly reason: LeftOutReason;
	/** The shared-library sound id, for `library-audio`: import looks for it in this machine's library. */
	readonly library_id?: string;
}

/** A separated stem has no recorded digest when its bytes are unavailable. */
export type BundleOmission = Omit<LeftOutAsset, "sha256"> & {
	readonly sha256?: string;
};

export function referenceStemFiles(
	doc: VideoDocument,
): { id: string; path: string }[] {
	// Older documents may contain only one of the two optional path fields.
	return referenceAssets(doc).flatMap((a) =>
		STEMS.flatMap((stem) => {
			const path = a.props[`${stem}_path`];
			return typeof path === "string" ? [{ id: a.id, path }] : [];
		}),
	);
}

export interface BundleManifest {
	readonly schema: typeof BUNDLE_SCHEMA;
	readonly version: number;
	readonly document_id: string;
	readonly document_version: number;
	readonly name: string;
	/** hashDocument of the bundled document. */
	readonly document_hash: string;
	readonly files: readonly BundleFile[];
	readonly left_out: readonly LeftOutAsset[];
	/**
	 * The marker of a 분석 프로젝트 (#2541), which the document does not hold. The importer reads it as untrusted. A
	 * build without it ignores the key, so the bundle version stays.
	 */
	readonly analysis?: {
		readonly url: string;
		readonly video_id: string;
		readonly skill: string | null;
	};
}

/** What to bundle, before the daemon looks at the disk. `files` have no byte count yet when the locator has none. */
export interface BundlePlan {
	readonly stems: ReturnType<typeof referenceStemFiles>;
	readonly files: readonly {
		readonly sha256: string;
		readonly bytes?: number;
		readonly assets: readonly { readonly id: string; readonly path: string }[];
	}[];
	readonly left_out: readonly LeftOutAsset[];
}

type Rule = (typeof rules.exclude)[number] & {
	readonly asset_name?: string;
	readonly root_not?: string;
	/** Matches an asset whose `provenance.provider` is this (`capcut-cache`, #1484). */
	readonly provenance_provider?: string;
	/** What the import's `missing` answer says about such a file. */
	readonly relink_hint?: string;
};

const EXCLUDE: readonly Rule[] = rules.exclude;

/** The exclude rule with this id, if any (the import reads its `relink_hint`). */
export function excludeRule(id: string): Rule | undefined {
	return EXCLUDE.find((r) => r.id === id);
}

/** The exclude rule that keeps this asset's file out, if any. Only rules with a matcher apply to assets. */
export function excludedBy(asset: Asset): Rule | undefined {
	const source = asset.source;
	if (!source) return undefined;
	return EXCLUDE.find(
		(rule) =>
			(rule.root_not !== undefined && source.root !== rule.root_not) ||
			(rule.provenance_provider !== undefined &&
				asset.provenance?.provider === rule.provenance_provider) ||
			(rule.asset_name !== undefined &&
				new RegExp(rule.asset_name).test(asset.name ?? "")),
	);
}

/** The assets with a file, split into what goes in (by sha256, once) and what stays out (with the rule id). */
export function planBundle(doc: VideoDocument): BundlePlan {
	const files = new Map<
		string,
		{ sha256: string; bytes?: number; assets: { id: string; path: string }[] }
	>();
	const left: LeftOutAsset[] = [];
	const sources = doc.assets.flatMap((asset) =>
		asset.source
			? [{ asset, source: asset.source, rule: excludedBy(asset) }]
			: [],
	);
	const excludedPaths = new Map<string, { rule: Rule; owner: Asset }>();
	for (const { asset, source, rule } of sources)
		if (rule && source.root === "project")
			excludedPaths.set(source.path, { rule, owner: asset });

	for (const { asset, source, rule } of sources) {
		const exclusion = rule
			? { rule, owner: asset }
			: source.root === "project"
				? excludedPaths.get(source.path)
				: undefined;
		if (exclusion) {
			left.push({
				asset_id: asset.id,
				...(asset.name !== undefined ? { name: asset.name } : {}),
				root: source.root,
				path: source.path,
				sha256: source.sha256,
				...(source.bytes !== undefined ? { bytes: source.bytes } : {}),
				reason: exclusion.rule.id,
				...(exclusion.rule.relink === "library"
					? { library_id: (exclusion.owner.name ?? "").split("-")[0] }
					: {}),
			});
			continue;
		}
		const file = files.get(source.sha256) ?? {
			sha256: source.sha256,
			...(source.bytes !== undefined ? { bytes: source.bytes } : {}),
			assets: [],
		};
		file.assets.push({ id: asset.id, path: source.path });
		files.set(source.sha256, file);
	}
	return {
		files: [...files.values()],
		left_out: left,
		stems: referenceStemFiles(doc).filter(
			(stem) => !excludedPaths.has(stem.path),
		),
	};
}

export class BundleError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

const isSha256 = (value: unknown): value is string =>
	typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

/** A parsed manifest.json, checked enough that the importer can trust its shape. Throws BundleError. */
export function readManifest(value: unknown): BundleManifest {
	const bad = (message: string): never => {
		throw new BundleError("bundle_invalid", `manifest.json: ${message}`);
	};
	if (typeof value !== "object" || value === null || Array.isArray(value))
		bad("not an object");
	const m = value as { [key: string]: unknown };
	if (m.schema !== BUNDLE_SCHEMA)
		bad(`schema must be ${BUNDLE_SCHEMA}, got ${String(m.schema)}`);
	if (m.version !== BUNDLE_VERSION)
		throw new BundleError(
			"bundle_version",
			`bundle version ${String(m.version)} is not ${BUNDLE_VERSION}; update Fishcut`,
		);
	if (!isSha256(m.document_hash)) bad("document_hash must be a sha256 hex");
	if (typeof m.document_id !== "string") bad("document_id must be a string");
	if (!Array.isArray(m.files)) bad("files must be a list");
	if (!Array.isArray(m.left_out)) bad("left_out must be a list");
	for (const f of m.files as unknown[]) {
		const file = f as { [key: string]: unknown };
		if (!isSha256(file.sha256)) bad("a file has no sha256");
		if (!Array.isArray(file.assets)) bad(`file ${file.sha256} has no assets`);
	}
	for (const l of m.left_out as unknown[]) {
		const left = l as { [key: string]: unknown };
		if (typeof left.sha256 !== "string" || typeof left.asset_id !== "string")
			bad("a left_out entry needs asset_id and sha256");
	}
	return m as unknown as BundleManifest;
}

/** What a file's name says it holds: the names the desktop imports, and those only a CapCut draft brings. */
function mediaNamed(path: string): DesktopMediaKind | undefined {
	const suffix = path.slice(path.lastIndexOf(".")).toLowerCase();
	const has = (list: readonly string[]) => list.includes(suffix);
	if (has(VIDEO_EXTENSIONS)) return "video";
	if (has(AUDIO_EXTENSIONS)) return "audio";
	if (has(IMAGE_EXTENSIONS) || has(SNIFFED_EXTENSIONS)) return "image";
	return desktopMediaKind(path);
}

/**
 * Whether the name fits what an asset of this kind holds. A sound may come in a video file (a sound alone, or one a
 * CapCut draft takes from a video). A CapCut draft's video may point at a picture: the draft import takes a GIF or a
 * still that ffprobe finds a stream in, but a `.image` only as a picture. No other kind has a file.
 */
function holds(kind: string, path: string): boolean {
	const media = mediaNamed(path);
	if (kind === "audio") return media === "audio" || media === "video";
	if (kind === "video") {
		const name = path.toLowerCase();
		return (
			media === "video" ||
			(media === "image" && !SNIFFED_EXTENSIONS.some((s) => name.endsWith(s)))
		);
	}
	if (kind === REFERENCE_KIND) return media === "video";
	return kind === "image" && media === "image";
}

/**
 * A name with no extension right where imports land: the importer takes a file by what it holds and keeps its name.
 * Spelled as an import spells it, not folded: this lets a file in.
 */
function bareImport(path: string): boolean {
	const at = path.lastIndexOf("/");
	return (
		path.slice(0, at) === MEDIA_IMPORT_FOLDER && !path.slice(at).includes(".")
	);
}

/**
 * Refuses, with BundleError, a manifest naming a path the document's asset does not have, or one in the project that is
 * not portable, has a part starting with a dot, or is a name of guarded-names.ts (#2628). An import writes files only
 * at paths of these two lists, and each one it writes must be named as media its asset can hold, or be a bare import
 * (#2651): a program reads notes, scripts, pages and settings by their names, so none of those can come in as an asset.
 */
export function checkBundlePaths(
	manifest: BundleManifest,
	doc: VideoDocument,
): void {
	const bad = (message: string): never => {
		throw new BundleError("bundle_invalid", `manifest.json: ${message}`);
	};
	const key = (id: string, root: string, path: string) =>
		JSON.stringify([id, root, path]);
	// From the document, not from `planBundle`: the exclude rules of today would refuse what an older export packed.
	// The value is the kind of what is there; a separated stem is a sound of its reference.
	const pointed = new Map<string, string>([
		...doc.assets.flatMap(({ id, kind, source }) =>
			source
				? [[key(id, source.root, source.path), kind] as [string, string]]
				: [],
		),
		...referenceStemFiles(doc).map(
			(s) => [key(s.id, "project", s.path), "audio"] as [string, string],
		),
	]);
	const check = (
		id: unknown,
		root: unknown,
		path: unknown,
		written: boolean,
	) => {
		if (
			typeof id !== "string" ||
			typeof root !== "string" ||
			typeof path !== "string"
		)
			return bad("an asset entry needs an id, a root and a path");
		const kind = pointed.get(key(id, root, path));
		if (kind === undefined)
			return bad(`asset ${id} has no file at ${path} in ${BUNDLE_DOCUMENT}`);
		if (root !== "project") return;
		if (!isPortablePath(path))
			bad(`${path} is not a portable path inside the project`);
		const parts = path.split("/");
		// a hidden name is where other programs look for settings and orders, and no import makes one
		if (
			parts.some((part) => foldName(part).startsWith(".")) ||
			ownedName(parts) ||
			orderName(parts)
		)
			bad(
				`${path} is a hidden name or one kept for Fishcut, agent instructions or Git`,
			);
		if (written && !bareImport(path) && !holds(kind, path))
			bad(`${path} is not a media file that a ${kind} asset can hold`);
	};
	for (const file of manifest.files)
		for (const asset of file.assets)
			check(asset?.id, "project", asset?.path, true);
	// of the files left out, the import writes only a library sound it finds on this machine
	for (const left of manifest.left_out)
		check(left.asset_id, left.root, left.path, left.library_id !== undefined);
}

/** The tar path of a bundled file. */
export const bundleFilePath = (sha256: string): string =>
	`${BUNDLE_FILES}/${sha256}`;
