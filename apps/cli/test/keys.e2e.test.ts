// Registering, removing and checking an API key through the real daemon and CLI (glossary 연결 확인). The daemon keeps
// keys in memory (FISHCUT_KEY_STORE=memory), so the user's keychain is never written, and its checks go to a fake
// server on 127.0.0.1 (FISHCUT_API_FAKE_ONLY=1 refuses anything else): no real service is called, nothing costs money.
//   keys set     the value comes in on stdin; the CLI argument list never holds it; no answer, output or file holds it;
//                the YouTube Data API key's answer says what using it agrees to (#1283)
//   keys test    a good key is connected, a wrong one is rejected (the server echoes the key; the answer does not)
//   keys remove  the item is gone; a key from an environment variable cannot be removed
//   port         PUT and DELETE on the 127.0.0.1 port are 403 socket_only (a replayed window cookie must not swap keys)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeCheckServer,
	startFakeKeyCheckServer,
} from "../../../packages/core/providers/test/fake-key-check-server.ts";
import { YOUTUBE_CLI_KEY_CONSENT } from "../../../packages/core/publishing/youtube-notice.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const GOOD = "or-FAKE-cli-good-0001";
const WRONG = "or-FAKE-cli-wrong-0002";
const ENV_KEY = "gi-FAKE-cli-env-0003";
let root: string;
let daemon: RunningDaemon;
let fake: FakeCheckServer;

beforeAll(async () => {
	root = tempDir("fc-keys.");
	fake = startFakeKeyCheckServer(
		{ "/or": GOOD },
		{ "/or": { header: "authorization", prefix: "Bearer " } },
	);
	daemon = await startDaemon(root, {
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_CHECK_URL_OPENROUTER_API_KEY: `${fake.url}/or`,
		GIPHY_API_KEY: ENV_KEY,
		OPENROUTER_API_KEY: "",
		ELEVENLABS_API_KEY: "",
	});
});

afterAll(async () => {
	await daemon?.stop();
	fake?.stop();
	cleanup(root);
});

function textFiles(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const s = statSync(p, { throwIfNoEntry: false });
		if (!s) continue;
		if (s.isDirectory()) textFiles(p, out);
		else if (s.size < 5_000_000 && !/\.(sock)$/.test(name)) out.push(p);
	}
	return out;
}

const row = (
	json: { keys: { name: string; last?: unknown }[] },
	name: string,
) => json.keys.find((k) => k.name === name);

