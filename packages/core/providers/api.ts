// Base for providers that call a remote service (Typecast, ElevenLabs, OpenRouter, Gemini). A subclass names its key, its
// default address and implements a capability with `send`. The base owns what must be the same everywhere:
//   - the key comes only from the key reader (keychain, then the same-name environment variable; keys.ts) and is
//     handed to nothing but the request header; a message that could carry a server's echo is scrubbed
//   - a paid provider refuses a call unless the job allowed it (RunContext.allowPaid, set by the worker when the job
//     chose this provider on purpose; a default never picks an API model)
//   - failures are told apart: a clear rejection (bad request, bad key, no credits) is final, rate limiting may be
//     tried again, and anything that may have been billed (a server error, a dropped connection) is NOT retryable
//   - FISHCUT_API_FAKE_ONLY=1 (the tests) refuses any address that is not this machine, so a test can never reach a
//     real service
import { createHash } from "node:crypto";
import type { ModelEntry } from "./catalog.ts";
import { safeExternalText } from "./error-text.ts";
import { answerBytes, answerShape, connectionText } from "./external.ts";
import {
	createKeyReader,
	defaultKeyStore,
	type KeyReader,
	type KeyStore,
	keyFingerprint,
	scrubSecrets,
	valueFingerprint,
} from "./keys.ts";
import { Provider, ProviderError, type RunContext } from "./provider.ts";

export interface ApiRunOptions {
	/** The person allowed a paid call for this run (approval is outside the document). */
	readonly allowPaid?: boolean;
	/** Reads a secret by name; undefined when missing. */
	readonly keys?: KeyReader;
}

export interface ApiProviderOptions {
	readonly keys?: KeyReader;
	/** Address of the service (tests point it at a local fake server). */
	readonly baseUrl?: string;
	readonly fetch?: typeof fetch;
	readonly env?: NodeJS.ProcessEnv;
}

/** The audio type of these bytes by their first bytes (MP3, WAV, Ogg, FLAC, MP4/AAC), or undefined when they are not audio. */
export function sniffAudio(b: Uint8Array): string | undefined {
	const is = (at: number, text: string) =>
		[...text].every((c, i) => b[at + i] === c.charCodeAt(0));
	if (b.length < 12) return undefined;
	if (is(0, "ID3") || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0))
		return "audio/mpeg";
	if (is(0, "RIFF") && is(8, "WAVE")) return "audio/wav";
	if (is(0, "OggS")) return "audio/ogg";
	if (is(0, "fLaC")) return "audio/flac";
	if (is(4, "ftyp")) return "audio/mp4";
	return undefined;
}
/** The longest voice sample taken, bytes (Typecast's are about 1 MB). */
export const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
export const FAKE_ONLY_ENV = "FISHCUT_API_FAKE_ONLY";
/** `FISHCUT_API_BASE_<PROVIDER ID in capitals, dashes as underscores>` replaces a provider's address (tests). */
export const apiBaseEnv = (id: string): string =>
	`FISHCUT_API_BASE_${id.toUpperCase().replaceAll("-", "_")}`;

const LOCAL_HOST = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

/** Is this address this machine (the only place a test may call)? */
export const isLocalAddress = (url: string): boolean => LOCAL_HOST.test(url);

function retryDelay(raw: string | null): string | undefined {
	if (!raw) return undefined;
	if (/^\d{1,10}$/.test(raw)) return String(Number(raw));
	const date = Date.parse(raw);
	return Number.isFinite(date) ? new Date(date).toUTCString() : undefined;
}

