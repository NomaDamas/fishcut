// Freesound (https://freesound.org/apiv2, `GET /apiv2/search/`): the 소리 검색 source that needs the person's own API
// key (FREESOUND_API_KEY, header `Authorization: Token <key>`). Token authentication cannot download originals
// (`/sounds/<id>/download/` is "OAuth2 required"), so the file Fishcut fetches is the sound's high-quality preview
// mp3 on cdn.freesound.org, read without the key. Terms are in packages/core/providers/README.md ("소리 검색").
import {
	allowedLicense,
	attributionText,
	httpsUrl,
	licenseFromCode,
	licenseFromUrl,
	plainText,
} from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import {
	ANY_AUDIO_REQUEST,
	type AudioLicense,
	type AudioSearchItem,
	type AudioSearchPage,
	AudioSearchProvider,
	type AudioSearchRequest,
	checkSearchRequest,
} from "./search.ts";

export const FREESOUND_PAGE_SIZE = 20;
export const FREESOUND_MEDIA_HOST = "cdn.freesound.org";
/** Freesound's license filter names (API docs, 2026-11-15). */
const FILTER_NAMES = { cc0: "Creative Commons 0", by: "Attribution" } as const;
const DURATIONS = { sfx: "[0 TO 30]", bgm: "[30 TO 600]" } as const;
const FIELDS = "id,name,username,license,duration,previews,url,type";
/** The families Freesound can hold; it has no Public Domain Mark and no site license. */
const FREESOUND_GROUPS = ["cc0", "by"] as const;

/** A Freesound license value: a deed URL, or the plain name (which names no version, so CC BY stays unknown). */
export function freesoundLicense(value: unknown): AudioLicense | undefined {
	if (typeof value !== "string") return undefined;
	if (value.trim() === FILTER_NAMES.cc0) return licenseFromCode("cc0", "1.0");
	return licenseFromUrl(value);
}

export class FreesoundProvider extends AudioSearchProvider {
	readonly id = "freesound";
	readonly label = "Freesound";
	override readonly description =
		"내 Freesound 키로 쓰는 무료 소리 검색입니다. 미리듣기 품질 mp3로 받습니다.";
	readonly keyName = "FREESOUND_API_KEY";
	readonly termsUrl = "https://freesound.org/help/tos_api/";
	protected override readonly defaultBaseUrl = "https://freesound.org";

	protected mediaHostAllowed(url: URL): boolean {
		return url.hostname === FREESOUND_MEDIA_HOST;
	}

	protected async authHeaders(): Promise<Record<string, string>> {
		return { authorization: `Token ${this.requiredKey()}` };
	}

	async search(
		req: AudioSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchPage> {
		checkSearchRequest(req);
		const wanted = FREESOUND_GROUPS.filter((g) => req.licenses.includes(g));
		if (wanted.length === 0)
			return { items: [], page: req.page, page_count: 0, total: 0, dropped: 0 };
		const licenses = wanted.map((l) => `license:"${FILTER_NAMES[l]}"`);
		const filter = [
			licenses.length > 1 ? `(${licenses.join(" OR ")})` : licenses[0],
			...(req.kind === "any" ? [] : [`duration:${DURATIONS[req.kind]}`]),
		].join(" AND ");
		const q = new URLSearchParams({
			query: req.query.trim(),
			filter,
			fields: FIELDS,
			page: String(req.page),
			page_size: String(FREESOUND_PAGE_SIZE),
		});
		const body = (await this.getJson(`/apiv2/search/?${q}`, ctx.signal)) as {
			count?: unknown;
			results?: unknown;
		};
		if (!Array.isArray(body.results))
			throw new ProviderError(
				"bad_result",
				"Freesound 응답에 결과 목록이 없습니다",
			);
		const items: AudioSearchItem[] = [];
		for (const raw of body.results) {
			const item = this.item(raw, req);
			if (item) items.push(item);
		}
		const total = typeof body.count === "number" ? body.count : null;
		return {
			items,
			page: req.page,
			page_count:
				total === null ? null : Math.ceil(total / FREESOUND_PAGE_SIZE),
			total,
			dropped: body.results.length - items.length,
		};
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchItem | undefined> {
		if (!/^[1-9]\d{0,15}$/.test(id))
			throw new ProviderError("bad_request", "a Freesound id is a number");
		const q = new URLSearchParams({ fields: FIELDS });
		const raw = await this.getItem(`/apiv2/sounds/${id}/?${q}`, ctx.signal);
		const item =
			raw === undefined ? undefined : this.item(raw, ANY_AUDIO_REQUEST);
		return item?.id === id ? item : undefined;
	}

	item(raw: unknown, req: AudioSearchRequest): AudioSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const license = freesoundLicense(r.license);
		if (!allowedLicense(license, req.licenses)) return undefined;
		const id =
			typeof r.id === "number" && Number.isSafeInteger(r.id) && r.id > 0
				? String(r.id)
				: undefined;
		const username = plainText(r.username, 120);
		const previews = (r.previews ?? {}) as { [key: string]: unknown };
		const media = httpsUrl(previews["preview-hq-mp3"]);
		const page = httpsUrl(r.url);
		if (!id || !username || !media || !page) return undefined;
		const title = plainText(r.name) || id;
		const seconds =
			typeof r.duration === "number" && r.duration > 0 ? r.duration : null;
		return {
			source: this.id,
			id,
			title,
			author: username,
			author_url: `https://freesound.org/people/${encodeURIComponent(username)}/`,
			duration_ms: seconds === null ? null : Math.round(seconds * 1000),
			license,
			attribution_text: attributionText(title, username, license, page),
			source_url: page,
			preview_url: httpsUrl(previews["preview-lq-mp3"]) ?? media,
			media_url: media,
			preview_only: true,
			via: null,
			kind: seconds === null ? null : seconds < 30 ? "sfx" : "bgm",
			file_type: "mp3",
		};
	}
}
