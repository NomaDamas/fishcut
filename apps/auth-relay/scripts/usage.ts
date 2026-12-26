// The auth relay's usage summary (#1128, README "남용 대응"의 주간 사용량 요약), for the orchestrator to run once a week:
//   agents-env run CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/usage.ts [--days 7] [--json]
// Two sources, both read-only:
//   1. the zone's HTTP request analytics (GraphQL `httpRequestsAdaptiveGroups`, on the Free plan up to 30 days back) for
//      the relay's host: requests per day, and per path and answer status (403 blocked or refused, 429 limited, 503
//      paused). Paths only, never a query string;
//   2. the relay's own counts in Workers Analytics Engine (wrangler.toml `USAGE`): per route, platform and result, and
//      the accounts and devices with the most requests as pseudonyms (glossary 가명 ID). When Cloudflare does not let
//      this key read them (the SQL API may want an API token), the summary says so and goes on with 1.
// It prints no key, email, account id or zone id; Cloudflare's refusals are reduced to their status and error numbers.
// The pseudonym of an account someone reports (to put in BLOCKLIST), with the relay's STATE_KEY from the maintainer's
// local .env (FISHCUT_RELAY_STATE_KEY), run from the main checkout's root where that .env is:
//   agents-env --local run FISHCUT_RELAY_STATE_KEY -- bun <worktree>/apps/auth-relay/scripts/usage.ts pseudonym <instagram|tiktok|tiktok-business> <id>
import { join } from "node:path";
import { pseudonymOf } from "@fishcut/auth-relay-handler";
import { Cloudflare, MISSING, refusal, relayHost } from "./cloudflare.ts";

const DIR = join(import.meta.dir, "..");
/** A day with more requests than this many times the median of the other days, and at least SPIKE_MIN, is a spike. */
export const SPIKE_FACTOR = 3;
export const SPIKE_MIN = 50;
/** One account or device with more requests than this in the window: worth a look (a person needs a few a week). */
export const HEAVY = 50;
/** Answers that mean the relay or Cloudflare refused: blocked or refused binding, limited, paused. */
export const REFUSED_STATUS: Record<number, string> = {
	403: "403 blocked or refused",
	429: "429 rate limited",
	503: "503 paused or not set up",
};

/** The dataset the relay writes, read from wrangler.toml (its one source). */
export async function datasetName(): Promise<string> {
	const toml = Bun.TOML.parse(
		await Bun.file(join(DIR, "wrangler.toml")).text(),
	) as { analytics_engine_datasets?: { binding: string; dataset: string }[] };
	const d = toml.analytics_engine_datasets?.find((x) => x.binding === "USAGE");
	if (!d || !/^[a-z0-9_]+$/.test(d.dataset))
		throw new Error("wrangler.toml has no USAGE dataset");
	return d.dataset;
}

/** The zone analytics query: per day, and per path and status, of the relay's host only. */
export const HTTP_QUERY = `query ($zone: string!, $host: string!, $from: Time!, $to: Time!) {
  viewer {
    zones(filter: { zoneTag: $zone }) {
      days: httpRequestsAdaptiveGroups(limit: 100, filter: { clientRequestHTTPHost: $host, datetime_geq: $from, datetime_lt: $to }, orderBy: [date_ASC]) {
        count
        dimensions { date }
      }
      paths: httpRequestsAdaptiveGroups(limit: 100, filter: { clientRequestHTTPHost: $host, datetime_geq: $from, datetime_lt: $to }, orderBy: [count_DESC]) {
        count
        dimensions { clientRequestPath edgeResponseStatus }
      }
    }
  }
}`;

/** The Analytics Engine queries (`_sample_interval` undoes sampling). */
export function detailQueries(dataset: string, days: number) {
	const from = `FROM ${dataset} WHERE timestamp > NOW() - INTERVAL '${days}' DAY`;
	const n = "SUM(_sample_interval) AS n";
	return {
		byResult: `SELECT blob1 AS route, blob2 AS platform, blob3 AS outcome, ${n} ${from} GROUP BY route, platform, outcome ORDER BY n DESC FORMAT JSON`,
		accounts: `SELECT blob2 AS platform, blob4 AS pseudonym, ${n} ${from} AND blob4 != '' GROUP BY platform, pseudonym ORDER BY n DESC LIMIT 10 FORMAT JSON`,
		devices: `SELECT blob5 AS pseudonym, ${n} ${from} AND blob5 != '' GROUP BY pseudonym ORDER BY n DESC LIMIT 10 FORMAT JSON`,
	};
}

