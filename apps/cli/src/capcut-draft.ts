// `capcut import` and `capcut write` (goal capcut-render row 5): a CapCut draft folder becomes a Fishcut project
// folder and back. Files only; no daemon. The project folder is what the daemon opens (`document.json`) plus
//   capcut-source/   a copy of the draft folder the project came from: the spelling donor the writer needs
//   media/           the draft's media files that exist on this Mac (copied, hashed)
// Media the draft names that is not on this Mac comes in as kind `capcut` (place and time only, drawn as nothing).
import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
	type CacheCheck,
	type DraftResources,
	inCapcutCache,
} from "@fishcut/core/capcut";
import {
	DraftImportError,
	DraftNamespaceUnknown,
	DraftWriteUnsupported,
	documentToDraft,
	draftToDocument,
	type MediaResolver,
} from "@fishcut/core/capcut/document";
import {
	CAPCUT_DRAFTS_FOLDER,
	DraftReadError,
	DraftWriteRefused,
	freshDraftIds,
	isProductionDraft,
	ProductionDraftExists,
	productionDraftPath,
	readDraftFolder,
	writeDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import { readImageSize } from "@fishcut/core/capcut/image-size";
import {
	contentProblem,
	head,
	locateMedia,
	rejectionOf,
	SNIFFED_EXTENSIONS,
	sniffedExtension,
	videoHasAlpha,
} from "@fishcut/core/capcut/media-check";
import { parseDocument, serializeDocument } from "@fishcut/core/document";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	classifyFile,
	effectBundleIn,
	thisMacCache,
} from "./capcut-resources.ts";
import { failure } from "./client.ts";

export const SOURCE_DIR = "capcut-source";
export const DOCUMENT_FILE = "document.json";

export { sha256FileSync as sha256File };

/**
 * Finds a draft's media and copies it into the project, only if it passes media-check.ts (a draft is untrusted: it
 * must not make import copy keys or documents). The content check runs on the copy, so a file swapped after the
 * path check cannot get in; a copy that fails is deleted. A file of this Mac's CapCut cache (`inCapcutCache`, the
 * rule that also marks its asset) is checked the same way and then linked under `media/capcut-cache/`, not copied:
 * Fishcut reads CapCut's file where it is and the project bundle leaves it out (#1484). It is linked only when its
 * real path is under the real path of a cache root too; a link in the cache that points elsewhere keeps the checked
 * copy (still marked, so the bundle still leaves it out).
 */
function mediaResolver(
	projectDir: string,
	cache: CacheCheck,
): {
	resolve: MediaResolver;
	copied: () => number;
} {
	const done = new Map<
		string,
		{
			rel: string;
			sha256: string;
			bytes: number;
			width?: number;
			height?: number;
			alpha?: boolean;
		}
	>();
	let copied = 0;
	let counter = 0;
	const realRoots = cache.cacheRoots.flatMap((r) => {
		try {
			return [realpathSync(r)];
		} catch {
			return [];
		}
	});
	return {
		copied: () => copied,
		resolve: (ref) => {
			const at = locateMedia(ref.path, ref.draftRoot);
			if (at.status === "missing") return undefined;
			if (at.status === "rejected") return { rejected: at.why };
			const key = `${ref.kind}\u0000${at.real}`;
			const known = done.get(key);
			if (known) return known;
			const dir = join(projectDir, "media");
			mkdirSync(dir, { recursive: true });
			const tmp = join(dir, `.incoming-${process.pid}-${counter++}`);
			try {
				copyFileSync(
					at.real,
					tmp,
					constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
				);
				const sniffed = (SNIFFED_EXTENSIONS as readonly string[]).includes(
					extname(at.real).toLowerCase(),
				);
				if (sniffed && ref.kind !== "photo")
					return { rejected: "a .image file is a picture only" };
				const problem = contentProblem(tmp, ref.kind);
				if (problem) return { rejected: problem };
				const sha256 = sha256FileSync(tmp);
				// a name that says nothing (.image) takes the extension of what the file holds
				const held = sniffed ? sniffedExtension(head(tmp, 16)) : undefined;
				const named = held
					? `${basename(at.real, extname(at.real))}${held}`
					: basename(at.real);
				const safe = named.replace(/[^A-Za-z0-9._-]/g, "_");
				const linked =
					inCapcutCache(ref.path, cache) &&
					realRoots.some((r) => at.real.startsWith(`${r}/`));
				const rel = `media/${linked ? "capcut-cache/" : ""}${sha256.slice(0, 16)}-${safe}`;
				const dest = join(projectDir, rel);
				if (linked) {
					// lstat: an existing link is never written through (it points into CapCut's folder)
					if (!lstatSync(dest, { throwIfNoEntry: false })) {
						mkdirSync(dirname(dest), { recursive: true });
						symlinkSync(at.real, dest);
					}
				} else if (!existsSync(dest)) {
					renameSync(tmp, dest);
					copied++;
				}
				// a photo's size is in its entry; a sticker's is in the file
				const size =
					ref.kind === "photo"
						? readImageSize(readFileSync(dest).subarray(0, 1 << 16))
						: undefined;
				const out = {
					rel,
					sha256,
					bytes: statSync(dest).size,
					...(size ?? {}),
					...(ref.kind === "video" && videoHasAlpha(dest)
						? { alpha: true }
						: {}),
				};
				done.set(key, out);
				return out;
			} finally {
				rmSync(tmp, { force: true });
			}
		},
	};
}

