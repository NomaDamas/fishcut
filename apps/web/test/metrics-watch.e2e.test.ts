// proof: heavy browser
// 시청 유지 (#2865) in a real window: the fourth shape of the 지표 graph, what a pointer and the keyboard do on its lines,
// and what it says where a service gives no curve. The numbers are the invented answer of metrics-fixture.ts with
// made-up curves; the geometry and the words are metrics-watch.test.ts's.
import { afterAll, beforeAll, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	metricsReport,
	watchTop,
} from "@fishcut/core/publishing/metrics-report";
import axe from "axe-core";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { watchView } from "../src/pages/metrics/lib/curves.ts";
import { spotOf } from "../src/pages/metrics/lib/watch.ts";
import {
	type Corners,
	metricsFixture,
	pictureSvg,
	syncFixture,
	withCurves,
} from "./metrics-fixture.ts";
import { pickChannel, pickTone } from "./metrics-picks.ts";

setDefaultTimeout(180_000);

const tmp = mkdtempSync("/tmp/fc-watch.");
const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
let web = "";
beforeAll(async () => {
	mkdirSync(out, { recursive: true });
	web = await buildWeb(join(tmp, "web"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Answer = ReturnType<typeof metricsFixture>;
type Project = { id: string; name: string; path: string };

/** The newest video of the YouTube channel: watched again and again, so its line stands alone over the others. */
const ALONE = "post-004";
const FLAT: Corners = [
	[0, 130],
	[20, 130],
	[30, 118],
];

/** A video that loses many at two places, the later one more; its length is on no half second. */
const FALLS = "post-007";
const FALLING: Corners = [
	[0, 112],
	[3, 92],
	[8, 88],
	[10, 74],
	[14, 70],
	[16, 38],
	[23.7, 30],
];

async function session({
	viewport = { width: 1360, height: 900 },
	overlay,
	captions = {},
}: {
	viewport?: { width: number; height: number };
	/** Changes the invented answer before the page reads it, given two real projects of the daemon. */
	overlay?(answer: Answer, projects: Project[]): void;
	/** What the daemon would say about the captions of a post; a post without an answer is refused. */
	captions?: Record<string, object>;
} = {}) {
	const home = mkdtempSync(join(tmp, "home."));
	const daemon = await startDaemon({
		attach: false,
		env: {
			HOME: home,
			FISHCUT_PROJECTS_DIR: join(home, "projects"),
			FISHCUT_WEB_DIR: web,
			FISHCUT_KEY_STORE: "memory",
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_CHANNEL_SYNC: "off",
			FISHCUT_WEB_SYNC: "off",
			PI_OFFLINE: "1",
		},
	});
	const answer = withCurves(metricsFixture(), {
		[ALONE]: { seconds: 30, corners: FLAT },
		[FALLS]: { seconds: 23.7, corners: FALLING },
	});
	for (const name of ["원본 하나", "원본 둘"])
		await daemon.socketJson("/api/projects/open", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ create: true, name }),
		});
	const projects = (
		(await daemon.socketJson("/api/projects")) as { projects: Project[] }
	).projects.sort((a, b) => a.name.localeCompare(b.name, "ko"));
	overlay?.(answer, projects);
	const browser = await openBrowser({ outDir: out, viewport });
	const { page } = browser;
	await page.emulateMedia({ colorScheme: "dark" });
	await page.route("**/api/publishing/pictures/**", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: pictureSvg(new URL(route.request().url()).pathname),
		}),
	);
	await page.route("**/api/publishing/metrics*", (route) =>
		route.fulfill({ json: answer }),
	);
	await page.route("**/api/publishing/sync", (route) =>
		route.fulfill({ json: { ok: true, ...syncFixture() } }),
	);
	/** The posts whose captions were asked for, in order. */
	const asked: (string | null)[] = [];
	await page.route("**/api/publishing/captions*", (route) => {
		const post = new URL(route.request().url()).searchParams.get("post");
		asked.push(post);
		const said = captions[post ?? ""];
		return said
			? route.fulfill({ json: { ok: true, post, ...said } })
			: route.fulfill({
					status: 404,
					json: { error: { code: "post_not_found", message: "English words" } },
				});
	});
	await page.goto(`${await daemon.launchUrl()}#/metrics`);
	await page.getByTestId("channel-analysis").waitFor();
	await page.getByTestId("metrics-range-all").click();
	return {
		...browser,
		answer,
		projects,
		asked,
		report: (channelId?: string) =>
			metricsReport(answer, { now: Date.now(), channelId }),
		card: page.getByTestId("metrics-card"),
		tip: page.getByTestId("metrics-watch-tip"),
		surface: page.getByTestId("metrics-watch-surface"),
		line: (videoId: string) => page.getByTestId(`metrics-line-${videoId}`),
		async done() {
			await browser.close();
			await daemon.stop();
		},
	};
}

