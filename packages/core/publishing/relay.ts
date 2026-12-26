// The app side of the Fishcut auth relay (glossary 인증 중계 서버, #1121; the Worker is apps/auth-relay, its handler packages/auth-relay). Instagram and
// TikTok connections with the built-in app client go through it: the relay holds Fishcut's app secrets and trades a code
// for tokens; the app keeps the tokens in the keychain and talks to the services itself for everything else (uploads,
// metrics). The protocol (apps/auth-relay/README.md):
//   Instagram: browser <relay>/v1/instagram/authorize?port&state&ecdh -> Meta's consent -> <relay>/v1/instagram/callback,
//              where the relay trades the code at once -> http://127.0.0.1:<port>/relay/callback?state&tokens, the token
//              answer encrypted to the one-time ECDH P-256 key of this sign-in (`AuthRelay.keyPair`, `openTokens`). No
//              code reaches the app.
//   TikTok:    browser <relay>/v1/tiktok/authorize?port&state&code_challenge[&direct_post=1] -> TikTok's consent ->
//              http://127.0.0.1:<port>/callback/?state&code (a desktop app; the PKCE pair is TikTok's own, `TikTok.pkce`,
//              checked by TikTok); app POST /token {code, code_verifier, port, device_key_hash}, /refresh and /revoke
//              {sealed_refresh_token, open_id, device_key}. The refresh token reaches the app only sealed (glossary 연결 묶음).
// A connection keeps the relay address it was made with (`Credentials.relay.url`); only https, or http on this machine.

import { truthy } from "../kernel/index.ts";
import { type Fetcher, guardedFetch } from "./endpoints.ts";
import type { PublishFailure } from "./failure.ts";
import { answered, readAnswer, unanswered, withQuery } from "./http.ts";
import oauth from "./oauth.json" with { type: "json" };
import { PublishError } from "./types.ts";

/**
 * Fishcut's relay (`oauth.json`, shared with the Worker). `FISHCUT_AUTH_RELAY_URL` points elsewhere (a local relay in
 * tests, a staging one), `off` turns it off.
 */
export const AUTH_RELAY_URL = oauth.authRelayUrl;
export const AUTH_RELAY_ENV = "FISHCUT_AUTH_RELAY_URL";
/** Where the relay sends the browser back to (the same path in packages/auth-relay/src/relay.ts `LOOPBACK_PATH`). */
export const RELAY_LOOPBACK_PATH = "/relay/callback";

export type RelayPlatform = "instagram" | "tiktok" | "tiktok-business";

/**
 * A relay address the app may send sign-ins and sealed tokens to, as its origin: https, or http on this machine (tests, a
 * local `wrangler dev`). Anything else is undefined.
 */
export function relayOrigin(value: string): string | undefined {
	try {
		const u = new URL(value);
		const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
		if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
			return undefined;
		if (u.username || u.password || u.search || u.hash) return undefined;
		return u.origin;
	} catch {
		// not an address is the answer "no relay"; the caller says which addresses are allowed
		return undefined;
	}
}

/** The relay's address, or undefined when this machine turned it off (or set an address that is not https). */
export function relayUrl(
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const v = env[AUTH_RELAY_ENV];
	if (v === "off") return undefined;
	return relayOrigin(v || AUTH_RELAY_URL);
}

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

const RELAY = "Fishcut auth relay";
const OWN_APP =
	"; try again later, or connect with your own app client (publish app set)";

