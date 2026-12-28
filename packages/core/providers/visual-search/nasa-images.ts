// NASA Image and Video Library (https://images-api.nasa.gov, `GET /search`): the 사진과 영상 검색 source for NASA's
// own photos and videos that works without a key. NASA media is generally not under copyright in the United States;
// its guidelines (https://www.nasa.gov/nasa-brand-center/images-and-media/) ask to acknowledge NASA as the source and
// not to suggest that NASA endorses anything, and leave NASA logos, identifiable people and marked third-party
// works to separate permission. Every item is `LicenseRef-NASA-Media` (public domain family, credit required: the
// credit line says "NASA 제공, NASA가 보증하지 않음"). An item whose text marks a copyright (©, "copyright") is dropped.
// Files come from images-assets.nasa.gov: a picture's canonical file, a video's `~medium.mp4` with `~preview.mp4` as
// the moving preview (both checked on 2026-11-16 for the videos looked at). Terms are in
// packages/core/providers/README.md ("사진과 영상 검색").
import { isLocalAddress } from "../api.ts";
import {
	allowedLicense,
	attributionText,
	httpsUrl,
	licenseById,
	plainText,
} from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import {
	ANY_VISUAL_REQUEST,
	checkVisualRequest,
	emptyPage,
	extensionOf,
	fitsOrientation,
	positiveInt,
	type VisualKind,
	type VisualSearchItem,
	type VisualSearchPage,
	VisualSearchProvider,
	type VisualSearchRequest,
} from "./search.ts";

