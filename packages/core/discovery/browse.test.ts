// 둘러보기 (#2837): the pure half. Invented words, links, names and numbers only.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	type BrowseCandidate,
	type BrowseDataset,
	type BrowseInput,
	type BrowsePage,
	type BrowseRow,
	browsePage,
	browsePost,
	browseQuery,
	candidateRow,
	readBrowseWords,
	withoutWord,
	withWord,
} from "./browse.ts";
import {
	buildDatasetIndex,
	type DatasetPlatform,
	type DatasetRow,
} from "./dataset.ts";
import { INSTAGRAM_FOLLOW_PROVIDER, YOUTUBE_FEED_PROVIDER } from "./follow.ts";
import { type DiscoveryCandidateView, importedCandidate } from "./index.ts";

const NOW = Date.parse("2026-06-30T12:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW - days * DAY).toISOString();
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const linkId = (url: string) => `link:${hash(url).slice(0, 16)}`;

const short = (n: number) => `fixture${String(n).padStart(4, "0")}`;
const shortUrl = (n: number) => `https://www.youtube.com/shorts/${short(n)}`;
const shortId = (n: number) => `youtube:${short(n)}`;
const reelUrl = (code: string) => `https://www.instagram.com/reel/${code}/`;

interface CandidateOptions extends Partial<DiscoveryCandidateView> {
	views?: number | null;
	likes?: number | null;
	gathered?: boolean;
	follow?: boolean;
	queries?: string[];
}

function candidate(
	url: string,
	options: CandidateOptions = {},
): BrowseCandidate {
	const {
		views = null,
		likes = null,
		gathered = true,
		follow = false,
		queries = [],
		...extra
	} = options;
	const base = importedCandidate(url, at(2));
	return {
		candidate: {
			...base,
			metrics: { ...base.metrics, views, likes, observed_at: at(1) },
			...extra,
		},
		gathered,
		follow,
		queries,
	};
}

interface RowOptions {
	url?: string | null;
	author?: string | null;
	community?: string | null;
	text?: string;
	published?: string | null;
	views?: number | null;
	upvotes?: number | null;
	likes?: number | null;
	why?: string;
	topics?: string[];
}

function row(
	platform: DatasetPlatform,
	source: string,
	o: RowOptions = {},
): DatasetRow {
	return {
		id: `${platform}:${source}`,
		platform,
		url: o.url === undefined ? null : o.url,
		author: o.author ?? null,
		community: o.community ?? null,
		text: o.text ?? "",
		published_at: o.published === undefined ? at(3) : o.published,
		seconds: null,
		vertical: null,
		metrics: {
			views: o.views ?? null,
			likes: o.likes ?? null,
			comments: null,
			shares: null,
			upvotes: o.upvotes ?? null,
			followers: null,
		},
		rank: null,
		reading:
			o.why === undefined && o.topics === undefined
				? null
				: {
						why: o.why ?? null,
						hook: null,
						niche: null,
						topics: o.topics ?? [],
					},
		beats: [],
	};
}

const COLLECTED = "2026-06-01T00:00:00.000Z";
/** Who a number of a dataset here was seen by. */
const bySet = { external: true, source: "fixture source" };

function dataset(
	id: string,
	rows: DatasetRow[],
	o: { collected?: string; pictures?: Record<string, string> } = {},
): BrowseDataset {
	return {
		index: buildDatasetIndex(
			{
				schema: "fishcut.reference-dataset",
				version: 1,
				id,
				name: id,
				source: {
					name: "fixture source",
					url: null,
					collected_at: o.collected ?? COLLECTED,
				},
				limitations: [],
				count: rows.length,
			},
			rows,
		),
		picture: (rowId) => o.pictures?.[rowId] ?? null,
	};
}

function input(extra: Partial<BrowseInput> = {}): BrowseInput {
	return {
		candidates: [],
		datasets: [],
		words: [],
		references: new Set(),
		hash,
		now: NOW,
		...extra,
	};
}

function page(
	data: BrowseInput,
	params: Record<string, string> = {},
): BrowsePage {
	return browsePage(data, browseQuery(new URLSearchParams(params), data.words));
}
const ids = (found: BrowsePage) => found.rows.map((r) => r.id);

describe("what is gathered", () => {
	test("one post of a followed account, a kept search and a dataset is one row with the candidate's numbers", () => {
		const data = input({
			candidates: [
				candidate(shortUrl(1), {
					views: 70,
					follow: true,
					queries: ["lantern"],
					title: "candidate title",
					creator: "Fixture Maker",
				}),
			],
			datasets: [
				dataset("fixture-set", [
					row("youtube", short(1), {
						url: `https://youtu.be/${short(1)}`,
						text: "dataset text about kettles",
						views: 999_999,
					}),
				]),
			],
			words: ["lantern", "kettles"],
		});
		const found = page(data);
		expect(found.total).toBe(1);
		expect(found.rows[0]).toEqual({
			id: shortId(1),
			platform: "youtube",
			url: shortUrl(1),
			creator: "Fixture Maker",
			title: "candidate title",
			published_at: at(3),
			reaction: {
				count: 70,
				unit: "views",
				observed_at: at(1),
				external: true,
				source: "external-import",
			},
			preview: {
				kind: "image",
				url: `https://i.ytimg.com/vi/${short(1)}/hqdefault.jpg`,
			},
			// a word of the search and a word of the dataset's text: both are this post's
			first: { follow: true, words: ["lantern", "kettles"] },
			saved: false,
			candidate: true,
			dataset: { id: "fixture-set", row: shortId(1) },
			video: true,
		});
	});

	test("the four addresses of an Instagram post are one row", () => {
		const code = "FixtureAAA1";
		const found = page(
			input({
				candidates: [candidate(reelUrl(code), { likes: 5 })],
				datasets: [
					dataset("fixture-set", [
						row("instagram", "one", {
							url: `https://www.instagram.com/p/${code}/`,
						}),
						row("instagram", "two", {
							url: `https://www.instagram.com/tv/${code}/`,
						}),
						row("instagram", "three", {
							url: `https://www.instagram.com/fixture_ig/reel/${code}/`,
						}),
					]),
				],
			}),
		);
		expect(ids(found)).toEqual([`instagram:${code}`]);
		expect(found.rows[0]?.reaction?.count).toBe(5);
	});

	test("a saved candidate is listed only when one of the three holds it", () => {
		const gone = candidate(shortUrl(1), { gathered: false, saved: true });
		expect(page(input({ candidates: [gone] })).total).toBe(0);
		const found = page(
			input({
				candidates: [{ ...gone, candidate: { ...gone.candidate } }],
				datasets: [
					dataset("fixture-set", [
						row("youtube", short(1), { url: shortUrl(1), views: 3 }),
					]),
				],
			}),
		);
		expect(found.total).toBe(1);
		expect(found.rows[0]).toMatchObject({
			saved: true,
			dataset: { id: "fixture-set" },
		});
	});

	test("ids are the shelf's: a video, another link by its hash, and a row without a link by its dataset", () => {
		const tweet = "https://x.com/example/status/1000000000000000001";
		const data = input({
			datasets: [
				dataset("fixture-set", [
					row("x", "1000000000000000001", {
						url: "https://twitter.com/example/status/1000000000000000001?s=20",
						views: 1,
					}),
					row("reddit", "fixture1", { community: "r/fixture" }),
				]),
			],
			references: new Set([
				linkId("https://x.com/i/status/1000000000000000001"),
			]),
		});
		const found = page(data);
		expect(found.rows.map((r) => [r.id, r.url, r.saved, r.video])).toEqual([
			[
				linkId("https://x.com/i/status/1000000000000000001"),
				tweet,
				true,
				false,
			],
			["dataset:fixture-set:reddit:fixture1", null, false, false],
		]);
		expect(found.rows[1]?.creator).toBe("r/fixture");
		// a dataset's post alone is no candidate: it is kept through its dataset
		expect(found.rows.some((r) => r.candidate)).toBe(false);
	});

	test("of two datasets with one post the one collected later gives the row", () => {
		const post = (views: number) =>
			row("youtube", short(1), { url: shortUrl(1), views });
		const found = page(
			input({
				datasets: [
					dataset("fixture-old", [post(1)], { collected: at(40) }),
					dataset("fixture-new", [post(2)], { collected: at(4) }),
				],
			}),
		);
		expect(found.total).toBe(1);
		expect(found.rows[0]).toMatchObject({
			reaction: { count: 2, unit: "views", observed_at: at(4) },
			dataset: { id: "fixture-new" },
		});
	});
});

describe("reaction", () => {
	const rows = [
		row("youtube", short(1), { views: 0, likes: 4 }),
		row("reddit", "fixture2", { upvotes: 8, likes: 3 }),
		row("x", "3", { likes: 2 }),
		row("linkedin", "fixture4"),
	];

	test("views, else upvotes, else likes, with the unit; an unknown one is null and 0 stays 0", () => {
		const found = page(input({ datasets: [dataset("fixture-set", rows)] }));
		const reactions = Object.fromEntries(
			found.rows.map((r) => [r.platform, r.reaction]),
		);
		const seen = { observed_at: COLLECTED, ...bySet };
		expect(reactions).toEqual({
			youtube: { count: 0, unit: "views", ...seen },
			reddit: { count: 8, unit: "upvotes", ...seen },
			x: { count: 2, unit: "likes", ...seen },
			linkedin: null,
		});
	});

	test("one observation is taken whole: the candidate's, else its external one, else the dataset's", () => {
		const data = [
			dataset("fixture-set", [
				row("youtube", short(1), { url: shortUrl(1), views: 500 }),
			]),
		];
		const external = candidate(shortUrl(1));
		external.candidate.external = {
			metrics: { ...external.candidate.metrics, views: 90, observed_at: at(9) },
			evidence: { ...external.candidate.evidence, source: "fixture research" },
		};
		expect(
			page(input({ candidates: [external], datasets: data })).rows[0]?.reaction,
		).toEqual({
			count: 90,
			unit: "views",
			observed_at: at(9),
			external: true,
			source: "fixture research",
		});
		// the candidate's own likes are not replaced by the dataset's larger views
		expect(
			page(
				input({
					candidates: [candidate(shortUrl(1), { likes: 6 })],
					datasets: data,
				}),
			).rows[0]?.reaction,
		).toEqual({
			count: 6,
			unit: "likes",
			observed_at: at(1),
			external: true,
			source: "external-import",
		});
		expect(
			page(input({ candidates: [candidate(shortUrl(1))], datasets: data }))
				.rows[0]?.reaction,
		).toEqual({ count: 500, unit: "views", observed_at: COLLECTED, ...bySet });
	});

	test("a service's number names the service; any other is an 외부 관측 and names who saw it", () => {
		const of = (change: (c: DiscoveryCandidateView) => void) => {
			const one = candidate(shortUrl(1), { views: 1 });
			change(one.candidate);
			const found = page(input({ candidates: [one] })).rows[0]?.reaction;
			return [found?.external, found?.source];
		};
		const filled =
			(provider: string, fields: ("title" | "metrics")[], source = provider) =>
			(c: DiscoveryCandidateView) => {
				c.api_data = { provider, fetched_at: at(1), fields };
				c.evidence = { ...c.evidence, source };
			};
		const said = (source: string) => (c: DiscoveryCandidateView) => {
			c.evidence = { ...c.evidence, source };
		};
		// an API
		expect(of(filled("youtube-data-api", ["metrics"]))).toEqual([
			false,
			"youtube-data-api",
		]);
		expect(of(filled(INSTAGRAM_FOLLOW_PROVIDER, ["metrics"]))).toEqual([
			false,
			INSTAGRAM_FOLLOW_PROVIDER,
		]);
		// the provider that filled the numbers, whatever the evidence says
		expect(
			of(filled("youtube-data-api", ["metrics"], "a made-up research")),
		).toEqual([false, "youtube-data-api"]);
		// the channel feed
		expect(of(said(YOUTUBE_FEED_PROVIDER))).toEqual([
			false,
			YOUTUBE_FEED_PROVIDER,
		]);
		// an imported link, and a research whose title alone an API filled
		expect(of(() => {})).toEqual([true, "external-import"]);
		expect(
			of(filled("tiktok-oembed", ["title"], "a made-up\nresearch")),
		).toEqual([true, "a made-up research"]);
	});
});

describe("order", () => {
	const numbered = (platform: DatasetPlatform, n: number, o: RowOptions) =>
		row(platform, `${n}`, { text: `post ${n}`, ...o });

	test("a service with far larger numbers does not take the whole front", () => {
		const data = input({
			datasets: [
				dataset("fixture-set", [
					numbered("tiktok", 1, { views: 9_000_000 }),
					numbered("tiktok", 2, { views: 8_000_000 }),
					numbered("tiktok", 3, { views: 7_000_000 }),
					numbered("reddit", 4, { upvotes: 30 }),
					numbered("reddit", 5, { upvotes: 20 }),
					numbered("reddit", 6, {}),
				]),
			],
		});
		const found = page(data);
		// (rank + 0.5) / count: reddit 1/4, tiktok 1/6, ... the unknown one is not counted and comes last
		expect(found.rows.map((r) => r.title)).toEqual([
			"post 1",
			"post 4",
			"post 2",
			"post 5",
			"post 3",
			"post 6",
		]);
	});

	test("newest first, an unknown date last, equal values by id", () => {
		const found = page(
			input({
				datasets: [
					dataset("fixture-set", [
						numbered("tiktok", 1, { published: at(5) }),
						numbered("tiktok", 2, { published: null }),
						numbered("tiktok", 4, { published: at(1) }),
						numbered("tiktok", 3, { published: at(1) }),
					]),
				],
			}),
			{ sort: "newest" },
		);
		expect(found.rows.map((r) => r.title)).toEqual([
			"post 3",
			"post 4",
			"post 1",
			"post 2",
		]);
	});

	test("followed accounts and saved words come first, each section in its own order", () => {
		const data = input({
			candidates: [
				candidate(shortUrl(1), { views: 1, follow: true, title: "followed" }),
			],
			datasets: [
				dataset("fixture-set", [
					numbered("tiktok", 2, { views: 900, published: at(1) }),
					numbered("tiktok", 3, {
						views: 5,
						text: "a lantern",
						published: at(9),
					}),
					numbered("tiktok", 4, { views: 700, published: at(2) }),
				]),
			],
			words: ["lantern"],
		});
		const found = page(data);
		expect([found.first, found.total]).toEqual([2, 4]);
		expect(found.rows.map((r) => [r.title, r.first])).toEqual([
			// each is the only one of its service: the same place, told apart by id
			["a lantern", { words: ["lantern"] }],
			["followed", { follow: true }],
			["post 2", undefined],
			["post 4", undefined],
		]);
		const follow = page(data, { group: "follow" });
		expect([ids(follow), follow.first, follow.total]).toEqual([
			[shortId(1)],
			1,
			1,
		]);
		const word = page(data, { group: "word", word: "Lantern" });
		expect([word.first, word.total, word.rows[0]?.title]).toEqual([
			1,
			1,
			"a lantern",
		]);
	});
});

describe("words", () => {
	const data = input({
		datasets: [
			dataset("fixture-set", [
				row("tiktok", "1", { text: "Cutting  the\nbread" }),
				row("tiktok", "2", { text: "a haircut" }),
				row("tiktok", "3", { text: "jump-cut 3d" }),
				row("tiktok", "4", { text: "소금빵굽기" }),
				row("tiktok", "5", { author: "fixture_cutter" }),
				row("tiktok", "6", { community: "r/fixtureovens" }),
				row("tiktok", "7", {
					text: "plain",
					why: "cut 소금빵",
					topics: ["cut", "소금빵"],
				}),
				row("tiktok", "8", { text: "AI영상 만들기" }),
			]),
		],
	});
	const found = (q: string) =>
		page(data, { q })
			.rows.map((r) => r.id.split(":").at(-1))
			.sort();

	test("Latin letters and digits match from the start of a word, Hangul anywhere", () => {
		expect(found("cut")).toEqual(["1", "3", "5"]);
		expect(found("d")).toEqual([]);
		expect(found("3D")).toEqual(["3"]);
		expect(found("빵")).toEqual(["4"]);
		expect(found("fixtureovens")).toEqual(["6"]);
		expect(found("ai영상")).toEqual(["8"]);
		expect(found("영상")).toEqual(["8"]);
	});

	test("all words must be there; case and runs of space do not count", () => {
		expect(found("  CUTTING   bread ")).toEqual(["1"]);
		expect(found("cutting haircut")).toEqual([]);
	});

	test("the dataset's own reading is not searched", () => {
		expect(found("소금빵")).toEqual(["4"]);
	});

	test("the candidates of a search made with that word are its posts too", () => {
		const searched = input({
			candidates: [
				candidate(shortUrl(1), { queries: ["#Lantern"] }),
				candidate(shortUrl(2)),
			],
			words: ["lantern"],
		});
		expect(ids(page(searched, { q: "lantern" }))).toEqual([shortId(1)]);
		expect(ids(page(searched, { group: "word", word: "lantern" }))).toEqual([
			shortId(1),
		]);
		expect(page(searched).rows[0]?.first).toEqual({ words: ["lantern"] });
	});

	test("a candidate's link is not its text when it has no title", () => {
		expect(
			page(input({ candidates: [candidate(shortUrl(1))] }), { q: "shorts" })
				.total,
		).toBe(0);
	});
});

describe("filters", () => {
	test("a period counts whole days back from today and drops a post without a date", () => {
		const post = (n: number, published: string | null) =>
			row("tiktok", `${n}`, { published });
		const data = input({
			datasets: [
				dataset("fixture-set", [
					post(1, "2026-06-23"),
					post(2, "2026-06-22T23:59:59Z"),
					post(3, "2026-06-30T23:00:00Z"),
					post(4, null),
					post(5, "2026-05-31"),
				]),
			],
		});
		const found = (days: string) =>
			page(data, { days, sort: "newest" }).rows.map((r) =>
				r.id.split(":").at(-1),
			);
		expect(found("7")).toEqual(["3", "1"]);
		expect(found("30")).toEqual(["3", "1", "2", "5"]);
		expect(page(data).total).toBe(5);
	});

	test("a creator is the whole name of the maker or the community, with or without a service", () => {
		const data = input({
			candidates: [candidate(shortUrl(1), { creator: "Fixture Maker" })],
			datasets: [
				dataset("fixture-set", [
					row("reddit", "fixture1", {
						author: "fixture maker",
						community: "r/fixture",
					}),
					row("tiktok", "2", { author: "fixture maker two" }),
				]),
			],
		});
		expect(page(data, { creator: "FIXTURE MAKER" }).total).toBe(2);
		expect(page(data, { creator: "r/fixture" }).total).toBe(1);
		expect(
			page(data, { creator: "fixture maker", platform: "youtube" }).total,
		).toBe(1);
	});

	test("what is not a known value is refused", () => {
		for (const params of [
			{ group: "other" },
			{ group: "word" },
			{ group: "word", word: "absent" },
			{ word: "lantern" },
			{ sort: "rank" },
			{ days: "14" },
			{ platform: "facebook" },
			{ limit: "0" },
			{ limit: "101" },
			{ offset: "-1" },
		] as Record<string, string>[])
			expect(() =>
				browseQuery(new URLSearchParams(params), ["lantern"]),
			).toThrow();
		expect(browseQuery(new URLSearchParams("q=&days="), [])).toEqual({
			group: "all",
			word: null,
			q: null,
			creator: null,
			platform: null,
			days: null,
			sort: "reaction",
			offset: 0,
			limit: 24,
		});
	});
});

/** A small seeded generator, so a failure repeats. */
// a search's own results are drawn as the cards of the list are (#2660)
test("a candidate alone is the row the list gives it", () => {
	const one = candidate(shortUrl(1), {
		views: 1200,
		title: "fixture title",
		creator: "fixture maker",
		published_at: at(3),
		thumbnail_url: "https://i.ytimg.com/vi/fixture0001/hqdefault.jpg",
		saved: true,
	});
	const [listed] = page(input({ candidates: [one] })).rows;
	expect(candidateRow(one.candidate)).toEqual(listed as BrowseRow);
});

function random(seed: number) {
	let state = seed;
	const next = () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
	return {
		int: (n: number) => Math.floor(next() * n),
		one: <T>(list: readonly T[]): T =>
			list[Math.floor(next() * list.length)] as T,
		chance: (p: number) => next() < p,
	};
}

test("each button's number is the total after pressing it, and the pages add up to the whole list", () => {
	const pick = random(2837);
	const words = ["lantern", "소금", "cut oven"];
	const texts = [
		"lantern light",
		"소금빵",
		"cutting near the oven",
		"haircut",
		"nothing here",
	];
	const makers = ["fixture_a", "fixture_b", null];
	const date = () => (pick.chance(0.15) ? null : at(pick.int(120)));
	const count = () => (pick.chance(0.25) ? null : pick.int(40));
	const platforms = ["youtube", "tiktok", "reddit"] as const;
	const source = (platform: DatasetPlatform, n: number) =>
		platform === "youtube" ? short(n) : `${n}`;
	const made = (from: number, to: number) =>
		Array.from({ length: to - from }, (_, i) => {
			const platform = pick.one(platforms);
			const n = from + i;
			return row(platform, source(platform, n), {
				url: platform === "youtube" && pick.chance(0.8) ? shortUrl(n) : null,
				author: pick.one(makers),
				text: pick.one(texts),
				published: date(),
				views: platform === "reddit" ? null : count(),
				upvotes: platform === "reddit" ? count() : null,
			});
		});
	const data = input({
		candidates: Array.from({ length: 60 }, () =>
			candidate(shortUrl(pick.int(200)), {
				views: count(),
				creator: pick.one(makers),
				title: pick.one(texts),
				published_at: date(),
				follow: pick.chance(0.3),
				gathered: pick.chance(0.8),
				queries: pick.chance(0.2) ? [pick.one(words)] : [],
			}),
		),
		datasets: [
			dataset("fixture-a", made(0, 150)),
			dataset("fixture-b", made(100, 220), { collected: at(10) }),
		],
		words,
	});
	const maybe = (key: string, value: string) =>
		pick.chance(0.3) ? { [key]: value } : {};
	let nonEmpty = 0;
	for (let round = 0; round < 300; round++) {
		const rest = {
			...maybe("q", pick.one(["cut", "소금", "lantern", "oven"])),
			...maybe("creator", pick.one(["fixture_a", "FIXTURE_B"])),
			...maybe("days", pick.one(["7", "30", "90"])),
			...maybe("sort", pick.one(["reaction", "newest"])),
		};
		const group = pick.one([
			{},
			{ group: "follow" },
			...words.map((word) => ({ group: "word", word })),
		]) as Record<string, string>;
		const platform = maybe("platform", pick.one(platforms)) as Record<
			string,
			string
		>;
		const shown = page(data, { ...rest, ...group, ...platform, limit: "100" });
		if (shown.total > 0) nonEmpty++;
		const total = (params: Record<string, string>) => page(data, params).total;
		expect(shown.groups.all).toBe(total({ ...rest, ...platform }));
		expect(shown.groups.follow).toBe(
			total({ ...rest, ...platform, group: "follow" }),
		);
		expect(shown.groups.words).toEqual(
			words.map((word) => ({
				word,
				count: total({ ...rest, ...platform, group: "word", word }),
			})),
		);
		for (const { id, count: shownCount } of shown.platforms)
			expect(total({ ...rest, ...group, platform: id })).toBe(shownCount);
		expect(shown.platforms.reduce((sum, p) => sum + p.count, 0)).toBe(
			total({ ...rest, ...group }),
		);
		const whole: string[] = [];
		for (let offset = 0; offset < shown.total; offset += 100)
			whole.push(
				...ids(
					page(data, {
						...rest,
						...group,
						...platform,
						limit: "100",
						offset: `${offset}`,
					}),
				),
			);
		expect(whole.length).toBe(shown.total);
		expect(new Set(whole).size).toBe(shown.total);
		const size = 1 + pick.int(17);
		const stepped: string[] = [];
		for (let offset = 0; offset < shown.total; offset += size)
			stepped.push(
				...ids(
					page(data, {
						...rest,
						...group,
						...platform,
						limit: `${size}`,
						offset: `${offset}`,
					}),
				),
			);
		expect(stepped).toEqual(whole);
	}
	// the run is not a run over empty answers
	expect(nonEmpty).toBeGreaterThan(150);
});

describe("one post", () => {
	const tweet = "https://x.com/example/status/1000000000000000001";
	const tweetId = linkId("https://x.com/i/status/1000000000000000001");
	const data = input({
		candidates: [
			candidate(shortUrl(1), {
				title: "a searched video",
				queries: ["lantern"],
			}),
			candidate(shortUrl(2), { title: "a followed video", follow: true }),
			candidate(shortUrl(3), { saved: true, gathered: false }),
		],
		datasets: [
			dataset("fixture-set", [
				row("x", "1000000000000000001", {
					url: tweet,
					text: "first line\nsecond line",
					why: "words of the reading",
					topics: ["a-topic-of-the-reading"],
				}),
				row("reddit", "fixture1", { text: "a post without a link" }),
			]),
		],
		words: ["lantern"],
	});

	test("is the row of the list with its whole text, by the id of the list", () => {
		for (const listed of page(data, { limit: "100" }).rows) {
			const { text, ...rest } = browsePost(data, listed.id) as NonNullable<
				ReturnType<typeof browsePost>
			>;
			expect(rest).toEqual(listed);
			expect(typeof text).toBe("string");
		}
		expect(browsePost(data, tweetId)?.text).toBe("first line\nsecond line");
		expect(browsePost(data, "dataset:fixture-set:reddit:fixture1")?.text).toBe(
			"a post without a link",
		);
		// a candidate holds no body: its title is what there is of its words
		expect(browsePost(data, shortId(1))).toMatchObject({
			title: "a searched video",
			text: "",
			first: { words: ["lantern"] },
		});
		expect(browsePost(data, shortId(2))?.first).toEqual({ follow: true });
	});

	test("an id the list does not have is nothing, and the source's reading is never told", () => {
		expect(browsePost(data, shortId(9))).toBeUndefined();
		// saved, but held by no search, account or dataset
		expect(browsePost(data, shortId(3))).toBeUndefined();
		expect(browsePost(data, "x:1000000000000000001")).toBeUndefined();
		expect(JSON.stringify(browsePost(data, tweetId))).not.toContain("reading");
	});
});

describe("saved words", () => {
	test("a word is added at the end, once whatever its case and spaces, twenty at most", () => {
		expect(withWord(["lantern"], "  Cut   Oven ")).toEqual([
			"lantern",
			"Cut Oven",
		]);
		expect(withWord(["Cut Oven"], "cut  oven")).toEqual(["Cut Oven"]);
		expect(() => withWord([], "   ")).toThrow();
		expect(() => withWord([], "가".repeat(41))).toThrow();
		expect(withWord([], "가".repeat(40))).toHaveLength(1);
		const full = Array.from({ length: 20 }, (_, i) => `word ${i}`);
		expect(() => withWord(full, "one more")).toThrow();
		expect(withWord(full, "WORD 3")).toEqual(full);
		expect(withoutWord(["a b", "c"], " A  B")).toEqual(["c"]);
		expect(withoutWord(["c"], "absent")).toEqual(["c"]);
	});

	test("only the words that have the shape are read", () => {
		expect(
			readBrowseWords([
				"lantern",
				3,
				"",
				"x".repeat(41),
				"LANTERN",
				null,
				"빵",
			]),
		).toEqual(["lantern", "빵"]);
		expect(readBrowseWords("lantern")).toEqual([]);
		expect(readBrowseWords(undefined)).toEqual([]);
		expect(
			readBrowseWords(Array.from({ length: 30 }, (_, i) => `w${i}`)),
		).toHaveLength(20);
	});
});
