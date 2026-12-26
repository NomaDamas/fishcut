// What 소리 검색 (audio/search.ts) and 사진과 영상 검색 (visual-search/search.ts) share: a provider searches one free
// online source through its official API and fetches one picked item into a file with its 출처 기록
// (kernel/license.ts SourceRecord). The base class owns what must be the same for every source of either kind:
//   - licenses are decided here, not by the source: each source's license strings are mapped explicitly to the
//     allowed licenses (kernel/license.ts ALLOWED_LICENSES: CC0, public domain, CC BY, CC BY-SA, site
//     licenses, and the Coverr API's non-commercial license); other NC, ND, sampling and anything unknown are dropped
//     even when the source returns them; the default is every allowed family, a request may narrow it
//   - the key (when a source has one) goes only to the service's own address; preview and media files are read from
//     the hosts a source allows, over https, with no key, no redirects and a size limit
//   - a source whose terms ask for cached answers (Pixabay: 24 hours) keeps them in memory for that long
//   - nothing is paid and nothing is retried on its own; a 429 says when to try again
import { writeFileSync } from "node:fs";
import {
	ALLOWED_LICENSES,
	LICENSE_GROUPS,
	type LicenseGroup,
	type LicenseInfo,
	licenseGroupOf,
	type SourceRecord,
} from "../kernel/index.ts";
import { ApiProvider, isLocalAddress } from "./api.ts";
import { answerBytes, answerShape, connectionText } from "./external.ts";
import { scrubSecrets } from "./keys.ts";
import { ProviderError, type RunContext } from "./provider.ts";

export const MAX_QUERY = 200;
export const MAX_PAGE = 50;
/** The product's name on every request; Wikimedia's hosts ask clients to say who they are. */
export const MEDIA_SEARCH_USER_AGENT =
	"Fishcut (+https://fishcut.nomadamas.org/)";
const TIMEOUT_MS = 20_000;
const ANSWER_LIMIT = 4 * 1024 * 1024;
const CACHE_CAP = 500;

/** A 429 of the service or of a file host, with the seconds its `Retry-After` says when it says any. */
function rateLimited(message: string, res: Response): ProviderError {
	const after = res.headers.get("retry-after");
	return new ProviderError(
		"rate_limited",
		message,
		true,
		after && /^\d{1,10}$/.test(after) ? after : undefined,
	);
}

/** The allowed license with this id (ALLOWED_LICENSES), or undefined. */
export function licenseById(id: string): LicenseInfo | undefined {
	return Object.hasOwn(ALLOWED_LICENSES, id) ? ALLOWED_LICENSES[id] : undefined;
}

/**
 * The license of a Creative Commons code and version (Openverse's `license`, `license_version`): `cc0`, `pdm` (the
 * Public Domain Mark), `by` and `by-sa`. Every other code (by-nc, by-nd, sampling+, ...) is unknown.
 */
export function licenseFromCode(
	code: string,
	version: string | null | undefined,
): LicenseInfo | undefined {
	const c = code.trim().toLowerCase();
	const v = (version ?? "").trim();
	if (c === "cc0" && (v === "" || v === "1.0")) return licenseById("CC0-1.0");
	if (c === "pdm" && (v === "" || v === "1.0"))
		return licenseById("LicenseRef-PDM-1.0");
	if (c === "by") return licenseById(`CC-BY-${v}`);
	if (c === "by-sa") return licenseById(`CC-BY-SA-${v}`);
	return undefined;
}

/** The license a creativecommons.org deed URL names; ported (country) versions and every other license are unknown. */
export function licenseFromUrl(raw: string): LicenseInfo | undefined {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return undefined;
	}
	if (url.hostname !== "creativecommons.org") return undefined;
	const path = url.pathname
		.replace(/\/+$/, "")
		.replace(/\/(?:deed|legalcode)(?:\.[a-z-]+)?$/i, "");
	const zero = /^\/publicdomain\/zero\/1\.0$/.exec(path);
	if (zero) return licenseFromCode("cc0", "1.0");
	if (/^\/publicdomain\/mark\/1\.0$/.test(path))
		return licenseFromCode("pdm", "1.0");
	const by = /^\/licenses\/(by|by-sa)\/(\d\.\d)$/.exec(path);
	return by ? licenseFromCode(by[1] as string, by[2]) : undefined;
}

/** Keep a license only when the request asked for its family; unknown never passes. */
export function allowedLicense(
	license: LicenseInfo | undefined,
	wanted: readonly LicenseGroup[],
): license is LicenseInfo {
	return (
		license !== undefined &&
		licenseGroupOf(license.id) === license.group &&
		wanted.includes(license.group)
	);
}

