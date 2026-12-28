// `discover browse` and `discover words` as a chat gets them (#2837): which conversation has the commands, that a chat
// cannot change the words, and what is left of the CLI's answer for the model. Invented links, words and numbers only.
// The whole way through a daemon is in reference-browse.test.ts.
import { expect, test } from "bun:test";
import { piAgentActionLabel, piCliActivity } from "@fishcut/core/agent";
import {
	BROWSE_ANSWER_CHARS,
	browseChatAnswer,
	postChatAnswer,
	wordsChatAnswer,
} from "../src/pi-discover-browse.ts";
import {
	isChannelNumbersCall,
	productionCliHelp,
	runProductionCli,
	runWorkspaceCli,
} from "../src/pi-production-cli.ts";

/** A project is never reached by these calls: each is answered before the CLI is started. */
const nowhere = { id: "p", dir: "/nonexistent", doc: {} } as Parameters<
	typeof runProductionCli
>[0];
const call = (
	argv: string[],
	onThisComputer: boolean,
	readsChannelNumbers: boolean,
) =>
	runProductionCli(
		nowhere,
		"/nonexistent.sock",
		argv,
		undefined,
		undefined,
		undefined,
		onThisComputer,
		() => readsChannelNumbers,
	) as Promise<{ ok: boolean; code?: string; help?: string }>;
const USAGE = [
	"discover browse [--word VALUE] [--follow] [--q VALUE] [--creator VALUE] [--platform VALUE] [--days VALUE] [--sort VALUE] [--limit VALUE]",
	"discover words",
	"discover post <id>",
];

