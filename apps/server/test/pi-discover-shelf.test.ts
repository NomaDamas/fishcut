// `discover shelf` as a chat gets it (#2827): which conversation has the command, and what is left of the CLI's answer for
// the model. Invented links, words and numbers only. The whole way through a daemon is in reference-shelf.test.ts.
import { expect, test } from "bun:test";
import { piAgentActionLabel, piCliActivity } from "@fishcut/core/agent";
import {
	SHELF_ANSWER_CHARS,
	shelfChatAnswer,
} from "../src/pi-discover-shelf.ts";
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
const USAGE =
	"discover shelf [--state VALUE] [--sort VALUE] [--platform VALUE] [--limit VALUE]";

test("only a conversation of this computer about its own video has the command", async () => {
	expect(productionCliHelp(true)).toContain(USAGE);
	for (const help of [productionCliHelp(false), productionCliHelp(true, false)])
		expect(help).not.toContain("discover shelf");
	// a device's conversation: the command is not one of its commands
	expect(await call(["discover", "shelf"], false, true)).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	expect(
		(await call(["discover", "shelf", "--help"], false, true)).help,
	).toBeUndefined();
	// an 분석 프로젝트's conversation: refused with the reason
	expect(await call(["discover", "shelf"], true, false)).toMatchObject({
		ok: false,
		code: "channel_numbers_not_available_here",
	});
	const start = (await runWorkspaceCli("/nonexistent.sock", [])) as {
		help: string;
	};
	expect(start.help.split("\n")).toContain(USAGE);
});

test("a value or an option that is not one of them is refused before the CLI starts", async () => {
	for (const extra of [
		["--state", "old"],
		["--sort", "published"],
		["--platform", "vimeo"],
		["--params", "{}"],
		["--bogus", "1"],
		["extra"],
	])
		expect(
			await runWorkspaceCli("/nonexistent.sock", [
				"discover",
				"shelf",
				...extra,
			]),
		).toMatchObject({ ok: false, code: "production_cli_error" });
	// no other discover command came with it
	for (const argv of [
		["discover", "saved"],
		["discover", "save", "youtube:aaaaaaaaaaa"],
	])
		expect(await runWorkspaceCli("/nonexistent.sock", argv)).toMatchObject({
			ok: false,
			code: "project_required",
		});
});

test("the call is named for what it does and known as one that reads channel numbers", () => {
	const argv = ["discover", "shelf", "--state", "unused"];
	expect(piCliActivity(argv)).toBe("reference_shelf");
	expect(
		piAgentActionLabel({ tool: "fishcut_cli", operation: "reference_shelf" }),
	).toBe("레퍼런스 보관함 읽기");
	// so that an earlier answer is not replayed to a turn from another device
	expect(isChannelNumbersCall(argv)).toBe(true);
	expect(isChannelNumbersCall(["discover", "saved"])).toBe(false);
});

/** Marks what went through the cleaner. */
const marked = (text: string, limit: number) => `~${text.slice(0, limit)}`;
const made = (n: number) => ({
	key: "0123456789abcdef",
	post: `instagram:p-${n}`,
	project_id: "prj_invented",
	title: `video ${n}`,
	posted: true,
	views: n,
	multiple: 1.5,
	tone: "high",
	picture: "/api/publishing/pictures/invented.jpg",
	published_at: "2026-05-01T00:00:00.000Z",
});
type Told = {
	ok: boolean;
	total: number;
	shown: number;
	cut?: string;
	entries: (Record<string, unknown> & {
		url?: string;
		made: Record<string, unknown>[];
		made_total?: number;
	})[];
};

test("the model is told ids, links and cleaned words, and nothing of this computer", () => {
	const got = shelfChatAnswer(
		{
			ok: true,
			total: 2,
			shown: 2,
			entries: [
				{
					id: "youtube:aaaaaaaaaaa",
					url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
					platform: "youtube",
					title: "a title",
					creator: "a creator",
					added_at: "2026-05-02T00:00:00.000Z",
					candidate: {
						saved: true,
						user_notes: "a note",
						styles: ["a-style"],
						url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
						thumbnail_url: "https://pictures.example.com/a.jpg",
						interpretation: "not told",
						preview: { kind: "image", url: "/api/discover/thumbnails/a" },
					},
					preview: { kind: "video", url: "/api/projects/x/media/ref0" },
					made: [made(7)],
				},
				{
					id: "link:0123456789abcdef",
					url: "https://files.example.com/watch/clip?sig=abc#part",
					platform: null,
					title: null,
					creator: null,
					added_at: null,
					made: [{ key: "k", title: "draft", posted: false }],
				},
			],
		},
		marked,
	) as unknown as Told;
	expect(got).toEqual({
		ok: true,
		total: 2,
		shown: 2,
		entries: [
			{
				id: "youtube:aaaaaaaaaaa",
				url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
				platform: "youtube",
				title: "~a title",
				creator: "~a creator",
				added_at: "2026-05-02T00:00:00.000Z",
				saved: true,
				notes: "~a note",
				styles: ["a-style"],
				made: [
					{
						title: "~video 7",
						posted: true,
						views: 7,
						multiple: 1.5,
						tone: "high",
						published_at: "2026-05-01T00:00:00.000Z",
						post: "instagram:p-7",
						project_id: "prj_invented",
					},
				],
			},
			{
				id: "link:0123456789abcdef",
				url: "https://files.example.com/watch/clip",
				made: [{ title: "~draft", posted: false }],
			},
		],
	});
});

test("a long shelf loses whole references and says how many of how many are left", () => {
	const entries = Array.from({ length: 200 }, (_, i) => ({
		id: `link:${String(i).padStart(16, "0")}`,
		url: `https://videos.example.com/${i}`,
		platform: null,
		title: "word ".repeat(60),
		creator: null,
		added_at: null,
		made: [],
	}));
	const got = shelfChatAnswer(
		{ ok: true, total: 500, shown: 200, entries },
		marked,
	) as unknown as Told;
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(SHELF_ANSWER_CHARS);
	expect(got.total).toBe(500);
	expect(got.shown).toBe(got.entries.length);
	expect(got.shown).toBeGreaterThan(20);
	expect(got.shown).toBeLessThan(200);
	expect(got.entries[0]?.url).toBe("https://videos.example.com/0");
	expect(got.cut).toContain("Shortened to fit");
});

test("one reference with very many videos keeps the first of them and says how many there are", () => {
	const got = shelfChatAnswer(
		{
			ok: true,
			total: 1,
			shown: 1,
			entries: [
				{
					id: "youtube:aaaaaaaaaaa",
					url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
					platform: "youtube",
					made: Array.from({ length: 300 }, (_, i) => made(300 - i)),
				},
			],
		},
		marked,
	) as unknown as Told;
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(SHELF_ANSWER_CHARS);
	expect(got.shown).toBe(1);
	expect(got.entries[0]?.made_total).toBe(300);
	expect(got.entries[0]?.made.length).toBeGreaterThan(20);
	expect(got.entries[0]?.made[0]?.views).toBe(300);
	expect(got.cut).toContain("made_total");
});
