// What one paid step Pi waits with is called, and what it may cost, in the words of the dock and of a phone's pages.
import {
	PI_PRODUCTION_OPERATION_LABELS,
	type PiProductionApproval,
} from "@fishcut/core/agent";

/** A US dollar amount as a person reads it; an amount the daemon gives with more places than a cent keeps four. */
export const dollars = (usd: number): string => {
	const cents = usd.toFixed(2);
	return `$${Number(cents) === Number(usd.toFixed(4)) ? cents : Number(usd.toFixed(4))}`;
};

/** The work an approval is for, in the screen's words. */
export const approvalWork = ({
	operation,
}: Pick<PiProductionApproval, "operation">): string =>
	Object.hasOwn(PI_PRODUCTION_OPERATION_LABELS, operation)
		? PI_PRODUCTION_OPERATION_LABELS[operation]
		: "유료 생성";

/** The most an approval can cost, or what it is expected to; null when the daemon could not say. */
export const approvalCost = ({
	max_cost_usd,
	estimated_usd,
}: Pick<PiProductionApproval, "max_cost_usd" | "estimated_usd">):
	| string
	| null =>
	max_cost_usd !== undefined
		? `최대 ${dollars(max_cost_usd)}`
		: estimated_usd !== undefined
			? `예상 ${dollars(estimated_usd)}`
			: null;
