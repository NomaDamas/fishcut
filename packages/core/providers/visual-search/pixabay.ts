// Pixabay (https://pixabay.com/api/ for pictures and /api/videos/ for videos): the 사진과 영상 검색 source that needs
// the person's own API key (PIXABAY_API_KEY, the `key` query parameter, so it never appears in an error or a cache
// key). Every file is under the Pixabay Content License (a site license: free to use and change, no credit required,
// not to be sold or shared as it is). Its API terms ask three things this provider keeps: answers are cached for 24
// hours (`answerTtlMs`, in memory), files are downloaded into the project instead of being linked, and the screen
// shows where results come from (`homeUrl`). Pictures come as the largest size a free key gets (1280 px); files are
// read from pixabay.com and cdn.pixabay.com without the key. Terms are in packages/core/providers/README.md.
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

export const PIXABAY_PAGE_SIZE = 20;
/** Pixabay returns at most 500 hits for any query. */
export const PIXABAY_MAX_HITS = 500;
export const PIXABAY_MAX_PAGE = Math.ceil(PIXABAY_MAX_HITS / PIXABAY_PAGE_SIZE);
export const PIXABAY_HOSTS = new Set(["pixabay.com", "cdn.pixabay.com"]);
/** Pixabay's API terms: "requests must be cached for 24 hours". */
export const PIXABAY_CACHE_MS = 24 * 60 * 60 * 1000;
const IMAGE_TYPES = { photo: "photo", illustration: "illustration" } as const;
const ORIENT = { portrait: "vertical", landscape: "horizontal" } as const;
const SIZES = ["large", "medium", "small", "tiny"] as const;
const ID = /^[1-9]\d{0,15}$/;

/** A user page on Pixabay from the name and id a hit carries. */
function userPage(user: string, userId: unknown): string | null {
	if (!user || typeof userId !== "number" || !Number.isInteger(userId))
		return null;
	return `https://pixabay.com/users/${encodeURIComponent(user)}-${userId}/`;
}

export class PixabayProvider extends VisualSearchProvider {
	readonly id = "pixabay";
	readonly label = "Pixabay";
	override readonly description =
		"내 Pixabay 키로 쓰는 사진, 일러스트, 영상 검색입니다. Pixabay 라이선스라 표기 없이 쓰고 고칠 수 있습니다.";
	readonly keyName = "PIXABAY_API_KEY";
	readonly termsUrl = "https://pixabay.com/api/docs/";
	readonly homeUrl = "https://pixabay.com/";
	readonly kinds: readonly VisualKind[] = ["photo", "illustration", "video"];
	protected override readonly defaultBaseUrl = "https://pixabay.com";
	protected override readonly answerTtlMs = PIXABAY_CACHE_MS;

	protected mediaHostAllowed(url: URL): boolean {
		return PIXABAY_HOSTS.has(url.hostname);
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return {};
	}

	protected override authQuery(): Record<string, string> {
		return { key: this.requiredKey() };
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (!this.kinds.includes(req.kind) || !req.licenses.includes("site"))
			return emptyPage(req.page);
		if (req.page > PIXABAY_MAX_PAGE)
			throw new ProviderError(
				"bad_request",
				`Pixabay shows ${PIXABAY_MAX_PAGE} pages at most`,
			);
		const q = new URLSearchParams({
			q: req.query.trim().slice(0, 100),
			page: String(req.page),
			per_page: String(PIXABAY_PAGE_SIZE),
			safesearch: "true",
		});
		const video = req.kind === "video";
		if (!video) {
			q.set("image_type", IMAGE_TYPES[req.kind as "photo" | "illustration"]);
			if (req.orientation !== "any")
				q.set("orientation", ORIENT[req.orientation]);
		}
		const body = (await this.getJson(
			video ? `/api/videos/?${q}` : `/api/?${q}`,
			ctx.signal,
		)) as { totalHits?: unknown; total?: unknown; hits?: unknown };
		if (!Array.isArray(body.hits))
			throw new ProviderError(
				"bad_result",
				"Pixabay 응답에 결과 목록이 없습니다",
			);
		const items: VisualSearchItem[] = [];
		for (const raw of body.hits) {
			const item = video ? this.video(raw, req) : this.picture(raw, req);
			if (item) items.push(item);
		}
		const hits =
			typeof body.totalHits === "number"
				? Math.min(body.totalHits, PIXABAY_MAX_HITS)
				: null;
		return {
			items,
			page: req.page,
			page_count: hits === null ? null : Math.ceil(hits / PIXABAY_PAGE_SIZE),
			total: typeof body.total === "number" ? body.total : hits,
			dropped: body.hits.length - items.length,
		};
	}

