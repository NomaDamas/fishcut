// The keychain vault, against a throwaway service name (never the real `fishcut` items). macOS only: elsewhere the vault
// refuses, and the other tests use MemoryVault.
import { afterAll, describe, expect, test } from "bun:test";
import { createKeyReader } from "../../providers/keys.ts";
import {
	ITEM_MISSING_EXIT,
	NO_ANSWER,
	NOT_FOUND,
} from "../../providers/test/security-answers.ts";
import {
	deleteCredentials,
	hasCredentials,
	KeychainVault,
	MemoryVault,
	readCredentials,
	saveCredentials,
} from "../index.ts";

const SERVICE = `fishcut-test-vault-${process.pid}-${Date.now()}`;
const env = { FISHCUT_KEYCHAIN_SERVICE: SERVICE } as NodeJS.ProcessEnv;
const vault = new KeychainVault(env);
// made at run time, so no other process's arguments can hold it
const SECRET = `tt-${crypto.randomUUID()}`;
const names = ["fishcut-token:ch_one", "FISHCUT_TIKTOK_CLIENT_SECRET"];

test("damaged saved credentials are distinct from a missing credential", () => {
	const memory = new MemoryVault();
	memory.set("fishcut-token:broken", "{not json");
	expect(() => readCredentials(memory, "broken")).toThrow(
		/saved channel credentials are damaged/,
	);
});

describe.skipIf(process.platform !== "darwin")("keychain vault", () => {
	afterAll(() => {
		for (const n of names) vault.delete(n);
	});

	test("credentials round trip, with characters that would break a command line", async () => {
		const credentials = {
			platform: "youtube" as const,
			channelId: "UC1",
			refreshToken: "a b\"c'd\\e;$(x)\né",
		};
		saveCredentials(vault, "ch_one", credentials);
		expect(hasCredentials(vault, "ch_one")).toBe(true);
		expect(readCredentials(vault, "ch_one")).toEqual(credentials);
		// replaced in place, not duplicated
		saveCredentials(vault, "ch_one", { ...credentials, refreshToken: "next" });
		expect(readCredentials(vault, "ch_one")).toMatchObject({
			refreshToken: "next",
		});
		// the check that does not block the daemon agrees with the blocking one
		expect(await vault.hasAsync("fishcut-token:ch_one")).toBe(true);
		deleteCredentials(vault, "ch_one");
		expect(hasCredentials(vault, "ch_one")).toBe(false);
		expect(await vault.hasAsync("fishcut-token:ch_one")).toBe(false);
		expect(readCredentials(vault, "ch_one")).toBeUndefined();
	});

	test("an app secret is stored as plain text the API key reader finds under its key name", () => {
		vault.setSecret("FISHCUT_TIKTOK_CLIENT_SECRET", SECRET);
		expect(createKeyReader(env)("FISHCUT_TIKTOK_CLIENT_SECRET")).toBe(SECRET);
		expect(() =>
			vault.setSecret("FISHCUT_TIKTOK_CLIENT_SECRET", 'has "quote"'),
		).toThrow();
		expect(() =>
			vault.setSecret("FISHCUT_TIKTOK_CLIENT_SECRET", "has space"),
		).toThrow();
	});

	test("a value never appears in a process listing: the write goes through stdin", () => {
		const text =
			Bun.spawnSync(["ps", "-axo", "args"], {
				stdout: "pipe",
			}).stdout?.toString() ?? "";
		expect(text).not.toContain(SECRET);
	});

	test("a bad item name is refused", () => {
		expect(() => vault.get("bad name;rm")).toThrow();
	});
});

describe.skipIf(process.platform !== "darwin")(
	"exit 44 is a missing item only when the search ran (#2900)",
	() => {
		const answering = (stderr: string) => {
			const answer = { exitCode: ITEM_MISSING_EXIT, stdout: "", stderr };
			return new KeychainVault(
				env,
				() => answer,
				async () => answer,
			);
		};
		const ACCOUNT = "fishcut-token:ch_one";

		test("a keychain that gives no answer is said, never taken for a token that is gone", async () => {
			const silent = answering(NO_ANSWER);
			for (const ask of [
				() => silent.get(ACCOUNT),
				() => silent.has(ACCOUNT),
				() => silent.delete(ACCOUNT),
				() => readCredentials(silent, "ch_one"),
				() => hasCredentials(silent, "ch_one"),
				() => deleteCredentials(silent, "ch_one"),
			])
				expect(ask).toThrow(
					expect.objectContaining({
						name: "PublishError",
						code: "keychain_unavailable",
						message: expect.stringContaining("`stop`"),
					}),
				);
			await expect(silent.hasAsync(ACCOUNT)).rejects.toMatchObject({
				code: "keychain_unavailable",
			});
		});

		test("an item that is not there stays missing, whatever language the system speaks", async () => {
			for (const stderr of [
				NOT_FOUND,
				"security: SecKeychainSearchCopyNext: 지정한 항목을 키체인에서 찾을 수 없습니다.\n",
				"",
			]) {
				const empty = answering(stderr);
				expect(empty.has(ACCOUNT)).toBe(false);
				expect(await empty.hasAsync(ACCOUNT)).toBe(false);
				expect(empty.get(ACCOUNT)).toBeUndefined();
				expect(() => empty.delete(ACCOUNT)).not.toThrow();
			}
		});
	},
);
