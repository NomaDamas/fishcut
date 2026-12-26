// Local smoke of the relay under the real Workers runtime (`wrangler dev --local`, workerd, the bundle wrangler builds with
// the shared oauth.json), with fake values and a fake Meta and TikTok on 127.0.0.1. No Cloudflare account, no login, no
// deploy, no real service: every address the Worker calls is this machine's. Walks one Meta sign-in (authorize ->
// callback: the code traded there, the answer encrypted to this script's one-time ECDH key and opened here) and one TikTok
// connection (authorize -> token -> refresh -> revoke: the desktop redirect with TikTok's PKCE, the refresh token only
// sealed, another device's key opens nothing, a device on the BLOCKLIST secret is refused), with Web Crypto ECDH, HKDF,
// HMAC and AES-GCM under workerd and the usage dataset bound, and checks that no answer or log line holds the fake
// secrets, the code or a token.
//   bun apps/auth-relay/test/wrangler-smoke.ts            (`bun run smoke` in apps/auth-relay)
// Prints PASS/FAIL lines; exit 0 only when all pass.
import { createHash, webcrypto } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pseudonymOf } from "@fishcut/auth-relay-handler";

const WRANGLER = "wrangler@4.156.0";
const DIR = join(import.meta.dir, "..");
const SECRET = "smoke-tiktok-secret-NOT-ECHOED";
const META_SECRET = "smoke-meta-secret-NOT-ECHOED";
const BUSINESS_SECRET = "smoke-business-secret-NOT-ECHOED";
const subtle = webcrypto.subtle;

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
	if (!ok) failed++;
};

// a fake TikTok: the token endpoint wants the relay's secret, this sign-in's PKCE verifier (hex SHA-256) and the
// refresh token it gave last; revoke records the token
const seen: string[] = [];
const verifier = "s".repeat(48);
const ttChallenge = createHash("sha256").update(verifier).digest("hex");
let refresh = "smoke-refresh-1";
let metaUsed = false;
const revoked: string[] = [];
const fake = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(req) {
		const url = new URL(req.url);
		seen.push(`${req.method} ${url.pathname}`);
		const f = new URLSearchParams(await req.text());
		// a fake Meta: a code once, then a valid user token of this app, then a long-lived one
		if (url.pathname === "/graph/oauth/access_token") {
			const q = url.searchParams;
			if (q.get("client_secret") !== META_SECRET)
				return Response.json({ error: {} }, { status: 400 });
			if (q.get("code") === "SMOKE-IG-CODE" && !metaUsed) {
				metaUsed = true;
				return Response.json({ access_token: "smoke-ig-short" });
			}
			if (q.get("fb_exchange_token") === "smoke-ig-short")
				return Response.json({
					access_token: "smoke-ig-long",
					expires_in: 5184000,
				});
			return Response.json({ error: {} }, { status: 400 });
		}
		if (url.pathname === "/graph/debug_token")
			return Response.json({
				data: {
					is_valid: true,
					app_id: "smoke-meta-app",
					type: "USER",
					user_id: "smoke-meta-user",
					scopes: [
						"instagram_basic",
						"instagram_content_publish",
						"pages_read_engagement",
						"pages_show_list",
					],
				},
			});
		if (url.pathname === "/v2/oauth/revoke/") {
			revoked.push(f.get("token") ?? "");
			return Response.json({});
		}
		if (url.pathname === "/v2/oauth/token/") {
			const grant =
				f.get("grant_type") === "refresh_token"
					? f.get("refresh_token") === refresh
					: f.get("code") === "SMOKE-CODE" &&
						createHash("sha256")
							.update(f.get("code_verifier") ?? "")
							.digest("hex") === ttChallenge;
			if (f.get("client_secret") !== SECRET || !grant)
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			refresh = `smoke-refresh-${Number(refresh.split("-").pop()) + 1}`;
			return Response.json({
				access_token: "smoke-access",
				refresh_token: refresh,
				open_id: "smoke-open",
				scope: "user.info.basic,video.upload",
			});
		}
		return Response.json({}, { status: 404 });
	},
});

