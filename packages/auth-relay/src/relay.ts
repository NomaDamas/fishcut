// Fishcut auth relay (glossary 인증 중계 서버, #1121): the one place that holds the app secrets of Fishcut's Meta app and
// TikTok app. It does these things and nothing else (README "흐름", "보안"):
//   1. sends the person's browser to the service's consent screen with Fishcut's app id (GET /v1/<platform>/authorize);
//   2. Instagram: takes Meta's code on its HTTPS callback, trades it for a checked long-lived token right there (Meta takes
//      a code once, so a code read later from a browser history is spent), and sends the browser on to the daemon's
//      one-time server on 127.0.0.1 with the token encrypted to the one-time ECDH P-256 key the daemon gave at authorize.
//      No code and no readable token reaches the daemon's address (GET /v1/instagram/callback);
//   3. TikTok: the built-in app is a TikTok desktop app, so TikTok sends the browser straight to the daemon and checks the
//      daemon's PKCE verifier itself; the relay adds the client secret to the code exchange and refreshes and revokes
//      (POST /v1/tiktok/{token,refresh,revoke}). The refresh token leaves only sealed (AES-GCM) to the connection's open_id
//      and the hash of a device key the app keeps in its keychain, and is opened only for that pair (glossary 연결 묶음);
//   4. TikTok Business: validates the callback in the browser that opened a grant, returns encrypted credentials to
//      the desktop listener, and binds refresh and revoke to the originating device.
// It keeps no token, code or personal data, writes no log line, and never sees a video. It counts
//      requests (route, platform, result, and the account and device only as pseudonyms, keyed hashes) in Workers Analytics
//      Engine (README "기록하는 것").
// Every key comes from STATE_KEY through HKDF, one per purpose (the signed Instagram state, the sealed refresh tokens,
// the pseudonyms). Redirect targets are only http://127.0.0.1:<port>/relay/callback (after Meta) and
// http://127.0.0.1:<port>/callback/ (TikTok's redirect_uri). RELAY_PAUSED stops sign-ins and refreshes; BLOCKLIST refuses
// accounts and devices; per-address and per-account limits apply (README "남용 대응").
// packages/core/publishing/relay.ts is the app side; the shared sign-in values are packages/core/publishing/oauth.json.
// This library is the request handler only. The deployable Worker around it (entry, wrangler.toml, deploy scripts, README)
// is apps/auth-relay/: "README" and wrangler.toml in the comments below mean the ones there.
import oauth from "../../../packages/core/publishing/oauth.json" with {
	type: "json",
};
import {
	BUSINESS_OPEN_ID,
	BusinessClient,
	type BusinessGrant,
	type BusinessMode,
} from "./business.ts";
import {
	badParams,
	call,
	type Deps,
	RelayError,
	withParams,
} from "./transport.ts";

export type { Deps } from "./transport.ts";

export const PLATFORMS = ["instagram", "tiktok", "tiktok-business"] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * Every route of the relay with its method; anything else is 404 (apps/auth-relay/scripts/waf.ts limits these paths
 * per address).
 */
export const ROUTES = [
	["GET", "/v1/instagram/authorize"],
	["GET", "/v1/instagram/callback"],
	["GET", "/v1/tiktok/authorize"],
	["POST", "/v1/tiktok/token"],
	["POST", "/v1/tiktok/refresh"],
	["POST", "/v1/tiktok/revoke"],
	["GET", "/v1/tiktok-business/authorize"],
	["GET", "/v1/tiktok-business/callback/"],
	["POST", "/v1/tiktok-business/refresh"],
	["POST", "/v1/tiktok-business/revoke"],
] as const;

/** Where the relay sends the browser after Meta (the daemon's one-time server, packages/core/publishing/relay.ts). */
export const LOOPBACK_PATH = "/relay/callback";
// Where TikTok sends the browser back to: the built-in app's desktop redirect URI is http://127.0.0.1:*/callback/ (any port).
export const TIKTOK_LOOPBACK_PATH = "/callback/";
/** How long a Meta sign-in may take from authorize to callback. */
export const STATE_TTL_SECONDS = 600;
export const GRAPH_VERSION = oauth.metaGraphVersion;
/** This relay's address when PUBLIC_URL does not override it (tests, a local run): the one in oauth.json. */
export const AUTH_RELAY_URL = oauth.authRelayUrl;
const MAX_BODY = 8192;
/**
 * Requests a minute when there is no RATE_LIMITER / ACCOUNT_LIMITER binding (tests, a dev run), counted in this isolate;
 * the same numbers as those bindings in wrangler.toml (a test compares them).
 */
export const FALLBACK_LIMITS = { address: 20, account: 5 } as const;

export interface Limiter {
	limit(o: { key: string }): Promise<{ success: boolean }>;
}

/** The Workers Analytics Engine dataset binding (wrangler.toml `USAGE`). */
export interface UsageDataset {
	writeDataPoint(p: {
		blobs?: string[];
		doubles?: number[];
		indexes?: string[];
	}): void;
}

