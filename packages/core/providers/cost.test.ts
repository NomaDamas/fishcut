// 예상 금액 (#1888): price math, the stale rule, unknown, option prices, catalog validation, and the shipped prices.
import { describe, expect, test } from "bun:test";
import { ModelCatalog, type ModelEntry } from "./catalog.ts";
import {
	callCounts,
	estimate,
	estimateCall,
	estimateJob,
	type ModelPrice,
	PRICE_STALE_DAYS,
	priceProblem,
} from "./cost.ts";
import { remoteModel } from "./remote/discovery.ts";
import { NAMES_DICTIONARY } from "./test/reading-names.ts";

const NOW = new Date("2026-11-30T12:00:00Z");
const price = (extra: Partial<ModelPrice> = {}): ModelPrice => ({
	unit: "character",
	per: 1000,
	usd: 0.08,
	source_url: "https://example.com/pricing",
	checked_on: "2026-11-30",
	...extra,
});
const model = (
	p?: ModelPrice,
	params: ModelEntry["params"] = {},
	id = "m",
): ModelEntry => ({
	id,
	capability: "text_to_speech",
	served_by: "x",
	label: id,
	languages: ["en"],
	default_for: [],
	params,
	...(p ? { price: p } : {}),
});

describe("estimate", () => {
	test("is the price per `per` units times the quantity, with where the price came from", () => {
		expect(estimate(model(price()), 2500, NOW)).toEqual({
			usd: 0.2,
			unit: "character",
			quantity: 2500,
			source_url: "https://example.com/pricing",
			checked_on: "2026-11-30",
		});
		// `per` defaults to 1
		expect(
			estimate(
				model(price({ unit: "image", per: undefined, usd: 0.04 })),
				3,
				NOW,
			),
		).toMatchObject({ usd: 0.12, unit: "image" });
		// no float noise: 0.1 + 0.2 style sums round to a millionth of a dollar
		expect(estimate(model(price({ per: 1, usd: 0.1 })), 3, NOW)).toMatchObject({
			usd: 0.3,
		});
		expect(estimate(model(price()), 0, NOW)).toMatchObject({ usd: 0 });
	});

	test("is unknown without a price", () => {
		expect(estimate(model(), 10, NOW)).toEqual({ unknown: "no_price" });
	});

	test("is unknown when the price was checked more than the stale limit ago, and fine on the limit's day", () => {
		expect(PRICE_STALE_DAYS).toBe(90);
		// 2026-11-30 minus 90 days is 2026-09-01
		expect(
			estimate(model(price({ checked_on: "2026-09-01" })), 1000, NOW),
		).toMatchObject({ usd: 0.08 });
		expect(
			estimate(model(price({ checked_on: "2026-08-31" })), 1000, NOW),
		).toEqual({ unknown: "stale", checked_on: "2026-08-31" });
	});

	test("is unknown when the job cannot know the quantity", () => {
		expect(estimate(model(price()), undefined, NOW)).toEqual({
			unknown: "no_quantity",
		});
		expect(estimate(model(price()), Number.NaN, NOW)).toEqual({
			unknown: "no_quantity",
		});
		expect(estimate(model(price()), -1, NOW)).toEqual({
			unknown: "no_quantity",
		});
	});

	test("an option price follows the selected option, then the model's default, and is unknown for another value", () => {
		const video = price({
			unit: "second",
			per: undefined,
			usd: undefined,
			option_usd: {
				option: "resolution",
				values: { "720p": 0.1, "1080p": 0.15 },
			},
		});
		const defaults = { generation_defaults: { resolution: "720p" } };
		expect(estimate(model(video, defaults), 5, NOW)).toMatchObject({
			usd: 0.5,
		});
		expect(
			estimate(
				model(video, {
					...defaults,
					discovery_options: { resolution: "1080p" },
				}),
				5,
				NOW,
			),
		).toMatchObject({ usd: 0.75 });
		expect(
			estimate(
				model(video, { ...defaults, discovery_options: { resolution: "4k" } }),
				5,
				NOW,
			),
		).toEqual({ unknown: "no_price" });
		expect(estimate(model(video), 5, NOW)).toEqual({ unknown: "no_price" });
	});
});

describe("estimateJob", () => {
	test("totals the parts of several models, or names the first unknown one", () => {
		const a = model(price(), {}, "a");
		const b = model(price({ usd: 0.04 }), {}, "b");
		const job = estimateJob(
			[
				{ model: a, quantity: 1000 },
				{ model: b, quantity: 1000 },
			],
			NOW,
		);
		expect(job).toMatchObject({ usd: 0.12 });
		expect("parts" in job && job.parts.map((p) => p.model)).toEqual(["a", "b"]);
		expect(
			estimateJob(
				[
					{ model: a, quantity: 1000 },
					{ model: model(undefined, {}, "c"), quantity: 5 },
				],
				NOW,
			),
		).toEqual({ unknown: "no_price", model: "c" });
	});
});

