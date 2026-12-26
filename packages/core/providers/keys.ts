// API keys for the remote providers (#304, #880). Where a key lives: the macOS keychain (one generic-password item
// per key name, service `fishcut`), with the same-name environment variable as the fallback. The names come from
// api-keys.json beside this file, the one list the Python scripts read too. Files and logs hold NAMES and
// whether a key is PRESENT, never a value: the only functions that return a value are the reader a provider
// calls just before it sends a request and the free connection check (check.ts), and nothing here prints, logs or
// stores what they return. The app and the CLI may SAVE a key (KeyStore.set, a `security -i` line on stdin), never show one.
//
// Lookups are reused for a short time (#1255): every model and provider listing asks for each API key, and each keychain
// read is a synchronous `security` process that stops the daemon's event loop, so an editor opening (many listings at
// once) held back the preview's media requests. KeychainKeyStore keeps, per item, whether it exists and a SHA-256
// fingerprint of its value (never the value) for KEY_LOOKUP_TTL_MS. A write or delete through this process (KeyStore.set,
// remove, the publishing vault) drops the item's entry at once, so a key saved or removed in the app or the CLI (both go
// through the daemon) shows on the next listing; one changed by hand with `security` shows within the TTL. `get` always
// reads the keychain.
import { createHash } from "node:crypto";
import apiKeys from "./api-keys.json" with { type: "json" };

/** Service name of the keychain items; a test points it at a name nothing uses so no real key is read. */
export const KEYCHAIN_SERVICE_ENV = "FISHCUT_KEYCHAIN_SERVICE";
export const DEFAULT_KEYCHAIN_SERVICE = "fishcut";

/** The key names Fishcut knows (the keys of api-keys.json). */
export const API_KEY_NAMES: readonly string[] = Object.keys(apiKeys);

/** How a key is checked for free (api-keys.json `check`); a new key needs this data, not code. */
export type KeyCheckSpec =
	| {
			readonly kind: "http";
			/** A free read: no credits and no money. Only GET. */
			readonly url: string;
			/** Where the key goes: a header (`prefix` goes before the value) or a query parameter. */
			readonly auth:
				| {
						readonly in: "header";
						readonly name: string;
						readonly prefix?: string;
				  }
				| { readonly in: "query"; readonly name: string };
			/** Statuses that mean "the key is wrong" (default 401, 403). */
			readonly rejected?: readonly number[];
			/**
			 * The row's line for a status that says nothing about the key itself (e.g. YouTube's 403 for a used-up quota or an
			 * API not enabled); checked before `rejected`. The body is never read.
			 */
			readonly status_notes?: {
				readonly [status: string]: { readonly ko: string; readonly en: string };
			};
			/** One line for the row: what the check costs (quota) or needs (a permission). */
			readonly note?: { readonly ko: string; readonly en: string };
	  }
	| {
			/** No free call is known; the row says why and the key stays "registered". */
			readonly kind: "unsupported";
			readonly reason: { readonly ko: string; readonly en: string };
	  }
	| {
			/** A secret that only the service's sign-in flow can verify. */
			readonly kind: "sign_in";
			readonly reason: { readonly ko: string; readonly en: string };
	  };

export interface ApiKeySpec {
	readonly label: string;
	readonly use: { readonly ko: string; readonly en: string };
	readonly url: string;
	readonly check?: KeyCheckSpec;
}

export function apiKeySpec(name: string): ApiKeySpec | undefined {
	return (apiKeys as unknown as { [name: string]: ApiKeySpec })[name];
}

/** Reads a secret by name; undefined when missing. The value must go nowhere but the request that needs it. */
export type KeyReader = (name: string) => string | undefined;

export type KeySource = "keychain" | "environment";

export interface KeyStatus {
	readonly name: string;
	readonly label: string;
	readonly present: boolean;
	/** Where the key was found; null when it is not there. */
	readonly source: KeySource | null;
}

const NAME = /^[A-Z][A-Z0-9_]*$/;
/** A value the keychain write takes: visible characters only, none that the `security -i` line would read as quoting. */
const VALUE = /^[\x21-\x7e]{1,512}$/;
const KEYCHAIN_ITEM_MISSING = 44;
/** The search itself could not be made: what `security` says in a process that outlived its login session. */
const NO_SEARCH = /^security: SecKeychainSearchCreateFromAttributes\b/m;
/** A failing call `security` names, other than the search that ran and found nothing. */
const FAILED_CALL = /^security: Sec(?!KeychainSearchCopyNext\b)\w+/m;