/** The Worker's bindings: secrets by name (README "비밀 변수"), plain vars, and the rate limit bindings. */
export interface Env {
	META_APP_ID?: string;
	META_CONFIG_ID?: string;
	META_APP_SECRET?: string;
	TIKTOK_CLIENT_KEY?: string;
	TIKTOK_CLIENT_SECRET?: string;
	TIKTOK_BUSINESS_APP_ID?: string;
	TIKTOK_BUSINESS_APP_SECRET?: string;
	/** At least 32 random characters; every key of the relay is derived from it (HKDF). */
	STATE_KEY?: string;
	/** This relay's own origin, the one registered as Meta's redirect URI; unset in production (then oauth.json's). */
	PUBLIC_URL?: string;
	/** Kill switch: "all", or platforms separated by commas; sign-ins and refreshes answer 503 `paused`, revokes still work. */
	RELAY_PAUSED?: string;
	/**
	 * Refused accounts and devices (a Worker secret, changed without a deploy): pseudonyms, `instagram:<Meta user id>` or
	 * `tiktok:<open_id>`, separated by commas, spaces or new lines. A match answers 403 `blocked` (README "차단 목록").
	 */
	BLOCKLIST?: string;
	/** Request counts without personal data (wrangler.toml, README "기록하는 것"). */
	USAGE?: UsageDataset;
	/** Test and local-dev overrides of the services' addresses; unset in production. */
	META_DIALOG_URL?: string;
	META_GRAPH_URL?: string;
	TIKTOK_AUTHORIZE_URL?: string;
	TIKTOK_API_URL?: string;
	/** Per client address (wrangler.toml). */
	RATE_LIMITER?: Limiter;
	/** Per account: Meta user id, TikTok open_id (wrangler.toml). */
	ACCOUNT_LIMITER?: Limiter;
}

const TIKTOK_SCOPES = oauth.tiktokScopes.join(",");
const TIKTOK_DIRECT_SCOPES = [
	...oauth.tiktokScopes,
	...oauth.tiktokDirectPostScopes,
].join(",");
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
/** TikTok's desktop PKCE challenge: the hex SHA-256 of the verifier (TikTok's rule, not RFC 7636's base64url). */
const TIKTOK_CHALLENGE = /^[0-9a-f]{64}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE = /^[\x21-\x7e]{1,2048}$/;
const TOKEN = /^[\x21-\x7e]{1,4096}$/;
const SIGNED = /^[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const OPEN_ID = /^[\x21-\x7e]{1,256}$/;
/** A sealed refresh token: base64url(iv 12 bytes || AES-GCM ciphertext and tag). */
const SEALED = /^[A-Za-z0-9_-]{40,6000}$/;
/** The daemon's one-time ECDH P-256 public key, raw uncompressed point (65 bytes) in base64url. */
const ECDH_KEY = /^[A-Za-z0-9_-]{87}$/;
const ERROR_CODE = /^[a-z_]{1,40}$/;

const SECURITY_HEADERS = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			...SECURITY_HEADERS,
		},
	});
}

function redirect(to: string): Response {
	return new Response(null, {
		status: 302,
		headers: { Location: to, ...SECURITY_HEADERS },
	});
}

function page(status: number, text: string): Response {
	const body = `<!doctype html><meta charset="utf-8"><title>Fishcut</title><body style="font:15px system-ui;margin:3em"><p>${text}</p></body>`;
	return new Response(body, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy":
				"default-src 'none'; style-src 'unsafe-inline'",
			...SECURITY_HEADERS,
		},
	});
}

const utf8 = (text: string) => new TextEncoder().encode(text);

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");

/** base64url to bytes; throws on text that is not base64url. */
function bytesOf(text: string): Uint8Array<ArrayBuffer> {
	const b = text.replaceAll("-", "+").replaceAll("_", "/");
	return Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (ch) =>
		ch.charCodeAt(0),
	);
}

/** iv (12 bytes) || AES-GCM ciphertext and tag. */
async function encrypt(
	key: CryptoKey,
	plain: string,
	additionalData: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData },
		key,
		utf8(plain),
	);
	return Uint8Array.from([...iv, ...new Uint8Array(ct)]);
}

async function sha256b64url(text: string): Promise<string> {
	return b64url(await crypto.subtle.digest("SHA-256", utf8(text)));
}

type Purpose = "login" | "business";

/** The relay's keys, each derived from STATE_KEY with HKDF-SHA256 for one purpose only. */
async function keys(
	env: Env,
	purpose: Purpose = "login",
): Promise<{ state: CryptoKey; seal: CryptoKey; pseudonym: CryptoKey }> {
	const master = env.STATE_KEY ?? "";
	if (master.length < 32)
		throw new RelayError(503, "not_configured", "the relay is not set up");
	const base = await crypto.subtle.importKey(
		"raw",
		utf8(master),
		"HKDF",
		false,
		["deriveKey"],
	);
	const derive = (
		info: string,
		alg: Parameters<typeof crypto.subtle.deriveKey>[2],
		usages: Parameters<typeof crypto.subtle.deriveKey>[4],
	) =>
		crypto.subtle.deriveKey(
			{
				name: "HKDF",
				hash: "SHA-256",
				salt: utf8("fishcut-auth-relay"),
				info: utf8(info),
			},
			base,
			alg,
			false,
			usages,
		);
	const business = purpose === "business";
	if (business) need(env, "TIKTOK_BUSINESS_APP_ID");
	return {
		state: await derive(
			business
				? `tiktok-business-state|v1|${env.TIKTOK_BUSINESS_APP_ID}`
				: "instagram-state|v2",
			{ name: "HMAC", hash: "SHA-256", length: 256 },
			["sign", "verify"],
		),
		seal: await derive(
			business
				? `tiktok-business-refresh|v1|${env.TIKTOK_BUSINESS_APP_ID}`
				: "tiktok-refresh-token|v2",
			{ name: "AES-GCM", length: 256 },
			["encrypt", "decrypt"],
		),
		pseudonym: await derive(
			"pseudonym|v1",
			{ name: "HMAC", hash: "SHA-256", length: 256 },
			["sign"],
		),
	};
}

/** The signature of a text this relay will read back (base64url). */
async function signatureOf(env: Env, purpose: Purpose, text: string) {
	const { state } = await keys(env, purpose);
	return b64url(await crypto.subtle.sign("HMAC", state, utf8(text)));
}

