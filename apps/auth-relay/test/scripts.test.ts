// The operator scripts against a fake Cloudflare API (no real account): the usage summary (scripts/usage.ts) reads the
// zone's HTTP analytics for the relay's host and the relay's Analytics Engine dataset (when Cloudflare lets the key read
// it), flags spikes, refusals and heavy accounts, and prints no key, email or id; the per-address rule (scripts/waf.ts)
// names the relay's paths, changes nothing without --apply and never replaces a rule it did not make. Both send the
// account's key only as Cloudflare's X-Auth-Email / X-Auth-Key headers.
import { describe, expect, test } from "bun:test";
import { pseudonymOf, ROUTES } from "@fishcut/auth-relay-handler";
import oauth from "../../../packages/core/publishing/oauth.json" with {
	type: "json",
};
import { relayHost, zoneName } from "../scripts/cloudflare.ts";
import * as usage from "../scripts/usage.ts";
import * as waf from "../scripts/waf.ts";
import { redact } from "../scripts/wrangler.ts";

const EMAIL = "owner-CANARY@example.test";
const SECRET_KEY = "cf-global-key-CANARY-0004";
const KEY = { CLOUDFLARE_EMAIL: EMAIL, CLOUDFLARE_API_KEY: SECRET_KEY };
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ZONE_ID = "fedcba9876543210fedcba9876543210";
const NOW = Date.UTC(2026, 10, 14, 12);

interface Call {
	url: string;
	method: string;
	body: string;
	email: string;
	key: string;
	auth: string;
}

function cloudflare(answer: (c: Call) => Response) {
	const calls: Call[] = [];
	const f = (async (input: string | URL | Request, init?: RequestInit) => {
		const h = new Headers(init?.headers);
		const c = {
			url: String(input),
			method: init?.method ?? "GET",
			body: init?.body ? String(init.body) : "",
			email: h.get("X-Auth-Email") ?? "",
			key: h.get("X-Auth-Key") ?? "",
			auth: h.get("Authorization") ?? "",
		};
		calls.push(c);
		return answer(c);
	}) as typeof fetch;
	return { f, calls };
}

const ok = (result: unknown) =>
	Response.json({ success: true, result, errors: [] });