export abstract class ApiProvider extends Provider {
	readonly runs = "api" as const;
	/** Name of the secret this provider needs, e.g. "TYPECAST_API_KEY" (a key of packages/core/providers/api-keys.json). */
	abstract readonly keyName: string;
	/** Does a call cost money? */
	abstract readonly paid: boolean;
	/** Does this service list a free sample address per voice (`preview_url`)? Then it names who may serve it. */
	readonly hasVoicePreviews: boolean = false;
	/** Is this address a place the service keeps its samples? A provider that has voice previews overrides it. */
	protected previewAddressAllowed(_url: URL): boolean {
		return false;
	}
	/** Headers a sample request carries. None by default: a sample address is public and no key goes with it. */
	protected previewHeaders(): { readonly [name: string]: string } {
		return {};
	}
	/** The most bytes read from a sample answer. A service that wraps the audio (Inworld: base64 in JSON) raises it. */
	protected readonly previewReadLimit: number = PREVIEW_MAX_BYTES;
	/** The audio inside a sample answer; the answer's own bytes by default. Throws a ProviderError when it holds none. */
	protected previewAudio(answer: Uint8Array): Uint8Array {
		return answer;
	}
	/** False: the service answers without a key and the key only raises its limits (소리 검색's Openverse). */
	readonly keyRequired: boolean = true;
	/** Where the service lives. */
	protected readonly defaultBaseUrl: string = "";

	/** The service's own name for the request's model (`params.api_model`); a model without one cannot be called. */
	protected apiModel(req: { readonly model: ModelEntry }): string {
		const model = req.model.params.api_model;
		if (typeof model !== "string")
			throw new ProviderError(
				"bad_request",
				`model ${req.model.id} has no params.api_model`,
			);
		return model;
	}

	readonly #keys: KeyReader;
	/** The store the default reader reads; undefined when a reader was handed in (tests). */
	readonly #store: KeyStore | undefined;
	readonly #fetch: typeof fetch;
	readonly #baseUrl: string | undefined;
	readonly #env: NodeJS.ProcessEnv;

	constructor(options: ApiProviderOptions = {}) {
		super();
		this.#env = options.env ?? process.env;
		this.#store = options.keys ? undefined : defaultKeyStore(this.#env);
		this.#keys = options.keys ?? createKeyReader(this.#env, this.#store);
		this.#fetch = options.fetch ?? fetch;
		this.#baseUrl = options.baseUrl;
	}

	/** The address calls go to: the option, then the environment override, then the service's own. */
	get baseUrl(): string {
		return (
			this.#baseUrl ??
			this.#env[apiBaseEnv(this.id)] ??
			this.defaultBaseUrl
		).replace(/\/+$/, "");
	}

	/**
	 * Is the key there? The store reuses a recent lookup (KEY_LOOKUP_TTL_MS, #1255): model and provider listings ask
	 * this for every API provider, and each keychain read stops the daemon's event loop.
	 */
	keyPresent(): boolean {
		return this.hasKey(this.keyName);
	}

	/** Is the secret `name` there (a non-empty value, store then environment)? Reuses a recent lookup; never the value. */
	protected hasKey(name: string): boolean {
		return this.#keyFingerprint(name) !== undefined;
	}

	/** A secret by name for a header built right now; undefined when missing. Never kept, logged or returned. */
	protected readKey(name: string): string | undefined {
		return this.#keys(name);
	}

	/** The fetch this provider calls (tests hand in their own). */
	protected get http(): typeof fetch {
		return this.#fetch;
	}

