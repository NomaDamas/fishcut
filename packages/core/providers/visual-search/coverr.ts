// Coverr (https://api.coverr.co, `GET /videos`): the 사진과 영상 검색 source for stock video that needs the person's own
// API key (COVERR_API_KEY, header `x-api-key`; a key is asked for by mail, https://api.coverr.co/docs/auth/). It is
// the one non-commercial source: the API documentation says the access is free "as long as you don't charge for it
// yourself, AKA re-sell or use the videos for commercial use", so every file fetched this way is
// `LicenseRef-Coverr-API` (family `nc`, credit required, "비상업 이용만") and never the site license of videos
// downloaded on coverr.co (decided 2026-11-16, docs/decisions.md). The documentation also asks
// for Coverr's clickable logo next to the results, which the daemon reads from Coverr's official address (`brandLogo`,
// coverr-brand.ts) and the screen links to `homeUrl`. Files come from
// storage.coverr.co with the signed address the API gives (it carries a token tied to the key, so it stays in the
// daemon). Shapes follow https://api.coverr.co/docs/videos/ (not called live: no key was connected).
import {
	COVERR_MEDIA_HOST,
	coverrSearchPage,
	coverrSearchParams,
} from "../coverr-api.ts";
import {
	COVERR_LOGO_LIMIT,
	coverrLogoAllowed,
	readCoverrLogo,
} from "../coverr-brand.ts";
import {
	allowedLicense,
	attributionText,
	type BrandVariant,
	httpsUrl,
	licenseById,
	MEDIA_SEARCH_USER_AGENT,
	plainText,
} from "../media-search.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import {
	ANY_VISUAL_REQUEST,
	checkVisualRequest,
	emptyPage,
	fitsOrientation,
	positiveInt,
	type VisualFetchResult,
	type VisualKind,
	type VisualSearchItem,
	type VisualSearchPage,
	VisualSearchProvider,
	type VisualSearchRequest,
} from "./search.ts";

export { COVERR_MEDIA_HOST, COVERR_PAGE_SIZE } from "../coverr-api.ts";

const ID = /^[A-Za-z0-9_-]{4,40}$/;

/** Width and height from `max_width`/`max_height`, or from `aspect_ratio` ("16:9") when those are missing. */
function size(r: { [key: string]: unknown }): {
	width: number | null;
	height: number | null;
} {
	const width = positiveInt(r.max_width);
	const height = positiveInt(r.max_height);
	if (width && height) return { width, height };
	const m =
		typeof r.aspect_ratio === "string"
			? /^(\d{1,3}):(\d{1,3})$/.exec(r.aspect_ratio)
			: null;
	if (m) return { width: Number(m[1]), height: Number(m[2]) };
	if (r.is_vertical === true) return { width: 9, height: 16 };
	return { width: null, height: null };
}

export class CoverrProvider extends VisualSearchProvider {
	readonly id = "coverr";
	readonly label = "Coverr";
	override readonly description =
		"내 Coverr 키로 쓰는 영상 검색입니다. API로 받은 영상은 비상업 이용만 가능합니다.";
	readonly keyName = "COVERR_API_KEY";
	readonly termsUrl = "https://api.coverr.co/docs/";
	readonly homeUrl = "https://coverr.co/";
	readonly kinds: readonly VisualKind[] = ["video"];
	protected override readonly defaultBaseUrl = "https://api.coverr.co";

	protected mediaHostAllowed(url: URL): boolean {
		return url.hostname === COVERR_MEDIA_HOST || coverrLogoAllowed(url);
	}

	override get hasBrandLogo(): boolean {
		return true;
	}

	override brandLogo(
		variant: BrandVariant,
		ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }> {
		return readCoverrLogo(
			(address) =>
				this.readMedia(address, undefined, COVERR_LOGO_LIMIT, ctx.signal),
			variant,
			this.baseUrl,
		);
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return { "x-api-key": this.requiredKey() };
	}

	async search(
		req: VisualSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchPage> {
		checkVisualRequest(req);
		if (!this.kinds.includes(req.kind) || !req.licenses.includes("nc"))
			return emptyPage(req.page);
		const q = coverrSearchParams(req.query, req.page);
		q.set("urls", "true");
		return coverrSearchPage(
			await this.getJson(`/videos?${q}`, ctx.signal),
			req.page,
			(raw) => this.video(raw, req),
		);
	}

	/**
	 * The file, then one ping to `PATCH /videos/:id/stats/downloads` (#1270): coverr.co/license ("Using the API",
	 * Download Tracking) asks the app to call it when a person actually selects or downloads a video, never for a
	 * preview. The developer docs call the ping recommended and unneeded when the file comes from `mp4_download`.
	 * It is sent with the person's key after the file is saved, and a failure never fails the save.
	 */
	override async fetch(
		item: VisualSearchItem,
		out: string,
		ctx: RunContext,
	): Promise<VisualFetchResult> {
		const got = await super.fetch(item, out, ctx);
		await this.notifyDownload(item.id);
		return got;
	}

	private async notifyDownload(id: string): Promise<void> {
		if (!ID.test(id)) return;
		try {
			const url = `${this.baseUrl}/videos/${id}/stats/downloads`;
			this.refuseRemoteInTests(url);
			const signal = AbortSignal.timeout(10_000);
			const http = this.http;
			const res = await http(url, {
				method: "PATCH",
				headers: {
					...(await this.authHeaders()),
					"user-agent": MEDIA_SEARCH_USER_AGENT,
				},
				redirect: "error",
				signal,
			});
			await res.body?.cancel();
		} catch {
			// the ping only keeps Coverr's creator stats right; the saved file does not depend on it
		}
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<VisualSearchItem | undefined> {
		if (!ID.test(id))
			throw new ProviderError("bad_request", "not a Coverr video id");
		const raw = await this.getItem(`/videos/${id}`, ctx.signal);
		const item =
			raw === undefined
				? undefined
				: this.video(raw, { ...ANY_VISUAL_REQUEST, kind: "video" });
		return item?.id === id ? item : undefined;
	}

	video(raw: unknown, req: VisualSearchRequest): VisualSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
		const urls = (r.urls ?? {}) as { [key: string]: unknown };
		const media = httpsUrl(urls.mp4_download) ?? httpsUrl(urls.mp4);
		const moving = httpsUrl(urls.mp4_preview) ?? null;
		const still = httpsUrl(r.poster) ?? httpsUrl(r.thumbnail);
		if (!id || !media || !still) return undefined;
		const { width, height } = size(r);
		if (!fitsOrientation(width, height, req.orientation)) return undefined;
		const license = licenseById("LicenseRef-Coverr-API");
		if (!allowedLicense(license, req.licenses)) return undefined;
		// coverr.co/videos/<id> sends a person on to the video's own page (checked 2026-11-16)
		const page = `https://coverr.co/videos/${id}`;
		const title = plainText(r.title) || `Coverr video ${id}`;
		const seconds =
			typeof r.duration === "number" && r.duration > 0 ? r.duration : null;
		return {
			source: this.id,
			id,
			title,
			author: "Coverr",
			author_url: null,
			license,
			attribution_text: attributionText(title, "Coverr", license, page),
			source_url: page,
			preview_url: still,
			media_url: media,
			preview_only: false,
			via: null,
			media: "video",
			kind: "video",
			width,
			height,
			duration_ms: seconds ? Math.round(seconds * 1000) : null,
			file_type: "mp4",
			preview_video_url: moving,
		};
	}
}
