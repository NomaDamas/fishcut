// The real relay protocol and one-time loopback, with synthetic providers only.
// No device vault, browser or external HTTP requests are used.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../../../auth-relay/src/relay.ts";
import { TikTokTrendsProvider } from "../../discovery/tiktok-trends.ts";
import type { SecurityRunner } from "../../providers/keys.ts";
import {
	ITEM_MISSING_EXIT,
	LOCKED_EXIT,
	NO_ANSWER,
} from "../../providers/test/security-answers.ts";
import oauth from "../oauth.json" with { type: "json" };
import { Publisher } from "../publisher.ts";
import type { TikTokBusinessConnection } from "../tiktok-business-auth.ts";
import {
	KeychainVault,
	MemoryVault,
	readCredentials,
	saveCredentials,
} from "../vault.ts";
import { CANARY, startFakePlatforms } from "./fake-platform-server.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
const channel = "ch_test";
const video = "7450000000001234567";
const advertiser = "7150000000000001111";
const discoveryToken = "discovery-CANARY-access";
const access = "accounts-CANARY-access";
const refresh = "accounts-CANARY-refresh";
const relayURL = "https://relay.invalid";
const service = "https://business-api.tiktok.com";
const scope = oauth.tiktokBusinessScopes.join(",");
const ok = (data: unknown) => Response.json({ code: 0, data });

