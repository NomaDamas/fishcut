import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TIKTOK_TRENDS_PROVIDER } from "@fishcut/core/discovery";
import type { Json } from "@fishcut/core/kernel";
import {
	MemoryVault,
	Publisher,
	saveCredentials,
	type TikTokBusinessConnection,
} from "@fishcut/core/publishing";
import {
	AuthRelay,
	RELAY_LOOPBACK_PATH,
} from "../../../packages/core/publishing/relay.ts";
import { publishingRoute } from "../src/publishing/publishing.ts";
import { tikTokBusinessRoute } from "../src/publishing/tiktok-business.ts";
import { loadDiscoveryRegistry } from "../src/reference-discovery.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const finish of cleanup.splice(0)) finish();
});
const base = ["api", "publishing", "tiktok-business"];
const relay = "http://127.0.0.1:1";
const secret = "fake-do-not-print";
const grant = {
	mode: "discovery",
	access_token: secret,
	sealed_revoke_token: "fake-sealed",
	advertiser_ids: ["1234567890123456789"],
};
const channel = {
	id: "ch_example",
	platform: "tiktok" as const,
	account: { id: "tt_user", title: "Test" },
	name: "Demo",
	createdAt: new Date().toISOString(),
};

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-business-routes-"));
	const requests: string[] = [];
	const vault = new MemoryVault();
	const response = { ok: true };
	const publisher = new Publisher({
		dir,
		vault,
		env: { FISHCUT_AUTH_RELAY_URL: relay, FISHCUT_API_FAKE_ONLY: "1" },
		fetch: (async (input) => {
			requests.push(new URL(String(input)).pathname);
			if (!response.ok) throw new Error(secret);
			return Response.json({ ok: true });
		}) as typeof fetch,
	});
	cleanup.push(() => {
		publisher.cancelPendingTikTokBusiness();
		rmSync(dir, { force: true, recursive: true });
	});
	publisher.store.saveChannel(channel);
	saveCredentials(vault, channel.id, {
		platform: "tiktok",
		channelId: channel.account.id,
		refreshToken: "fake-login-token",
		app: "own",
	});
	const call = (
		method: string,
		path: string[],
		fields: Record<string, Json> = {},
		socket = true,
	) =>
		publishingRoute(
			method,
			[...base, ...path],
			async () => fields,
			publisher,
			socket,
		) as Promise<Record<string, Json>>;
	return { publisher, call, requests, response };
}

