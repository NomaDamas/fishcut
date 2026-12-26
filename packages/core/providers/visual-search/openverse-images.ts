// Openverse images (https://api.openverse.org, `GET /v1/images/`): the 사진과 영상 검색 source that works without a
// key. It lists openly licensed pictures from many sites; Fishcut reads only the sites below, each with the one host
// its files come from (checked 2026-11-16). Flickr is left out (its API terms were excluded, #1257) and so is
// Openverse's NASA (its items are Flickr copies marked CC BY-NC-ND; NASA's own library is nasa-images.ts). Wikimedia Commons is searched directly (wikimedia-commons.ts, fresher and
// with video), so Openverse's copy of it is not asked for. The still shown before fetching is Openverse's own
// thumbnail. Terms and limits are in packages/core/providers/README.md ("사진과 영상 검색").
import {
	allowedLicense,
	attributionText,
	httpsUrl,
	licenseFromCode,
	plainText,
} from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import {
	ANY_VISUAL_REQUEST,
	checkVisualRequest,
	emptyPage,
	fitsOrientation,
	positiveInt,
	type VisualKind,
	type VisualSearchItem,
	type VisualSearchPage,
	VisualSearchProvider,
	type VisualSearchRequest,
} from "./search.ts";

/** Openverse's anonymous limits (2026-11-15): 20 per page, 240 results deep for any query. */
export const OPENVERSE_IMAGES_PAGE_SIZE = 20;
export const OPENVERSE_IMAGES_MAX_PAGE = 240 / OPENVERSE_IMAGES_PAGE_SIZE;
/** The sites Fishcut reads through Openverse images, with the only host each one's files may come from. */
export const OPENVERSE_IMAGE_SOURCES: { readonly [source: string]: string } = {
	stocksnap: "cdn.stocksnap.io",
	met: "images.metmuseum.org",
	smithsonian_american_art_museum: "ids.si.edu",
	smithsonian_cooper_hewitt_museum: "ids.si.edu",
	smithsonian_national_museum_of_natural_history: "ids.si.edu",
};
/** Openverse's categories for each kind it holds. */
const CATEGORIES: { readonly [kind: string]: string } = {
	photo: "photograph",
	illustration: "illustration,digitized_artwork",
};
const ASPECT = { portrait: "tall", landscape: "wide" } as const;
/** Openverse's license codes for the families it holds (it has no site license). */
const CODES: { readonly [group: string]: string } = {
	cc0: "cc0",
	pd: "pdm",
	by: "by",
	"by-sa": "by-sa",
};
/** File types the editor imports as a picture (no SVG: Openverse cannot make its still, the editor cannot place it). */
const PICTURE_TYPES = new Set(["jpg", "jpeg", "png", "webp", "gif"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class OpenverseImagesProvider extends VisualSearchProvider {
	readonly id = "openverse-images";
	readonly label = "Openverse 이미지";
	override readonly description =
		"키 없이 쓰는 공개 라이선스 사진, 일러스트 검색입니다(StockSnap, 박물관 공개 소장품).";
	/** No key: the images search is used anonymously. */
	readonly keyName = "";
	override readonly keyRequired = false;
	readonly termsUrl = "https://docs.openverse.org/terms_of_service.html";
	readonly homeUrl = "https://openverse.org/";
	readonly kinds: readonly VisualKind[] = ["photo", "illustration"];
	protected override readonly defaultBaseUrl = "https://api.openverse.org";

	protected mediaHostAllowed(url: URL, item: VisualSearchItem): boolean {
		if (
			url.hostname === "api.openverse.org" &&
			url.pathname === `/v1/images/${item.id}/thumb/`
		)
			return true;
		return (
			item.via !== null &&
			Object.hasOwn(OPENVERSE_IMAGE_SOURCES, item.via) &&
			OPENVERSE_IMAGE_SOURCES[item.via] === url.hostname
		);
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return {};
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (req.page > OPENVERSE_IMAGES_MAX_PAGE)
			throw new ProviderError(
				"bad_request",
				`Openverse shows ${OPENVERSE_IMAGES_MAX_PAGE} pages at most`,
			);
		const codes = req.licenses.flatMap((g) =>
			Object.hasOwn(CODES, g) ? [CODES[g] as string] : [],
		);
		const category = CATEGORIES[req.kind];
		if (codes.length === 0 || !category) return emptyPage(req.page);
		const q = new URLSearchParams({
			q: req.query.trim(),
			license: codes.join(","),
			source: Object.keys(OPENVERSE_IMAGE_SOURCES).join(","),
			category,
			page: String(req.page),
			page_size: String(OPENVERSE_IMAGES_PAGE_SIZE),
			mature: "false",
		});
		if (req.orientation !== "any")
			q.set("aspect_ratio", ASPECT[req.orientation]);
		const body = (await this.getJson(`/v1/images/?${q}`, ctx.signal)) as {
			result_count?: unknown;
			page_count?: unknown;
			results?: unknown;
		};
		if (!Array.isArray(body.results))
			throw new ProviderError(
				"bad_result",
				"Openverse 응답에 결과 목록이 없습니다",
			);
		const items: VisualSearchItem[] = [];
		for (const raw of body.results) {
			const item = this.item(raw, req);
			if (item) items.push(item);
		}
		return {
			items,
			page: req.page,
			page_count:
				typeof body.page_count === "number"
					? Math.min(body.page_count, OPENVERSE_IMAGES_MAX_PAGE)
					: null,
			total: typeof body.result_count === "number" ? body.result_count : null,
			dropped: body.results.length - items.length,
		};
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		if (!UUID.test(id))
			throw new ProviderError("bad_request", "an Openverse id is a UUID");
		const raw = await this.getItem(`/v1/images/${id}/`, ctx.signal);
		const item =
			raw === undefined ? undefined : this.item(raw, ANY_VISUAL_REQUEST);
		return item?.id === id ? item : undefined;
	}

	/** One result, or undefined when anything Fishcut needs is missing or not allowed. */
	item(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const via = typeof r.source === "string" ? r.source : "";
		if (!Object.hasOwn(OPENVERSE_IMAGE_SOURCES, via)) return undefined;
		if (r.mature === true) return undefined;
		const license = licenseFromCode(
			typeof r.license === "string" ? r.license : "",
			typeof r.license_version === "string" ? r.license_version : null,
		);
		if (!allowedLicense(license, req.licenses)) return undefined;
		const id = typeof r.id === "string" && UUID.test(r.id) ? r.id : undefined;
		const media = httpsUrl(r.url);
		const page = httpsUrl(r.foreign_landing_url);
		if (!id || !media || !page) return undefined;
		const named =
			typeof r.filetype === "string" ? r.filetype.toLowerCase() : "";
		const fromUrl = /\.([a-z0-9]{2,5})$/i.exec(new URL(media).pathname)?.[1];
		const type = named || (fromUrl ? fromUrl.toLowerCase() : "");
		// an unnamed type (museum delivery URLs) is read and probed; a named one must be a picture the editor takes
		if (type && !PICTURE_TYPES.has(type)) return undefined;
		const width = positiveInt(r.width);
		const height = positiveInt(r.height);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const author = plainText(r.creator, 120);
		// CC BY and CC BY-SA need a name to credit; a CC0 or public domain item without one is still usable
		if (license.credit === "required" && !author) return undefined;
		const title = plainText(r.title) || id;
		const who = author || "unknown";
		return {
			source: this.id,
			id,
			title,
			author: who,
			author_url: httpsUrl(r.creator_url) ?? null,
			license,
			attribution_text: attributionText(title, who, license, page),
			source_url: page,
			preview_url: `${this.baseUrl}/v1/images/${id}/thumb/`,
			media_url: media,
			preview_only: false,
			via,
			media: "image",
			kind: r.category === "photograph" ? "photo" : req.kind,
			width,
			height,
			duration_ms: null,
			file_type: type === "jpeg" ? "jpg" : type || null,
			preview_video_url: null,
		};
	}
}
