// Coverr music (https://api.coverr.co, `GET /audios`): the 소리 검색 source for royalty-free music tracks, with the
// same key, license and terms as Coverr's videos (visual-search/coverr.ts): the person's own key (COVERR_API_KEY, header
// `x-api-key`), every track `LicenseRef-Coverr-API` (family `nc`, credit required, "비상업 이용만"), and Coverr's
// clickable logo next to the results (the daemon reads it, coverr-brand.ts). Decided 2026-11-16
// (docs/decisions.md, #1270). Coverr music is music: a request for 효과음 only calls nothing. Shapes
// follow https://api.coverr.co/docs/audios/ (not called live: no key was connected, so which of `urls` hold a file and
// of what type is read from the documentation and checked by the person's first search).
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
	plainText,
} from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import {
	ANY_AUDIO_REQUEST,
	type AudioSearchItem,
	type AudioSearchPage,
	AudioSearchProvider,
	type AudioSearchRequest,
	checkSearchRequest,
} from "./search.ts";

const ID = /^[A-Za-z0-9_-]{4,40}$/;
const EMPTY = (page: number): AudioSearchPage => ({
	items: [],
	page,
	page_count: 0,
	total: 0,
	dropped: 0,
});

/** The lower-case extension of a file name (`wav`, `mp3`), or null. */
function extensionOf(name: unknown): string | null {
	const m = typeof name === "string" ? /\.([a-z0-9]{2,5})$/i.exec(name) : null;
	return m?.[1] ? m[1].toLowerCase() : null;
}

export class CoverrAudioProvider extends AudioSearchProvider {
	readonly id = "coverr-audio";
	readonly label = "Coverr";
	override readonly description =
		"내 Coverr 키로 쓰는 음악 검색입니다. API로 받은 음악은 비상업 이용만 가능합니다.";
	readonly keyName = "COVERR_API_KEY";
	readonly termsUrl = "https://api.coverr.co/docs/";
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
		req: AudioSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchPage> {
		checkSearchRequest(req);
		if (req.kind === "sfx" || !req.licenses.includes("nc"))
			return EMPTY(req.page);
		const q = coverrSearchParams(req.query, req.page);
		return coverrSearchPage(
			await this.getJson(`/audios?${q}`, ctx.signal),
			req.page,
			(raw) => this.track(raw, req),
		);
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchItem | undefined> {
		if (!ID.test(id))
			throw new ProviderError("bad_request", "not a Coverr audio id");
		const raw = await this.getItem(`/audios/${id}`, ctx.signal);
		const item =
			raw === undefined ? undefined : this.track(raw, ANY_AUDIO_REQUEST);
		return item?.id === id ? item : undefined;
	}

	track(raw: unknown, req: AudioSearchRequest): AudioSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
		// a premium track needs a paid Coverr plan; the free key does not hold it
		if (!id || r.isPremium === true) return undefined;
		const license = licenseById("LicenseRef-Coverr-API");
		if (!allowedLicense(license, req.licenses)) return undefined;
		const urls = (r.urls ?? {}) as { [key: string]: unknown };
		const master = httpsUrl(urls.masterDownload);
		const small = httpsUrl(urls.previewDownload) ?? httpsUrl(urls.preview);
		const media = master ?? small;
		const listen = httpsUrl(urls.preview) ?? small;
		if (!media || !listen) return undefined;
		// no page of a track at coverr.co could be confirmed (checked 2026-11-16), so the credit links the site itself
		const page = "https://coverr.co/";
		const title =
			plainText(r.title) || plainText(r.name) || `Coverr track ${id}`;
		const seconds =
			typeof r.duration === "number" && r.duration > 0 ? r.duration : null;
		return {
			source: this.id,
			id,
			title,
			author: "Coverr",
			author_url: null,
			duration_ms: seconds === null ? null : Math.round(seconds * 1000),
			license,
			attribution_text: attributionText(title, "Coverr", license, page),
			source_url: page,
			preview_url: listen,
			media_url: media,
			preview_only: master === undefined,
			via: null,
			kind: "bgm",
			file_type:
				extensionOf(r.filename) ?? extensionOf(new URL(media).pathname),
		};
	}
}
