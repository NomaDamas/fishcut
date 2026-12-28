// Saving, removing and the free connection check of API keys (glossary 연결 확인), against a fake key store and a fake
// server on this machine. No real keychain item, no real service.
import { afterEach, describe, expect, test } from "bun:test";
import {
	checkUrlEnv,
	forgetKeyLookup,
	KeychainKeyStore,
	KeyService,
	KeyServiceError,
	KeyStoreError,
	keyLook,
	MemoryKeyStore,
	type SecurityRunner,
} from "./index.ts";
import {
	type FakeCheckServer,
	startFakeKeyCheckServer,
} from "./test/fake-key-check-server.ts";
import {
	ITEM_MISSING_EXIT,
	NO_ANSWER,
	NOT_FOUND,
} from "./test/security-answers.ts";

const servers: FakeCheckServer[] = [];
afterEach(() => {
	for (const s of servers.splice(0)) s.stop();
});

const GOOD = "or-FAKE-good-0001";
function setup(env: NodeJS.ProcessEnv = {}) {
	const server = startFakeKeyCheckServer(
		{
			"/or": GOOD,
			"/el": "el-FAKE-good-0002",
			"/gi": "gi-FAKE-good-0004",
			"/tc": "tc-FAKE-good-0005",
		},
		{
			"/or": { header: "authorization", prefix: "Bearer " },
			"/el": { header: "xi-api-key" },
			"/gi": { query: "api_key" },
			"/tc": { header: "x-api-key" },
		},
	);
	servers.push(server);
	const store = new MemoryKeyStore();
	const service = new KeyService({
		env: {
			FISHCUT_API_FAKE_ONLY: "1",
			[checkUrlEnv("OPENROUTER_API_KEY")]: `${server.url}/or`,
			[checkUrlEnv("ELEVENLABS_API_KEY")]: `${server.url}/el`,
			[checkUrlEnv("GIPHY_API_KEY")]: `${server.url}/gi?limit=1&q=ok`,
			[checkUrlEnv("TYPECAST_API_KEY")]: `${server.url}/tc?model=ssfm-v30`,
			...env,
		},
		store,
		timeoutMs: 300,
		now: () => new Date("2026-11-13T09:00:00Z"),
	});
	return { server, store, service };
}

describe("key rows", () => {
	test("every key of api-keys.json has a row; a missing key is not present", () => {
		const { service } = setup();
		const rows = service.list();
		expect(rows.map((r) => r.name)).toContain("OPENROUTER_API_KEY");
		expect(rows.every((r) => !r.present && r.last === null)).toBe(true);
		const kinds = Object.fromEntries(rows.map((r) => [r.name, r.check.kind]));
		expect(kinds.OPENROUTER_API_KEY).toBe("http");
		expect(kinds.TYPECAST_API_KEY).toBe("http");
		expect(kinds.FISHCUT_YOUTUBE_CLIENT_SECRET).toBe("sign_in");
		expect(
			rows.find((r) => r.name === "TYPECAST_API_KEY")?.check.note,
		).not.toBe("");
	});

	test("set saves into the store, shows the source and never returns the value", () => {
		const { service, store } = setup();
		const row = service.set("OPENROUTER_API_KEY", GOOD);
		expect(store.items.get("OPENROUTER_API_KEY")).toBe(GOOD);
		expect(row).toMatchObject({
			present: true,
			source: "keychain",
			removable: true,
		});
		expect(JSON.stringify(service.list())).not.toContain(GOOD);
	});

	test("FAL_KEY uses the registered name for storage without exposing its value", async () => {
		const { service, store, server } = setup();
		const secret = "test-fal-key";
		expect(service.set("FAL_KEY", secret)).toMatchObject({
			name: "FAL_KEY",
			present: true,
			source: "keychain",
		});
		expect(store.get("FAL_KEY")).toBe(secret);
		expect(service.row("FAL_KEY").check.kind).toBe("unsupported");
		expect(await service.check("FAL_KEY")).toBeNull();
		expect(server.requests).toHaveLength(0);
		expect(JSON.stringify(service.list())).not.toContain(secret);
		expect(service.remove("FAL_KEY").present).toBe(false);
		expect(store.has("FAL_KEY")).toBe(false);
	});

	test("an unknown name and a bad value are refused", () => {
		const { service } = setup();
		expect(() => service.set("NOT_A_KEY", "x")).toThrow(KeyServiceError);
		expect(() => service.set("OPENROUTER_API_KEY", "")).toThrow(
			KeyServiceError,
		);
		expect(() => service.set("OPENROUTER_API_KEY", "a b")).toThrow(
			KeyServiceError,
		);
	});

	test("remove deletes the keychain item; an environment key is read-only", () => {
		const { service, store } = setup({ GIPHY_API_KEY: "gi-FAKE-env" });
		service.set("OPENROUTER_API_KEY", GOOD);
		expect(service.remove("OPENROUTER_API_KEY").present).toBe(false);
		expect(store.has("OPENROUTER_API_KEY")).toBe(false);
		const env = service.row("GIPHY_API_KEY");
		expect(env).toMatchObject({
			present: true,
			source: "environment",
			removable: false,
		});
		expect(() => service.remove("GIPHY_API_KEY")).toThrow(/environment/);
	});
});

