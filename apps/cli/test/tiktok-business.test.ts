// No real OAuth, no posting. Check the CLI's polling contract against a small
// transcript and the actual daemon's local callback against a declined grant.
import { expect, test } from "bun:test";
import { RELAY_LOOPBACK_PATH } from "../../../packages/core/publishing/relay.ts";
import { runTikTokBusiness } from "../src/publish-business.ts";
import { cleanup, cli, startDaemon, tempDir } from "./helpers.ts";

const root = "/api/publishing/tiktok-business";
const waiting = { id: "ttb_demo", mode: "discovery", status: "waiting" };
const address = "http://127.0.0.1:1/review?state=fake-start-only";
const advertiser = "9876543210987654321";
const launch = { ...waiting, authorizeUrl: address };

function session(...responses: Record<string, unknown>[]) {
	const calls: { method: string; path: string; body?: unknown }[] = [];
	const notices: string[] = [];
	const run = (
		args: string[],
		opts: {
			wait?: boolean;
			params?: Record<string, unknown>;
			dryRun?: boolean;
		} = {},
	) =>
		runTikTokBusiness(
			args,
			{ ...opts, notice: (line) => notices.push(line) },
			{
				async requestOk(method, path, body) {
					calls.push({ method, path, ...(body ? { body } : {}) });
					const next = responses.shift();
					if (!next) throw new Error("unexpected daemon request");
					return { ok: true, ...next };
				},
			},
		);
	return { run, calls, notices };
}

test("Discovery --wait stops at choose even with one advertiser. Only the explicit choice binds it", async () => {
	const challenge = {
		...waiting,
		status: "choose",
		advertiser_ids: [advertiser],
	};
	const selected = {
		...waiting,
		status: "connected",
		advertiser_id: advertiser,
	};
	const { calls, notices, run } = session(
		{ connection: launch },
		{ connection: waiting },
		{ connection: challenge },
		{ connection: selected },
	);
	const result = await run(["connect", "discovery"], { wait: true });
	expect(notices).toHaveLength(1);
	expect(notices[0]).toContain(address);
	expect(JSON.stringify(result)).not.toContain(address);
	expect(result.value).toEqual({ ok: true, connection: challenge });
	expect(result.human).toContain(
		`publish tiktok-business choose ttb_demo ${advertiser}`,
	);
	expect(calls).toEqual([
		{ method: "POST", path: `${root}/connect`, body: { mode: "discovery" } },
		{ method: "GET", path: `${root}/connections/ttb_demo` },
		{ method: "GET", path: `${root}/connections/ttb_demo` },
	]);
	const done = await run(["choose", waiting.id, advertiser]);
	expect(done.value).toEqual({ ok: true, connection: selected });
	expect(calls[3]).toEqual({
		method: "POST",
		path: `${root}/connections/ttb_demo/choose`,
		body: { advertiser_id: advertiser },
	});
});

test("Accounts are bound to the requested channel. Revocation and local-only removal are distinct", async () => {
	const started = { ...launch, mode: "accounts", channel_id: "ch_demo" };
	const connected = {
		id: started.id,
		mode: "accounts",
		channel_id: "ch_demo",
		status: "connected",
	};
	const { run, calls } = session(
		{ connection: started },
		{ connection: connected },
		{ disconnected: true, revoked: true },
		{ disconnected: true, revoked: false },
	);
	const result = await run(["connect", "accounts", "Demo"], { wait: true });
	expect(result.value).toEqual({ ok: true, connection: connected });
	expect(calls[0]?.body).toEqual({ mode: "accounts", channel: "Demo" });
	const revoke = await run(["disconnect", "accounts", "Demo"]);
	expect(revoke.human).toContain("revoked");
	expect(calls[2]).toEqual({
		method: "POST",
		path: `${root}/disconnect`,
		body: { mode: "accounts", channel: "Demo" },
	});
	const forget = await run(["disconnect", "discovery"], {
		params: { local_only: true },
	});
	expect(forget.human).toContain("only");
	expect(calls[3]?.body).toEqual({ mode: "discovery", local_only: true });
});

test("unknown parameters or ambiguous targets cannot initiate authorization or revocation", async () => {
	const { run, calls } = session();
	for (const args of [
		["connect", "accounts"],
		["connect", "accounts", " "],
		["connect", "discovery", "ch_demo"],
		["connection"],
		["choose", waiting.id],
		["disconnect", "accounts"],
		["disconnect", "discovery", "other"],
	])
		await expect(run(args)).rejects.toMatchObject({ error: { code: "usage" } });
	for (const params of [
		{ local_only: "true" },
		{ channel: "other" },
		{ local_only: true, unknown: true },
	])
		await expect(
			run(["disconnect", "discovery"], { params }),
		).rejects.toMatchObject({ error: { code: "usage" } });
	await expect(
		run(["disconnect", "discovery"], { dryRun: true }),
	).rejects.toMatchObject({ error: { code: "usage" } });
	await expect(
		run(["connect", "discovery"], { params: { access_token: "forbidden" } }),
	).rejects.toMatchObject({ error: { code: "usage" } });
	expect(calls).toHaveLength(0);
});

test("a real CLI sees a declined loopback without another grant or a repeated OAuth URL", async () => {
	const dir = tempDir("ttb-cli-");
	const daemon = await startDaemon(dir, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_AUTH_RELAY_URL: "http://127.0.0.1:1",
		FISHCUT_KEYCHAIN_SERVICE: `fishcut-ttb-test-${crypto.randomUUID()}`,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_CHANNEL_SYNC: "off",
	});
	const run = (...args: string[]) =>
		cli(daemon.dataDir, [
			"--no-start",
			"--json",
			"publish",
			"tiktok-business",
			...args,
		]);
	try {
		const status = await run("status");
		expect(status.code).toBe(0);
		expect(status.json).toMatchObject({
			ok: true,
			available: true,
			accounts: [],
			discovery: { connected: false },
		});
		const start = await run("connect", "discovery");
		expect(start.code).toBe(0);
		const { id, authorizeUrl } = start.json.connection;
		const params = new URL(authorizeUrl).searchParams;
		const state = params.get("state") ?? "";
		expect(state.length).toBeGreaterThan(10);
		const pending = await run("connection", id);
		expect(pending.json.connection).toEqual({
			id,
			status: "waiting",
			mode: "discovery",
		});
		const url = new URL(
			RELAY_LOOPBACK_PATH,
			`http://127.0.0.1:${params.get("port")}`,
		);
		url.searchParams.set("state", state);
		url.searchParams.set("error", "access_denied");
		await fetch(url);
		const failure = await run("connection", id, "--wait");
		expect(failure.code).toBe(1);
		expect(failure.json).toMatchObject({
			ok: false,
			error: { code: "login_failed", retryable: false },
		});
		for (const value of [pending, failure]) {
			expect(value.stdout + value.stderr).not.toContain(state);
			expect(value.stdout + value.stderr).not.toContain("authorizeUrl");
		}
		expect((await run("status")).json.discovery.connected).toBe(false);
	} finally {
		await daemon.stop();
		cleanup(dir);
	}
}, 15000);