describe("usage summary", () => {
	const httpDays = [
		{ count: 6, dimensions: { date: "2026-11-08" } },
		{ count: 5, dimensions: { date: "2026-11-09" } },
		{ count: 7, dimensions: { date: "2026-11-10" } },
		{ count: 80, dimensions: { date: "2026-11-11" } },
	];
	const httpPaths = [
		{
			count: 90,
			dimensions: {
				clientRequestPath: "/v1/tiktok/refresh",
				edgeResponseStatus: 200,
			},
		},
		{
			count: 3,
			dimensions: {
				clientRequestPath: "/v1/tiktok/token",
				edgeResponseStatus: 403,
			},
		},
		{
			count: 5,
			dimensions: {
				clientRequestPath: "/v1/instagram/callback",
				edgeResponseStatus: 429,
			},
		},
	];
	const sql: Record<string, unknown[]> = {
		"blob1 AS route": [
			{ route: "refresh", platform: "tiktok", outcome: "ok", n: "40" },
			{ route: "token", platform: "tiktok", outcome: "blocked", n: 2 },
		],
		"blob4 AS pseudonym": [
			{ platform: "tiktok", pseudonym: "A".repeat(22), n: 61 },
		],
		"blob5 AS pseudonym": [{ pseudonym: "B".repeat(22), n: 3 }],
	};
	const api = (aeStatus = 200) =>
		cloudflare((c) => {
			if (c.url.includes("/zones?name="))
				return ok([{ id: ZONE_ID, account: { id: ACCOUNT } }]);
			if (c.url.endsWith("/graphql"))
				return Response.json({
					data: { viewer: { zones: [{ days: httpDays, paths: httpPaths }] } },
					errors: null,
				});
			if (c.url.endsWith("/analytics_engine/sql")) {
				if (aeStatus !== 200)
					return new Response("Authorization error", { status: aeStatus });
				const key = Object.keys(sql).find((k) => c.body.includes(k));
				return Response.json({ data: key ? sql[key] : [] });
			}
			return Response.json({}, { status: 404 });
		});

	test("asks the relay zone's analytics for the relay host and the dataset of wrangler.toml, with the account key", async () => {
		const { f, calls } = api();
		const r = await usage.main(["--days", "14"], KEY, f, NOW);
		expect(r.code).toBe(0);
		expect(
			calls.map((c) =>
				c.url.replace("https://api.cloudflare.com/client/v4", ""),
			),
		).toEqual([
			`/zones?name=${zoneName()}`,
			"/graphql",
			`/accounts/${ACCOUNT}/analytics_engine/sql`,
			`/accounts/${ACCOUNT}/analytics_engine/sql`,
			`/accounts/${ACCOUNT}/analytics_engine/sql`,
		]);
		for (const c of calls) {
			expect(c.email).toBe(EMAIL);
			expect(c.key).toBe(SECRET_KEY);
			expect(c.auth).toBe("");
		}
		const vars = JSON.parse(calls[1]?.body ?? "{}").variables;
		expect(vars).toEqual({
			zone: ZONE_ID,
			host: relayHost(),
			from: new Date(NOW - 14 * 86_400_000).toISOString(),
			to: new Date(NOW).toISOString(),
		});
		expect(relayHost()).toBe(new URL(oauth.authRelayUrl).hostname);
		for (const c of calls.slice(2)) {
			expect(c.body).toContain("FROM fishcut_auth_relay ");
			expect(c.body).toContain("INTERVAL '14' DAY");
		}
	});

	test("flags a spike day, refusals and a heavy account; prints pseudonyms but no key, email or id", async () => {
		const { f } = api();
		const r = await usage.main([], KEY, f, NOW);
		expect(r.out).toContain("last 7 days: 98 requests");
		expect(r.out).toContain("spike: 2026-11-11 had 80 requests");
		expect(r.out).toContain("403 blocked or refused: 3 answers");
		expect(r.out).toContain("429 rate limited: 5 answers");
		expect(r.out).toContain("blocked: 2 requests refused by the relay");
		expect(r.out).toContain(`heavy account: tiktok ${"A".repeat(22)} made 61`);
		expect(r.out).not.toContain("heavy device");
		for (const never of [SECRET_KEY, EMAIL, ACCOUNT, ZONE_ID])
			expect(r.out).not.toContain(never);
		const json = await usage.main(["--json"], KEY, f, NOW);
		expect(JSON.parse(json.out).alerts).toHaveLength(5);
		for (const never of [SECRET_KEY, EMAIL, ACCOUNT, ZONE_ID])
			expect(json.out).not.toContain(never);
	});

	test("when the key may not read Analytics Engine, the summary says so and still gives the zone's counts", async () => {
		const { f } = api(403);
		const r = await usage.main([], KEY, f, NOW);
		expect(r.code).toBe(0);
		expect(r.out).toContain(
			"relay counts: not read (Analytics Engine: Cloudflare answered 403)",
		);
		expect(r.out).toContain("/v1/tiktok/token  403  3");
	});

	test("a quiet week has no alerts", () => {
		const s = usage.summarize(
			7,
			{
				days: [
					{ count: 3, dimensions: { date: "a" } },
					{ count: 4, dimensions: { date: "b" } },
				],
				paths: [
					{
						count: 7,
						dimensions: {
							clientRequestPath: "/v1/tiktok/refresh",
							edgeResponseStatus: 200,
						},
					},
				],
			},
			{
				byResult: [
					{ route: "refresh", platform: "tiktok", outcome: "ok", n: 7 },
				],
				accounts: [{ platform: "tiktok", pseudonym: "t", n: 7 }],
				devices: [{ pseudonym: "d", n: 7 }],
			},
		);
		expect(s.alerts).toEqual([]);
	});

	test("a refusal from Cloudflare shows its status and numbers only; missing settings name no value", async () => {
		const { f } = cloudflare(() =>
			Response.json(
				{
					errors: [
						{ code: 9103, message: `bad key ${SECRET_KEY}` },
						// a code that is not a number (an echo) is dropped too
						{ code: SECRET_KEY },
					],
				},
				{ status: 403 },
			),
		);
		const r = await usage.main([], KEY, f, NOW);
		expect(r.code).toBe(1);
		expect(r.out).toBe("zone lookup: Cloudflare answered 403 (error 9103)");
		const none = await usage.main([], {}, f, NOW);
		expect(none.code).toBe(2);
		expect(none.out).toContain("CLOUDFLARE_EMAIL and CLOUDFLARE_API_KEY");
		expect((await usage.main(["--days", "31"], KEY, f, NOW)).code).toBe(2);
	});

	test("pseudonym gives the relay's pseudonym of a reported account, from FISHCUT_RELAY_STATE_KEY", async () => {
		const key = "state-key-of-at-least-32-characters-0";
		const r = await usage.main(["pseudonym", "tiktok", "open1"], {
			FISHCUT_RELAY_STATE_KEY: key,
		});
		expect(r).toEqual({
			code: 0,
			out: await pseudonymOf({ STATE_KEY: key }, "tiktok", "open1"),
		});
		const business = await usage.main(
			["pseudonym", "tiktok-business", "open1"],
			{ FISHCUT_RELAY_STATE_KEY: key },
		);
		expect(business).toEqual({
			code: 0,
			out: await pseudonymOf({ STATE_KEY: key }, "tiktok-business", "open1"),
		});
		expect(business.out).not.toBe(r.out);
		expect((await usage.main(["pseudonym", "tiktok", "open1"], {})).code).toBe(
			2,
		);
		expect(
			(
				await usage.main(["pseudonym", "youtube", "x"], {
					FISHCUT_RELAY_STATE_KEY: key,
				})
			).code,
		).toBe(2);
	});
});

