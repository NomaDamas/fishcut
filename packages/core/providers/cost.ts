// Estimated cost of one paid call (#1888): a price on the catalog entry (`ModelEntry.price`, models.json is the one
// canon) times the quantity the job will send. Pure; no clock but the `now` a caller passes. Never a guess: a model
// without a price, a price checked too long ago, or a quantity the job cannot know before the call is "unknown".
// A ledger of spent money and a project budget stay out (#671); this is one call's estimate and one call's limit.
import type { ModelEntry } from "./catalog.ts";
import { type ReadingDictionary, spokenText } from "./speech/readings.ts";

/** What a price counts: a character of text sent, an image made, a second of video made, or one request. */
export const PRICE_UNITS = ["character", "image", "second", "request"] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];

/** What one call sends to one model, in each unit a price may use (`{character: 120}`, `{image: 1}`). */
export type PriceCounts = { readonly [unit in PriceUnit]?: number };

/** A run option of the model as a string: the person's selection, else the model's default; undefined for neither. */
export type OptionOf = (name: string) => string | undefined;

/**
 * One generation call, as the daemon's job and the screen's confirmation both describe it (#1888). The quantities it
 * sends come from `callCounts` only, so the 예상 금액 next to the paid confirmation and the job's `estimate` are the
 * same number for the same input.
 */
export type GenerationCall =
	| {
			readonly kind: "speech";
			/** The text as it is sent (the screen trims it before sending). */
			readonly text: string;
			readonly language: string;
			/** The dictionary the voice model is given the text through (a person's readings over readings.json, #2168). */
			readonly readings?: ReadingDictionary;
	  }
	| { readonly kind: "image" }
	| { readonly kind: "video"; readonly optionOf: OptionOf }
	| { readonly kind: "audio" };

/**
 * What one call sends, counted in each unit a price may use:
 * - speech: the characters of the spoken form the provider is given (`spokenText`: links, words of the reading
 *   dictionary and numbers with units read out), not of the written text;
 * - image: one image, one request;
 * - video: one request, and the seconds of its `duration` option (the selection, else the model's default) when that
 *   is a number above 0;
 * - audio (music, sound effect): one request. Its length is not counted: no audio model is priced by length, and a
 *   length option the provider may not send is not a quantity.
 */
export function callCounts(call: GenerationCall): PriceCounts {
	switch (call.kind) {
		case "speech":
			return {
				character: spokenText(call.text, call.language, call.readings).length,
			};
		case "image":
			return { image: 1, request: 1 };
		case "video": {
			const seconds = Number(call.optionOf("duration"));
			return {
				request: 1,
				...(Number.isFinite(seconds) && seconds > 0 ? { second: seconds } : {}),
			};
		}
		case "audio":
			return { request: 1 };
	}
}

/** A checked price older than this many days is not trusted: the estimate is unknown ("stale"). */
export const PRICE_STALE_DAYS = 90;

export interface ModelPrice {
	readonly unit: PriceUnit;
	/** The amount is for this many units (1000 for "per 1,000 characters"). Default 1. */
	readonly per?: number;
	/** USD for `per` units. Exactly one of `usd` and `option_usd`. */
	readonly usd?: number;
	/** USD for `per` units by the value of one run option of the model (video resolution, ...). */
	readonly option_usd?: {
		readonly option: string;
		readonly values: { readonly [value: string]: number };
	};
	/** The official pricing page the amount was read from. */
	readonly source_url: string;
	/** The day (YYYY-MM-DD) the amount was checked against `source_url`. */
	readonly checked_on: string;
}

export type UnknownCost = "no_price" | "stale" | "no_quantity";

export interface KnownCost {
	readonly usd: number;
	readonly unit: PriceUnit;
	readonly quantity: number;
	readonly source_url: string;
	readonly checked_on: string;
}

export type CostEstimate =
	| KnownCost
	| {
			readonly unknown: UnknownCost;
			/** Only for "stale": the day the old price was checked. */
			readonly checked_on?: string;
	  };

export const isKnownCost = (e: CostEstimate): e is KnownCost => "usd" in e;

/** The estimate of one job: the known parts (one per model used) and their total, or the first thing that is unknown. */
export type JobCost =
	| {
			readonly usd: number;
			readonly parts: readonly (KnownCost & { readonly model: string })[];
	  }
	| {
			readonly unknown: UnknownCost;
			readonly model: string;
			readonly checked_on?: string;
	  };

const DAY_MS = 86_400_000;
const round = (usd: number) => Math.round(usd * 1e6) / 1e6;

