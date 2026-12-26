// 소리 검색 (glossary) on the daemon: search a free sound source, stream a result's preview, and remember recent results
// so `audio_search.fetch` (audio-search-jobs.ts) fetches exactly what the daemon itself found. The source list, the
// recent results, the preview cache and the error mapping are shared with 사진과 영상 검색 (media-search.ts).
//
//   GET /api/audio-search/sources                                        -> {sources}
//   GET /api/audio-search?source=&q=&kind=sfx|bgm|any&licenses=cc0,pd,by,site&page=   -> {source, items, page, page_count, total, dropped}
//   GET /api/audio-search/brand/:source/:variant                            -> the source's logo (white|dark), when its terms ask for it
//   GET /api/audio-search/preview/:source/:id                            -> the preview audio (Range works)
import type { Json } from "@fishcut/core/kernel";
import {
	AUDIO_KINDS,
	type AudioKind,
	type AudioSearchItem,
	AudioSearchProvider,
	CAPABILITIES,
	type ProviderSet,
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

export type AudioSearchSource = SearchSource;

/** What the screen gets for one result: no source file addresses, the daemon's preview path instead. */
export function publicItem(item: AudioSearchItem): { [key: string]: Json } {
	return {
		...publicItemBase(item),
		duration_ms: item.duration_ms,
		kind: item.kind,
		file_type: item.file_type,
		preview: `/api/audio-search/preview/${encodeURIComponent(item.source)}/${encodeURIComponent(item.id)}`,
	};
}

export class AudioSearchService extends SearchService<
	AudioSearchItem,
	AudioSearchProvider
> {
	protected readonly noun = "sound search source";

	constructor(
		private readonly set: ProviderSet,
		now: () => number = Date.now,
	) {
		super(now);
	}

	protected providers(): AudioSearchProvider[] {
		return this.set.registry
			.forCapability(CAPABILITIES.audioSearch)
			.filter(
				(p): p is AudioSearchProvider => p instanceof AudioSearchProvider,
			);
	}

	sources(): AudioSearchSource[] {
		return this.providers().map((p) => this.sourceOf(p));
	}

	async search(
		query: URLSearchParams,
		signal?: AbortSignal,
	): Promise<{ [key: string]: Json }> {
		const source = query.get("source") || this.defaultSource();
		const provider = this.provider(source);
		const kind = (query.get("kind") ?? "any") as AudioKind;
		if (!AUDIO_KINDS.includes(kind))
			throw badParams(`kind is one of ${AUDIO_KINDS.join(", ")}`);
		const licenses = parseLicenses(query.get("licenses"));
		const page = Number(query.get("page") ?? "1");
		const q = query.get("q") ?? "";
		let result: Awaited<ReturnType<AudioSearchProvider["search"]>>;
		try {
			result = await provider.search(
				{ query: q, kind, licenses, page },
				signal ? { signal } : {},
			);
		} catch (error) {
			return searchFailure(error);
		}
		for (const item of result.items) this.remember(item);
		return {
			source,
			items: result.items.map(publicItem),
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
		signal?: AbortSignal,
	): Promise<{ bytes: Uint8Array; type: string }> {
		return this.cachedPreview(source, id, "audio", (item) =>
			this.provider(source).preview(item, signal ? { signal } : {}),
		);
	}
}

/** Bytes as an audio answer, with one `Range` the way <audio> asks for it. */
export function audioBytesResponse(
	req: Request,
	bytes: Uint8Array,
	type: string,
): Response {
	return mediaBytesResponse(req, bytes, type, "audio", "audio/mpeg");
}

/** The 소리 검색 routes, or undefined when the path is not one of them. */
export async function audioSearchRoute(
	req: Request,
	parts: readonly string[],
	service: AudioSearchService,
): Promise<Response | { [key: string]: Json } | undefined> {
	if (req.method !== "GET" || parts[0] !== "api" || parts[1] !== "audio-search")
		return undefined;
	if (parts.length === 2)
		return service.search(new URL(req.url).searchParams, req.signal);
	if (parts.length === 3 && parts[2] === "sources")
		return { sources: service.sources() as unknown as Json };
	if (parts.length === 5 && parts[2] === "preview") {
		const source = decodeURIComponent(parts[3] ?? "");
		const id = decodeURIComponent(parts[4] ?? "");
		service.provider(source);
		const got = await service.preview(source, id, req.signal);
		return audioBytesResponse(req, got.bytes, got.type);
	}
	if (parts.length === 5 && parts[2] === "brand")
		return service.brandResponse(req, parts[3] ?? "", parts[4] ?? "");
	return undefined;
}