async function signed(
	env: Env,
	purpose: Purpose,
	mac: Uint8Array<ArrayBuffer>,
	text: string,
): Promise<boolean> {
	const { state } = await keys(env, purpose);
	return crypto.subtle.verify("HMAC", state, mac, utf8(text));
}

/** `signed` for the Business signatures, which are read in one spelling only. */
async function signedForBusiness(env: Env, signature: string, text: string) {
	const mac = bytesOf(signature);
	return b64url(mac) === signature && signed(env, "business", mac, text);
}

export type PseudonymKind = Platform | "device";

/**
 * The pseudonym of an account (Meta user id, TikTok open_id) or a device (the hash of its device key): a keyed hash, 16 bytes
 * of HMAC-SHA256 in base64url (22 characters). The usage counts keep only this, and the blocklist can name it. Nobody
 * without STATE_KEY can tell whose it is; a new STATE_KEY gives new pseudonyms.
 */
export async function pseudonymOf(
	env: Env,
	kind: PseudonymKind,
	id: string,
): Promise<string> {
	const mac = await crypto.subtle.sign(
		"HMAC",
		(await keys(env)).pseudonym,
		utf8(`${kind}:${id}`),
	);
	return b64url(new Uint8Array(mac).slice(0, 16));
}

/** What one request did, for the usage count (`count`): never an id, a code or a token, only pseudonyms. */
interface Seen {
	route: string;
	platform: string;
	outcome: string;
	account?: string;
	device?: string;
}

/**
 * Names the account or device of this request and refuses it when the blocklist names it (by pseudonym, or an account by its
 * id). Called before the service is asked for anything more.
 */
async function admit(
	env: Env,
	seen: Seen,
	kind: PseudonymKind,
	id: string,
): Promise<void> {
	const pseudonym = await pseudonymOf(env, kind, id);
	if (kind === "device") seen.device = pseudonym;
	else seen.account = pseudonym;
	const list = new Set(
		(env.BLOCKLIST ?? "").split(/[\s,]+/).filter((x) => x.length > 0),
	);
	if (list.has(pseudonym) || (kind !== "device" && list.has(`${kind}:${id}`)))
		throw new RelayError(
			403,
			"blocked",
			"Fishcut's built-in app is not available for this account; connect with your own app client",
		);
}

/** What the signed state of a Meta sign-in carries: loopback port, the app's state, its ECDH key, expiry. */
interface RelayState {
	readonly v: 2;
	readonly f: "instagram";
	readonly p: number;
	readonly s: string;
	readonly e: string;
	readonly x: number;
}

async function sign(env: Env, state: RelayState): Promise<string> {
	const body = b64url(utf8(JSON.stringify(state)));
	return `${body}.${await signatureOf(env, "login", body)}`;
}

async function verify(
	env: Env,
	text: string,
	now: number,
): Promise<RelayState> {
	const bad = new RelayError(
		400,
		"bad_state",
		"the sign-in state is not valid",
	);
	if (!SIGNED.test(text)) throw bad;
	const [body = "", mac = ""] = text.split(".");
	let given: Uint8Array<ArrayBuffer>;
	try {
		given = bytesOf(mac);
	} catch {
		// not base64url: the same answer as a wrong signature, so a probe learns nothing from the difference
		throw bad;
	}
	if (!(await signed(env, "login", given, body))) throw bad;
	let s: RelayState;
	try {
		s = JSON.parse(new TextDecoder().decode(bytesOf(body))) as RelayState;
	} catch {
		// see above: one answer for every state this relay did not sign
		throw bad;
	}
	if (
		s?.v !== 2 ||
		s.f !== "instagram" ||
		typeof s.p !== "number" ||
		typeof s.s !== "string" ||
		!STATE.test(s.s) ||
		typeof s.e !== "string" ||
		!ECDH_KEY.test(s.e)
	)
		throw bad;
	if (typeof s.x !== "number" || s.x < Math.floor(now / 1000))
		throw new RelayError(
			400,
			"state_expired",
			"the sign-in took too long; connect again",
		);
	return s;
}

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

/** Checks the daemon's ECDH key is a point on P-256 (an import does). */
async function ecdhKey(text: string): Promise<CryptoKey> {
	try {
		if (!ECDH_KEY.test(text)) throw new Error();
		return await crypto.subtle.importKey("raw", bytesOf(text), ECDH, false, []);
	} catch {
		// the one cause is the key the caller sent
		throw badParams("the sign-in key is not valid");
	}
}

/**
 * Encrypts a token answer to the daemon's one-time ECDH key: a new relay key pair, ECDH, HKDF-SHA256 (salt: the relay's
 * public key), AES-256-GCM with the app's state as associated data. Out: base64url(relay public key 65 bytes || iv 12
 * bytes || ciphertext and tag). Only the daemon that started this sign-in holds the private key.
 */
async function sealTo(
	appKey: CryptoKey,
	plain: unknown,
	aad: string,
): Promise<string> {
	const mine = (await crypto.subtle.generateKey(ECDH, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const shared = await crypto.subtle.deriveBits(
		{ name: "ECDH", public: appKey },
		mine.privateKey,
		256,
	);
	const mineRaw = new Uint8Array(
		(await crypto.subtle.exportKey("raw", mine.publicKey)) as ArrayBuffer,
	);
	const key = await crypto.subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: mineRaw,
			info: utf8("fishcut-auth-relay|tokens|v1"),
		},
		await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]),
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt"],
	);
	const sealed = await encrypt(key, JSON.stringify(plain), utf8(aad));
	return b64url(Uint8Array.from([...mineRaw, ...sealed]));
}