function setup(profile = true) {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-business-auth-"));
	const vault = new MemoryVault();
	let now = Date.now();
	const state = {
		username: "creator",
		businessId: "business-open-id",
		itemId: video,
		scope,
		advertisers: [advertiser, "991"],
		lost: false,
		forbidRefresh: false,
	};
	const display = startFakePlatforms({
		ttScopes:
			"user.info.basic,video.upload,video.list,user.info.stats" +
			(profile ? ",user.info.profile" : ""),
	});
	display.catalog.ttVideos = [
		{ id: video, title: "Demo", views: 42, likes: 1, shares: 0, comments: 0 },
	];
	const events: { path: string; token: string | null }[] = [];
	let rotation = 0;
	const mock = async (
		input: Request | string | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const path = url.pathname;
		if (url.origin === display.url) {
			if (
				path.endsWith("/user/info/") &&
				url.searchParams.get("fields") === "open_id,username"
			)
				return Response.json({
					data: { user: { open_id: "tt-open-1", username: "Creator" } },
					error: { code: "ok" },
				});
			return fetch(input, init);
		}
		if (url.origin === relayURL) {
			if (path.endsWith("/revoke") && state.lost) {
				events.push({ path, token: null });
				throw Error(access);
			}
			return relay(new Request(url.href, init));
		}
		if (url.origin !== service) throw new Error("unexpected request");
		const token = new Headers(init?.headers).get("Access-Token");
		events.push({ path, token });
		if (path.endsWith("/business/get/"))
			return ok({ username: state.username });
		if (path.endsWith("/business/video/list/"))
			return ok({ videos: [{ item_id: state.itemId, reach: 36 }] });
		if (path.endsWith("/oauth2/access_token/"))
			return ok({
				advertiser_ids: state.advertisers,
				access_token: discoveryToken,
			});
		if (path.endsWith("/discovery/trending_list/")) {
			expect(url.searchParams.get("advertiser_id")).toBe(advertiser);
			return ok({ list: [] });
		}
		if (path.endsWith("/revoke/") || path.endsWith("/revoke_token/"))
			return ok({});
		if (path.endsWith("/refresh_token/")) {
			rotation++;
			if (state.forbidRefresh)
				return Response.json({ code: 40105, message: access }, { status: 400 });
		} else if (!path.endsWith("/tt_user/oauth2/token/"))
			throw new Error("unexpected API");
		return ok({
			open_id: state.businessId,
			scope: state.scope,
			access_token: access + rotation,
			refresh_token: refresh + rotation,
			expires_in: 3600,
			refresh_token_expires_in: 86400,
		});
	};
	const relay = (request: Request): Promise<Response> =>
		handle(
			request,
			{
				STATE_KEY: CANARY.relayStateKey,
				PUBLIC_URL: relayURL,
				TIKTOK_BUSINESS_APP_ID: "7200000000000111234",
				TIKTOK_BUSINESS_APP_SECRET: CANARY.relayTtSecret,
				ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
				RATE_LIMITER: { limit: async () => ({ success: true }) },
			},
			{ now: () => now, fetch: mock },
		);
	const env = {
		FISHCUT_API_BASE_TIKTOK: display.url,
		FISHCUT_TIKTOK_CLIENT_KEY: "fake",
		FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
		FISHCUT_AUTH_RELAY_URL: relayURL,
		FISHCUT_TIKTOK_BUSINESS_CHANNEL_ID: channel,
		FISHCUT_TIKTOK_BUSINESS_ID: "legacy-id",
		TIKTOK_BUSINESS_API_KEY: "manual-token",
	};
	const create = () =>
		new Publisher({
			dir,
			env,
			vault,
			fetch: mock as typeof fetch,
			now: () => now,
		});
	const pub = create();
	pub.store.saveChannel({
		id: channel,
		platform: "tiktok",
		name: "Synthetic",
		account: { id: "tt-open-1", title: "Example" },
		createdAt: new Date(now).toISOString(),
	});
	saveCredentials(vault, channel, {
		platform: "tiktok",
		channelId: "tt-open-1",
		refreshToken: CANARY.ttRefresh1,
		app: "own",
	});
	const callback = async (connection: TikTokBusinessConnection) => {
		const redirect = await relay(new Request(connection.authorizeUrl));
		const cookie = redirect.headers.get("set-cookie")?.split(";")[0] ?? "";
		const to = new URL(redirect.headers.get("location") ?? "");
		const answer = new URL(to.searchParams.get("redirect_uri") ?? "");
		answer.searchParams.set("state", to.searchParams.get("state") ?? "");
		answer.searchParams.set(
			connection.mode === "accounts" ? "code" : "auth_code",
			"synthetic-code",
		);
		const result = await relay(
			new Request(answer.href, { headers: { cookie } }),
		);
		const local = new URL(result.headers.get("location") ?? "");
		if (
			local.hostname !== "127.0.0.1" ||
			local.port !== new URL(connection.authorizeUrl).searchParams.get("port")
		)
			throw Error("not a local callback");
		return local;
	};
	const login = async (mode: "accounts" | "discovery") => {
		const c = await pub.startTikTokBusiness(
			mode,
			mode === "accounts" ? channel : undefined,
		);
		const local = await callback(c);
		await fetch(local, { redirect: "error" });
		return pub.tiktokBusinessConnection(c.id);
	};
	const snapshot = () =>
		JSON.stringify([
			pub.tiktokBusinessStatus(),
			readFileSync(join(dir, "state.json"), "utf8"),
		]);
	cleanups.push(() => {
		pub.cancelPendingTikTokBusiness();
		display.stop();
		rmSync(dir, { recursive: true, force: true });
	});
	return {
		dir,
		env,
		pub,
		vault,
		events,
		login,
		callback,
		create,
		mock,
		state,
		advance: (ms: number) => {
			now += ms;
		},
		snapshot,
	};
}

test("Business Accounts binds a verified username to the Display channel and rotates a sealed grant across restarts", async () => {
	const { pub, login, vault, create, events, advance, snapshot } = setup();
	const connection = await login("accounts");
	expect(connection).toMatchObject({
		status: "connected",
		channel_id: channel,
	});
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(true);
	expect(events.find((e) => e.path.endsWith("/business/get/"))?.token).toBe(
		`${access}0`,
	);
	expect(JSON.stringify([...vault.items.values()])).not.toContain(refresh);
	for (const secret of [
		refresh,
		access,
		CANARY.ttRefresh2,
		CANARY.relayTtSecret,
	])
		expect(snapshot() + JSON.stringify(connection)).not.toContain(secret);
	await expect(pub.disconnect(channel)).rejects.toMatchObject({
		code: "business_connected",
	});
	const restarted = create();
	expect((await restarted.syncChannel(channel, { manual: true })).status).toBe(
		"synced",
	);
	expect(events.at(-1)?.token).toBe(`${access}0`);
	advance(3600_000);
	expect((await restarted.syncChannel(channel, { manual: true })).status).toBe(
		"synced",
	);
	expect(events.at(-1)?.token).toBe(`${access}1`);
	expect(events.filter((e) => e.path.endsWith("/refresh_token/"))).toHaveLength(
		1,
	);
	expect(await restarted.disconnectTikTokBusiness("accounts", channel)).toEqual(
		{ disconnected: true, revoked: true },
	);
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(false);
	expect(readCredentials(vault, channel)?.platform).toBe("tiktok");
});