/** The name button of a video's row. */
const row = (page: Page, videoId: string) =>
	page.getByTestId(`metrics-video-${videoId}`).locator("th button");
const watchShape = (page: Page) =>
	page.getByTestId("metrics-view-watch").click();
const headings = (page: Page) =>
	page
		.getByTestId("metrics-table")
		.locator("thead th")
		.evaluateAll((all) =>
			all.map((th) => (th as HTMLElement).innerText.trim()),
		);
const isFocused = (el: Element) => el === document.activeElement;

type Session = Awaited<ReturnType<typeof session>>;
/** Where a second and a percent stand in the window. */
async function placeOf(s: Session, second: number, left: number) {
	await s.surface.scrollIntoViewIfNeeded();
	// the dock beside the page slides open after a pick, and the plot gets narrower with it
	const box = await until(async () => {
		const before = await s.surface.boundingBox();
		await Bun.sleep(60);
		const now = await s.surface.boundingBox();
		return now && JSON.stringify(before) === JSON.stringify(now) && now;
	}, "the graph stands still");
	const view = watchView(s.report("yt-a"));
	if (!box || !view) throw new Error("no graph");
	const { x, y } = spotOf({ second, left }, { ...box, across: view.across });
	return { x: box.x + x, y: box.y + y };
}
const hover = async (s: Session, second: number, left: number) => {
	const { x, y } = await placeOf(s, second, left);
	await s.page.mouse.move(x, y);
};
const press = async (s: Session, second: number, left: number) => {
	const { x, y } = await placeOf(s, second, left);
	await s.page.mouse.click(x, y);
};

