// The token vault: connection tokens (glossary 연결 토큰) and app client secrets live in the macOS keychain, in the
// same store and under the same service name as the API keys (providers/keys.ts, one store). A file holds names and
// presence only. Writes go through `security -i` on stdin, so a value is never on a command line (ps shows
// arguments); the item holds base64url text, so no quoting can break it. Nothing here prints or returns an error
// that carries a value.
import {
	DEFAULT_KEYCHAIN_SERVICE,
	forgetKeyLookup,
	KEYCHAIN_SERVICE_ENV,
	keychainTrouble,
	runSecurity,
	runSecurityAsync,
	type SecurityAnswer,
	type SecurityRunner,
} from "../providers/keys.ts";
import {
	type Credentials,
	type DriveCredentials,
	PublishError,
} from "./types.ts";

export interface SecretVault {
	get(account: string): string | undefined;
	has(account: string): boolean;
	/**
	 * `has` without blocking the daemon: a vault whose check runs a program (the keychain) answers when the program ends.
	 * A vault without it answers `has` from memory, which blocks nothing. A read path that must not spawn (the 2 s status
	 * poll) never calls `has`; it reads the connection cache (`connection-cache.ts`), which asks through this.
	 */
	hasAsync?(account: string): Promise<boolean>;
	set(account: string, value: string): void;
	/**
	 * Saves an API key or an app secret under its key name, as plain text: the API key reader (providers/keys.ts) reads the
	 * item as it is. Only a visible-character value without quotes, backslashes or spaces is taken.
	 */
	setSecret(name: string, value: string): void;
	delete(account: string): void;
}

const ACCOUNT = /^[A-Za-z0-9:_.-]{1,160}$/;
const NOT_KEPT = "the keychain did not keep the item";

const unavailable = (message: string) =>
	new PublishError("vault_unavailable", message);

/** The keychain account that holds a channel's token. */
export const tokenAccount = (channelId: string): string =>
	`fishcut-token:${channelId}`;