const port = 18000 + Math.floor(Math.random() * 1000);
const relay = `http://127.0.0.1:${port}`;
// secrets go in an env file (wrangler shows them as hidden), plain values as --var
const tmp = mkdtempSync(join(tmpdir(), "relay-smoke-"));
const envFile = join(tmp, "smoke.env");
const STATE_KEY = "smoke-state-key-at-least-32-characters";
const blockedDeviceKey = "b".repeat(43);
const blockedDevice = await pseudonymOf(
	{ STATE_KEY },
	"device",
	createHash("sha256").update(blockedDeviceKey).digest("base64url"),
);
writeFileSync(
	envFile,
	`TIKTOK_CLIENT_SECRET=${SECRET}\nTIKTOK_BUSINESS_APP_SECRET=${BUSINESS_SECRET}\nMETA_APP_SECRET=${META_SECRET}\nSTATE_KEY=${STATE_KEY}\nBLOCKLIST=tiktok:someone-else,${blockedDevice}\n`,
	{ mode: 0o600 },
);
const vars = {
	TIKTOK_CLIENT_KEY: "smoke-key",
	TIKTOK_BUSINESS_APP_ID: "3333333333333333333",
	PUBLIC_URL: relay,
	TIKTOK_AUTHORIZE_URL: `http://127.0.0.1:${fake.port}/authorize/`,
	TIKTOK_API_URL: `http://127.0.0.1:${fake.port}`,
	META_APP_ID: "smoke-meta-app",
	META_CONFIG_ID: "smoke-config",
	META_DIALOG_URL: `http://127.0.0.1:${fake.port}/dialog/oauth`,
	META_GRAPH_URL: `http://127.0.0.1:${fake.port}/graph`,
};
const proc = Bun.spawn(
	[
		"bunx",
		WRANGLER,
		"dev",
		"--local",
		"--ip",
		"127.0.0.1",
		"--port",
		String(port),
		"--show-interactive-dev-session=false",
		"--env-file",
		envFile,
		...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
	],
	{
		cwd: DIR,
		env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
		stdout: "pipe",
		stderr: "pipe",
	},
);

