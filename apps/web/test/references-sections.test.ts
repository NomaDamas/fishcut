// 둘러보기's windows of the daemon's list, the search a word sends, and what 보관함's buttons count (#2660).
import { afterEach, describe, expect, test } from "bun:test";
import type { BrowsePage, BrowseRow } from "@fishcut/core/discovery/browse";
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import { keepRow } from "../src/pages/references/lib/requests.ts";
import { periodOf } from "../src/pages/references/lib/search.ts";
import {
	joined,
	moreOf,
	readSections,
	type Section,
} from "../src/pages/references/lib/sections.ts";
import { profileLink } from "../src/pages/references/lib/services.ts";
import {
	narrowedShelf,
	shelfServices,
	shelfTitle,
	stateCounts,
} from "../src/pages/references/lib/shelf.ts";

const row = (n: number) => ({ id: `row-${n}` }) as BrowseRow;
/** A list of `total` posts, the first `first` of the followed accounts and kept words. */
function daemon(total: number, first: number) {
	const asked: [number, number][] = [];
	const browse = async (_: unknown, offset: number, limit: number) => {
		asked.push([offset, limit]);
		const rows = Array.from({ length: total }, (_, i) => row(i)).slice(
			offset,
			offset + limit,
		);
		return { rows, offset, limit, total, first } as BrowsePage;
	};
	return { asked, browse };
}
const all = { group: "all", sort: "reaction" } as const;
const ids = (section: Section | undefined) => section?.rows.map((r) => r.id);

describe("readSections", () => {
	test("전체 is two windows of one list, each with the start of its own", async () => {
		const { asked, browse } = daemon(200, 40);
		const { sections } = await readSections(browse, all);
		expect(asked).toEqual([
			[0, 18],
			[40, 12],
		]);
		expect(sections.map((s) => [s.id, s.total, s.rows.length])).toEqual([
			["first", 40, 18],
			["rest", 160, 12],
		]);
		expect(ids(sections[1])?.[0]).toBe("row-40");
	});

	test("a short first part takes none of the rest, and an empty one stays empty", async () => {
		const few = await readSections(daemon(30, 2).browse, all);
		expect(ids(few.sections[0])).toEqual(["row-0", "row-1"]);
		expect(ids(few.sections[1])?.[0]).toBe("row-2");
		const none = await readSections(daemon(30, 0).browse, all);
		expect(none.sections[0]?.rows).toEqual([]);
		expect(ids(none.sections[1])?.[0]).toBe("row-0");
	});

	test("a word, a creator and one group are one window", async () => {
		for (const filter of [
			{ ...all, q: "cut" },
			{ ...all, creator: "fixture" },
			{ ...all, group: "follow" },
		] as const) {
			const { asked, browse } = daemon(50, 5);
			const { sections } = await readSections(browse, filter);
			// a word or a creator narrows the list: the buttons count from one more, small read without them
			expect(asked).toEqual(
				filter.group === "follow"
					? [[0, 18]]
					: [
							[0, 18],
							[0, 1],
						],
			);
			expect(sections.map((s) => s.id)).toEqual(["one"]);
		}
	});

	test("a read again keeps as many cards as are shown, in as many requests as that takes", async () => {
		const { asked, browse } = daemon(500, 300);
		const shown = (id: Section["id"], count: number) => ({
			id,
			from: 0,
			total: 500,
			rows: Array.from({ length: count }, (_, i) => row(i)),
		});
		const { sections } = await readSections(browse, all, [
			shown("first", 140),
			shown("rest", 36),
		]);
		expect(asked).toEqual([
			[0, 100],
			[100, 40],
			[300, 36],
		]);
		expect(sections.map((s) => s.rows.length)).toEqual([140, 36]);
	});

	test("더 보기 asks for what follows the part, never past its end", () => {
		const section = (from: number, total: number, shown: number) => ({
			id: "rest" as const,
			from,
			total,
			rows: Array.from({ length: shown }, (_, i) => row(from + i)),
		});
		expect(moreOf(section(40, 100, 12))).toEqual({ offset: 52, limit: 24 });
		expect(moreOf(section(40, 20, 12))).toEqual({ offset: 52, limit: 8 });
		expect(moreOf(section(40, 12, 12))).toBeUndefined();
		expect(joined([row(1), row(2)], [row(2), row(3)]).map((r) => r.id)).toEqual(
			["row-1", "row-2", "row-3"],
		);
	});
});