/** What a sealed refresh token is bound to: the connection's open_id and the hash of the app's device key. */
const sealedTo = (openId: string, deviceKeyHash: string) =>
	utf8(`tiktok-refresh|v2|${openId}|${deviceKeyHash}`);

/** Seals a TikTok refresh token to one connection on one device (glossary 연결 묶음). */
async function seal(
	env: Env,
	token: string,
	openId: string,
	deviceKeyHash: string,
	purpose: Purpose = "login",
): Promise<string> {
	const key = (await keys(env, purpose)).seal;
	return b64url(await encrypt(key, token, sealedTo(openId, deviceKeyHash)));
}

/**
 * Opens the sealed refresh token of a refresh or revoke with the open_id and the device key the call gives. Another
 * device's key, another open_id, a changed byte or a raw token all fail the same way, before TikTok is called.
 */
async function unseal(
	env: Env,
	b: Record<string, unknown>,
	purpose: Purpose = "login",
): Promise<{ token: string; openId: string; deviceKeyHash: string }> {
	const sealed = field(b, "sealed_refresh_token", SEALED);
	const openId = field(
		b,
		"open_id",
		purpose === "business" ? BUSINESS_OPEN_ID : OPEN_ID,
	);
	const deviceKeyHash = await sha256b64url(field(b, "device_key", VERIFIER));
	const key = (await keys(env, purpose)).seal;
	const refused = new RelayError(
		403,
		"bad_binding",
		"this connection is not bound to this device; connect again",
	);
	try {
		const bytes = bytesOf(sealed);
		if (
			bytes.length < 12 + 16 ||
			(purpose === "business" && b64url(bytes) !== sealed)
		)
			throw refused;
		const plain = await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: bytes.slice(0, 12),
				additionalData: sealedTo(openId, deviceKeyHash),
			},
			key,
			bytes.slice(12),
		);
		const token = new TextDecoder().decode(plain);
		if (!TOKEN.test(token)) throw refused;
		return { token, openId, deviceKeyHash };
	} catch {
		// a wrong key, a changed grant and an odd token get one answer: the reason would help someone guess
		throw refused;
	}
}

function port(value: string | null): number {
	const n = Number(value);
	if (!/^\d{4,5}$/.test(value ?? "") || n < 1024 || n > 65535)
		throw badParams("port must be 1024-65535");
	return n;
}

function need(env: Env, ...names: (keyof Env)[]): void {
	if (names.some((n) => !env[n]))
		throw new RelayError(503, "not_configured", "the relay is not set up");
}

/** The kill switch (README "남용 대응"): sign-ins and refreshes of a paused platform stop; revokes go on. */
function paused(env: Env, platform: Platform): void {
	const off = (env.RELAY_PAUSED ?? "")
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);
	if (off.includes("all") || off.includes(platform))
		throw new RelayError(
			503,
			"paused",
			"Fishcut sign-in is paused; use your own app client",
		);
}

function publicUrl(env: Env): string {
	return (env.PUBLIC_URL || AUTH_RELAY_URL).replace(/\/+$/, "");
}

const metaCallback = (env: Env) => `${publicUrl(env)}/v1/instagram/callback`;
const tiktokLoopback = (p: number) =>
	`http://127.0.0.1:${p}${TIKTOK_LOOPBACK_PATH}`;
const graph = (env: Env) =>
	(env.META_GRAPH_URL ?? `https://graph.facebook.com/${GRAPH_VERSION}`).replace(
		/\/+$/,
		"",
	);
const tiktokApi = (env: Env) =>
	(env.TIKTOK_API_URL ?? "https://open.tiktokapis.com").replace(/\/+$/, "");

// Without a binding (tests, a dev run without it): a count a minute per key in this isolate only.
const windows = new Map<string, { start: number; count: number }>();
function fallbackLimit(key: string, max: number, now = Date.now()): boolean {
	const w = windows.get(key);
	if (!w || now - w.start > 60_000) {
		if (windows.size > 10_000) windows.clear();
		windows.set(key, { start: now, count: 1 });
		return false;
	}
	w.count++;
	return w.count > max;
}

async function limited(
	limiter: Limiter | undefined,
	key: string,
	max: number,
): Promise<boolean> {
	if (limiter) return !(await limiter.limit({ key })).success;
	return fallbackLimit(key, max);
}

/** Per client address, per Cloudflare location. */
function addressLimited(env: Env, req: Request, group: string) {
	const ip = req.headers.get("CF-Connecting-IP") ?? "local";
	return limited(env.RATE_LIMITER, `${group}:${ip}`, FALLBACK_LIMITS.address);
}

/**
 * `admit`, then the limit per account: one Meta user or TikTok open_id cannot drive many sign-ins or refreshes through
 * Fishcut's app.
 */
async function admitAccount(
	env: Env,
	seen: Seen,
	platform: Platform,
	account: string,
): Promise<void> {
	await admit(env, seen, platform, account);
	if (
		await limited(
			env.ACCOUNT_LIMITER,
			`${platform}:${account}`,
			FALLBACK_LIMITS.account,
		)
	)
		throw new RelayError(
			429,
			"rate_limited",
			"too many requests for this account; wait a minute",
		);
}