test("Discovery consent never selects an advertiser silently and outranks a manual key", async () => {
	const { pub, login, events, mock, snapshot, vault } = setup();
	const before = readCredentials(vault, channel);
	const c = await login("discovery");
	expect(c).toMatchObject({
		status: "choose",
		advertiser_ids: [advertiser, "991"],
	});
	expect(pub.tiktokBusinessStatus().discovery.connected).toBe(false);
	await expect(
		pub.chooseTikTokAdvertiser(c?.id ?? "", "123"),
	).rejects.toMatchObject({ code: "bad_params" });
	const selected = await pub.chooseTikTokAdvertiser(c?.id ?? "", advertiser);
	expect(selected.status).toBe("connected");
	expect(pub.tiktokBusinessStatus().discovery).toEqual({
		connected: true,
		advertiser_id: advertiser,
	});
	const provider = new TikTokTrendsProvider({
		grant: pub.tiktokDiscoveryGrant,
		env: { FISHCUT_TIKTOK_ADVERTISER_ID: "555" },
		keys: () => {
			throw Error("manual key used");
		},
		fetch: mock,
	});
	expect(provider.available()).toBe(true);
	const result = await provider.search(
		{ query: "*", period: "week", platform: "tiktok", limit: 5 },
		new AbortController().signal,
	);
	expect(result.candidates).toHaveLength(0);
	expect(events.at(-1)?.token).toBe(discoveryToken);
	expect(snapshot() + JSON.stringify([c, selected, result])).not.toContain(
		discoveryToken,
	);
	expect(await pub.disconnectTikTokBusiness("discovery")).toEqual({
		disconnected: true,
		revoked: true,
	});
	expect(events.at(-1)?.token).toBe(discoveryToken);
	expect(readCredentials(vault, channel)).toEqual(before);
});

test("a single advertiser still requires selection; a broken grant cannot fall back to a manual secret", async () => {
	const { state, login, pub, vault, create } = setup();
	state.advertisers = [advertiser];
	const c = await login("discovery");
	expect(c?.status).toBe("choose");
	await pub.chooseTikTokAdvertiser(c?.id ?? "", advertiser);
	const restarted = create();
	expect(restarted.tiktokDiscoveryGrant.present()).toBe(true);
	const key = [...vault.items.keys()].find((k) => k.endsWith(":discovery"));
	if (!key) throw Error("no stored grant");
	vault.set(key, "bad");
	let manual = 0;
	const provider = new TikTokTrendsProvider({
		grant: restarted.tiktokDiscoveryGrant,
		env: { FISHCUT_TIKTOK_ADVERTISER_ID: "555" },
		keys: () => {
			manual++;
			return undefined;
		},
		fetch: async () => {
			throw Error("unexpected request");
		},
	});
	await expect(
		provider.search(
			{ query: "*", period: "week", platform: "tiktok", limit: 5 },
			new AbortController().signal,
		),
	).rejects.toThrow();
	expect(manual).toBe(0);
	expect(restarted.tiktokBusinessStatus().discovery).toEqual({
		connected: true,
	});
	expect(
		(
			await restarted.disconnectTikTokBusiness("discovery", undefined, {
				localOnly: true,
			})
		).revoked,
	).toBe(false);
});

test.skipIf(process.platform !== "darwin")(
	"a grant that a locked keychain holds back is still there; a keychain that gives no answer says so (#2900)",
	() => {
		const { dir, env } = setup();
		const status = (security: SecurityRunner) => {
			const vault = new KeychainVault(env, security, async (argv) =>
				security(argv),
			);
			return new Publisher({ dir, env, vault }).tiktokBusinessStatus();
		};
		const locked = status((argv) => ({
			exitCode: argv.includes("-w") ? LOCKED_EXIT : 0,
			stdout: "",
		}));
		expect(locked.discovery).toEqual({ connected: true });
		expect(() =>
			status(() => ({
				exitCode: ITEM_MISSING_EXIT,
				stdout: "",
				stderr: NO_ANSWER,
			})),
		).toThrow(expect.objectContaining({ code: "keychain_unavailable" }));
	},
);