export interface ImportSummary {
	readonly project: string;
	readonly name: string;
	readonly segments: number;
	readonly byKind: { readonly [kind: string]: number };
	readonly mediaPresent: number;
	readonly mediaMissing: number;
	/** Media files the draft names that were refused (see media-check.ts). */
	readonly mediaRejected: number;
	readonly skipped: { readonly id: string; readonly reason: string }[];
	/**
	 * Everything the import does not draw as the draft has it, with the reason: 조각 that came in as kind `capcut`
	 * (a core refusal, a missing or refused file, a sticker with no image file), values of a drawn 조각 the render does
	 * not follow (an animation with no preset, a cut volume), and what a text draws differently (a font that is not on
	 * this Mac).
	 */
	readonly notDrawn: { readonly id: string; readonly what: string }[];
	/** Overlapping 조각 pairs whose CapCut draw order one track order cannot keep. */
	readonly layerConflicts: number;
	readonly mediaCopied: number;
	readonly resources?: DraftResources;
}

function isEmptyDir(dir: string): boolean {
	return (
		!existsSync(dir) ||
		(statSync(dir).isDirectory() && readdirSync(dir).length === 0)
	);
}

export function importDraft(
	draftDir: string,
	outDir: string,
	/** Each render gets an independent project id, even when the same draft is open elsewhere. */
	forRender = false,
	/**
	 * `freshId`: a new document id and new CapCut draft ids in `capcut-source/` (a project made from a shared draft
	 * shape, `reference remake`), so every draft written from it is its own draft; `name`: the document's name
	 * instead of the draft's.
	 */
	options: { readonly freshId?: boolean; readonly name?: string } = {},
): ImportSummary {
	const project = resolve(outDir);
	if (!isEmptyDir(project))
		throw failure("usage", `--out must be a new or empty folder: ${project}`, {
			next: ["capcut", "import", draftDir, "--out", `${project}-2`],
		});
	let draft: ReturnType<typeof readDraftFolder>;
	try {
		draft = readDraftFolder(resolve(draftDir));
	} catch (e) {
		if (e instanceof DraftReadError)
			throw failure("not_found", e.message, { next: ["--help"] });
		throw e;
	}
	mkdirSync(project, { recursive: true });
	const cache = thisMacCache();
	const media = mediaResolver(project, cache);
	const fonts = capcutFonts();
	let result: ReturnType<typeof draftToDocument>;
	try {
		result = draftToDocument(draft, {
			media: media.resolve,
			cache,
			fonts: fonts.lookup,
		});
	} catch (e) {
		if (e instanceof DraftImportError)
			throw failure("bad_request", e.message, { next: ["--help"] });
		throw e;
	}
	fonts.copyInto(project);
	const source = join(project, SOURCE_DIR);
	writeDraftFolder(draft, source);
	const freshIds = options.freshId ? freshDraftIds(source) : undefined;
	// the document keeps the timeline's id (`capcut.id`) for the writer: it moves with the donor's
	const timelineId = result.doc.capcut?.id;
	const newTimeline =
		typeof timelineId === "string" ? freshIds?.get(timelineId) : undefined;
	const capcut =
		result.doc.capcut && newTimeline
			? { capcut: { ...result.doc.capcut, id: newTimeline } }
			: {};
	writeFileSync(
		join(project, DOCUMENT_FILE),
		serializeDocument({
			...result.doc,
			...capcut,
			...(forRender || options.freshId ? { id: randomUUID() } : {}),
			...(options.name ? { name: options.name } : {}),
		}),
		"utf8",
	);
	return {
		project,
		name: result.doc.name,
		segments: result.report.segments,
		byKind: result.report.byKind,
		mediaPresent: result.report.mediaPresent,
		mediaMissing: result.report.mediaMissing,
		mediaRejected: result.report.mediaRejected,
		skipped: result.report.capcutKind.filter((k) =>
			k.reason.startsWith("not-supported: media rejected"),
		),
		notDrawn: [
			...result.report.capcutKind.map((k) => ({ id: k.id, what: k.reason })),
			...result.report.undrawn,
			...(result.report.textNotes ?? []).map((t) => ({
				id: t.id,
				what: t.note,
			})),
		],
		layerConflicts: result.report.layerConflicts,
		mediaCopied: media.copied(),
		...(forRender
			? {
					resources: classifyFile(join(source, draft.timelinePath), {
						draftRoot: source,
						rejected: rejectionOf,
					}),
				}
			: {}),
	};
}