/** Does this value look like a price? A message names the first problem; undefined when it is fine. */
export function priceProblem(p: unknown): string | undefined {
	if (typeof p !== "object" || p === null || Array.isArray(p))
		return "must be an object";
	const price = p as Partial<ModelPrice> & { [key: string]: unknown };
	const known = [
		"unit",
		"per",
		"usd",
		"option_usd",
		"source_url",
		"checked_on",
	];
	for (const key of Object.keys(price))
		if (!known.includes(key)) return `has unknown field "${key}"`;
	if (!PRICE_UNITS.includes(price.unit as PriceUnit))
		return `.unit must be one of ${PRICE_UNITS.join(", ")}`;
	const amount = (v: unknown) =>
		typeof v === "number" && Number.isFinite(v) && v >= 0;
	if (
		price.per !== undefined &&
		!(
			typeof price.per === "number" &&
			Number.isFinite(price.per) &&
			price.per > 0
		)
	)
		return ".per must be a number above 0";
	if ((price.usd === undefined) === (price.option_usd === undefined))
		return "needs exactly one of .usd and .option_usd";
	if (price.usd !== undefined && !amount(price.usd))
		return ".usd must be a number, 0 or more";
	if (price.option_usd !== undefined) {
		const o = price.option_usd as Partial<
			NonNullable<ModelPrice["option_usd"]>
		>;
		if (typeof o !== "object" || o === null)
			return ".option_usd must be an object";
		if (typeof o.option !== "string" || o.option === "")
			return ".option_usd.option must be a non-empty string";
		const values = o.values;
		if (
			typeof values !== "object" ||
			values === null ||
			Object.keys(values).length === 0 ||
			!Object.values(values).every(amount)
		)
			return ".option_usd.values must map option values to amounts, 0 or more";
	}
	if (
		typeof price.source_url !== "string" ||
		!/^https:\/\/\S+$/.test(price.source_url)
	)
		return ".source_url must be an https address";
	if (
		typeof price.checked_on !== "string" ||
		!/^\d{4}-\d{2}-\d{2}$/.test(price.checked_on) ||
		Number.isNaN(Date.parse(`${price.checked_on}T00:00:00Z`)) ||
		new Date(`${price.checked_on}T00:00:00Z`).toISOString().slice(0, 10) !==
			price.checked_on
	)
		return ".checked_on must be a real date, YYYY-MM-DD";
	return undefined;
}

/** The run options of a catalog entry (`OptionOf`): the selection a job runs with, else the model's default. */
export const catalogOptionOf =
	(model: ModelEntry): OptionOf =>
	(name) =>
		optionValue(model, name);

/** The value of the model's run option: the person's selection, else the model's default. */
function optionValue(model: ModelEntry, name: string): string | undefined {
	for (const key of ["discovery_options", "generation_defaults"]) {
		const group = model.params[key];
		if (typeof group === "object" && group !== null && !Array.isArray(group)) {
			const value = (group as { [k: string]: unknown })[name];
			if (value !== undefined) return String(value);
		}
	}
	return undefined;
}

/**
 * What `quantity` units cost at this price (a catalog price on its own, for a screen that holds the price and the
 * selected options but no catalog entry): the price's units as the job counts them (characters sent, images, seconds
 * of video). `quantity` undefined means the job cannot know it before the call; `optionOf` reads the run option an
 * `option_usd` price depends on.
 */
export function estimatePrice(
	price: ModelPrice | undefined,
	quantity: number | undefined,
	optionOf: (name: string) => string | undefined = () => undefined,
	now: Date = new Date(),
): CostEstimate {
	if (!price) return { unknown: "no_price" };
	// whole days by the calendar (UTC): the price is still good on its 90th day
	const age =
		(Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) -
			Date.parse(`${price.checked_on}T00:00:00Z`)) /
		DAY_MS;
	if (age > PRICE_STALE_DAYS)
		return { unknown: "stale", checked_on: price.checked_on };
	if (quantity === undefined || !Number.isFinite(quantity) || quantity < 0)
		return { unknown: "no_quantity" };
	let usd = price.usd;
	if (price.option_usd) {
		const value = optionOf(price.option_usd.option);
		usd = value === undefined ? undefined : price.option_usd.values[value];
	}
	if (usd === undefined) return { unknown: "no_price" };
	return {
		usd: round((quantity / (price.per ?? 1)) * usd),
		unit: price.unit,
		quantity,
		source_url: price.source_url,
		checked_on: price.checked_on,
	};
}

/** What `quantity` units of this model cost: `estimatePrice` with the model's price and its run options. */
export function estimate(
	model: ModelEntry,
	quantity: number | undefined,
	now: Date = new Date(),
): CostEstimate {
	return estimatePrice(model.price, quantity, catalogOptionOf(model), now);
}

/**
 * What one call costs at this price, counted by `callCounts` (the screen's 예상 금액: a price and the panel's options,
 * no catalog entry). The daemon's job counts with the same `callCounts`, so the two agree.
 */
export function estimateCall(
	price: ModelPrice | undefined,
	call: GenerationCall,
	optionOf: OptionOf,
	now: Date = new Date(),
): CostEstimate {
	const quantity = price ? callCounts(call)[price.unit] : undefined;
	return estimatePrice(price, quantity, optionOf, now);
}

/** The estimate of a job that sends `quantity` of one unit to each of several models (a narration with speaker voices). */
export function estimateJob(
	items: readonly {
		readonly model: ModelEntry;
		readonly quantity: number | undefined;
	}[],
	now: Date = new Date(),
): JobCost {
	const parts: (KnownCost & { model: string })[] = [];
	for (const { model, quantity } of items) {
		const e = estimate(model, quantity, now);
		if (!isKnownCost(e))
			return {
				unknown: e.unknown,
				model: model.id,
				...(e.checked_on ? { checked_on: e.checked_on } : {}),
			};
		parts.push({ ...e, model: model.id });
	}
	return { usd: round(parts.reduce((sum, p) => sum + p.usd, 0)), parts };
}

export const isKnownJobCost = (
	c: JobCost,
): c is Extract<JobCost, { usd: number }> => "usd" in c;