/**
 * Why the keychain gave no answer about an item, in words a person can act on; undefined when it answered (the item is
 * there, exit 0, or is not). Exit 44 alone does not say "not there" (#2900): a daemon that keeps running across a logout
 * gets it for every item, those that are there too, and only stderr tells the two apart. What follows a call's name there is
 * in the system's language, so only the name is read; none of it is shown.
 */
export function keychainTrouble(
	exitCode: number,
	stderr = "",
): string | undefined {
	if (exitCode === 0) return undefined;
	if (NO_SEARCH.test(stderr))
		return "the macOS keychain could not be read: it does not answer this daemon, which happens when the daemon keeps running across a logout. Stop it (`stop`) and open Fishcut again, or restart the Mac";
	if (exitCode === KEYCHAIN_ITEM_MISSING && !FAILED_CALL.test(stderr))
		return undefined;
	return "the macOS keychain could not be read; unlock it or check its permissions";
}

function service(env: NodeJS.ProcessEnv): string {
	return env[KEYCHAIN_SERVICE_ENV] || DEFAULT_KEYCHAIN_SERVICE;
}

/** Why a key could not be saved or removed; `code` is the daemon's error code. */
export class KeyStoreError extends Error {
	constructor(
		readonly code: "bad_params" | "keychain_unavailable",
		message: string,
	) {
		super(message);
	}
}

/**
 * Where saved keys live: ONE interface in front of the macOS keychain (service `fishcut`, account = key name), so a test
 * can swap in `MemoryKeyStore`. `get` is the only call that returns a value; nothing here prints or logs one.
 */
export interface KeyStore {
	get(name: string): string | undefined;
	has(name: string): boolean;
	/** A SHA-256 fingerprint of the value (a store that can reuse a lookup); see keyFingerprint. */
	fingerprint?(name: string): string | undefined;
	/** Saves the value (replacing an older one). The value never goes on a command line. */
	set(name: string, value: string): void;
	remove(name: string): void;
}

/** What `security` did. `stderr` tells a missing item from a keychain that gave no answer (`keychainTrouble`). */
export interface SecurityAnswer {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr?: string;
}

/** Runs a program; `stdin` is its standard input. Replaced in tests to see exactly what would be spawned. */
export type SecurityRunner = (
	argv: readonly string[],
	stdin?: string,
) => SecurityAnswer;

/** How long a keychain lookup (exists, fingerprint, no answer) is reused; writes through this process drop it at once. */
export const KEY_LOOKUP_TTL_MS = 3000;

/** The fingerprint of a key value: what a revision may hold instead of the value. */
export const valueFingerprint = (value: string): string =>
	createHash("sha256").update(value).digest("hex");

interface Lookup {
	readonly at: number;
	readonly found: boolean;
	/** The keychain gave no answer (`keychainTrouble`): `found` says nothing then, and whoever reuses this is told so. */
	readonly trouble?: string;
	/** Set only by a lookup that read the value. */
	readonly fingerprint?: string | null;
}
/** Lookups per runner (the real `security`, or a test's), then per `service\0name\0kind`. */
const lookups = new Map<SecurityRunner, Map<string, Lookup>>();
const lookupId = (service: string, name: string, kind: "has" | "value") =>
	`${service}\0${name}\0${kind}`;

/** Drops the reused lookups of one keychain item: call after writing or deleting it. */
export function forgetKeyLookup(service: string, name: string): void {
	for (const cache of lookups.values()) {
		cache.delete(lookupId(service, name, "has"));
		cache.delete(lookupId(service, name, "value"));
	}
}

export const runSecurity: SecurityRunner = (argv, stdin) => {
	const r = Bun.spawnSync([...argv], {
		...(stdin === undefined ? {} : { stdin: new TextEncoder().encode(stdin) }),
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		exitCode: r.exitCode ?? 1,
		stdout: r.stdout?.toString() ?? "",
		stderr: r.stderr?.toString() ?? "",
	};
};

/** `runSecurity` for a caller that must not stop the event loop while the program runs. */
export async function runSecurityAsync(
	argv: readonly string[],
): Promise<SecurityAnswer> {
	const p = Bun.spawn([...argv], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(p.stdout).text(),
		new Response(p.stderr).text(),
		p.exited,
	]);
	return { exitCode, stdout, stderr };
}

