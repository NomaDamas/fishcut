// 사진과 영상 검색 (glossary): the `visual_search` capability. A provider searches one free online picture or video
// source through its official API and fetches one picked item into a file with its 출처 기록
// (kernel/license.ts SourceRecord). The license rule, key handling, media hosts and limits are the ones of 소리 검색
// (media-search.ts, MediaSearchProvider); this file adds what is about pictures and video: the kinds (사진, 일러스트,
// 영상), the orientation a short wants, the still a result shows and the small moving preview of a video.
import {
	LICENSE_GROUPS,
	type LicenseGroup,
	type SourceRecord,
} from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import {
	checkCommonRequest,
	type MediaSearchItem,
	MediaSearchProvider,
} from "../media-search.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/** What a request looks for: photos, illustrations (drawn or vector art, as a picture file) or stock video. */
export const VISUAL_KINDS = ["photo", "illustration", "video"] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];
/** The shape a short wants: portrait (세로), landscape, or either. */
export const ORIENTATIONS = ["portrait", "landscape", "any"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];
const STILL_LIMIT = 10 * 1024 * 1024;
const MOVING_LIMIT = 40 * 1024 * 1024;
const MEDIA_LIMIT = 300 * 1024 * 1024;

export interface VisualSearchRequest {
	readonly query: string;
	readonly kind: VisualKind;
	readonly orientation: Orientation;
	/** At least one family of LICENSE_GROUPS (`cc0`, `pd`, `by`, `site`). */
	readonly licenses: readonly LicenseGroup[];
	/** 1-based. */
	readonly page: number;
}

/** What a lookup by id asks with: every license family, so the caller (a pinned list, the fetch job) narrows it. */
export const ANY_VISUAL_REQUEST: VisualSearchRequest = {
	query: "-",
	kind: "photo",
	orientation: "any",
	licenses: LICENSE_GROUPS,
	page: 1,
};

export interface VisualSearchItem extends MediaSearchItem {
	/** What the fetched file becomes: a picture asset or a video asset. */
	readonly media: "image" | "video";
	readonly kind: VisualKind;
	readonly width: number | null;
	readonly height: number | null;
	readonly duration_ms: number | null;
	/** File extension of `media_url` (`jpg`, `png`, `mp4`, ...), when the source names it. */
	readonly file_type: string | null;
	/** A small moving preview of a video (the daemon streams it), or null; `preview_url` is always a still. */
	readonly preview_video_url: string | null;
}

export interface VisualSearchPage {
	readonly items: readonly VisualSearchItem[];
	readonly page: number;
	/** Pages the source says it has for this query (it may cap how deep anyone can go). */
	readonly page_count: number | null;
	readonly total: number | null;
	/** Results the source returned that the license rule or the orientation dropped. */
	readonly dropped: number;
}

export interface VisualFetchResult {
	readonly path: string;
	readonly bytes: number;
	/** The file's content type as the media host sent it. */
	readonly type: string;
	readonly record: SourceRecord;
}

export interface VisualSearch {
	search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage>;
	/** One item by the source's own id under an allowed license, or undefined. */
	lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined>;
	/** The still (`still`) or the small moving preview of a video (`video`), bounded. */
	preview(
		item: VisualSearchItem,
		which: "still" | "video",
		ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }>;
	fetch(
		item: VisualSearchItem,
		out: string,
		ctx: RunContext,
	): Promise<VisualFetchResult>;
}

/** Search request check, shared by the daemon route and the providers. */
export function checkVisualRequest(req: VisualSearchRequest): void {
	checkCommonRequest(req);
	if (!VISUAL_KINDS.includes(req.kind))
		throw new ProviderError(
			"bad_request",
			`kind is one of ${VISUAL_KINDS.join(", ")}`,
		);
	if (!ORIENTATIONS.includes(req.orientation))
		throw new ProviderError(
			"bad_request",
			`orientation is one of ${ORIENTATIONS.join(", ")}`,
		);
}

/** Does a picture of this size have the shape asked for? Unknown sizes pass; a square is both. */
export function fitsOrientation(
	width: number | null,
	height: number | null,
	orientation: Orientation,
): boolean {
	if (orientation === "any" || !width || !height) return true;
	return orientation === "portrait" ? height >= width : width >= height;
}

/** A positive whole number from a source, or null. */
export function positiveInt(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? Math.round(value)
		: null;
}

/** The lower-case extension of a URL's last path part (`jpg`, `mp4`), or null. */
export function extensionOf(raw: string): string | null {
	try {
		const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(raw).pathname);
		return m?.[1] ? m[1].toLowerCase() : null;
	} catch {
		return null;
	}
}

/** An empty page: the source holds none of what was asked (no call is made). */
export function emptyPage(page: number): VisualSearchPage {
	return { items: [], page, page_count: 0, total: 0, dropped: 0 };
}

export abstract class VisualSearchProvider
	extends MediaSearchProvider<VisualSearchItem>
	implements VisualSearch
{
	readonly capabilities = [CAPABILITIES.visualSearch];
	protected readonly fileNoun = "사진, 영상 파일";
	/** The kinds this source holds; a request for another kind answers an empty page without a call. */
	abstract readonly kinds: readonly VisualKind[];
	/** The source's home page, linked next to its results (Pexels and Pixabay ask for a visible link). */
	abstract readonly homeUrl: string;

	abstract search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage>;

	abstract lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined>;

	async preview(
		item: VisualSearchItem,
		which: "still" | "video",
		ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }> {
		this.checkItem(item);
		const url = which === "video" ? item.preview_video_url : item.preview_url;
		if (!url)
			throw new ProviderError("not_found", "this result has no moving preview");
		const got = await this.readMedia(
			url,
			item,
			which === "video" ? MOVING_LIMIT : STILL_LIMIT,
			ctx.signal,
		);
		const wanted = which === "video" ? "video/" : "image/";
		return {
			bytes: got.bytes,
			type: got.type.startsWith(wanted)
				? got.type
				: which === "video"
					? "video/mp4"
					: "image/jpeg",
		};
	}

	async fetch(
		item: VisualSearchItem,
		out: string,
		ctx: RunContext,
	): Promise<VisualFetchResult> {
		return this.fetchTo(item, out, MEDIA_LIMIT, ctx);
	}
}