function callback(address: string) {
	const start = new URL(address);
	expect(start.origin).toBe(relay);
	expect(start.pathname).toBe("/v1/tiktok-business/authorize");
	const url = new URL(
		RELAY_LOOPBACK_PATH,
		`http://127.0.0.1:${start.searchParams.get("port")}`,
	);
	url.searchParams.set("state", start.searchParams.get("state") ?? "");
	return url;
}
test("Accounts sign-in requires a TikTok channel and only its initial socket response has the URL", async () => {
	const { call } = setup();
	const badBodies: Record<string, Json>[] = [
		{ mode: "accounts" },
		{ mode: "discovery", channel: channel.id },
		{ mode: "invalid" },
		{ mode: "discovery", access_token: secret },
		{ mode: "accounts", channel: channel.id, local_only: true },
	];
	for (const fields of badBodies)
		await expect(call("POST", ["connect"], fields)).rejects.toMatchObject({
			body: { code: "bad_params" },
		});
	const fields = { mode: "accounts", channel: "Demo" };
	const c = (await call("POST", ["connect"], fields))
		.connection as unknown as TikTokBusinessConnection;
	expect(c).toMatchObject({
		mode: "accounts",
		status: "waiting",
		channel_id: channel.id,
	});
	const url = callback(c.authorizeUrl);
	await expect(call("POST", ["connect"], fields)).rejects.toMatchObject({
		body: { code: "busy" },
	});
	for (const local of [true, false]) {
		const poll = await call("GET", ["connections", c.id], {}, local);
		expect(poll.connection).toEqual({
			id: c.id,
			status: "waiting",
			channel_id: channel.id,
			mode: "accounts",
		});
	}
	url.searchParams.set("error", "access_denied");
	await fetch(url);
	const result = await call("GET", ["connections", c.id]);
	expect(result.connection).toMatchObject({
		status: "failed",
		error: { code: "login_failed" },
	});
	expect(JSON.stringify(result)).not.toContain(
		url.searchParams.get("state") ?? "",
	);
	expect(result.connection).not.toHaveProperty("authorizeUrl");
	await expect(call("GET", ["connections", "gone"])).rejects.toMatchObject({
		status: 404,
		body: { code: "no_connection" },
	});
});
test("the port opens a browser without exposing the sign-in address and cancels on launch failure", async () => {
	const { publisher } = setup();
	const start = (open: (address: string) => Promise<true | string>) =>
		tikTokBusinessRoute(
			"POST",
			["connect"],
			async () => ({ mode: "discovery" }),
			publisher,
			false,
			open,
		);
	await expect(start(async () => secret)).rejects.toMatchObject({
		status: 502,
		body: { code: "open_failed" },
	});
	let launched = "";
	const view = await start(async (address) => {
		launched = address;
		return true;
	});
	const url = callback(launched);
	expect(view).toMatchObject({
		ok: true,
		opened: true,
		connection: { mode: "discovery", status: "waiting" },
	});
	expect(JSON.stringify(view)).not.toContain(
		url.searchParams.get("state") ?? "",
	);
	expect(JSON.stringify(view)).not.toContain("authorizeUrl");
});
test("an unexpected disconnect failure cannot encourage retries or reveal private details", async () => {
	const { publisher, call } = setup();
	const revoke = spyOn(publisher, "disconnectTikTokBusiness").mockRejectedValue(
		new Error(secret),
	);
	cleanup.push(() => revoke.mockRestore());
	const result = call("POST", ["disconnect"], { mode: "discovery" });
	await expect(result).rejects.toMatchObject({
		status: 409,
		body: { code: "action_uncertain", retryable: false },
	});
	await expect(result).rejects.not.toThrow(secret);
	expect(revoke).toHaveBeenCalledTimes(1);
});
test.each([true, false])(
	"Discovery: choose after consent and revoke only by socket, confirmed=%p",
	async (confirmed) => {
		const { publisher, call, response, requests } = setup();
		// Use the real local callback and flow. The only replaced step is opening the test relay answer.
		const open = spyOn(AuthRelay, "openTokens").mockResolvedValue(grant);
		cleanup.push(() => open.mockRestore());
		const c = (
			await call("POST", ["connect"], {
				mode: "discovery",
			})
		).connection as unknown as TikTokBusinessConnection;
		const url = callback(c.authorizeUrl);
		url.searchParams.set("tokens", "fake-envelope");
		expect((await fetch(url)).ok).toBe(true);
		const pending = await call("GET", ["connections", c.id], {}, false);
		expect(pending.connection).toEqual({
			id: c.id,
			mode: "discovery",
			status: "choose",
			advertiser_ids: grant.advertiser_ids,
		});
		const choose = (advertiser_id: string) =>
			call("POST", ["connections", c.id, "choose"], { advertiser_id }, false);
		await expect(choose("1000")).rejects.toMatchObject({
			body: { code: "bad_params" },
		});
		const advertiser = grant.advertiser_ids[0] as string;
		const done = await choose(advertiser);
		expect(done.connection).toEqual({
			id: c.id,
			mode: "discovery",
			status: "connected",
			advertiser_id: advertiser,
		});
		const state = await call("GET", [], {}, false);
		expect(state).toEqual({
			ok: true,
			available: true,
			accounts: [{ channel_id: channel.id, connected: false }],
			discovery: { connected: true, advertiser_id: advertiser },
		});
		for (const unsafe of [
			secret,
			grant.sealed_revoke_token,
			"deviceKey",
			"authorizeUrl",
			"accessToken",
			"fake-login-token",
		])
			expect(JSON.stringify([pending, done, state])).not.toContain(unsafe);
		const registry = loadDiscoveryRegistry(
			undefined,
			publisher.tiktokDiscoveryGrant,
		);
		expect(registry.get(TIKTOK_TRENDS_PROVIDER)?.available()).toBe(true);
		const disconnect = (socket: boolean, local?: Json) =>
			call(
				"POST",
				["disconnect"],
				{
					mode: "discovery",
					...(local !== undefined ? { local_only: local } : {}),
				},
				socket,
			);
		for (const local of [true, false])
			await expect(disconnect(false, local)).rejects.toMatchObject({
				status: 403,
				body: { code: "socket_only" },
			});
		await expect(disconnect(true, "yes")).rejects.toMatchObject({
			body: { code: "bad_params" },
		});
		expect(requests).toHaveLength(0);
		response.ok = confirmed;
		if (confirmed) {
			expect(await disconnect(true)).toEqual({
				ok: true,
				disconnected: true,
				revoked: true,
			});
		} else {
			await expect(disconnect(true)).rejects.toMatchObject({
				status: 409,
				body: { code: "action_uncertain", retryable: false },
			});
			expect(await call("GET", [])).toMatchObject({
				discovery: { connected: true },
			});
			expect(await disconnect(true, true)).toEqual({
				ok: true,
				disconnected: true,
				revoked: false,
			});
		}
		expect(requests).toEqual(["/v1/tiktok-business/revoke"]);
		expect(await call("GET", [])).toMatchObject({
			discovery: { connected: false },
		});
		expect(publisher.store.channel(channel.id)).toEqual(channel);
	},
);