describe("catalog validation of price", () => {
	const entry = (p: unknown) => ({ ...model(), price: p });
	test("accepts a good price and refuses a bad one by field", () => {
		expect(() => new ModelCatalog([entry(price())])).not.toThrow();
		expect(priceProblem(price())).toBeUndefined();
		for (const [bad, why] of [
			[price({ unit: "token" as never }), ".unit"],
			[price({ usd: -1 }), ".usd"],
			[price({ usd: Number.NaN }), ".usd"],
			[price({ per: 0 }), ".per"],
			[price({ usd: undefined }), "exactly one"],
			[price({ option_usd: { option: "r", values: { a: 1 } } }), "exactly one"],
			[price({ source_url: "http://example.com" }), ".source_url"],
			[price({ source_url: "" }), ".source_url"],
			[price({ checked_on: "2026-13-01" }), ".checked_on"],
			[price({ checked_on: "2026-02-30" }), ".checked_on"],
			[price({ checked_on: "yesterday" }), ".checked_on"],
			[{ ...price(), extra: 1 }, "unknown field"],
			["free", "object"],
			[
				price({ usd: undefined, option_usd: { option: "r", values: {} } }),
				".option_usd.values",
			],
		] as const) {
			expect(priceProblem(bad), JSON.stringify(bad)).toContain(why);
			expect(() => new ModelCatalog([entry(bad)])).toThrow(/\.price /);
		}
	});
});

describe("the shipped catalog", () => {
	const shipped = ModelCatalog.shipped().list();
	test("every price is valid, from an https source, checked on a real day not in the future", () => {
		const priced = shipped.filter((m) => m.price);
		expect(priced.length).toBeGreaterThan(0);
		for (const m of priced) {
			expect(priceProblem(m.price), m.id).toBeUndefined();
			expect(
				new Date(`${m.price?.checked_on}T00:00:00Z`).getTime(),
			).toBeLessThanOrEqual(Date.now() + 86_400_000);
		}
	});
	test("a price is only on a model that bills (an API model), never on a local one", () => {
		for (const m of shipped.filter((x) => x.price))
			expect(typeof m.params.api_model, m.id).toBe("string");
	});
});

describe("a live-listed service model", () => {
	const known = model(price(), { api_model: "svc-v2" }, "catalog-v2");
	const other = model(price({ usd: 9 }), { api_model: "svc-v1" }, "catalog-v1");
	test("takes the price of the catalog model for the same service model, and none for another", () => {
		const same = remoteModel(known, "svc-v2", "V2", [], undefined, [
			other,
			known,
		]);
		expect(same.entry?.price).toEqual(known.price);
		expect(same.entry?.id).not.toBe(known.id);
		expect(
			remoteModel(known, "svc-v3", "V3", [], undefined, [other, known]).entry
				?.price,
		).toBeUndefined();
		// without the catalog's list it keeps none rather than the template's
		expect(remoteModel(known, "svc-v2", "V2", []).entry?.price).toBeUndefined();
	});
});

describe("what one call sends (callCounts, the daemon and the screen both count with it)", () => {
	test("speech counts the spoken form the provider is given, not the written text", () => {
		const chars = (text: string, language = "ko") =>
			callCounts({ kind: "speech", text, language }).character;
		// the rules read a number with its unit and an address; a name is read by the video's readings (#2193)
		expect(chars("12시간")).toBe(5);
		expect(chars("https://example.com/a")).toBe(2);
		expect(chars("Claude Code")).toBe(11);
		expect(
			callCounts({
				kind: "speech",
				text: "Claude Code",
				language: "ko",
				readings: NAMES_DICTIONARY,
			}).character,
		).toBe(6);
		expect(chars("30일")).toBe(4);
		expect(chars("abcd", "en")).toBe(4);
	});
	test("image is one image and one request; audio one request; video one request and its duration", () => {
		expect(callCounts({ kind: "image" })).toEqual({ image: 1, request: 1 });
		expect(callCounts({ kind: "audio" })).toEqual({ request: 1 });
		const video = (duration: string | undefined) =>
			callCounts({ kind: "video", optionOf: () => duration });
		expect(video("10")).toEqual({ request: 1, second: 10 });
		for (const none of [undefined, "", "0", "-3", "long"])
			expect(video(none)).toEqual({ request: 1 });
	});
	test("estimateCall prices the counted unit, and a unit the call does not send is no_quantity", () => {
		expect(
			estimateCall(
				price({ per: 1000, usd: 1 }),
				{ kind: "speech", text: "12시간", language: "ko" },
				() => undefined,
				NOW,
			),
		).toMatchObject({ usd: 0.005, quantity: 5 });
		expect(
			estimateCall(
				price({ unit: "second", per: 1, usd: 0.1 }),
				{ kind: "audio" },
				() => "10",
				NOW,
			),
		).toEqual({ unknown: "no_quantity" });
		expect(
			estimateCall(undefined, { kind: "image" }, () => undefined, NOW),
		).toEqual({ unknown: "no_price" });
	});
});
