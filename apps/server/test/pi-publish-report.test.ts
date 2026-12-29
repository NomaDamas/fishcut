// `publish report` as a chat gets it (#2685): which conversation has the command, and what is left of the CLI's answer
// for the model. Invented channels and numbers only (apps/web/test/metrics-fixture.ts).
import { expect, test } from "bun:test";
import { piAgentActionLabel, piCliActivity } from "@fishcut/core/agent";
import {
	publishReport,
	type ReportValues,
	reportQuestion,
} from "../../cli/src/publish-report.ts";
import { metricsFixture } from "../../web/test/metrics-fixture.ts";
import {
	isChannelNumbersCall,
	productionCliHelp,
	runProductionCli,
	runWorkspaceCli,
} from "../src/pi-production-cli.ts";
import {
	publishReportAnswer,
	publishVideosAnswer,
	REPORT_ANSWER_CHARS,
} from "../src/pi-publish-report.ts";

const NOW = Date.parse("2026-06-15T12:00:00Z");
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

test("only a conversation of this computer about its own video has the command", async () => {
	expect(productionCliHelp(true)).toContain(
		"publish report [--channel VALUE] [--days VALUE] [--tone VALUE] [--video VALUE] [--sort VALUE] [--limit VALUE]",
	);
	for (const help of [productionCliHelp(false), productionCliHelp(true, false)])
		expect(help).not.toContain("publish report");
	expect((await call([], true, false)).help).not.toContain("publish report");

	// a device's conversation: the command is not one of its commands
	expect(await call(["publish", "report"], false, true)).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	// an 분석 프로젝트's conversation: refused with the reason
	expect(await call(["publish", "report"], true, false)).toMatchObject({
		ok: false,
		code: "channel_numbers_not_available_here",
	});
});

test("the start window's conversation has only the commands that need no project", async () => {
	const help = (await runWorkspaceCli("/nonexistent.sock", [])) as {
		help: string;
	};
	const listed = help.help.split("\n").slice(0, -1);
	expect(listed).toEqual([
		"create --edition --post <post> [--name VALUE] [--without-draft-changes]",
		expect.stringMatching(/^publish report /),
		"publish join <post> <post>",
		"publish apart <post>",
		"publish regroup <post>",
		"discover shelf [--state VALUE] [--sort VALUE] [--platform VALUE] [--limit VALUE]",
		"discover browse [--word VALUE] [--follow] [--q VALUE] [--creator VALUE] [--platform VALUE] [--days VALUE] [--sort VALUE] [--limit VALUE]",
		"discover words",
		"discover post <id>",
	]);
	// what needs no project is this computer's only: a device's project conversation has none of it
	for (const line of listed)
		expect(productionCliHelp(false).split("\n")).not.toContain(line);
	for (const argv of [["show"], ["apply", "{}"], ["create", "--lang", "en"]])
		expect(await runWorkspaceCli("/nonexistent.sock", argv)).toMatchObject({
			ok: false,
			code: "project_required",
		});
	// a value that is not one of the command's is refused before the CLI is started
	expect(
		await runWorkspaceCli("/nonexistent.sock", [
			"publish",
			"report",
			"--days",
			"14",
		]),
	).toMatchObject({ ok: false, code: "production_cli_error" });
});

test("one command's --help is told only where the command is (#2685)", async () => {
	const help = (await call(["publish", "report", "--help"], true, true)).help;
	expect(help).toContain("Usage: publish report [--channel VALUE]");
	expect(help).toContain("Example: publish report --days 28");
	// an 분석 프로젝트's conversation and a device's: answered as for a command there is none of
	for (const [onThisComputer, readsChannelNumbers] of [
		[true, false],
		[false, true],
	] as const) {
		const ask = (...argv: string[]) =>
			call(argv, onThisComputer, readsChannelNumbers);
		const none = await ask("no", "such", "--help");
		expect(none).toMatchObject({ ok: false, code: "production_cli_error" });
		expect(await ask("publish", "report", "--help")).toEqual(none);
		// a device's has one other `publish` command, which tells no numbers (#2290)
		expect(await ask("publish", "--help")).toEqual(
			readsChannelNumbers
				? { ok: true, help: "publish channel [<channel or none>]" }
				: none,
		);
	}
});

test("the start window's conversation is told no help of a command that needs a project (#2685)", async () => {
	const ask = async (...argv: string[]) =>
		(await runWorkspaceCli("/nonexistent.sock", argv)) as {
			ok: boolean;
			code?: string;
			help?: string;
		};
	const own = await ask("publish", "report", "--help");
	expect(own.help).toContain("Usage: publish report [--channel VALUE]");
	expect(own.help).toContain("Example: publish report --days 28");
	expect((await ask("publish", "--help")).help).toMatch(/^publish report /);
	for (const argv of [
		["show", "--help"],
		["export", "--help"],
		["create", "--help"],
		["reference", "analyze", "--help"],
		["reference", "--help"],
	]) {
		const got = await ask(...argv);
		expect(got).toMatchObject({ ok: false, code: "project_required" });
		expect(JSON.stringify(got)).not.toContain("Usage:");
	}
});