describe("connection check", () => {
	test("a good key is connected; the call is a GET and the answer holds no key", async () => {
		const { service, server } = setup();
		service.set("OPENROUTER_API_KEY", GOOD);
		const r = await service.check("OPENROUTER_API_KEY");
		expect(r).toEqual({
			state: "connected",
			message: "연결됨",
			checked_at: "2026-11-13T09:00:00.000Z",
		});
		expect(server.requests).toEqual([
			{ path: "/or", method: "GET", authorized: true },
		]);
		expect(service.row("OPENROUTER_API_KEY").last?.state).toBe("connected");
	});

	test("a query-key service (GIPHY) and the header service (ElevenLabs) work", async () => {
		const { service } = setup();
		service.set("GIPHY_API_KEY", "gi-FAKE-good-0004");
		service.set("ELEVENLABS_API_KEY", "el-FAKE-good-0002");
		const all = await service.checkAll();
		expect(
			Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.state])),
		).toEqual({
			ELEVENLABS_API_KEY: "connected",
			GIPHY_API_KEY: "connected",
		});
	});

	test("a wrong key is rejected as 키가 맞지 않음 and the server's echo is not kept", async () => {
		const { service } = setup();
		const wrong = "or-FAKE-wrong-9999";
		service.set("OPENROUTER_API_KEY", wrong);
		const r = await service.check("OPENROUTER_API_KEY");
		expect(r?.state).toBe("rejected");
		expect(r?.message).toBe("키가 맞지 않음");
		expect(JSON.stringify(service.list())).not.toContain(wrong);
	});

	test("5xx and 429 are unreachable with the status, not a verdict on the key", async () => {
		const { service, server } = setup();
		service.set("OPENROUTER_API_KEY", GOOD);
		server.mode = "server_error";
		expect((await service.check("OPENROUTER_API_KEY"))?.message).toBe(
			"서비스가 500로 답했습니다",
		);
		server.mode = "rate_limit";
		expect((await service.check("OPENROUTER_API_KEY"))?.state).toBe(
			"unreachable",
		);
	});

	test("a service that does not answer in time is 연결 안 됨", async () => {
		const { service, server } = setup();
		service.set("OPENROUTER_API_KEY", GOOD);
		server.mode = "slow";
		const r = await service.check("OPENROUTER_API_KEY");
		expect(r?.state).toBe("unreachable");
		expect(r?.message).toStartWith("연결 안 됨");
	});

	test("a closed port is 연결 안 됨 and the message holds no address or key", async () => {
		const { service, server } = setup();
		service.set("OPENROUTER_API_KEY", GOOD);
		server.stop();
		const r = await service.check("OPENROUTER_API_KEY");
		expect(r?.state).toBe("unreachable");
		expect(JSON.stringify(r)).not.toContain(GOOD);
		expect(JSON.stringify(r)).not.toContain("127.0.0.1");
	});

	test("YouTube Data API: 400 is a wrong key, 403 (quota used up or API off) is not a verdict on the key", async () => {
		let status = 400;
		const yt = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response("{}", { status }),
		});
		try {
			const { service } = setup({
				[checkUrlEnv("YOUTUBE_DATA_API_KEY")]:
					`http://127.0.0.1:${yt.port}/videos?part=id`,
			});
			service.set("YOUTUBE_DATA_API_KEY", "yt-FAKE-0007");
			expect((await service.check("YOUTUBE_DATA_API_KEY"))?.state).toBe(
				"rejected",
			);
			status = 403;
			const quota = await service.check("YOUTUBE_DATA_API_KEY");
			expect(quota?.state).toBe("unreachable");
			expect(quota?.message).toContain("한도");
			expect(JSON.stringify(quota)).not.toContain("yt-FAKE");
		} finally {
			yt.stop(true);
		}
	});

	test("keys with no free check answer null and no request is sent", async () => {
		const { service, server } = setup();
		service.set("FISHCUT_YOUTUBE_CLIENT_SECRET", "sec-FAKE-0006");
		expect(await service.check("FISHCUT_YOUTUBE_CLIENT_SECRET")).toBeNull();
		expect(server.requests).toEqual([]);
	});

	test("Typecast: the voice list with X-API-KEY is the free check; a wrong key is rejected (401)", async () => {
		const { service, server } = setup();
		service.set("TYPECAST_API_KEY", "tc-FAKE-good-0005");
		const ok = await service.check("TYPECAST_API_KEY");
		expect(ok?.state).toBe("connected");
		service.set("TYPECAST_API_KEY", "tc-FAKE-wrong-0006");
		const bad = await service.check("TYPECAST_API_KEY");
		expect(bad?.state).toBe("rejected");
		expect(JSON.stringify([ok, bad])).not.toContain("tc-FAKE");
		expect(server.requests).toEqual([
			{ path: "/tc", method: "GET", authorized: true },
			{ path: "/tc", method: "GET", authorized: false },
		]);
	});

	test("a missing key cannot be checked", async () => {
		const { service } = setup();
		await expect(service.check("OPENROUTER_API_KEY")).rejects.toThrow(
			/not set/,
		);
	});

	test("FISHCUT_API_FAKE_ONLY refuses a real address before any call", async () => {
		const { service } = setup({ [checkUrlEnv("OPENROUTER_API_KEY")]: "" });
		service.set("OPENROUTER_API_KEY", GOOD);
		const r = await service.check("OPENROUTER_API_KEY");
		expect(r?.state).toBe("unreachable");
		expect(r?.message).toContain("실제 서비스는 부르지 않았습니다");
	});

	test("setting a key again forgets the last answer", async () => {
		const { service } = setup();
		service.set("OPENROUTER_API_KEY", GOOD);
		await service.check("OPENROUTER_API_KEY");
		expect(service.row("OPENROUTER_API_KEY").last).not.toBeNull();
		service.set("OPENROUTER_API_KEY", "or-FAKE-other-0007");
		expect(service.row("OPENROUTER_API_KEY").last).toBeNull();
	});
});

