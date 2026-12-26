// The relay against mocked Meta and TikTok endpoints (no real service): Meta's signed state and the code traded at the
// callback with the answer encrypted to the daemon's one-time key, TikTok's own PKCE (desktop flow), the sealed TikTok
// refresh token, input validation, the kill switch, the rate limits, and that no answer or error carries a secret, a
// code or a token it was not meant to. Each security check of src/relay.ts has a test that fails without it
// (apps/auth-relay/README.md "시험", the mutation pass).
import { describe, expect, test } from "bun:test";
import { createHash, webcrypto } from "node:crypto";
import oauth from "../../../packages/core/publishing/oauth.json" with {
	type: "json",
};
import {
	type Deps,
	type Env,
	handle,
	LOOPBACK_PATH,
	pseudonymOf,
	ROUTES,
	TIKTOK_LOOPBACK_PATH,
} from "../src/relay.ts";

const subtle = webcrypto.subtle;
const SECRETS = {
	META_APP_SECRET: "meta-secret-CANARY-0001",
	TIKTOK_CLIENT_SECRET: "tt-secret-CANARY-0002",
	STATE_KEY: "state-key-CANARY-0003-at-least-32-chars",
};
const always = { limit: async () => ({ success: true }) };
const env: Env = {
	META_APP_ID: "111",
	META_CONFIG_ID: "222",
	TIKTOK_CLIENT_KEY: "ttkey",
	PUBLIC_URL: "https://auth.example.test",
	...SECRETS,
	// the bindings answer yes here (their refusals have their own tests); without them the in-isolate count is shared by
	// every test file of the process
	RATE_LIMITER: always,
	ACCOUNT_LIMITER: always,
};
const RELAY = "https://auth.example.test";

interface Seen {
	url: URL;
	body: string;
}

/**
 * A fake of the services: records each call, answers like the service would. Meta takes a code once. TikTok keeps what
 * the real one keeps: each code's PKCE challenge and redirect URI (checked at the token call), and which account a
 * refresh token is for (a refresh replaces it).
 */
function services(over: Partial<Record<string, () => Response>> = {}) {
	const seen: Seen[] = [];
	const metaUsed = new Set<string>();
	const codes = new Map<
		string,
		{ challenge: string; redirect: string; openId: string }
	>();
	const refreshFor = new Map<string, string>();
	const revoked: string[] = [];
	/** The person allows on TikTok's consent page: TikTok sends the browser to redirect_uri with a new code. */
	const consent = (to: URL, openId = "open1") => {
		const code = `TT-CODE-${codes.size + 1}`;
		codes.set(code, {
			challenge: to.searchParams.get("code_challenge") ?? "",
			redirect: to.searchParams.get("redirect_uri") ?? "",
			openId,
		});
		return code;
	};
	const f = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const body = init?.body ? String(init.body) : "";
		seen.push({ url, body });
		const j = (v: unknown, status = 200) =>
			new Response(JSON.stringify(v), { status });
		const key = url.pathname;
		if (over[key]) return over[key]?.() as Response;
		if (key.endsWith("/oauth/access_token")) {
			const code = url.searchParams.get("code");
			if (code?.startsWith("IG-CODE") && !metaUsed.has(code)) {
				metaUsed.add(code);
				return j({ access_token: "ig-short-CANARY" });
			}
			if (url.searchParams.get("fb_exchange_token") === "ig-short-CANARY")
				return j({ access_token: "ig-long-CANARY", expires_in: 5184000 });
			return j({ error: { code: 100, message: "echo" } }, 400);
		}
		if (key.endsWith("/debug_token"))
			return j({
				data: {
					is_valid: true,
					app_id: "111",
					type: "USER",
					user_id: "meta-user-1",
					scopes: [
						"instagram_basic",
						"instagram_content_publish",
						"pages_show_list",
					],
				},
			});
		// access tokens use the tests' placeholder form: a fixed four-digit number per open id
		const accessNo: Record<string, string> = { open1: "0001", victim: "0003" };
		const tokens = (openId: string, n: number) => {
			const refresh = `tt-refresh-CANARY-${openId}-${n}`;
			refreshFor.set(refresh, openId);
			return j({
				access_token: `tt-access-CANARY-${accessNo[openId] ?? "0000"}`,
				refresh_token: refresh,
				open_id: openId,
				scope: "user.info.basic,video.upload",
				refresh_expires_in: 86400,
				extra: "dropped",
			});
		};
		const refused = j(
			{ error: "invalid_grant", error_description: `echo ${body}` },
			400,
		);
		if (key === "/v2/oauth/token/") {
			const form = new URLSearchParams(body);
			if (form.get("client_secret") !== SECRETS.TIKTOK_CLIENT_SECRET)
				return refused;
			if (form.get("grant_type") === "authorization_code") {
				const c = codes.get(form.get("code") ?? "");
				// TikTok's desktop PKCE: hex SHA-256 of the verifier, and the same redirect URI
				if (
					!c ||
					createHash("sha256")
						.update(form.get("code_verifier") ?? "")
						.digest("hex") !== c.challenge ||
					form.get("redirect_uri") !== c.redirect
				)
					return refused;
				codes.delete(form.get("code") ?? "");
				return tokens(c.openId, 1);
			}
			const used = form.get("refresh_token") ?? "";
			const openId = refreshFor.get(used);
			if (!openId) return refused;
			refreshFor.delete(used);
			return tokens(openId, Number(used.split("-").pop()) + 1);
		}
		if (key === "/v2/oauth/revoke/") {
			revoked.push(new URLSearchParams(body).get("token") ?? "");
			return j({});
		}
		return j({}, 404);
	}) as typeof fetch;
	const deps: Deps = { fetch: f, now: () => Date.UTC(2026, 10, 14) };
	return { seen, deps, consent, revoked };
}