test("the call is named for what it does and known as one that reads channel numbers", () => {
	const argv = ["publish", "report", "--days", "7"];
	expect(piCliActivity(argv)).toBe("publish_report");
	expect(
		piAgentActionLabel({ tool: "fishcut_cli", operation: "publish_report" }),
	).toContain("지표 읽기");
	expect(isChannelNumbersCall(argv)).toBe(true);
	for (const other of [["jobs"], ["publish"], ["show", "publish", "report"], 1])
		expect(isChannelNumbersCall(other)).toBe(false);
});

const same = (text: string, limit: number) => text.slice(0, limit);
const said = (
	values: ReportValues,
	change?: (url: string, n: number) => string,
) => {
	const answer = JSON.parse(JSON.stringify(metricsFixture(NOW)));
	let n = 0;
	for (const channel of answer.channel_analysis.channels)
		for (const video of channel.videos)
			if (change) video.url = change(video.url, n++);
	return publishReport(
		answer,
		reportQuestion(values),
		NOW,
	) as unknown as Record<string, unknown>;
};
type Page = {
	total: number;
	shown: number;
	list: { id: string; posts: { id: string; url?: string }[] }[];
};

// the chat would otherwise take a sum of some posts for the whole week's (#2770)
test("how many posts a sum of the period before holds reaches the chat", () => {
	const summary = {
		views_in_the_period_before: 1000,
		views_in_the_period_before_from_posts: 1,
		posts_in_the_period_before: 3,
	};
	expect(publishReportAnswer({ summary }, same)).toEqual({ summary });
});

test("a post keeps its id and only a public post page for an address", () => {
	const pages = [
		"https://www.youtube.com/watch?v=AAAAAAAAAAA&si=share",
		"https://www.instagram.com/p/BBBBBBBBBBB/?igsh=share",
		"https://www.tiktok.com/@sample/video/9999999999999999999?utm=share",
		"https://files.example.com/private/link?sig=abc",
		"https://www.tiktok.com/t/aaaaaaaaaaa/",
	];
	const got = publishReportAnswer(
		said({ limit: "8" }, (_url, n) => pages[n % pages.length] as string),
		same,
	) as unknown as { videos: Page };
	const posts = got.videos.list.flatMap((v) => v.posts);
	for (const post of posts) expect(post.id).toMatch(/^\w+:post-\d{3}$/);
	const urls = new Set(posts.flatMap((p) => p.url ?? []));
	expect([...urls].sort()).toEqual(
		[
			"https://www.instagram.com/p/BBBBBBBBBBB/",
			"https://www.tiktok.com/@sample/video/9999999999999999999",
			"https://www.youtube.com/watch?v=AAAAAAAAAAA",
		].filter((url) => urls.has(url)),
	);
	expect(urls.size).toBeGreaterThan(1);
	expect(JSON.stringify(got)).not.toContain("sig=");
	expect(JSON.stringify(got)).not.toContain("tiktok.com/t/");
});

test("a long list loses whole videos and says how many of how many are left", () => {
	const whole = said({ limit: "9999" });
	expect(JSON.stringify(whole).length).toBeGreaterThan(REPORT_ANSWER_CHARS);
	const total = (whole.videos as Page).total;
	const got = publishReportAnswer(whole, same) as unknown as {
		videos: Page;
		not_counted: Page;
		summary: { videos: number };
		cut: string;
	};
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
	expect(got.videos.total).toBe(total);
	expect(got.videos.shown).toBe(got.videos.list.length);
	expect(got.videos.shown).toBeGreaterThan(5);
	expect(got.videos.shown).toBeLessThan(total);
	// the totals above the list are of every video, not of the ones left
	expect(got.summary.videos).toBe(total);
	expect(got.cut).toContain("Shortened to fit");
});

test("one video's long history keeps each post's newest readings and their count", () => {
	const answer = JSON.parse(JSON.stringify(metricsFixture(NOW)));
	const video = answer.channel_analysis.channels[0].videos[0];
	const [first] = video.observations;
	video.observations = Array.from({ length: 400 }, (_, i) => ({
		...first,
		fetchedAt: new Date(NOW - (400 - i) * 60_000).toISOString(),
		values: { views: i, likes: i },
	}));
	const got = publishReportAnswer(
		publishReport(
			answer,
			reportQuestion({ video: `${video.platform}:${video.videoId}` }),
			NOW,
		) as unknown as Record<string, unknown>,
		same,
	) as unknown as {
		video: {
			posts: {
				id: string;
				observations: { numbers: { views?: number } }[];
				observations_total: number;
			}[];
		};
		cut: string;
	};
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
	const post = got.video.posts.find(
		(p) => p.id === `${video.platform}:${video.videoId}`,
	);
	expect(post?.observations_total).toBe(400);
	expect(post?.observations.length).toBeLessThan(400);
	expect(post?.observations.at(-1)?.numbers.views).toBe(399);
	expect(got.cut).toContain("observations_total");
});