export interface WriteSummary {
	readonly draft: string;
	readonly name: string;
	readonly files: number;
	readonly bytes: number;
}

export function writeDraft(
	projectDir: string,
	outDir: string,
	name?: string,
): WriteSummary {
	const project = resolve(projectDir);
	const docFile = join(project, DOCUMENT_FILE);
	if (!existsSync(docFile))
		throw failure("not_found", `no ${DOCUMENT_FILE} in ${project}`, {
			next: ["--help"],
		});
	if (!existsSync(join(project, SOURCE_DIR, "draft_info.json")))
		throw failure(
			"bad_request",
			`${project} was not imported from a CapCut draft (no ${SOURCE_DIR}/); run capcut import first`,
			{ next: ["capcut", "import", "<draft folder>", "--out", project] },
		);
	const parsed = parseDocument(readFileSync(docFile, "utf8"), {
		kinds: createDefaultKinds(),
	});
	if (!parsed.ok)
		throw failure(
			"bad_request",
			`${DOCUMENT_FILE} is invalid: ${parsed.errors[0]?.path} ${parsed.errors[0]?.message}`,
			{
				next: ["--help"],
			},
		);
	const source = readDraftFolder(join(project, SOURCE_DIR), {
		allowUnknownVersion: true,
	});
	const destination = resolve(outDir);
	const topic = name ?? parsed.doc.name;
	const autoName = basename(destination) === CAPCUT_DRAFTS_FOLDER;
	const now = new Date();
	try {
		for (;;) {
			const target = autoName
				? productionDraftPath(destination, topic, now)
				: destination;
			const doc = {
				...parsed.doc,
				name: isProductionDraft(target) ? basename(target) : topic,
			};
			const draft = documentToDraft(doc, source, {
				fonts: capcutFonts().lookup,
				effectBundle: effectBundleIn(),
				cache: thisMacCache(),
			});
			try {
				const r = writeDraftFolder(draft, target, { relocateMeta: true });
				return {
					draft: r.target,
					name: doc.name,
					files: r.files,
					bytes: r.bytes,
				};
			} catch (e) {
				if (autoName && e instanceof ProductionDraftExists) continue;
				throw e;
			}
		}
	} catch (e) {
		if (e instanceof DraftWriteUnsupported)
			throw failure("bad_request", e.message, { next: ["--help"] });
		if (e instanceof DraftNamespaceUnknown)
			throw failure("conflict", e.message, { next: ["--help"] });
		if (e instanceof DraftWriteRefused)
			throw failure("conflict", e.message, { next: ["--help"] });
		throw e;
	}
}