type Row = Record<string, unknown>;
export interface Detail {
	byResult: { route: string; platform: string; outcome: string; n: number }[];
	accounts: { platform: string; pseudonym: string; n: number }[];
	devices: { pseudonym: string; n: number }[];
}
export interface Summary {
	days: number;
	host: string;
	total: number;
	byDay: { day: string; n: number }[];
	byPath: { path: string; status: number; n: number }[];
	/** The relay's own counts, or why they could not be read. */
	detail: Detail | { unavailable: string };
	alerts: string[];
}

const num = (v: unknown) => Number(v) || 0;
const str = (v: unknown) => String(v ?? "");

/** The rows, and what is worth a person's look: a spike day, refusals, a heavy account or device. */
export function summarize(
	days: number,
	http: { days: Row[]; paths: Row[] },
	detail: { byResult: Row[]; accounts: Row[]; devices: Row[] } | string,
	host = relayHost(),
): Summary {
	const dim = (r: Row) => (r.dimensions ?? {}) as Row;
	const byDay = http.days.map((r) => ({
		day: str(dim(r).date),
		n: num(r.count),
	}));
	const byPath = http.paths.map((r) => ({
		path: str(dim(r).clientRequestPath),
		status: num(dim(r).edgeResponseStatus),
		n: num(r.count),
	}));
	const alerts: string[] = [];
	for (const d of byDay) {
		const others = byDay
			.filter((x) => x !== d)
			.map((x) => x.n)
			.sort((a, b) => a - b);
		const median = others.length ? (others[others.length >> 1] ?? 0) : 0;
		if (d.n >= SPIKE_MIN && d.n > SPIKE_FACTOR * Math.max(median, 1))
			alerts.push(
				`spike: ${d.day} had ${d.n} requests (median of the other days ${median})`,
			);
	}
	for (const [status, label] of Object.entries(REFUSED_STATUS)) {
		const n = byPath
			.filter((r) => r.status === Number(status))
			.reduce((a, r) => a + r.n, 0);
		if (n > 0) alerts.push(`${label}: ${n} answers`);
	}
	let d: Summary["detail"];
	if (typeof detail === "string") d = { unavailable: detail };
	else {
		d = {
			byResult: detail.byResult.map((r) => ({
				route: str(r.route),
				platform: str(r.platform),
				outcome: str(r.outcome),
				n: num(r.n),
			})),
			accounts: detail.accounts.map((r) => ({
				platform: str(r.platform),
				pseudonym: str(r.pseudonym),
				n: num(r.n),
			})),
			devices: detail.devices.map((r) => ({
				pseudonym: str(r.pseudonym),
				n: num(r.n),
			})),
		};
		for (const code of ["blocked", "rate_limited", "paused"]) {
			const n = d.byResult
				.filter((r) => r.outcome === code)
				.reduce((a, r) => a + r.n, 0);
			if (n > 0) alerts.push(`${code}: ${n} requests refused by the relay`);
		}
		for (const a of d.accounts)
			if (a.n > HEAVY)
				alerts.push(
					`heavy account: ${a.platform} ${a.pseudonym} made ${a.n} requests`,
				);
		for (const x of d.devices)
			if (x.n > HEAVY)
				alerts.push(`heavy device: ${x.pseudonym} made ${x.n} requests`);
	}
	return {
		days,
		host,
		total: byDay.reduce((a, r) => a + r.n, 0),
		byDay,
		byPath,
		detail: d,
		alerts,
	};
}