	/** A Pixabay id: `image-<n>` or `video-<n>`. */
	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		const m = /^(image|video)-(\d+)$/.exec(id);
		if (!m?.[2] || !ID.test(m[2]))
			throw new ProviderError(
				"bad_request",
				"a Pixabay id is image-<number> or video-<number>",
			);
		const video = m[1] === "video";
		const body = (await this.getItem(
			`${video ? "/api/videos/" : "/api/"}?id=${m[2]}`,
			ctx.signal,
		)) as { hits?: unknown } | undefined;
		const raw = Array.isArray(body?.hits) ? body.hits[0] : undefined;
		if (raw === undefined) return undefined;
		const item = video
			? this.video(raw, { ...ANY_VISUAL_REQUEST, kind: "video" })
			: this.picture(raw, ANY_VISUAL_REQUEST);
		return item?.id === id ? item : undefined;
	}

	picture(
		raw: unknown,
		req: VisualSearchRequest,
	): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const n = typeof r.id === "number" ? String(r.id) : "";
		const media = httpsUrl(r.largeImageURL);
		const still = httpsUrl(r.webformatURL) ?? httpsUrl(r.previewURL);
		const page = httpsUrl(r.pageURL);
		if (!ID.test(n) || !media || !still || !page) return undefined;
		const width = positiveInt(r.imageWidth);
		const height = positiveInt(r.imageHeight);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const kind: VisualKind = r.type === "photo" ? "photo" : "illustration";
		return this.#item(r, req, {
			id: `image-${n}`,
			page,
			still,
			media,
			kind,
			width,
			height,
			durationMs: null,
			moving: null,
		});
	}

	video(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const n = typeof r.id === "number" ? String(r.id) : "";
		const videos = (r.videos ?? {}) as { [key: string]: unknown };
		const files = SIZES.flatMap((s) => {
			const v = videos[s];
			if (!v || typeof v !== "object") return [];
			const f = v as { [key: string]: unknown };
			const url = httpsUrl(f.url);
			return url
				? [
						{
							url,
							width: positiveInt(f.width),
							height: positiveInt(f.height),
							still: httpsUrl(f.thumbnail),
						},
					]
				: [];
		});
		const best = files[0];
		const small = files.at(-1);
		const still = files.find((f) => f.still)?.still;
		const page = httpsUrl(r.pageURL);
		if (!ID.test(n) || !best || !still || !page) return undefined;
		if (!fitsOrientation(best.width, best.height, req.orientation))
			return undefined;
		const seconds = positiveInt(r.duration);
		return this.#item(r, req, {
			id: `video-${n}`,
			page,
			still,
			media: best.url,
			kind: "video",
			width: best.width,
			height: best.height,
			durationMs: seconds ? seconds * 1000 : null,
			moving: small?.url ?? best.url,
		});
	}

	#item(
		r: { [key: string]: unknown },
		req: VisualSearchRequest,
		f: {
			id: string;
			page: string;
			still: string;
			media: string;
			kind: VisualKind;
			width: number | null;
			height: number | null;
			durationMs: number | null;
			moving: string | null;
		},
	): VisualSearchItem | undefined {
		const license = licenseById("LicenseRef-Pixabay");
		if (!allowedLicense(license, req.licenses)) return undefined;
		const user = plainText(r.user, 120);
		const title = plainText(r.tags) || `Pixabay ${f.id}`;
		const who = user || "Pixabay";
		return {
			source: this.id,
			id: f.id,
			title,
			author: who,
			author_url: userPage(user, r.user_id),
			license,
			attribution_text: attributionText(title, who, license, f.page),
			source_url: f.page,
			preview_url: f.still,
			media_url: f.media,
			// a free key gets pictures up to 1280 px, not the original upload
			preview_only: f.kind !== "video",
			via: null,
			media: f.kind === "video" ? "video" : "image",
			kind: f.kind,
			width: f.width,
			height: f.height,
			duration_ms: f.durationMs,
			file_type: extensionOf(f.media),
			preview_video_url: f.kind === "video" ? f.moving : null,
		};
	}
}