/** Reads a small JSON object body; anything else is refused before a field is looked at. */
async function body(req: Request): Promise<Record<string, unknown>> {
	if (!(req.headers.get("Content-Type") ?? "").startsWith("application/json"))
		throw new RelayError(415, "bad_params", "send application/json");
	const tooLarge = new RelayError(413, "bad_params", "the body is too large");
	// the declared length first, so a large body is not read at all; then the real one (a body may come in chunks)
	if (Number(req.headers.get("Content-Length") ?? "0") > MAX_BODY)
		throw tooLarge;
	const text = await req.text();
	if (text.length > MAX_BODY) throw tooLarge;
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		// the parser's words quote the body, which holds codes and tokens
		throw badParams("the body is not JSON");
	}
	if (!v || typeof v !== "object" || Array.isArray(v))
		throw badParams("the body is not an object");
	return v as Record<string, unknown>;
}

function field(b: Record<string, unknown>, name: string, re: RegExp): string {
	const v = b[name];
	if (typeof v !== "string" || !re.test(v))
		throw badParams(`${name} is missing or malformed`);
	return v;
}

/**
 * The daemon's one-time server, for the browser to go on to: with the answer `tokens` sealed to the daemon's key, or with
 * the code of what went wrong.
 */
async function backToApp(
	seen: Seen,
	p: number,
	state: string,
	tokens: () => Promise<string>,
): Promise<string> {
	const to = withParams(`http://127.0.0.1:${p}${LOOPBACK_PATH}`, { state });
	try {
		to.searchParams.set("tokens", await tokens());
	} catch (error) {
		const c = error instanceof RelayError ? error.code : "relay_error";
		seen.outcome = ERROR_CODE.test(c) ? c : "relay_error";
		to.searchParams.set("error", seen.outcome);
	}
	return to.href;
}

// ---- Instagram (Meta)

const accessDenied = () =>
	new RelayError(400, "access_denied", "the authorization was refused");
const codeRejected = (message: string) =>
	new RelayError(400, "code_rejected", message);

async function instagramAuthorize(
	env: Env,
	deps: Deps,
	url: URL,
	p: number,
	state: string,
): Promise<Response> {
	need(env, "META_APP_ID", "META_CONFIG_ID");
	const e = url.searchParams.get("ecdh") ?? "";
	await ecdhKey(e);
	const to = withParams(
		env.META_DIALOG_URL ??
			`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`,
		{
			client_id: env.META_APP_ID as string,
			config_id: env.META_CONFIG_ID as string,
			redirect_uri: metaCallback(env),
			state: await sign(env, {
				v: 2,
				f: "instagram",
				p,
				s: state,
				e,
				x: Math.floor(deps.now() / 1000) + STATE_TTL_SECONDS,
			}),
			response_type: "code",
			override_default_response_type: "true",
		},
	);
	return redirect(to.href);
}

/**
 * Meta's answer: the code is traded here at once (Meta takes a code once, so the same code read later from the browser
 * history is spent), and the daemon gets only the token answer encrypted to its one-time key, or an error code.
 */
async function instagramCallback(
	env: Env,
	deps: Deps,
	url: URL,
	seen: Seen,
): Promise<Response> {
	let s: RelayState;
	try {
		s = await verify(env, url.searchParams.get("state") ?? "", deps.now());
	} catch (error) {
		const e = error as RelayError;
		seen.outcome = e.code ?? "relay_error";
		return page(
			e.status ?? 400,
			e.code === "state_expired"
				? "The sign-in took too long. Go back to Fishcut and connect again."
				: "This sign-in is not valid. Go back to Fishcut and connect again.",
		);
	}
	return redirect(
		await backToApp(seen, s.p, s.s, async () => {
			const code = url.searchParams.get("code") ?? "";
			if (!CODE.test(code)) throw accessDenied();
			paused(env, "instagram");
			const answer = await instagramTokens(env, deps, code, seen);
			return sealTo(await ecdhKey(s.e), answer, `instagram|${s.s}`);
		}),
	);
}

/** Code -> short-lived token -> checked (this app, valid, a user token) -> long-lived token. */
async function instagramTokens(
	env: Env,
	deps: Deps,
	code: string,
	seen: Seen,
): Promise<Record<string, unknown>> {
	need(env, "META_APP_ID", "META_APP_SECRET");
	const id = env.META_APP_ID as string;
	const secret = env.META_APP_SECRET as string;
	const ask = (path: string, params: Record<string, string>) =>
		call(deps, withParams(`${graph(env)}/${path}`, params).href, {});
	const short = await ask("oauth/access_token", {
		client_id: id,
		client_secret: secret,
		redirect_uri: metaCallback(env),
		code,
	});
	if (!short.ok || typeof short.body.access_token !== "string")
		throw codeRejected("Meta did not accept the sign-in code; connect again");
	const debug = await ask("debug_token", {
		input_token: short.body.access_token,
		access_token: `${id}|${secret}`,
	});
	const data = debug.body.data as
		| {
				is_valid?: unknown;
				app_id?: unknown;
				type?: unknown;
				scopes?: unknown;
				user_id?: unknown;
		  }
		| undefined;
	if (!debug.ok || data?.is_valid !== true || data.app_id !== id)
		throw codeRejected("Meta did not confirm the sign-in; connect again");
	if (data.type !== undefined && data.type !== "USER")
		throw codeRejected("the sign-in did not give a user token");
	// the account must be known: the blocklist and the per-account limit both need it
	if (typeof data.user_id !== "string" || !OPEN_ID.test(data.user_id))
		throw codeRejected("Meta did not say whose sign-in this is; connect again");
	await admitAccount(env, seen, "instagram", data.user_id);
	const scopes = Array.isArray(data.scopes)
		? data.scopes.filter((x): x is string => typeof x === "string")
		: [];
	const long = await ask("oauth/access_token", {
		grant_type: "fb_exchange_token",
		client_id: id,
		client_secret: secret,
		fb_exchange_token: short.body.access_token,
	});
	if (!long.ok || typeof long.body.access_token !== "string")
		throw new RelayError(502, "bad_answer", "Meta gave no long-lived token");
	return {
		access_token: long.body.access_token,
		...(typeof long.body.expires_in === "number"
			? { expires_in: long.body.expires_in }
			: {}),
		scopes,
		missing: oauth.metaPermissions.filter((p) => !scopes.includes(p)),
	};
}