/** Title, author, source and license in one sentence (the TASL order Creative Commons recommends). */
export function attributionText(
	title: string,
	author: string,
	license: LicenseInfo,
	sourceUrl: string,
): string {
	const how =
		license.group === "cc0" || license.group === "pd"
			? "is marked with"
			: license.group === "site"
				? "is used under"
				: "is licensed under";
	return `"${title}" by ${author} ${how} ${license.label} (${license.url}). Source: ${sourceUrl}`;
}

/** One line of text from a source: no control characters, bounded. */
export function plainText(value: unknown, max = 200): string {
	if (typeof value !== "string") return "";
	return value
		.replace(/\p{Cc}+/gu, " ")
		.trim()
		.slice(0, max);
}

/** An https URL (or this machine's address in tests), or undefined. */
export function httpsUrl(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	try {
		const url = new URL(value);
		if (url.username || url.password) return undefined;
		if (url.protocol === "https:" || isLocalAddress(url.href)) return url.href;
	} catch {}
	return undefined;
}

/** The query, license and page checks every search request shares (the daemon routes and the providers). */
export function checkCommonRequest(req: {
	readonly query: string;
	readonly licenses: readonly LicenseGroup[];
	readonly page: number;
}): void {
	if (!req.query.trim() || req.query.length > MAX_QUERY)
		throw new ProviderError(
			"bad_request",
			`the query must be 1..${MAX_QUERY} characters`,
		);
	if (
		req.licenses.length === 0 ||
		req.licenses.some((l) => !(LICENSE_GROUPS as readonly string[]).includes(l))
	)
		throw new ProviderError(
			"bad_request",
			`licenses are one or more of ${LICENSE_GROUPS.join(", ")} (ND is never searched; NC only comes from Coverr's API)`,
		);
	if (!Number.isInteger(req.page) || req.page < 1 || req.page > MAX_PAGE)
		throw new ProviderError("bad_request", `page is 1..${MAX_PAGE}`);
}

/** The two files of a brand mark a source asks to be shown next to its results: for a dark page and for a light one. */
export const BRAND_VARIANTS = ["white", "dark"] as const;
export type BrandVariant = (typeof BRAND_VARIANTS)[number];

/** What every found item carries, whatever its medium. */
export interface MediaSearchItem {
	/** Provider id. */
	readonly source: string;
	/** The source's own id. */
	readonly id: string;
	readonly title: string;
	readonly author: string;
	readonly author_url: string | null;
	readonly license: LicenseInfo;
	readonly attribution_text: string;
	/** The item's page at its source. */
	readonly source_url: string;
	/** The file the daemon streams for a look or a listen before fetching (the browser never calls the source). */
	readonly preview_url: string;
	/** The file `fetch` writes. */
	readonly media_url: string;
	/** `media_url` is the source's smaller encoding, not the original upload. */
	readonly preview_only: boolean;
	/** Openverse: the site the item lives on; null for a direct source. */
	readonly via: string | null;
}

/** The source record a fetched item leaves on its asset. */
export function sourceRecord(
	item: MediaSearchItem,
	fetchedAt: Date,
): SourceRecord {
	return {
		source: item.source,
		source_id: item.id,
		source_url: item.source_url,
		title: item.title,
		author: item.author,
		author_url: item.author_url,
		license_id: item.license.id,
		license_url: item.license.url,
		attribution_text: item.attribution_text,
		fetched_at: fetchedAt.toISOString(),
		via: item.via,
		preview_only: item.preview_only,
	};
}

export abstract class MediaSearchProvider<
	I extends MediaSearchItem,