describe("keychain store: the value is never on an argument list", () => {
	test.each(["OPENROUTER_API_KEY", "FAL_KEY"])(
		"set %s sends the value only on stdin of `security -i`",
		(name) => {
			const secret = "test-argv-key";
			const calls: { argv: readonly string[]; stdin?: string }[] = [];
			const store = new KeychainKeyStore(
				{ FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-argv" },
				(argv, stdin) => {
					calls.push({ argv, ...(stdin === undefined ? {} : { stdin }) });
					// the read-back after the write returns what was written
					return argv.includes("-w") &&
						argv[0] === "security" &&
						argv[1] === "find-generic-password"
						? { exitCode: 0, stdout: `${secret}\n` }
						: { exitCode: 0, stdout: "" };
				},
			);
			if (process.platform !== "darwin") return;
			store.set(name, secret);
			expect(calls.length).toBeGreaterThan(0);
			for (const c of calls) expect(c.argv.join(" ")).not.toContain(secret);
			const write = calls.find((c) => c.stdin !== undefined);
			expect(write?.argv).toEqual(["security", "-i"]);
			expect(write?.stdin).toContain(secret);
			expect(write?.stdin).toContain(`-s fishcut-test-argv -a ${name}`);
		},
	);

	test("a value with quotes, spaces or a backslash is refused before anything is spawned", () => {
		let spawned = 0;
		const store = new KeychainKeyStore({}, () => {
			spawned++;
			return { exitCode: 0, stdout: "" };
		});
		for (const bad of ['a"b', "a b", "a\\b", "a'b", ""])
			expect(() => store.set("OPENROUTER_API_KEY", bad)).toThrow();
		expect(spawned).toBe(0);
	});
});

/** A keychain in a Map behind the `security` argv the store spawns; counts the spawns. */
function fakeKeychain() {
	const items = new Map<string, string>();
	const calls: string[] = [];
	const run: SecurityRunner = (argv, stdin) => {
		calls.push(argv.slice(1, 2).join(""));
		const at = (flag: string) => argv[argv.indexOf(flag) + 1] ?? "";
		if (argv[1] === "-i") {
			const m = /-s (\S+) -a (\S+) -w (\S+)/.exec(stdin ?? "");
			if (m) items.set(`${m[1]}/${m[2]}`, m[3] ?? "");
			return { exitCode: 0, stdout: "" };
		}
		const id = `${at("-s")}/${at("-a")}`;
		if (argv[1] === "delete-generic-password")
			return { exitCode: items.delete(id) ? 0 : 44, stdout: "" };
		const v = items.get(id);
		if (v === undefined) return { exitCode: 44, stdout: "" };
		return { exitCode: 0, stdout: argv.includes("-w") ? `${v}\n` : "" };
	};
	return { items, calls, run };
}

describe.skipIf(process.platform !== "darwin")(
	"keychain store: lookups are reused for a short time (#1255)",
	() => {
		const env = { FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-lookup" };
		const NAME = "OPENROUTER_API_KEY";

		// b5454f944 (#1255): alternating readers still pay for one lookup per item until its value changes.
		test("repeated availability reads cost one lookup per distinct item across instances", () => {
			for (const names of [
				[NAME],
				[NAME, "GIPHY_API_KEY"],
				["GIPHY_API_KEY", NAME, "YOUTUBE_DATA_API_KEY"],
			]) {
				const k = fakeKeychain();
				const serviceName = `fishcut-test-lookup-${names.length}`;
				const lookupEnv = { FISHCUT_KEYCHAIN_SERVICE: serviceName };
				const readers = [
					new KeychainKeyStore(lookupEnv, k.run),
					new KeychainKeyStore(lookupEnv, k.run),
				];
				k.items.set(`${serviceName}/${NAME}`, "fixture");
				for (let round = 0; round < 4; round++) {
					const reader = readers[round % readers.length];
					if (!reader) throw new Error("fixture reader missing");
					for (const name of round % 2 === 0 ? names : names.toReversed()) {
						expect(reader.has(name)).toBe(name === NAME);
					}
					expect(k.calls.length).toBe(names.length);
				}
			}
		});

		test("has and fingerprint spawn once per item within the TTL; get always reads", () => {
			const k = fakeKeychain();
			k.items.set(`fishcut-test-lookup/${NAME}`, "sk-FAKE-lookup-0001");
			const store = new KeychainKeyStore(env, k.run);
			for (let i = 0; i < 5; i++) expect(store.has(NAME)).toBe(true);
			expect(k.calls.length).toBe(1);
			const fp = store.fingerprint(NAME);
			expect(fp).toMatch(/^[0-9a-f]{64}$/);
			expect(fp).not.toContain("sk-FAKE");
			for (let i = 0; i < 5; i++) expect(store.fingerprint(NAME)).toBe(fp);
			expect(k.calls.length).toBe(2);
			// another store on the same keychain (a provider's reader beside the key service) reuses them too
			expect(new KeychainKeyStore(env, k.run).has(NAME)).toBe(true);
			expect(k.calls.length).toBe(2);
			expect(store.get(NAME)).toBe("sk-FAKE-lookup-0001");
			expect(store.get(NAME)).toBe("sk-FAKE-lookup-0001");
			expect(k.calls.length).toBe(4);
		});

		test("a key saved or removed through the app (KeyService) shows on the next lookup of every store", () => {
			const k = fakeKeychain();
			const reader = new KeychainKeyStore(env, k.run);
			const service = new KeyService({
				env,
				store: new KeychainKeyStore(env, k.run),
			});
			expect(reader.has(NAME)).toBe(false);
			const missing = reader.fingerprint(NAME);
			expect(missing).toBeUndefined();
			service.set(NAME, "sk-FAKE-lookup-0002");
			expect(reader.has(NAME)).toBe(true);
			const first = reader.fingerprint(NAME);
			expect(first).toBeDefined();
			service.set(NAME, "sk-FAKE-lookup-0003");
			expect(reader.fingerprint(NAME)).not.toBe(first);
			service.remove(NAME);
			expect(reader.has(NAME)).toBe(false);
			expect(reader.fingerprint(NAME)).toBeUndefined();
		});

		test("a write elsewhere in the process (the publishing vault) drops the lookup; a change by hand shows after the TTL", () => {
			const k = fakeKeychain();
			const store = new KeychainKeyStore(env, k.run);
			expect(store.has(NAME)).toBe(false);
			k.items.set(`fishcut-test-lookup/${NAME}`, "sk-FAKE-lookup-0004");
			expect(store.has(NAME)).toBe(false); // reused: changed by hand within the TTL
			forgetKeyLookup("fishcut-test-lookup", NAME);
			expect(store.has(NAME)).toBe(true);
			const fresh = new KeychainKeyStore(env, k.run, 0);
			k.items.delete(`fishcut-test-lookup/${NAME}`);
			expect(fresh.has(NAME)).toBe(false); // TTL 0: every lookup reads
		});

		test("an item with an empty value exists but gives no key", () => {
			const k = fakeKeychain();
			k.items.set(`fishcut-test-lookup/${NAME}`, "");
			const store = new KeychainKeyStore(env, k.run);
			expect(store.get(NAME)).toBeUndefined();
			expect(store.has(NAME)).toBe(true);
			expect(store.fingerprint(NAME)).toBeUndefined();
		});
	},
);

describe.skipIf(process.platform !== "darwin")(
	"keychain store: exit 44 is a missing key only when the search ran (#2900)",
	() => {
		const env = { FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-no-answer" };
		const NAME = "OPENROUTER_API_KEY";
		/** A keychain that says `stderr` with exit 44 until `items` answers; counts the programs it would start. */
		function answering(stderr: string) {
			const state = { stderr: stderr as string | undefined, asked: 0 };
			const run: SecurityRunner = (argv) => {
				state.asked++;
				return state.stderr === undefined
					? { exitCode: 0, stdout: argv.includes("-w") ? "sk-FAKE\n" : "" }
					: {
							exitCode: ITEM_MISSING_EXIT,
							stdout: "",
							stderr: state.stderr,
						};
			};
			return { state, run };
		}
		const refused = expect.objectContaining({
			code: "keychain_unavailable",
			message: expect.stringContaining("`stop`"),
		});

		test("a keychain that gives no answer is said, never taken for a key that is not set", async () => {
			const { state, run } = answering(NO_ANSWER);
			const store = new KeychainKeyStore(env, run, 0);
			for (const ask of [
				() => store.get(NAME),
				() => store.has(NAME),
				() => store.fingerprint(NAME),
			]) {
				expect(ask).toThrow(refused);
				expect(ask).toThrow(KeyStoreError);
			}
			// what the settings and the CLI ask through, a key from the environment or not
			const service = new KeyService({ env, store });
			for (const ask of [
				() => service.list(),
				() => service.row(NAME),
				() => service.remove(NAME),
			]) {
				expect(ask).toThrow(refused);
				expect(ask).toThrow(KeyServiceError);
			}
			await expect(service.check(NAME)).rejects.toBeInstanceOf(KeyServiceError);
			await expect(service.checkAll()).rejects.toBeInstanceOf(KeyServiceError);
			// nothing was kept as "missing": the key shows as soon as the keychain answers
			state.stderr = undefined;
			expect(store.has(NAME)).toBe(true);
			expect(store.get(NAME)).toBe("sk-FAKE");
		});

		test("a silent keychain is asked as often within the TTL as one that answers (#1255)", () => {
			const { state, run } = answering(NO_ANSWER);
			const store = new KeychainKeyStore(env, run);
			for (let i = 0; i < 5; i++) {
				expect(() => store.has(NAME)).toThrow(refused);
				expect(() => store.fingerprint(NAME)).toThrow(refused);
			}
			expect(state.asked).toBe(2);
			// a request about to be sent looks again
			state.stderr = undefined;
			expect(store.get(NAME)).toBe("sk-FAKE");
			expect(store.has(NAME)).toBe(true);
		});

		test("a locked keychain, which refuses only the value, still lists the key as there", () => {
			// macOS 27.2 says this of a value with nothing on stderr
			const store = new KeychainKeyStore(env, (argv) => ({
				exitCode: argv.includes("-w") ? 36 : 0,
				stdout: "",
				stderr: "",
			}));
			expect(() => store.fingerprint(NAME)).toThrow(/unlock it/);
			// the refused value is reused, and says nothing of whether the key is there
			expect(() => store.fingerprint(NAME)).toThrow(/unlock it/);
			expect(store.has(NAME)).toBe(true);
			expect(new KeyService({ env, store }).row(NAME).present).toBe(true);
		});

		test("a key that is not there stays missing, whatever language the system speaks", () => {
			for (const stderr of [
				NOT_FOUND,
				"security: SecKeychainSearchCopyNext: 지정한 항목을 키체인에서 찾을 수 없습니다.\n",
				"",
			]) {
				const store = new KeychainKeyStore(env, answering(stderr).run, 0);
				expect(store.has(NAME)).toBe(false);
				expect(store.get(NAME)).toBeUndefined();
				expect(store.fingerprint(NAME)).toBeUndefined();
			}
		});

		test("keyLook lets a list go on without the key and says why; any other error still stops it", () => {
			const store = new KeychainKeyStore(env, answering(NO_ANSWER).run, 0);
			expect(keyLook(() => store.has(NAME))).toEqual({
				present: false,
				trouble: refused,
			});
			expect(keyLook(() => true)).toEqual({ present: true });
			expect(keyLook(() => false)).toEqual({ present: false });
			expect(() =>
				keyLook(() => {
					throw new TypeError("a bug");
				}),
			).toThrow(TypeError);
		});
	},
);
