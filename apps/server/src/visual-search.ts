// 사진과 영상 검색 (glossary) on the daemon: search a free picture or video source, stream a result's still and its
// small moving preview, and remember recent results so `visual_search.fetch` (visual-search-jobs.ts) fetches exactly
// what the daemon itself found. The source list, the recent results, the preview cache and the error mapping are the
// ones of 소리 검색 (media-search.ts).
//
//   GET /api/visual-search/sources                                       -> {sources}
//   GET /api/visual-search?source=&q=&kind=photo|illustration|video&orientation=portrait|landscape|any&licenses=&page=
//                                                                        -> {source, items, page, page_count, total, dropped, licenses}
//   GET /api/visual-search/brand/:source/:variant                            -> the source's logo (white|dark), when its terms ask for it
//   GET /api/visual-search/preview/:source/:id                           -> the still (an image)
//   GET /api/visual-search/preview-video/:source/:id                     -> a video's small moving preview (Range works)
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	ORIENTATIONS,
	type Orientation,
	type ProviderSet,
	VISUAL_KINDS,
	type VisualKind,
	type VisualSearchItem,
	VisualSearchProvider,
} from "@fishcut/core/providers";
import { badParams } from "./errors.ts";
import {
	mediaBytesResponse,
	parseLicenses,
	publicItemBase,
	SearchService,
	type SearchSource,
	searchFailure,
} from "./media-search.ts";

export interface VisualSearchSource extends SearchSource {
	/** The source's home page; the screen links it next to the results (Pexels and Pixabay ask for that). */
	readonly home_url: string;
	/** The kinds this source holds (`photo`, `illustration`, `video`). */
	readonly kinds: readonly VisualKind[];
}

const path = (what: string, item: VisualSearchItem) =>
	`/api/visual-search/${what}/${encodeURIComponent(item.source)}/${encodeURIComponent(item.id)}`;

/** What the screen gets for one result: no source file addresses, the daemon's preview paths instead. */
export function publicVisualItem(item: VisualSearchItem): {
	[key: string]: Json;
} {
	return {
		...publicItemBase(item),
		media: item.media,
		kind: item.kind,
		width: item.width,
		height: item.height,
		duration_ms: item.duration_ms,
		file_type: item.file_type,
		preview: path("preview", item),
		preview_video: item.preview_video_url ? path("preview-video", item) : null,
	};
}

export class VisualSearchService extends SearchService<
	VisualSearchItem,
	VisualSearchProvider
> {
	protected readonly noun = "picture and video search source";

	constructor(
		private readonly set: ProviderSet,
		now: () => number = Date.now,
	) {
		super(now);
	}

	protected providers(): VisualSearchProvider[] {
		return this.set.registry
			.forCapability(CAPABILITIES.visualSearch)
			.filter(
				(p): p is VisualSearchProvider => p instanceof VisualSearchProvider,
			);
	}

	sources(): VisualSearchSource[] {
		return this.providers().map((p) => ({
			...this.sourceOf(p),
			home_url: p.homeUrl,
			kinds: p.kinds,
		}));
	}

	async search(
		query: URLSearchParams,
		signal?: AbortSignal,
	): Promise<{ [key: string]: Json }> {
		const source = query.get("source") || this.defaultSource();
		const provider = this.provider(source);
		const kind = (query.get("kind") ?? "photo") as VisualKind;
		if (!VISUAL_KINDS.includes(kind))
			throw badParams(`kind is one of ${VISUAL_KINDS.join(", ")}`);
		const orientation = (query.get("orientation") ?? "any") as Orientation;
		if (!ORIENTATIONS.includes(orientation))
			throw badParams(`orientation is one of ${ORIENTATIONS.join(", ")}`);
		const licenses = parseLicenses(query.get("licenses"));
		const page = Number(query.get("page") ?? "1");
		const q = query.get("q") ?? "";
		let result: Awaited<ReturnType<VisualSearchProvider["search"]>>;
		try {
			result = await provider.search(
				{ query: q, kind, orientation, licenses, page },
				signal ? { signal } : {},
			);
		} catch (error) {
			return searchFailure(error);
		}
		for (const item of result.items) this.remember(item);
		return {
			source,
			items: result.items.map(publicVisualItem),
			page: result.page,
			page_count: result.page_count,
			total: result.total,
			dropped: result.dropped,
			licenses: [...licenses],
		};
	}

	preview(
		source: string,
		id: string,
		which: "still" | "video",
		signal?: AbortSignal,
	): Promise<{ bytes: Uint8Array; type: string }> {
		return this.cachedPreview(source, id, which, (item) =>
			this.provider(source).preview(item, which, signal ? { signal } : {}),
		);
	}
}

/** The 사진과 영상 검색 routes, or undefined when the path is not one of them. */
export async function visualSearchRoute(
	req: Request,
	parts: readonly string[],
	service: VisualSearchService,
): Promise<Response | { [key: string]: Json } | undefined> {
	if (
		req.method !== "GET" ||
		parts[0] !== "api" ||
		parts[1] !== "visual-search"
	)
		return undefined;
	if (parts.length === 2)
		return service.search(new URL(req.url).searchParams, req.signal);
	if (parts.length === 3 && parts[2] === "sources")
		return { sources: service.sources() as unknown as Json };
	if (
		parts.length === 5 &&
		(parts[2] === "preview" || parts[2] === "preview-video")
	) {
		const source = decodeURIComponent(parts[3] ?? "");
		const id = decodeURIComponent(parts[4] ?? "");
		service.provider(source);
		const video = parts[2] === "preview-video";
		const got = await service.preview(
			source,
			id,
			video ? "video" : "still",
			req.signal,
		);
		return video
			? mediaBytesResponse(req, got.bytes, got.type, "video", "video/mp4")
			: mediaBytesResponse(req, got.bytes, got.type, "image", "image/jpeg");
	}
	if (parts.length === 5 && parts[2] === "brand")
		return service.brandResponse(req, parts[3] ?? "", parts[4] ?? "");
	return undefined;
}