export class KeychainKeyStore implements KeyStore {
	readonly #service: string;
	readonly #run: SecurityRunner;
	readonly #ttlMs: number;
	readonly #lookups: Map<string, Lookup>;
	constructor(
		env: NodeJS.ProcessEnv = process.env,
		run?: SecurityRunner,
		ttlMs: number = KEY_LOOKUP_TTL_MS,
	) {
		this.#service = service(env);
		this.#run = run ?? runSecurity;
		this.#ttlMs = ttlMs;
		let cache = lookups.get(this.#run);
		if (!cache) {
			cache = new Map();
			lookups.set(this.#run, cache);
		}
		this.#lookups = cache;
	}
	#usable(name: string): boolean {
		return process.platform === "darwin" && NAME.test(name);
	}
	#reused(id: string): Lookup | undefined {
		const l = this.#lookups.get(id);
		if (!l || performance.now() - l.at >= this.#ttlMs) return undefined;
		if (l.trouble) throw new KeyStoreError("keychain_unavailable", l.trouble);
		return l;
	}
	/**
	 * Asks whether the item is there ("has") or for its value too (`-w`). A keychain that gives no answer is kept for the TTL
	 * like an answer (a list asks for every key, and each look stops the event loop) and thrown; only for what was asked,
	 * since a locked keychain says that an item is there and refuses its value.
	 */
	#find(name: string, kind: "has" | "value"): SecurityAnswer {
		const r = this.#run([
			"security",
			"find-generic-password",
			"-s",
			this.#service,
			"-a",
			name,
			...(kind === "value" ? ["-w"] : []),
		]);
		const trouble = keychainTrouble(r.exitCode, r.stderr);
		if (trouble === undefined) return r;
		this.#lookups.set(lookupId(this.#service, name, kind), {
			at: performance.now(),
			found: false,
			trouble,
		});
		throw new KeyStoreError("keychain_unavailable", trouble);
	}
	/** Reads the item's value (`-w`) and keeps what `has` and `fingerprint` reuse; the value itself is not kept. */
	#read(name: string): string | undefined {
		const r = this.#find(name, "value");
		const text = r.exitCode === 0 ? r.stdout.replace(/\r?\n$/, "") : "";
		const value = text === "" ? undefined : text;
		const at = performance.now();
		// an item with an empty value exists (has) but gives no key (get, fingerprint)
		this.#lookups.set(lookupId(this.#service, name, "has"), {
			at,
			found: r.exitCode === 0,
		});
		this.#lookups.set(lookupId(this.#service, name, "value"), {
			at,
			found: value !== undefined,
			fingerprint: value === undefined ? null : valueFingerprint(value),
		});
		return value;
	}
	/** Reads the keychain every time (a request about to be sent, a connection check); refreshes the reused lookup. */
	get(name: string): string | undefined {
		if (!this.#usable(name)) return undefined;
		return this.#read(name);
	}
	/** The fingerprint of the value, reused for KEY_LOOKUP_TTL_MS; undefined when the item is not there. */
	fingerprint(name: string): string | undefined {
		if (!this.#usable(name)) return undefined;
		const l = this.#reused(lookupId(this.#service, name, "value"));
		if (l) return l.fingerprint ?? undefined;
		const value = this.#read(name);
		return value === undefined ? undefined : valueFingerprint(value);
	}
	/** Whether the item exists (its value is not read), reused for KEY_LOOKUP_TTL_MS. */
	has(name: string): boolean {
		if (!this.#usable(name)) return false;
		const id = lookupId(this.#service, name, "has");
		const l = this.#reused(id);
		if (l) return l.found;
		const found = this.#find(name, "has").exitCode === 0;
		this.#lookups.set(id, { at: performance.now(), found });
		return found;
	}
	set(name: string, value: string): void {
		if (!NAME.test(name)) throw new KeyStoreError("bad_params", "bad key name");
		if (!VALUE.test(value) || /["'\\]/.test(value))
			throw new KeyStoreError(
				"bad_params",
				"a key must be visible characters without spaces, quotes or backslashes",
			);
		if (process.platform !== "darwin")
			throw new KeyStoreError(
				"keychain_unavailable",
				"saving a key needs the macOS keychain",
			);
		// the command goes to `security -i` on stdin: the value is on no process argument list (ps shows those)
		const wrote = this.#run(
			["security", "-i"],
			`add-generic-password -U -s ${this.#service} -a ${name} -w ${value}\n`,
		);
		forgetKeyLookup(this.#service, name);
		if (wrote.exitCode !== 0 || this.get(name) !== value)
			throw new KeyStoreError(
				"keychain_unavailable",
				"the keychain did not keep the key",
			);
	}
	remove(name: string): void {
		if (!this.#usable(name)) return;
		this.#run([
			"security",
			"delete-generic-password",
			"-s",
			this.#service,
			"-a",
			name,
		]);
		forgetKeyLookup(this.#service, name);
	}
}

/**
 * A look at a key for a list (models, providers, search sources). A keychain that gives no answer must not take the list
 * down with it, or what runs on this computer goes too: the key counts as not there, and `trouble` says why. What starts
 * work or shows the keys asks the store itself and stops with that reason.
 */
export function keyLook(look: () => boolean): {
	readonly present: boolean;
	readonly trouble?: KeyStoreError;
} {
	try {
		return { present: look() };
	} catch (error) {
		if (error instanceof KeyStoreError)
			return { present: false, trouble: error };
		throw error;
	}
}

/** A store in memory, for tests that must not touch the keychain. */
export class MemoryKeyStore implements KeyStore {
	readonly items = new Map<string, string>();
	get = (name: string) => this.items.get(name);
	has = (name: string) => this.items.has(name);
	set = (name: string, value: string) => {
		if (!NAME.test(name)) throw new KeyStoreError("bad_params", "bad key name");
		if (!VALUE.test(value))
			throw new KeyStoreError("bad_params", "bad key value");
		this.items.set(name, value);
	};
	remove = (name: string) => void this.items.delete(name);
}

/** `FISHCUT_KEY_STORE=memory` makes a process keep keys in memory instead of the keychain (tests only). */
export const KEY_STORE_ENV = "FISHCUT_KEY_STORE";
const sharedMemory = new MemoryKeyStore();

/** The store this process reads and writes: the keychain, or the process-wide memory store when the test switch is on. */
export function defaultKeyStore(
	env: NodeJS.ProcessEnv = process.env,
): KeyStore {
	return env[KEY_STORE_ENV] === "memory"
		? sharedMemory
		: new KeychainKeyStore(env);
}

/** The default reader: the store (keychain) first, then the environment variable of the same name. */
export function createKeyReader(
	env: NodeJS.ProcessEnv = process.env,
	store: KeyStore = defaultKeyStore(env),
): KeyReader {
	return (name) => {
		const fromStore = store.get(name);
		if (fromStore !== undefined) return fromStore;
		const fromEnv = env[name];
		return fromEnv === undefined || fromEnv === "" ? undefined : fromEnv;
	};
}

/** The fingerprint of `name`'s value where a provider would read it (store, then environment); undefined when missing. */
export function keyFingerprint(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	store: KeyStore = defaultKeyStore(env),
): string | undefined {
	const stored = store.fingerprint
		? store.fingerprint(name)
		: ((v) => (v === undefined ? undefined : valueFingerprint(v)))(
				store.get(name),
			);
	if (stored !== undefined) return stored;
	const fromEnv = env[name];
	return fromEnv === undefined || fromEnv === ""
		? undefined
		: valueFingerprint(fromEnv);
}

/** Where `name` is found, without reading its value into this process when the keychain has it. */
export function keySource(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	store: KeyStore = defaultKeyStore(env),
): KeySource | null {
	if (store.has(name)) return "keychain";
	const fromEnv = env[name];
	return fromEnv === undefined || fromEnv === "" ? null : "environment";
}

/** Names and presence of every known key: what the CLI, the app settings and the model list may show. */
export function keyStatuses(
	env: NodeJS.ProcessEnv = process.env,
	store: KeyStore = defaultKeyStore(env),
): KeyStatus[] {
	return API_KEY_NAMES.map((name) => {
		const source = keySource(name, env, store);
		return {
			name,
			label: apiKeySpec(name)?.label ?? name,
			present: source !== null,
			source,
		};
	});
}

/** Text with every occurrence of the given secret values replaced, for messages that may carry a server's echo. */
export function scrubSecrets(
	text: string,
	secrets: readonly (string | undefined)[],
): string {
	let out = text;
	for (const s of secrets) {
		if (!s) continue;
		for (const form of new Set([
			s,
			encodeURIComponent(s),
			Buffer.from(s).toString("base64"),
		]))
			out = out.split(form).join("[key]");
	}
	return out;
}