export class KeychainVault implements SecretVault {
	readonly #service: string;
	constructor(
		env: NodeJS.ProcessEnv = process.env,
		/** Replaced in tests: a working Mac cannot be made to have a keychain that gives no answer. */
		private readonly run: SecurityRunner = runSecurity,
		private readonly runAsync: (
			argv: readonly string[],
		) => Promise<SecurityAnswer> = runSecurityAsync,
	) {
		this.#service = env[KEYCHAIN_SERVICE_ENV] || DEFAULT_KEYCHAIN_SERVICE;
	}
	#check(account: string): void {
		if (process.platform !== "darwin")
			throw unavailable("the token vault needs the macOS keychain");
		if (!ACCOUNT.test(account)) throw unavailable("bad vault item name");
	}
	#args(action: "find" | "delete", account: string): string[] {
		const command = `${action}-generic-password`;
		return ["security", command, "-s", this.#service, "-a", account];
	}
	/**
	 * Whether the item is there. A keychain that gives no answer is thrown under the API key store's code for it: a token
	 * that cannot be seen is never one that is gone (#2900), or a channel is taken for disconnected.
	 */
	#found({ exitCode, stderr }: SecurityAnswer): boolean {
		const trouble = keychainTrouble(exitCode, stderr);
		if (trouble) throw new PublishError("keychain_unavailable", trouble);
		return exitCode === 0;
	}
	#read(account: string): SecurityAnswer & { text: string } {
		const r = this.run([...this.#args("find", account), "-w"]);
		return { ...r, text: r.stdout.replace(/\r?\n$/, "") };
	}
	get(account: string): string | undefined {
		this.#check(account);
		const r = this.#read(account);
		return this.#found(r) && r.text !== ""
			? Buffer.from(r.text, "base64url").toString("utf8")
			: undefined;
	}
	has(account: string): boolean {
		this.#check(account);
		return this.#found(this.run(this.#args("find", account)));
	}
	async hasAsync(account: string): Promise<boolean> {
		this.#check(account);
		return this.#found(await this.runAsync(this.#args("find", account)));
	}
	#write(account: string, text: string): void {
		const r = this.run(
			["security", "-i"],
			`add-generic-password -U -s ${this.#service} -a ${account} -w ${text}\n`,
		);
		// an app secret has a key name: the key store's reused lookup of it is stale now (#1255)
		forgetKeyLookup(this.#service, account);
		if (r.exitCode !== 0)
			throw unavailable(
				"the keychain did not take the item; nothing was changed in the state files",
			);
	}
	set(account: string, value: string): void {
		this.#check(account);
		this.#write(account, Buffer.from(value, "utf8").toString("base64url"));
		if (this.get(account) !== value) throw unavailable(NOT_KEPT);
	}
	setSecret(name: string, value: string): void {
		this.#check(name);
		if (!/^[\x21-\x7e]{1,512}$/.test(value) || /["'\\]/.test(value))
			throw new PublishError(
				"bad_params",
				"a secret must be visible characters without spaces, quotes or backslashes",
			);
		this.#write(name, value);
		const back = this.#read(name);
		if (back.exitCode !== 0 || back.text !== value) throw unavailable(NOT_KEPT);
	}
	delete(account: string): void {
		this.#check(account);
		// removed, or not there to begin with
		this.#found(this.run(this.#args("delete", account)));
		forgetKeyLookup(this.#service, account);
	}
}

/** A vault in memory, for tests that must not touch the keychain. */
export class MemoryVault implements SecretVault {
	readonly items = new Map<string, string>();
	get = (account: string) => this.items.get(account);
	has = (account: string) => this.items.has(account);
	set = (account: string, value: string) => void this.items.set(account, value);
	setSecret = (name: string, value: string) => void this.items.set(name, value);
	delete = (account: string) => void this.items.delete(account);
}

/** The connection saved under `account`, which has a text in `field`; undefined when there is none. */
function readSaved<T>(
	vault: SecretVault,
	account: string,
	field: keyof T,
	damaged: string,
): T | undefined {
	const text = vault.get(account);
	if (text === undefined) return undefined;
	try {
		const c = JSON.parse(text) as T | null;
		if (typeof c?.[field] === "string") return c;
	} catch {
		// said below: the parser's words quote the text, and the text is the token
	}
	throw unavailable(damaged);
}

export function saveCredentials(
	vault: SecretVault,
	channelId: string,
	credentials: Credentials,
): void {
	vault.set(tokenAccount(channelId), JSON.stringify(credentials));
}

export function readCredentials(
	vault: SecretVault,
	channelId: string,
): Credentials | undefined {
	return readSaved<Credentials>(
		vault,
		tokenAccount(channelId),
		"channelId",
		"saved channel credentials are damaged; connect the channel again",
	);
}

export const hasCredentials = (
	vault: SecretVault,
	channelId: string,
): boolean => vault.has(tokenAccount(channelId));

export const deleteCredentials = (
	vault: SecretVault,
	channelId: string,
): void => vault.delete(tokenAccount(channelId));

/** The keychain account of the Google Drive connection's token (#1591): one per machine, not per channel. */
export const DRIVE_ACCOUNT = "fishcut-drive-token";

export function saveDriveCredentials(
	vault: SecretVault,
	credentials: DriveCredentials,
): void {
	vault.set(DRIVE_ACCOUNT, JSON.stringify(credentials));
}

export function readDriveCredentials(
	vault: SecretVault,
): DriveCredentials | undefined {
	return readSaved<DriveCredentials>(
		vault,
		DRIVE_ACCOUNT,
		"refreshToken",
		"saved Google Drive credentials are damaged; connect Drive again",
	);
}

export const hasDriveCredentials = (vault: SecretVault): boolean =>
	vault.has(DRIVE_ACCOUNT);

export const deleteDriveCredentials = (vault: SecretVault): void =>
	vault.delete(DRIVE_ACCOUNT);