const verifier = "v".repeat(50);
/** TikTok's desktop PKCE challenge is hex. */
const ttChallenge = createHash("sha256").update(verifier).digest("hex");
const appState = "app-state-0123456789";
const deviceKey = "d".repeat(43);
const hash = (key: string) =>
	createHash("sha256").update(key).digest("base64url");
const deviceKeyHash = hash(deviceKey);

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
/** The daemon's one-time key pair of a Meta sign-in (packages/core/publishing/relay.ts `AuthRelay.keyPair`). */
async function appKeyPair() {
	const pair = (await subtle.generateKey(ECDH, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const raw = await subtle.exportKey("raw", pair.publicKey);
	return {
		publicKey: Buffer.from(raw as ArrayBuffer).toString("base64url"),
		privateKey: pair.privateKey,
	};
}

/** Opens the relay's encrypted token answer, written here apart from the app's `AuthRelay.openTokens`. */
async function open(privateKey: CryptoKey, sealed: string, aad: string) {
	const bytes = new Uint8Array(Buffer.from(sealed, "base64url"));
	const theirs = await subtle.importKey(
		"raw",
		bytes.slice(0, 65),
		ECDH,
		false,
		[],
	);
	const shared = await subtle.deriveBits(
		{ name: "ECDH", public: theirs },
		privateKey,
		256,
	);
	const key = await subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: bytes.slice(0, 65),
			info: new TextEncoder().encode("fishcut-auth-relay|tokens|v1"),
		},
		await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]),
		{ name: "AES-GCM", length: 256 },
		false,
		["decrypt"],
	);
	const plain = await subtle.decrypt(
		{
			name: "AES-GCM",
			iv: bytes.slice(65, 77),
			additionalData: new TextEncoder().encode(aad),
		},
		key,
		bytes.slice(77),
	);
	return JSON.parse(new TextDecoder().decode(plain));
}

/** A state signed the way the relay signs (HKDF of STATE_KEY, HMAC-SHA256), made here to test what the relay checks. */
async function signedState(stateKey: string, body: unknown): Promise<string> {
	const base = await subtle.importKey(
		"raw",
		new TextEncoder().encode(stateKey),
		"HKDF",
		false,
		["deriveKey"],
	);
	const key = await subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: new TextEncoder().encode("fishcut-auth-relay"),
			info: new TextEncoder().encode("instagram-state|v2"),
		},
		base,
		{ name: "HMAC", hash: "SHA-256", length: 256 },
		false,
		["sign"],
	);
	const text = Buffer.from(JSON.stringify(body)).toString("base64url");
	const mac = await subtle.sign("HMAC", key, new TextEncoder().encode(text));
	return `${text}.${Buffer.from(mac).toString("base64url")}`;
}

/** Meta's part of a sign-in: authorize with this daemon's key, then the address the relay signed (Meta hands it back). */
async function metaAuthorize(deps: Deps, publicKey: string, e: Env = env) {
	const a = await handle(
		new Request(
			`${RELAY}/v1/instagram/authorize?port=51234&state=${appState}&ecdh=${publicKey}`,
		),
		e,
		deps,
	);
	expect(a.status).toBe(302);
	const to = new URL(a.headers.get("location") ?? "");
	return { to, signed: to.searchParams.get("state") ?? "" };
}

/** Meta answers to the relay's callback; the relay trades the code there and sends the browser on to 127.0.0.1. */
async function metaCallback(
	deps: Deps,
	signed: string,
	code = "IG-CODE",
	e: Env = env,
) {
	const r = await handle(
		new Request(
			`${RELAY}/v1/instagram/callback?code=${code}&state=${encodeURIComponent(signed)}`,
		),
		e,
		deps,
	);
	return { r, back: new URL(r.headers.get("location") ?? "http://none/") };
}

/** The address of a TikTok sign-in (the relay's authorize answers a 302 to TikTok). */
async function tiktokAuthorize(deps: Deps, extra = "", c = ttChallenge) {
	const a = await handle(
		new Request(
			`${RELAY}/v1/tiktok/authorize?port=51234&state=${appState}&code_challenge=${c}${extra}`,
		),
		env,
		deps,
	);
	expect(a.status).toBe(302);
	return new URL(a.headers.get("location") ?? "");
}

