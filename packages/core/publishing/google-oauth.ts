// Google's OAuth for a Desktop client (authorization code + PKCE, back to a one-time server on 127.0.0.1): the part
// YouTube (youtube.ts) and Google Drive (drive.ts) share. They differ in the scope they ask for and in the words an
// error uses (`label`); both go through the same app client (apps.ts) and keep their refresh token in the vault.
import { createHash } from "node:crypto";
import { defined } from "../kernel/index.ts";
import type { Endpoints, Fetcher } from "./endpoints.ts";
import { googleFacts, googleMeaning } from "./google-errors.ts";
import {
	answered,
	readAnswer,
	refusal,
	statusError,
	unanswered,
	withQuery,
} from "./http.ts";
import { PublishError } from "./types.ts";

export interface GoogleApp {
	readonly clientId: string;
	readonly clientSecret?: string;
}

/** The OAuth endpoints this client needs (YouTube's and Drive's `Endpoints` both have them). */
export type OAuthEndpoints = Pick<Endpoints, "authorize" | "token" | "revoke">;

/** The scopes an answer names; undefined when it does not say. */
const scopesOf = (json: Record<string, unknown>) =>
	typeof json.scope === "string"
		? json.scope.split(/\s+/).filter(Boolean)
		: undefined;

export class GoogleOAuth {
	constructor(
		readonly app: GoogleApp,
		readonly ep: OAuthEndpoints,
		readonly fetcher: Fetcher,
		readonly now: () => number,
		/** What an error calls this sign-in ("YouTube", "Google Drive"). */
		readonly label: string,
		readonly scope: string,
	) {}

	/** PKCE pair for one sign-in. */
	static pkce(
		random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(32)),
	) {
		const verifier = Buffer.from(random()).toString("base64url");
		return {
			verifier,
			challenge: createHash("sha256").update(verifier).digest("base64url"),
		};
	}

	authorizeUrl(options: {
		redirectUri: string;
		state: string;
		challenge: string;
		/** Asked instead of this sign-in's usual scopes (YouTube's revenue permission, #1771). */
		scope?: string;
	}): string {
		return withQuery(this.ep.authorize, {
			client_id: this.app.clientId,
			redirect_uri: options.redirectUri,
			response_type: "code",
			scope: options.scope ?? this.scope,
			state: options.state,
			code_challenge: options.challenge,
			code_challenge_method: "S256",
			access_type: "offline",
			prompt: "consent",
		}).toString();
	}

	#send(url: string, init: RequestInit, doing: string): Promise<Response> {
		return answered(
			() => this.fetcher(url, init),
			(error) => unanswered("network", doing, this.label, error),
		);
	}

	async #token(
		params: Record<string, string>,
		doing: string,
	): Promise<Record<string, unknown>> {
		const body = new URLSearchParams({
			client_id: this.app.clientId,
			...params,
		});
		if (this.app.clientSecret) body.set("client_secret", this.app.clientSecret);
		const init = { method: "POST", body };
		const response = await this.#send(this.ep.token, init, doing);
		const { body: json, unreadable } = await readAnswer(response);
		const facts = googleFacts(this.label, response, json, this.ep.token, init);
		if (!response.ok) {
			const meaning = googleMeaning(facts.reason);
			if (facts.reason === "invalid_grant")
				throw refusal(
					"token_rejected",
					doing,
					facts,
					meaning,
					"; connect the channel again",
				);
			if (meaning && response.status < 500 && response.status !== 429)
				throw refusal("bad_request", doing, facts, meaning);
			throw statusError(response.status, doing, facts);
		}
		if (unreadable)
			throw new PublishError(
				"bad_answer",
				`${doing}: the service's answer could not be read (HTTP ${response.status})`,
				false,
				{ service: facts },
			);
		return json;
	}

	/** The code's answer: the refresh token, an access token and the scopes the person granted (Google's `scope`). */
	async exchangeCode(options: {
		code: string;
		verifier: string;
		redirectUri: string;
	}) {
		const json = await this.#token(
			{
				code: options.code,
				code_verifier: options.verifier,
				redirect_uri: options.redirectUri,
				grant_type: "authorization_code",
			},
			`${this.label} sign-in`,
		);
		if (
			typeof json.refresh_token !== "string" ||
			typeof json.access_token !== "string"
		)
			throw new PublishError(
				"bad_answer",
				`${this.label} sign-in: the answer had no refresh token (was offline access granted?)`,
			);
		return {
			refreshToken: json.refresh_token,
			accessToken: json.access_token,
			scopes: scopesOf(json),
		};
	}

	/**
	 * A new access token. `scopes` are the ones the refresh answer says the connection holds (Google's `scope`, a
	 * space-separated list); undefined when the answer does not say (a caller must not read that as a refusal).
	 */
	async refreshAccess(refreshToken: string): Promise<{
		accessToken: string;
		expiresAt: number;
		scopes?: string[];
	}> {
		const json = await this.#token(
			{ refresh_token: refreshToken, grant_type: "refresh_token" },
			`${this.label} token refresh`,
		);
		if (typeof json.access_token !== "string")
			throw new PublishError(
				"bad_answer",
				`${this.label} token refresh: the answer had no access token`,
			);
		const seconds = Number(json.expires_in);
		return {
			accessToken: json.access_token,
			expiresAt:
				this.now() + (Number.isFinite(seconds) ? seconds : 3000) * 1000,
			...defined({ scopes: scopesOf(json) }),
		};
	}

	/**
	 * Ends the authorization. A failure throws with its cause: the caller says it and still deletes the token here, so the
	 * person is never kept connected.
	 */
	async revoke(token: string): Promise<true> {
		const doing = `${this.label} revocation`;
		const init = { method: "POST", body: new URLSearchParams({ token }) };
		const r = await this.#send(this.ep.revoke, init, doing);
		if (r.ok) return true;
		const { body } = await readAnswer(r);
		const facts = googleFacts(this.label, r, body, this.ep.revoke, init);
		throw refusal("refused", doing, facts, googleMeaning(facts.reason));
	}
}