describe("per-address rule", () => {
	const ZONE = "zone-id-1";
	const zone = (rules: unknown[] | null) =>
		cloudflare((c) => {
			if (c.url.includes("/zones?name="))
				return ok([{ id: ZONE, account: { id: ACCOUNT } }]);
			if (c.url.endsWith("/entrypoint") && c.method === "GET")
				return rules
					? ok({ id: "rs1", rules })
					: Response.json({ errors: [{ code: 10003 }] }, { status: 404 });
			return ok({});
		});
	const env = KEY;

	test("the rule names exactly the relay's paths, per address, 10 s, block", () => {
		expect(zoneName()).toBe(
			new URL(oauth.authRelayUrl).hostname.split(".").slice(-2).join("."),
		);
		const r = waf.rule();
		for (const [, p] of ROUTES) expect(r.expression).toContain(`"${p}"`);
		expect(r.expression).not.toContain("/health");
		expect(r.ratelimit).toEqual({
			characteristics: ["cf.colo.id", "ip.src"],
			period: 10,
			requests_per_period: waf.LIMIT,
			mitigation_timeout: 10,
		});
		expect(r.action).toBe("block");
	});

	test("without --apply nothing is written", async () => {
		const { f, calls } = zone(null);
		const r = await waf.main([], env, f);
		expect(r.code).toBe(0);
		expect(r.out).toContain("would create");
		expect(calls.every((c) => c.method === "GET")).toBe(true);
		expect(calls[0]?.url).toContain(`name=${zoneName()}`);
	});

	test("--apply creates the entrypoint, adds to an empty one, or updates its own rule", async () => {
		const fresh = zone(null);
		expect((await waf.main(["--apply"], env, fresh.f)).code).toBe(0);
		const put = fresh.calls.at(-1);
		expect(put?.method).toBe("PUT");
		expect(put?.url).toBe(
			`https://api.cloudflare.com/client/v4/zones/${ZONE}/rulesets/phases/http_ratelimit/entrypoint`,
		);
		expect(JSON.parse(put?.body ?? "{}")).toEqual({ rules: [waf.rule()] });
		const empty = zone([]);
		await waf.main(["--apply"], env, empty.f);
		expect(empty.calls.at(-1)?.method).toBe("POST");
		expect(empty.calls.at(-1)?.url).toContain(`/rulesets/rs1/rules`);
		const mine = zone([{ id: "r9", ref: waf.REF }]);
		await waf.main(["--apply"], env, mine.f);
		expect(mine.calls.at(-1)?.method).toBe("PATCH");
		expect(mine.calls.at(-1)?.url).toContain(`/rulesets/rs1/rules/r9`);
	});

	test("a rule it did not make is never replaced; it stops and says so", async () => {
		const { f, calls } = zone([
			{ id: "x", ref: "someone_else", description: "blog login" },
		]);
		const r = await waf.main(["--apply"], env, f);
		expect(r.code).toBe(3);
		expect(r.out).toContain("blog login");
		expect(calls.every((c) => c.method === "GET")).toBe(true);
	});

	test("a refusal shows status and codes only; no key anywhere; the key goes only in Cloudflare's headers", async () => {
		const { f, calls } = cloudflare(() =>
			Response.json(
				{ errors: [{ code: 9109, message: `key ${SECRET_KEY}` }] },
				{ status: 403 },
			),
		);
		const r = await waf.main(["--apply"], env, f);
		expect(r.code).toBe(1);
		expect(r.out).toBe("zone lookup: Cloudflare answered 403 (error 9109)");
		expect(calls[0]?.email).toBe(EMAIL);
		expect(calls[0]?.key).toBe(SECRET_KEY);
		expect(calls[0]?.url).not.toContain(SECRET_KEY);
		expect((await waf.main([], {}, f)).code).toBe(2);
	});
});

describe("wrangler wrapper", () => {
	test("wrangler's output loses the account id, zone id and email", () => {
		const out = redact(
			`logged in with the email ${EMAIL}\naccount ${ACCOUNT}\nzone ${ZONE_ID} ok`,
			[ACCOUNT, ZONE_ID, EMAIL, ""],
		);
		for (const never of [ACCOUNT, ZONE_ID, EMAIL])
			expect(out).not.toContain(never);
		expect(out).toContain("logged in with the email <hidden>");
	});
});