// ---- TikTok API for Business (#1771)
//
// The callback path is shared by two portals. Only the signed browser session
// decides which code can be exchanged, which app secret to use and where to
// return it. No state, code or token database is needed at the Worker.
const BUSINESS_PATH = "/v1/tiktok-business/callback/";
const BUSINESS_TTL_SECONDS = 300;
const BUSINESS_COOKIE = "__Host-fishcut-business-";
const BUSINESS_MODE = /^(accounts|discovery)$/;

interface BusinessSession {
	readonly mode: BusinessMode;
	readonly state: string;
	readonly port: number;
	readonly ecdh: string;
	readonly device: string;
	readonly nonce: string;
	readonly expires: number;
}

function businessClient(env: Env, deps: Deps) {
	return new BusinessClient(
		deps,
		env.TIKTOK_BUSINESS_APP_ID,
		env.TIKTOK_BUSINESS_APP_SECRET,
		publicUrl(env) + BUSINESS_PATH,
	);
}

function withBrowserSession(
	to: string,
	signature: string,
	contents: string,
): Response {
	const response = redirect(to);
	response.headers.set(
		"Set-Cookie",
		`${BUSINESS_COOKIE}${signature}=${contents}; Path=/; Max-Age=${contents ? BUSINESS_TTL_SECONDS : 0}; HttpOnly; Secure; SameSite=Lax`,
	);
	return response;
}

function single(params: URLSearchParams, name: string, re: RegExp) {
	const values = params.getAll(name);
	if (values.length !== 1 || !values[0] || !re.test(values[0]))
		throw badParams("invalid authorization parameters");
	return values[0];
}

async function businessAuthorize(
	env: Env,
	deps: Deps,
	url: URL,
	seen: Seen,
): Promise<Response> {
	paused(env, "tiktok-business");
	const client = businessClient(env, deps);
	const q = url.searchParams;
	const session: BusinessSession = {
		mode: single(q, "mode", BUSINESS_MODE) as BusinessMode,
		port: port(single(q, "port", /^\d{4,5}$/)),
		state: single(q, "state", STATE),
		ecdh: single(q, "ecdh", ECDH_KEY),
		device: single(q, "device_key_hash", HASH),
		nonce: b64url(crypto.getRandomValues(new Uint8Array(32))),
		expires: Math.floor(deps.now() / 1000) + BUSINESS_TTL_SECONDS,
	};
	await ecdhKey(session.ecdh);
	await admit(env, seen, "device", session.device);
	// TikTok sees only an opaque state. The browser holds the other half in
	// an HttpOnly host cookie. Neither part can complete the sign-in alone.
	const contents = b64url(utf8(JSON.stringify(session)));
	const signature = await signatureOf(env, "business", `state|${contents}`);
	return withBrowserSession(
		client.authorize(session.mode, signature).href,
		signature,
		contents,
	);
}

async function businessSession(
	env: Env,
	req: Request,
	signature: string,
	now: number,
): Promise<BusinessSession> {
	const invalid = new RelayError(400, "bad_state", "invalid sign-in state");
	const name = `${BUSINESS_COOKIE}${signature}=`;
	const matches = (req.headers.get("Cookie") ?? "")
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part.startsWith(name));
	const contents = matches[0]?.slice(name.length) ?? "";
	if (matches.length !== 1 || !/^[A-Za-z0-9_-]{1,1536}$/.test(contents))
		throw invalid;
	if (!(await signedForBusiness(env, signature, `state|${contents}`)))
		throw invalid;
	const session = JSON.parse(
		new TextDecoder().decode(bytesOf(contents)),
	) as BusinessSession;
	if (
		!BUSINESS_MODE.test(session.mode) ||
		!STATE.test(session.state) ||
		!HASH.test(session.device) ||
		!ECDH_KEY.test(session.ecdh) ||
		!Number.isInteger(session.port)
	)
		throw invalid;
	port(String(session.port));
	if (
		!Number.isSafeInteger(session.expires) ||
		session.expires <= Math.floor(now / 1000)
	)
		throw new RelayError(400, "state_expired", "sign-in expired");
	return session;
}

// A proof of issuance allows only the specific access token returned to this
// device to be revoked, under the same app and grant type.
function revokeProof(mode: BusinessMode, device: string, token: string) {
	return `revoke|${mode}|${device}|${token}`;
}

async function businessAnswer(env: Env, grant: BusinessGrant, device: string) {
	const sealed_revoke_token = await signatureOf(
		env,
		"business",
		revokeProof(grant.mode, device, grant.access_token),
	);
	if (grant.mode === "discovery") return { ...grant, sealed_revoke_token };
	// Always select the outgoing fields. A future vendor field or the raw
	// refresh token must never be passed on to the daemon.
	return {
		mode: grant.mode,
		open_id: grant.open_id,
		scope: grant.scope,
		access_token: grant.access_token,
		expires_in: grant.expires_in,
		refresh_token_expires_in: grant.refresh_token_expires_in,
		sealed_refresh_token: await seal(
			env,
			grant.refresh_token,
			grant.open_id,
			device,
			"business",
		),
		sealed_revoke_token,
	};
}