export const NASA_IMAGES_PAGE_SIZE = 20;
/** The search goes 10,000 results deep at most (the API's own limit). */
export const NASA_IMAGES_MAX_PAGE = 10_000 / NASA_IMAGES_PAGE_SIZE;
export const NASA_ASSET_HOST = "images-assets.nasa.gov";
/** NASA's page for one item. */
const DETAILS = "https://images.nasa.gov/details/";
/** A NASA id: letters, digits, spaces and a few marks (`as11-40-5874`, `NHQ_2019_0311_Go Forward to the Moon`). */
const ID = /^[\w .,()'&+-]{1,160}$/;
const COPYRIGHT = /©|copyright/i;

interface Link {
	readonly href: string;
	readonly rel: string;
	readonly width: number | null;
	readonly height: number | null;
}

function links(raw: unknown): Link[] {
	if (!Array.isArray(raw)) return [];
	const out: Link[] = [];
	for (const l of raw) {
		if (!l || typeof l !== "object") continue;
		const r = l as { [key: string]: unknown };
		const href = httpsUrl(r.href);
		if (!href || typeof r.rel !== "string") continue;
		out.push({
			href,
			rel: r.rel,
			width: positiveInt(r.width),
			height: positiveInt(r.height),
		});
	}
	return out;
}

/** The address of a file next to an item's still: `<folder>/<id>~<name>`. */
function sibling(still: string, id: string, name: string): string {
	const url = new URL(still);
	const folder = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
	url.pathname = `${folder}${encodeURIComponent(id)}~${name}`;
	url.search = "";
	return url.href;
}

export class NasaImagesProvider extends VisualSearchProvider {
	readonly id = "nasa-images";
	readonly label = "NASA 이미지와 영상";
	override readonly description =
		"키 없이 쓰는 NASA 사진, 영상 검색입니다. NASA를 출처로 밝히고 NASA가 보증하는 것처럼 쓰지 않습니다.";
	/** No key: the library is open. */
	readonly keyName = "";
	override readonly keyRequired = false;
	readonly termsUrl =
		"https://www.nasa.gov/nasa-brand-center/images-and-media/";
	readonly homeUrl = "https://images.nasa.gov/";
	readonly kinds: readonly VisualKind[] = ["photo", "video"];
	protected override readonly defaultBaseUrl = "https://images-api.nasa.gov";

	protected mediaHostAllowed(url: URL): boolean {
		return url.hostname === NASA_ASSET_HOST;
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return {};
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (!this.kinds.includes(req.kind) || !req.licenses.includes("pd"))
			return emptyPage(req.page);
		if (req.page > NASA_IMAGES_MAX_PAGE)
			throw new ProviderError(
				"bad_request",
				`NASA shows ${NASA_IMAGES_MAX_PAGE} pages at most`,
			);
		const q = new URLSearchParams({
			q: req.query.trim(),
			media_type: req.kind === "video" ? "video" : "image",
			page: String(req.page),
			page_size: String(NASA_IMAGES_PAGE_SIZE),
		});
		const body = (await this.getJson(`/search?${q}`, ctx.signal)) as {
			collection?: { items?: unknown; metadata?: { total_hits?: unknown } };
		};
		const list = body.collection?.items;
		if (!Array.isArray(list))
			throw new ProviderError("bad_result", "NASA 응답에 결과 목록이 없습니다");
		const items: VisualSearchItem[] = [];
		for (const raw of list) {
			const item = this.item(raw, req);
			if (item) items.push(item);
		}
		const hits = body.collection?.metadata?.total_hits;
		const total = typeof hits === "number" ? hits : null;
		return {
			items,
			page: req.page,
			page_count:
				total === null
					? null
					: Math.min(
							Math.ceil(total / NASA_IMAGES_PAGE_SIZE),
							NASA_IMAGES_MAX_PAGE,
						),
			total,
			dropped: list.length - items.length,
		};
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		if (!ID.test(id)) throw new ProviderError("bad_request", "not a NASA id");
		const body = (await this.getJson(
			`/search?${new URLSearchParams({ nasa_id: id })}`,
			ctx.signal,
		)) as { collection?: { items?: unknown } };
		const list = body.collection?.items;
		if (!Array.isArray(list)) return undefined;
		for (const raw of list) {
			const data = (raw as { data?: { media_type?: unknown }[] }).data?.[0];
			const kind: VisualKind = data?.media_type === "video" ? "video" : "photo";
			const item = this.item(raw, { ...ANY_VISUAL_REQUEST, kind });
			if (item?.id === id) return item;
		}
		return undefined;
	}

	/** One result, or undefined when anything Fishcut needs is missing or the item marks a copyright. */
	item(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { data?: unknown; links?: unknown };
		const data = Array.isArray(r.data) ? r.data[0] : undefined;
		if (!data || typeof data !== "object") return undefined;
		const d = data as { [key: string]: unknown };
		const id = typeof d.nasa_id === "string" ? d.nasa_id : "";
		if (!ID.test(id)) return undefined;
		const video = d.media_type === "video";
		if (d.media_type !== "image" && !video) return undefined;
		if ((req.kind === "video") !== video) return undefined;
		const photographer = plainText(d.photographer, 120);
		const creator = plainText(d.secondary_creator, 120);
		if (
			[d.description, photographer, creator].some(
				(t) => typeof t === "string" && COPYRIGHT.test(t),
			)
		)
			return undefined;
		const all = links(r.links);
		const still =
			all.find((l) => l.rel === "preview")?.href ??
			all.find((l) => l.rel === "alternate")?.href;
		if (!still) return undefined;
		// tests serve the files from this machine; anything else must be NASA's asset host
		if (new URL(still).hostname !== NASA_ASSET_HOST && !isLocalAddress(still))
			return undefined;
		const canonical = all.find((l) => l.rel === "canonical");
		const sized = canonical ?? all.find((l) => l.rel === "alternate");
		const width = video ? null : (sized?.width ?? null);
		const height = video ? null : (sized?.height ?? null);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const media = video
			? sibling(still, id, "medium.mp4")
			: (canonical?.href ?? sibling(still, id, "orig.jpg"));
		const license = licenseById("LicenseRef-NASA-Media");
		if (!allowedLicense(license, req.licenses)) return undefined;
		const page = `${DETAILS}${encodeURIComponent(id)}`;
		const title = plainText(d.title) || id;
		const center = plainText(d.center, 20);
		const who = photographer || creator || (center ? `NASA ${center}` : "NASA");
		return {
			source: this.id,
			id,
			title,
			author: who,
			author_url: null,
			license,
			attribution_text: attributionText(title, who, license, page),
			source_url: page,
			preview_url: still,
			media_url: media,
			preview_only: video,
			via: center || null,
			media: video ? "video" : "image",
			kind: video ? "video" : "photo",
			width,
			height,
			duration_ms: null,
			file_type: extensionOf(media),
			preview_video_url: video ? sibling(still, id, "preview.mp4") : null,
		};
	}
}