test("a changed channel between consent and callback cannot acquire the original user's grant", async () => {
	const { pub, callback, events } = setup();
	const c = await pub.startTikTokBusiness("accounts", channel);
	const local = await callback(c);
	const old = pub.store.channel(channel);
	if (!old) throw Error("missing channel");
	pub.store.saveChannel({
		...old,
		account: { id: "someone_else", title: "Other" },
	});
	expect((await fetch(local, { redirect: "error" })).status).toBe(400);
	expect(pub.tiktokBusinessConnection(c.id)).toMatchObject({
		status: "failed",
		error: { code: "identity_mismatch" },
	});
	expect(events.filter((e) => e.path.endsWith("/business/get/"))).toHaveLength(
		0,
	);
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(false);
});

test("a changed Business account during renewal or an expired refresh grant never authorizes a new channel", async () => {
	const { pub, login, state, advance, events } = setup();
	expect((await login("accounts"))?.status).toBe("connected");
	state.businessId = "unauthorized-other";
	advance(3600_000);
	expect((await pub.syncChannel(channel, { manual: true })).status).toBe(
		"partial",
	);
	expect(
		events.filter((e) => e.path.endsWith("/business/video/list/")),
	).toHaveLength(0);
	advance(86400_000);
	await expect(
		pub.disconnectTikTokBusiness("accounts", channel),
	).rejects.toMatchObject({ code: "token_rejected" });
	expect(events.filter((e) => e.path.endsWith("/refresh_token/"))).toHaveLength(
		1,
	);
	expect(
		await pub.disconnectTikTokBusiness("accounts", channel, {
			localOnly: true,
		}),
	).toEqual({ disconnected: true, revoked: false });
	expect((await pub.disconnect(channel)).channel).toBe(channel);
});

test("profile mismatch and missing scopes leave no Business grant", async () => {
	const { pub, login, state } = setup();
	state.username = "someone_else";
	expect(await login("accounts")).toMatchObject({
		status: "failed",
		error: { code: "identity_mismatch" },
	});
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(false);
	state.scope = "video.list";
	expect(await login("accounts")).toMatchObject({
		status: "failed",
		error: { code: "scope_missing" },
	});
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(false);
});

test("no advertiser is a terminal result, and only known errors have specific text", async () => {
	const { pub, state, callback, vault } = setup();
	state.advertisers = [];
	const before = [...vault.items.keys()];
	for (const value of [
		"no_advertiser",
		"business_request_rejected",
		"untrusted_diagnostic",
	]) {
		const c = await pub.startTikTokBusiness("discovery");
		const u = await callback(c);
		expect(u.searchParams.get("error")).toBe("no_advertiser");
		u.searchParams.set("error", value);
		const r = await fetch(u, { redirect: "error" });
		expect(r.status).toBe(400);
		const message = await r.text();
		expect(message).not.toContain("untrusted_diagnostic");
		const result = pub.tiktokBusinessConnection(c.id);
		expect(result?.status).toBe("failed");
		expect(result?.error?.code).toBe(
			value === "untrusted_diagnostic" ? "login_failed" : value,
		);
		if (value === "no_advertiser") {
			expect(message).toContain("authorized advertiser");
			expect(result?.error?.message).toBe(message);
		}
		expect(JSON.stringify(result)).not.toContain(discoveryToken);
		expect([...vault.items.keys()]).toEqual(before);
	}
});

test("without a username scope, require an exact shared video id and never mix another channel's metrics", async () => {
	const { login, state, events, pub } = setup(false);
	state.itemId = "7777";
	expect(await login("accounts")).toMatchObject({
		status: "failed",
		error: { code: "identity_mismatch" },
	});
	state.itemId = video;
	expect((await login("accounts"))?.status).toBe("connected");
	expect(events.some((e) => e.path.endsWith("/business/get/"))).toBe(false);
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(true);
});

