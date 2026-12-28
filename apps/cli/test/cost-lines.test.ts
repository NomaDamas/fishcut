// What the CLI prints under a paid job's rejection (#1888): the estimate, its price sources, the limit.
import { expect, test } from "bun:test";
import { costLines } from "../src/cli.ts";

test("a known estimate lists each model's amount with the price's source and day, then the limit", () => {
	expect(
		costLines({
			estimate: {
				usd: 0.016,
				parts: [
					{
						model: "elevenlabs-multilingual-v2",
						usd: 0.016,
						unit: "character",
						quantity: 200,
						source_url: "https://elevenlabs.io/pricing/api",
						checked_on: "2026-11-30",
					},
				],
			},
			max_cost_usd: 0.01,
		}),
	).toEqual([
		"  estimated cost: about $0.016",
		"    elevenlabs-multilingual-v2: 200 character, $0.016 (price from https://elevenlabs.io/pricing/api, checked 2026-11-30)",
		"  limit (max_cost_usd): $0.01",
	]);
});

test("an unknown estimate says why; details without an estimate print nothing", () => {
	expect(
		costLines({
			estimate: { unknown: "stale", model: "m", checked_on: "2026-01-01" },
		}),
	).toEqual(["  estimated cost: unknown (stale, m, price checked 2026-01-01)"]);
	expect(
		costLines({
			estimate: { unknown: "no_price", model: "m" },
			max_cost_usd: 1,
		}),
	).toEqual([
		"  estimated cost: unknown (no_price, m)",
		"  limit (max_cost_usd): $1",
	]);
	for (const none of [
		undefined,
		null,
		[],
		[{ path: "x" }],
		{},
		{ max_cost_usd: 1 },
	])
		expect(costLines(none)).toEqual([]);
});
