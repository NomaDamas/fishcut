// The Cloudflare-side per-address limit of the auth relay (#1128, README "남용 대응"): the one rate limiting rule the
// Free plan gives a zone, on the relay's paths. It blocks an address that sends more than LIMIT requests in 10 seconds
// for 10 seconds, before the Worker runs (so a flood spends neither the Worker's daily requests nor its limiter).
// The Free plan's rule matches the path only (no host), so the expression names the relay's exact paths
// (packages/auth-relay/src/relay.ts `ROUTES`); other sites of the zone are not touched unless they serve these same paths.
//   agents-env run CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/waf.ts            # what it would do
//   agents-env run CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/waf.ts --apply    # do it
// It touches only the relay zone's rate limiting rules, and never replaces a rule it did not make: when the zone
// already has another rate limiting rule it stops and says so.
import { ROUTES } from "@fishcut/auth-relay-handler";
import { Cloudflare, MISSING, refusal, zoneName } from "./cloudflare.ts";

const PHASE = "http_ratelimit";
/** Requests per 10 seconds from one address (a sign-in is 2-3 requests, a refresh 1). */
export const LIMIT = 10;
export const REF = "fishcut_auth_relay";

export function rule() {
	const paths = [...new Set(ROUTES.map(([, p]) => `"${p}"`))].join(" ");
	return {
		ref: REF,
		description: `Fishcut auth relay: ${LIMIT} requests per 10 s per address (apps/auth-relay/scripts/waf.ts)`,
		expression: `(http.request.uri.path in {${paths}})`,
		action: "block",
		enabled: true,
		ratelimit: {
			characteristics: ["cf.colo.id", "ip.src"],
			period: 10,
			requests_per_period: LIMIT,
			mitigation_timeout: 10,
		},
	};
}

interface CfRule {
	id?: string;
	ref?: string;
	description?: string;
}

export async function main(
	argv: string[],
	env: NodeJS.ProcessEnv,
	f: typeof fetch = fetch,
): Promise<{ code: number; out: string }> {
	const apply = argv.includes("--apply");
	if (!Cloudflare.has(env)) return { code: 2, out: MISSING };
	const cf = new Cloudflare(env, f);
	const call = (path: string, init: { method?: string; body?: string } = {}) =>
		cf.call(path, init);
	const failed = (what: string, r: Awaited<ReturnType<typeof call>>) => ({
		code: 1,
		out: refusal(what, r),
	});
	const zone = zoneName();
	const found = await cf.zone();
	if (typeof found === "string") return { code: 1, out: found };
	const zoneId = found.id;
	const e = await call(`/zones/${zoneId}/rulesets/phases/${PHASE}/entrypoint`);
	if (!e.ok && e.status !== 404) return failed("rate limiting rules", e);
	const set = e.ok
		? (e.body.result as { id?: string; rules?: CfRule[] } | undefined)
		: undefined;
	const rules = set?.rules ?? [];
	const others = rules.filter((x) => x.ref !== REF);
	if (others.length)
		return {
			code: 3,
			out: `${zone} already has a rate limiting rule (${others.map((x) => x.description ?? x.id).join("; ")}); the Free plan allows one. Nothing changed.`,
		};
	const ours = rules.find((x) => x.ref === REF);
	const want = rule();
	const plan = !set
		? `create the ${PHASE} entrypoint of ${zone} with the rule`
		: ours
			? `update the rule ${REF} in ${zone}`
			: `add the rule ${REF} to ${zone}`;
	if (!apply)
		return {
			code: 0,
			out: `would ${plan} (run with --apply):\n${JSON.stringify(want, null, 2)}`,
		};
	const w = !set
		? await call(`/zones/${zoneId}/rulesets/phases/${PHASE}/entrypoint`, {
				method: "PUT",
				body: JSON.stringify({ rules: [want] }),
			})
		: ours
			? await call(`/zones/${zoneId}/rulesets/${set.id}/rules/${ours.id}`, {
					method: "PATCH",
					body: JSON.stringify(want),
				})
			: await call(`/zones/${zoneId}/rulesets/${set.id}/rules`, {
					method: "POST",
					body: JSON.stringify(want),
				});
	if (!w.ok) return failed(plan, w);
	return { code: 0, out: `done: ${plan}` };
}

if (import.meta.main) {
	const r = await main(process.argv.slice(2), process.env);
	console.log(r.out);
	process.exit(r.code);
}