async function businessCallback(
	env: Env,
	deps: Deps,
	req: Request,
	url: URL,
	seen: Seen,
): Promise<Response> {
	const q = url.searchParams;
	const signature = single(q, "state", HASH);
	const session = await businessSession(env, req, signature, deps.now());
	const { mode, device } = session;
	const to = await backToApp(seen, session.port, session.state, async () => {
		paused(env, "tiktok-business");
		if (
			q.has("error") ||
			q.has("error_description") ||
			(mode === "accounts" && q.has("auth_code"))
		)
			throw accessDenied();
		// Some advertiser callbacks also include a different code and id.
		// Only auth_code is valid for the advertiser exchange.
		const code = single(q, mode === "accounts" ? "code" : "auth_code", CODE);
		const key = await ecdhKey(session.ecdh);
		await admit(env, seen, "device", device);
		const grant = await businessClient(env, deps).exchange(mode, code);
		const subjects =
			grant.mode === "accounts"
				? [grant.open_id]
				: grant.advertiser_ids.map((id) => `advertiser:${id}`);
		for (const account of subjects)
			await admitAccount(env, seen, "tiktok-business", account);
		const answer = await businessAnswer(env, grant, device);
		return sealTo(key, answer, `tiktok-business|${mode}|${session.state}`);
	});
	return withBrowserSession(to, signature, "");
}

async function businessPost(
	env: Env,
	deps: Deps,
	action: string,
	req: Request,
	seen: Seen,
) {
	const client = businessClient(env, deps);
	const b = await body(req);
	const mode = field(b, "mode", BUSINESS_MODE) as BusinessMode;
	if (action === "refresh") {
		paused(env, "tiktok-business");
		if (mode !== "accounts")
			throw badParams("Only an account grant can be refreshed");
		const binding = await unseal(env, b, "business");
		await admit(env, seen, "device", binding.deviceKeyHash);
		await admitAccount(env, seen, "tiktok-business", binding.openId);
		const grant = await client.refresh(binding.openId, binding.token);
		return json(await businessAnswer(env, grant, binding.deviceKeyHash));
	}
	if (action !== "revoke")
		throw new RelayError(404, "not_found", "no such route");
	const device = await sha256b64url(field(b, "device_key", VERIFIER));
	const access = field(b, "access_token", TOKEN);
	const signature = field(b, "sealed_revoke_token", HASH);
	const proof = revokeProof(mode, device, access);
	if (!(await signedForBusiness(env, signature, proof)))
		throw new RelayError(
			403,
			"bad_binding",
			"This grant does not belong to this device",
		);
	await admit(env, seen, "device", device);
	await client.revoke(mode, access);
	return json({ ok: true });
}

// ---- TikTok

function tiktokAuthorize(
	env: Env,
	url: URL,
	p: number,
	state: string,
): Response {
	need(env, "TIKTOK_CLIENT_KEY");
	const challenge = url.searchParams.get("code_challenge") ?? "";
	if (!TIKTOK_CHALLENGE.test(challenge))
		throw badParams("code_challenge is required");
	const to = withParams(
		env.TIKTOK_AUTHORIZE_URL ?? "https://www.tiktok.com/v2/auth/authorize/",
		{
			client_key: env.TIKTOK_CLIENT_KEY as string,
			scope:
				url.searchParams.get("direct_post") === "1"
					? TIKTOK_DIRECT_SCOPES
					: TIKTOK_SCOPES,
			// the desktop flow: TikTok sends the browser to the daemon and checks the daemon's PKCE verifier at the token call
			redirect_uri: tiktokLoopback(p),
			state,
			response_type: "code",
			code_challenge: challenge,
			code_challenge_method: "S256",
		},
	);
	return redirect(to.href);
}

/**
 * TikTok's token answer, passed on with only the fields the app reads. The refresh token leaves only sealed to the
 * connection's open_id and device key; a refresh must answer for the connection it was sealed to.
 */
async function tiktokTokens(
	env: Env,
	r: { ok: boolean; status: number; body: Record<string, unknown> },
	bind: { deviceKeyHash: string; openId?: string },
): Promise<Record<string, unknown>> {
	const v = r.body;
	if (
		!r.ok ||
		typeof v.access_token !== "string" ||
		typeof v.refresh_token !== "string"
	)
		throw new RelayError(
			400,
			v.error === "invalid_grant" || r.status === 400
				? "token_rejected"
				: "bad_answer",
			"TikTok did not give tokens",
		);
	if (typeof v.open_id !== "string" || !OPEN_ID.test(v.open_id))
		throw new RelayError(502, "bad_answer", "TikTok gave no open_id");
	if (bind.openId !== undefined && v.open_id !== bind.openId)
		throw new RelayError(400, "token_rejected", "TikTok did not give tokens");
	const out: Record<string, unknown> = {
		access_token: v.access_token,
		sealed_refresh_token: await seal(
			env,
			v.refresh_token,
			v.open_id,
			bind.deviceKeyHash,
		),
	};
	for (const k of ["open_id", "scope", "expires_in", "refresh_expires_in"])
		if (typeof v[k] === "string" || typeof v[k] === "number") out[k] = v[k];
	return out;
}

