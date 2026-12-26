// `discover browse` and `discover words` (#2837): what the commands ask of the daemon and print. Invented words, links
// and numbers only; the list itself is core discovery/browse.ts and the route apps/server/src/reference-browse.ts.
import { describe, expect, test } from "bun:test";
import type { BrowsePage, BrowseRow } from "@fishcut/core/discovery/browse";
import { CliFailure } from "../src/client.ts";
import {
	browseAsk,
	browseText,
	postAsk,
	postText,
	wordsAsk,
	wordsText,
} from "../src/discover-browse.ts";

/** Noon, so the local day is the same in every time zone. */
const at = (day: string) => `${day}T12:00:00.000Z`;
const row = (id: string, over: Partial<BrowseRow> = {}): BrowseRow => ({
	id,
	platform: "youtube",
	url: `https://videos.example.com/${id}`,
	creator: null,
	title: "a made-up title",
	published_at: null,
	reaction: null,
	saved: false,
	video: false,
	...over,
});
const page = (
	rows: BrowseRow[],
	over: Partial<BrowsePage> = {},
): BrowsePage => ({
	rows,
	offset: 0,
	limit: 24,
	total: rows.length,
	first: 0,
	groups: { all: rows.length, follow: 0, words: [] },
	platforms: [],
	...over,
});
const refused = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(CliFailure);
		return (error as CliFailure).error;
	}
	throw new Error("not refused");
};

describe("discover browse", () => {
	test("the typed options become the request", () => {
		expect(browseAsk({}, []).path).toBe("/api/discover/browse");
		const asked = browseAsk(
			{
				word: "cut oven",
				q: "소금",
				creator: "Fixture Maker",
				platform: "reddit",
				days: "30",
				sort: "newest",
				limit: "5",
			},
			[],
		);
		const url = new URL(`http://localhost${asked.path}`);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			group: "word",
			word: "cut oven",
			q: "소금",
			creator: "Fixture Maker",
			platform: "reddit",
			days: "30",
			sort: "newest",
			limit: "5",
		});
		expect(
			new URL(`http://localhost${browseAsk({ follow: true }, []).path}`).search,
		).toBe("?group=follow");
	});

	test("what is not of the list is refused before the daemon is asked", () => {
		for (const [values, rest] of [
			[{ follow: true, word: "lantern" }, []],
			[{ platform: "facebook" }, []],
			[{ days: "14" }, []],
			[{ sort: "views" }, []],
			[{ limit: "0" }, []],
			[{ limit: "101" }, []],
			[{ offset: "24" }, []],
			[{ period: "week" }, []],
			[{ params: "{}" }, []],
			[{}, ["lantern"]],
		] as [Record<string, unknown>, string[]][]) {
			const error = refused(() => browseAsk(values, rest));
			expect([values, rest, error.code]).toEqual([values, rest, "usage"]);
		}
	});

	test("one post a line with what was counted, and how many of how many", () => {
		const text = browseText(
			page(
				[
					row("youtube:aaaaaaaaaaa", {
						url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
						creator: "Invented Studio",
						title: "Paper lantern tour",
						published_at: at("2026-05-03"),
						reaction: {
							count: 45678,
							unit: "views",
							observed_at: at("2026-05-04"),
							external: false,
							source: "youtube-data-api",
						},
						saved: true,
					}),
					row("dataset:fixture-set:reddit:fixture1", {
						platform: "reddit",
						url: null,
						creator: "r/fixture",
						title: "two\nlines and a \u0007 bell",
						reaction: {
							count: 0,
							unit: "upvotes",
							observed_at: at("2026-05-04"),
							external: true,
							source: "Fixture Source",
						},
					}),
					// no title was given: the daemon tells the link, which is not said twice
					row("tiktok:1", {
						platform: "tiktok",
						title: "https://videos.example.com/tiktok:1",
					}),
				],
				{ total: 40, first: 2 },
			),
			{ follow: true, days: "7", sort: "newest" },
		);
		expect(text.split("\n")).toEqual([
			"Posts, followed accounts, last 7 days, newest first",
			"2026-05-03  YouTube  Invented Studio  views 45678  Paper lantern tour  https://www.youtube.com/watch?v=aaaaaaaaaaa  보관함에 있음",
			"-  Reddit  r/fixture  upvotes 0 (외부 관측: Fixture Source)  two lines and a   bell  (dataset:fixture-set:reddit:fixture1)",
			"-  TikTok  -  https://videos.example.com/tiktok:1",
			"showing 3 of 40 posts, the first 2 from followed accounts and saved words (--limit N, at most 100)",
		]);
		expect(browseText(page([]), {}).split("\n")).toEqual([
			"Posts, most reaction first",
			"0 posts",
		]);
	});
});

describe("discover post", () => {
	test("an id of the list becomes the request, and nothing else is taken", () => {
		expect(postAsk({}, ["dataset:fixture-set:reddit:fixture1"]).path).toBe(
			"/api/discover/browse/row?id=dataset%3Afixture-set%3Areddit%3Afixture1",
		);
		for (const [values, rest] of [
			[{}, []],
			[{}, ["youtube:aaaaaaaaaaa", "youtube:bbbbbbbbbbb"]],
			[{ limit: "5" }, ["youtube:aaaaaaaaaaa"]],
			[{ q: "x" }, ["youtube:aaaaaaaaaaa"]],
		] as [Record<string, unknown>, string[]][])
			expect(refused(() => postAsk(values, rest)).code).toBe("usage");
	});

	test("the row's line, then its whole text", () => {
		const post = {
			...row("link:00000000000000aa", {
				platform: "x",
				url: "https://x.com/example/status/1",
				title: "first line second line",
				reaction: {
					count: 5,
					unit: "likes",
					observed_at: at("2026-05-04"),
					external: true,
					source: "fixture research",
				},
			}),
			text: "first line\nsecond line",
		};
		expect(postText(post)).toBe(
			"-  X  likes 5 (외부 관측: fixture research)  first line second line  https://x.com/example/status/1\n\nfirst line\nsecond line",
		);
		expect(postText({ ...post, text: "" })).toBe(
			"-  X  likes 5 (외부 관측: fixture research)  first line second line  https://x.com/example/status/1",
		);
		// a source that named nobody still marks the number
		const unnamed = { ...post.reaction, source: "" } as typeof post.reaction;
		expect(postText({ ...post, reaction: unnamed, text: "" })).toBe(
			"-  X  likes 5 (외부 관측)  first line second line  https://x.com/example/status/1",
		);
	});
});

describe("discover words", () => {
	test("the list, add and remove", () => {
		expect(wordsAsk({}, [])).toEqual({
			method: "GET",
			path: "/api/discover/words",
		});
		expect(wordsAsk({}, ["add", "cut oven"])).toEqual({
			method: "POST",
			path: "/api/discover/words",
			body: { text: "cut oven" },
		});
		expect(wordsAsk({}, ["remove", "빵"])).toEqual({
			method: "POST",
			path: "/api/discover/words/remove",
			body: { text: "빵" },
		});
		expect(wordsText(["cut oven", "빵"])).toBe("cut oven\n빵");
		expect(wordsText([])).toBe("no saved words");
	});

	test("a word is one argument, and nothing else is taken", () => {
		for (const [values, rest] of [
			[{}, ["add"]],
			[{}, ["add", "cut", "oven"]],
			[{}, ["delete", "cut"]],
			[{ limit: "5" }, []],
			[{ word: "cut" }, []],
		] as [Record<string, unknown>, string[]][])
			expect(refused(() => wordsAsk(values, rest)).code).toBe("usage");
	});
});
