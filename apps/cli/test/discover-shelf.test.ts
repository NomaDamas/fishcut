// `discover shelf` (#2827): what the command asks, keeps and prints of the daemon's shelf. Invented links and numbers
// only; the matching itself is core discovery/shelf.ts and the route apps/server/src/reference-shelf.ts.
import { describe, expect, test } from "bun:test";
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import { CliFailure } from "../src/client.ts";
import {
	SHELF_LIMIT,
	shelfAnswer,
	shelfQuestion,
	shelfText,
} from "../src/discover-shelf.ts";

/** Noon, so the local day is the same in every time zone. */
const at = (day: string) => `${day}T12:00:00.000Z`;
const entry = (id: string, over: Partial<ShelfEntry> = {}): ShelfEntry => ({
	id,
	url: `https://videos.example.com/${id}`,
	platform: null,
	title: null,
	creator: null,
	added_at: null,
	made: [],
	...over,
});
const entries: ShelfEntry[] = [
	entry("youtube:aaaaaaaaaaa", {
		url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
		platform: "youtube",
		title: "Paper lantern tour",
		creator: "Invented Studio",
		added_at: at("2026-05-03"),
	}),
	entry("link:00000000000000aa", {
		url: "https://x.com/example/status/1",
		platform: "x",
		title: "A thread of lanterns",
		added_at: at("2026-05-02"),
		made: [
			{ key: "k1", post: "tiktok:p1", title: "Small cut", posted: true },
			{ key: "k2", title: "Draft cut", posted: false },
		],
	}),
	entry("instagram:fixtureReel1", {
		url: "https://www.instagram.com/reel/fixtureReel1/",
		platform: "instagram",
		creator: "invented.account",
		added_at: at("2026-05-01"),
		made: [
			{
				key: "k3",
				post: "instagram:p3",
				title: "Big cut",
				posted: true,
				views: 45678,
			},
		],
	}),
	entry("link:00000000000000bb"),
];

const ask = (values: Record<string, unknown> = {}, rest: string[] = []) =>
	shelfAnswer(entries, shelfQuestion(values, rest));
const ids = (values: Record<string, unknown>) =>
	ask(values).entries.map((e) => e.id);
const refusal = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		if (error instanceof CliFailure) return error.error;
		throw error;
	}
	throw new Error("expected a refusal");
};

describe("the question", () => {
	test("without options is the whole shelf as the daemon orders it", () => {
		expect(ask()).toEqual({ ok: true, total: 4, shown: 4, entries });
	});

	test("keeps a state or a service, orders by views and cuts to a limit", () => {
		expect(ids({ state: "unused" })).toEqual([
			"youtube:aaaaaaaaaaa",
			"link:00000000000000bb",
		]);
		expect(ids({ state: "posted" })).toEqual([
			"link:00000000000000aa",
			"instagram:fixtureReel1",
		]);
		expect(ids({ state: "unposted" })).toEqual([]);
		expect(ids({ platform: "x" })).toEqual(["link:00000000000000aa"]);
		expect(ids({ sort: "views" })[0]).toBe("instagram:fixtureReel1");
		expect(ids({ sort: "added" })).toEqual(entries.map((e) => e.id));
		const first = ask({ limit: "1" });
		expect([first.total, first.shown, first.entries.length]).toEqual([4, 1, 1]);
	});

	test("lists a set number unless --limit says otherwise", () => {
		const many = Array.from({ length: SHELF_LIMIT + 3 }, (_, i) =>
			entry(`link:${i}`),
		);
		const got = shelfAnswer(many, shelfQuestion({}, []));
		expect([got.total, got.shown]).toEqual([SHELF_LIMIT + 3, SHELF_LIMIT]);
		expect(shelfText(got, shelfQuestion({}, []))).toContain(
			`showing ${SHELF_LIMIT} of ${SHELF_LIMIT + 3} references (--limit N for more)`,
		);
	});

	for (const [values, rest, said] of [
		[{ state: "old" }, [], "unused, unposted or posted"],
		[{ sort: "published" }, [], "added or views"],
		[{ platform: "vimeo" }, [], "youtube, instagram, tiktok"],
		[{ limit: "0" }, [], "--limit"],
		[{ limit: "three" }, [], "--limit"],
		[{ period: "week" }, [], "--period"],
		[{ params: "{}" }, [], "--params"],
		[{ channel: "a" }, [], "--channel"],
		[{}, ["x"], "takes no argument"],
	] as const)
		test(`refuses ${JSON.stringify(values)} ${rest.join(" ")}`, () => {
			const error = refusal(() => shelfQuestion(values, [...rest]));
			expect(error.code).toBe("usage");
			expect(error.message).toContain(said);
		});
});

describe("the text", () => {
	const text = (values: Record<string, unknown> = {}) =>
		shelfText(ask(values), shelfQuestion(values, [])).split("\n");

	test("is a line per reference, its videos below, and how many", () => {
		expect(text()).toEqual([
			"References, newest added first",
			"2026-05-03  YouTube  Invented Studio  Paper lantern tour  https://www.youtube.com/watch?v=aaaaaaaaaaa",
			"2026-05-02  X  A thread of lanterns  https://x.com/example/status/1",
			"  views ?       Small cut",
			"  아직 안 올림  Draft cut",
			"2026-05-01  Instagram  invented.account  https://www.instagram.com/reel/fixtureReel1/",
			"  views 45678   Big cut",
			"-  https://videos.example.com/link:00000000000000bb",
			"4 references",
		]);
	});

	test("names what was asked for", () => {
		expect(
			text({ state: "posted", platform: "x", sort: "views", limit: "1" })[0],
		).toBe("References, state posted, X, most views first");
		expect(text({ state: "unposted" })).toEqual([
			"References, state unposted, newest added first",
			"0 references",
		]);
		expect(text({ limit: "1" }).at(-1)).toBe(
			"showing 1 of 4 references (--limit N for more)",
		);
	});

	test("shows the id of a candidate whose link is gone, and lets no control character through", () => {
		const gone = [
			entry("tiktok:123", {
				url: "",
				platform: "tiktok",
				title: "Gone\u001b[2J video",
				creator: "a\nb",
			}),
		];
		const got = shelfText(
			shelfAnswer(gone, shelfQuestion({}, [])),
			shelfQuestion({}, []),
		).split("\n");
		expect(got[1]).toBe("-  TikTok  a b  Gone [2J video  (tiktok:123)");
		expect(got).toHaveLength(3);
	});
});