async function tiktok(
	env: Env,
	deps: Deps,
	action: string,
	req: Request,
	seen: Seen,
): Promise<Response> {
	need(env, "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET");
	await keys(env);
	if (action !== "revoke") paused(env, "tiktok");
	const b = await body(req);
	const form: Record<string, string> = {
		client_key: env.TIKTOK_CLIENT_KEY as string,
		client_secret: env.TIKTOK_CLIENT_SECRET as string,
	};
	const post = (path: string, params: Record<string, string>) =>
		call(deps, `${tiktokApi(env)}${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ ...form, ...params }),
		});
	if (action === "token") {
		// TikTok checks the verifier against this sign-in's challenge: a code from another sign-in fails there
		const code = field(b, "code", CODE);
		const verifier = field(b, "code_verifier", VERIFIER);
		const p = port(typeof b.port === "string" ? b.port : null);
		const deviceKeyHash = field(b, "device_key_hash", HASH);
		await admit(env, seen, "device", deviceKeyHash);
		const r = await post("/v2/oauth/token/", {
			code,
			grant_type: "authorization_code",
			redirect_uri: tiktokLoopback(p),
			code_verifier: verifier,
		});
		if (!r.ok && (r.body.error === "invalid_grant" || r.status === 400))
			throw codeRejected(
				"TikTok did not accept the sign-in code; connect again",
			);
		const out = await tiktokTokens(env, r, { deviceKeyHash });
		// TikTok names the account only in its answer: a blocked one gets nothing of it
		await admitAccount(env, seen, "tiktok", out.open_id as string);
		return json(out);
	}
	const sealed = await unseal(env, b);
	await admit(env, seen, "device", sealed.deviceKeyHash);
	await admitAccount(env, seen, "tiktok", sealed.openId);
	const refreshed = await tiktokTokens(
		env,
		await post("/v2/oauth/token/", {
			grant_type: "refresh_token",
			refresh_token: sealed.token,
		}),
		{ deviceKeyHash: sealed.deviceKeyHash, openId: sealed.openId },
	);
	if (action === "refresh") return json(refreshed);
	// revoke: the access token of exactly this connection, from its own refresh token, so no other token can be named here
	const r = await post("/v2/oauth/revoke/", {
		token: refreshed.access_token as string,
	});
	return json({ revoked: r.ok });
}

// ---- routes

async function authorize(
	env: Env,
	deps: Deps,
	platform: Platform,
	url: URL,
): Promise<Response> {
	paused(env, platform);
	await keys(env);
	const state = url.searchParams.get("state") ?? "";
	if (!STATE.test(state)) throw badParams("state is required");
	const p = port(url.searchParams.get("port"));
	return platform === "instagram"
		? instagramAuthorize(env, deps, url, p, state)
		: tiktokAuthorize(env, url, p, state);
}

/**
 * Counts one /v1 request in the usage dataset: route, platform, result code, and the account and device pseudonyms when the
 * request named them. Never a query, a body, an address or an id. A failed write never fails the request.
 */
function count(env: Env, seen: Seen): void {
	try {
		env.USAGE?.writeDataPoint({
			indexes: [`${seen.platform}/${seen.route}`],
			blobs: [
				seen.route,
				seen.platform,
				seen.outcome,
				seen.account ?? "",
				seen.device ?? "",
			],
			doubles: [1],
		});
	} catch {
		// see above: counting is never worth a failed sign-in
	}
}

/** The Worker's whole surface. Errors carry a code and fixed words: never an input, a token or the service's text. */
export async function handle(
	req: Request,
	env: Env,
	// a wrapper, not `fetch` itself: the Workers runtime throws "Illegal invocation" when fetch is called on another object
	deps: Deps = {
		fetch: (input, init) => fetch(input, init),
		now: () => Date.now(),
	},
): Promise<Response> {
	const seen: Seen = { route: "", platform: "", outcome: "ok" };
	const res = await serve(req, env, deps, seen);
	// only the routes of the relay are counted, so a scan of other paths costs no data points
	if (seen.route) count(env, seen);
	return res;
}

async function serve(
	req: Request,
	env: Env,
	deps: Deps,
	seen: Seen,
): Promise<Response> {
	const url = new URL(req.url);
	try {
		if (
			req.method === "GET" &&
			(url.pathname === "/" || url.pathname === "/health")
		)
			return json({ ok: true, service: "fishcut-auth-relay", version: 2 });
		const route = ROUTES.find(
			([m, path]) => m === req.method && path === url.pathname,
		);
		if (!route) throw new RelayError(404, "not_found", "no such route");
		// "/v1/<platform>/<action>"
		const [, , p, action] = route[1].split("/") as [
			string,
			string,
			Platform,
			string,
		];
		const browser = route[0] === "GET";
		seen.route = action;
		seen.platform = p;
		if (browser) {
			if (await addressLimited(env, req, "browser")) {
				seen.outcome = "rate_limited";
				return page(
					429,
					"Too many sign-ins from here. Wait a minute and try again.",
				);
			}
			try {
				if (p === "tiktok-business") {
					return action === "authorize"
						? await businessAuthorize(env, deps, url, seen)
						: await businessCallback(env, deps, req, url, seen);
				}
				return action === "authorize"
					? await authorize(env, deps, p, url)
					: await instagramCallback(env, deps, url, seen);
			} catch (error) {
				const e = error as RelayError;
				seen.outcome = e.code ?? "relay_error";
				return page(
					e.status ?? 500,
					e.code === "paused"
						? "Fishcut sign-in is paused for now. Try again later, or connect with your own app client in Fishcut's settings."
						: "This sign-in could not start. Go back to Fishcut and connect again.",
				);
			}
		}
		if (await addressLimited(env, req, "token"))
			throw new RelayError(
				429,
				"rate_limited",
				"too many requests; wait a minute",
			);
		if (p === "tiktok-business")
			return await businessPost(env, deps, action, req, seen);
		return await tiktok(env, deps, action, req, seen);
	} catch (error) {
		const e =
			error instanceof RelayError
				? error
				: new RelayError(500, "relay_error", "the relay failed");
		seen.outcome = e.code;
		return json({ error: { code: e.code, message: e.message } }, e.status);
	}
}