const post = (path: string, b: unknown, headers: Record<string, string> = {}) =>
	new Request(`${RELAY}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(b),
	});

const answers: string[] = [];
async function read(r: Response) {
	const text = await r.text();
	answers.push(text);
	return { status: r.status, body: JSON.parse(text) };
}

/** A whole TikTok connection: authorize, consent as `openId`, token with this device key. */
async function connectTikTok(
	svc: ReturnType<typeof services>,
	openId = "open1",
	key = deviceKey,
	e: Env = env,
) {
	const to = await tiktokAuthorize(svc.deps);
	const code = svc.consent(to, openId);
	return read(
		await handle(
			post("/v1/tiktok/token", {
				code,
				code_verifier: verifier,
				port: "51234",
				device_key_hash: hash(key),
			}),
			e,
			svc.deps,
		),
	);
}

describe("Instagram: the code is traded at the callback, the daemon gets only an encrypted answer", () => {
	test("authorize signs the daemon's port, state and key; the callback trades the code and sends only ciphertext to 127.0.0.1", async () => {
		const { deps, seen } = services();
		const app = await appKeyPair();
		const { to, signed } = await metaAuthorize(deps, app.publicKey);
		expect(to.origin + to.pathname).toBe(
			"https://www.facebook.com/v26.0/dialog/oauth",
		);
		expect(to.searchParams.get("client_id")).toBe("111");
		expect(to.searchParams.get("config_id")).toBe("222");
		expect(to.searchParams.get("response_type")).toBe("code");
		expect(to.searchParams.get("redirect_uri")).toBe(
			`${RELAY}/v1/instagram/callback`,
		);
		expect(signed).not.toContain(appState); // signed and encoded, not the app's bare state
		expect(to.href).not.toContain(SECRETS.META_APP_SECRET);
		const { r, back } = await metaCallback(deps, signed);
		expect(r.status).toBe(302);
		expect(back.origin).toBe("http://127.0.0.1:51234");
		expect(back.pathname).toBe(LOOPBACK_PATH);
		expect([...back.searchParams.keys()].sort()).toEqual(["state", "tokens"]);
		expect(back.searchParams.get("state")).toBe(appState);
		// neither Meta's code nor a token is readable in the address the browser keeps
		expect(back.href).not.toContain("IG-CODE");
		expect(back.href).not.toContain("CANARY");
		const answer = await open(
			app.privateKey,
			back.searchParams.get("tokens") ?? "",
			`instagram|${appState}`,
		);
		expect(answer).toEqual({
			access_token: "ig-long-CANARY",
			expires_in: 5184000,
			scopes: [
				"instagram_basic",
				"instagram_content_publish",
				"pages_show_list",
			],
			missing: ["pages_read_engagement"],
		});
		expect(seen.map((s) => s.url.pathname)).toEqual([
			"/v26.0/oauth/access_token",
			"/v26.0/debug_token",
			"/v26.0/oauth/access_token",
		]);
		expect(seen[0]?.url.searchParams.get("redirect_uri")).toBe(
			`${RELAY}/v1/instagram/callback`,
		);
	});

	test("a code read later (browser history) with the attacker's own fresh sign-in is spent: Meta takes a code once", async () => {
		const { deps } = services();
		const victim = await appKeyPair();
		const a = await metaAuthorize(deps, victim.publicKey);
		await metaCallback(deps, a.signed, "IG-CODE-victim");
		// the attacker starts a sign-in of their own (their key) and replays the victim's code at the callback
		const attacker = await appKeyPair();
		const b = await metaAuthorize(deps, attacker.publicKey);
		const { back } = await metaCallback(deps, b.signed, "IG-CODE-victim");
		expect(back.searchParams.get("tokens")).toBeNull();
		expect(back.searchParams.get("error")).toBe("code_rejected");
	});

	test("the answer opens only with this sign-in's key and state", async () => {
		const { deps } = services();
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(deps, app.publicKey);
		const { back } = await metaCallback(deps, signed);
		const sealed = back.searchParams.get("tokens") ?? "";
		const other = await appKeyPair();
		await expect(
			open(other.privateKey, sealed, `instagram|${appState}`),
		).rejects.toThrow();
		await expect(
			open(app.privateKey, sealed, "instagram|another-state-000"),
		).rejects.toThrow();
	});

	test("the state is checked: a wrong MAC, another STATE_KEY, another kind, an expired one, a misshapen one", async () => {
		const { deps, seen } = services();
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(deps, app.publicKey);
		const [body = ""] = signed.split(".");
		const good = {
			v: 2,
			f: "instagram",
			p: 51234,
			s: appState,
			e: app.publicKey,
			x: Math.floor(deps.now() / 1000) + 600,
		};
		const refused = [
			// the real body with a wrong MAC of the right shape
			`${body}.${"A".repeat(43)}`,
			// a whole state signed with another STATE_KEY
			await signedState("another-state-key-of-32-characters-x", good),
			// right key, but not a Meta sign-in state (another kind) or another version
			await signedState(SECRETS.STATE_KEY, { ...good, f: "tiktok" }),
			await signedState(SECRETS.STATE_KEY, { ...good, v: 1 }),
			// right key, but a key that is not a P-256 point's shape
			await signedState(SECRETS.STATE_KEY, { ...good, e: "x" }),
			"not-a-state",
		];
		for (const state of refused) {
			const { r } = await metaCallback(deps, state);
			expect(r.status).toBe(400);
			expect(r.headers.get("location")).toBeNull();
		}
		// the right key and shape is taken (the forger's test above is not vacuous)
		const ok = await metaCallback(
			deps,
			await signedState(SECRETS.STATE_KEY, good),
			"IG-CODE-2",
		);
		expect(ok.r.status).toBe(302);
		const expired = await metaCallback(
			deps,
			await signedState(SECRETS.STATE_KEY, { ...good, x: 1 }),
			"IG-CODE-3",
		);
		expect(expired.r.status).toBe(400);
		expect(await expired.r.text()).toContain("took too long");
		// Meta was asked only for the one good state's code
		expect(seen.filter((s) => s.url.searchParams.get("code")).length).toBe(1);
	});

	test("Meta's debug_token must say valid, this app, a user token, which user; otherwise no long-lived token is asked for", async () => {
		const bad = [
			{ is_valid: false, app_id: "111", type: "USER", user_id: "u1" },
			{ is_valid: true, app_id: "999", type: "USER", user_id: "u1" },
			{ is_valid: true, app_id: "111", type: "PAGE", user_id: "u1" },
			// whose sign-in it is must be known (the blocklist and the per-account limit need it)
			{ is_valid: true, app_id: "111", type: "USER" },
		];
		for (const data of bad) {
			const { deps, seen } = services({
				"/v26.0/debug_token": () =>
					new Response(JSON.stringify({ data }), { status: 200 }),
			});
			const app = await appKeyPair();
			const { signed } = await metaAuthorize(deps, app.publicKey);
			const { back } = await metaCallback(deps, signed);
			expect(back.searchParams.get("error")).toBe("code_rejected");
			expect(back.searchParams.get("tokens")).toBeNull();
			expect(
				seen.filter((s) => s.url.searchParams.get("fb_exchange_token")),
			).toEqual([]);
		}
	});

	test("a service that answers with a redirect counts as no answer", async () => {
		const { deps } = services({
			"/v26.0/oauth/access_token": () =>
				new Response(null, {
					status: 302,
					headers: { Location: "https://elsewhere.example/" },
				}),
		});
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(deps, app.publicKey);
		const { back } = await metaCallback(deps, signed);
		expect(back.searchParams.get("error")).toBe("service_unreachable");
		const tt = services({
			"/v2/oauth/token/": () =>
				new Response(null, {
					status: 307,
					headers: { Location: "https://elsewhere.example/" },
				}),
		});
		const r = await connectTikTok(tt);
		expect(r.status).toBe(502);
		expect(r.body.error.code).toBe("service_unreachable");
	});

	test("a refused consent goes back to the app as an error, without a code; there is no Instagram token route", async () => {
		const { deps, seen } = services();
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(deps, app.publicKey);
		const r = await handle(
			new Request(
				`${RELAY}/v1/instagram/callback?error=access_denied&state=${encodeURIComponent(signed)}`,
			),
			env,
			deps,
		);
		const back = new URL(r.headers.get("location") ?? "");
		expect(back.searchParams.get("error")).toBe("access_denied");
		expect(back.searchParams.get("code")).toBeNull();
		expect(r.headers.get("referrer-policy")).toBe("no-referrer");
		expect(r.headers.get("cache-control")).toBe("no-store");
		expect(seen).toEqual([]);
		const token = await handle(
			post("/v1/instagram/token", { code: "IG-CODE" }),
			env,
			deps,
		);
		expect(token.status).toBe(404);
	});

	test("authorize refuses a missing or invalid ECDH key, port or state", async () => {
		const { deps } = services();
		const app = await appKeyPair();
		// 87 base64url characters that are not a point on P-256
		const offCurve = Buffer.concat([
			Buffer.from([4]),
			Buffer.alloc(64, 1),
		]).toString("base64url");
		for (const q of [
			`port=51234&state=${appState}`,
			`port=51234&state=${appState}&ecdh=${offCurve}`,
			`port=51234&state=${appState}&ecdh=${app.publicKey.slice(1)}`,
			`port=80&state=${appState}&ecdh=${app.publicKey}`,
			`port=51234&state=x&ecdh=${app.publicKey}`,
		]) {
			const r = await handle(
				new Request(`${RELAY}/v1/instagram/authorize?${q}`),
				env,
				deps,
			);
			expect(r.status).toBe(400);
			expect(r.headers.get("location")).toBeNull();
		}
	});
});

describe("TikTok: the desktop flow, TikTok's own PKCE", () => {
	test("authorize sends the browser to TikTok with 127.0.0.1, the app's hex challenge, client key, scopes; no secret", async () => {
		const { deps } = services();
		const to = await tiktokAuthorize(deps);
		expect(to.searchParams.get("client_key")).toBe("ttkey");
		expect(to.searchParams.get("scope")).toBe(
			"user.info.basic,user.info.profile,user.info.stats,video.upload,video.list",
		);
		expect(to.searchParams.get("redirect_uri")).toBe(
			`http://127.0.0.1:51234${TIKTOK_LOOPBACK_PATH}`,
		);
		expect(to.searchParams.get("code_challenge")).toBe(ttChallenge);
		expect(to.searchParams.get("code_challenge_method")).toBe("S256");
		expect(to.searchParams.get("state")).toBe(appState);
		const direct = await tiktokAuthorize(deps, "&direct_post=1");
		expect(direct.searchParams.get("scope")).toContain("video.publish");
		expect(direct.searchParams.get("scope")).toContain("user.info.stats");
		expect(direct.href).not.toContain(SECRETS.TIKTOK_CLIENT_SECRET);
		// TikTok's answer goes to the daemon, not here: the relay has no TikTok callback
		const r = await handle(
			new Request(`${RELAY}/v1/tiktok/callback?code=x&state=${appState}`),
			env,
			deps,
		);
		expect(r.status).toBe(404);
	});

	test("bad inputs are refused: a port outside 1024-65535, a missing or misshapen challenge, a short state", async () => {
		const { deps } = services();
		const b64 = createHash("sha256").update(verifier).digest("base64url");
		for (const q of [
			`port=80&state=${appState}&code_challenge=${ttChallenge}`,
			`port=99999&state=${appState}&code_challenge=${ttChallenge}`,
			`port=evil.com&state=${appState}&code_challenge=${ttChallenge}`,
			`port=51234&state=${appState}`,
			`port=51234&state=${appState}&code_challenge=${b64}`,
			`port=51234&state=x&code_challenge=${ttChallenge}`,
		]) {
			const r = await handle(
				new Request(`${RELAY}/v1/tiktok/authorize?${q}`),
				env,
				deps,
			);
			expect(r.status).toBe(400);
			expect(r.headers.get("location")).toBeNull();
		}
	});

	test("a code from sign-in A redeemed with sign-in B's verifier fails at TikTok (provider PKCE)", async () => {
		const svc = services();
		const victimCode = svc.consent(await tiktokAuthorize(svc.deps));
		const attackerVerifier = "a".repeat(50);
		await tiktokAuthorize(
			svc.deps,
			"",
			createHash("sha256").update(attackerVerifier).digest("hex"),
		);
		const r = await read(
			await handle(
				post("/v1/tiktok/token", {
					code: victimCode,
					code_verifier: attackerVerifier,
					port: "51234",
					device_key_hash: deviceKeyHash,
				}),
				env,
				svc.deps,
			),
		);
		expect(r.status).toBe(400);
		expect(r.body.error.code).toBe("code_rejected");
		const ok = await read(
			await handle(
				post("/v1/tiktok/token", {
					code: victimCode,
					code_verifier: verifier,
					port: "51234",
					device_key_hash: deviceKeyHash,
				}),
				env,
				svc.deps,
			),
		);
		expect(ok.status).toBe(200);
	});

	test("token, refresh and revoke with the secret on the service side; the refresh token leaves only sealed", async () => {
		const svc = services();
		const t = await connectTikTok(svc);
		expect(t.body).toEqual({
			access_token: "tt-access-CANARY-0001",
			sealed_refresh_token: expect.stringMatching(/^[\w-]{40,}$/),
			open_id: "open1",
			scope: "user.info.basic,video.upload",
			refresh_expires_in: 86400,
		});
		expect(JSON.stringify(t.body)).not.toContain("tt-refresh-CANARY");
		const form = new URLSearchParams(svc.seen[0]?.body);
		expect(form.get("client_secret")).toBe(SECRETS.TIKTOK_CLIENT_SECRET);
		expect(form.get("redirect_uri")).toBe(
			`http://127.0.0.1:51234${TIKTOK_LOOPBACK_PATH}`,
		);
		expect(form.get("code_verifier")).toBe(verifier);
		const bound = { open_id: "open1", device_key: deviceKey };
		const refreshed = await read(
			await handle(
				post("/v1/tiktok/refresh", {
					sealed_refresh_token: t.body.sealed_refresh_token,
					...bound,
				}),
				env,
				svc.deps,
			),
		);
		expect(refreshed.status).toBe(200);
		expect(refreshed.body.sealed_refresh_token).not.toBe(
			t.body.sealed_refresh_token,
		);
		expect(JSON.stringify(refreshed.body)).not.toContain("tt-refresh-CANARY");
		// TikTok replaced the refresh token: the old sealed value now gets token_rejected, and TikTok's words stay out
		const stale = await read(
			await handle(
				post("/v1/tiktok/refresh", {
					sealed_refresh_token: t.body.sealed_refresh_token,
					...bound,
				}),
				env,
				svc.deps,
			),
		);
		expect(stale.status).toBe(400);
		expect(stale.body.error.code).toBe("token_rejected");
		expect(JSON.stringify(stale.body)).not.toContain("echo");
		const revoked = await read(
			await handle(
				post("/v1/tiktok/revoke", {
					sealed_refresh_token: refreshed.body.sealed_refresh_token,
					...bound,
				}),
				env,
				svc.deps,
			),
		);
		expect(revoked.body).toEqual({ revoked: true });
		// what was revoked is this connection's own access token, fetched with its own refresh token
		expect(svc.revoked).toEqual(["tt-access-CANARY-0001"]);
	});

	test("refresh and revoke open only the sealed token of this open_id and device key; a raw or another device's token gets nothing", async () => {
		const svc = services();
		const victim = await connectTikTok(svc, "victim");
		const attackerKey = "e".repeat(43);
		const attacker = await connectTikTok(svc, "attacker", attackerKey);
		expect(attacker.status).toBe(200);
		const calls = svc.seen.length;
		for (const b of [
			// the victim's sealed token with the attacker's device key, for either account
			{
				sealed_refresh_token: victim.body.sealed_refresh_token,
				open_id: "victim",
				device_key: attackerKey,
			},
			{
				sealed_refresh_token: victim.body.sealed_refresh_token,
				open_id: "attacker",
				device_key: attackerKey,
			},
			// the attacker's own sealed token named as the victim's account
			{
				sealed_refresh_token: attacker.body.sealed_refresh_token,
				open_id: "victim",
				device_key: attackerKey,
			},
			// a raw refresh token padded to look sealed, with the attacker's key
			{
				sealed_refresh_token: Buffer.from(
					"tt-refresh-CANARY-victim-1-padded-to-a-sealed-length",
				).toString("base64url"),
				open_id: "victim",
				device_key: attackerKey,
			},
			// a changed byte
			{
				sealed_refresh_token: `${String(victim.body.sealed_refresh_token).slice(0, -2)}AA`,
				open_id: "victim",
				device_key: deviceKey,
			},
		]) {
			const r = await read(
				await handle(post("/v1/tiktok/refresh", b), env, svc.deps),
			);
			expect(r.status).toBe(403);
			expect(r.body.error.code).toBe("bad_binding");
			const v = await read(
				await handle(post("/v1/tiktok/revoke", b), env, svc.deps),
			);
			expect(v.status).toBe(403);
		}
		// a raw refresh token is not even a field the relay takes, nor an access token to revoke
		for (const b of [
			{
				sealed_refresh_token: "tt-refresh-CANARY-0002",
				open_id: "victim",
				device_key: attackerKey,
			},
			{
				refresh_token: "tt-refresh-CANARY-0002",
				open_id: "victim",
				device_key: attackerKey,
			},
			{ token: "tt-access-CANARY-0003" },
		]) {
			const r = await read(
				await handle(post("/v1/tiktok/refresh", b), env, svc.deps),
			);
			expect(r.status).toBe(400);
			expect(r.body.error.code).toBe("bad_params");
			const v = await read(
				await handle(post("/v1/tiktok/revoke", b), env, svc.deps),
			);
			expect(v.status).toBe(400);
		}
		expect(svc.seen.length).toBe(calls); // nothing reached TikTok
		expect(svc.revoked).toEqual([]);
	});

	test("a refresh that TikTok answers for another account is refused", async () => {
		const svc = services();
		const t = await connectTikTok(svc);
		const other = services({
			"/v2/oauth/token/": () =>
				new Response(
					JSON.stringify({
						access_token: "tt-access-CANARY-x",
						refresh_token: "tt-refresh-CANARY-x",
						open_id: "someone-else",
					}),
					{ status: 200 },
				),
		});
		const r = await read(
			await handle(
				post("/v1/tiktok/refresh", {
					sealed_refresh_token: t.body.sealed_refresh_token,
					open_id: "open1",
					device_key: deviceKey,
				}),
				env,
				other.deps,
			),
		);
		expect(r.status).toBe(400);
		expect(r.body.error.code).toBe("token_rejected");
		expect(JSON.stringify(r.body)).not.toContain("CANARY");
	});

	test("a sealed token from a relay with another STATE_KEY does not open here", async () => {
		const svc = services();
		const elsewhere = await connectTikTok(svc, "open1", deviceKey, {
			...env,
			STATE_KEY: "another-state-key-of-32-characters-x",
		});
		const r = await read(
			await handle(
				post("/v1/tiktok/refresh", {
					sealed_refresh_token: elsewhere.body.sealed_refresh_token,
					open_id: "open1",
					device_key: deviceKey,
				}),
				env,
				svc.deps,
			),
		);
		expect(r.status).toBe(403);
	});

	test("bodies are checked: JSON only, small (declared and real length), string fields of the right shape", async () => {
		const { deps } = services();
		const text = await handle(
			new Request(`${RELAY}/v1/tiktok/refresh`, {
				method: "POST",
				body: "refresh_token=x",
			}),
			env,
			deps,
		);
		expect(text.status).toBe(415);
		const big = await handle(
			post("/v1/tiktok/refresh", { sealed_refresh_token: "x".repeat(9000) }),
			env,
			deps,
		);
		expect(big.status).toBe(413);
		// a declared length over the limit is refused before the body is read
		const declared = await handle(
			post("/v1/tiktok/refresh", { x: 1 }, { "Content-Length": "9000" }),
			env,
			deps,
		);
		expect(declared.status).toBe(413);
		const shape = await handle(
			post("/v1/tiktok/refresh", {
				sealed_refresh_token: "a b",
				open_id: "open1",
				device_key: deviceKey,
			}),
			env,
			deps,
		);
		expect(shape.status).toBe(400);
		const notAnObject = await handle(
			post("/v1/tiktok/refresh", ["x"]),
			env,
			deps,
		);
		expect(notAnObject.status).toBe(400);
	});
});

