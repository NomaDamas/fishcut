// Put a finished file into the project's import folder (`media/imported`): hashed, named by its base name, and kept
// once when the same bytes are already there (the same name with other bytes keeps both, the hash in the second
// name). Shared by the upload route (edit-routes.ts) and the downloaded reference (reference-work.ts), so a file
// lands the same way whoever brought it. The file to place must already sit in that folder (a same-folder link publishes atomically
// without replacing existing bytes).
// The steps before that, for a file that comes as the bytes of a request, are here too (`phoneUploadName`, `receiveUpload`,
// `readUpload`, `uploadedAsset`): a phone's file is checked the same way whether it goes into a project or waits for one
// (prompt-files.ts).
import {
	closeSync,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	rmSync,
	writeSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { REFERENCE_KIND } from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	type DesktopMediaKind,
	desktopMediaKind,
	MEDIA_IMPORT_FOLDER,
} from "@fishcut/core/protocol/media-import";
import { isManagedProject } from "@fishcut/core/protocol/project-folder";
import { cannotHardLink, shareAssetFile } from "@fishcut/core/workspace-assets";
import { apiError, badParams, badRequest } from "./errors.ts";
import {
	type CachedMedia,
	ffprobe,
	fileGuard,
	guardHolds,
	type HashedFile,
	hashFile,
	MediaCache,
	type MediaMetadata,
} from "./media-cache.ts";
import type { WorkerContext } from "./worker.ts";

/** Imported files land here, inside the project folder (locator root `project`). */
export const IMPORT_DIR = MEDIA_IMPORT_FOLDER;

/** A file name safe inside the project: base name only, odd characters to `_`. */
export function importName(raw: string): string {
	const base = basename(raw.replaceAll("\\", "/")).normalize("NFC");
	const clean = base
		.replace(/[^\p{L}\p{N}._-]+/gu, "_")
		.replace(/^[._]+/, "")
		.slice(0, 120);
	return clean || "media";
}

/** Which kind a file becomes: its extension first, the probe second; both must agree with what it holds. */
export function importKind(name: string, m: MediaMetadata): DesktopMediaKind {
	const hint = desktopMediaKind(name);
	const timed = (m.duration_us ?? 0) > 0;
	// HEIF and AVIF share MOV's demuxer. A timed movie renamed as a still must not pass as a picture.
	const imageContainer =
		/^(?:png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|tiff_pipe|gif|apng)$/.test(
			m.container,
		) ||
		(m.container === "image2" &&
			/^(?:png|mjpeg|webp|bmp|tiff|gif)$/.test(m.video_codec ?? "")) ||
		(m.container.split(",").includes("mov") &&
			!timed &&
			!m.has_audio &&
			(m.video_codec === "hevc" || m.video_codec === "av1"));
	if (
		(hint === "image" || hint === undefined) &&
		imageContainer &&
		m.has_video &&
		m.width
	)
		return "image";
	if (hint !== "image" && hint !== "audio" && m.has_video && m.width && timed)
		return "video";
	if (
		hint !== "image" &&
		(hint === "audio" || !m.has_video) &&
		m.has_audio &&
		timed
	)
		return "audio";
	throw apiError(
		415,
		"unsupported_media",
		`${name} is not a video, image or audio file the editor can use (container ${m.container || "unknown"})`,
	);
}

/** The names a phone's photo or video may have; what its bytes are is read afterwards (`readUpload`). */
const PHONE_VISUAL_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif",
	".mp4",
	".mov",
	".m4v",
	".webm",
	".mkv",
]);
/** The containers they may turn out to be. */
const PHONE_VISUAL_CONTAINERS: {
	readonly [kind in DesktopMediaKind]?: readonly string[];
} = {
	image: ["png_pipe", "jpeg_pipe", "image2", "webp_pipe", "gif"],
	video: ["mov", "mp4", "matroska", "webm"],
};
const unsupportedVisual = () =>
	apiError(415, "unsupported_media", "Choose a supported image or video file.");