export class AuthRelay {
	readonly base: string;
	readonly #fetch: Fetcher;
	constructor(
		base: string,
		options: { fetch?: Fetcher; env?: NodeJS.ProcessEnv } = {},
	) {
		const origin = relayOrigin(base);
		if (!origin)
			throw new PublishError(
				"bad_params",
				"the auth relay address must be https (http only on this machine)",
			);
		this.base = origin;
		this.#fetch = guardedFetch(
			options.fetch,
			options.env ?? process.env,
			30_000,
		);
	}

	/**
	 * A one-time ECDH P-256 key pair for one Instagram sign-in: the public key goes to the relay (raw point, base64url),
	 * the private key stays in this process and opens the token answer once.
	 */
	static async keyPair(): Promise<{
		publicKey: string;
		privateKey: CryptoKey;
	}> {
		const pair = (await crypto.subtle.generateKey(ECDH, true, [
			"deriveBits",
		])) as CryptoKeyPair;
		const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
		return {
			publicKey: Buffer.from(raw as ArrayBuffer).toString("base64url"),
			privateKey: pair.privateKey,
		};
	}

	/**
	 * Opens the token answer the relay encrypted to this sign-in's key (packages/auth-relay `sealTo`): ECDH with the
	 * relay's one-time key, HKDF-SHA256 (salt: that key), AES-256-GCM with `aad`. Anything else fails as `login_failed`.
	 */
	static async openTokens(
		privateKey: CryptoKey,
		sealed: string,
		aad: string,
	): Promise<Record<string, unknown>> {
		try {
			const bytes = new Uint8Array(Buffer.from(sealed, "base64url"));
			if (bytes.length < 65 + 12 + 16) throw new Error("short");
			const theirs = await crypto.subtle.importKey(
				"raw",
				bytes.slice(0, 65),
				ECDH,
				false,
				[],
			);
			const shared = await crypto.subtle.deriveBits(
				{ name: "ECDH", public: theirs },
				privateKey,
				256,
			);
			const key = await crypto.subtle.deriveKey(
				{
					name: "HKDF",
					hash: "SHA-256",
					salt: bytes.slice(0, 65),
					info: new TextEncoder().encode("fishcut-auth-relay|tokens|v1"),
				},
				await crypto.subtle.importKey("raw", shared, "HKDF", false, [
					"deriveKey",
				]),
				{ name: "AES-GCM", length: 256 },
				false,
				["decrypt"],
			);
			const plain = await crypto.subtle.decrypt(
				{
					name: "AES-GCM",
					iv: bytes.slice(65, 77),
					additionalData: new TextEncoder().encode(aad),
				},
				key,
				bytes.slice(77),
			);
			const v = JSON.parse(new TextDecoder().decode(plain));
			if (!v || typeof v !== "object") throw new Error("shape");
			return v as Record<string, unknown>;
		} catch {
			// a wrong key, a cut text and a wrong shape are one case to the person, and the text holds tokens
			throw new PublishError(
				"login_failed",
				"the auth relay's answer could not be opened by this sign-in; connect again",
			);
		}
	}

	/** The address the person's browser opens; the loopback port comes from the one-time server's redirect address. */
	authorizeUrl(
		platform: RelayPlatform,
		o: {
			loopback: string;
			state: string;
			/** TikTok: this sign-in's PKCE challenge (TikTok checks it). */
			challenge?: string;
			/** Instagram: this sign-in's one-time ECDH public key. */
			ecdh?: string;
			directPost?: boolean;
			mode?: "accounts" | "discovery";
			deviceKeyHash?: string;
		},
	): string {
		return withQuery(`${this.base}/v1/${platform}/authorize`, {
			port: new URL(o.loopback).port,
			state: o.state,
			...truthy({
				code_challenge: o.challenge,
				ecdh: o.ecdh,
				direct_post: o.directPost && "1",
				mode: o.mode,
				device_key_hash: o.deviceKeyHash,
			}),
		}).href;
	}

	/**
	 * One relay call. Answers `{ok, status, body}`; the relay's error code is in `body.error.code`. A relay that does not
	 * answer is `relay_unreachable`.
	 */
	async post(
		platform: RelayPlatform,
		action: "token" | "refresh" | "revoke",
		body: Record<string, string>,
	): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
		const r = await answered(
			() =>
				this.#fetch(`${this.base}/v1/${platform}/${action}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
					redirect: "error",
				}),
			(error) =>
				unanswered(
					"relay_unreachable",
					"sign-in through the Fishcut auth relay",
					RELAY,
					error,
					OWN_APP,
				),
		);
		const { body: b, unreadable } = await readAnswer(r);
		const word = relayErrorCode(b);
		const service = {
			name: RELAY,
			httpStatus: r.status,
			// the relay's codes are its own fixed words; anything else in their place is left out
			...(/^[a-z_]{1,40}$/.test(word) ? { reason: word } : {}),
		};
		const failed = (
			code: string,
			message: string,
			why: PublishFailure["why"],
			retry: PublishFailure["retry"] = "later",
		) => new PublishError(code, message, false, { why, retry, service });
		if (word === "paused")
			throw failed(
				"relay_unreachable",
				"Fishcut sign-in through the auth relay is paused for now; try again later, or connect with your own app client (publish app set)",
				"refused",
			);
		if (word === "blocked")
			throw failed(
				"login_failed",
				"Fishcut's built-in app client is not available for this account or device; connect with your own app client (publish app set)",
				"refused",
				"after_fix",
			);
		// the relay did its part: the service behind it gave it no answer (packages/auth-relay/src/transport.ts)
		if (word === "service_unreachable")
			throw failed(
				"relay_unreachable",
				`the Fishcut auth relay got no usable answer from the service (HTTP ${r.status}, ${word})${OWN_APP}`,
				"no_answer",
			);
		if (r.status === 429)
			throw failed(
				"rate_limited",
				"the Fishcut auth relay is busy; wait a minute and try again",
				"refused",
			);
		if (r.status >= 500)
			throw failed(
				"relay_unreachable",
				`the Fishcut auth relay failed (HTTP ${r.status}${service.reason ? `, ${service.reason}` : ""})${OWN_APP}`,
				"service_failed",
			);
		if (unreadable)
			throw failed(
				"relay_unreachable",
				`the Fishcut auth relay's answer could not be read (HTTP ${r.status})${OWN_APP}`,
				"unreadable",
			);
		return { ok: r.ok, status: r.status, body: b };
	}
}

/** The relay's error code of a refused call (never its words). */
export function relayErrorCode(body: Record<string, unknown>): string {
	const e = body.error as { code?: unknown } | undefined;
	return typeof e?.code === "string" ? e.code : "";
}

/** Relay refusals that mean this sign-in is spent (the person connects again), as opposed to a token the service ended. */
export const SIGN_IN_REFUSALS = new Set([
	"bad_state",
	"state_expired",
	"code_rejected",
	"bad_params",
]);