test("the commands that join and part posts are only where publish report is (#2686)", async () => {
	const usages = [
		"publish join <post> <post>",
		"publish apart <post>",
		"publish regroup <post>",
	];
	for (const usage of usages) {
		expect(productionCliHelp(true).split("\n")).toContain(usage);
		// a device's and a Wi-Fi phone's conversation, and an 분석 프로젝트's
		expect(productionCliHelp(false)).not.toContain(usage);
		expect(productionCliHelp(true, false)).not.toContain(usage);
	}
	for (const argv of [
		["publish", "join", "youtube:AAAAAAAAAAA", "youtube:BBBBBBBBBBB"],
		["publish", "apart", "youtube:AAAAAAAAAAA"],
		["publish", "regroup", "youtube:AAAAAAAAAAA"],
	]) {
		expect(await call(argv, false, true)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
		expect(await call(argv, true, false)).toMatchObject({
			ok: false,
			code: "channel_numbers_not_available_here",
		});
		// a device's turn is not given an earlier answer of one again
		expect(isChannelNumbersCall(argv)).toBe(true);
		expect(piCliActivity(argv)).toBe("publish_videos");
	}
	expect(
		piAgentActionLabel({ tool: "fishcut_cli", operation: "publish_videos" }),
	).toBe("게시물 잇기와 떼기");
	// the number of posts each takes is checked before the CLI is started
	for (const argv of [
		["publish", "join", "youtube:AAAAAAAAAAA"],
		["publish", "apart", "youtube:AAAAAAAAAAA", "youtube:BBBBBBBBBBB"],
		["publish", "regroup"],
		["publish", "apart", "youtube:AAAAAAAAAAA", "--channel", "a"],
	])
		expect(await runWorkspaceCli("/nonexistent.sock", argv)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
});

test("the posts of a video keep their ids, whatever is done to other text (#2686)", () => {
	// a text cleaner that takes long numbers for something to hide
	const masking = (text: string, limit: number) =>
		text.replace(/\d{13,}/g, "[number]").slice(0, limit);
	const id = "tiktok:9999999999999999999";
	const post = {
		id,
		channel_id: "ch_9999999999999999999",
		channel: "sample",
		title: "order 9999999999999999999",
	};
	expect(
		publishVideosAnswer(
			{ ok: true, posts: [post], not_counted: [id] },
			masking,
		),
	).toEqual({
		ok: true,
		posts: [{ ...post, title: "order [number]" }],
		not_counted: [id],
	});

	const many = Array.from({ length: 200 }, (_, i) => ({
		...post,
		id: `youtube:post-${i}`,
		title: "a long title ".repeat(20),
	}));
	const got = publishVideosAnswer(
		{ ok: true, posts: many },
		same,
	) as unknown as {
		posts: { id: string }[];
		cut: string;
	};
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
	expect(got.cut).toContain(`${got.posts.length} of 200`);
});

// at which second people left is what a chat is asked about a picked video (#2865)
test("the watch curve reaches the chat whole, whatever else is cut", () => {
	const watch_curve = {
		// a video id can look like a key, and it is the post the curve is of
		post_id: "youtube:sk-AAAAAAAAAAA",
		left_percent: Array.from({ length: 41 }, (_, at_seconds) => ({
			at_seconds,
			left: 100 - at_seconds,
			usual: 90 - at_seconds,
		})),
		biggest_drops: [
			{ from_seconds: 12, to_seconds: 14, lost: 20, usual_lost: 4 },
		],
	};
	const observations = Array.from({ length: 2000 }, () => ({
		at: "2026-06-01T00:00:00.000Z",
		numbers: { views: 1000 },
	}));
	const got = publishReportAnswer(
		{ video: { watch_curve, posts: [{ id: "youtube:x", observations }] } },
		(text) => (text.startsWith("youtube:sk-") ? "[credential]" : text),
	) as { cut?: string; video: { watch_curve: unknown } };
	expect(got.cut).toBeDefined();
	expect(got.video.watch_curve).toEqual(watch_curve);
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
});

test("the command says it tells at which second people left (#2865)", async () => {
	const own = await call(["publish", "report", "--help"], true, true);
	const start = (await runWorkspaceCli("/nonexistent.sock", [])) as {
		help: string;
	};
	for (const help of [own.help, start.help])
		expect(help).toContain("at which second people left");
	// no place told past where the comparing stopped is not none
	expect(start.help).toContain("usual_reaches_seconds");
});
