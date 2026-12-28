// Openverse (https://api.openverse.org, `GET /v1/audio/`): the 소리 검색 source that works without a key. Optional
// registered credentials (OPENVERSE_CLIENT_ID + OPENVERSE_CLIENT_SECRET, client credentials grant at
// `POST /v1/auth_tokens/token/`) only raise the limits; the token goes to api.openverse.org and nowhere else.
// Terms and limits are in packages/core/providers/README.md ("소리 검색").
import { answerJson, connectionText } from "../external.ts";
import { keyLook } from "../keys.ts";
import {
	allowedLicense,
	attributionText,
	httpsUrl,
	licenseFromCode,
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

/** Openverse's anonymous limits (2026-11-15): 20 per page, 240 results deep for any query. */
export const OPENVERSE_PAGE_SIZE = 20;
export const OPENVERSE_MAX_PAGE = 240 / OPENVERSE_PAGE_SIZE;
/**
 * The sites Openverse lists audio from that Fishcut reads, with the only host each one's files may come from.
 * Jamendo is left out on purpose: its own API is for non-commercial use only (README "소리 검색").
 */
export const OPENVERSE_SOURCES: { readonly [source: string]: string } = {
	freesound: "cdn.freesound.org",
	wikimedia_audio: "upload.wikimedia.org",
};
/** Openverse lengths: shortest is under 30 s, short 30 s to 2 min, medium 2 to 10 min (measured 2026-11-15). */
const LENGTHS = { sfx: "shortest", bgm: "short,medium" } as const;
/** Categories that are speech, not 효과음 or BGM. */
const SPEECH = new Set(["pronunciation", "podcast", "audiobook", "news"]);

export const OPENVERSE_CLIENT_ID = "OPENVERSE_CLIENT_ID";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Openverse's license codes for the families it holds (it has no site license). */
const OPENVERSE_CODES: { readonly [group: string]: string } = {
	cc0: "cc0",
	pd: "pdm",
	by: "by",
	"by-sa": "by-sa",
};

export class OpenverseProvider extends AudioSearchProvider {
	readonly id = "openverse";
	readonly label = "Openverse";
	override readonly description =
		"키 없이 쓰는 공개 라이선스 소리 검색입니다(Freesound, Wikimedia Commons). 키를 등록하면 한도가 늘어납니다.";
	readonly keyName = "OPENVERSE_CLIENT_SECRET";
	override readonly keyRequired = false;
	readonly termsUrl = "https://docs.openverse.org/terms_of_service.html";
	protected override readonly defaultBaseUrl = "https://api.openverse.org";
	#token: { value: string; until: number; revision: string } | undefined;

	override get keyNames(): readonly string[] {
		return [OPENVERSE_CLIENT_ID, this.keyName];
	}

	/** Registered credentials are a pair; one alone is not used. */
	override keyPresent(): boolean {
		return this.hasKey(OPENVERSE_CLIENT_ID) && super.keyPresent();
	}

	protected mediaHostAllowed(url: URL, item: AudioSearchItem): boolean {
		return (
			item.via !== null &&
			Object.hasOwn(OPENVERSE_SOURCES, item.via) &&
			OPENVERSE_SOURCES[item.via] === url.hostname
		);
	}

	/** Bearer token from the registered credentials, cached until a minute before it ends; none without them. */
	protected async authHeaders(
		signal: AbortSignal,
	): Promise<Record<string, string>> {
		// the pair only raises the limit: a keychain that gives no answer leaves the search without it, as having none does
		if (!keyLook(() => this.keyPresent()).present) return {};
		const id = this.readKey(OPENVERSE_CLIENT_ID);
		const secret = this.readKey(this.keyName);
		if (!id || !secret) return {};
		const revision = this.discoveryRevision();
		if (
			this.#token &&
			this.#token.revision === revision &&
			this.#token.until > Date.now()
		)
			return { authorization: `Bearer ${this.#token.value}` };
		const url = `${this.baseUrl}/v1/auth_tokens/token/`;
		this.refuseRemoteInTests(url);
		let res: Response;
		try {
			const http = this.http;
			res = await http(url, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "client_credentials",
					client_id: id,
					client_secret: secret,
				}).toString(),
				redirect: "error",
				signal,
			});
		} catch (error) {
			throw new ProviderError(
				"unreachable",
				connectionText("Openverse 토큰을 받을 수 없습니다", error),
			);
		}
		if (!res.ok)
			throw res.status === 400 || res.status === 401 || res.status === 403
				? new ProviderError(
						"key_rejected",
						`Openverse가 ${OPENVERSE_CLIENT_ID}/${this.keyName}을 받지 않았습니다 (HTTP ${res.status})`,
					)
				: this.failure(res);
		const body = ((await answerJson(res, "bad_result", {
			bad: "Openverse 토큰 응답 형식이 올바르지 않습니다",
			lost: "Openverse 토큰 응답을 끝까지 받지 못했습니다",
		})) ?? {}) as { access_token?: unknown; expires_in?: unknown };
		if (
			typeof body.access_token !== "string" ||
			!/^[\w.~+/=-]{8,512}$/.test(body.access_token)
		)
			throw new ProviderError(
				"bad_result",
				"Openverse 토큰 응답 형식이 올바르지 않습니다",
			);
		const seconds =
			typeof body.expires_in === "number" ? body.expires_in : 3600;
		this.#token = {
			value: body.access_token,
			until: Date.now() + Math.max(0, seconds - 60) * 1000,
			revision,
		};
		return { authorization: `Bearer ${body.access_token}` };
	}

	override discoveryRevision(): string {
		return `${super.discoveryRevision()}:${this.hasKey(OPENVERSE_CLIENT_ID) ? "id" : "-"}`;
	}

	async search(
		req: AudioSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchPage> {
		checkSearchRequest(req);
		if (req.page > OPENVERSE_MAX_PAGE)
			throw new ProviderError(
				"bad_request",
				`Openverse shows ${OPENVERSE_MAX_PAGE} pages at most`,
			);
		const codes = req.licenses.flatMap((g) =>
			Object.hasOwn(OPENVERSE_CODES, g) ? [OPENVERSE_CODES[g] as string] : [],
		);
		if (codes.length === 0)
			return { items: [], page: req.page, page_count: 0, total: 0, dropped: 0 };
		const q = new URLSearchParams({
			q: req.query.trim(),
			license: codes.join(","),
			source: Object.keys(OPENVERSE_SOURCES).join(","),
			page: String(req.page),
			page_size: String(OPENVERSE_PAGE_SIZE),
			mature: "false",
		});
		if (req.kind !== "any") q.set("length", LENGTHS[req.kind]);
		const body = (await this.getJson(`/v1/audio/?${q}`, ctx.signal)) as {
			result_count?: unknown;
			page_count?: unknown;
			results?: unknown;
		};
		if (!Array.isArray(body.results))
			throw new ProviderError(
				"bad_result",
				"Openverse 응답에 결과 목록이 없습니다",
			);
		const items: AudioSearchItem[] = [];
		for (const raw of body.results) {
			const item = this.item(raw, req);
			if (item) items.push(item);
		}
		return {
			items,
			page: req.page,
			page_count:
				typeof body.page_count === "number"
					? Math.min(body.page_count, OPENVERSE_MAX_PAGE)
					: null,
			total: typeof body.result_count === "number" ? body.result_count : null,
			dropped: body.results.length - items.length,
		};
	}

	async lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchItem | undefined> {
		if (!UUID.test(id))
			throw new ProviderError("bad_request", "an Openverse id is a UUID");
		const raw = await this.getItem(`/v1/audio/${id}/`, ctx.signal);
		const item =
			raw === undefined ? undefined : this.item(raw, ANY_AUDIO_REQUEST);
		return item?.id === id ? item : undefined;
	}

	/** One result, or undefined when anything Fishcut needs is missing or not allowed. */
	item(raw: unknown, req: AudioSearchRequest): AudioSearchItem | undefined {
		if (!raw || typeof raw !== "object") return undefined;
		const r = raw as { [key: string]: unknown };
		const via = typeof r.source === "string" ? r.source : "";
		if (!Object.hasOwn(OPENVERSE_SOURCES, via)) return undefined;
		if (r.mature === true) return undefined;
		if (typeof r.category === "string" && SPEECH.has(r.category))
			return undefined;
		const license = licenseFromCode(
			typeof r.license === "string" ? r.license : "",
			typeof r.license_version === "string" ? r.license_version : null,
		);
		if (!allowedLicense(license, req.licenses)) return undefined;
		const id = typeof r.id === "string" && UUID.test(r.id) ? r.id : undefined;
		const media = httpsUrl(r.url);
		const page = httpsUrl(r.foreign_landing_url);
		const author = plainText(r.creator, 120);
		if (!id || !media || !page) return undefined;
		// CC BY and CC BY-SA need a name to credit; a CC0 item without one is still usable
		if (license.credit === "required" && !author) return undefined;
		const title = plainText(r.title) || id;
		const who = author || "unknown";
		const duration =
			typeof r.duration === "number" && r.duration > 0
				? Math.round(r.duration)
				: null;
		return {
			source: this.id,
			id,
			title,
			author: who,
			author_url: httpsUrl(r.creator_url) ?? null,
			duration_ms: duration,
			license,
			attribution_text: attributionText(title, who, license, page),
			source_url: page,
			preview_url: media,
			media_url: media,
			// Openverse links Freesound's preview mp3 (the original needs Freesound's own OAuth2 download)
			preview_only: via === "freesound",
			via,
			kind: duration === null ? null : duration < 30_000 ? "sfx" : "bgm",
			file_type:
				typeof r.filetype === "string"
					? plainText(r.filetype, 10) || null
					: null,
		};
	}
}
