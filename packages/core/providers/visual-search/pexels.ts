// Pexels (https://api.pexels.com, `GET /v1/search` for photos and `GET /videos/search` for videos): the 사진과 영상
// 검색 source that needs the person's own API key (PEXELS_API_KEY, header `Authorization: <key>`). Every file is under
// the Pexels License (a site license: free to use and change, no credit required, not to be sold or put on another
// stock site). Its API terms ask apps to show a visible link to Pexels and credit the photographer, which the screen
// does with `homeUrl` and the result's author. Files are read from images.pexels.com and videos.pexels.com without the
// key. Terms and limits are in packages/core/providers/README.md ("사진과 영상 검색").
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

export const PEXELS_PAGE_SIZE = 20;
export const PEXELS_PHOTO_HOST = "images.pexels.com";
export const PEXELS_VIDEO_HOST = "videos.pexels.com";
/** The longest side Fishcut fetches for a video (a short is 1080 x 1920). */
const VIDEO_SIDE = 1920;
const ID = /^[1-9]\d{0,15}$/;

interface VideoFile {
	readonly link: string;
	readonly width: number | null;
	readonly height: number | null;
}

/** The mp4 files of a Pexels video on its video host, largest side first. */
function videoFiles(raw: unknown): VideoFile[] {
	if (!Array.isArray(raw)) return [];
	const files: VideoFile[] = [];
	for (const f of raw) {
		if (!f || typeof f !== "object") continue;
		const r = f as { [key: string]: unknown };
		const link = httpsUrl(r.link);
		if (!link || r.file_type !== "video/mp4") continue;
		// tests serve the files from this machine
		if (new URL(link).hostname !== PEXELS_VIDEO_HOST && !isLocalAddress(link))
			continue;
		files.push({
			link,
			width: positiveInt(r.width),
			height: positiveInt(r.height),
		});
	}
	const side = (f: VideoFile) => Math.max(f.width ?? 0, f.height ?? 0);
	return files.sort((a, b) => side(b) - side(a));
}

export class PexelsProvider extends VisualSearchProvider {
	readonly id = "pexels";
	readonly label = "Pexels";
	override readonly description =
		"내 Pexels 키로 쓰는 사진, 영상 검색입니다. Pexels 라이선스라 표기 없이 쓰고 고칠 수 있습니다.";
	readonly keyName = "PEXELS_API_KEY";
	readonly termsUrl = "https://www.pexels.com/api/documentation/";
	readonly homeUrl = "https://www.pexels.com/";
	readonly kinds: readonly VisualKind[] = ["photo", "video"];
	protected override readonly defaultBaseUrl = "https://api.pexels.com";

	protected mediaHostAllowed(url: URL, item: VisualSearchItem): boolean {
		if (url.hostname === PEXELS_PHOTO_HOST) return true;
		return item.media === "video" && url.hostname === PEXELS_VIDEO_HOST;
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return { authorization: this.requiredKey() };
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (!this.kinds.includes(req.kind) || !req.licenses.includes("site"))
			return emptyPage(req.page);
		const q = new URLSearchParams({
			query: req.query.trim(),
			page: String(req.page),
			per_page: String(PEXELS_PAGE_SIZE),
		});
		if (req.orientation !== "any") q.set("orientation", req.orientation);
		const path =
			req.kind === "video" ? `/videos/search?${q}` : `/v1/search?${q}`;
		const body = (await this.getJson(path, ctx.signal)) as {
			total_results?: unknown;
			photos?: unknown;
			videos?: unknown;
		};
		const list = req.kind === "video" ? body.videos : body.photos;
		if (!Array.isArray(list))
			throw new ProviderError(
				"bad_result",
				"Pexels 응답에 결과 목록이 없습니다",
			);
		const items: VisualSearchItem[] = [];
		for (const raw of list) {
			const item =
				req.kind === "video" ? this.video(raw, req) : this.photo(raw, req);
			if (item) items.push(item);
		}
		const total =
			typeof body.total_results === "number" ? body.total_results : null;
		return {
			items,
			page: req.page,
			page_count: total === null ? null : Math.ceil(total / PEXELS_PAGE_SIZE),
			total,
			dropped: list.length - items.length,
		};
	}

	/** A Pexels id: `photo-<n>` or `video-<n>` (the two kinds have separate numbers). */
	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		const m = /^(photo|video)-(\d+)$/.exec(id);
		if (!m?.[2] || !ID.test(m[2]))
			throw new ProviderError(
				"bad_request",
				"a Pexels id is photo-<number> or video-<number>",
			);
		const video = m[1] === "video";
		const raw = await this.getItem(
			video ? `/videos/videos/${m[2]}` : `/v1/photos/${m[2]}`,
			ctx.signal,
		);
		if (raw === undefined) return undefined;
		const item = video
			? this.video(raw, { ...ANY_VISUAL_REQUEST, kind: "video" })
			: this.photo(raw, ANY_VISUAL_REQUEST);
		return item?.id === id ? item : undefined;
	}

	photo(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const n = typeof r.id === "number" ? String(r.id) : "";
		const src = (r.src ?? {}) as { [key: string]: unknown };
		const media = httpsUrl(src.original);
		const still = httpsUrl(src.medium) ?? httpsUrl(src.small);
		const page = httpsUrl(r.url);
		if (!ID.test(n) || !media || !still || !page) return undefined;
		const width = positiveInt(r.width);
		const height = positiveInt(r.height);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		return this.#item(r, req, {
			id: `photo-${n}`,
			fallbackTitle: `Pexels photo ${n}`,
			author: plainText(r.photographer, 120),
			authorUrl: httpsUrl(r.photographer_url) ?? null,
			page,
			still,
			media,
			kind: "photo",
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
		const files = videoFiles(r.video_files);
		const side = (f: VideoFile) => Math.max(f.width ?? 0, f.height ?? 0);
		const best = files.find((f) => side(f) <= VIDEO_SIDE) ?? files.at(-1);
		const smallest = files.at(-1);
		const still = httpsUrl(r.image);
		const page = httpsUrl(r.url);
		if (!ID.test(n) || !best || !still || !page) return undefined;
		const width = positiveInt(r.width) ?? best.width;
		const height = positiveInt(r.height) ?? best.height;
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const user = (r.user ?? {}) as { [key: string]: unknown };
		const seconds = positiveInt(r.duration);
		return this.#item(r, req, {
			id: `video-${n}`,
			fallbackTitle: `Pexels video ${n}`,
			author: plainText(user.name, 120),
			authorUrl: httpsUrl(user.url) ?? null,
			page,
			still,
			media: best.link,
			kind: "video",
			width: best.width ?? width,
			height: best.height ?? height,
			durationMs: seconds ? seconds * 1000 : null,
			moving: smallest && smallest !== best ? smallest.link : best.link,
		});
	}

	#item(
		r: { [key: string]: unknown },
		req: VisualSearchRequest,
		f: {
			id: string;
			fallbackTitle: string;
			author: string;
			authorUrl: string | null;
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
		const license = licenseById("LicenseRef-Pexels");
		if (!allowedLicense(license, req.licenses)) return undefined;
		const title = plainText(r.alt) || f.fallbackTitle;
		const who = f.author || "Pexels";
		return {
			source: this.id,
			id: f.id,
			title,
			author: who,
			author_url: f.authorUrl,
			license,
			attribution_text: attributionText(title, who, license, f.page),
			source_url: f.page,
			preview_url: f.still,
			media_url: f.media,
			preview_only: f.kind === "video",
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