describe("abuse: the kill switch and the limits", () => {
	test("RELAY_PAUSED stops sign-ins and refreshes of that platform; revokes still work", async () => {
		const svc = services();
		const t = await connectTikTok(svc);
		const bound = {
			sealed_refresh_token: t.body.sealed_refresh_token,
			open_id: "open1",
			device_key: deviceKey,
		};
		const ig: Env = { ...env, RELAY_PAUSED: "instagram" };
		const app = await appKeyPair();
		const page = await handle(
			new Request(
				`${RELAY}/v1/instagram/authorize?port=51234&state=${appState}&ecdh=${app.publicKey}`,
			),
			ig,
			svc.deps,
		);
		expect(page.status).toBe(503);
		expect(await page.text()).toContain("paused");
		// a Meta sign-in that started before the pause is not traded either
		const { signed } = await metaAuthorize(svc.deps, app.publicKey);
		const { back } = await metaCallback(svc.deps, signed, "IG-CODE", ig);
		expect(back.searchParams.get("error")).toBe("paused");
		// TikTok is not paused by that
		const notPaused = await read(
			await handle(post("/v1/tiktok/refresh", bound), ig, svc.deps),
		);
		expect(notPaused.status).toBe(200);
		const current = {
			...bound,
			sealed_refresh_token: notPaused.body.sealed_refresh_token,
		};
		const all: Env = { ...env, RELAY_PAUSED: "all" };
		const calls = svc.seen.length;
		const refresh = await read(
			await handle(post("/v1/tiktok/refresh", current), all, svc.deps),
		);
		expect(refresh.status).toBe(503);
		expect(refresh.body.error.code).toBe("paused");
		expect(
			(
				await handle(
					new Request(
						`${RELAY}/v1/tiktok/authorize?port=51234&state=${appState}&code_challenge=${ttChallenge}`,
					),
					all,
					svc.deps,
				)
			).status,
		).toBe(503);
		expect(svc.seen.length).toBe(calls);
		// disconnecting still ends the token on TikTok's side
		const revoked = await read(
			await handle(post("/v1/tiktok/revoke", current), all, svc.deps),
		);
		expect(revoked.body).toEqual({ revoked: true });
	});

	test("the per-account limit is asked with the Meta user and the TikTok open_id; a refusal is 429 before TikTok is called", async () => {
		const svc = services();
		const t = await connectTikTok(svc);
		const keys: string[] = [];
		const limitedEnv: Env = {
			...env,
			ACCOUNT_LIMITER: {
				limit: async ({ key }) => {
					keys.push(key);
					return { success: false };
				},
			},
		};
		const calls = svc.seen.length;
		const r = await read(
			await handle(
				post("/v1/tiktok/refresh", {
					sealed_refresh_token: t.body.sealed_refresh_token,
					open_id: "open1",
					device_key: deviceKey,
				}),
				limitedEnv,
				svc.deps,
			),
		);
		expect(r.status).toBe(429);
		expect(svc.seen.length).toBe(calls);
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(svc.deps, app.publicKey);
		const { back } = await metaCallback(
			svc.deps,
			signed,
			"IG-CODE",
			limitedEnv,
		);
		expect(back.searchParams.get("error")).toBe("rate_limited");
		expect(keys).toEqual(["tiktok:open1", "instagram:meta-user-1"]);
	});

	test("the per-address limit is asked per client address and a refusal is 429", async () => {
		const { deps } = services();
		const keys: string[] = [];
		const limitedEnv: Env = {
			...env,
			RATE_LIMITER: {
				limit: async ({ key }) => {
					keys.push(key);
					return { success: false };
				},
			},
		};
		const r = await handle(
			post(
				"/v1/tiktok/refresh",
				{ sealed_refresh_token: "x" },
				{ "CF-Connecting-IP": "203.0.113.9" },
			),
			limitedEnv,
			deps,
		);
		expect(r.status).toBe(429);
		expect(keys).toEqual(["token:203.0.113.9"]);
		const page = await handle(
			new Request(`${RELAY}/v1/tiktok/authorize`),
			limitedEnv,
			deps,
		);
		expect(page.status).toBe(429);
	});
});

