// The Cloudflare API as the relay's operator scripts (usage.ts, waf.ts) use it: the account's key from the environment
// (CLOUDFLARE_EMAIL and CLOUDFLARE_API_KEY, the same two names wrangler reads, given only through `agents-env run`), the
// relay's zone (the registrable domain of oauth.json's authRelayUrl) and Cloudflare's refusals reduced to their status
// and error numbers. Nothing here prints a key, an email, an account id or a zone id.
import oauth from "../../../packages/core/publishing/oauth.json" with {
	type: "json",
};

export const API = "https://api.cloudflare.com/client/v4";
export const CREDENTIALS = ["CLOUDFLARE_EMAIL", "CLOUDFLARE_API_KEY"] as const;
export const MISSING = `${CREDENTIALS.join(" and ")} are missing (agents-env run ${CREDENTIALS.join(" ")} -- bun ...)`;

/** The relay's host and zone: auth.fishcut.aidenahn.com -> aidenahn.com. */
export const relayHost = (url = oauth.authRelayUrl) => new URL(url).hostname;
export const zoneName = (url = oauth.authRelayUrl) =>
	relayHost(url).split(".").slice(-2).join(".");

export interface Answer {
	status: number;
	ok: boolean;
	body: { result?: unknown; errors?: { code?: unknown }[]; data?: unknown };
}

/** Cloudflare's error numbers only (never its messages, which can echo what was sent). */
export function errorCodes(body: Answer["body"]): string {
	return (body.errors ?? [])
		.map((e) => String(e?.code ?? ""))
		.filter((c) => /^\d{1,6}$/.test(c))
		.join(",");
}

export function refusal(what: string, r: Answer): string {
	const codes = errorCodes(r.body);
	return `${what}: Cloudflare answered ${r.status}${codes ? ` (error ${codes})` : ""}`;
}

export class Cloudflare {
	readonly #headers: Record<string, string>;
	constructor(
		env: NodeJS.ProcessEnv,
		readonly f: typeof fetch = fetch,
	) {
		this.#headers = {
			"X-Auth-Email": env.CLOUDFLARE_EMAIL ?? "",
			"X-Auth-Key": env.CLOUDFLARE_API_KEY ?? "",
		};
	}

	static has(env: NodeJS.ProcessEnv): boolean {
		return CREDENTIALS.every((n) => (env[n] ?? "") !== "");
	}

	/** One call; the body as JSON when it is JSON, and the raw text. */
	async call(
		path: string,
		init: { method?: string; body?: string; type?: string } = {},
	): Promise<Answer & { text: string }> {
		const r = await this.f(`${API}${path}`, {
			method: init.method ?? "GET",
			headers: {
				...this.#headers,
				"Content-Type": init.type ?? "application/json",
			},
			...(init.body === undefined ? {} : { body: init.body }),
		});
		const text = await r.text();
		let body: Answer["body"] = {};
		try {
			const v = JSON.parse(text);
			if (v && typeof v === "object") body = v;
		} catch {}
		return { status: r.status, ok: r.ok, body, text };
	}

	/** The relay's zone and its account, or the reason there is none. */
	async zone(): Promise<{ id: string; account: string } | string> {
		const name = zoneName();
		const z = await this.call(`/zones?name=${encodeURIComponent(name)}`);
		if (!z.ok) return refusal("zone lookup", z);
		const found = (
			z.body.result as { id?: string; account?: { id?: string } }[] | undefined
		)?.[0];
		if (!found?.id || !found.account?.id) return `no zone ${name} for this key`;
		return { id: found.id, account: found.account.id };
	}
}
