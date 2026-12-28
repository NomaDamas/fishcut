// One picture or video file a worker fetched (사진과 영상 검색), into the project's import folder the way an upload
// lands (import-file.ts `importKind` and `placeImported`): named by its content type, probed (a picture
// with a size, or a video with a size and a length), then hashed and placed without overwriting. The probe must agree
// with what the search said the item is, so a picture never lands as a video or the other way round.
import { join } from "node:path";
import type { DesktopMediaKind } from "@fishcut/core/protocol/media-import";
import type { GeneratedAudio } from "./audio-generation-jobs.ts";
import { importKind, importName, placeCopy } from "./import-file.ts";
import { MediaCache } from "./media-cache.ts";
import type { WorkerContext } from "./worker.ts";

/** File extensions by the content type a media host sends. */
const TYPES: { readonly [type: string]: string } = {
	"image/jpeg": ".jpg",
	"image/png": ".png",
	"image/webp": ".webp",
	"image/gif": ".gif",
	"video/mp4": ".mp4",
	"video/webm": ".webm",
	"video/quicktime": ".mov",
};
/** The same extensions by the file type a source names, for a host that sends a generic type. */
const NAMED: { readonly [ext: string]: string } = {
	jpg: ".jpg",
	jpeg: ".jpg",
	png: ".png",
	webp: ".webp",
	gif: ".gif",
	mp4: ".mp4",
	webm: ".webm",
	mov: ".mov",
};

/** A fetched picture or video placed in the project, with what it became. */
export interface FetchedVisualFile
	extends Omit<GeneratedAudio, "generation_params"> {
	readonly kind: Extract<DesktopMediaKind, "image" | "video">;
}

/** Place `raw` as `<name>-<suffix><ext>`; the caller removes `raw`. */
export async function importVisualFile(
	raw: string,
	want: "image" | "video",
	type: string,
	fileType: string | null,
	name: string,
	suffix: string,
	projectDir: string,
	ctx: Pick<WorkerContext, "dataDir" | "assetWorkspace" | "signal">,
): Promise<FetchedVisualFile> {
	const ext =
		(Object.hasOwn(TYPES, type) ? TYPES[type] : undefined) ??
		(fileType && Object.hasOwn(NAMED, fileType) ? NAMED[fileType] : undefined);
	if (!ext)
		throw new Error(
			`bad_result: the source sent ${type || "an unnamed type"}, not a picture or video the editor imports`,
		);
	const file = `${importName(name).slice(0, 60)}-${suffix}${ext}`;
	const checked = await new MediaCache(join(ctx.dataDir, "cache", "media")).get(
		raw,
	);
	let kind: DesktopMediaKind;
	try {
		kind = importKind(file, checked.metadata);
	} catch {
		throw new Error(
			`bad_result: the fetched file is not a ${want} the editor can use (container ${checked.metadata.container || "unknown"})`,
		);
	}
	// a picture is a picture container (png_pipe, jpeg_pipe, webp_pipe, gif): a video file named .png is not one
	const container = checked.metadata.container;
	if (kind === "image" && !/(^|,)(\w+_pipe|image2|gif)(,|$)/.test(container))
		kind = "video";
	if (kind !== want)
		throw new Error(
			`bad_result: the source said ${want} but the fetched file is ${kind}; nothing was added`,
		);
	ctx.signal.throwIfAborted();
	return {
		...(await placeCopy(raw, file, checked.metadata, projectDir, ctx)),
		kind: want,
	};
}
