// The 데이터셋 tab's own words and rules (glossary 레퍼런스 데이터셋, #2215): the request a set of filters makes, the choices a
// count list gives, the numbers a row shows, and the first state of the page with and without a dataset. The tab in a real
// window is reference-datasets.e2e.test.ts, and on the remote address remote-allowlist.e2e.test.ts.
import { expect, test } from "bun:test";
import type {
	DatasetBeat,
	DatasetSummary,
} from "@fishcut/core/discovery/dataset";
import { renderToStaticMarkup } from "react-dom/server";
import {
	beatTime,
	countText,
	DATASET_ERROR_SENTENCES,
	dayText,
	facetChoices,
	filtersOn,
	lengthText,
	metricLines,
	NO_FILTERS,
	PERIOD_LABELS,
	rowsQuery,
	ruleChips,
} from "../src/pages/projects/lib/dataset-views.ts";
import { DiscoveryPage } from "../src/pages/projects/ui/DiscoveryPage.tsx";
import { ReferenceDatasets } from "../src/pages/projects/ui/ReferenceDatasets.tsx";

test("the rows request carries only the filters that are set, the page size and the offset", () => {
	expect(rowsQuery(NO_FILTERS, 0)).toBe("limit=24");
	expect(rowsQuery(NO_FILTERS, 24)).toBe("offset=24&limit=24");
	expect(
		rowsQuery(
			{
				platform: "tiktok",
				q: "화장품 루틴",
				niche: "beauty",
				hook: "story",
				role: "cta",
				device: "hook",
				period: "week",
				sort: "views",
			},
			48,
			10,
		),
	).toBe(
		"platform=tiktok&q=%ED%99%94%EC%9E%A5%ED%92%88+%EB%A3%A8%ED%8B%B4&niche=beauty&hook=story&role=cta&device=hook&period=week&sort=views&offset=48&limit=10",
	);
	expect(filtersOn(NO_FILTERS)).toBe(false);
	// the order is not a filter: a person who only sorts has nothing to clear
	expect(filtersOn({ ...NO_FILTERS, sort: "views" })).toBe(false);
	expect(filtersOn({ ...NO_FILTERS, q: "a" })).toBe(true);
	expect(filtersOn({ ...NO_FILTERS, period: "month" })).toBe(true);
});

test("the choices of a filter are its counts, in the words of the platform, role or device, and keep the chosen value", () => {
	expect(
		facetChoices("platform", [{ value: "tiktok", count: 1234 }], ""),
	).toEqual([{ value: "tiktok", label: "TikTok (1,234)" }]);
	expect(
		facetChoices("role", [{ value: "cta", count: 2 }], "").map((c) => c.label),
	).toEqual(["CTA (2)"]);
	expect(
		facetChoices("device", [{ value: "hook", count: 3 }], "").map(
			(c) => c.label,
		),
	).toEqual(["훅 (3)"]);
	// the source's own labels are shown as they are
	expect(
		facetChoices("niche", [{ value: "beauty", count: 5 }], "")[0]?.label,
	).toBe("beauty (5)");
	// a chosen value that the other filters leave no row for stays a choice, with 0
	expect(facetChoices("hook", [], "story")).toEqual([
		{ value: "story", label: "story (0)" },
	]);
});

test("a row's numbers: only the ones the source gave, in a fixed order, 0 kept as 0", () => {
	expect(
		metricLines({
			views: 1_000_000,
			likes: 0,
			comments: null,
			shares: 3,
			upvotes: null,
			followers: 10_000,
		}).map((m) => `${m.label} ${m.value}`),
	).toEqual(["조회수 1,000,000", "좋아요 0", "공유 3", "작성자 팔로워 10,000"]);
	expect(
		metricLines({
			views: null,
			likes: null,
			comments: null,
			shares: null,
			upvotes: 6_000,
			followers: null,
		})[0],
	).toMatchObject({ label: "추천", value: "6,000" });
	expect(
		metricLines({
			views: null,
			likes: null,
			comments: null,
			shares: null,
			upvotes: null,
			followers: null,
		}),
	).toEqual([]);
	expect(countText(null)).toBe("확인 안 됨");
});