describe("abuse: the blocklist", () => {
	const refused = (r: {
		status: number;
		body: { error: { code: string } };
	}) => {
		expect(r.status).toBe(403);
		expect(r.body.error.code).toBe("blocked");
		expect(JSON.stringify(r.body)).not.toContain("sealed_refresh_token");
	};
	const tokenCalls = (svc: ReturnType<typeof services>) =>
		svc.seen.filter((x) => x.url.pathname.startsWith("/v2/oauth/")).length;

	test("a blocked TikTok account gets no tokens; a blocked device is refused before TikTok is asked", async () => {
		// by id, among other entries and separators
		const byId: Env = { ...env, BLOCKLIST: "tiktok:other\n tiktok:open1," };
		refused(await connectTikTok(services(), "open1", deviceKey, byId));
		// another account is not touched by that list (the check is not vacuous)
		expect(
			(await connectTikTok(services(), "open2", deviceKey, byId)).status,
		).toBe(200);
		// by pseudonym
		const tagged: Env = {
			...env,
			BLOCKLIST: await pseudonymOf(env, "tiktok", "open1"),
		};
		refused(await connectTikTok(services(), "open1", deviceKey, tagged));
		const device: Env = {
			...env,
			BLOCKLIST: await pseudonymOf(env, "device", deviceKeyHash),
		};
		const svc = services();
		refused(await connectTikTok(svc, "open1", deviceKey, device));
		expect(tokenCalls(svc)).toBe(0);
		// a device is named only by its pseudonym: its hash as an id entry means nothing
		const raw: Env = { ...env, BLOCKLIST: `device:${deviceKeyHash}` };
		expect(
			(await connectTikTok(services(), "open1", deviceKey, raw)).status,
		).toBe(200);
	});

	test("refresh and revoke of a blocked account or device are refused before TikTok is asked", async () => {
		const svc = services();
		const t = await connectTikTok(svc);
		const bound = {
			sealed_refresh_token: t.body.sealed_refresh_token,
			open_id: "open1",
			device_key: deviceKey,
		};
		const lists = [
			"tiktok:open1",
			await pseudonymOf(env, "tiktok", "open1"),
			await pseudonymOf(env, "device", deviceKeyHash),
		];
		for (const BLOCKLIST of lists)
			for (const action of ["refresh", "revoke"]) {
				const calls = tokenCalls(svc);
				refused(
					await read(
						await handle(
							post(`/v1/tiktok/${action}`, bound),
							{ ...env, BLOCKLIST },
							svc.deps,
						),
					),
				);
				expect(tokenCalls(svc)).toBe(calls);
			}
		expect(svc.revoked).toEqual([]);
		// unblocked, the same connection still refreshes
		expect(
			(
				await read(
					await handle(post("/v1/tiktok/refresh", bound), env, svc.deps),
				)
			).status,
		).toBe(200);
	});

	test("a blocked Meta user gets no token: the browser goes back with error=blocked", async () => {
		for (const BLOCKLIST of [
			"instagram:meta-user-1",
			await pseudonymOf(env, "instagram", "meta-user-1"),
		]) {
			const { deps, seen } = services();
			const app = await appKeyPair();
			const { signed } = await metaAuthorize(deps, app.publicKey);
			const { back } = await metaCallback(deps, signed, "IG-CODE", {
				...env,
				BLOCKLIST,
			});
			expect(back.searchParams.get("error")).toBe("blocked");
			expect(back.searchParams.get("tokens")).toBeNull();
			expect(
				seen.filter((x) => x.url.searchParams.get("fb_exchange_token")),
			).toEqual([]);
		}
		// a TikTok entry with the same id does not block the Meta user
		const { deps } = services();
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(deps, app.publicKey);
		const { back } = await metaCallback(deps, signed, "IG-CODE", {
			...env,
			BLOCKLIST: "tiktok:meta-user-1",
		});
		expect(back.searchParams.get("tokens")).not.toBeNull();
	});

	test("a pseudonym is 22 base64url characters, per kind and per STATE_KEY", async () => {
		const a = await pseudonymOf(env, "tiktok", "open1");
		expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(await pseudonymOf(env, "tiktok", "open1")).toBe(a);
		expect(await pseudonymOf(env, "instagram", "open1")).not.toBe(a);
		expect(
			await pseudonymOf(
				{ STATE_KEY: "another-state-key-of-32-characters-x" },
				"tiktok",
				"open1",
			),
		).not.toBe(a);
	});
});

