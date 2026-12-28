// The deploy configuration of the auth relay (wrangler.toml) against the handler it deploys: the custom domain is the one
// address of oauth.json, the bindings' limits are the handler's fallback limits, and the usage dataset is bound. These
// read wrangler.toml, so they live with the app; the handler's own tests are packages/auth-relay/test/relay.test.ts.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AUTH_RELAY_URL, FALLBACK_LIMITS } from "@fishcut/auth-relay-handler";
import oauth from "../../../packages/core/publishing/oauth.json" with {
	type: "json",
};

describe("the deployed configuration", () => {
	const toml = async () =>
		Bun.TOML.parse(
			await Bun.file(join(import.meta.dir, "..", "wrangler.toml")).text(),
		) as {
			vars?: Record<string, string>;
			routes?: { pattern: string; custom_domain?: boolean }[];
			ratelimits?: {
				name: string;
				simple: { limit: number; period: number };
			}[];
			analytics_engine_datasets?: { binding: string; dataset: string }[];
		};

	test("the custom domain is the host of oauth.json's authRelayUrl, the one address; no PUBLIC_URL in the deploy", async () => {
		const t = await toml();
		expect(oauth.authRelayUrl).toMatch(/^https:\/\/[a-z0-9.-]+$/);
		expect(t.routes).toEqual([
			{ pattern: new URL(oauth.authRelayUrl).hostname, custom_domain: true },
		]);
		expect(t.vars?.PUBLIC_URL).toBeUndefined();
		expect(AUTH_RELAY_URL).toBe(oauth.authRelayUrl);
	});

	test("the limits of the bindings are the fallback limits, and the usage dataset is bound", async () => {
		const t = await toml();
		const limit = (name: string) =>
			t.ratelimits?.find((r) => r.name === name)?.simple;
		expect(limit("RATE_LIMITER")).toEqual({
			limit: FALLBACK_LIMITS.address,
			period: 60,
		});
		expect(limit("ACCOUNT_LIMITER")).toEqual({
			limit: FALLBACK_LIMITS.account,
			period: 60,
		});
		expect(t.analytics_engine_datasets).toEqual([
			{ binding: "USAGE", dataset: "fishcut_auth_relay" },
		]);
	});
});