describe("API keys: register, check, remove", () => {
	// covers(command): api-key-connect
	test("set reads the value from stdin, check connects it, a wrong value is rejected, remove clears it", async () => {
		const before = await cli(daemon.dataDir, ["keys", "--json"]);
		expect(row(before.json, "OPENROUTER_API_KEY")).toMatchObject({
			present: false,
			last: null,
		});

		const calls = fake.requests.length;
		const set = await cli(
			daemon.dataDir,
			["keys", "set", "OPENROUTER_API_KEY", "--json"],
			{
				stdin: `${GOOD}\n`,
			},
		);
		expect(set.code, set.stderr).toBe(0);
		expect(row(set.json, "OPENROUTER_API_KEY")).toMatchObject({
			present: true,
			source: "keychain",
			removable: true,
		});
		// registering checks the key once, at once (the fake saw exactly one call; the result is in the row)
		expect(fake.requests.length - calls).toBe(1);
		expect(row(set.json, "OPENROUTER_API_KEY")?.last).toMatchObject({
			state: "connected",
		});

		const test1 = await cli(daemon.dataDir, [
			"keys",
			"test",
			"OPENROUTER_API_KEY",
			"--json",
		]);
		expect(test1.code, test1.stderr).toBe(0);
		expect(row(test1.json, "OPENROUTER_API_KEY")?.last).toMatchObject({
			state: "connected",
			message: "연결됨",
		});
		const text = await cli(daemon.dataDir, ["keys"]);
		expect(text.stdout).toMatch(
			/OPENROUTER_API_KEY\s+connected\s+from keychain/,
		);

		// the same key under a wrong value: the fake server answers 401 and echoes what it got
		await cli(daemon.dataDir, ["keys", "set", "OPENROUTER_API_KEY"], {
			stdin: WRONG,
		});
		const test2 = await cli(daemon.dataDir, ["keys", "test", "--json"]);
		// the check ran and the key does not work: not a success for a script (#2222)
		expect(test2.code).toBe(1);
		expect(row(test2.json, "OPENROUTER_API_KEY")?.last).toMatchObject({
			state: "rejected",
			message: "키가 맞지 않음",
		});
		expect(fake.requests.every((r) => r.method === "GET")).toBe(true);

		const removed = await cli(daemon.dataDir, [
			"keys",
			"remove",
			"OPENROUTER_API_KEY",
			"--json",
		]);
		expect(removed.code, removed.stderr).toBe(0);
		expect(row(removed.json, "OPENROUTER_API_KEY")).toMatchObject({
			present: false,
			last: null,
		});

		// no output, answer or file of the run holds a key value
		const all = [before, set, test1, text, test2, removed]
			.map((r) => r.stdout + r.stderr)
			.join("\n");
		for (const v of [GOOD, WRONG, ENV_KEY]) {
			expect(all).not.toContain(v);
			for (const f of textFiles(root))
				expect(readFileSync(f, "utf8"), f).not.toContain(v);
		}
	});

	// #1283: the terminal is one of the places a person starts using YouTube API Services from
	test("saving the YouTube Data API key says what using it agrees to; another key says nothing", async () => {
		const set = (name: string, ...more: string[]) =>
			cli(daemon.dataDir, ["keys", "set", name, ...more], { stdin: GOOD });
		try {
			const youtube = await set("YOUTUBE_DATA_API_KEY");
			expect(youtube.code, youtube.stderr).toBe(0);
			expect(youtube.stdout).toContain(YOUTUBE_CLI_KEY_CONSENT);
			const json = await set("YOUTUBE_DATA_API_KEY", "--json");
			expect(json.json.consent).toBe(YOUTUBE_CLI_KEY_CONSENT);
			const other = await set("OPENROUTER_API_KEY");
			expect(other.stdout).not.toContain("you agree");
		} finally {
			for (const name of ["YOUTUBE_DATA_API_KEY", "OPENROUTER_API_KEY"])
				await cli(daemon.dataDir, ["keys", "remove", name]);
		}
	});

	// d27bf09fa, 3a9389839: each authorized socket registration or replacement checks exactly the value supplied on that call.
	test("every stored key replacement checks once and reports the latest result", async () => {
		const key = "OPENROUTER_API_KEY";
		for (const first of [GOOD, WRONG]) {
			try {
				for (const value of [
					first,
					first,
					first === GOOD ? WRONG : GOOD,
					first,
				]) {
					const before = fake.requests.length;
					const set = await cli(
						daemon.dataDir,
						["keys", "set", key, "--json"],
						{ stdin: value },
					);
					expect(set.code, set.stderr).toBe(0);
					expect(fake.requests.length).toBe(before + 1);
					const expected = { state: value === GOOD ? "connected" : "rejected" };
					expect(row(set.json, key)?.last).toMatchObject(expected);
					const list = await cli(daemon.dataDir, ["keys", "--json"]);
					expect(row(list.json, key)?.last).toMatchObject(expected);
					expect(fake.requests.length).toBe(before + 1);
				}
			} finally {
				await cli(daemon.dataDir, ["keys", "remove", key]);
			}
		}
	}, 30_000);

	test("an environment key is listed with its source and cannot be removed; unknown names and missing values are refused", async () => {
		const list = await cli(daemon.dataDir, ["keys", "--json"]);
		expect(row(list.json, "GIPHY_API_KEY")).toMatchObject({
			present: true,
			source: "environment",
			removable: false,
		});
		const remove = await cli(daemon.dataDir, [
			"keys",
			"remove",
			"GIPHY_API_KEY",
			"--json",
		]);
		expect(remove.code).not.toBe(0);
		expect(remove.stdout + remove.stderr).toContain("key_from_environment");
		const unknown = await cli(daemon.dataDir, ["keys", "set", "NOT_A_KEY"], {
			stdin: "x",
		});
		expect(unknown.code).not.toBe(0);
		const empty = await cli(
			daemon.dataDir,
			["keys", "set", "OPENROUTER_API_KEY"],
			{
				stdin: "\n",
			},
		);
		expect(empty.code).not.toBe(0);
		const none = await cli(daemon.dataDir, [
			"keys",
			"test",
			"OPENROUTER_API_KEY",
		]);
		expect(none.code).not.toBe(0);
	});

	test("on the port, saving and removing a key are refused (socket_only) even with the token or a window session; reading and checking stay", async () => {
		const base = daemon.url.replace(/\/$/, "");
		const auth = {
			"content-type": "application/json",
			authorization: `Bearer ${daemon.token}`,
		};
		const key = `${base}/api/keys/OPENROUTER_API_KEY`;
		const anonymous = await fetch(key, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ value: GOOD }),
		});
		expect(anonymous.status).toBe(401);
		const put = await fetch(key, {
			method: "PUT",
			headers: auth,
			body: JSON.stringify({ value: GOOD }),
		});
		expect(put.status).toBe(403);
		const putBody = await put.text();
		expect(putBody).toContain("socket_only");
		expect(putBody).not.toContain(GOOD);
		const del = await fetch(key, { method: "DELETE", headers: auth });
		expect(del.status).toBe(403);
		expect(await del.text()).toContain("socket_only");
		// nothing was saved by the refused calls
		const list = await fetch(`${base}/api/keys`, { headers: auth });
		expect(list.status).toBe(200);
		const rows = (await list.json()) as {
			keys: { name: string; present: boolean }[];
		};
		expect(
			rows.keys.find((k) => k.name === "OPENROUTER_API_KEY")?.present,
		).toBe(false);
		// the socket path (the CLI's) saves; the port may then check it (one free call, no credential change)
		await cli(daemon.dataDir, ["keys", "set", "OPENROUTER_API_KEY"], {
			stdin: GOOD,
		});
		const check = await fetch(`${key}/check`, {
			method: "POST",
			headers: auth,
		});
		expect(check.status).toBe(200);
		const text = await check.text();
		expect(text).toContain("connected");
		expect(text).not.toContain(GOOD);
		await cli(daemon.dataDir, ["keys", "remove", "OPENROUTER_API_KEY"]);
	});
});
