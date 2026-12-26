// What a paid job tells and checks before its first call (#1888): the estimated cost, and the per-call limit
// `max_cost_usd`. One place for every paid gate (speech, video, audio, image, reference jobs), so the answers match.
//   paid_confirmation_required  the confirmation is missing; its details carry the estimate
//   paid_cost_unknown           a limit was given and the estimate is unknown (no price, an old price, no quantity)
//   paid_cost_over_limit        a limit was given and the estimate is above it
// All are 400 and not retryable, thrown from `prepare` before any provider is called. Without `max_cost_usd` a job
// behaves as it did, plus the estimate in its answer and its result. The estimate is a price from the catalog times
// what the job will send; it is not the amount billed (no ledger, no budget: #671).
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	callCounts,
	catalogOptionOf,
	estimateJob,
	isKnownJobCost,
	type JobCost,
	type ModelEntry,
	type ModelPrice,
	PRICE_STALE_DAYS,
	PRICE_UNITS,
	type PriceCounts,
	type PriceUnit,
	type ProviderSet,
} from "@fishcut/core/providers";
import { type ApiError, apiError, badParams } from "./errors.ts";

export const MAX_COST_PARAM = "max_cost_usd";

/** `params.max_cost_usd`: a number above 0 (USD for this one call), or undefined when the job has none. */
export function maxCostParam(params: {
	readonly [key: string]: Json;
}): number | undefined {
	const v = params[MAX_COST_PARAM];
	if (v === undefined) return undefined;
	if (typeof v !== "number" || !Number.isFinite(v) || v <= 0)
		throw badParams(
			`params.${MAX_COST_PARAM} must be a number above 0 (USD for this call)`,
		);
	return v;
}

/**
 * The price of a model: its own, else the catalog's priced model for the same service model (`served_by` and
 * `params.api_model`). A saved selection (`selected-...`, provider-discovery.ts) and a model the live list named carry
 * none of their own, so the price is read from models.json when the job runs and never ages in a saved copy.
 */
export function priceOf(
	set: ProviderSet,
	model: ModelEntry,
): ModelPrice | undefined {
	if (model.price) return model.price;
	const api = model.params.api_model;
	if (typeof api !== "string") return undefined;
	return set.catalog
		.list()
		.find(
			(m) =>
				m.price !== undefined &&
				m.served_by === model.served_by &&
				m.params.api_model === api,
		)?.price;
}

/** The estimate of a job that uses these models, counting only the ones that bill (a paid API provider). */
export function jobCost(
	set: ProviderSet,
	uses: readonly { readonly model: ModelEntry; readonly counts: PriceCounts }[],
): JobCost | undefined {
	const byModel = new Map<string, { model: ModelEntry; counts: PriceCounts }>();
	for (const use of uses) {
		const served = set.registry.get(use.model.served_by);
		if (!(served instanceof ApiProvider) || !served.paid) continue;
		const seen = byModel.get(use.model.id);
		const counts: { [unit in PriceUnit]?: number } = {
			...(seen?.counts ?? {}),
		};
		for (const unit of PRICE_UNITS) {
			const n = use.counts[unit];
			if (n !== undefined) counts[unit] = (counts[unit] ?? 0) + n;
		}
		const price = priceOf(set, use.model);
		byModel.set(use.model.id, {
			model: price ? { ...use.model, price } : use.model,
			counts,
		});
	}
	return byModel.size === 0
		? undefined
		: estimateJob(
				[...byModel.values()].map(({ model, counts }) => ({
					model,
					quantity: model.price ? counts[model.price.unit] : undefined,
				})),
			);
}

/** The same selected options and one-call estimate for job preparation and human approval. */
export function generationCost(
	set: ProviderSet,
	model: ModelEntry,
	kind: "image" | "video" | "audio",
) {
	const counts = callCounts(
		kind === "video" ? { kind, optionOf: catalogOptionOf(model) } : { kind },
	);
	return jobCost(set, [{ model, counts }]);
}

/** Dollars as a person reads them: `$0.04`, `$0.0012`. */
export const usdText = (usd: number): string => `$${Number(usd.toFixed(6))}`;

export function describeCost(cost: JobCost): string {
	if (isKnownJobCost(cost)) return `about ${usdText(cost.usd)}`;
	switch (cost.unknown) {
		case "no_price":
			return `unknown (the catalog has no price for "${cost.model}")`;
		case "stale":
			return `unknown (the price of "${cost.model}" was last checked on ${cost.checked_on}, more than ${PRICE_STALE_DAYS} days ago)`;
		case "no_quantity":
			return `unknown (the amount "${cost.model}" will be asked for is not known before the call)`;
	}
}

/** The rejection for a paid job without its confirmation, with the estimate in the message and in `details`. */
export function paidConfirmationRequired(
	message: string,
	cost: JobCost | undefined,
	max?: number,
): ApiError {
	return apiError(
		400,
		"paid_confirmation_required",
		cost === undefined
			? message
			: `${message} (estimated cost: ${describeCost(cost)})`,
		{ details: costDetails(cost, max) },
	);
}

/** `{estimate, max_cost_usd?}` for an error's details. */
export function costDetails(cost: JobCost | undefined, max?: number): Json {
	return {
		...(cost !== undefined ? { estimate: cost as unknown as Json } : {}),
		...(max !== undefined ? { [MAX_COST_PARAM]: max } : {}),
	};
}

/**
 * The limit: nothing to check without `max`; an unknown estimate or one above `max` throws before any call. A job
 * with no billing part (`cost` undefined) passes: there is nothing to limit.
 */
export function enforceMaxCost(
	cost: JobCost | undefined,
	max: number | undefined,
): void {
	if (max === undefined || cost === undefined) return;
	if (!isKnownJobCost(cost))
		throw apiError(
			400,
			"paid_cost_unknown",
			`cannot keep to params.${MAX_COST_PARAM}=${usdText(max)}: the cost of this call is ${describeCost(cost)}; no call was made`,
			{ details: costDetails(cost, max) },
		);
	if (cost.usd > max)
		throw apiError(
			400,
			"paid_cost_over_limit",
			`estimated cost ${usdText(cost.usd)} is over params.${MAX_COST_PARAM}=${usdText(max)}; no call was made`,
			{ details: costDetails(cost, max) },
		);
}
