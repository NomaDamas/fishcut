// TikTok API for Business v1.3 uses two different authorization grants. All
// addresses, scopes and callback URLs come from the relay's configuration.
// The desktop Login Kit app and its token endpoint are separate.
import oauth from "../../core/publishing/oauth.json" with { type: "json" };
import { call, type Deps, RelayError, withParams } from "./transport.ts";

export type BusinessMode = "accounts" | "discovery";
export type BusinessGrant =
	| {
			mode: "accounts";
			open_id: string;
			access_token: string;
			refresh_token: string;
			expires_in: number;
			refresh_token_expires_in: number;
			scope: string;
	  }
	| {
			mode: "discovery";
			access_token: string;
			advertiser_ids: string[];
	  };

const ID = /^[1-9]\d{0,19}$/;
export const BUSINESS_OPEN_ID = /^[A-Za-z0-9_.-]{1,256}$/;
const API = "https://business-api.tiktok.com/open_api/v1.3/";
const PATHS = {
	accounts: {
		exchange: "tt_user/oauth2/token/",
		refresh: "tt_user/oauth2/refresh_token/",
		revoke: "tt_user/oauth2/revoke/",
	},
	discovery: {
		exchange: "oauth2/access_token/",
		revoke: "oauth2/revoke_token/",
	},
} as const;
type Operation = "exchange" | "refresh" | "revoke";

function badAnswer(): never {
	throw new RelayError(
		502,
		"bad_answer",
		"TikTok Business returned an invalid grant",
	);
}

function scopeMissing(): never {
	throw new RelayError(
		403,
		"scope_missing",
		"TikTok Business did not grant the required access",
	);
}

function ttl(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
		badAnswer();
	return value;
}

export class BusinessClient {
	readonly #id: string;
	readonly #secret: string;
	readonly #deps: Deps;
	readonly #redirect: string;

	constructor(
		deps: Deps,
		id: string | undefined,
		secret: string | undefined,
		redirectUri: string,
	) {
		if (!id || !ID.test(id) || !secret || !/^[\x21-\x7e]+$/.test(secret)) {
			throw new RelayError(
				503,
				"not_configured",
				"TikTok Business is not configured",
			);
		}
		this.#deps = deps;
		this.#id = id;
		this.#secret = secret;
		this.#redirect = redirectUri;
	}

	authorize(mode: BusinessMode, state: string): URL {
		const back = { state, redirect_uri: this.#redirect };
		return mode === "accounts"
			? withParams("https://www.tiktok.com/v2/auth/authorize", {
					client_key: this.#id,
					scope: oauth.tiktokBusinessScopes.join(","),
					response_type: "code",
					...back,
				})
			: withParams("https://business-api.tiktok.com/portal/auth", {
					app_id: this.#id,
					...back,
				});
	}

	async exchange(mode: BusinessMode, code: string): Promise<BusinessGrant> {
		const data = await this.#post(mode, "exchange", {
			auth_code: code,
			...(mode === "accounts"
				? { grant_type: "authorization_code", redirect_uri: this.#redirect }
				: {}),
		});
		if (mode === "accounts") return this.#account(data);
		const ids = data.advertiser_ids;
		if (
			!Array.isArray(ids) ||
			ids.length > 100 ||
			!ids.every((id) => typeof id === "string" && ID.test(id))
		)
			badAnswer();
		if (!ids.length)
			throw new RelayError(
				403,
				"no_advertiser",
				"No authorized TikTok advertiser was returned",
			);
		return {
			mode,
			access_token: this.#token(data.access_token),
			advertiser_ids: [...new Set<string>(ids)],
		};
	}

	async refresh(openId: string, refreshToken: string): Promise<BusinessGrant> {
		const data = await this.#post("accounts", "refresh", {
			grant_type: "refresh_token",
			refresh_token: refreshToken,
		});
		if (data.open_id !== openId)
			throw new RelayError(
				403,
				"bad_binding",
				"The refreshed grant belongs to a different account",
			);
		return this.#account(data);
	}

	async revoke(mode: BusinessMode, token: string): Promise<void> {
		await this.#post(mode, "revoke", { access_token: token });
	}

	#token(value: unknown): string {
		if (
			typeof value !== "string" ||
			!/^[\x21-\x7e]{1,4096}$/.test(value) ||
			value === this.#secret
		)
			badAnswer();
		return value;
	}

	#account(data: Record<string, unknown>): BusinessGrant {
		const { open_id, scope } = data;
		if (
			typeof open_id !== "string" ||
			!BUSINESS_OPEN_ID.test(open_id) ||
			open_id === this.#secret
		)
			badAnswer();
		if (typeof scope !== "string") scopeMissing();
		const granted = new Set(scope.split(",").map((s) => s.trim()));
		if (!oauth.tiktokBusinessScopes.every((s) => granted.has(s)))
			scopeMissing();
		const access = this.#token(data.access_token);
		const refresh = this.#token(data.refresh_token);
		if (access === refresh) badAnswer();
		return {
			mode: "accounts",
			open_id,
			access_token: access,
			refresh_token: refresh,
			expires_in: ttl(data.expires_in),
			refresh_token_expires_in: ttl(data.refresh_token_expires_in),
			scope: oauth.tiktokBusinessScopes.join(","),
		};
	}

	async #post(
		mode: BusinessMode,
		operation: Operation,
		params: Record<string, string>,
	): Promise<Record<string, unknown>> {
		const path =
			operation === "refresh" ? PATHS.accounts.refresh : PATHS[mode][operation];
		const credentials =
			mode === "accounts"
				? { client_id: this.#id, client_secret: this.#secret }
				: { app_id: this.#id, secret: this.#secret };
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		if (mode === "discovery" && operation === "revoke")
			headers["Access-Token"] = params.access_token as string;
		const r = await call(this.#deps, API + path, {
			method: "POST",
			headers,
			body: JSON.stringify({ ...credentials, ...params }),
			signal: AbortSignal.timeout(20_000),
		});
		const { code, data } = r.body;
		if (r.status === 429 || code === 40100)
			throw new RelayError(
				429,
				"rate_limited",
				"TikTok Business rate limited the request",
			);
		if (r.status === 408 || r.status >= 500)
			throw new RelayError(
				502,
				"service_unreachable",
				"TikTok Business did not answer",
			);
		// A rejected request alone does not tell us whether an account exists.
		if (code === 40001 && operation === "exchange")
			throw new RelayError(
				400,
				"business_request_rejected",
				"TikTok Business rejected the token request",
			);
		if (!r.ok || code !== 0) {
			if (r.ok && typeof code !== "number") badAnswer();
			throw new RelayError(
				400,
				operation === "exchange" ? "code_rejected" : "token_rejected",
				"TikTok Business refused the request",
			);
		}
		if (operation === "revoke") return {};
		if (!data || typeof data !== "object" || Array.isArray(data)) badAnswer();
		return data as Record<string, unknown>;
	}
}