test("the screen's period stands for the search's; TikTok takes a week or a month", () => {
	expect(
		[7, 30, 90, undefined].map((days) => periodOf(days, "youtube")),
	).toEqual(["week", "month", "quarter", "all"]);
	expect(
		[7, 30, 90, undefined].map((days) => periodOf(days, "tiktok")),
	).toEqual(["week", "month", "month", "month"]);
});

test("only a username gives a profile link", () => {
	expect(profileLink("instagram", "fixture_ig")).toBe(
		"https://www.instagram.com/fixture_ig/",
	);
	expect(profileLink("tiktok", "@fixture")).toBe(
		"https://www.tiktok.com/@fixture",
	);
	expect(profileLink("instagram", "Fixture Studio")).toBeUndefined();
	expect(profileLink("youtube", "fixture")).toBeUndefined();
	expect(profileLink("x", "fixture")).toBeUndefined();
});

test("보관함's buttons count what the service and the creator leave", () => {
	const entry = (
		platform: ShelfEntry["platform"],
		creator: string,
		made: { posted: boolean }[],
	) => ({ platform, creator, made }) as unknown as ShelfEntry;
	const entries = [
		entry("youtube", "a", []),
		entry("youtube", "b", [{ posted: true }, { posted: false }]),
		entry("instagram", "a", [{ posted: false }]),
	];
	const counts = (list: ShelfEntry[]) => stateCounts(list).map((c) => c.count);
	expect(counts(narrowedShelf(entries, undefined, undefined))).toEqual([
		1, 1, 1,
	]);
	expect(
		counts(
			narrowedShelf(entries, "youtube", { name: "a", platform: "youtube" }),
		),
	).toEqual([1, 0, 0]);
	// a maker's name is one service's: another service's account of that name is another maker
	const twin = [
		...entries,
		{ ...entries[0], platform: "tiktok" } as ShelfEntry,
	];
	expect(
		narrowedShelf(twin, undefined, { name: "a", platform: "youtube" }).map(
			(entry) => entry.platform,
		),
	).toEqual(["youtube"]);
	expect(shelfServices(entries)).toEqual([
		{ id: "youtube", count: 2 },
		{ id: "instagram", count: 1 },
	]);
});

test("a title that only says whose video it is makes no second line", () => {
	const title = "Video by fixture_maker";
	expect(shelfTitle({ title, creator: "fixture_maker" })).toBeNull();
	expect(shelfTitle({ title, creator: "@Fixture_Maker" })).toBeNull();
	// another's name, more words or an unknown maker: the title says what the line above does not
	for (const entry of [
		{ title, creator: "fixture_other" },
		{ title: `${title}, part 2`, creator: "fixture_maker" },
		{ title, creator: null },
		{ title: "fixture_maker", creator: "fixture_maker" },
	])
		expect(shelfTitle(entry)).toBe(entry.title);
	expect(shelfTitle({ title: null, creator: "fixture_maker" })).toBeNull();
});

describe("keepRow", () => {
	const real = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = real;
	});

	test("a candidate is saved as it is, a dataset's post that is none is made one", async () => {
		const asked: string[] = [];
		globalThis.fetch = (async (url: string) => {
			asked.push(url);
			return Response.json({ candidate: { id: "youtube:abcdefghijk" } });
		}) as typeof fetch;
		const row = {
			id: "youtube:abcdefghijk",
			dataset: { id: "fixture-set-a", row: "youtube:abcdefghijk" },
		};
		await keepRow({ ...row, candidate: true });
		await keepRow(row);
		await keepRow({ id: row.id });
		expect(asked).toEqual([
			"/api/discover/candidates/youtube%3Aabcdefghijk/save",
			"/api/discover/datasets/fixture-set-a/rows/youtube%3Aabcdefghijk/candidate",
			"/api/discover/candidates/youtube%3Aabcdefghijk/save",
		]);
	});
});