browserTest(
	"시청 유지 has its own numbers, words and columns, and the other shapes keep theirs",
	async () => {
		const s = await session();
		const { page } = s;
		try {
			await pickChannel(page, "yt-a");
			await page.getByTestId("metrics-sort-likes").click();
			const others = await headings(page);
			// every number stands in the other shapes' table, the two of the curve and the report among the watch columns
			expect(others).toContain("초반 넘김");
			expect(others.indexOf("끝까지")).toBe(others.indexOf("시청 유지율") + 1);
			await watchShape(page);

			const report = s.report("yt-a");
			const view = watchView(report);
			if (!view) throw new Error("the fixture has no curve");
			const summary = page.getByTestId("metrics-summary");
			expect(await summary.locator("dt").allInnerTexts()).toEqual([
				"조회 중간값",
				"초반 넘김",
				"10초에 남음",
				"끝까지 남음",
				"시청 유지율",
				"평균 시청",
			]);
			expect(await page.getByTestId("metrics-views").count()).toBe(0);
			expect(
				await page.getByTestId("metrics-stat-early-skip").innerText(),
			).toContain("이 값이 평소입니다, 낮을수록 좋음");
			// the colours are the views' and the graph is not of views, so the buttons say whose they are
			expect(await page.getByTestId("metrics-tone-low").innerText()).toMatch(
				new RegExp(`^조회 낮음\\s+${view.tones.low.videos}$`),
			);
			const lines = page.locator('[data-testid^="metrics-line-"]');
			expect(await lines.count()).toBe(view.drawn.length);
			expect(await page.getByTestId("metrics-baseline").innerText()).toBe(
				`흰 선이 Harbor Clips 영상 ${view.drawn.length}편의 평소입니다. 처음이 100%를 넘는 것은 다시 본 것까지 세기 때문입니다. 조회가 100회가 안 되는 영상처럼 선이 없는 ${view.videos.length - view.drawn.length}편은 표에만 있습니다.`,
			);
			expect(await page.getByTestId("metrics-usual-word").innerText()).toBe(
				"평소",
			);
			// the line is in the text's ink: a light window names it by the colour it has there
			await page.emulateMedia({ colorScheme: "light" });
			await page.getByText(/^검은 선이 Harbor Clips/).waitFor();
			await page.emulateMedia({ colorScheme: "dark" });
			await page.getByText(/^흰 선이 Harbor Clips/).waitFor();

			// the table: the small curve is seen and not sorted by, and says itself in words
			const table = page.getByTestId("metrics-table");
			expect((await headings(page)).slice(1)).toEqual([
				"게시일",
				"조회",
				"평소 대비",
				"시청 유지",
				"초반 넘김",
				"시청 유지율",
				"끝까지",
				"평균 시청",
			]);
			expect(await page.getByTestId("metrics-sort-curve").count()).toBe(0);
			expect(
				await page
					.getByTestId(`metrics-video-${ALONE}`)
					.locator('td[data-column="curve"]')
					.getByRole("img")
					.getAttribute("aria-label"),
			).toBe("처음에 130%, 10초에 130%, 끝에 118% 남음");
			// 좋아요 is no column here, so the newest stand first; the order is there again in a shape that has it
			expect(
				await table.locator('th[aria-sort="descending"]').innerText(),
			).toBe("게시일");
			// a tone keeps its lines to press, and its chip says it as the button does
			await pickTone(page, "low");
			const low = view.drawn.filter((v) => v.tone === "low").length;
			expect(await lines.count()).toBe(low);
			expect(
				await page.getByTestId("metrics-filter-clear-tone").innerText(),
			).toContain("조회 낮음");
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				`영상 ${view.tones.low.videos}편`,
			);
			await page.getByTestId("metrics-filter-clear-tone").click();

			await page.getByTestId("metrics-view-video").click();
			expect(await headings(page)).toEqual(others);
			expect(
				await table.locator('th[aria-sort="descending"]').innerText(),
			).toBe("좋아요");
			expect(await page.getByTestId("metrics-tone-low").innerText()).toMatch(
				/^낮음\s+\d+\s*\d+%$/,
			);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the pointer takes the nearest line at its second; a press picks the video, and one on its own line never lets go",
	async () => {
		const s = await session();
		const { page, tip, card } = s;
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			await s.surface.waitFor();
			const usual = watchView(s.report("yt-a")) && s.report("yt-a");
			if (!usual) throw new Error("the fixture has no curve");
			await hover(s, 12, 126);
			await tip.waitFor();
			expect(await tip.innerText()).toContain("커피를 30초 만에 내리기 1편");
			expect(await tip.innerText()).toMatch(/12초에 130% 남음, 평소 \d+%/);
			// neither the pointer nor the plot's edge is under the tip, wherever it goes along the line
			for (const second of [0.5, 6, 18, 29]) {
				await hover(s, second, second < 21 ? 130 : 119);
				const at = await placeOf(s, second, 130);
				const [box, plot] = [
					await tip.boundingBox(),
					await s.surface.boundingBox(),
				];
				if (!box || !plot) throw new Error("no tip");
				expect(at.x < box.x || at.x > box.x + box.width).toBe(true);
				expect(box.x).toBeGreaterThanOrEqual(plot.x);
				expect(box.x + box.width).toBeLessThanOrEqual(plot.x + plot.width + 1);
				expect(box.y + box.height).toBeLessThanOrEqual(plot.y + plot.height);
			}
			// between the lines there is no tip, and a press there does nothing
			await hover(s, 45, 145);
			await tip.waitFor({ state: "detached" });
			await press(s, 45, 145);
			expect(await card.count()).toBe(0);

			await press(s, 12, 130);
			await card.waitFor();
			const line = s.line(ALONE);
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				"커피를 30초 만에 내리기 1편",
			);
			expect(await line.getAttribute("aria-pressed")).toBe("true");
			expect(await line.evaluate(isFocused)).toBe(true);
			expect(await page.getByTestId("metrics-picked-word").innerText()).toBe(
				"고른 영상",
			);
			// the dock came in and the plot is narrower: the same line is under the pointer at another place
			await press(s, 5, 130);
			await Bun.sleep(300);
			expect(await line.getAttribute("aria-pressed")).toBe("true");
			expect(await card.count()).toBe(1);
			// a filter fades the line and keeps the picked video's to press
			await pickTone(page, "low");
			expect(await line.count()).toBe(1);
			await page.getByTestId("metrics-filter-clear-tone").click();
			// the pick stays in the other shapes; its row lets it go
			await page.getByTestId("metrics-view-video").click();
			expect(
				await page
					.getByTestId(`metrics-bar-${ALONE}`)
					.getAttribute("aria-pressed"),
			).toBe("true");
			await page
				.getByTestId(`metrics-video-${ALONE}`)
				.locator("th button")
				.click();
			await card.waitFor({ state: "detached" });
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"moving along the lines draws none of the others again",
	async () => {
		const s = await session();
		const { page, tip } = s;
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			await hover(s, 4, 130);
			await tip.waitFor();
			// every point of a line is written with toFixed, two a point, a hundred points a line
			await page.evaluate(() => {
				const own = Number.prototype.toFixed;
				const counts = window as unknown as { written: number };
				counts.written = 0;
				Number.prototype.toFixed = function (digits) {
					counts.written++;
					return own.call(this, digits);
				};
			});
			for (let second = 4; second < 20; second += 0.5)
				await hover(s, second, 130);
			expect(await tip.innerText()).toContain("19.5초에 130% 남음");
			expect(
				await page.evaluate(
					() => (window as unknown as { written: number }).written,
				),
			).toBeLessThan(200);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the keyboard walks the videos in one tab stop, and Enter picks and lets go",
	async () => {
		const s = await session();
		const { page, tip, card } = s;
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			const lines = page.locator('[data-testid^="metrics-line-"]');
			const count = await lines.count();
			expect(
				await page
					.locator('[data-testid^="metrics-line-"][tabindex="0"]')
					.count(),
			).toBe(1);
			// the newest video is the stop, and it is the last
			await page.getByTestId("metrics-view-watch").focus();
			await page.keyboard.press("Tab");
			const last = lines.nth(count - 1);
			expect(await last.evaluate(isFocused)).toBe(true);
			expect(await last.getAttribute("aria-label")).toMatch(
				/^커피를 30초 만에 내리기 1편, \d+\. \d+\., 조회 [\d,]+, 10초에 130%, 끝에 118% 남음, 조회 평소 수준$/,
			);
			// what the focus is on shows as what the pointer is on does
			expect(await tip.innerText()).toContain("10초에 130% 남음");
			await page.keyboard.press("ArrowLeft");
			expect(await lines.nth(count - 2).evaluate(isFocused)).toBe(true);
			await page.keyboard.press("Home");
			expect(await lines.first().evaluate(isFocused)).toBe(true);
			await page.keyboard.press("End");
			expect(await last.evaluate(isFocused)).toBe(true);
			await page.keyboard.press("Enter");
			await card.waitFor();
			expect(await last.getAttribute("aria-pressed")).toBe("true");
			expect(await last.evaluate(isFocused)).toBe(true);
			await page.keyboard.press("Enter");
			await card.waitFor({ state: "detached" });

			// a filter fades the picked video's line, which keeps its button: letting go there leaves the focus on it, and
			// the button goes when the focus does, to another line or out of the graph
			const faded = s.line(ALONE);
			for (const key of ["ArrowLeft", "Tab"]) {
				await faded.focus();
				await page.keyboard.press("Enter");
				await card.waitFor();
				await page.getByTestId("metrics-tone-low").click();
				await faded.focus();
				await page.keyboard.press("Enter");
				await card.waitFor({ state: "detached" });
				expect(await faded.evaluate(isFocused)).toBe(true);
				expect(await faded.getAttribute("aria-pressed")).toBe("false");
				expect(await tip.innerText()).toContain("10초에 130% 남음");
				await page.keyboard.press(key);
				expect(await faded.count()).toBe(0);
				expect(
					await page.evaluate(
						() =>
							!!document.activeElement?.closest(
								'[data-testid^="metrics-line-"]',
							),
					),
				).toBe(key === "ArrowLeft");
				await page.getByTestId("metrics-tone-low").click();
			}
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"모든 채널 is about the videos on YouTube, and a channel without curves says why over the usual numbers",
	async () => {
		const s = await session();
		const { page, card } = s;
		try {
			const every = s.report();
			const view = watchView(every);
			if (!view) throw new Error("the fixture has no curve");
			const other = every.videos.findLast((v) => !view.videos.includes(v));
			if (!other) throw new Error("the fixture changed");
			await page.getByTestId(`metrics-bar-${other.posts[0]?.videoId}`).click();
			await card.waitFor();
			await watchShape(page);
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				`영상 ${view.videos.length}편`,
			);
			expect(await page.getByTestId("metrics-baseline").innerText()).toBe(
				`흰 선이 Harbor Clips 영상 ${view.drawn.length}편의 평소입니다. 처음이 100%를 넘는 것은 다시 본 것까지 세기 때문입니다. 조회가 100회가 안 되는 영상처럼 선이 없는 ${view.videos.length - view.drawn.length}편은 표에만 있습니다. Instagram과 TikTok은 초마다 남은 비율을 주지 않습니다.`,
			);
			// the numbers over the graph are of the same videos, not of the other services' too
			const middle = page.getByTestId("metrics-stat-median-views");
			const top = watchTop(every, Date.now());
			expect(top.medianViews.value).not.toBe(every.top.medianViews.value);
			expect(await middle.locator("dd").first().innerText()).toBe(
				(top.medianViews.value ?? 0).toLocaleString("ko-KR"),
			);
			expect(await middle.getAttribute("title")).toEndWith(
				top.medianViews.videos < view.videos.length
					? ` 영상 ${view.videos.length}편 가운데 ${top.medianViews.videos}편의 값입니다.`
					: "뺍니다.",
			);
			// the picked video has no place here and keeps its card
			expect(
				await page
					.getByTestId(`metrics-video-${other.posts[0]?.videoId}`)
					.count(),
			).toBe(0);
			expect(await page.getByTestId("metrics-card-name").innerText()).toBe(
				other.title,
			);
			await page.getByTestId("metrics-view-video").click();
			expect(
				await page
					.getByTestId(`metrics-bar-${other.posts[0]?.videoId}`)
					.getAttribute("aria-pressed"),
			).toBe("true");
			await watchShape(page);
			await page.keyboard.press("Escape");

			await pickChannel(page, "ig-a");
			const words = page.getByTestId("metrics-no-lines");
			expect(await words.innerText()).toMatch(
				/^Instagram은 몇 초에 나갔는지를 주지 않습니다\s+처음 3초 건너뜀과 평균 시청만 줍니다\. 두 숫자는 아래 표에 있습니다\.$/,
			);
			expect(await page.getByTestId("metrics-graph-watch").count()).toBe(0);
			expect(await page.getByTestId("metrics-baseline").count()).toBe(0);
			expect(await page.getByTestId("metrics-views").count()).toBe(1);
			const table = await headings(page);
			expect(table).toContain("3초 건너뜀");
			expect(table).toContain("평균 시청");
			expect(table).not.toContain("시청 유지");
			// the numbers are the other shapes', so the tone buttons and their chip are too
			const low = page.getByTestId("metrics-tone-low");
			expect(await low.innerText()).toMatch(/^낮음\s*\d+\s*\d+%$/);
			await low.click();
			expect(
				await page.getByTestId("metrics-filter-clear-tone").innerText(),
			).toBe("낮음");
			await low.click();
			await pickChannel(page, "tt-a");
			expect(await words.innerText()).toContain(
				"TikTok은 시청 숫자를 주지 않습니다",
			);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"a YouTube channel without a line says why, and few videos make no 평소",
	async () => {
		const s = await session({
			overlay(answer) {
				// three videos with a curve: they are drawn, and three are too few for a 평소
				for (const channel of answer.channel_analysis?.channels ?? []) {
					let kept = 0;
					for (const video of channel.videos)
						if (video.retention.length && ++kept > 3)
							Object.assign(video, { retention: [] });
				}
			},
		});
		const { page } = s;
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			expect(await page.locator('[data-testid^="metrics-line-"]').count()).toBe(
				3,
			);
			expect(await page.getByTestId("metrics-usual-line").count()).toBe(0);
			expect(await page.getByTestId("metrics-usual-word").count()).toBe(0);
			expect(await page.getByTestId("metrics-baseline").innerText()).toMatch(
				/^올린 지 하루가 지난 영상이 4편 이상 쌓이면 평소와 견줍니다\. 처음이/,
			);
			for (const channel of s.answer.channel_analysis?.channels ?? [])
				for (const video of channel.videos)
					Object.assign(video, { retention: [] });
			await page.reload();
			await page.getByTestId("channel-analysis").waitFor();
			await pickChannel(page, "yt-a");
			await watchShape(page);
			// most of them have the views for one: the words are those of such a video's card
			expect(await page.getByTestId("metrics-no-lines").innerText()).toMatch(
				/^곡선을 아직 읽지 않았습니다\s+다음 동기화 때 읽습니다\.$/,
			);
			await row(page, ALONE).click();
			expect(await page.getByTestId("metrics-no-curve").innerText()).toBe(
				"곡선을 아직 읽지 않았습니다. 다음 동기화 때 읽습니다.",
			);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

/** The slider of the card's curve: Base UI's own input, which the keyboard and a screen reader meet. */
const slider = (page: Page) =>
	page.getByRole("slider", { name: "영상의 시각" });
/** Waits until the card's line says this second. */
const standsAt = (page: Page, words: RegExp) =>
	page.getByTestId("metrics-curve-left").filter({ hasText: words }).waitFor();
const said = (page: Page) => slider(page).getAttribute("aria-valuetext");

browserTest(
	"the card stands at the second pressed in the graph, and its slider moves it without the page",
	async () => {
		const s = await session();
		const { page, card } = s;
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			await press(s, 12, 130);
			await card.waitFor();
			const left = page.getByTestId("metrics-curve-left");
			expect(await left.innerText()).toMatch(/^12초에 130% 남음 평소 \d+%$/);
			expect(await said(page)).toMatch(/^12초에 130% 남음, 평소 \d+%$/);
			// a second pressed on the same line moves the card, the same one again too once the card has gone elsewhere
			await press(s, 5, 130);
			await standsAt(page, /^5초에/);
			await slider(page).focus();
			await page.keyboard.press("ArrowRight");
			expect(await said(page)).toMatch(/^5\.5초에/);
			await page.keyboard.press("End");
			expect(await said(page)).toMatch(/^30초에 118% 남음/);
			await press(s, 5, 130);
			await standsAt(page, /^5초에/);

			// a press anywhere on the curve, and a drag from there; the graph keeps the pressed line and nothing of the page
			// is drawn again: a table of every video writes some hundred numbers with toFixed each time it is
			await page.getByTestId("metrics-more").click();
			const box = await page.getByTestId("metrics-curve-slider").boundingBox();
			if (!box) throw new Error("no slider");
			await page.evaluate(() => {
				const own = Number.prototype.toFixed;
				const counts = window as unknown as { written: number };
				counts.written = 0;
				Number.prototype.toFixed = function (digits) {
					counts.written++;
					return own.call(this, digits);
				};
			});
			const x = (second: number) => box.x + (second / 30) * box.width;
			await page.mouse.move(x(10), box.y + 100);
			await page.mouse.down();
			await standsAt(page, /^10초에 130%/);
			for (let second = 10; second <= 20; second += 0.5)
				await page.mouse.move(x(second), box.y + 20);
			await page.mouse.up();
			await standsAt(page, /^20초에 130%/);
			expect(
				await page.evaluate(
					() => (window as unknown as { written: number }).written,
				),
			).toBeLessThan(400);
			expect(await s.line(ALONE).getAttribute("aria-pressed")).toBe("true");

			// another video starts at its own second
			await page.getByTestId("metrics-view-video").click();
			await row(page, FALLS).click();
			await standsAt(page, /^14초에/);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the places a video lost more than usual are three buttons at most, and the one the card stands at is pressed",
	async () => {
		const s = await session();
		const { page, card } = s;
		try {
			await pickChannel(page, "yt-a");
			await row(page, FALLS).click();
			await card.waitFor();
			// it opens at the place that lost the most over 평소, not at the first one
			const places = page.locator('[data-testid^="metrics-drop-"]');
			expect(await places.allInnerTexts()).toEqual([
				expect.stringMatching(/^8~10초\s+-14%p$/),
				expect.stringMatching(/^14~16초\s+-31%p$/),
			]);
			expect(
				await page.getByTestId("metrics-drop-14").getAttribute("aria-pressed"),
			).toBe("true");
			await page.getByTestId("metrics-drop-8").click();
			expect(await said(page)).toMatch(/^8초에 88% 남음/);
			expect(
				await places.evaluateAll((all) =>
					all.map((el) => el.getAttribute("aria-pressed")),
				),
			).toEqual(["true", "false"]);
			// the video ends between two half seconds: its end is a second to stand at, and so is the one before
			await slider(page).focus();
			await page.keyboard.press("End");
			expect(await said(page)).toMatch(/^23\.7초에 30% 남음/);
			await page.keyboard.press("ArrowLeft");
			expect(await said(page)).toMatch(/^23초에/);
			// a video that lost no more than usual has no such list
			await row(page, ALONE).click();
			await standsAt(page, /^3초에 130%/);
			expect(await places.count()).toBe(0);
			expect(await card.innerText()).not.toContain("많이 나간 곳");
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"the card names the post a curve is of when it does not show that post alone, and says why there is none",
	async () => {
		const s = await session({
			overlay(answer) {
				// the video on three services, with the views for a curve
				for (const channel of answer.channel_analysis?.channels ?? [])
					for (const video of channel.videos) {
						const newest = video.observations.at(-1);
						if (video.videoId !== "post-002" || !newest) continue;
						Object.assign(newest.values, { views: 900 });
						Object.assign(video, {
							retention: [
								{
									fetchedAt: video.seenAt,
									points: [
										{ elapsed: 0.01, ratio: 1.1 },
										{ elapsed: 1, ratio: 0.4 },
									],
								},
							],
						});
					}
			},
		});
		const { page, card } = s;
		try {
			const curve = page.getByTestId("metrics-curve");
			const of = page.getByTestId("metrics-curve-post");
			const none = page.getByTestId("metrics-no-curve");
			await page.getByTestId("metrics-more").click();
			// the row is named by its first post, here the one on TikTok
			await row(page, "post-003").click();
			await curve.waitFor();
			expect(await of.innerText()).toBe("YouTube Harbor Clips");
			expect(await curve.innerText()).toContain("전체 평소");
			// chosen on Instagram, the curve is the same post's and so is the 평소
			await pickChannel(page, "ig-a");
			await row(page, "post-001").click();
			await curve.waitFor();
			expect(await of.innerText()).toBe("YouTube Harbor Clips");
			expect(await curve.innerText()).toContain("채널 평소");
			await row(page, "post-067").click();
			await none.waitFor();
			expect(await none.innerText()).toMatch(
				/^Instagram은 몇 초에 나갔는지를 주지 않습니다\.\s+같은 영상을 YouTube에도 올리면 그쪽 곡선이 여기에 나옵니다\.$/,
			);
			await pickChannel(page, "yt-a");
			await row(page, ALONE).click();
			await curve.waitFor();
			expect(await of.count()).toBe(0);
			await page.getByTestId("metrics-more").click();
			await row(page, "post-061").click();
			await none.waitFor();
			expect(await none.innerText()).toBe(
				"곡선이 아직 없습니다. 조회가 100회를 넘으면 그립니다.",
			);
			// a private post is compared with nothing
			await row(page, "post-069").click();
			await none.waitFor({ state: "detached" });
			expect(await card.count()).toBe(1);
			expect(await curve.count()).toBe(0);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

/** Gives the posts their projects. */
function publishedFrom(
	answer: Answer,
	projects: Record<string, { key: string; id?: string; missing?: true }>,
) {
	for (const channel of answer.channel_analysis?.channels ?? [])
		for (const post of channel.videos)
			if (projects[post.videoId])
				Object.assign(post, { project: projects[post.videoId] });
}
const line = (start_seconds: number, end_seconds: number, text: string) => ({
	start_seconds,
	end_seconds,
	text,
});

browserTest(
	"the card says the caption at its second, opens the editor there and hears of an edit, and the graph's tip asks for none",
	async () => {
		const captions: Record<string, object> = {
			[`youtube:${FALLS}`]: {
				lines: [
					line(0, 9, "창밖에 비가 옵니다"),
					line(9, 15, "우산을 펴고"),
					line(15, 16.5, "골목으로 나갑니다"),
					line(20, 23.7, "다음 편에서 만나요"),
				],
				project_seconds: 22.9,
			},
			[`youtube:${ALONE}`]: { none: "no_text_segments", project_seconds: 30 },
		};
		const s = await session({
			overlay(answer, [one]) {
				publishedFrom(answer, {
					[FALLS]: { key: "one", id: one?.id as string },
					[ALONE]: { key: "two" },
				});
			},
			captions,
		});
		const { page, card, tip, asked } = s;
		const [one, two] = s.projects as [Project, Project];
		try {
			await pickChannel(page, "yt-a");
			await watchShape(page);
			await hover(s, 3, 92);
			await tip.waitFor();
			expect(await tip.innerText()).not.toContain("「");
			expect(asked).toEqual([]);

			await row(page, FALLS).click();
			const caption = page.getByTestId("metrics-curve-caption");
			await caption.waitFor();
			expect(asked).toEqual([`youtube:${FALLS}`]);
			expect(await caption.innerText()).toBe("「우산을 펴고」");
			expect(await caption.getAttribute("title")).toBe(
				"지금 프로젝트의 자막입니다. 올린 뒤에 고쳤으면 영상의 말과 다를 수 있습니다.",
			);
			expect(await said(page)).toMatch(/^14초에 .*, 「우산을 펴고」$/);
			expect(await page.getByTestId("metrics-drop-14").innerText()).toContain(
				"우산을 펴고 골목으로 나갑니다",
			);
			const open = page.getByTestId("metrics-card-open");
			expect(await open.innerText()).toBe("편집기에서 14초 열기");
			// nothing under the caption moves while the second does, where words stand and where none do
			const top = (await open.boundingBox())?.y;
			await slider(page).focus();
			for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
			await caption.getByText("말이 없는 자리입니다.").waitFor();
			expect(await open.innerText()).toBe("편집기에서 17초 열기");
			expect((await open.boundingBox())?.y).toBe(top);
			await page.keyboard.press("ArrowRight");
			const editor = async (hash: string) => {
				const [tab] = await Promise.all([
					s.context.waitForEvent("page"),
					open.click(),
				]);
				await tab.waitForURL((url) => url.hash === hash);
				await tab.close();
			};
			// the video went up a little longer than its project: what is said at 17.5 seconds of it is earlier there
			await open.getByText("편집기에서 17.5초 열기").waitFor();
			await editor(`#/p/${one.id}?at=16.909`);
			// what the card has learnt the tip says too, and a pointer going by asks nothing
			const before = asked.length;
			await hover(s, 3, 92);
			await tip.getByText("「창밖에 비가 옵니다」").waitFor();
			expect(asked.length).toBe(before);

			// a project without words, of the right length and not in the list: opened by its post, at the second
			const opened: unknown[] = [];
			await page.route("**/api/projects/open", (route) => {
				const body = route.request().postDataJSON();
				if (!body?.post) return route.continue();
				opened.push(body);
				return route.fulfill({
					json: { ok: true, opened: true, project: two },
				});
			});
			await press(s, 12, 130);
			await open.getByText("편집기에서 12초 열기").waitFor();
			expect(await caption.count()).toBe(0);
			await editor(`#/p/${two.id}?at=12`);
			expect(opened).toEqual([{ post: `youtube:${ALONE}` }]);
			// the project is cut in its editor: back in this window the card hears of it, and a pick of the video too
			await row(page, FALLS).click();
			await caption.waitFor();
			expect(await open.innerText()).toBe("편집기에서 14초 열기");
			captions[`youtube:${FALLS}`] = { none: "length_differs" };
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await caption.waitFor({ state: "detached" });
			expect(await open.innerText()).toBe("편집기에서 열기");
			captions[`youtube:${FALLS}`] = {
				lines: [line(0, 23.7, "다시 쓴 말")],
				project_seconds: 23.7,
			};
			await row(page, ALONE).click();
			await row(page, FALLS).click();
			await caption.getByText("「다시 쓴 말」").waitFor();
			expect(await card.count()).toBe(1);
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"where the project is not the video as it went up, the editor opens without a second and nothing is said",
	async () => {
		const s = await session({
			overlay(answer, [one, two]) {
				publishedFrom(answer, {
					[FALLS]: { key: "one", id: one?.id as string },
					[ALONE]: { key: "another", id: one?.id as string },
					"post-009": { key: "gone", missing: true },
					// one video: its YouTube post, whose curve the card shows, and a newer 판 of another project
					"post-013": { key: "first", id: one?.id as string },
					"post-012": { key: "two", id: two?.id as string },
				});
				for (const channel of answer.channel_analysis?.channels ?? [])
					for (const video of channel.videos)
						if (video.videoId === "post-012" || video.videoId === "post-013")
							Object.assign(video, {
								title: "두 채널에 올린 영상",
								publishedAt: new Date(
									Date.now() -
										(video.videoId === "post-012" ? 40 : 60) * 3_600_000,
								).toISOString(),
							});
			},
			captions: {
				[`youtube:${FALLS}`]: { none: "length_differs" },
				"youtube:post-013": {
					lines: [line(0, 60, "처음부터 끝까지")],
					project_seconds: 60,
				},
			},
		});
		const { page, card, asked } = s;
		const [one] = s.projects as [Project, Project];
		try {
			const open = page.getByTestId("metrics-card-open");
			const curve = page.getByTestId("metrics-curve");
			const caption = page.getByTestId("metrics-curve-caption");
			await page.getByTestId("metrics-more").click();
			for (const [videoId, asks] of [
				[FALLS, 1],
				// refused: silent
				[ALONE, 2],
			] as const) {
				await row(page, videoId).click();
				await curve.waitFor();
				await page.waitForLoadState("networkidle");
				expect(asked.length).toBe(asks);
				expect(await open.innerText()).toBe("편집기에서 열기");
				expect(await caption.count()).toBe(0);
				expect(await card.innerText()).not.toContain("English");
			}
			// a folder that is gone is not asked about
			await row(page, "post-009").click();
			await page.getByTestId("metrics-card-why").waitFor();
			expect(asked.length).toBe(2);

			// the second is one of the curve's post, so that post's project opens, not the newest one's
			await row(page, "post-013").click();
			await caption.waitFor();
			expect(asked.at(-1)).toBe("youtube:post-013");
			await slider(page).focus();
			await page.keyboard.press("Home");
			const [tab] = await Promise.all([
				s.context.waitForEvent("page"),
				open.click(),
			]);
			await tab.waitForURL((url) => url.hash === `#/p/${one.id}?at=0`);
			await tab.close();
		} finally {
			await s.done();
		}
	},
);

browserTest(
	"nothing goes past the edge at any width, and the graph and the card pass the accessibility rules in both themes",
	async () => {
		const s = await session({
			overlay(answer, [one]) {
				publishedFrom(answer, {
					[FALLS]: { key: "one", id: one?.id as string },
				});
			},
			captions: {
				[`youtube:${FALLS}`]: {
					lines: [
						line(
							0,
							23.7,
							"한 줄에 다 들어가지 않을 만큼 길게 이어지는 자막이라 끝이 잘려야 합니다",
						),
					],
					project_seconds: 23.7,
				},
			},
		});
		const { page, card } = s;
		try {
			await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
			await page.route("**/watch-axe.js", (route) =>
				route.fulfill({
					body: axe.source,
					contentType: "application/javascript",
				}),
			);
			await page.addScriptTag({ url: "/watch-axe.js" });
			const scan = (within: string) =>
				page.evaluate(async (selector) => {
					const run = (globalThis as typeof globalThis & { axe: typeof axe })
						.axe;
					const result = await run.run(selector, {
						runOnly: {
							type: "tag",
							values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
						},
					});
					return result.violations.map((issue) => ({
						id: issue.id,
						nodes: issue.nodes.map((node) => node.target),
					}));
				}, within);
			// what stands on a line gets its place again in the frame after its graph has another width: no longer than that
			const fits = (selector: string, what: string) =>
				until(
					() =>
						page.evaluate(
							(all) =>
								all.every((each) => {
									const el = document.querySelector(each) as HTMLElement;
									return el.scrollWidth <= el.clientWidth;
								}),
							[selector, "body"],
						),
					`nothing of ${what} past the edge`,
					500,
				);
			await pickChannel(page, "yt-a");
			await watchShape(page);
			for (const width of [1360, 1024, 760, 360]) {
				await page.setViewportSize({ width, height: 900 });
				await s.surface.waitFor();
				await fits(".metrics-page", `the page at ${width}`);
				await row(page, FALLS).click();
				await page.getByTestId("metrics-curve-caption").waitFor();
				await fits("[data-testid=metrics-card]", `the card at ${width}`);
				if (width === 1360)
					for (const colorScheme of ["dark", "light"] as const) {
						await page.emulateMedia({ colorScheme });
						await page.getByText(/^(흰|검은) 선이/).waitFor();
						expect(await scan("[data-testid=channel-analysis]")).toEqual([]);
						expect(await scan("[data-testid=metrics-card]")).toEqual([]);
					}
				await page.keyboard.press("Escape");
				await card.waitFor({ state: "detached" });
			}
			expect(s.errors).toEqual([]);
		} finally {
			await s.done();
		}
	},
);
