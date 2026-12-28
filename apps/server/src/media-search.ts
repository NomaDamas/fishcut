// What 소리 검색 (audio-search.ts) and 사진과 영상 검색 (visual-search.ts) share on the daemon: the list of search
// sources with their key state, the recent results a fetch job reads (so it fetches exactly what this daemon found),
// a short preview cache, the error mapping and a byte answer with one `Range`. Search is a metadata call made in the
// daemon process; the file itself is fetched by a worker job. The browser never calls a source: it reads the
// daemon's routes, and the daemon reads the source.
//
// Caching stays short-lived on purpose (the sources' terms forbid mirrors): results 30 minutes and 1000 items,
// previews 10 minutes and 64 MiB, both in memory only, gone with the daemon. A source that must keep answers longer
// (Pixabay: 24 hours) does that itself (packages/core/providers/media-search.ts `answerTtlMs`).
import {
	type Json,
	LICENSE_GROUPS,
	type LicenseGroup,
} from "@fishcut/core/kernel";
import {
	apiKeySpec,
	BRAND_VARIANTS,
	type BrandVariant,
	DEFAULT_LICENSES,
	keyLook,
	type MediaSearchItem,
	type MediaSearchProvider,
	ProviderError,
} from "@fishcut/core/providers";
import { apiError, badParams } from "./errors.ts";
import { FILE_CSP } from "./files.ts";

const ITEM_TTL_MS = 30 * 60 * 1000;
const ITEM_CAP = 1000;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const PREVIEW_CAP_BYTES = 64 * 1024 * 1024;

export interface SearchSource {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	/** Works with no key: the source a screen starts on. */
	readonly default: boolean;
	readonly key_required: boolean;
	readonly key_present: boolean;
	/** Keys this source reads, by name (packages/core/providers/api-keys.json). */
	readonly key_names: readonly string[];
	/** Where a person gets a key (the `url` of the first key name). */
	readonly signup_url: string | null;
	readonly terms_url: string;
	/** The source's terms ask for its logo next to its results (Coverr): the screen loads it from `.../brand/:source/:variant`. */
	readonly brand_logo: boolean;
}

/** A ProviderError as the HTTP error the routes answer. */
export function searchFailure(error: unknown): never {
	if (!(error instanceof ProviderError)) throw error;
	const status =
		error.code === "bad_request" ||
		error.code === "license_refused" ||
		error.code === "key_missing"
			? 400
			: error.code === "not_found"
				? 404
				: error.code === "rate_limited"
					? 429
					: error.code === "real_call_blocked"
						? 403
						: 502;
	throw apiError(status, error.code, error.message, {
		retryable: error.retryable,
		...(error.retryAfter ? { details: { retry_after: error.retryAfter } } : {}),
	});
}

/** The `licenses` query: families of LICENSE_GROUPS, every allowed family when empty. */
export function parseLicenses(raw: string | null): LicenseGroup[] {
	if (raw === null || raw === "") return [...DEFAULT_LICENSES];
	const list = [...new Set(raw.split(",").map((s) => s.trim()))];
	if (list.some((l) => !(LICENSE_GROUPS as readonly string[]).includes(l)))
		throw badParams(
			`licenses are one or more of ${LICENSE_GROUPS.join(", ")}; ND licenses are never searched, and NC only comes from Coverr's API`,
		);
	return list as LicenseGroup[];
}

/** The license and source fields every public result carries. */
export function publicItemBase(item: MediaSearchItem): { [key: string]: Json } {
	return {
		source: item.source,
		id: item.id,
		title: item.title,
		author: item.author,
		author_url: item.author_url,
		license_group: item.license.group,
		license_id: item.license.id,
		license_label: item.license.label,
		license_url: item.license.url,
		license_credit: item.license.credit,
		license_commercial: item.license.commercial,
		license_condition: item.license.condition ?? null,
		attribution_text: item.attribution_text,
		source_url: item.source_url,
		via: item.via,
		preview_only: item.preview_only,
	};
}

export abstract class SearchService<
	I extends MediaSearchItem,
	P extends MediaSearchProvider<I>,