export function render(s: Summary): string {
	const out = [
		`Fishcut auth relay (${s.host}), last ${s.days} days: ${s.total} requests`,
		"",
		s.alerts.length
			? `ALERT\n${s.alerts.map((a) => `- ${a}`).join("\n")}`
			: "no alerts",
		"",
		"by day:",
		...s.byDay.map((d) => `  ${d.day}  ${d.n}`),
		"",
		"by path and status:",
		...s.byPath.map((r) => `  ${r.path}  ${r.status}  ${r.n}`),
		"",
	];
	if ("unavailable" in s.detail)
		out.push(`relay counts: not read (${s.detail.unavailable})`);
	else
		out.push(
			"relay counts by route and result:",
			...s.detail.byResult.map(
				(r) => `  ${r.platform}/${r.route}  ${r.outcome}  ${r.n}`,
			),
			"",
			"top accounts (pseudonyms; BLOCKLIST takes them as they are):",
			...s.detail.accounts.map(
				(a) => `  ${a.platform}  ${a.pseudonym}  ${a.n}`,
			),
			"",
			"top devices (pseudonyms):",
			...s.detail.devices.map((x) => `  ${x.pseudonym}  ${x.n}`),
		);
	return out.join("\n");
}

export async function main(
	argv: string[],
	env: NodeJS.ProcessEnv,
	f: typeof fetch = fetch,
	now = Date.now(),
): Promise<{ code: number; out: string }> {
	if (argv[0] === "pseudonym") {
		const [, kind, id] = argv;
		if (
			(kind !== "instagram" &&
				kind !== "tiktok" &&
				kind !== "tiktok-business") ||
			!id
		)
			return {
				code: 2,
				out: "usage: usage.ts pseudonym <instagram|tiktok|tiktok-business> <id>",
			};
		const key = env.FISHCUT_RELAY_STATE_KEY ?? "";
		if (key.length < 32)
			return {
				code: 2,
				out: "FISHCUT_RELAY_STATE_KEY is missing (from the .env folder: agents-env --local run FISHCUT_RELAY_STATE_KEY -- ...)",
			};
		return { code: 0, out: await pseudonymOf({ STATE_KEY: key }, kind, id) };
	}
	const i = argv.indexOf("--days");
	const days = i >= 0 ? Number(argv[i + 1]) : 7;
	if (!Number.isInteger(days) || days < 1 || days > 30)
		return {
			code: 2,
			out: "--days takes 1-30 (the Free plan's zone analytics reach 30 days)",
		};
	if (!Cloudflare.has(env)) return { code: 2, out: MISSING };
	const cf = new Cloudflare(env, f);
	const zone = await cf.zone();
	if (typeof zone === "string") return { code: 1, out: zone };
	const g = await cf.call("/graphql", {
		method: "POST",
		body: JSON.stringify({
			query: HTTP_QUERY,
			variables: {
				zone: zone.id,
				host: relayHost(),
				from: new Date(now - days * 86_400_000).toISOString(),
				to: new Date(now).toISOString(),
			},
		}),
	});
	const gErrors = (g.body as { errors?: unknown[] | null }).errors;
	const zoneData = (
		g.body.data as { viewer?: { zones?: { days?: Row[]; paths?: Row[] }[] } }
	)?.viewer?.zones?.[0];
	if (!g.ok || (Array.isArray(gErrors) && gErrors.length) || !zoneData)
		return {
			code: 1,
			out: g.ok
				? "zone analytics: Cloudflare answered with errors"
				: refusal("zone analytics", g),
		};
	const http = { days: zoneData.days ?? [], paths: zoneData.paths ?? [] };
	// the relay's own counts: Analytics Engine SQL takes the query as the body
	const q = detailQueries(await datasetName(), days);
	let detail: Parameters<typeof summarize>[2] = "";
	const rows: Record<string, Row[]> = {};
	for (const [name, sql] of Object.entries(q)) {
		const r = await cf.call(`/accounts/${zone.account}/analytics_engine/sql`, {
			method: "POST",
			body: sql,
			type: "text/plain",
		});
		if (!r.ok) {
			detail = refusal("Analytics Engine", r);
			break;
		}
		const v = r.body.data;
		rows[name] = Array.isArray(v) ? (v as Row[]) : [];
	}
	if (detail === "")
		detail = {
			byResult: rows.byResult ?? [],
			accounts: rows.accounts ?? [],
			devices: rows.devices ?? [],
		};
	const s = summarize(days, http, detail);
	return {
		code: 0,
		out: argv.includes("--json") ? JSON.stringify(s, null, 2) : render(s),
	};
}

if (import.meta.main) {
	const r = await main(process.argv.slice(2), process.env);
	console.log(r.out);
	process.exit(r.code);
}
