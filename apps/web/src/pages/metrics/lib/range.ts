// The periods of 지표 and the one the page opens on (#2657). Pure.
import type { PublishingMetricsRead } from "@fishcut/core/publishing/metrics-read";
import {
	metricsReport,
	PERIOD_DAYS,
} from "@fishcut/core/publishing/metrics-report";

export type MetricsRange = "all" | (typeof PERIOD_DAYS)[number];
export const RANGE_OPTIONS: readonly MetricsRange[] = [...PERIOD_DAYS, "all"];

/**
 * The period the page opens on before a person presses one: the shortest with a video of any channel, as the report
 * counts them, 전체 when no shorter one has. Undefined while the answer has no video: the page keeps the period of the
 * first answer that has one, so a later read never changes it under the reader.
 */
export const openingRange = (
	answer: PublishingMetricsRead,
	now: number,
): MetricsRange | undefined => {
	const has = (days?: number) =>
		metricsReport(answer, { now, days }).top.videos > 0;
	return has() ? (PERIOD_DAYS.find(has) ?? "all") : undefined;
};