describe("usage counts", () => {
	test("each relay route is counted with route, platform, result and pseudonyms; never an id, code, token or address", async () => {
		const points: {
			blobs?: string[];
			doubles?: number[];
			indexes?: string[];
		}[] = [];
		const counted: Env = {
			...env,
			USAGE: { writeDataPoint: (p) => void points.push(p) },
		};
		const svc = services();
		const app = await appKeyPair();
		const { signed } = await metaAuthorize(svc.deps, app.publicKey, counted);
		await metaCallback(svc.deps, signed, "IG-CODE", counted);
		// (its authorize runs with the uncounted env)
		const t = await connectTikTok(svc, "open1", deviceKey, counted);
		await handle(
			post(
				"/v1/tiktok/refresh",
				{
					sealed_refresh_token: t.body.sealed_refresh_token,
					open_id: "open1",
					device_key: deviceKey,
				},
				{ "CF-Connecting-IP": "203.0.113.7" },
			),
			{ ...counted, BLOCKLIST: "tiktok:open1" },
			svc.deps,
		);
		// health, unknown paths and wrong methods are not counted
		await handle(new Request(`${RELAY}/health`), counted, svc.deps);
		await handle(new Request(`${RELAY}/wp-login.php`), counted, svc.deps);
		await handle(new Request(`${RELAY}/v1/tiktok/token`), counted, svc.deps);
		const ig = await pseudonymOf(env, "instagram", "meta-user-1");
		const tt = await pseudonymOf(env, "tiktok", "open1");
		const dev = await pseudonymOf(env, "device", deviceKeyHash);
		expect(points.map((p) => p.blobs)).toEqual([
			["authorize", "instagram", "ok", "", ""],
			["callback", "instagram", "ok", ig, ""],
			["token", "tiktok", "ok", tt, dev],
			["refresh", "tiktok", "blocked", tt, dev],
		]);
		expect(points.map((p) => p.indexes)).toEqual([
			["instagram/authorize"],
			["instagram/callback"],
			["tiktok/token"],
			["tiktok/refresh"],
		]);
		const all = JSON.stringify(points);
		for (const never of [
			"meta-user-1",
			"open1",
			deviceKey,
			deviceKeyHash,
			"IG-CODE",
			"CANARY",
			"203.0.113.7",
			appState,
			...Object.values(SECRETS),
		])
			expect(all).not.toContain(never);
	});

	test("a refusal is counted with its code, and a failing dataset never fails the request", async () => {
		const points: { blobs?: string[] }[] = [];
		const limitedEnv: Env = {
			...env,
			RATE_LIMITER: { limit: async () => ({ success: false }) },
			USAGE: { writeDataPoint: (p) => void points.push(p) },
		};
		const { deps } = services();
		await handle(post("/v1/tiktok/token", {}), limitedEnv, deps);
		expect(points.map((p) => p.blobs?.[2])).toEqual(["rate_limited"]);
		const broken: Env = {
			...env,
			USAGE: {
				writeDataPoint: () => {
					throw new Error("dataset down");
				},
			},
		};
		const h = await handle(
			new Request(
				`${RELAY}/v1/tiktok/authorize?port=51234&state=${appState}&code_challenge=${ttChallenge}`,
			),
			broken,
			deps,
		);
		expect(h.status).toBe(302);
	});
});

