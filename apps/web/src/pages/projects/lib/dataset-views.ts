// What the 데이터셋 tab of 레퍼런스 찾기 says about a reference dataset's rows (glossary 레퍼런스 데이터셋, #2215): the words of
// its filters, a row's numbers, the dates, and the request a set of filters makes. Pure, so the words are tested without a
// window (`test/reference-datasets.test.ts`); the tab itself is `ui/ReferenceDatasets.tsx`.
import {
	DATASET_PERIOD_DAYS,
	DATASET_PERIODS,
	DATASET_PLATFORM_NAMES,
	DATASET_SORTS,
	type DatasetBeat,
	type DatasetFacet,
	type DatasetFacets,
	type DatasetMetrics,
	type DatasetPeriod,
	type DatasetPlatform,
	type DatasetSort,
	stepTerm,
} from "@fishcut/core/discovery/dataset";
import { two } from "@/shared/lib/time.ts";

export const PERIOD_LABELS: Record<DatasetPeriod, string> = {
	all: "전체 기간",
	week: `수집일 기준 최근 ${DATASET_PERIOD_DAYS.week}일`,
	month: `수집일 기준 최근 ${DATASET_PERIOD_DAYS.month}일`,
	year: `수집일 기준 최근 ${DATASET_PERIOD_DAYS.year}일`,
};
export const SORT_LABELS: Record<DatasetSort, string> = {
	rank: "출처 순위",
	views: "조회수",
	likes: "좋아요, 추천",
	published: "게시일 최신",
};
export const PERIODS = DATASET_PERIODS;
export const SORTS = DATASET_SORTS;

/** The filters a person sets. An empty text is "no filter". */
export interface DatasetFilters {
	platform: DatasetPlatform | "";
	q: string;
	niche: string;
	hook: string;
	role: string;
	device: string;
	period: DatasetPeriod;
	sort: DatasetSort;
}
/** The filters that hold a text, in the order a request names them. */
const TEXT_FILTERS = [
	"platform",
	"q",
	"niche",
	"hook",
	"role",
	"device",
] as const;
/** The filters a person picks from the facets of the rows. */
export type FacetKind = keyof DatasetFacets;
export const NO_FILTERS: DatasetFilters = {
	platform: "",
	q: "",
	niche: "",
	hook: "",
	role: "",
	device: "",
	period: "all",
	sort: "rank",
};
/** One page of rows is this many cards; "더 보기" asks for the next. */
export const PAGE_SIZE = 24;

/** The query string of the rows request for a set of filters (a filter that is not set is not sent). */
export function rowsQuery(
	filters: DatasetFilters,
	offset: number,
	limit = PAGE_SIZE,
): string {
	const query = new URLSearchParams();
	for (const key of TEXT_FILTERS)
		if (filters[key]) query.set(key, filters[key]);
	if (filters.period !== "all") query.set("period", filters.period);
	if (filters.sort !== "rank") query.set("sort", filters.sort);
	if (offset > 0) query.set("offset", String(offset));
	query.set("limit", String(limit));
	return query.toString();
}

/** A filter is on when it is not the default. */
export const filtersOn = (f: DatasetFilters): boolean =>
	f.period !== "all" || TEXT_FILTERS.some((key) => f[key] !== "");

export const platformName = (platform: DatasetPlatform): string =>
	DATASET_PLATFORM_NAMES[platform];

/** The word of a facet's value in a list of choices: a platform's name, a role's or device's word, or the label as is. */
export function facetWord(kind: FacetKind, value: string): string {
	if (kind === "platform")
		return DATASET_PLATFORM_NAMES[value as DatasetPlatform] ?? value;
	if (kind === "role" || kind === "device") return stepTerm(kind, value);
	return value;
}

/** A list of choices from a facet's counts, with the chosen value kept in it even when it has no row under the other filters. */
export function facetChoices(
	kind: FacetKind,
	counts: readonly DatasetFacet[],
	chosen: string,
): { value: string; label: string }[] {
	const rows = counts.map((f) => ({
		value: f.value,
		label: `${facetWord(kind, f.value)} (${f.count.toLocaleString("ko-KR")})`,
	}));
	if (chosen && !rows.some((r) => r.value === chosen))
		rows.unshift({ value: chosen, label: `${facetWord(kind, chosen)} (0)` });
	return rows;
}

export const countText = (n: number | null | undefined): string =>
	n == null ? "확인 안 됨" : n.toLocaleString("ko-KR");

/** The numbers a row has, in the order a person reads them; a number the source did not give is not listed. */
export function metricLines(
	metrics: DatasetMetrics,
): { key: keyof DatasetMetrics; label: string; value: string }[] {
	const labels: [keyof DatasetMetrics, string][] = [
		["views", "조회수"],
		["likes", "좋아요"],
		["upvotes", "추천"],
		["comments", "댓글"],
		["shares", "공유"],
		["followers", "작성자 팔로워"],
	];
	return labels.flatMap(([key, label]) =>
		metrics[key] === null
			? []
			: [{ key, label, value: countText(metrics[key]) }],
	);
}

/** A day, as a Korean date; "확인 안 됨" for a time that is not one. */
export function dayText(value: string | null): string {
	if (!value) return "확인 안 됨";
	const at = Date.parse(value);
	return Number.isFinite(at)
		? new Date(at).toLocaleDateString("ko-KR")
		: "확인 안 됨";
}

/** "0:31" or "1:05:00" for a length in seconds. */
export function lengthText(seconds: number | null): string | null {
	if (seconds === null) return null;
	const whole = Math.round(seconds);
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = two(whole % 60);
	return h > 0 ? `${h}:${two(m)}:${s}` : `${m}:${s}`;
}

/** The time a beat covers: the source's own text, else its seconds. */
export function beatTime(beat: DatasetBeat): string {
	if (beat.at) return beat.at;
	const clock = (n: number | null) => lengthText(n) ?? "?";
	return beat.start_s === null && beat.end_s === null
		? "-"
		: `${clock(beat.start_s)}-${clock(beat.end_s)}`;
}

/** The chips a beat gets from the rule mapping, role first. */
export function ruleChips(
	beat: DatasetBeat,
): { kind: "role" | "device"; id: string; word: string }[] {
	const chip = (kind: "role" | "device", id: string) => ({
		kind,
		id,
		word: stepTerm(kind, id),
	});
	return [
		...(beat.role ? [chip("role", beat.role)] : []),
		...beat.devices.map((id) => chip("device", id)),
	];
}

/** How the page says a dataset failed to answer (the daemon's codes `dataset_*`, which the shared sentence table does not hold). */
export const DATASET_ERROR_SENTENCES: Record<string, string> = {
	dataset_not_found:
		"이 데이터셋이나 줄을 찾을 수 없습니다. 지웠는지 확인하세요.",
	dataset_not_saveable:
		"영상 링크가 없거나 이 줄의 영상이 아니어서 후보로 저장할 수 없습니다.",
	dataset_bad_query: "거르는 값이 올바르지 않습니다.",
	discovery_full:
		"저장한 후보가 가득 찼습니다. 저장한 후보를 정리한 뒤 다시 시도하세요.",
};
