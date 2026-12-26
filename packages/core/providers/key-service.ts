// The API keys as the settings page and `keys` show them (glossary 연결 확인): which keys are saved and where from, saving
// and removing one, and the FREE connection check. One data-driven check per key (api-keys.json `check`): a GET that
// costs no money, with the key in a header or a query parameter. The check reads the key through the key reader just
// before the request and puts it nowhere else: the answer holds a state and a short reason, never the key, the URL or
// the server's body. The last answer of each key stays in memory only (it dies with the daemon).
import { FAKE_ONLY_ENV, isLocalAddress } from "./api.ts";
import { connectionText } from "./external.ts";
import {
	API_KEY_NAMES,
	apiKeySpec,
	createKeyReader,
	defaultKeyStore,
	type KeyCheckSpec,
	type KeySource,
	type KeyStore,
	KeyStoreError,
	keySource,
} from "./keys.ts";

/** `FISHCUT_API_CHECK_URL_<KEY NAME>` replaces a key's check address (tests point it at a fake server on this machine). */
export const checkUrlEnv = (name: string): string =>
	`FISHCUT_API_CHECK_URL_${name}`;

export const CHECK_TIMEOUT_MS = 8000;

/**
 * connected: the service accepted the key. rejected: it said the key is wrong. unreachable: no answer or an unexpected one.
 * Keys with no free check are never "checked": they stay `registered` in the list.
 */
export type CheckState = "connected" | "rejected" | "unreachable";

export interface CheckResult {
	readonly state: CheckState;
	/** One short line for the row; never the key, the address or the server's text. */
	readonly message: string;
	/** ISO time of the call. */
	readonly checked_at: string;
}

/** How the row of one key reads: the badge is derived from `present`, `check` and `last`. */
export interface KeyRow {
	readonly name: string;
	readonly label: string;
	readonly use: { readonly ko: string; readonly en: string };
	readonly url: string;
	readonly present: boolean;
	readonly source: KeySource | null;
	/** Only a keychain item can be removed here; an environment variable is the shell's. */
	readonly removable: boolean;
	/** http: a free check exists; unsupported / sign_in: none, and `reason` says why. */
	readonly check: {
		readonly kind: "http" | "unsupported" | "sign_in";
		readonly note: string;
	};
	readonly last: CheckResult | null;
}

export interface KeyServiceOptions {
	readonly env?: NodeJS.ProcessEnv;
	readonly store?: KeyStore;
	readonly fetch?: typeof fetch;
	readonly timeoutMs?: number;
	readonly now?: () => Date;
}

export class KeyServiceError extends Error {
	constructor(
		readonly code:
			| "unknown_key"
			| "bad_params"
			| "keychain_unavailable"
			| "key_from_environment"
			| "key_missing",
		message: string,
	) {
		super(message);
	}
}

const noteOf = (spec: KeyCheckSpec | undefined): string => {
	if (!spec) return "";
	if (spec.kind === "http") return spec.note?.ko ?? "";
	return spec.reason.ko;
};

export class KeyService {
	readonly #env: NodeJS.ProcessEnv;
	readonly #store: KeyStore;
	readonly #fetch: typeof fetch;
	readonly #timeoutMs: number;
	readonly #now: () => Date;
	readonly #last = new Map<string, CheckResult>();

	constructor(options: KeyServiceOptions = {}) {
		this.#env = options.env ?? process.env;
		this.#store = options.store ?? defaultKeyStore(this.#env);
		this.#fetch = options.fetch ?? fetch;
		this.#timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
		this.#now = options.now ?? (() => new Date());
	}