describe("the deployed configuration", () => {
	// The checks that read wrangler.toml (the custom domain, the binding limits and the usage dataset) are in
	// apps/auth-relay/test/wrangler-config.test.ts; these two run the handler the way the deploy configures it.
	test("without PUBLIC_URL, Meta's redirect URI is oauth.json's address", async () => {
		const { PUBLIC_URL: _, ...deployed } = env;
		const { deps, seen } = services();
		const app = await appKeyPair();
		const { to, signed } = await metaAuthorize(deps, app.publicKey, deployed);
		const callback = `${oauth.authRelayUrl}/v1/instagram/callback`;
		expect(to.searchParams.get("redirect_uri")).toBe(callback);
		await metaCallback(deps, signed, "IG-CODE", deployed);
		expect(seen[0]?.url.searchParams.get("redirect_uri")).toBe(callback);
	});

	test("every route in ROUTES answers (not 404) with its method, and only with it", async () => {
		const { deps } = services();
		for (const [method, path] of ROUTES) {
			const r = await handle(
				new Request(`${RELAY}${path}`, { method }),
				env,
				deps,
			);
			expect(r.status).not.toBe(404);
			const other = await handle(
				new Request(`${RELAY}${path}`, {
					method: method === "GET" ? "POST" : "GET",
				}),
				env,
				deps,
			);
			expect(other.status).toBe(404);
		}
	});
});

