// Wikimedia Commons (https://commons.wikimedia.org/w/api.php, MediaWiki search with image information): the 사진과
// 영상 검색 source for photos and videos that works without a key. Each file has its own license; only the ones whose
// license URL maps to an allowed license are kept (CC BY-SA, most of Commons, since 2026-11-15). Files come
// from upload.wikimedia.org and stills from thumb.wikimedia.org; every request names Fishcut in its User-Agent, as
// the API etiquette asks. Terms are in packages/core/providers/README.md ("사진과 영상 검색").
import {
	allowedLicense,
	attributionText,
	httpsUrl,
	licenseFromUrl,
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

export const WIKIMEDIA_PAGE_SIZE = 20;
export const WIKIMEDIA_MEDIA_HOST = "upload.wikimedia.org";
export const WIKIMEDIA_STILL_HOST = "thumb.wikimedia.org";
const FILETYPES = { photo: "bitmap", video: "video" } as const;
/** The file types the editor imports, by MIME type. */
const MIME_TYPES: { readonly [mime: string]: "image" | "video" } = {
	"image/jpeg": "image",
	"image/png": "image",
	"image/webp": "image",
	"image/gif": "image",
	"video/webm": "video",
};
const PAGE_ID = /^[1-9]\d{0,11}$/;

/** The text of a Commons metadata field (it may hold HTML): tags removed, entities for &, <, >, " and ' decoded. */
export function commonsText(value: unknown, max = 200): string {
	if (!value || typeof value !== "object") return "";
	const raw = (value as { value?: unknown }).value;
	if (typeof raw !== "string") return "";
	return plainText(
		raw
			.replace(/<[^>]*>/g, " ")
			.replace(/&quot;/g, '"')
			.replace(/&#0?39;/g, "'")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&")
			.replace(/\s+/g, " "),
		max,
	);
}

export class WikimediaCommonsProvider extends VisualSearchProvider {
	readonly id = "wikimedia-commons";
	readonly label = "Wikimedia Commons";
	override readonly description =
		"키 없이 쓰는 Wikimedia Commons 사진, 영상 검색입니다. 파일마다 라이선스가 달라 허용 라이선스만 보입니다.";
	readonly keyName = "";
	override readonly keyRequired = false;
	readonly termsUrl =
		"https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia";
	readonly homeUrl = "https://commons.wikimedia.org/";
	readonly kinds: readonly VisualKind[] = ["photo", "video"];
	protected override readonly defaultBaseUrl = "https://commons.wikimedia.org";

	protected mediaHostAllowed(url: URL): boolean {
		return (
			url.hostname === WIKIMEDIA_MEDIA_HOST ||
			url.hostname === WIKIMEDIA_STILL_HOST
		);
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return {};
	}

	#query(extra: Record<string, string>): string {
		return new URLSearchParams({
			action: "query",
			format: "json",
			formatversion: "2",
			prop: "imageinfo",
			iiprop: "url|size|mime|extmetadata",
			iiurlwidth: "480",
			iiextmetadatafilter: "LicenseUrl|Artist|ObjectName",
			...extra,
		}).toString();
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (req.kind === "illustration") return emptyPage(req.page);
		// Commons holds no site license; CC0, the Public Domain Mark, CC BY and CC BY-SA are what it can give
		if (
			!req.licenses.some(
				(g) => g === "cc0" || g === "pd" || g === "by" || g === "by-sa",
			)
		)
			return emptyPage(req.page);
		const q = this.#query({
			generator: "search",
			gsrsearch: `${req.query.trim()} filetype:${FILETYPES[req.kind]}`,
			gsrnamespace: "6",
			gsrlimit: String(WIKIMEDIA_PAGE_SIZE),
			gsroffset: String((req.page - 1) * WIKIMEDIA_PAGE_SIZE),
		});
		const body = (await this.getJson(`/w/api.php?${q}`, ctx.signal)) as {
			continue?: unknown;
			query?: { pages?: unknown };
		};
		const pages = body.query?.pages;
		// no match: MediaWiki leaves `query` out
		if (pages === undefined)
			return {
				items: [],
				page: req.page,
				page_count: req.page,
				total: null,
				dropped: 0,
			};
		if (!Array.isArray(pages))
			throw new ProviderError(
				"bad_result",
				"Wikimedia Commons 응답에 결과 목록이 없습니다",
			);
		const ordered = [...pages].sort(
			(a, b) =>
				Number((a as { index?: unknown }).index ?? 0) -
				Number((b as { index?: unknown }).index ?? 0),
		);
		const items: VisualSearchItem[] = [];
		for (const raw of ordered) {
			const item = this.item(raw, req);
			if (item) items.push(item);
		}
		return {
			items,
			page: req.page,
			page_count: body.continue ? req.page + 1 : req.page,
			total: null,
			dropped: pages.length - items.length,
		};
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		if (!PAGE_ID.test(id))
			throw new ProviderError(
				"bad_request",
				"a Wikimedia Commons id is a page id (digits)",
			);
		const body = (await this.getItem(
			`/w/api.php?${this.#query({ pageids: id })}`,
			ctx.signal,
		)) as { query?: { pages?: unknown } } | undefined;
		const page = Array.isArray(body?.query?.pages)
			? body.query.pages[0]
			: undefined;
		const item =
			page === undefined ? undefined : this.item(page, ANY_VISUAL_REQUEST);
		return item?.id === id ? item : undefined;
	}

	/** One file page, or undefined when anything Fishcut needs is missing or not allowed. */
	item(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const id = typeof r.pageid === "number" ? String(r.pageid) : "";
		if (!PAGE_ID.test(id)) return undefined;
		const info = Array.isArray(r.imageinfo) ? r.imageinfo[0] : undefined;
		if (!info || typeof info !== "object") return undefined;
		const ii = info as { [key: string]: unknown };
		const media =
			typeof ii.mime === "string" && Object.hasOwn(MIME_TYPES, ii.mime)
				? MIME_TYPES[ii.mime]
				: undefined;
		if (!media) return undefined;
		const meta = (ii.extmetadata ?? {}) as { [key: string]: unknown };
		const licenseUrl = commonsText(meta.LicenseUrl, 300);
		const license = licenseUrl ? licenseFromUrl(licenseUrl) : undefined;
		if (!allowedLicense(license, req.licenses)) return undefined;
		const file = httpsUrl(ii.url);
		const still = httpsUrl(ii.thumburl);
		const page = httpsUrl(ii.descriptionurl);
		if (!file || !still || !page) return undefined;
		const width = positiveInt(ii.width);
		const height = positiveInt(ii.height);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const author = commonsText(meta.Artist, 120);
		if (license.credit === "required" && !author) return undefined;
		const title =
			commonsText(meta.ObjectName) ||
			plainText(
				typeof r.title === "string" ? r.title.replace(/^File:/, "") : "",
			) ||
			id;
		const who = author || "unknown";
		const seconds = typeof ii.duration === "number" ? ii.duration : null;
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
			media_url: file,
			preview_only: false,
			via: null,
			media,
			kind: media === "video" ? "video" : "photo",
			width,
			height,
			duration_ms: seconds && seconds > 0 ? Math.round(seconds * 1000) : null,
			file_type: extensionOf(file),
			preview_video_url: null,
		};
	}
}