try {
	let up = false;
	for (let i = 0; i < 120 && !up; i++) {
		try {
			up = (await fetch(`${relay}/health`)).ok;
		} catch {}
		if (!up) await Bun.sleep(500);
	}
	check("wrangler dev answers /health", up);
	if (!up) throw new Error("wrangler dev did not start");

	// ---- Meta: the code is traded at the callback; this script gets only ciphertext for its one-time key
	const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
	const pair = (await subtle.generateKey(ECDH, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const pub = Buffer.from(
		(await subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
	).toString("base64url");
	const ia = await fetch(
		`${relay}/v1/instagram/authorize?port=51998&state=smoke-ig-state-0123456789&ecdh=${pub}`,
		{ redirect: "manual" },
	);
	const dialog = new URL(ia.headers.get("location") ?? "http://x/");
	check(
		"Meta authorize signs a state and sends the browser to the dialog with the relay callback",
		ia.status === 302 &&
			dialog.searchParams.get("redirect_uri") ===
				`${relay}/v1/instagram/callback` &&
			(dialog.searchParams.get("state") ?? "").includes("."),
		`${ia.status}`,
	);
	const ic = await fetch(
		`${relay}/v1/instagram/callback?code=SMOKE-IG-CODE&state=${encodeURIComponent(dialog.searchParams.get("state") ?? "")}`,
		{ redirect: "manual" },
	);
	const igBack = new URL(ic.headers.get("location") ?? "http://x/");
	check(
		"Meta callback trades the code and sends 127.0.0.1 only the state and ciphertext",
		ic.status === 302 &&
			igBack.origin === "http://127.0.0.1:51998" &&
			[...igBack.searchParams.keys()].sort().join(",") === "state,tokens" &&
			!igBack.href.includes("SMOKE-IG-CODE") &&
			!igBack.href.includes("smoke-ig-long"),
		`${ic.status} ${[...igBack.searchParams.keys()].join(",")}${igBack.searchParams.get("error") ? ` error=${igBack.searchParams.get("error")}` : ""}`,
	);
	let opened: { access_token?: string; missing?: unknown[] } = {};
	try {
		const bytes = new Uint8Array(
			Buffer.from(igBack.searchParams.get("tokens") ?? "", "base64url"),
		);
		const theirs = await subtle.importKey(
			"raw",
			bytes.slice(0, 65),
			ECDH,
			false,
			[],
		);
		const shared = await subtle.deriveBits(
			{ name: "ECDH", public: theirs },
			pair.privateKey,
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
		opened = JSON.parse(
			new TextDecoder().decode(
				await subtle.decrypt(
					{
						name: "AES-GCM",
						iv: bytes.slice(65, 77),
						additionalData: new TextEncoder().encode(
							"instagram|smoke-ig-state-0123456789",
						),
					},
					key,
					bytes.slice(77),
				),
			),
		);
	} catch {}
	check(
		"the encrypted answer opens with this sign-in's key (workerd ECDH, HKDF, AES-GCM)",
		opened.access_token === "smoke-ig-long" &&
			Array.isArray(opened.missing) &&
			opened.missing.length === 0,
	);
	const replay = await fetch(
		`${relay}/v1/instagram/callback?code=SMOKE-IG-CODE&state=${encodeURIComponent(dialog.searchParams.get("state") ?? "")}`,
		{ redirect: "manual" },
	);
	const replayBack = new URL(replay.headers.get("location") ?? "http://x/");
	check(
		"the same code again (from a browser history) is spent at Meta",
		replayBack.searchParams.get("error") === "code_rejected" &&
			!replayBack.searchParams.get("tokens"),
	);

	// ---- TikTok
	const a = await fetch(
		`${relay}/v1/tiktok/authorize?port=51999&state=smoke-state-0123456789&code_challenge=${ttChallenge}`,
		{ redirect: "manual" },
	);
	const to = new URL(a.headers.get("location") ?? "http://x/");
	check(
		"authorize sends the browser to TikTok's desktop flow: back to 127.0.0.1 with the app's PKCE challenge",
		a.status === 302 &&
			to.searchParams.get("redirect_uri") ===
				"http://127.0.0.1:51999/callback/" &&
			to.searchParams.get("code_challenge") === ttChallenge &&
			to.searchParams.get("code_challenge_method") === "S256" &&
			to.searchParams.get("state") === "smoke-state-0123456789",
		`${a.status}`,
	);
	const cb = await fetch(`${relay}/v1/tiktok/callback?code=x&state=y`, {
		redirect: "manual",
	});
	check("there is no TikTok callback on the relay", cb.status === 404);
	const post = (action: string, b: object) =>
		fetch(`${relay}/v1/tiktok/${action}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(b),
		});
	const deviceKey = "d".repeat(43);
	const deviceKeyHash = createHash("sha256")
		.update(deviceKey)
		.digest("base64url");
	const sign = {
		code: "SMOKE-CODE",
		code_verifier: verifier,
		port: "51999",
		device_key_hash: deviceKeyHash,
	};
	const wrong = await post("token", {
		...sign,
		code_verifier: "w".repeat(48),
	});
	check(
		"another sign-in's verifier: TikTok refuses the code (its own PKCE)",
		wrong.status === 400 &&
			((await wrong.json()) as { error?: { code?: string } }).error?.code ===
				"code_rejected",
	);
	const before = seen.length;
	const blocked = await post("token", {
		...sign,
		device_key_hash: createHash("sha256")
			.update(blockedDeviceKey)
			.digest("base64url"),
	});
	check(
		"a device on the BLOCKLIST secret is refused before TikTok is called",
		blocked.status === 403 &&
			((await blocked.json()) as { error?: { code?: string } }).error?.code ===
				"blocked" &&
			seen.length === before,
		`${blocked.status}`,
	);
	const ok = await post("token", sign);
	const text = await ok.text();
	const sealed =
		(JSON.parse(text) as { sealed_refresh_token?: string })
			.sealed_refresh_token ?? "";
	check(
		"the token comes back with the refresh token only sealed, and no secret",
		ok.status === 200 &&
			sealed.length >= 40 &&
			!text.includes("smoke-refresh") &&
			!text.includes(SECRET),
		`${ok.status}${ok.status === 200 ? "" : ` ${text} seen=${seen.join(",")}`}`,
	);
	const calls = seen.length;
	const forged = await post("refresh", {
		sealed_refresh_token: sealed,
		open_id: "smoke-open",
		device_key: "e".repeat(43),
	});
	check(
		"another device's key opens nothing; TikTok is not called",
		forged.status === 403 && seen.length === calls,
		`${forged.status}`,
	);
	const refreshed = await post("refresh", {
		sealed_refresh_token: sealed,
		open_id: "smoke-open",
		device_key: deviceKey,
	});
	const again =
		(
			(await refreshed.json()) as {
				sealed_refresh_token?: string;
			}
		).sealed_refresh_token ?? "";
	check(
		"a refresh with the connection's device key works and seals the new refresh token",
		refreshed.status === 200 && again !== "" && again !== sealed,
		`${refreshed.status}`,
	);
	const off = await post("revoke", {
		sealed_refresh_token: again,
		open_id: "smoke-open",
		device_key: deviceKey,
	});
	check(
		"revoke ends this connection's own access token",
		off.status === 200 && revoked.join(",") === "smoke-access",
		`${off.status}`,
	);
	// Stop before the provider. A real Worker creates and consumes the browser
	// binding on denial. There is never a live token request in this smoke test.
	for (const mode of ["accounts", "discovery"]) {
		const state = `local-business-${mode}-state`;
		const path = `${relay}/v1/tiktok-business`;
		const deviceHash = createHash("sha256")
			.update("business-device")
			.digest("base64url");
		const query = new URLSearchParams({
			mode,
			port: "51998",
			state,
			ecdh: pub,
			device_key_hash: deviceHash,
		});
		const start = await fetch(`${path}/authorize?${query}`, {
			redirect: "manual",
		});
		const uri = new URL(start.headers.get("location") ?? "http://invalid/");
		const cookie = start.headers.get("set-cookie") ?? "";
		const challenge = uri.searchParams.get("state") ?? "";
		const accounts = mode === "accounts";
		check(
			`Business ${mode} uses the registered callback and a distinct client`,
			start.status === 302 &&
				uri.hostname ===
					(accounts ? "www.tiktok.com" : "business-api.tiktok.com") &&
				uri.searchParams.get(accounts ? "client_key" : "app_id") ===
					vars.TIKTOK_BUSINESS_APP_ID &&
				uri.searchParams.get("redirect_uri") === `${path}/callback/` &&
				challenge.length === 43 &&
				challenge !== state &&
				cookie.includes("HttpOnly") &&
				cookie.includes("Secure") &&
				cookie.includes("SameSite=Lax"),
		);
		const callbackUrl = `${path}/callback/?state=${encodeURIComponent(challenge)}&error=access_denied`;
		const missing = await fetch(callbackUrl, { redirect: "manual" });
		check(
			`Business ${mode} refuses a missing browser session`,
			missing.status === 400 && !missing.headers.has("location"),
		);
		const denied = await fetch(callbackUrl, {
			redirect: "manual",
			headers: { Cookie: cookie.split(";")[0] ?? "" },
		});
		const back = new URL(denied.headers.get("location") ?? "http://invalid/");
		check(
			`Business ${mode} returns only the denial and clears the session`,
			denied.status === 302 &&
				back.origin === "http://127.0.0.1:51998" &&
				back.pathname === "/relay/callback" &&
				back.searchParams.get("state") === state &&
				back.searchParams.get("error") === "access_denied" &&
				!back.searchParams.has("tokens") &&
				!!denied.headers.get("set-cookie")?.includes("Max-Age=0"),
		);
	}
	const rl = await fetch(`${relay}/admin`);
	check("an unknown route is 404", rl.status === 404);
} catch (error) {
	check("smoke", false, String(error));
} finally {
	proc.kill();
	await proc.exited;
	fake.stop(true);
	rmSync(tmp, { recursive: true, force: true });
}
const log = `${await new Response(proc.stdout).text()}${await new Response(proc.stderr).text()}`;
check(
	"the wrangler output holds no secret, code or token",
	!log.includes(SECRET) &&
		!log.includes(BUSINESS_SECRET) &&
		!log.includes(META_SECRET) &&
		!log.includes("smoke-refresh") &&
		!log.includes("smoke-ig") &&
		!log.includes("SMOKE-IG-CODE") &&
		!log.includes("SMOKE-CODE"),
);
if (failed) console.log(log.split("\n").slice(-25).join("\n"));
process.exit(failed ? 1 : 0);