test("dates and lengths say 확인 안 됨 or nothing when they are not there", () => {
	expect(dayText(null)).toBe("확인 안 됨");
	expect(dayText("not a date")).toBe("확인 안 됨");
	expect(dayText("2026-12-08T12:00:00Z")).toMatch(/2026/);
	expect(lengthText(null)).toBeNull();
	expect(lengthText(31)).toBe("0:31");
	expect(lengthText(3_905)).toBe("1:05:05");
});

test("a beat's time is the source's own text, else its seconds; its chips are the rule mapping, role first", () => {
	const beat = (over: Partial<DatasetBeat>): DatasetBeat => ({
		at: null,
		start_s: null,
		end_s: null,
		label: null,
		what: null,
		role: null,
		devices: [],
		...over,
	});
	expect(beatTime(beat({ at: "0:00-0:05" }))).toBe("0:00-0:05");
	expect(beatTime(beat({ start_s: 5, end_s: 25 }))).toBe("0:05-0:25");
	expect(beatTime(beat({}))).toBe("-");
	expect(ruleChips(beat({ role: "cta", devices: ["loop", "hook"] }))).toEqual([
		{ kind: "role", id: "cta", word: "CTA" },
		{ kind: "device", id: "loop", word: "루프" },
		{ kind: "device", id: "hook", word: "훅" },
	]);
	expect(ruleChips(beat({}))).toEqual([]);
});

test("the period says what it counts from, and the error words are Korean sentences", () => {
	expect(PERIOD_LABELS.week).toBe("수집일 기준 최근 7일");
	expect(PERIOD_LABELS.all).toBe("전체 기간");
	for (const [code, sentence] of Object.entries(DATASET_ERROR_SENTENCES)) {
		expect(sentence, code).toMatch(/[가-힣]/);
		expect(sentence, code).toMatch(/[.)]$/);
	}
});

const dataset: DatasetSummary = {
	id: "fixture-set-a",
	name: "합성 게시물 묶음 가",
	source: {
		name: "Fixture Source",
		url: null,
		collected_at: "2026-12-08T13:50:00.000Z",
	},
	limitations: ["본문은 출처가 200자에서 자른 값이다"],
	count: 39,
	installed_at: "2026-12-16T00:00:00.000Z",
};

test("the page with no dataset has its three tabs and none for datasets, on the Mac and on the remote address", () => {
	for (const readOnly of [false, true]) {
		const html = renderToStaticMarkup(
			<DiscoveryPage projects={[]} onOpen={() => {}} readOnly={readOnly} />,
		);
		for (const id of ["found", "saved", "accounts"])
			expect(html).toContain(`data-testid="discovery-tab-${id}"`);
		expect(html).not.toContain("discovery-tab-datasets");
		expect(html).not.toContain("dataset-panel");
		// the other tabs' panel is shown (the attribute: the first read's skeleton has `aria-hidden` shapes, #2619)
		expect(html).not.toMatch(/\shidden=/);
	}
});

test("the tab's first state names the dataset, its source and day, the limits, and says the numbers are not Fishcut's", () => {
	const html = renderToStaticMarkup(
		<ReferenceDatasets datasets={[dataset]} onOpenSaved={() => {}} />,
	);
	expect(html).toContain('data-testid="dataset-panel"');
	expect(html).toContain('aria-labelledby="discovery-tab-datasets"');
	expect(html).toContain("합성 게시물 묶음 가");
	expect(html).toContain("출처 Fixture Source");
	expect(html).toContain("줄 39개");
	expect(html).toContain("Fishcut이 확인하지 않았습니다");
	expect(html).toContain("출처가 알린 한계 1개");
	// the source's labels are named as the source's, the mapped ones as rule mappings
	expect(html).toContain("출처의 업종 라벨");
	expect(html).toContain("출처의 훅 라벨");
	expect(html).toContain("구성 단계 역할(규칙 대응)");
	// one dataset: no chooser; nothing that installs or removes is on the page
	expect(html).not.toContain('data-testid="dataset-choose"');
	for (const word of ["설치", "삭제", "dataset-install", "dataset-remove"])
		expect(html).not.toContain(word);
	const two = renderToStaticMarkup(
		<ReferenceDatasets
			datasets={[dataset, { ...dataset, id: "second-set", name: "둘째" }]}
			onOpenSaved={() => {}}
		/>,
	);
	expect(two).toContain('data-testid="dataset-choose"');
});