> {
	readonly #items = new Map<string, { item: I; at: number }>();
	readonly #previews = new Map<
		string,
		{ bytes: Uint8Array; type: string; at: number }
	>();
	readonly #brands = new Map<
		string,
		{ bytes: Uint8Array; type: string; at: number }
	>();
	#previewBytes = 0;

	constructor(protected readonly now: () => number = Date.now) {}

	/** The registered providers of this search, in registry order. */
	protected abstract providers(): P[];
	/** "sound search source", "picture and video search source": how errors name a source. */
	protected abstract readonly noun: string;

	provider(id: string): P {
		const p = this.providers().find((x) => x.id === id);
		if (!p)
			throw apiError(
				404,
				"unknown_source",
				`"${id}" is not a ${this.noun} (${this.providers()
					.map((x) => x.id)
					.join(", ")})`,
			);
		return p;
	}

	protected sourceOf(p: P): SearchSource {
		const names = p.keyNames;
		return {
			id: p.id,
			label: p.label,
			description: p.description,
			default: !p.keyRequired,
			key_required: p.keyRequired,
			key_present: keyLook(() => p.keyPresent()).present,
			key_names: names,
			signup_url: names[0] ? (apiKeySpec(names[0])?.url ?? null) : null,
			terms_url: p.termsUrl,
			brand_logo: p.hasBrandLogo,
		};
	}

	/** The source a search uses when none is named: the first one that needs no key. */
	defaultSource(): string {
		const p = this.providers().find((x) => !x.keyRequired);
		if (!p)
			throw apiError(
				404,
				"unknown_source",
				`no ${this.noun} works without a key`,
			);
		return p.id;
	}

	/** A result this daemon found in the last 30 minutes, or undefined. */
	item(source: string, id: string): I | undefined {
		this.#expire();
		return this.#items.get(`${source}\0${id}`)?.item;
	}

	protected remember(item: I): void {
		const key = `${item.source}\0${item.id}`;
		this.#items.delete(key);
		this.#items.set(key, { item, at: this.now() });
		while (this.#items.size > ITEM_CAP) {
			const oldest = this.#items.keys().next().value;
			if (oldest === undefined) break;
			this.#items.delete(oldest);
		}
	}

	/** A recent result's preview bytes, read once by `load` and kept 10 minutes. */
	protected async cachedPreview(
		source: string,
		id: string,
		which: string,
		load: (item: I) => Promise<{ bytes: Uint8Array; type: string }>,
	): Promise<{ bytes: Uint8Array; type: string }> {
		this.#expire();
		const key = `${source}\0${id}\0${which}`;
		const hit = this.#previews.get(key);
		if (hit) return hit;
		const item = this.item(source, id);
		if (!item)
			throw apiError(
				404,
				"search_again",
				"this result is not in the recent search results; search again",
			);
		let got: { bytes: Uint8Array; type: string };
		try {
			got = await load(item);
		} catch (error) {
			return searchFailure(error);
		}
		this.#previews.set(key, { ...got, at: this.now() });
		this.#previewBytes += got.bytes.length;
		for (const [k, v] of this.#previews) {
			if (this.#previewBytes <= PREVIEW_CAP_BYTES) break;
			this.#previews.delete(k);
			this.#previewBytes -= v.bytes.length;
		}
		return got;
	}

	/** A source's logo file (a few KB, kept 10 minutes in memory), read from the source's official address when asked. */
	async brand(
		source: string,
		variant: string,
		signal?: AbortSignal,
	): Promise<{ bytes: Uint8Array; type: string }> {
		const p = this.provider(source);
		if (!p.hasBrandLogo)
			throw apiError(404, "no_brand_logo", `${source} shows no logo`);
		if (!(BRAND_VARIANTS as readonly string[]).includes(variant))
			throw badParams(`variant is one of ${BRAND_VARIANTS.join(", ")}`);
		this.#expire();
		const key = `${source}\0${variant}`;
		const hit = this.#brands.get(key);
		if (hit) return hit;
		let got: { bytes: Uint8Array; type: string };
		try {
			got = await p.brandLogo(
				variant as BrandVariant,
				signal ? { signal } : {},
			);
		} catch (error) {
			return searchFailure(error);
		}
		this.#brands.set(key, { ...got, at: this.now() });
		return got;
	}

	/** `.../brand/<source>/<variant>` of either search, `source` and `variant` as they stand in the URL. */
	async brandResponse(
		req: Request,
		source: string,
		variant: string,
	): Promise<Response> {
		const got = await this.brand(
			decodeURIComponent(source),
			decodeURIComponent(variant),
			req.signal,
		);
		return mediaBytesResponse(
			req,
			got.bytes,
			got.type,
			"image",
			"image/svg+xml",
		);
	}

	#expire(): void {
		const now = this.now();
		for (const [k, v] of this.#brands)
			if (now - v.at > PREVIEW_TTL_MS) this.#brands.delete(k);
		for (const [k, v] of this.#items)
			if (now - v.at > ITEM_TTL_MS) this.#items.delete(k);
		for (const [k, v] of this.#previews)
			if (now - v.at > PREVIEW_TTL_MS) {
				this.#previews.delete(k);
				this.#previewBytes -= v.bytes.length;
			}
	}
}

/** Bytes as a media answer, with one `Range` the way <audio> and <video> ask for it. */
export function mediaBytesResponse(
	req: Request,
	bytes: Uint8Array,
	type: string,
	family: "audio" | "image" | "video",
	fallback: string,
): Response {
	const headers: Record<string, string> = {
		"content-type": new RegExp(`^${family}/[\\w.+-]+$`).test(type)
			? type
			: fallback,
		"accept-ranges": "bytes",
		"cache-control": "private, max-age=600",
		"x-content-type-options": "nosniff",
		"content-security-policy": FILE_CSP,
	};
	const size = bytes.length;
	const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range")?.trim() ?? "");
	if (m && (m[1] !== "" || m[2] !== "")) {
		const start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
		const end =
			m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
		if (start > end || start >= size)
			return new Response(null, {
				status: 416,
				headers: { ...headers, "content-range": `bytes */${size}` },
			});
		return new Response(
			new Blob([bytes.slice(start, end + 1) as Uint8Array<ArrayBuffer>]),
			{
				status: 206,
				headers: {
					...headers,
					"content-range": `bytes ${start}-${end}/${size}`,
				},
			},
		);
	}
	return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
		headers,
	});
}