	override discoveryRevision(): string {
		return createHash("sha256")
			.update(`${this.baseUrl}\0${this.#keyFingerprint(this.keyName) ?? ""}`)
			.digest("hex");
	}
	/** The fingerprint of the secret a call would send (a reused lookup, never the value). */
	#keyFingerprint(name: string): string | undefined {
		if (this.#store) return keyFingerprint(name, this.#env, this.#store);
		const v = this.#keys(name);
		return v === undefined ? undefined : valueFingerprint(v);
	}
	protected get metadataFakeOnly(): boolean {
		return this.#env[FAKE_ONLY_ENV] === "1";
	}
	/** Account-consistent sequence for multi-request metadata discovery. */
	protected metadataSession(
		signal: AbortSignal,
		authHeader: string,
		prefix = "",
	) {
		const revision = this.discoveryRevision();
		return async (path: string): Promise<unknown> => {
			const check = () => {
				if (revision !== this.discoveryRevision())
					throw new ProviderError(
						"credentials_changed",
						"목록 조회 중 연결 정보가 바뀌었습니다",
					);
			};
			check();
			const result = await this.metadata(path, signal, authHeader, prefix);
			check();
			return result;
		};
	}
	/** Read-only metadata endpoint. Never uses send() or opens its paid generation gate. */
	protected async metadata(
		path: string,
		signal: AbortSignal,
		authHeader: string,
		prefix = "",
	): Promise<unknown> {
		const key = this.#keys(this.keyName);
		if (!key)
			throw new ProviderError("key_missing", `${this.keyName} is not set`);
		const url = `${this.baseUrl}${path}`;
		if (this.metadataFakeOnly && !isLocalAddress(url))
			throw new ProviderError(
				"real_call_blocked",
				"metadata test refuses a remote service",
			);
		let response: Response;
		try {
			response = await this.#fetch(url, {
				method: "GET",
				headers: { [authHeader]: `${prefix}${key}` },
				signal,
				redirect: "error",
			});
		} catch (error) {
			throw new ProviderError(
				signal.aborted ? "timeout" : "unreachable",
				connectionText("목록 서비스에 연결할 수 없습니다", error),
			);
		}

		if (!response.ok)
			throw new ProviderError(
				response.status === 401 || response.status === 403
					? "key_rejected"
					: response.status === 429
						? "rate_limited"
						: response.status === 404
							? "metadata_unsupported"
							: "unreachable",
				`목록 요청 실패 (HTTP ${response.status})`,
				response.status === 429,
				response.status === 429
					? retryDelay(response.headers.get("retry-after"))
					: undefined,
			);
		const raw = (
			await answerBytes(response, signal, 4 * 1024 * 1024, {
				code: "bad_metadata",
				large: "목록 응답이 너무 큽니다",
				lost: (error) =>
					connectionText("목록 응답을 끝까지 읽을 수 없습니다", error),
			})
		).toString("utf8");
		try {
			return JSON.parse(scrubSecrets(raw, [key]));
		} catch {
			throw new ProviderError(
				"bad_metadata",
				`목록 응답 형식이 올바르지 않습니다 (${answerShape(response, raw)})`,
			);
		}
	}

	/**
	 * Is this a place a voice sample may be read from? The address itself when it is, else undefined. Never a name or
	 * password in it. This provider's own address (`baseUrl`, the fake service in tests) is the only local address; any
	 * other loopback or private address is refused so a tampered list cannot make the daemon call a local service.
	 * Otherwise https at a host the provider names (`previewAddressAllowed`). In a fake-only test run nothing else is allowed.
	 */
	previewAddress(raw: string): string | undefined {
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			return undefined;
		}
		if (url.username || url.password) return undefined;
		const own =
			isLocalAddress(url.href) && url.origin === new URL(this.baseUrl).origin;
		const ok = this.metadataFakeOnly
			? own
			: own ||
				(url.protocol === "https:" &&
					!isLocalAddress(url.href) &&
					this.previewAddressAllowed(url));
		return ok ? url.href : undefined;
	}

	/**
	 * One voice sample (미리듣기), a plain GET of an address the service's own voice list gave. No key goes with it
	 * (unless the service's samples are an authenticated call, `previewHeaders`), the host must be one the provider names (never an open proxy), a redirect is an error, and the answer must be
	 * audio of a bounded size. Never uses send(): it is not a paid call and cannot open the paid gate.
	 */
	async fetchVoicePreview(
		address: string,
		signal: AbortSignal,
	): Promise<{ bytes: Uint8Array; type: string }> {
		const checked = this.previewAddress(address);
		if (!checked)
			throw new ProviderError(
				"bad_preview",
				"허용되지 않은 미리듣기 주소입니다",
			);
		const url = new URL(checked);
		let response: Response;
		try {
			const headers = this.previewHeaders();
			response = await this.#fetch(url, {
				method: "GET",
				signal,
				redirect: "error",
				...(Object.keys(headers).length ? { headers } : {}),
			});
		} catch (error) {
			throw new ProviderError(
				signal.aborted ? "timeout" : "unreachable",
				connectionText("미리듣기 서비스에 연결할 수 없습니다", error),
			);
		}
		if (!response.ok)
			throw new ProviderError(
				[403, 404, 410].includes(response.status)
					? "preview_gone"
					: "unreachable",
				`미리듣기 요청 실패 (HTTP ${response.status})`,
			);
		const bytes = this.previewAudio(
			await answerBytes(response, signal, this.previewReadLimit, {
				code: "bad_preview",
				large: "미리듣기 응답이 너무 큽니다",
				lost: () => "미리듣기 응답을 끝까지 읽을 수 없습니다",
			}),
		);
		if (bytes.length > PREVIEW_MAX_BYTES)
			throw new ProviderError("bad_preview", "미리듣기 응답이 너무 큽니다");
		// the header cannot be trusted (ElevenLabs' bucket answers `text/plain` for MP3): the bytes say what it is
		const type = sniffAudio(bytes);
		if (!type)
			throw new ProviderError("bad_preview", "미리듣기 응답이 소리가 아닙니다");
		return { bytes, type };
	}

	/** The key for a call, after the paid-call gate. `options.keys` replaces the provider's own reader. */
	protected key(options: ApiRunOptions): string {
		if (this.paid && !options.allowPaid)
			throw new ProviderError(
				"paid_call_not_allowed",
				`${this.id} is a paid provider; the caller did not allow a paid call`,
			);
		const key = (options.keys ?? this.#keys)(this.keyName);
		if (!key)
			throw new ProviderError(
				"key_missing",
				`${this.id} needs ${this.keyName} (the keychain item or the environment variable of that name)`,
			);
		return key;
	}

	/**
	 * One HTTP call. `headers` is a function of the key so the value never lives in a variable the caller can log.
	 * Returns the response of a 2xx answer; anything else is a ProviderError with a scrubbed message.
	 */
	protected async send(
		path: string,
		ctx: RunContext,
		build: (key: string) => {
			readonly headers: { readonly [name: string]: string };
			readonly body: string;
		},
	): Promise<Response> {
		const key = this.key({ allowPaid: ctx.allowPaid, keys: undefined });
		const url = `${this.baseUrl}${path}`;
		if (this.#env[FAKE_ONLY_ENV] === "1" && !LOCAL_HOST.test(url))
			throw new ProviderError(
				"real_call_blocked",
				`${FAKE_ONLY_ENV}=1: ${this.id} would call ${new URL(url).host}, not this machine`,
			);
		const secret = [key];
		const { headers, body } = build(key);
		let res: Response;
		try {
			res = await this.#fetch(url, {
				method: "POST",
				redirect: "error",
				headers,
				body,
				...(ctx.signal ? { signal: ctx.signal } : {}),
			});
		} catch (error) {
			if (ctx.signal?.aborted)
				throw new ProviderError(
					"canceled",
					`${this.id}: the call was canceled`,
				);
			// the request may have reached the service: it may have been billed, so it is not tried again
			throw new ProviderError(
				"billing_unknown",
				scrubSecrets(
					`${this.id}: no answer (${safeExternalText(error)}); it is not known whether the call was billed, so it is not repeated`,
					secret,
				),
			);
		}
		if (res.ok) return res;
		const echo = safeExternalText(
			scrubSecrets((await res.text()).slice(0, 300), secret),
			240,
		);
		const what = `${this.id}: ${res.status}${echo ? ` ${echo}` : ""}`;
		if (res.status === 401 || res.status === 403)
			throw new ProviderError(
				"key_rejected",
				`${what} (the service did not accept ${this.keyName})`,
			);
		if (res.status === 402)
			throw new ProviderError("credits", `${what} (no credits left)`);
		if (res.status === 429) throw new ProviderError("rate_limited", what, true);
		if (res.status >= 400 && res.status < 500)
			throw new ProviderError("bad_request", what);
		throw new ProviderError(
			"billing_unknown",
			`${what}; it is not known whether the call was billed, so it is not repeated`,
		);
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		return !this.keyRequired || this.keyPresent()
			? { ok: true }
			: { ok: false, reason: `${this.id}: ${this.keyName} is not set` };
	}
}