> extends ApiProvider {
	readonly paid = false;
	/** Page of the service's terms the README quotes; shown next to the source. */
	abstract readonly termsUrl: string;
	/** "오디오 파일", "사진, 영상 파일": how failures name the file. */
	protected abstract readonly fileNoun: string;
	/** How long an answer is kept for the same request (0: not kept). Pixabay's terms ask for 24 hours. */
	protected readonly answerTtlMs: number = 0;
	readonly #answers = new Map<string, { body: unknown; at: number }>();

	/** Every key this source reads, by name (api-keys.json); the first one's page is where a person gets them. */
	get keyNames(): readonly string[] {
		return this.keyName ? [this.keyName] : [];
	}

	/** Does this source's terms ask for its logo next to its results (Coverr)? `brandLogo` then reads it. */
	get hasBrandLogo(): boolean {
		return false;
	}

	/** The logo file, read from the source's official address at the moment it is shown; never stored. */
	brandLogo(
		_variant: BrandVariant,
		_ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }> {
		return Promise.reject(
			new ProviderError("bad_request", `${this.id} has no brand logo`),
		);
	}

	/** A source with no key at all (`keyName` ""): nothing to read, so nothing is looked up. */
	override keyPresent(): boolean {
		return this.keyName ? super.keyPresent() : false;
	}

	override discoveryRevision(): string {
		return this.keyName ? super.discoveryRevision() : this.baseUrl;
	}

	/** May this file be read for the item (preview or media)? The service's media hosts, https only. */
	protected abstract mediaHostAllowed(url: URL, item: I | undefined): boolean;

	/** The key for a call to the service, or `key_missing` that says where a person sets it. */
	protected requiredKey(): string {
		const key = this.readKey(this.keyName);
		if (!key)
			throw new ProviderError(
				"key_missing",
				`${this.id} needs ${this.keyName} (the keychain item or the environment variable of that name)`,
			);
		return key;
	}

	/** Headers for a call to the service itself (the key, when there is one). Never used for media files. */
	protected abstract authHeaders(
		signal: AbortSignal,
	): Promise<Record<string, string>>;

	/** Query parameters for a call to the service itself (Pixabay's `key`); never used for media files. */
	protected authQuery(): Record<string, string> {
		return {};
	}

	protected signal(outer?: AbortSignal): AbortSignal {
		return outer
			? AbortSignal.any([outer, AbortSignal.timeout(TIMEOUT_MS)])
			: AbortSignal.timeout(TIMEOUT_MS);
	}

	/** GET one item; a 404 is "no such item", not a failure. */
	protected async getItem(path: string, outer?: AbortSignal): Promise<unknown> {
		try {
			return await this.getJson(path, outer);
		} catch (error) {
			if (error instanceof ProviderError && error.code === "not_found")
				return undefined;
			throw error;
		}
	}

	/** GET a JSON answer from the service's own address (kept for `answerTtlMs` when the source asks for that). */
	protected async getJson(path: string, outer?: AbortSignal): Promise<unknown> {
		const now = Date.now();
		if (this.answerTtlMs > 0) {
			for (const [k, v] of this.#answers)
				if (now - v.at > this.answerTtlMs) this.#answers.delete(k);
			const hit = this.#answers.get(path);
			if (hit) return hit.body;
		}
		const extra = this.authQuery();
		const query = new URLSearchParams(extra).toString();
		const url = `${this.baseUrl}${path}${query ? `${path.includes("?") ? "&" : "?"}${query}` : ""}`;
		this.refuseRemoteInTests(url);
		const signal = this.signal(outer);
		const headers = await this.authHeaders(signal);
		// the header value and the bare key or token after its scheme (`Token <key>`, `Bearer <token>`), and query keys
		const secrets = [
			...Object.values(headers).flatMap((v) => [v, v.split(" ").at(-1) ?? v]),
			...Object.values(extra),
		];
		let res: Response;
		try {
			const http = this.http;
			res = await http(url, {
				method: "GET",
				headers: {
					...headers,
					accept: "application/json",
					"user-agent": MEDIA_SEARCH_USER_AGENT,
				},
				redirect: "error",
				signal,
			});
		} catch (error) {
			throw new ProviderError(
				outer?.aborted
					? "canceled"
					: signal.aborted
						? "timeout"
						: "unreachable",
				connectionText(`${this.label}에 연결할 수 없습니다`, error),
			);
		}
		if (!res.ok) throw this.failure(res);
		const raw = await this.readBounded(res, ANSWER_LIMIT, signal);
		const text = new TextDecoder().decode(raw);
		let body: unknown;
		try {
			body = JSON.parse(scrubSecrets(text, secrets));
		} catch {
			throw new ProviderError(
				"bad_result",
				`${this.label} 응답 형식이 올바르지 않습니다 (${answerShape(res, text)})`,
			);
		}
		if (this.answerTtlMs > 0) {
			this.#answers.set(path, { body, at: now });
			while (this.#answers.size > CACHE_CAP) {
				const oldest = this.#answers.keys().next().value;
				if (oldest === undefined) break;
				this.#answers.delete(oldest);
			}
		}
		return body;
	}

	protected failure(res: Response): ProviderError {
		const status = res.status;
		if (status === 401 || status === 403)
			return new ProviderError(
				"key_rejected",
				`${this.label}가 요청을 거절했습니다 (HTTP ${status})`,
			);
		if (status === 429)
			return rateLimited(
				`${this.label} 호출 한도에 걸렸습니다 (HTTP 429)`,
				res,
			);
		if (status === 404)
			return new ProviderError(
				"not_found",
				`${this.label}에 그런 항목이 없습니다 (HTTP 404)`,
			);
		if (status >= 400 && status < 500)
			return new ProviderError(
				"bad_request",
				`${this.label}가 요청을 받지 않았습니다 (HTTP ${status})`,
			);
		return new ProviderError(
			"unreachable",
			`${this.label} 서버 오류 (HTTP ${status})`,
			true,
		);
	}

	protected refuseRemoteInTests(url: string): void {
		if (this.metadataFakeOnly && !isLocalAddress(url))
			throw new ProviderError(
				"real_call_blocked",
				`FISHCUT_API_FAKE_ONLY=1: ${this.id} would call ${new URL(url).host}, not this machine`,
			);
	}

	/** Is this file URL one this item may be read from? Tests: only the fake service's own origin. */
	protected mediaUrl(raw: string, item: I | undefined): string {
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			throw new ProviderError(
				"bad_result",
				`${this.fileNoun} 주소가 올바르지 않습니다`,
			);
		}
		const local =
			isLocalAddress(url.href) && url.origin === new URL(this.baseUrl).origin;
		const ok =
			!url.username &&
			!url.password &&
			(this.metadataFakeOnly
				? local
				: local ||
					(url.protocol === "https:" && this.mediaHostAllowed(url, item)));
		if (!ok)
			throw new ProviderError(
				"bad_result",
				`허용되지 않은 곳의 ${this.fileNoun}을 거절했습니다 (${url.host})`,
			);
		return url.href;
	}

	/** Read a file with no key and no redirects; bounded. */
	protected async readMedia(
		raw: string,
		item: I | undefined,
		limit: number,
		outer?: AbortSignal,
	): Promise<{ bytes: Uint8Array; type: string }> {
		const target = this.mediaUrl(raw, item);
		const signal = AbortSignal.any([
			...(outer ? [outer] : []),
			AbortSignal.timeout(120_000),
		]);
		let res: Response;
		try {
			const http = this.http;
			res = await http(target, {
				method: "GET",
				headers: { "user-agent": MEDIA_SEARCH_USER_AGENT },
				redirect: "error",
				signal,
			});
		} catch (error) {
			throw new ProviderError(
				outer?.aborted
					? "canceled"
					: signal.aborted
						? "timeout"
						: "unreachable",
				connectionText(`${this.fileNoun}을 받을 수 없습니다`, error),
			);
		}
		if (!res.ok) {
			const message = `${this.fileNoun}을 받을 수 없습니다 (HTTP ${res.status})`;
			throw res.status === 429
				? rateLimited(message, res)
				: new ProviderError("bad_result", message);
		}
		const bytes = await this.readBounded(res, limit, signal);
		if (!bytes.length)
			throw new ProviderError("bad_result", `${this.fileNoun}이 비어 있습니다`);
		const type =
			(res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
		return { bytes, type };
	}

	protected async readBounded(
		res: Response,
		limit: number,
		signal: AbortSignal,
	): Promise<Uint8Array> {
		return new Uint8Array(
			await answerBytes(res, signal, limit, {
				code: "bad_result",
				large: "응답이 크기 제한을 넘었습니다",
				lost: (error) =>
					connectionText("응답을 끝까지 읽을 수 없습니다", error),
			}),
		);
	}

	/** Check the item, read its media file (bounded) into `out` and give its 출처 기록. */
	protected async fetchTo(
		item: I,
		out: string,
		limit: number,
		ctx: RunContext,
	): Promise<{
		path: string;
		bytes: number;
		type: string;
		record: SourceRecord;
	}> {
		this.checkItem(item);
		ctx.progress?.(0.1, `${this.label}에서 받는 중`);
		const got = await this.readMedia(item.media_url, item, limit, ctx.signal);
		writeFileSync(out, got.bytes);
		ctx.progress?.(0.9);
		return {
			path: out,
			bytes: got.bytes.length,
			type: got.type,
			record: sourceRecord(item, new Date()),
		};
	}

	/** An item must be this provider's and carry an allowed license, whoever hands it over. */
	protected checkItem(item: I): void {
		if (item.source !== this.id)
			throw new ProviderError(
				"bad_request",
				`the item is from ${item.source}, not ${this.id}`,
			);
		if (!allowedLicense(item.license, LICENSE_GROUPS))
			throw new ProviderError(
				"license_refused",
				"허용 라이선스가 아닌 파일은 받지 않습니다",
			);
	}
}