test("only a conversation of this computer about its own video has the commands", async () => {
	for (const usage of USAGE) {
		expect(productionCliHelp(true).split("\n")).toContain(usage);
		for (const help of [
			productionCliHelp(false),
			productionCliHelp(true, false),
		])
			expect(help).not.toContain(usage);
	}
	for (const argv of [
		["discover", "browse"],
		["discover", "words"],
		["discover", "post", "youtube:aaaaaaaaaaa"],
	]) {
		expect(await call(argv, false, true)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
		expect(await call(argv, true, false)).toMatchObject({
			ok: false,
			code: "channel_numbers_not_available_here",
		});
	}
	const start = (await runWorkspaceCli("/nonexistent.sock", [])) as {
		help: string;
	};
	for (const usage of USAGE) expect(start.help.split("\n")).toContain(usage);
});

test("a chat reads the words and cannot change them; an unknown value is refused", async () => {
	for (const argv of [
		["discover", "words", "add", "lantern"],
		["discover", "words", "remove", "lantern"],
		["discover", "browse", "--platform", "facebook"],
		["discover", "browse", "--days", "14"],
		["discover", "browse", "--sort", "views"],
		["discover", "browse", "--offset", "24"],
		["discover", "browse", "--params", "{}"],
		["discover", "browse", "lantern"],
		["discover", "post"],
		["discover", "post", "--project"],
		["discover", "post", "youtube:aaaaaaaaaaa", "extra"],
		["discover", "post", "youtube:aaaaaaaaaaa", "--params", "{}"],
	])
		expect([argv, await runWorkspaceCli("/nonexistent.sock", argv)]).toEqual([
			argv,
			expect.objectContaining({ ok: false, code: "production_cli_error" }),
		]);
});

test("the calls are named, and known as reading what is the person's own", () => {
	for (const argv of [
		["discover", "browse", "--follow"],
		["discover", "words"],
		["discover", "post", "link:00000000000000aa"],
	]) {
		expect(piCliActivity(argv)).toBe("reference_browse");
		// so that an earlier answer is not replayed to a turn from another device
		expect(isChannelNumbersCall(argv)).toBe(true);
	}
	expect(
		piAgentActionLabel({ tool: "fishcut_cli", operation: "reference_browse" }),
	).toBe("둘러보기 읽기");
});

/** Marks what went through the cleaner. */
const marked = (text: string, limit: number) => `~${text.slice(0, limit)}`;
const row = (n: number, over: Record<string, unknown> = {}) => ({
	id: `youtube:fixture${String(n).padStart(4, "0")}`,
	platform: "youtube",
	url: `https://www.youtube.com/shorts/fixture${String(n).padStart(4, "0")}`,
	creator: "Fixture Maker",
	title: "a made-up title",
	published_at: "2026-05-01",
	reaction: {
		count: 12,
		unit: "views",
		observed_at: "2026-05-02T00:00:00.000Z",
		external: false,
		source: "youtube-data-api",
	},
	preview: { kind: "image", url: "/api/discover/candidates/x/thumbnail" },
	first: { follow: true, words: ["lantern"] },
	saved: false,
	dataset: { id: "fixture-set", row: "youtube:fixture0001" },
	video: true,
	...over,
});
const page = (rows: unknown[]) => ({
	ok: true,
	rows,
	offset: 0,
	limit: 100,
	total: rows.length,
	first: 1,
	groups: {
		all: rows.length,
		follow: 1,
		words: [{ word: "lantern", count: 1 }],
	},
	platforms: [{ id: "youtube", count: rows.length }],
});

test("the answer keeps what a chat needs, other people's words cleaned and no address of this computer", () => {
	const got = browseChatAnswer(
		page([
			row(1),
			row(2, {
				id: "dataset:fixture-set:reddit:fixture1",
				platform: "reddit",
				url: "https://www.reddit.com/r/example?share_id=abc",
				reaction: null,
				first: undefined,
				published_at: null,
				dataset: undefined,
			}),
		]),
		marked,
	) as { rows: Record<string, unknown>[] } & Record<string, unknown>;
	expect(got).toMatchObject({
		ok: true,
		total: 2,
		shown: 2,
		first: 1,
		groups: { all: 2, follow: 1, words: [{ word: "~lantern", count: 1 }] },
		platforms: [{ id: "youtube", count: 2 }],
	});
	expect(got.rows[0]).toEqual({
		id: "youtube:fixture0001",
		platform: "youtube",
		url: "https://www.youtube.com/shorts/fixture0001",
		creator: "~Fixture Maker",
		title: "~a made-up title",
		published_at: "2026-05-01",
		reaction: {
			count: 12,
			unit: "views",
			observed_at: "2026-05-02T00:00:00.000Z",
			external: false,
			source: "~youtube-data-api",
		},
		first: { follow: true, words: ["~lantern"] },
		saved: false,
		video: true,
		dataset: { id: "fixture-set", row: "youtube:fixture0001" },
	});
	// whose number: an 외부 관측 says so with its source's name, and one that does not say is not read as a service's
	const seen = browseChatAnswer(
		page([
			row(4, {
				reaction: { count: 3, external: true, source: "Fixture Source" },
			}),
			row(5, { reaction: { count: 3 } }),
		]),
		marked,
	) as { rows: { reaction: Record<string, unknown> }[] };
	expect(seen.rows.map((r) => r.reaction)).toEqual([
		{ count: 3, external: true, source: "~Fixture Source" },
		{ count: 3, external: true },
	]);
	// a title nobody gave is the link: it is not told as one
	const untitled = browseChatAnswer(
		page([row(3, { title: row(3).url })]),
		marked,
	) as { rows: Record<string, unknown>[] };
	expect(untitled.rows[0]).not.toHaveProperty("title");
	// a link the shelf does not keep loses its query
	expect(got.rows[1]).toMatchObject({
		url: "https://www.reddit.com/r/example",
		reaction: null,
	});
	expect(JSON.stringify(got)).not.toContain("/api/");
	expect(
		wordsChatAnswer({ ok: true, words: ["cut oven", 3, ""] }, marked),
	).toEqual({ ok: true, words: ["~cut oven"] });
});

test("one post keeps its whole text, cleaned, and says when it is cut", () => {
	const got = postChatAnswer(
		{ ok: true, ...row(1), text: "first\nsecond" },
		marked,
	) as { ok: boolean; post: Record<string, unknown>; cut?: string };
	expect(got.ok).toBe(true);
	expect(got.post).toMatchObject({
		id: "youtube:fixture0001",
		title: "~a made-up title",
		text: "~first\nsecond",
	});
	expect(got.post).not.toHaveProperty("preview");
	expect(got.cut).toBeUndefined();
	const long = postChatAnswer(
		{ ok: true, ...row(1), text: "\n가".repeat(5_000) },
		(text, limit) => text.slice(0, limit),
	) as { post: { text: string }; cut: string };
	expect(JSON.stringify(long).length).toBeLessThanOrEqual(BROWSE_ANSWER_CHARS);
	expect(long.post.text.length).toBeGreaterThan(5_000);
	expect(long.cut).toContain("Shortened");
});

test("a long answer drops whole posts and says how many are told", () => {
	const got = browseChatAnswer(
		page(
			Array.from({ length: 100 }, (_, i) =>
				row(i, { title: "가".repeat(200) }),
			),
		),
		(text) => text,
	) as { shown: number; total: number; rows: unknown[]; cut: string };
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(BROWSE_ANSWER_CHARS);
	expect(got.shown).toBe(got.rows.length);
	expect(got.shown).toBeGreaterThan(0);
	expect(got.shown).toBeLessThan(100);
	expect(got.total).toBe(100);
	expect(got.cut).toContain("Shortened");
});