test("a refused refresh leaves Display metrics intact without falling back to a manual key", async () => {
	const { pub, login, advance, state, events } = setup();
	expect((await login("accounts"))?.status).toBe("connected");
	state.forbidRefresh = true;
	advance(3600_000);
	const result = await pub.syncChannel(channel, { manual: true });
	expect(result.status).toBe("partial");
	expect(result.errors.some((e) => e.scope === "tiktok_business")).toBe(true);
	expect(events.some((e) => e.token === "manual-token")).toBe(false);
	expect(
		pub.store.channelAnalysis()?.channels[0]?.videos[0]?.observations[0]?.values
			.views,
	).toBe(42);
});

test("confirmed revoke followed by a locked keychain needs only local cleanup", async () => {
	const { pub, login, vault, events } = setup();
	const c = await login("discovery");
	await pub.chooseTikTokAdvertiser(c?.id ?? "", advertiser);
	const remove = vault.delete;
	vault.delete = () => {
		throw new Error("keychain refused");
	};
	await expect(pub.disconnectTikTokBusiness("discovery")).rejects.toMatchObject(
		{ code: "revoked_local_cleanup_failed", uncertain: false },
	);
	vault.delete = remove;
	expect(
		await pub.disconnectTikTokBusiness("discovery", undefined, {
			localOnly: true,
		}),
	).toEqual({ disconnected: true, revoked: false });
	expect(
		events.filter((e) => e.path.endsWith("/oauth2/revoke_token/")),
	).toHaveLength(1);
});

test("revocation uncertainty is retained for explicit local removal, without automatic replay", async () => {
	const { pub, login, state, events } = setup();
	const c = await login("discovery");
	await pub.chooseTikTokAdvertiser(c?.id ?? "", advertiser);
	state.lost = true;
	await expect(pub.disconnectTikTokBusiness("discovery")).rejects.toMatchObject(
		{ code: "revoke_uncertain", uncertain: true },
	);
	expect(pub.tiktokBusinessStatus().discovery.connected).toBe(true);
	expect(
		await pub.disconnectTikTokBusiness("discovery", undefined, {
			localOnly: true,
		}),
	).toEqual({ disconnected: true, revoked: false });
	expect(events.filter((e) => e.path.endsWith("/revoke"))).toHaveLength(1);
});

test("owner sign-in without a callback only times out at five minutes and stores no grant", async () => {
	const { pub, advance, events } = setup();
	const c = await pub.startTikTokBusiness("accounts", channel);
	const connection = () => pub.tiktokBusinessConnection(c.id);
	advance(299_999);
	expect(connection()?.status).toBe("waiting");
	advance(1);
	expect(connection()).toMatchObject({
		status: "failed",
		authorizeUrl: "",
		error: { code: "login_timeout" },
	});
	expect(pub.tiktokBusinessStatus().accounts[0]?.connected).toBe(false);
	expect(events).toHaveLength(0);
});

test("loopback checks state, cancellation, expired choices, and independent authorization modes", async () => {
	const { pub, callback, advance } = setup();
	await expect(pub.startTikTokBusiness("accounts")).rejects.toMatchObject({
		code: "no_channel",
	});
	await expect(
		pub.startTikTokBusiness("discovery", channel),
	).rejects.toMatchObject({ code: "bad_params" });
	const start = await pub.startTikTokBusiness("discovery");
	await expect(pub.startTikTokBusiness("discovery")).rejects.toMatchObject({
		code: "busy",
	});
	const correct = await callback(start);
	const wrong = new URL(correct);
	wrong.searchParams.set("state", "wrong");
	expect((await fetch(wrong, { redirect: "error" })).status).toBe(400);
	expect(pub.tiktokBusinessConnection(start.id)?.status).toBe("waiting");
	expect((await fetch(correct, { redirect: "error" })).status).toBe(200);
	advance(301000);
	expect(pub.tiktokBusinessConnection(start.id)?.status).toBe("failed");
	await expect(
		pub.chooseTikTokAdvertiser(start.id, advertiser),
	).rejects.toMatchObject({ code: "no_connection" });
	const later = await pub.startTikTokBusiness("discovery");
	pub.cancelTikTokBusiness(later.id);
	expect(pub.tiktokBusinessConnection(later.id)).toBeUndefined();
});