/**
 * The file name a phone gives its photo or video, or a refusal: the request is bytes, its address holds these `fields` and
 * nothing else, and `name` is one plain file name with an extension of a picture or a video.
 */
export function phoneUploadName(
	req: Request,
	fields: readonly string[] = ["name"],
): string {
	const query = new URL(req.url).searchParams;
	const name = query.get("name") ?? "";
	if (
		[...query.keys()].join(",") !== fields.join(",") ||
		!name ||
		/[/\\\p{Cc}]/u.test(name) ||
		req.headers.get("content-type")?.split(";")[0] !==
			"application/octet-stream"
	)
		throw badParams("Upload file bytes with a single file name.");
	if (!PHONE_VISUAL_EXTENSIONS.has(extname(name).toLowerCase()))
		throw unsupportedVisual();
	return name;
}

/** Writes the bytes of a request into the caller's own temp file. `stillAllowed` is asked again for every piece of them. */
export async function receiveUpload(
	body: ReadableStream<Uint8Array> | null,
	tmp: string,
	stillAllowed?: () => void,
): Promise<HashedFile> {
	const fd = openSync(tmp, "w", 0o644);
	let bytes = 0;
	try {
		if (body)
			for await (const chunk of body) {
				stillAllowed?.();
				writeSync(fd, chunk);
				bytes += chunk.byteLength;
			}
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	if (bytes === 0) throw badRequest("the file is empty");
	return hashFile(tmp);
}

/**
 * What an uploaded file is. `stillAllowed` marks a phone's file: it must be a picture or a video in a container the editor
 * takes, and the probe's own words about it stay here.
 */
export async function readUpload(
	file: string,
	name: string,
	hashed: HashedFile,
	dataDir: string,
	stillAllowed?: () => void,
): Promise<{ media: CachedMedia; kind: DesktopMediaKind }> {
	const guarded = stillAllowed !== undefined;
	const cache = new MediaCache(
		join(dataDir, "cache", "media"),
		guarded ? (path) => ffprobe(path, true) : undefined,
	);
	let media: CachedMedia;
	try {
		media = await cache.get(file, undefined, hashed);
	} catch (error) {
		throw apiError(
			415,
			"unsupported_media",
			guarded
				? "This image or video file could not be read."
				: `${name} could not be read: ${(error as Error).message}`,
		);
	}
	const kind = importKind(name, media.metadata);
	if (guarded) {
		stillAllowed?.();
		const containers = media.metadata.container?.split(",") ?? [];
		if (!containers.some((c) => PHONE_VISUAL_CONTAINERS[kind]?.includes(c)))
			throw unsupportedVisual();
	}
	return { media, kind };
}

/** The asset an uploaded file becomes, at its place in the project; ready for `asset.add`. */
export function uploadedAsset(
	name: string,
	kind: DesktopMediaKind,
	rel: string,
	{
		sha256,
		bytes,
		metadata: m,
	}: Pick<CachedMedia, "sha256" | "bytes" | "metadata">,
) {
	const props: { [key: string]: Json } = {
		...(kind !== "image" && m.duration_us !== undefined
			? { duration_us: m.duration_us }
			: {}),
		...(kind !== "audio" && m.width !== undefined
			? { width: m.width, height: m.height ?? m.width }
			: {}),
		...(kind === "video" ? { has_audio: m.has_audio } : {}),
		...(kind !== "audio" && m.has_alpha ? { has_alpha: true } : {}),
	};
	return {
		kind,
		name,
		source: { root: "project", path: rel, sha256, bytes },
		props,
	};
}

/** The paths selected by the daemon, including a separately configured projects folder. */
export interface AssetWorkspace {
	readonly workspaceRoot: string;
	readonly projectsRoot?: string;
}

function workspaceForProject(
	project: string,
	workspace?: AssetWorkspace,
): string | undefined {
	if (!workspace) return undefined;
	const projects =
		workspace.projectsRoot ?? join(workspace.workspaceRoot, "projects");
	return isManagedProject(project, projects)
		? workspace.workspaceRoot
		: undefined;
}

export interface PlacedFile {
	/** True only when this call reserved the destination, not when reusing existing bytes. */
	readonly created: boolean;
	/** Path relative to the project folder (portable). */
	readonly rel: string;
	readonly file: string;
	/** Hash of the file that stays, with its guard. */
	readonly hashed: HashedFile;
}

/** A worker result ready for a daemon job to reference from the project document. */
export interface ImportedMedia
	extends Pick<CachedMedia, "sha256" | "bytes" | "metadata"> {
	readonly name: string;
	readonly path: string;
}

/** Reserve the import folder at job setup. Publish and probe each completed output on its own filesystem. */
export function prepareMediaImport(
	projectDir: string,
	ctx: Pick<WorkerContext, "assetWorkspace" | "dataDir">,
) {
	const dir = join(projectDir, IMPORT_DIR);
	mkdirSync(dir, { recursive: true });
	return async (raw: string, name: string): Promise<ImportedMedia> => {
		const tmp = join(dir, `.import.${process.pid}.${crypto.randomUUID()}.tmp`);
		let placed: PlacedFile;
		try {
			await Bun.write(tmp, Bun.file(raw));
			placed = await placeImported(
				projectDir,
				name,
				tmp,
				undefined,
				ctx.assetWorkspace,
			);
		} catch (error) {
			rmSync(tmp, { force: true });
			throw error;
		}
		const { sha256, bytes, metadata } = await new MediaCache(
			join(ctx.dataDir, "cache", "media"),
		).get(placed.file, undefined, placed.hashed);
		return { name, path: placed.rel, sha256, bytes, metadata };
	};
}

/** Place the file `raw`, already probed as `metadata`, as `file`; the caller removes `raw`. */
export async function placeCopy(
	raw: string,
	file: string,
	metadata: MediaMetadata,
	projectDir: string,
	ctx: Pick<WorkerContext, "assetWorkspace" | "signal">,
) {
	const importDir = join(projectDir, IMPORT_DIR);
	mkdirSync(importDir, { recursive: true });
	const tmp = join(
		importDir,
		`.import.${process.pid}.${crypto.randomUUID()}.tmp`,
	);
	try {
		// same disk as the import folder, so the rename is atomic
		await Bun.write(tmp, Bun.file(raw));
		ctx.signal.throwIfAborted();
		const placed = await placeImported(
			projectDir,
			file,
			tmp,
			undefined,
			ctx.assetWorkspace,
		);
		return {
			name: file,
			path: placed.rel,
			sha256: placed.hashed.sha256,
			bytes: placed.hashed.bytes,
			metadata,
			created: placed.created,
			guard: placed.hashed.guard,
		};
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** Fallback for filesystems without hard links: reserve exclusively, copy completely, then return.
 * No asset references this path before return. Failed copies remove only the inode this call reserved.
 */
export function publishImported(
	tmp: string,
	file: string,
	hashed: HashedFile,
	io: {
		link: typeof linkSync;
		write: (
			fd: number,
			bytes: Uint8Array,
			offset: number,
			length: number,
		) => number;
	} = {
		link: linkSync,
		write: writeSync,
	},
): void {
	if (!guardHolds(tmp, hashed.guard))
		throw badRequest("the imported file changed after validation");
	try {
		io.link(tmp, file);
		return;
	} catch (error) {
		if (!cannotHardLink(error)) throw error;
	}
	const source = openSync(tmp, "r");
	let target: number | undefined;
	let owned: ReturnType<typeof fstatSync> | undefined;
	try {
		target = openSync(file, "wx", 0o644);
		owned = fstatSync(target);
		const buffer = Buffer.alloc(1024 * 1024);
		for (;;) {
			const bytes = readSync(source, buffer, 0, buffer.length, null);
			if (bytes === 0) break;
			let offset = 0;
			while (offset < bytes) {
				const written = io.write(target, buffer, offset, bytes - offset);
				if (written <= 0) throw new Error("import copy made no progress");
				offset += written;
			}
		}
		fsyncSync(target);
		if (!guardHolds(tmp, hashed.guard))
			throw badRequest("the imported file changed during copy");
		const current = lstatSync(file, { throwIfNoEntry: false });
		if (!current || current.dev !== owned.dev || current.ino !== owned.ino)
			throw apiError(
				409,
				"bad_request",
				"the import destination changed during copy",
			);
	} catch (error) {
		const current = lstatSync(file, { throwIfNoEntry: false });
		if (owned && current?.dev === owned.dev && current.ino === owned.ino)
			rmSync(file);
		throw error;
	} finally {
		if (target !== undefined) closeSync(target);
		closeSync(source);
	}
}

/** Share a completed bundle or language-version file only when it belongs to this daemon's workspace. */
export async function shareWorkspaceFile(
	projectDir: string,
	file: string,
	workspace?: AssetWorkspace,
	digest?: string,
): Promise<void> {
	const root = workspaceForProject(projectDir, workspace);
	if (root) await shareAssetFile(file, root, digest);
}

/** Place `tmp` (inside the import folder) to `media/imported/<name>`, or drop it when the same bytes are there. */
export async function placeImported(
	projectDir: string,
	name: string,
	tmp: string,
	validated?: HashedFile,
	workspace?: AssetWorkspace,
): Promise<PlacedFile> {
	// Uploads validate before placement. Do not promote changed bytes with stale metadata.
	if (validated && !guardHolds(tmp, validated.guard))
		throw badRequest("the imported file changed after validation");

	const hashed = validated ?? (await hashFile(tmp));
	const { sha256 } = hashed;
	const root = workspaceForProject(projectDir, workspace);
	let prepared: HashedFile | undefined;
	const ext = extname(name);
	const stem = name.slice(0, name.length - ext.length);
	let collision = 0;
	for (let attempts = 0; attempts < 256; attempts++) {
		const candidate =
			collision === 0
				? name
				: `${stem}-${sha256.slice(0, 8)}${collision === 1 ? "" : `-${collision}`}${ext}`;
		const rel = `${IMPORT_DIR}/${candidate}`;
		if (!isPortablePath(rel)) throw badRequest(`${rel} is not a portable path`);
		const file = join(projectDir, rel);
		const existing = lstatSync(file, { throwIfNoEntry: false });
		if (existing) {
			// A directory or symlink is user-owned too; never follow or replace it.
			if (!existing.isFile()) {
				collision++;
				continue;
			}
			const known = await hashFile(file);
			if (known.sha256 === sha256 && guardHolds(file, known.guard)) {
				if (root) await shareAssetFile(file, root, sha256);
				rmSync(tmp, { force: true });
				return {
					rel,
					file,
					hashed: root ? { ...known, guard: fileGuard(file) } : known,
					created: false,
				};
			}
			collision++;
			continue;
		}
		if (root && !prepared) {
			if (!guardHolds(tmp, hashed.guard))
				throw badRequest("the imported file changed after validation");
			await shareAssetFile(tmp, root, sha256);
			prepared = { ...hashed, guard: fileGuard(tmp) };
		}
		try {
			publishImported(tmp, file, prepared ?? hashed);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
		rmSync(tmp, { force: true });
		return {
			rel,
			file,
			hashed: { ...hashed, guard: fileGuard(file) },
			created: true,
		};
	}
	throw apiError(
		409,
		"bad_request",
		"could not reserve an import filename after 256 attempts",
	);
}

/** A reference asset ready for `asset.add` (never placed on a track): the file's locator and what the probe saw. */
export function referenceAsset(
	name: string,
	rel: string,
	media: CachedMedia,
	extra: { readonly [field: string]: Json } = {},
): { [key: string]: Json } {
	const m = media.metadata;
	return {
		kind: REFERENCE_KIND,
		name,
		source: {
			root: "project",
			path: rel,
			sha256: media.sha256,
			bytes: media.bytes,
		},
		props: {
			duration_us: m.duration_us ?? 1,
			width: m.width ?? 1,
			height: m.height ?? m.width ?? 1,
			has_audio: m.has_audio,
			...extra,
		},
	};
}