describe("the rest of the surface", () => {
	test("unknown routes, Instagram refresh, and GET on token routes are 404; health answers", async () => {
		const { deps } = services();
		for (const r of [
			new Request(`${RELAY}/v1/youtube/authorize`),
			new Request(`${RELAY}/v1/instagram/refresh`, { method: "POST" }),
			new Request(`${RELAY}/v1/tiktok/token`),
			new Request(`${RELAY}/admin`),
		])
			expect((await handle(r, env, deps)).status).toBe(404);
		const h = await read(
			await handle(new Request(`${RELAY}/health`), env, deps),
		);
		expect(h.body).toEqual({
			ok: true,
			service: "fishcut-auth-relay",
			version: 2,
		});
	});

	test("a relay without its secrets, or with a STATE_KEY under 32 characters, says it is not set up, naming nothing", async () => {
		const { deps } = services();
		const bare = await read(
			await handle(
				post("/v1/tiktok/refresh", { sealed_refresh_token: "x" }),
				{ PUBLIC_URL: RELAY, RATE_LIMITER: always },
				deps,
			),
		);
		expect(bare.status).toBe(503);
		expect(bare.body.error.code).toBe("not_configured");
		const short: Env = { ...env, STATE_KEY: "x".repeat(31) };
		const token = await read(
			await handle(
				post("/v1/tiktok/refresh", { sealed_refresh_token: "x" }),
				short,
				deps,
			),
		);
		expect(token.status).toBe(503);
		expect(token.body.error.code).toBe("not_configured");
		const app = await appKeyPair();
		const page = await handle(
			new Request(
				`${RELAY}/v1/instagram/authorize?port=51234&state=${appState}&ecdh=${app.publicKey}`,
			),
			short,
			deps,
		);
		expect(page.status).toBe(503);
		expect(page.headers.get("location")).toBeNull();
	});

	test("no answer of these tests holds a secret", () => {
		for (const text of answers)
			for (const s of Object.values(SECRETS)) expect(text).not.toContain(s);
	});
});