	#known(name: string): void {
		if (!API_KEY_NAMES.includes(name))
			throw new KeyServiceError(
				"unknown_key",
				`"${name}" is not a key Fishcut knows (${API_KEY_NAMES.join(", ")})`,
			);
	}

	/** What the key store refuses, as this service's error. */
	#guard<T>(run: () => T): T {
		try {
			return run();
		} catch (error) {
			if (error instanceof KeyStoreError)
				throw new KeyServiceError(error.code, error.message);
			throw error;
		}
	}

	#source(name: string): KeySource | null {
		return this.#guard(() => keySource(name, this.#env, this.#store));
	}

	list(): KeyRow[] {
		return API_KEY_NAMES.map((name) => this.row(name));
	}

	row(name: string): KeyRow {
		this.#known(name);
		const spec = apiKeySpec(name);
		const source = this.#source(name);
		return {
			name,
			label: spec?.label ?? name,
			use: spec?.use ?? { ko: "", en: "" },
			url: spec?.url ?? "",
			present: source !== null,
			source,
			removable: source === "keychain",
			check: {
				kind: spec?.check?.kind ?? "unsupported",
				note: noteOf(spec?.check),
			},
			last: this.#last.get(name) ?? null,
		};
	}

	/** Saves a key into the keychain (replacing one). The value is read here and goes only to the store. */
	set(name: string, value: unknown): KeyRow {
		this.#known(name);
		if (typeof value !== "string" || value === "")
			throw new KeyServiceError(
				"bad_params",
				'"value" must be a non-empty string',
			);
		this.#guard(() => this.#store.set(name, value.trim()));
		this.#last.delete(name);
		return this.row(name);
	}

	/** Removes the keychain item. A key that only an environment variable provides is not ours to remove. */
	remove(name: string): KeyRow {
		this.#known(name);
		if (!this.#guard(() => this.#store.has(name))) {
			if (this.#source(name) === "environment")
				throw new KeyServiceError(
					"key_from_environment",
					`${name} comes from an environment variable; unset it where it is set`,
				);
			return this.row(name);
		}
		this.#store.remove(name);
		this.#last.delete(name);
		return this.row(name);
	}

	/** Runs the free check of one key. A key with no free check answers null (the row says why). */
	async check(name: string): Promise<CheckResult | null> {
		this.#known(name);
		const spec = apiKeySpec(name)?.check;
		if (spec?.kind !== "http") return null;
		const key = this.#guard(() =>
			createKeyReader(this.#env, this.#store)(name),
		);
		if (key === undefined)
			throw new KeyServiceError("key_missing", `${name} is not set`);
		const result = await this.#call(name, spec, key);
		this.#last.set(name, result);
		return result;
	}

	/** Checks every saved key that has a free check, one after another. */
	async checkAll(): Promise<{ [name: string]: CheckResult }> {
		const out: { [name: string]: CheckResult } = {};
		for (const name of API_KEY_NAMES) {
			if (apiKeySpec(name)?.check?.kind !== "http") continue;
			if (this.#source(name) === null) continue;
			const r = await this.check(name);
			if (r) out[name] = r;
		}
		return out;
	}

	async #call(
		name: string,
		spec: Extract<KeyCheckSpec, { kind: "http" }>,
		key: string,
	): Promise<CheckResult> {
		const at = (): string => this.#now().toISOString();
		const done = (state: CheckState, message: string): CheckResult => ({
			state,
			message,
			checked_at: at(),
		});
		const address = this.#env[checkUrlEnv(name)] || spec.url;
		if (this.#env[FAKE_ONLY_ENV] === "1" && !isLocalAddress(address))
			return done(
				"unreachable",
				`${FAKE_ONLY_ENV}=1: 시험 중이라 실제 서비스는 부르지 않았습니다`,
			);
		const url = new URL(address);
		const headers: { [name: string]: string } = {};
		if (spec.auth.in === "header")
			headers[spec.auth.name] = `${spec.auth.prefix ?? ""}${key}`;
		else url.searchParams.set(spec.auth.name, key);
		const rejected = spec.rejected ?? [401, 403];
		try {
			const res = await this.#fetch(url, {
				method: "GET",
				headers,
				// a redirect would carry the key to another address
				redirect: "error",
				signal: AbortSignal.timeout(this.#timeoutMs),
			});
			// the body is never read into the answer: a server may echo the key
			void res.body?.cancel();
			if (res.ok) return done("connected", "연결됨");
			const note = spec.status_notes?.[String(res.status)];
			if (note) return done("unreachable", note.ko);
			if (rejected.includes(res.status))
				return done("rejected", "키가 맞지 않음");
			if (res.status === 429)
				return done(
					"unreachable",
					"요청 한도를 넘었습니다. 잠시 뒤 다시 확인하세요",
				);
			return done("unreachable", `서비스가 ${res.status}로 답했습니다`);
		} catch (error) {
			const timedOut = (error as Error).name === "TimeoutError";
			// the message of a fetch failure can carry the address (with a query key): say only what happened
			return done(
				"unreachable",
				timedOut
					? "연결 안 됨: 시간 초과"
					: connectionText("연결 안 됨", error),
			);
		}
	}
}
