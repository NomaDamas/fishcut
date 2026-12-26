// proof: heavy browser
// The video picked on 지표 (#2658), through a real daemon and headless Chromium: its card at the top of the AI 작업실,
// the conversation each video has of its own, the two buttons on its project, and the numbers read again when a response
// ends. The metrics, the edition and the opening by post are invented answers (metrics-fixture.ts and this file); only
// the model provider is synthetic, so conversations are the daemon's own. Every name and number is made up.
import { afterAll, beforeAll, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import {
	metricsReport,
	type ReportVideo,
} from "@fishcut/core/publishing/metrics-report";
import axe from "axe-core";
import type { Locator, Page, Route } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { metricsFixture, pictureSvg, syncFixture } from "./metrics-fixture.ts";
import { pickChannel } from "./metrics-picks.ts";
import { remoteSetup, TAILNET } from "./remote-setup.ts";

setDefaultTimeout(180_000);

const tmp = mkdtempSync("/tmp/fc-picked.");
const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
let web = "";
beforeAll(async () => {
	mkdirSync(out, { recursive: true });
	web = await buildWeb(join(tmp, "web"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Answer = ReturnType<typeof metricsFixture>;
type Project = { id: string; name: string; path: string };

/** A door a response waits at until the test opens it. */
function gate() {
	let open!: () => void;
	const shut = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { shut, open };
}

/** A model that answers `답: <what was said>`; words with 천천히 wait at the door. */
function modelEndpoint(door: () => Promise<void>) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "picked-fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(req) {
			const { messages } = (await req.json()) as {
				messages: { role: string; content: unknown }[];
			};
			const last = messages.findLast((m) => m.role === "user")?.content;
			const said =
				typeof last === "string"
					? last
					: ((last as { text?: string }[])?.map((p) => p.text).join("") ?? "");
			if (said.includes("천천히")) await door();
			return new Response(
				chunk({ role: "assistant", content: `답: ${said}` }, null) +
					chunk({}, "stop") +
					"data: [DONE]\n\n",
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
}

/** The pictures, the sync state and the numbers of the 지표 page, with a count of the reads of the numbers. */
async function inventedMetrics(page: Page, answer: Answer) {
	const reads = { count: 0 };
	await page.route("**/api/publishing/pictures/**", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: pictureSvg(new URL(route.request().url()).pathname),
		}),
	);
	await page.route("**/api/publishing/metrics", (route) => {
		reads.count++;
		return route.fulfill({ json: answer });
	});
	await page.route("**/api/publishing/sync", (route) =>
		route.fulfill({ json: { ok: true, ...syncFixture() } }),
	);
	return reads;
}

async function session({
	models = true,
	viewport = { width: 1440, height: 900 },
	overlay,
}: {
	models?: boolean;
	viewport?: { width: number; height: number };
	/** Changes the invented answer before the page reads it, given two real projects of the daemon. */
	overlay?(answer: Answer, projects: Project[]): void;
} = {}) {
	const home = mkdtempSync(join(tmp, "s."));
	const pi = join(home, "pi");
	mkdirSync(pi);
	let door = gate();
	const model = modelEndpoint(() => door.shut);
	if (models) {
		writeFileSync(
			join(pi, "models.json"),
			JSON.stringify({
				providers: {
					local: {
						baseUrl: `${model.url.origin}/v1`,
						api: "openai-completions",
						apiKey: "fixture",
						models: [{ id: "picked-fixture" }],
					},
				},
			}),
		);
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({
				defaultProvider: "local",
				defaultModel: "picked-fixture",
			}),
		);
	}
	const daemon = await startDaemon({
		attach: false,
		env: {
			HOME: home,
			FISHCUT_FFMPEG_CACHE: ffmpegCache(),
			PI_OFFLINE: "1",
			PI_CODING_AGENT_DIR: pi,
			FISHCUT_WEB_DIR: web,
			FISHCUT_PROJECTS_DIR: join(home, "projects"),
			FISHCUT_KEY_STORE: "memory",
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_CHANNEL_SYNC: "off",
			FISHCUT_WEB_SYNC: "off",
		},
	});
	const post = (path: string, body: object) =>
		daemon.socketJson(path, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const projects: Project[] = [];
	for (const name of ["원본 하나", "원본 둘"]) {
		await post("/api/projects/open", { create: true, name });
	}
	projects.push(
		...(
			(await daemon.socketJson("/api/projects")) as { projects: Project[] }
		).projects.sort((a, b) => a.name.localeCompare(b.name, "ko")),
	);
	const answer = metricsFixture();
	overlay?.(answer, projects);
	const browser = await openBrowser({ outDir: out, viewport });
	const page = browser.page;
	const reads = await inventedMetrics(page, answer);
	/** The `post` each prompt named, and with it the channel and the period. The invented posts are unknown to the
	 *  daemon, so the request goes on without them. */
	const named: (string | undefined)[] = [];
	const abouts: object[] = [];
	const started: string[] = [];
	await page.route("**/api/agent/workspace/prompt**", (route) => {
		const {
			post: about,
			channel,
			days,
			...body
		} = route.request().postDataJSON();
		named.push(about);
		abouts.push(JSON.parse(JSON.stringify({ post: about, channel, days })));
		return route.continue({ postData: JSON.stringify(body) });
	});
	page.on("request", (request) => {
		const { pathname } = new URL(request.url());
		if (
			request.method() === "POST" &&
			/\/agent\/(workspace\/)?(conversations|prompt)$/.test(pathname)
		)
			started.push(pathname);
	});
	await page.goto(`${await daemon.launchUrl()}#/metrics`);
	await page.getByTestId("channel-analysis").waitFor();
	await page.getByTestId("metrics-range-all").click();
	await page.getByTestId("metrics-more").click();
	const report = metricsReport(answer, { now: Date.now() });
	const dock = page.getByTestId("ai-dock");
	return {
		...browser,
		page,
		daemon,
		answer,
		projects,
		report,
		reads,
		named,
		abouts,
		started,
		dock,
		card: page.getByTestId("metrics-card"),
		field: dock.getByRole("textbox", { name: "프롬프트" }),
		log: dock.getByRole("log"),
		/** The name button of the video's table row. */
		row: (video: ReportVideo) =>
			page
				.getByTestId(`metrics-video-${video.posts[0]?.videoId}`)
				.locator("th button"),
		async say(words: string) {
			await dock.getByRole("textbox", { name: "프롬프트" }).fill(words);
			await dock.getByRole("button", { name: "전송", exact: true }).click();
		},
		release() {
			door.open();
			door = gate();
		},
		async done() {
			door.open();
			await browser.close();
			await daemon.stop();
			model.stop(true);
		},
	};
}

/** Another invented post of a channel, `daysAgo` old; posts of one title are one video. */
function addPost(
	answer: Answer,
	channelId: string,
	videoId: string,
	title: string,
	daysAgo: number,
) {
	const videos = answer.channel_analysis?.channels.find(
		(c) => c.channelId === channelId,
	)?.videos;
	const like = videos?.[0];
	if (!videos || !like) throw new Error("the fixture changed");
	const id = `${like.platform}:${videoId}`;
	(videos as (typeof like)[]).push({
		...like,
		id,
		videoId,
		title,
		url: `https://example.com/v/${videoId}`,
		publishedAt: new Date(
			Date.now() - daysAgo * 24 * 60 * 60 * 1000,
		).toISOString(),
		observations: like.observations.map((o) => ({ ...o, recordId: id })),
	});
	return id;
}

const views = (answer: Answer) =>
	metricsReport(answer, { now: Date.now() }).videos.toReversed();
/** The newest video with several posts, and the newest of one post that is a day old and was read. */
function chosen(answer: Answer) {
	const all = views(answer);
	const several = all.find((v) => v.posts.length > 1);
	const [single, other] = all.filter(
		(v) => v.posts.length === 1 && v.values.views && v.tone !== "new",
	);
	if (!several || !single || !other) throw new Error("the fixture changed");
	return { several, single, other };
}

const focused = (page: Page, testId: string) =>
	page.getByTestId(testId).evaluate((el) => el === document.activeElement);

browserTest(
	"a pick in the table, the graph or the calendar puts the same numbers in a card, and Escape, X or a second press lets go",
	async () => {
		const s = await session();
		const { page, card, dock } = s;
		try {
			const { several, single } = chosen(s.answer);
			// the numbers take the whole window until something is picked, though the other views' column starts open
			expect(await dock.count()).toBe(0);
			const row = page.getByTestId(
				`metrics-video-${several.posts[0]?.videoId}`,
			);
			const rowViews = await row.locator('td[data-column="views"]').innerText();
			await s.row(several).click();
			await card.waitFor();
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				several.title,
			);
			expect(
				await page
					.getByTestId("metrics-card-views")
					.locator("td span")
					.first()
					.innerText(),
			).toBe(rowViews);
			expect(
				await page.getByTestId("metrics-card-numbers").innerText(),
			).toContain("전체 평소");
			// the focus is where the person pressed, not in the prompt, and nothing was asked of the model
			expect(
				await s.row(several).evaluate((el) => el === document.activeElement),
			).toBe(true);
			expect(await s.row(several).getAttribute("aria-pressed")).toBe("true");
			await s.field.waitFor();
			expect(s.started).toEqual([]);
			// a window shows the video in the card only
			expect(await page.getByTestId("metrics-detail").count()).toBe(0);
			// every post with its link, and all the numbers when asked
			for (const post of several.posts)
				await page
					.getByTestId(`metrics-card-post-${post.videoId}`)
					.getByRole("link")
					.waitFor();
			const [first] = several.posts;
			expect(
				await page
					.getByTestId(`metrics-observations-${first?.videoId}`)
					.count(),
			).toBe(0);
			await page.getByTestId("metrics-card-more").click();
			await page
				.getByTestId(`metrics-observations-${first?.videoId}`)
				.waitFor();
			await page.getByTestId(`metrics-value-${first?.videoId}-likes`).waitFor();
			await s.shot("picked-full-1440.png");

			await s.row(several).press("Enter");
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });

			const bar = `metrics-bar-${single.posts[0]?.videoId}`;
			await page.getByTestId(bar).click();
			await card.waitFor();
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				single.title,
			);
			// a single post stands in the card's head with its own link
			expect(await card.getByRole("link", { name: "원본 열기" }).count()).toBe(
				1,
			);
			expect(await focused(page, bar)).toBe(true);
			await page.keyboard.press("Escape");
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });
			expect(await focused(page, bar)).toBe(true);

			await page.getByTestId("metrics-view-calendar").click();
			const tile = page
				.getByTestId(`metrics-tile-${single.posts[0]?.videoId}`)
				.first();
			await tile.click();
			await card.waitFor();
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				single.title,
			);
			await dock.getByRole("button", { name: "AI 작업실 닫기" }).click();
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });
			expect(await tile.getAttribute("aria-pressed")).toBe("false");

			// one channel: the card holds its numbers against that channel's 평소
			await pickChannel(page, "ig-a");
			await page.getByTestId("metrics-view-video").click();
			const ofChannel = metricsReport(s.answer, {
				now: Date.now(),
				channelId: "ig-a",
			}).videos.findLast((v) => v.values.views && v.tone !== "new");
			await page
				.getByTestId(`metrics-bar-${ofChannel?.posts[0]?.videoId}`)
				.click();
			await card.waitFor();
			expect(
				await page.getByTestId("metrics-card-numbers").innerText(),
			).toContain("채널 평소");

			// opened with nothing picked, the dock has the usual conversation, and it stays when a later pick goes by
			// Escape or by the dock's own X
			await page.keyboard.press("Escape");
			await dock.waitFor({ state: "detached" });
			await page.getByTestId("ai-dock-toggle").click();
			await dock.getByText("어떤 영상을 만들까요?").waitFor();
			await until(
				async () => s.field.evaluate((el) => el === document.activeElement),
				"the prompt of the opened dock has the focus",
			);
			const bar2 = page.getByTestId(
				`metrics-bar-${ofChannel?.posts[0]?.videoId}`,
			);
			for (const letGo of [
				() => page.keyboard.press("Escape"),
				() => dock.getByRole("button", { name: "AI 작업실 닫기" }).click(),
			]) {
				await bar2.click();
				await card.waitFor();
				await letGo();
				await card.waitFor({ state: "detached" });
				await dock.getByText("어떤 영상을 만들까요?").waitFor();
			}
			expect(await focused(page, "ai-dock-toggle")).toBe(true);
			// Escape from the prompt of the card: the field goes with the card, and the focus is not lost to the page
			await bar2.click();
			await card.waitFor();
			await s.field.focus();
			await page.keyboard.press("Escape");
			await card.waitFor({ state: "detached" });
			await dock.getByText("어떤 영상을 만들까요?").waitFor();
			expect(await focused(page, "ai-dock-toggle")).toBe(true);
			// the dock's key hides the dock: the pick goes, and closing is the person's choice for 지표 alone
			const kept = () =>
				page.evaluate(() => [
					localStorage.getItem("fishcut.ai-dock"),
					localStorage.getItem("fishcut.metrics-ai-dock"),
				]);
			await bar2.click();
			await card.waitFor();
			await page.keyboard.press("Control+Backslash");
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });
			expect(await kept()).toEqual([null, "closed"]);
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor();

			// a visit elsewhere lets go of the pick, and the column there opens and closes on its own
			await bar2.click();
			await card.waitFor();
			await page.getByTestId("nav-videos").click();
			await page.getByTestId("projects-page").waitFor();
			await dock.waitFor();
			await page.getByTestId("ai-dock-toggle").click();
			await dock.waitFor({ state: "detached" });
			await page.getByTestId("nav-metrics").click();
			await page.getByTestId("channel-analysis").waitFor();
			await dock.waitFor();
			expect(await card.count()).toBe(0);
			expect(await kept()).toEqual(["closed", "open"]);
			await page.reload();
			await page.getByTestId("channel-analysis").waitFor();
			await dock.waitFor();

			// asked from another window for a video's AI while 지표 is on screen: the dock here shows that project
			await page.getByTestId("ai-dock-toggle").click();
			await dock.waitFor({ state: "detached" });
			const [asked] = s.projects as [Project];
			await page.evaluate(
				(id) =>
					window.dispatchEvent(
						new CustomEvent("fishcut-reveal-assistant", { detail: id }),
					),
				asked.id,
			);
			const about = dock.getByRole("combobox", { name: "영상", exact: true });
			await until(
				async () => (await about.inputValue()) === asked.id,
				"the dock of 지표 shows the asked project",
			);
			expect(await kept()).toEqual(["closed", "open"]);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"in a window a press in the graph, the calendar or the table leaves the table and the scroll as they were, and the pressed one stays on screen",
	async () => {
		const s = await session();
		const { page, card } = s;
		try {
			await page.emulateMedia({ reducedMotion: "reduce" });
			// the oldest video: its row is past the seventh, so the folded table does not show it
			const oldest = s.report.videos[0] as ReportVideo;
			const id = oldest.posts[0]?.videoId;
			const more = page.getByTestId("metrics-more");
			await more.click();
			const rows = page
				.getByTestId("metrics-table")
				.locator("tbody tr[data-testid]");
			expect(await page.getByTestId(`metrics-video-${id}`).count()).toBe(0);
			const shown = page.getByTestId("metrics-shown");
			const scrolled = () =>
				page.getByTestId("channel-analysis").evaluate((el) => {
					let total = window.scrollY;
					for (let at = el.parentElement; at; at = at.parentElement)
						total += at.scrollTop;
					return total;
				});
			/** Nothing covers the middle of the element and it is inside the window. */
			const onScreen = (target: Locator) =>
				target.evaluate((el) => {
					const box = el.getBoundingClientRect();
					const at = document.elementFromPoint(
						box.left + box.width / 2,
						box.top + box.height / 2,
					);
					return (
						box.top >= 0 && box.bottom <= window.innerHeight && el.contains(at)
					);
				});
			// the column narrows the page, so what stands above a row may grow taller: a row's place is then kept by the
			// browser's own scroll anchoring, and only the graph and the calendar are held to the same scroll position
			const press = async (target: Locator, { sameScroll = true } = {}) => {
				await target.scrollIntoViewIfNeeded();
				const [at, list, count] = [
					await scrolled(),
					await rows.count(),
					await shown.innerText(),
				];
				await target.click();
				await card.waitFor();
				await page.getByTestId("ai-dock").waitFor();
				if (sameScroll) expect(await scrolled()).toBe(at);
				expect(await onScreen(target)).toBe(true);
				expect(await rows.count()).toBe(list);
				expect(await shown.innerText()).toBe(count);
				// no list was unfolded (with few enough rows there is no button to unfold it)
				expect(
					await page
						.locator('[data-testid="metrics-more"][aria-expanded="true"]')
						.count(),
				).toBe(0);
				await page.keyboard.press("Escape");
				await card.waitFor({ state: "detached" });
			};
			const bar = page.getByTestId(`metrics-bar-${id}`);
			const tile = page.getByTestId(`metrics-tile-${id}`).first();
			const shownRow = s.row(views(s.answer)[3] as ReportVideo);
			// a tone the oldest video is not: the filter stays on while it is picked from the graph
			const tone = oldest.tone === "high" ? "low" : "high";
			for (const width of [1440, 1200]) {
				await page.setViewportSize({ width, height: 700 });
				await page.getByTestId("metrics-view-video").click();
				await press(shownRow, { sameScroll: false });
				await press(bar);
				await page.getByTestId(`metrics-tone-${tone}`).click();
				await press(bar);
				await page.getByTestId("metrics-filter-clear-tone").click();
				// a day other than the oldest video's: it stays chosen
				await page.getByTestId("metrics-view-calendar").click();
				const newest = s.report.videos.at(-1) as ReportVideo;
				await page
					.getByTestId(`metrics-tile-${newest.posts[0]?.videoId}`)
					.first()
					.locator("xpath=../..")
					.locator('[data-testid^="metrics-day-"]')
					.click();
				await press(tile);
				await page.getByTestId("metrics-filter-clear-day").click();
			}
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"each video has a conversation that names it, another video waits while one is answered, and the numbers are read again",
	async () => {
		const s = await session();
		const { page, card, dock, log } = s;
		try {
			const { several, single } = chosen(s.answer);
			const words = (text: string) => log.getByText(text, { exact: true });
			await s.row(several).click();
			await card.waitFor();
			const afterFirst = s.reads.count;
			// while the first words are on their way there is no conversation to wait for, so nothing stands in for one
			const sending = gate();
			await page.route("**/api/agent/workspace/prompt**", async (route) => {
				await sending.shut;
				await route.fallback();
			});
			const [request] = await Promise.all([
				page.waitForRequest("**/api/agent/workspace/prompt**"),
				s.say("첫 영상 이야기"),
			]);
			expect(request.method()).toBe("POST");
			expect(await dock.getByTestId("skeleton").count()).toBe(0);
			sending.open();
			await words("답: 첫 영상 이야기").waitFor();
			expect(s.named).toEqual([several.posts[0]?.id]);
			await until(
				async () => s.reads.count === afterFirst + 1,
				"the numbers read once after the response",
			);
			// and only once: a second read would have come by now
			await Bun.sleep(3000);
			expect(s.reads.count).toBe(afterFirst + 1);
			// the screen stays and so does the pick
			expect(await card.count()).toBe(1);

			await s.row(single).click();
			await page
				.getByTestId("metrics-card-name")
				.getByText(single.title, { exact: true })
				.waitFor();
			await s.field.waitFor();
			expect(await words("첫 영상 이야기").count()).toBe(0);
			await s.row(several).click();
			await words("답: 첫 영상 이야기").waitFor();

			await s.say("천천히 답해");
			await dock.getByRole("button", { name: "중지" }).waitFor();
			const beforeEnd = s.reads.count;
			await s.row(single).click();
			await dock.getByText("다른 대화에서 응답 중").waitFor();
			await s.field.fill("둘째 영상 이야기");
			const send = dock.getByRole("button", { name: "전송", exact: true });
			expect(await send.isDisabled()).toBe(true);
			expect(s.reads.count).toBe(beforeEnd);
			s.release();
			await until(
				async () => !(await send.isDisabled()),
				"the other video may be spoken about once the response ended",
			);
			await until(
				async () => s.reads.count === beforeEnd + 1,
				"the numbers read once after the response",
			);
			await Bun.sleep(3000);
			expect(s.reads.count).toBe(beforeEnd + 1);
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				single.title,
			);
			await send.click();
			await words("답: 둘째 영상 이야기").waitFor();
			expect(s.named.at(-1)).toBe(single.posts[0]?.id);
			await s.row(several).click();
			await words("답: 천천히 답해").waitFor();
			expect(await words("둘째 영상 이야기").count()).toBe(0);

			// with nothing picked the dock is the one of the other views, which names no video
			await page.keyboard.press("Escape");
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });
			await page.getByTestId("ai-dock-toggle").click();
			await dock.getByText("어떤 영상을 만들까요?").waitFor();
			await s.say("영상 없이 한 마디");
			await words("답: 영상 없이 한 마디").waitFor();
			expect(s.named.at(-1)).toBeUndefined();
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

/** Gives each post of `video` the project. */
function publishedFrom(
	answer: Answer,
	video: ReportVideo,
	project: { key: string; id?: string; missing?: true },
) {
	const ids = new Set(video.posts.map((post) => post.id));
	for (const channel of answer.channel_analysis?.channels ?? [])
		for (const post of channel.videos)
			if (ids.has(post.id)) Object.assign(post, { project });
}

browserTest(
	"편집기에서 열기 and 새 판 만들기 work on the newest post's project, and say why they cannot",
	async () => {
		const s = await session({
			overlay(answer, [one]) {
				const { several, single, other } = chosen(answer);
				publishedFrom(answer, several, { key: "one", id: one?.id as string });
				publishedFrom(answer, single, { key: "two" });
				publishedFrom(answer, other, { key: "gone", missing: true });
			},
		});
		const { page, card, dock, log, projects } = s;
		const [one, two] = projects as [Project, Project];
		try {
			const { several, single, other } = chosen(s.answer);
			const none = views(s.answer).find(
				(v) => !v.project && v.posts.length === 1 && v.values.views,
			) as ReportVideo;
			const newest = (video: ReportVideo) => video.posts.at(-1)?.id;
			const summary = (project: Project, name = project.name) => ({
				...project,
				name,
			});
			const opened: unknown[] = [];
			await page.route("**/api/projects/open", (route) => {
				const body = route.request().postDataJSON();
				if (!body?.post) return route.continue();
				opened.push(body);
				return route.fulfill({
					json: { ok: true, opened: true, project: summary(two) },
				});
			});
			const open = page.getByTestId("metrics-card-open");
			const edition = page.getByTestId("metrics-card-edition");
			const editor = async (id: string) => {
				const [tab] = await Promise.all([
					s.context.waitForEvent("page"),
					open.click(),
				]);
				await tab.waitForURL((url) => url.hash === `#/p/${id}`);
				await tab.close();
			};

			await s.row(none).click();
			await card.waitFor();
			expect(await edition.count()).toBe(0);
			expect(await open.count()).toBe(0);

			await s.row(other).click();
			await page.getByTestId("metrics-card-why").waitFor();
			expect(await page.getByTestId("metrics-card-why").innerText()).toBe(
				"프로젝트 폴더가 없습니다.",
			);
			expect(await edition.isDisabled()).toBe(true);
			expect(await open.isDisabled()).toBe(true);

			await s.row(several).click();
			await editor(one.id);
			expect(opened).toEqual([]);
			await s.row(single).click();
			await editor(two.id);
			expect(opened).toEqual([{ post: newest(single) }]);

			// 새 판: a refusal in the screen's words, the question about a newer draft, then the project
			const asked: Record<string, unknown>[] = [];
			const answers: Parameters<Route["fulfill"]>[0][] = [];
			const refused = (code: string) => ({
				status: 409,
				json: { error: { code, message: "English words of the daemon" } },
			});
			const made = (name: string, conversation: object) => ({
				json: {
					ok: true,
					project: summary(two, name),
					edition: {},
					conversation,
				},
			});
			let held = gate();
			await page.route("**/api/projects/edition", async (route) => {
				asked.push(route.request().postDataJSON());
				await held.shut;
				await route.fulfill(answers.shift());
			});
			await s.row(several).click();
			await s.say("새 판에 가져갈 말");
			await log.getByText("답: 새 판에 가져갈 말", { exact: true }).waitFor();
			answers.push(
				refused("edition_content_in_capcut"),
				refused("edition_draft_newer"),
				refused("edition_draft_newer"),
				made("원본 하나 새 판", { moved: true }),
			);
			await edition.click();
			// while it is made: the turning icon, the focus on the button, and no second press
			await edition.locator("svg").waitFor();
			expect(await focused(page, "metrics-card-edition")).toBe(true);
			await edition.click({ force: true });
			held.open();
			const why = page.getByTestId("metrics-card-error");
			await why.waitFor();
			expect(await why.innerText()).toContain("CapCut 초안에만 있어");
			expect(await card.innerText()).not.toContain("English words");
			expect(asked.length).toBe(1);
			held = gate();
			held.open();
			await edition.click();
			const question = page.getByTestId("metrics-card-draft");
			await question.waitFor();
			expect(await question.innerText()).toContain(
				"연결한 CapCut 초안이 더 새것입니다.",
			);
			// answered by keyboard: the question's buttons go, and the focus is on the button that asked
			await question.getByRole("button", { name: "취소" }).press("Enter");
			await question.waitFor({ state: "detached" });
			expect(await focused(page, "metrics-card-edition")).toBe(true);
			await page.keyboard.press("Enter");
			await question.waitFor();
			held = gate();
			await question.getByRole("button", { name: "만들기" }).press("Space");
			await question.waitFor({ state: "detached" });
			expect(await focused(page, "metrics-card-edition")).toBe(true);
			held.open();
			const note = dock.getByTestId("metrics-made");
			await note.waitFor();
			expect(await note.innerText()).toContain(
				"「원본 하나 새 판」을 만들었습니다.",
			);
			expect(asked.at(-1)).toMatchObject({
				post: newest(several),
				without_draft_changes: true,
			});
			expect(asked.at(-1)?.conversation).toBeString();
			expect(asked[0]?.without_draft_changes).toBeUndefined();
			// 취소 asked for nothing
			expect(asked.length).toBe(4);
			await until(
				async () => s.field.evaluate((el) => el === document.activeElement),
				"the prompt of the 새 판 has the focus",
			);
			expect(await card.count()).toBe(1);
			await s.shot("picked-made-1440.png");
			// what is said now is said to the new project, which takes no post
			const before = s.named.length;
			await s.say("새 판에서 한 마디");
			await log.getByText("답: 새 판에서 한 마디", { exact: true }).waitFor();
			expect(s.started.at(-1)).toBe(`/api/projects/${two.id}/agent/prompt`);
			expect(s.named.length).toBe(before);
			// picked again, the video starts an empty conversation: its words went with the 새 판
			await s.row(single).click();
			await s.row(several).click();
			await card.waitFor();
			await s.field.waitFor();
			expect(await dock.getByTestId("metrics-made").count()).toBe(0);
			expect(await dock.getByText("새 판에 가져갈 말").count()).toBe(0);

			// words that could not be carried: the reason stands in the 새 판, and the video keeps them
			await s.row(single).click();
			await s.say("옮기지 못할 말");
			await log.getByText("답: 옮기지 못할 말", { exact: true }).waitFor();
			answers.push(
				made("원본 둘 새 판", {
					moved: false,
					reason: "나눈 말은 옮기지 못했습니다.",
				}),
			);
			await edition.click();
			await page.getByTestId("metrics-made-reason").waitFor();
			expect(await page.getByTestId("metrics-made-reason").innerText()).toBe(
				"나눈 말은 옮기지 못했습니다.",
			);
			await s.row(several).click();
			await s.row(single).click();
			await log.getByText("답: 옮기지 못할 말", { exact: true }).waitFor();
			expect(s.errors.filter((e) => !/409/.test(e))).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

/** Two videos were published from two real projects (one project is one video), and a 새 판 waits at a door. */
async function editionSession() {
	const s = await session({
		overlay(answer, [one, two]) {
			const { several, single } = chosen(answer);
			publishedFrom(answer, several, { key: "one", id: one?.id as string });
			publishedFrom(answer, single, { key: "two", id: two?.id as string });
		},
	});
	const [one, two] = s.projects as [Project, Project];
	const asked: Record<string, unknown>[] = [];
	const answers: Parameters<Route["fulfill"]>[0][] = [];
	const doors: ReturnType<typeof gate>[] = [];
	await s.page.route("**/api/projects/edition", async (route) => {
		asked.push(route.request().postDataJSON());
		const door = gate();
		doors.push(door);
		const answer = answers.shift();
		await door.shut;
		await route.fulfill(answer);
	});
	return {
		...s,
		one,
		two,
		asked,
		/** The next 새 판: `project` under `name`, or a refusal with `code`. */
		queue(next: { project: Project; name: string } | { code: string }) {
			answers.push(
				"code" in next
					? {
							status: 409,
							json: { error: { code: next.code, message: "English" } },
						}
					: {
							json: {
								ok: true,
								project: { ...next.project, name: next.name },
								edition: {},
							},
						},
			);
		},
		open() {
			for (const door of doors) door.open();
		},
	};
}

browserTest(
	"while a 새 판 is made its video takes no words, and a video that waits for an answer makes none",
	async () => {
		const s = await editionSession();
		const { page, card, dock, log } = s;
		try {
			const { several, single, other } = chosen(s.answer);
			const words = (text: string) => log.getByText(text, { exact: true });
			const send = dock.getByRole("button", { name: "전송", exact: true });
			const make = page.getByTestId("metrics-card-edition");
			const waiting = dock.getByText("새 판을 만드는 중");

			await s.row(several).click();
			await card.waitFor();
			s.queue({ project: s.two, name: "원본 하나 새 판" });
			await make.click();
			await waiting.waitFor();
			await s.field.fill("만드는 동안 쓴 말");
			expect(await send.isDisabled()).toBe(true);
			await s.field.press("Enter");
			// no prompt and no conversation went to the daemon, and the words are still there
			expect(s.started).toEqual([]);
			expect(await s.field.inputValue()).toBe("만드는 동안 쓴 말");
			expect(await dock.getByTestId("ai-permission-mode").isDisabled()).toBe(
				true,
			);
			// another video's conversation is not held
			await s.row(other).click();
			await s.say("다른 영상 이야기");
			await words("답: 다른 영상 이야기").waitFor();
			expect(s.named).toEqual([other.posts[0]?.id]);
			await s.row(several).click();
			await waiting.waitFor();
			expect(await s.field.inputValue()).toBe("만드는 동안 쓴 말");
			s.open();
			await dock.getByTestId("metrics-made").waitFor();
			await until(
				async () => (await s.field.inputValue()) === "만드는 동안 쓴 말",
				"what was typed goes on in the 새 판",
			);
			expect(await waiting.count()).toBe(0);

			// the other way round: words on their way have no conversation yet for the daemon to refuse by
			const sending = gate();
			await page.route("**/api/agent/workspace/prompt**", async (route) => {
				await sending.shut;
				await route.fallback();
			});
			await s.row(single).click();
			await Promise.all([
				page.waitForRequest("**/api/agent/workspace/prompt**"),
				s.say("보내는 중인 말"),
			]);
			await make.click();
			await page.getByTestId("metrics-card-error").waitFor();
			expect(await page.getByTestId("metrics-card-error").innerText()).toBe(
				"이 영상의 대화에서 응답 중입니다. 끝난 뒤 다시 눌러 주세요.",
			);
			expect(s.asked.length).toBe(1);
			sending.open();
			await words("답: 보내는 중인 말").waitFor();
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"a 새 판 leaves the video's words where they are when its conversation changed while it was made",
	async () => {
		const s = await editionSession();
		const { page, card, dock } = s;
		try {
			const { several, single } = chosen(s.answer);
			await s.row(several).click();
			await card.waitFor();
			await s.say("처음 한 말");
			await s.log.getByText("답: 처음 한 말", { exact: true }).waitFor();
			await s.field.fill("쓰던 글");
			await s.row(single).click();
			// the daemon no longer has the conversation: the screen lets go of its id while the 새 판 is being made
			const reading = gate();
			await page.route(
				(url) =>
					url.pathname.endsWith("/agent/workspace") &&
					url.searchParams.has("conversation"),
				async (route) => {
					await reading.shut;
					await route.fulfill({
						status: 404,
						json: {
							error: { code: "pi_conversation_not_found", message: "English" },
						},
					});
				},
			);
			await s.row(several).click();
			await card.waitFor();
			s.queue({ project: s.two, name: "원본 하나 새 판" });
			await page.getByTestId("metrics-card-edition").click();
			await until(async () => s.asked.length === 1, "the 새 판 was asked for");
			expect(s.asked[0]?.conversation).toBeString();
			const dropped = page.waitForResponse((r) => r.status() === 404);
			reading.open();
			await dropped;
			s.open();
			await page.getByTestId("metrics-made-reason").waitFor();
			expect(await page.getByTestId("metrics-made-reason").innerText()).toBe(
				"새 판을 만드는 동안 이 영상의 대화가 바뀌어, 쓰던 글은 원래 영상에 남겼습니다.",
			);
			expect(await s.field.inputValue()).toBe("");
			await s.row(single).click();
			await s.row(several).click();
			await until(
				async () => (await s.field.inputValue()) === "쓰던 글",
				"the typed words stayed with the video",
			);
			expect(await dock.getByTestId("metrics-made").count()).toBe(0);
			expect(s.errors.filter((e) => !/404/.test(e))).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"what came of a 새 판 waits for its video, when another video or another page is on screen by then",
	async () => {
		const s = await editionSession();
		const { page, card, dock } = s;
		try {
			const { several, single } = chosen(s.answer);
			const make = page.getByTestId("metrics-card-edition");
			const error = page.getByTestId("metrics-card-error");
			const line = page.getByTestId("metrics-card-made");
			/** Presses 새 판 on the video, goes away, and lets the answer come. */
			const makeAndLeave = async (away: () => Promise<unknown>) => {
				const asked = s.asked.length;
				await make.click();
				await until(async () => s.asked.length > asked, "the 새 판 asked for");
				await away();
				const answered = page.waitForResponse("**/api/projects/edition");
				s.open();
				await (await answered).finished();
			};
			const EMPTY = "타임라인에 조각이 없어 새 판을 만들 수 없습니다.";

			await s.row(several).click();
			await card.waitFor();
			s.queue({ code: "edition_empty" });
			await makeAndLeave(() => s.row(single).click());
			expect(await error.count()).toBe(0);
			await s.row(several).click();
			await error.waitFor();
			expect(await error.innerText()).toBe(EMPTY);
			// seen: it goes with the pick
			await s.row(single).click();
			await s.row(several).click();
			await card.waitFor();
			expect(await error.count()).toBe(0);

			// another page meanwhile
			s.queue({ code: "edition_empty" });
			await makeAndLeave(async () => {
				await page.getByTestId("nav-videos").click();
				await page.getByTestId("projects-page").waitFor();
			});
			await page.getByTestId("nav-metrics").click();
			await page.getByTestId("metrics-range-all").click();
			await page.getByTestId("metrics-more").click();
			await s.row(several).click();
			await error.waitFor();
			expect(await error.innerText()).toBe(EMPTY);

			// made: the card says so and leads to it, the later of two
			s.queue({ project: s.two, name: "첫 새 판" });
			await makeAndLeave(() => s.row(single).click());
			await s.row(several).click();
			await line.waitFor();
			expect(await line.innerText()).toContain(
				"새 판 「첫 새 판」을 만들었습니다.",
			);
			await line.getByRole("button", { name: "새 판의 대화 보기" }).click();
			await dock.getByTestId("metrics-made").waitFor();
			await until(
				async () => s.field.evaluate((el) => el === document.activeElement),
				"the prompt of the 새 판 has the focus",
			);
			// in its conversation the note says it already
			expect(await line.count()).toBe(0);
			await s.row(single).click();
			await s.row(several).click();
			await line.waitFor();
			s.queue({ project: s.one, name: "둘째 새 판" });
			await makeAndLeave(() => s.row(single).click());
			await s.row(several).click();
			await line.waitFor();
			expect(await line.innerText()).toContain(
				"새 판 「둘째 새 판」을 만들었습니다.",
			);
			await s.row(single).click();
			await card.waitFor();
			expect(await line.count()).toBe(0);
			expect(s.errors.filter((e) => !/409/.test(e))).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"a prompt about a picked video names the post, the channel and the period the card shows",
	async () => {
		const s = await session();
		const { page, card, log } = s;
		try {
			const { several } = chosen(s.answer);
			const [first] = several.posts;
			// a channel whose post of the video is not the one published first of all of them
			const own = several.posts.find((p) => p.channelId !== first?.channelId);
			if (!first || !own) throw new Error("the fixture changed");
			const heard = async (words: string) => {
				await s.say(words);
				await log.getByText(`답: ${words}`, { exact: true }).waitFor();
				return s.abouts.at(-1);
			};
			// a press on a channel button lets go, so the video is picked again in each
			const line = (videoId: string) =>
				page.getByTestId(`metrics-video-${videoId}`).locator("th button");
			await s.row(several).click();
			await card.waitFor();
			expect(await heard("모두에서")).toEqual({ post: first.id });
			await pickChannel(page, own.channelId);
			await line(own.videoId).click();
			expect(await heard("채널에서")).toEqual({
				post: own.id,
				channel: own.channelId,
			});
			await page.getByTestId("metrics-range-28").click();
			expect(await heard("채널의 28일에서")).toEqual({
				post: own.id,
				channel: own.channelId,
				days: 28,
			});
			await pickChannel(page, "all");
			await line(first.videoId).click();
			expect(await heard("모든 채널의 28일에서")).toEqual({
				post: first.id,
				days: 28,
			});
			// one conversation through all of it
			await log.getByText("답: 모두에서", { exact: true }).waitFor();
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"another period keeps the card and its conversation while it shows the video, and lets go when it does not",
	async () => {
		const ids = { old: "", new: "", gone: "" };
		const s = await session({
			overlay(answer) {
				const title = "기간을 넓히는 영상";
				ids.old = addPost(answer, "ig-a", "span-old", title, 40);
				ids.new = addPost(answer, "yt-a", "span-new", title, 1);
				ids.gone = addPost(answer, "ig-a", "span-gone", "예전 것만", 40);
			},
		});
		const { page, card, dock, log } = s;
		const line = (videoId: string) =>
			page.getByTestId(`metrics-video-${videoId}`).locator("th button");
		const heard = async (words: string) => {
			await s.say(words);
			await log.getByText(`답: ${words}`, { exact: true }).waitFor();
			return s.abouts.at(-1);
		};
		try {
			await page.getByTestId("metrics-range-7").click();
			await line("span-new").click();
			await card.waitFor();
			expect(await heard("7일에서")).toEqual({ post: ids.new, days: 7 });
			// the longer period starts the row with the older post, and the talk goes on
			await page.getByTestId("metrics-range-90").click();
			await line("span-old").waitFor();
			await card.waitFor();
			expect(await heard("90일에서")).toEqual({ post: ids.old, days: 90 });
			await log.getByText("답: 7일에서", { exact: true }).waitFor();

			await page.getByTestId("metrics-range-all").click();
			await line("span-gone").click();
			expect(await heard("전체에서")).toEqual({ post: ids.gone });
			// no row, no card: the dock is shut again, as before the pick
			await page.getByTestId("metrics-range-7").click();
			await card.waitFor({ state: "detached" });
			await dock.waitFor({ state: "detached" });
			await page.getByTestId("ai-dock-toggle").click();
			expect(await heard("놓은 뒤에")).toEqual({});
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the toolbar keeps its buttons in one line at every width of the column, with the dock open or shut",
	async () => {
		const s = await session();
		const { page, dock } = s;
		const toolbar = page.locator("header.mac-toolbar");
		const toggle = page.getByTestId("ai-dock-toggle");
		const last = page.getByTestId("metrics-sync-last");
		/** The boxes of the toolbar and its controls, after the columns have slid to their places. */
		const boxes = async () => {
			await Bun.sleep(700);
			return toolbar.evaluate((head) => {
				const box = (el: Element) => {
					const { left, right, height } = el.getBoundingClientRect();
					return { left, right, height };
				};
				const controls = [
					"metrics-range",
					"metrics-sync-all",
					"ai-dock-toggle",
				].map((name) => ({
					name,
					...box(head.querySelector(`[data-testid="${name}"]`) as Element),
				}));
				return { head: box(head), controls };
			});
		};
		try {
			await last.getByText("마지막으로 읽음").waitFor();
			const said = await last.innerText();
			for (const width of [1025, 1060, 1100, 1200])
				for (const open of [true, false]) {
					await page.setViewportSize({ width, height: 900 });
					if ((await dock.count()) !== Number(open)) await toggle.click();
					await dock.waitFor({ state: open ? "visible" : "detached" });
					const at = `${width}, ${open ? "open" : "shut"}`;
					const { head, controls } = await boxes();
					let edge = head.left;
					for (const control of controls) {
						// inside the toolbar, after the one before it
						expect([at, control.name, control.left >= edge]).toEqual([
							at,
							control.name,
							true,
						]);
						edge = control.right;
					}
					expect([at, edge <= head.right]).toEqual([at, true]);
					// the button's word is on one line: it is as tall as the dock's icon button
					const [, sync, icon] = controls;
					expect([at, sync?.height]).toEqual([at, icon?.height]);
					// the newest read is on the button's hint also where the line is hidden
					expect(
						await page.getByTestId("metrics-sync-all").getAttribute("title"),
					).toContain(said);
					expect([at, await last.isVisible()]).toEqual([
						at,
						!open || width === 1200,
					]);
				}
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the card does not overflow at 1440, 1200 and 960, where the dock is a drawer whose closing lets go of the pick",
	async () => {
		const s = await session();
		const { page, card, dock } = s;
		try {
			const { several } = chosen(s.answer);
			const overflow = () =>
				page.evaluate(() =>
					[".metrics-page", "[data-testid=metrics-card]", "body"].map(
						(selector) => {
							const el = document.querySelector(selector) as HTMLElement;
							return el.scrollWidth - el.clientWidth;
						},
					),
				);
			const scan = async () => {
				await page.route("**/picked-axe.js", (route) =>
					route.fulfill({
						body: axe.source,
						contentType: "application/javascript",
					}),
				);
				await page.addScriptTag({ url: "/picked-axe.js" });
				return page.evaluate(async () => {
					const run = (globalThis as typeof globalThis & { axe: typeof axe })
						.axe;
					const result = await run.run("#ai-dock", {
						runOnly: {
							type: "tag",
							values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
						},
					});
					return result.violations.map((issue) => ({
						id: issue.id,
						nodes: issue.nodes.map((node) => node.target),
					}));
				});
			};
			await page.emulateMedia({ colorScheme: "dark" });
			await s.row(several).click();
			await card.waitFor();
			for (const width of [1440, 1200]) {
				await page.setViewportSize({ width, height: 900 });
				await card.waitFor();
				expect(await overflow()).toEqual([0, 0, 0]);
				await s.shot(`picked-${width}.png`);
				expect(await scan()).toEqual([]);
				await page.getByTestId("metrics-card-more").click();
				expect(await overflow()).toEqual([0, 0, 0]);
				await page.getByTestId("metrics-card-more").click();
			}
			await page.emulateMedia({ colorScheme: "light" });
			expect(await scan()).toEqual([]);
			await s.shot("picked-light-1200.png");
			await page.emulateMedia({ colorScheme: "dark" });
			await page.keyboard.press("Escape");
			await card.waitFor({ state: "detached" });

			await page.setViewportSize({ width: 960, height: 760 });
			const drawer = page.locator("dialog[open] [data-testid=ai-dock]");
			await s.row(several).click();
			await drawer.waitFor();
			await card.waitFor();
			expect(await overflow()).toEqual([0, 0, 0]);
			await s.shot("picked-960.png");
			expect(await scan()).toEqual([]);
			await page.keyboard.press("Escape");
			await drawer.waitFor({ state: "detached" });
			await card.waitFor({ state: "detached" });
			expect(
				await s.row(several).evaluate((el) => el === document.activeElement),
			).toBe(true);
			await s.row(several).click();
			await drawer.waitFor();
			await dock.getByRole("button", { name: "AI 작업실 닫기" }).click();
			await drawer.waitFor({ state: "detached" });
			expect(await s.row(several).getAttribute("aria-pressed")).toBe("false");
			await s.row(several).click();
			await drawer.waitFor();
			await page.keyboard.press("Control+Backslash");
			await drawer.waitFor({ state: "detached" });
			expect(await s.row(several).getAttribute("aria-pressed")).toBe("false");
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"a picked video whose conversation the daemon no longer knows starts a new one",
	async () => {
		const s = await session();
		const { page, card, dock, log } = s;
		try {
			const { several, single } = chosen(s.answer);
			const words = (text: string) => log.getByText(text, { exact: true });
			const sentTo: string[] = [];
			page.on("request", (request) => {
				const { pathname, searchParams } = new URL(request.url());
				if (pathname.endsWith("/workspace/prompt"))
					sentTo.push(searchParams.get("conversation") as string);
			});
			await s.row(several).click();
			await card.waitFor();
			await s.say("처음 한 말");
			await words("답: 처음 한 말").waitFor();
			await s.row(single).click();

			// from here the daemon is asked for an id it does not have, and answers as it does for one
			const [kept] = sentTo as [string];
			const unknown = crypto.randomUUID();
			await page.route(
				(url) => url.searchParams.get("conversation") === kept,
				(route) =>
					route.continue({
						url: route.request().url().replace(kept, unknown),
					}),
			);
			await s.row(several).click();
			await card.waitFor();
			await s.say("다시 한 말");
			await words("답: 다시 한 말").waitFor();
			expect(sentTo).toHaveLength(2);
			expect(sentTo[1]).toBeString();
			expect(sentTo[1]).not.toBe(kept);
			expect(await words("처음 한 말").count()).toBe(0);
			expect(await dock.getByText("대화를 찾을 수 없습니다").count()).toBe(0);
			expect(s.errors.filter((e) => !/404/.test(e))).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"with no connected model the card stands, and the dock says what it says elsewhere",
	async () => {
		const s = await session({ models: false });
		try {
			await s.row(chosen(s.answer).several).click();
			await s.card.waitFor();
			await s.dock.getByText("Pi에서 연결한 모델이 없습니다").waitFor();
			expect(s.started).toEqual([]);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"a window on the remote address has the card without its buttons, and no conversation about it",
	async () => {
		const r = await remoteSetup();
		try {
			const { page, context } = r.browser;
			await context.setExtraHTTPHeaders(TAILNET);
			const answer = metricsFixture();
			const { several } = chosen(answer);
			publishedFrom(answer, several, { key: "one" });
			await inventedMetrics(page, answer);
			const sent: string[] = [];
			page.on("request", (request) => {
				if (request.method() === "POST")
					sent.push(new URL(request.url()).pathname);
			});
			await page.goto(`${r.origin}/#/metrics`);
			await page.getByTestId("channel-analysis").waitFor();
			await page.getByTestId("metrics-range-all").click();
			await page.getByTestId("metrics-more").click();
			await page
				.getByTestId(`metrics-video-${several.posts[0]?.videoId}`)
				.locator("th button")
				.click();
			await page.getByTestId("metrics-card").waitFor();
			const dock = page.getByTestId("ai-dock");
			await dock
				.getByText("이 영상에 대해서는 Mac의 Fishcut에서 말할 수 있습니다.")
				.waitFor();
			expect(await dock.getByRole("textbox").count()).toBe(0);
			expect(await page.getByTestId("metrics-card-edition").count()).toBe(0);
			expect(await page.getByTestId("metrics-card-open").count()).toBe(0);
			expect(sent.filter((path) => path.includes("/agent/"))).toEqual([]);
			expect(r.browser.errors).toEqual([]);
		} finally {
			await r.close();
		}
	},
);
