import { expect, setDefaultTimeout } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	createAsset,
	createDocument,
	serializeDocument,
} from "../../../packages/core/document/index.ts";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { createDefaultKinds } from "../../../packages/core/kinds/index.ts";
import { PublishingStore } from "../../../packages/core/publishing/index.ts";
import {
	syntheticRows,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	type ModelAnswer,
	type ModelRequest,
	startFakeModel,
} from "../../../scripts/proof/e2e/fake-model.ts";
import {
	reportLines,
	runScenario,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { LISTS_REST_MS } from "../src/entities/reference/lib/rest.ts";

setDefaultTimeout(240_000);

// 레퍼런스 찾기 on this Mac (#2660) in a real window: a real daemon on a new data folder, an invented dataset, invented
// links and videos made from them. No service is asked: the YouTube pictures are answered here and everything else
// outside the daemon is counted and must be none.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);
const LINK = "https://www.youtube.com/shorts/abcdefghijk";
const MADE_FROM = "https://www.youtube.com/shorts/zzzzzzzzzzz";

const ago = (days: number) =>
	new Date(Date.now() - days * 86_400_000).toISOString();

/** Posts of the last weeks: forty by one maker (a kept word matches them), then thirty of others. */
function rows() {
	return Array.from({ length: 70 }, (_, i) => {
		const letter = "abcdefghijklmnopqrstuvwxyz"[i % 26];
		const youtube = i % 2 === 0;
		const video = `${letter?.repeat(8)}${100 + i}`;
		return {
			id: youtube ? `youtube:${video}` : `instagram:Fixture${i}`,
			platform: youtube ? "youtube" : "instagram",
			url: youtube
				? `https://www.youtube.com/shorts/${video}`
				: `https://www.instagram.com/reel/Fixture${i}/`,
			author: i < 40 ? "fixture_maker" : "sample_studio",
			community: null,
			text: i < 40 ? `자동화 시험 영상 ${i}` : `다른 시험 영상 ${i}`,
			published_at: ago(i % 3 === 0 ? 3 : 20).slice(0, 10),
			seconds: 20,
			vertical: true,
			metrics: {
				views: 1_000_000 - i * 1000,
				likes: 1,
				comments: 1,
				shares: null,
				upvotes: null,
				followers: 1,
			},
			rank: 0.5,
			reading: { why: "-", hook: "story", niche: "filler", topics: [] },
			beats: [],
		};
	});
}

/** A project that holds the link as its reference. */
function project(dir: string, name: string, url: string) {
	mkdirSync(join(dir, "media"), { recursive: true });
	const clip = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=0x335577:s=270x480:d=1:r=10",
		"-pix_fmt",
		"yuv420p",
		"-y",
		join(dir, "media", "ref.mp4"),
	]);
	if (clip.exitCode !== 0) throw new Error("fixture video encoding failed");
	const doc = {
		...createDocument({
			name,
			canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(createDefaultKinds(), {
				id: "ref",
				kind: "reference",
				source: {
					root: "project",
					path: "media/ref.mp4",
					sha256: "a".repeat(64),
				},
				props: {
					duration_us: 1_000_000,
					width: 540,
					height: 960,
					has_audio: false,
					source_url: url,
				},
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
}

browserTest(
	"references: a new folder, links, words, windows of the list, 영상 분석, 보관함 and narrow windows",
	async () => {
		// the real path: publish records name their project as the daemon has it
		const tmp = realpathSync(mkdtempSync("/tmp/fc-refs."));
		const home = join(tmp, "home");
		const projects = join(home, "projects");
		project(join(projects, "posted"), "올린 영상", MADE_FROM);
		project(join(projects, "draft"), "손보는 영상", MADE_FROM);
		const web = await buildWeb(join(tmp, "dist"));
		const source = writeSyntheticDataset(join(tmp, "posts"), { rows: rows() });
		/** What the agent does before its next answer, and what it answers where a step says. */
		let onAsk: (() => Promise<unknown>) | undefined;
		let answerAs: ((request: ModelRequest) => ModelAnswer) | undefined;
		const model = startFakeModel(join(home, "pi"), async (request) => {
			await onAsk?.();
			return answerAs?.(request) ?? "시험 답입니다.";
		});
		const daemon = await startDaemon({
			attach: false,
			env: {
				HOME: home,
				PI_OFFLINE: "1",
				PI_CODING_AGENT_DIR: join(home, "pi"),
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROJECTS_DIR: projects,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				FISHCUT_CHANNEL_SYNC: "off",
				FISHCUT_WEB_SYNC: "off",
				YOUTUBE_DATA_API_KEY: "",
			},
		});
		const post = (path: string, body: object) =>
			daemon.socketJson(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		/** Every address the page asked for that is not this daemon's. */
		const outside: string[] = [];
		/** The page's writes, as "POST /api/discover/import". */
		const writes: string[] = [];
		let analysis = "";
		try {
			const report = await runScenario({
				name: "references",
				url: `${await daemon.launchUrl()}#/references`,
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "shots"),
				viewport: { width: 1440, height: 900 },
				steps: [
					{
						id: "a-new-folder-says-what-to-do",
						async run({ page }) {
							page.on("request", (r) => {
								const url = new URL(r.url());
								if (
									/^https?:$/.test(url.protocol) &&
									!["127.0.0.1", "localhost"].includes(url.hostname) &&
									url.hostname !== "i.ytimg.com"
								)
									outside.push(r.url());
								if (r.method() !== "GET")
									writes.push(`${r.method()} ${url.pathname}`);
							});
							await page.route("https://i.ytimg.com/**", (route) =>
								route.fulfill({ contentType: "image/png", body: PNG }),
							);
							// TikTok and Instagram pictures are not fetched in this test
							await page.route("**/api/discover/datasets/*/pictures", (route) =>
								route.fulfill({
									json: { ok: true, items: [], thumbnails: null },
								}),
							);
							await page.reload();
							const empty = page.getByTestId("browse-empty");
							await empty.waitFor();
							const words = await empty.innerText();
							expect(words).toContain("링크를 붙이면");
							await empty
								.getByRole("button", { name: "YouTube API 키 설정" })
								.waitFor();
							expect(await page.getByTestId("post-card").count()).toBe(0);
							await page.getByTestId("references-shelf").click();
							await page.getByTestId("shelf-card").first().waitFor();
							// the two videos already hold one reference: the shelf has it before anything is kept by hand
							expect(await page.getByTestId("shelf-card").count()).toBe(1);
							await page.getByTestId("references-browse").click();
							return "no data: the empty 둘러보기 says what to do, and the videos' reference is in 보관함";
						},
					},
					{
						id: "a-link-is-kept",
						async run({ page }) {
							const input = page.getByTestId("references-input");
							await input.fill(LINK);
							await expectText(page.getByTestId("references-send"), "담기");
							await input.press("Enter");
							const kept = page.getByTestId("references-kept");
							await kept.waitFor();
							await until(
								async () =>
									(await kept.innerText()).includes("보관함에 담았습니다."),
								"the kept line",
							);
							await until(
								async () => (await input.inputValue()) === "",
								"the input empties",
							);
							await input.fill(LINK);
							await input.press("Enter");
							await until(
								async () =>
									(await kept.innerText()).includes("이미 보관함에 있습니다."),
								"the second time",
							);
							await expectText(
								page.getByTestId("references-shelf"),
								"보관함 2",
							);
							// the line goes by its own button: the focus is not lost with it
							await kept.getByRole("button", { name: "닫기" }).focus();
							await page.keyboard.press("Enter");
							await focused(input);
							expect(await kept.count()).toBe(0);
							return "the video link was kept, and said so the second time";
						},
					},
					{
						id: "a-link-that-cannot-be-kept-is-not-sent",
						async run({ page }) {
							const before = writes.length;
							const input = page.getByTestId("references-input");
							await input.fill(
								"https://x.com/someone/status/1000000000000000001",
							);
							await input.press("Enter");
							await expectText(
								page.getByTestId("references-refused"),
								"X 링크는 지금 담을 수 없습니다.",
							);
							expect(writes.length).toBe(before);
							await input.fill("");
							return "an X link says why and nothing was sent";
						},
					},
					{
						id: "two-windows-of-one-list",
						async run({ page }) {
							await post("/api/discover/datasets", { path: source });
							await post("/api/discover/words", { text: "자동화" });
							await page.reload();
							const first = page.getByTestId("browse-first");
							await first.getByTestId("post-card").first().waitFor();
							expect(await first.getByTestId("post-card").count()).toBe(18);
							await expectText(first.locator("h2 + span"), "40개");
							const rest = page.getByTestId("browse-rest");
							expect(await rest.getByTestId("post-card").count()).toBe(12);
							await page.getByTestId("browse-more-first").click();
							await until(
								async () =>
									(await first.getByTestId("post-card").count()) === 40,
								"the rest of the first part",
							);
							// every number of a dataset is an outside observation, and says so on the card
							await expectText(
								first.getByTestId("post-card").first().locator("small"),
								"외부 관측",
							);
							await page.getByTestId("references-service-youtube").click();
							await until(
								async () =>
									(await page
										.locator(
											'[data-testid="post-card"][data-platform="instagram"]',
										)
										.count()) === 0,
								"only YouTube",
							);
							await page.getByTestId("references-service-youtube").click();
							return "40 of the kept word first, 30 others after, read on by 더 보기";
						},
					},
					{
						id: "a-late-answer-does-not-cover-a-new-one",
						async run({ page }) {
							let release = () => {};
							const held = new Promise<void>((resolve) => {
								release = resolve;
							});
							let holding = 0;
							await page.route(
								"**/api/discover/browse?*days=7*",
								async (route) => {
									holding++;
									await held;
									await route.continue();
								},
							);
							await page.getByTestId("period-7").click();
							await until(async () => holding > 0, "the week is asked");
							await page.getByTestId("period-all").click();
							// the dataset's posts and the link kept above, which has no day and so is in 전체 only
							const count = page.getByTestId("group-all").locator("span");
							await until(
								async () => (await count.innerText()) === "71",
								"all of them",
							);
							release();
							await page.waitForTimeout(800);
							expect(await count.innerText()).toBe("71");
							await page.unroute("**/api/discover/browse?*days=7*");
							await page.getByTestId("period-30").click();
							return "the held week's answer arrived after 전체 and changed nothing";
						},
					},
					{
						id: "a-creator-and-follow",
						async run({ page }) {
							const card = page
								.locator('[data-testid="post-card"][data-platform="instagram"]')
								.first();
							await card.getByRole("button", { name: "fixture_maker" }).click();
							const creator = page.getByTestId("references-creator");
							await creator.waitFor();
							await page.getByTestId("browse-one").waitFor();
							await page.getByTestId("references-creator-follow").click();
							await until(
								async () => (await creator.innerText()).includes("팔로우 해제"),
								"followed",
							);
							await page.getByTestId("references-creator-drop").click();
							await page.getByTestId("group-follow").click();
							await page.getByTestId("references-accounts").waitFor();
							await page
								.getByTestId("follow-account-instagram:fixture_maker")
								.click();
							await page
								.getByTestId("follow-refresh-instagram:fixture_maker")
								.waitFor();
							await page.getByTestId("group-all").click();
							return "one maker's posts, followed from there, and its account under 팔로우";
						},
					},
					{
						id: "words",
						async run({ page, expectErrors }) {
							// the daemon has no YouTube key here: the search is refused and says so
							expectErrors((e) => e.includes("/api/discover/search"));
							const input = page.getByTestId("references-input");
							await input.fill("시험 영상 4");
							await expectText(page.getByTestId("references-send"), "찾기");
							await input.press("Enter");
							await page.getByTestId("search-have").waitFor();
							await page.getByTestId("search-found-youtube").waitFor();
							await page.getByTestId("references-key-setting").waitFor();
							await page.getByTestId("references-keep-word").focus();
							await page.keyboard.press("Enter");
							await until(
								async () =>
									(await page.getByTestId("group-word").count()) === 2,
								"the word is kept",
							);
							// its button went once the daemon answered
							await focused(input);
							await page.getByTestId("references-clear-search").click();
							await page.getByTestId("browse-first").waitFor();
							return "words search what is here and YouTube, and are kept as a button";
						},
					},
					{
						id: "writings-and-a-removed-dataset",
						async run({ page }) {
							const writings = writeSyntheticDataset(join(tmp, "writings"), {
								manifest: { id: "fixture-set-b" },
								rows: syntheticRows().filter((r) => r.platform === "reddit"),
							});
							await post("/api/discover/datasets", { path: writings });
							await page.getByTestId("period-all").click();
							const reddit = page.getByTestId("references-service-reddit");
							await reddit.click();
							const card = page.getByTestId("post-card");
							await until(
								async () => (await card.count()) === 1,
								"the one writing",
								15_000,
							);
							// a writing shows its words where a video has its picture, and only opens
							await expectText(card, "합성 레딧 글");
							await expectText(card, "추천");
							expect(await card.getByTestId("card-keep").count()).toBe(0);
							await expectText(
								card.getByTestId("card-action"),
								"AI 작업실에 붙이기",
							);
							expect(await card.locator("a").getAttribute("rel")).toBe(
								"noopener noreferrer",
							);
							await post("/api/discover/datasets/fixture-set-b/remove", {});
							await until(
								async () => (await card.count()) === 0,
								"the removed dataset's cards go",
								30_000,
							);
							await reddit.click();
							await page.getByTestId("period-30").click();
							return "a writing opens or is talked about, and a dataset removed outside leaves with nothing pressed";
						},
					},
					{
						id: "keyboard-to-analysis",
						async run({ page }) {
							const card = page.getByTestId("post-card").first();
							await card.waitFor();
							const keep = card.getByTestId("card-keep");
							await keep.focus();
							await page.keyboard.press("Enter");
							await until(
								async () =>
									(await keep.getAttribute("aria-label")) === "보관함에서 빼기",
								"kept by the keyboard",
							);
							// the next stop is the card's own button, seen once it has the focus
							await page.keyboard.press("Tab");
							const action = card.getByTestId("card-action");
							await until(
								async () =>
									await action.evaluate((el) => el === document.activeElement),
								"the card's button has the focus",
							);
							await until(
								async () =>
									(await action.evaluate(
										(el) => getComputedStyle(el).opacity,
									)) === "1",
								"and is seen",
							);
							// the making of the analysis is held: its screen shows the shape of a talk, not an empty prompt
							let release = () => {};
							const held = new Promise<void>((resolve) => {
								release = resolve;
							});
							await page.route(/\/api\/projects$/, async (route) => {
								if (route.request().method() === "POST") await held;
								await route.continue();
							});
							await page.keyboard.press("Enter");
							await page.getByTestId("skeleton").first().waitFor();
							expect(page.url().endsWith("#/analysis")).toBe(true);
							release();
							await until(
								async () => /#\/analysis\/.+/.test(page.url()),
								"the analysis opens",
								30_000,
							);
							await page.unroute(/\/api\/projects$/);
							analysis = page.url().split("#/analysis/")[1] ?? "";
							await until(
								async () => model.requests.length === 1,
								"the link was sent as the first words",
								30_000,
							);
							return "the bookmark and 영상 분석에서 열기 work from the keyboard, with shapes while it is made";
						},
					},
					{
						id: "the-same-analysis-again",
						async run({ page }) {
							await page.getByTestId("nav-references").click();
							await page
								.getByTestId("post-card")
								.first()
								.getByTestId("card-action")
								.click();
							await until(
								async () => page.url().endsWith(`#/analysis/${analysis}`),
								"the same analysis",
								30_000,
							);
							await page.waitForTimeout(1500);
							expect(model.requests.length).toBe(1);
							return "the analysis that exists is opened, not made again, and nothing is sent again";
						},
					},
					{
						id: "an-analysis-that-cannot-be-made",
						async run({ page, expectErrors }) {
							expectErrors(
								(e) => e.includes("/api/projects") || e.includes("500"),
							);
							await page.route(/\/api\/projects$/, (route) =>
								route.request().method() === "POST"
									? route.fulfill({
											status: 500,
											contentType: "application/json",
											body: JSON.stringify({
												error: { code: "test", message: "시험 오류" },
											}),
										})
									: route.continue(),
							);
							await page.getByTestId("nav-references").click();
							const card = page.getByTestId("post-card").nth(1);
							await card.hover();
							await card.getByTestId("card-action").click();
							await page.getByText("시험 오류").waitFor();
							const prompt = page.locator("textarea").first();
							expect(await prompt.inputValue()).toContain("http");
							await prompt.fill("");
							await page.unroute(/\/api\/projects$/);
							return "the link stays in 영상 분석's prompt with the reason";
						},
					},
					{
						id: "shelf-and-made-videos",
						async run({ page }) {
							const data = join(dirname(daemon.socket), "data");
							const store = new PublishingStore(join(data, "publishing"));
							store.saveChannel({
								id: "ig",
								platform: "instagram",
								name: "시험 채널",
								account: { id: "a", title: "시험 채널" },
								createdAt: ago(100),
							});
							store.saveRecord({
								id: "one",
								project: join(projects, "posted"),
								channelId: "ig",
								platform: "instagram",
								filename: "x.mp4",
								sha256: "one",
								bytes: 1,
								title: "올린 영상",
								privacy: "public",
								postId: "p-one",
								status: "complete",
								approval: "a",
								createdAt: ago(60),
							});
							store.saveSnapshot({
								recordId: "one",
								platform: "instagram",
								fetchedAt: ago(1),
								values: { views: 4321 },
								gaps: [],
							});
							await post(
								`/api/discover/candidates/youtube%3Aabcdefghijk/save`,
								{
									user_notes: "첫 컷이 짧다",
								},
							);
							await page.getByTestId("nav-references").click();
							await page.getByTestId("references-shelf").click();
							await page.getByTestId("shelf-memo").first().waitFor();
							await expectText(
								page.getByTestId("shelf-memo").first(),
								"내 메모: 첫 컷이 짧다",
							);
							// what the agent or the terminal keeps shows with nothing pressed here
							const held = await page.getByTestId("shelf-card").count();
							const { candidate } = (await post("/api/discover/import", {
								url: "https://www.youtube.com/shorts/yyyyyyyyyyy",
							})) as { candidate: { id: string } };
							await post(
								`/api/discover/candidates/${encodeURIComponent(candidate.id)}/save`,
								{},
							);
							await shownAgain(page);
							await until(
								async () =>
									(await page.getByTestId("shelf-card").count()) === held + 1,
								"a reference kept elsewhere shows when the window is shown again",
							);
							const made = page.locator(
								'[data-testid="shelf-card"][data-id="youtube:zzzzzzzzzzz"]',
							);
							// a reference only the videos hold stays: its bookmark cannot be pressed
							expect(await made.getByTestId("card-keep").isDisabled()).toBe(
								true,
							);
							// one kept by hand and held by a video too: letting go of it says why it stays
							await post("/api/discover/import", { url: MADE_FROM });
							await post(
								"/api/discover/candidates/youtube%3Azzzzzzzzzzz/save",
								{},
							);
							await shownAgain(page);
							await until(
								async () => !(await made.getByTestId("card-keep").isDisabled()),
								"it is a kept one now",
							);
							await made.getByTestId("card-keep").click();
							await expectText(
								page.getByTestId("references-notice"),
								"이걸로 만든 영상이 있어 보관함에는 남습니다.",
							);
							await until(
								async () => await made.getByTestId("card-keep").isDisabled(),
								"and it is there still, held by the video",
							);
							await page.getByTestId("shelf-posted").click();
							expect(await page.getByTestId("shelf-card").count()).toBe(1);
							await made.locator("[data-posted]").click();
							await until(
								async () => page.url().endsWith("#/metrics"),
								"지표 opens",
							);
							// the post is two months old: it is picked over the whole period
							await until(
								async () =>
									(await page.getByTestId("ai-dock").innerText()).includes(
										"올린 영상",
									),
								"the picked video stands in the dock",
								15_000,
							);
							await page.getByTestId("nav-references").click();
							await page.getByTestId("references-shelf").click();
							// a tab's editor opens in a window of its own
							const [editor] = await Promise.all([
								page.waitForEvent("popup"),
								made
									.locator(
										"button:not([data-posted])[data-testid='shelf-made']",
									)
									.click(),
							]);
							await until(
								async () => editor.url().includes("#/p/"),
								"the editor opens",
								15_000,
							);
							// an open from here is the person's own: 홈 puts that video first (#2726)
							await until(
								async () =>
									(
										(await daemon.json("/api/projects")) as {
											projects: { name: string; app_opened_at?: string }[];
										}
									).projects.some(
										(p) => p.name === "손보는 영상" && p.app_opened_at,
									),
								"the open is counted",
							);
							await editor.close();
							return "memo shown, a made-only reference stays, and the made videos open 지표 and the editor";
						},
					},
					{
						id: "a-writing-attached-to-the-dock",
						async run({ page }) {
							await page.getByTestId("references-browse").click();
							await post("/api/discover/datasets", {
								path: writeSyntheticDataset(join(tmp, "talked"), {
									manifest: { id: "fixture-set-c" },
									rows: syntheticRows().filter((r) => r.platform === "reddit"),
								}),
							});
							const talked: Record<string, unknown>[] = [];
							page.on("request", (r) => {
								if (r.method() === "POST" && r.url().includes("/prompt"))
									talked.push(r.postDataJSON());
							});
							await page.getByTestId("period-all").click();
							const reddit = page.getByTestId("references-service-reddit");
							await reddit.click();
							const card = page.getByTestId("post-card");
							await until(
								async () => (await card.count()) === 1,
								"the one writing",
								15_000,
							);
							const id = (await card.getAttribute("data-id")) ?? "";
							const toggle = page.getByTestId("ai-dock-toggle");
							const expanded = () => toggle.getAttribute("aria-expanded");
							const dock = page.getByTestId("ai-dock");
							const attached = page.getByTestId("attached-post");
							const field = dock.getByRole("textbox", { name: "프롬프트" });
							const log = dock.getByRole("log");
							const attach = () => card.getByTestId("card-action").click();
							const say = async (words: string) => {
								await field.fill(words);
								await dock
									.getByRole("button", { name: "전송", exact: true })
									.click();
							};
							/** Lets go of the post: the dock is then `open` as it was before the post was attached. */
							const letGo = async (
								how: () => Promise<unknown>,
								open: "true" | "false",
							) => {
								await how();
								await until(
									async () => (await attached.count()) === 0,
									"the post is let go of",
								);
								await until(
									async () => (await expanded()) === open,
									"the dock as it was",
								);
							};

							// first from a shut dock
							if ((await expanded()) === "true") await toggle.click();
							await until(
								async () => (await expanded()) === "false",
								"the dock is shut",
							);
							await attach();
							await expectText(attached, "합성 레딧 글");
							expect(await field.getAttribute("placeholder")).toBe(
								"이 글에 대해 말하기",
							);
							await say("이 글 어때");
							await until(
								async () => (await log.innerText()).includes("시험 답입니다."),
								"the answer",
								30_000,
							);
							// the post goes by its id alone, and the model is told which
							expect(talked.at(-1)?.text).toBe("이 글 어때");
							expect(talked.at(-1)?.reference).toBe(id);
							expect(talked.at(-1)?.post).toBeUndefined();
							expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(
								id,
							);
							await letGo(
								() =>
									dock.getByRole("button", { name: "AI 작업실 닫기" }).click(),
								"false",
							);

							// then from an open one: the usual conversation knows nothing of the post
							await toggle.click();
							await field.waitFor();
							await attach();
							// the same post again has its conversation back
							await until(
								async () => (await log.innerText()).includes("이 글 어때"),
								"the post's conversation is kept",
							);
							// Escape in the screen's own input is that input's
							await page.getByTestId("references-input").press("Escape");
							await page.waitForTimeout(300);
							expect(await attached.count()).toBe(1);
							// anywhere else it lets go beside the column
							await letGo(
								() => card.getByTestId("card-action").press("Escape"),
								"true",
							);
							await until(
								async () => !(await dock.innerText()).includes("이 글 어때"),
								"the usual conversation is back",
							);

							// a project made in that conversation: the dock goes on there with the card
							await attach();
							answerAs = (request) =>
								request.last.role === "tool"
									? "만들었습니다."
									: {
											name: "project_create",
											args: { name: "붙인 글 영상" },
										};
							await say("이 글로 영상 만들어 줘");
							await until(
								async () =>
									(await field.getAttribute("placeholder")) ===
									"무엇을 바꿀까요?",
								"the dock goes on in the project",
								30_000,
							);
							await until(
								async () => (await log.innerText()).includes("만들었습니다."),
								"with what was said",
								30_000,
							);
							expect(await attached.count()).toBe(1);
							answerAs = undefined;

							// a visit to another view lets go of it
							await page.getByTestId("nav-home").click();
							await page.getByTestId("nav-references").click();
							await page.getByTestId("post-card").first().waitFor();
							expect(await attached.count()).toBe(0);
							return "attached, said by its id, let go by close and Escape, carried into a new project";
						},
					},
					{
						id: "a-writing-by-the-keyboard-alone",
						async run({ page, expectErrors }) {
							expectErrors(
								(e) => e.includes("404") || e.includes("no_reference"),
							);
							await page.getByTestId("period-all").click();
							const reddit = page.getByTestId("references-service-reddit");
							await reddit.press("Enter");
							const card = page.getByTestId("post-card");
							await until(
								async () => (await card.count()) === 1,
								"the one writing",
								15_000,
							);
							const button = card.getByTestId("card-action");
							const toggle = page.getByTestId("ai-dock-toggle");
							const attached = page.getByTestId("attached-post");
							const dock = page.getByTestId("ai-dock");
							const field = dock.getByRole("textbox", { name: "프롬프트" });
							const log = dock.getByRole("log");
							const focused = (target: typeof button, what: string) =>
								until(
									() => target.evaluate((el) => el === document.activeElement),
									what,
								);
							const gone = () =>
								until(
									async () => (await attached.count()) === 0,
									"the post is let go of",
								);
							/** Enter on the focused button: the post is attached and the cursor is in the prompt. */
							const attach = async () => {
								await page.keyboard.press("Enter");
								await attached.waitFor();
								await focused(field, "the prompt has the focus");
							};
							const say = async (words: string) => {
								await page.keyboard.type(words);
								// the conversation has been read: Enter before that sends nothing
								await until(
									() =>
										dock
											.getByRole("button", { name: "전송", exact: true })
											.isEnabled(),
									"the words can be sent",
								);
								await page.keyboard.press("Enter");
								await until(
									async () => {
										const text = await log.innerText();
										return (
											text.includes(words) &&
											text
												.slice(text.lastIndexOf(words))
												.includes("시험 답입니다.")
										);
									},
									`the answer to ${words}`,
									30_000,
								);
							};

							// the column, then the drawer of a narrow window
							for (const width of [1440, 760]) {
								await page.setViewportSize({ width, height: 900 });
								// from the card's own link to its button
								await card.getByRole("link").focus();
								await page.keyboard.press("Tab");
								await focused(button, "the card's button has the focus");
								await attach();
								await say(`${width}에서 처음 한 말`);
								// an Escape that ends a syllable being composed is the input method's
								await field.evaluate((el) =>
									el.dispatchEvent(
										new KeyboardEvent("keydown", {
											key: "Escape",
											isComposing: true,
											bubbles: true,
											cancelable: true,
										}),
									),
								);
								await page.waitForTimeout(300);
								expect(await attached.count()).toBe(1);
								await page.keyboard.press("Escape");
								await gone();
								await focused(button, "the focus is back on the card's button");
								// the same card goes on with what was said
								await attach();
								expect(await log.innerText()).toContain(
									`${width}에서 처음 한 말`,
								);
								await say(`${width}에서 이어서 한 말`);
								await page.keyboard.press("Escape");
								await gone();
								await focused(button, "and back again");
							}
							await page.setViewportSize({ width: 1440, height: 900 });

							// the dock's key while typing: the post goes and the focus is on its button, not lost
							await button.focus();
							await attach();
							await page.keyboard.press("Control+Backslash");
							await gone();
							await focused(button, "the focus is on the card's button");

							// a card that left the list meanwhile: the toolbar's button takes the focus
							await attach();
							await page
								.getByTestId("references-service-youtube")
								.press("Enter");
							await until(
								async () =>
									(await page
										.locator(
											'[data-testid="post-card"][data-platform="reddit"]',
										)
										.count()) === 0,
								"the writing left the list",
								15_000,
							);
							await field.focus();
							await page.keyboard.press("Escape");
							await gone();
							await focused(toggle, "the toolbar's button has the focus");
							await reddit.press("Enter");

							// the post is gone by the time the words go: said in Korean, and the words stay
							await button.focus();
							await attach();
							await post("/api/discover/datasets/fixture-set-c/remove", {});
							await page.keyboard.type("지운 뒤에 한 말");
							await until(
								() =>
									dock
										.getByRole("button", { name: "전송", exact: true })
										.isEnabled(),
								"the words can be sent",
							);
							await page.keyboard.press("Enter");
							await until(
								async () =>
									(await dock.innerText()).includes(
										"붙인 글을 둘러보기에서 찾을 수 없습니다.",
									),
								"the refusal is said",
							);
							await until(
								async () => (await field.inputValue()) === "지운 뒤에 한 말",
								"the words are back",
							);
							await page.keyboard.press("Escape");
							await gone();
							return "attached, said and let go by the keyboard alone, beside the page and in the drawer";
						},
					},
					{
						id: "an-answer-is-read-at-once",
						async run({ page }) {
							// the screen's own timed reading is stopped, so only the answer's reading can bring the word
							await page.addInitScript((rest) => {
								const every = window.setInterval.bind(window);
								window.setInterval = ((run: () => void, ms?: number) =>
									ms === rest
										? 0
										: every(run, ms)) as typeof window.setInterval;
							}, LISTS_REST_MS);
							await page.goto(`${await daemon.launchUrl()}#/references`);
							await page.getByTestId("post-card").first().waitFor();
							const dock = page.getByTestId("ai-dock");
							if ((await dock.count()) === 0)
								await page.getByTestId("ai-dock-toggle").click();
							onAsk = () => post("/api/discover/words", { text: "새낱말" });
							await dock
								.getByRole("textbox", { name: "프롬프트" })
								.fill("새낱말을 담아 줘");
							await dock
								.getByRole("button", { name: "전송", exact: true })
								.click();
							await until(
								async () =>
									(await page
										.getByTestId("group-word")
										.filter({ hasText: "새낱말" })
										.count()) === 1,
								"the word kept while the agent answered",
								// less than one timed reading, should the stop above ever miss it
								LISTS_REST_MS - 1_000,
							);
							onAsk = undefined;
							return "what the agent kept is on screen when its answer ends";
						},
					},
					{
						id: "one-maker-of-one-service-and-long-words",
						async run({ page, expectErrors }) {
							// no YouTube key: every search is refused and says so
							expectErrors((e) => e.includes("/api/discover/search"));
							await page.goto(`${await daemon.launchUrl()}#/references`);
							await page.setViewportSize({ width: 1440, height: 900 });
							const cards = page.getByTestId("post-card");
							const instagram = page.getByTestId(
								"references-service-instagram",
							);
							// the fixture's maker posts on YouTube and on Instagram under one name
							await page
								.locator('[data-testid="post-card"][data-platform="instagram"]')
								.first()
								.getByRole("button", { name: "fixture_maker" })
								.click();
							await page.getByTestId("browse-one").waitFor();
							expect(
								await page
									.locator(
										'[data-testid="post-card"]:not([data-platform="instagram"])',
									)
									.count(),
							).toBe(0);
							expect(await instagram.getAttribute("aria-pressed")).toBe("true");
							// the counts are of the maker's service only, and a press would show every service
							for (const group of ["group-all", "group-follow", "group-word"])
								expect(
									await page.getByTestId(group).first().innerText(),
								).not.toMatch(/\d$/);
							const drop = page.getByTestId("references-creator-drop");
							await drop.focus();
							await page.keyboard.press("Enter");
							await focused(page.getByTestId("references-input"));
							expect(await instagram.getAttribute("aria-pressed")).toBe(
								"false",
							);

							const input = page.getByTestId("references-input");
							const sent = writes.length;
							await input.fill("가".repeat(201));
							await input.press("Enter");
							await expectText(
								page.getByTestId("references-refused"),
								"200자까지",
							);
							expect(writes.length).toBe(sent);
							await input.fill("가".repeat(41));
							await input.press("Enter");
							const keep = page.getByTestId("references-keep-word");
							await keep.waitFor();
							expect(await keep.getAttribute("aria-disabled")).toBe("true");
							expect(await keep.getAttribute("title")).toContain("40자까지");
							const clear = page.getByTestId("references-clear-search");
							await clear.focus();
							await page.keyboard.press("Enter");
							await focused(input);
							await cards.first().waitFor();
							return "a maker is one service's; a long word says why it is not sent or kept";
						},
					},
					{
						id: "a-kept-word-is-searched-again",
						async run({ page, expectErrors }) {
							expectErrors((e) => e.includes("/api/discover/search"));
							const periods: string[] = [];
							page.on("request", (r) => {
								if (
									r.method() === "POST" &&
									new URL(r.url()).pathname === "/api/discover/search"
								)
									periods.push(r.postDataJSON().period);
							});
							const input = page.getByTestId("references-input");
							const word = page
								.getByTestId("group-word")
								.filter({ hasText: "자동화" });
							const instagram = page.getByTestId(
								"references-service-instagram",
							);
							const found = page.getByTestId("search-found-youtube");
							const again = found.getByTestId("search-again");
							await word.click();
							await instagram.click();
							const research = page.getByTestId("references-search-word");
							await research.focus();
							await page.keyboard.press("Enter");
							// its section would not show under another service, so that one is let go of
							await found.waitFor();
							await focused(input);
							expect(await instagram.getAttribute("aria-pressed")).toBe(
								"false",
							);
							await expectText(found.locator("h2"), "최근 30일");
							await page.getByTestId("search-have").waitFor();
							expect(
								await page.getByTestId("references-keep-word").count(),
							).toBe(0);
							await page.getByTestId("references-youtube").waitFor();
							expect(periods).toEqual(["month"]);
							// refused (no key): nothing was searched, so it counts nothing and can be pressed again
							await expectText(again, "최근 30일로 다시 찾기");
							expect(await found.locator("h2").innerText()).not.toMatch(/\d$/);
							// another period does not search by itself: it offers to
							await page.getByTestId("period-all").click();
							await expectText(again, "전체 기간으로 다시 찾기");
							expect(periods).toEqual(["month"]);
							await again.focus();
							await page.keyboard.press("Enter");
							await until(
								async () =>
									periods.length === 2 &&
									(await again.getAttribute("aria-disabled")) !== "true",
								"asked and refused",
							);
							// the refused press leaves what was there: its period, the button and the focus on it
							expect(await found.locator("h2").innerText()).toContain(
								"최근 30일",
							);
							await expectText(again, "전체 기간으로 다시 찾기");
							await focused(again);
							expect(periods).toEqual(["month", "all"]);
							await page.getByTestId("period-30").click();
							await expectText(again, "최근 30일로 다시 찾기");
							// what was found elsewhere is not shown under a picked service
							await instagram.click();
							await until(
								async () => (await found.count()) === 0,
								"the YouTube section hides",
							);
							await instagram.click();
							await found.waitFor();
							await page.getByTestId("references-clear-search").click();
							await page.getByTestId("browse-one").waitFor();
							expect(await word.getAttribute("aria-pressed")).toBe("true");
							return "a kept word is searched again by a press, over the period it says";
						},
					},
					{
						id: "what-a-press-takes-away",
						async run({ page, expectErrors }) {
							expectErrors(
								(e) => e.includes("/api/discover/browse") || e.includes("500"),
							);
							const input = page.getByTestId("references-input");
							const all = page.getByTestId("group-all");
							const words = page.getByTestId("group-word");
							await post("/api/discover/words", { text: "빼는말" });
							await post("/api/discover/words", { text: "밖에서" });
							await shownAgain(page);
							await words.filter({ hasText: "빼는말" }).click();
							const remove = page.getByTestId("references-remove-word");
							await remove.focus();
							await page.keyboard.press("Enter");
							await until(
								async () =>
									(await words.filter({ hasText: "빼는말" }).count()) === 0,
								"the word goes",
							);
							await focused(input);
							expect(await all.getAttribute("aria-pressed")).toBe("true");
							// a word the terminal takes away leaves the screen too
							await words.filter({ hasText: "밖에서" }).click();
							await page.getByTestId("browse-empty").waitFor();
							await post("/api/discover/words/remove", { text: "밖에서" });
							await shownAgain(page);
							await until(
								async () => (await all.getAttribute("aria-pressed")) === "true",
								"back to all",
							);
							expect(await page.getByTestId("browse-error").count()).toBe(0);
							// the last 더 보기 goes with what it brought: the focus is on the first of those cards
							await words.filter({ hasText: "자동화" }).click();
							const one = page.getByTestId("browse-one");
							const shown = one.getByTestId("post-card");
							await until(
								async () => (await shown.count()) === 18,
								"the word's first cards",
							);
							const more = page.getByTestId("browse-more-one");
							// a read that fails leaves the cards, with the reason under them
							await page.route("**/api/discover/browse?*", (route) =>
								route.fulfill({
									status: 500,
									contentType: "application/json",
									body: JSON.stringify({
										error: { code: "test", message: "시험 오류" },
									}),
								}),
							);
							await more.click();
							const failed = page.getByTestId("browse-error");
							await expectText(failed, "시험 오류");
							expect(await shown.count()).toBe(18);
							await page.unroute("**/api/discover/browse?*");
							await failed.getByRole("button", { name: "다시 읽기" }).focus();
							await page.keyboard.press("Enter");
							await until(
								async () => (await failed.count()) === 0,
								"read again",
							);
							await focused(input);
							await more.focus();
							await page.keyboard.press("Enter");
							await until(
								async () => (await shown.count()) === 40,
								"all of the word's cards",
							);
							expect(await more.count()).toBe(0);
							await focused(shown.nth(18).locator("a, button").first());
							await all.click();
							return "the focus goes somewhere when its button goes, and cards stay when a read fails";
						},
					},
					{
						id: "a-press-that-has-to-wait",
						async run({ page, expectErrors }) {
							expectErrors(
								(e) => e.includes("/api/projects") || e.includes("500"),
							);
							// until 보관함 is read, the bookmarks are not to be pressed
							let answer = () => {};
							const held = new Promise<void>((resolve) => {
								answer = resolve;
							});
							await page.route("**/api/discover/shelf", async (route) => {
								await held;
								await route.continue();
							});
							await page.reload();
							const keep = page.getByTestId("card-keep").first();
							await keep.waitFor();
							expect(await keep.getAttribute("aria-disabled")).toBe("true");
							expect(await keep.getAttribute("aria-pressed")).toBeNull();
							expect(await keep.getAttribute("title")).toContain("읽는 중");
							answer();
							await until(
								async () => (await keep.getAttribute("aria-disabled")) === null,
								"the bookmarks are on",
							);
							await page.unroute("**/api/discover/shelf");
							// 보관함 that cannot be read: the bookmarks say why, and 둘러보기 offers to read it again
							await page.route("**/api/discover/shelf", (route) =>
								route.fulfill({
									status: 500,
									json: { error: { code: "test", message: "시험 오류" } },
								}),
							);
							await page.reload();
							const unread = page.getByTestId("shelf-read-error");
							await expectText(unread, "시험 오류");
							expect(await keep.getAttribute("aria-disabled")).toBe("true");
							expect(await keep.getAttribute("title")).toContain(
								"보관함을 읽지 못해",
							);
							await page.unroute("**/api/discover/shelf");
							await unread.getByRole("button", { name: "다시 읽기" }).click();
							await until(
								async () =>
									(await unread.count()) === 0 &&
									(await keep.getAttribute("aria-disabled")) === null,
								"read again",
							);
							// one link opens at a time: a second one stays here and says why
							let drop = () => {};
							const slow = new Promise<void>((resolve) => {
								drop = resolve;
							});
							await page.route(/\/api\/projects$/, async (route) => {
								if (route.request().method() !== "POST")
									return route.continue();
								await slow;
								await route.fulfill({
									status: 500,
									contentType: "application/json",
									body: JSON.stringify({
										error: { code: "test", message: "시험 오류" },
									}),
								});
							});
							const open = async (index: number) => {
								const card = page.getByTestId("post-card").nth(index);
								await card.hover();
								await card.getByTestId("card-action").click();
							};
							await open(0);
							await page.getByTestId("analysis-card").waitFor();
							await page.getByTestId("nav-references").click();
							await open(1);
							await expectText(
								page.getByTestId("references-error"),
								"앞서 연 링크",
							);
							drop();
							await page.unroute(/\/api\/projects$/);
							return "a bookmark waits for 보관함, and a second link is told why it waits";
						},
					},
					{
						id: "a-card-that-leaves-hands-the-focus-on",
						async run({ page }) {
							// no service is asked for these cards' pictures
							await page.route("**/api/discover/thumbnails", (route) =>
								route.fulfill({
									json: { ok: true, items: [], thumbnails: null },
								}),
							);
							let links = 0;
							/** Keeps `count` TikTok links: 보관함 shows the newest first. */
							const keepLinks = async (count: number) => {
								for (let i = 0; i < count; i++) {
									const { candidate } = (await post("/api/discover/import", {
										url: `https://www.tiktok.com/@fixture_maker/video/73000000000000000${10 + links++}`,
									})) as { candidate: { id: string } };
									await post(
										`/api/discover/candidates/${encodeURIComponent(candidate.id)}/save`,
										{},
									);
								}
							};
							const input = page.getByTestId("references-input");
							const cards = page.getByTestId("shelf-card");
							const ids = () =>
								cards.evaluateAll((all) =>
									all.map((card) => (card as HTMLElement).dataset.id ?? ""),
								);
							const card = (id: string) =>
								page.locator(`[data-testid="shelf-card"][data-id="${id}"]`);
							const bookmark = (id: string) =>
								card(id).getByTestId("card-keep");
							const gone = (id: string) =>
								until(async () => (await card(id).count()) === 0, "the card");
							/** The terminal takes it out, and the window reads again as it does every 15 seconds. */
							const takenOut = async (id: string) => {
								await post(
									`/api/discover/candidates/${encodeURIComponent(id)}/unsave`,
									{},
								);
								await shownAgain(page);
								await gone(id);
							};
							const toShelf = async (count: number) => {
								await page.getByTestId("references-shelf").click();
								const tiktok = page.getByTestId("references-service-tiktok");
								await tiktok.waitFor();
								if ((await tiktok.getAttribute("aria-pressed")) !== "true")
									await tiktok.click();
								await until(
									async () => (await cards.count()) === count,
									`${count} kept TikTok links`,
								);
								return await ids();
							};
							const selected = () =>
								page.evaluate(() => getSelection()?.toString() ?? "");
							/** What has the focus: the body, or the drawer the AI 작업실 is in a narrow window. */
							const holder = () =>
								page.evaluate(
									() =>
										`${document.activeElement?.tagName} ${document.activeElement?.getAttribute("aria-label")}`,
								);

							for (const width of [1440, 760]) {
								await keepLinks(3);
								await page.goto(`${await daemon.launchUrl()}#/references`);
								await page.setViewportSize({ width, height: 900 });
								const [first = "", middle = "", last = ""] = await toShelf(3);
								// taken out by the keyboard: on to the next card's bookmark, and at the end the one before
								await bookmark(middle).focus();
								await page.keyboard.press("Enter");
								await gone(middle);
								await focused(bookmark(last));
								await page.keyboard.press("Enter");
								await gone(last);
								await focused(bookmark(first));
								await page.keyboard.press("Enter");
								await gone(first);
								await focused(input);

								// gone by a read: the same control of the next card
								await keepLinks(3);
								await shownAgain(page);
								const [a = "", b = ""] = await toShelf(3);
								await card(a).locator("a").focus();
								await takenOut(a);
								await focused(card(b).locator("a"));

								// with words of the AI 작업실 picked, nothing moves and they stay picked
								const toggle = page.getByTestId("ai-dock-toggle");
								if ((await toggle.getAttribute("aria-expanded")) !== "true")
									await toggle.click();
								const dock = page.getByTestId("ai-dock");
								await dock
									.getByRole("textbox", { name: "프롬프트" })
									.fill("고를 답");
								await dock
									.getByRole("button", { name: "전송", exact: true })
									.click();
								const answer = dock
									.getByRole("log")
									.getByText("시험 답입니다.")
									.last();
								await answer.waitFor();
								await bookmark(b).focus();
								await answer.click({ clickCount: 3 });
								expect(await selected()).toContain("시험 답입니다.");
								const held = await holder();
								await takenOut(b);
								await page.waitForTimeout(300);
								expect(await selected()).toContain("시험 답입니다.");
								expect(await holder()).toBe(held);
								await dock
									.getByRole("button", { name: "AI 작업실 닫기" })
									.click();
								// nor after a press beside the page: below the views in a wide window, right of them in a narrow one
								const [c = ""] = await toShelf(1);
								await bookmark(c).focus();
								const side = await page.locator(".mac-sidebar").boundingBox();
								if (!side) throw new Error("no sidebar");
								await page.mouse.click(
									side.x + side.width * (width > 760 ? 0.5 : 0.75),
									side.y + (width > 760 ? side.height - 150 : side.height / 2),
								);
								expect(await holder()).toBe("BODY null");
								await takenOut(c);
								await page.waitForTimeout(300);
								expect(await holder()).toBe("BODY null");
							}
							await page.setViewportSize({ width: 1440, height: 900 });
							await page.getByTestId("references-service-tiktok").click();
							await page.getByTestId("references-browse").click();
							await page.unroute("**/api/discover/thumbnails");
							return "the focus goes on to a neighbouring card, and stays away from words picked elsewhere";
						},
					},
					{
						id: "another-choice-starts-at-the-top",
						async run({ page, expectErrors }) {
							// no YouTube key: a search is refused and says so
							expectErrors((e) => e.includes("/api/discover/search"));
							const writing = syntheticRows().find(
								(r) => r.platform === "reddit",
							);
							await post("/api/discover/datasets", {
								path: writeSyntheticDataset(join(tmp, "many-writings"), {
									manifest: { id: "fixture-set-d" },
									rows: Array.from({ length: 24 }, (_, i) => ({
										...(writing as NonNullable<typeof writing>),
										id: `reddit:fixture${i}`,
										url: `https://www.reddit.com/r/fixture/comments/fixture${i}/`,
									})),
								}),
							});
							await page.goto(`${await daemon.launchUrl()}#/references`);
							await page.reload();
							// low enough that every list here is taller than its window
							await page.setViewportSize({ width: 1440, height: 500 });
							await page.getByTestId("post-card").first().waitFor();
							const list = page.locator(
								'[data-testid="references-page"] .mac-page',
							);
							const top = () => list.evaluate((el) => el.scrollTop);
							const down = async () => {
								await until(
									() =>
										list.evaluate(
											(el) => el.scrollHeight - el.clientHeight >= 100,
										),
									"a list to scroll",
								);
								await list.evaluate((el) => {
									el.scrollTop = 100;
								});
							};
							/** Where the list is after each press, by the press. */
							const at: Record<string, number> = {};
							const after = async (
								press: string,
								run: () => Promise<unknown>,
							) => {
								await down();
								await run();
								// what the press asks for is in by then
								await page.waitForTimeout(500);
								at[press] = await top();
							};
							const press = (testId: string) => () =>
								page.getByTestId(testId).first().click();
							const word = page
								.getByTestId("group-word")
								.filter({ hasText: "자동화" });
							await after("a kept word", () => word.click());
							await after("a service", press("references-service-youtube"));
							await after("a period", press("period-all"));
							await after("an order", press("sort-newest"));
							await after("all", press("group-all"));
							await after("a search", async () => {
								const input = page.getByTestId("references-input");
								await input.fill("시험");
								await input.press("Enter");
								await page.getByTestId("search-have").waitFor();
							});
							await after(
								"the search cleared",
								press("references-clear-search"),
							);
							await after("보관함", press("references-shelf"));
							await after("보관함's order", press("sort-views"));
							await after("보관함's state", press("shelf-posted"));
							await after("보관함's state let go", () =>
								page
									.getByTestId("shelf-states")
									.getByRole("button")
									.first()
									.click(),
							);
							await after("a maker", () =>
								page
									.locator(
										'[data-testid="shelf-card"] button[title$="레퍼런스만 보기"]',
									)
									.first()
									.evaluate((el) => (el as HTMLElement).click()),
							);
							await after("둘러보기", press("references-browse"));
							expect(at).toEqual(
								Object.fromEntries(Object.keys(at).map((key) => [key, 0])),
							);

							// what does not change the choice leaves the list where it is
							const kept: Record<string, boolean> = {};
							const stays = async (
								press: string,
								run: () => Promise<unknown>,
							) => {
								await down();
								await run();
								await page.waitForTimeout(500);
								kept[press] = (await top()) > 0;
							};
							/** A press that does not bring its button into view first. */
							const press0 = (locator: {
								evaluate(run: (el: Element) => void): Promise<unknown>;
							}) => locator.evaluate((el) => (el as HTMLElement).click());
							await stays("a quiet read", () => shownAgain(page));
							await word.click();
							const shown = page.getByTestId("post-card");
							await until(
								async () => (await shown.count()) === 18,
								"the word's first cards",
							);
							await stays("더 보기", async () => {
								await press0(page.getByTestId("browse-more-one"));
								await until(
									async () => (await shown.count()) > 18,
									"more cards",
								);
							});
							await stays("a bookmark", async () => {
								const keep = page.getByTestId("card-keep").first();
								const before = await keep.getAttribute("aria-label");
								await press0(keep);
								await until(
									async () =>
										(await keep.getAttribute("aria-label")) !== before,
									"the bookmark turns",
								);
							});
							await page.getByTestId("group-all").click();
							await page.getByTestId("references-service-reddit").click();
							await until(
								async () =>
									(await page
										.locator(
											'[data-testid="post-card"]:not([data-platform="reddit"])',
										)
										.count()) === 0,
								"the writings only",
							);
							const attached = page.getByTestId("attached-post");
							await stays("a writing attached", async () => {
								await press0(
									page
										.getByTestId("post-card")
										.nth(1)
										.getByTestId("card-action"),
								);
								await attached.waitFor();
							});
							await stays("a writing let go of", async () => {
								await page
									.getByTestId("ai-dock")
									.getByRole("button", { name: "AI 작업실 닫기" })
									.click();
								await until(
									async () => (await attached.count()) === 0,
									"the post is let go of",
								);
							});
							expect(kept).toEqual(
								Object.fromEntries(Object.keys(kept).map((key) => [key, true])),
							);
							// a narrow window scrolls as a whole, head and list together
							await page.setViewportSize({ width: 760, height: 500 });
							await page.getByTestId("references-service-reddit").click();
							await page.getByTestId("group-all").click();
							await shown.first().waitFor();
							const whole = page.locator(".mac-window");
							const low = () =>
								whole.evaluate((el) => {
									el.scrollTop = el.scrollHeight;
									return el.scrollTop;
								});
							const start = () =>
								list.evaluate(
									(el) =>
										el.getBoundingClientRect().top -
										(
											el.closest(".mac-window") as Element
										).getBoundingClientRect().top,
								);
							expect(await low()).toBeGreaterThan(500);
							await shownAgain(page);
							await page.waitForTimeout(500);
							expect(await start()).toBeLessThan(0);
							await press0(
								shown.getByRole("button", { name: "fixture_maker" }).first(),
							);
							await page.getByTestId("references-creator-drop").waitFor();
							await page.waitForTimeout(500);
							expect(await start()).toBeGreaterThanOrEqual(0);
							await page.getByTestId("references-creator-drop").click();
							await page.setViewportSize({ width: 1440, height: 500 });
							await page.getByTestId("references-service-reddit").click();
							await post("/api/discover/datasets/fixture-set-d/remove", {});
							await page.getByTestId("references-service-reddit").click();
							return "another tab, choice or search starts at the top; reading, more, keeping and attaching stay";
						},
					},
					{
						id: "a-video-without-a-picture-shows-its-poster",
						async run({ page }) {
							project(join(projects, "blank"), "빈 영상", MADE_FROM);
							await post("/api/projects/open", {
								path: join(projects, "blank"),
							});
							const open = (await daemon.json("/api/projects")) as {
								projects: { id: string; name: string }[];
							};
							const idOf = (name: string) =>
								open.projects.find((p) => p.name === name)?.id ?? "";
							// the daemon draws none of these documents (they hold no clip), so the window is answered here
							const drawn = new Set<string>();
							const drawing = new Set([idOf("손보는 영상"), idOf("올린 영상")]);
							const asked = new Set<string>();
							await page.route(/\/api\/projects\/[^/]+\/poster/, (route) => {
								const id = decodeURIComponent(
									new URL(route.request().url()).pathname.split("/")[3] ?? "",
								);
								asked.add(id);
								if (drawn.has(id))
									return route.fulfill({ contentType: "image/png", body: PNG });
								return drawing.has(id)
									? route.fulfill({
											status: 202,
											json: { ok: true, ready: false, retry_ms: 200 },
										})
									: route.fulfill({ json: { ok: true, poster: false } });
							});
							await page.goto(`${await daemon.launchUrl()}#/references`);
							await page.setViewportSize({ width: 1440, height: 900 });
							await page.getByTestId("references-shelf").click();
							const card = page.locator(
								'[data-testid="shelf-card"][data-id="youtube:zzzzzzzzzzz"]',
							);
							const made = (name: string) =>
								card.getByTestId("shelf-made").filter({ hasText: name });
							const picture = (name: string) => made(name).locator("img");
							/** A row's parts: its words, and before them a picture or the place held for one. */
							const parts = (name: string) =>
								made(name).locator(":scope > *").count();
							const wordsAt = async (name: string) =>
								(await made(name).locator(":scope > span").last().boundingBox())
									?.x ?? Number.NaN;
							await made("손보는 영상").scrollIntoViewIfNeeded();
							await until(
								async () => asked.has(idOf("손보는 영상")),
								"the poster is asked for",
							);
							// being drawn: the picture's place is held, and the words do not move when it comes
							expect(await parts("손보는 영상")).toBe(2);
							expect(await picture("손보는 영상").count()).toBe(0);
							const held = await wordsAt("손보는 영상");
							drawn.add(idOf("손보는 영상"));
							await until(
								async () => (await picture("손보는 영상").count()) === 1,
								"the poster of the video not posted yet",
							);
							await until(
								() =>
									picture("손보는 영상").evaluate(
										(i) => (i as HTMLImageElement).naturalWidth > 0,
									),
								"it is drawn",
							);
							expect(await wordsAt("손보는 영상")).toBe(held);
							// nothing to draw: the place goes, words alone
							await until(
								async () => (await parts("빈 영상")) === 1,
								"no box for a video with nothing to show",
							);
							// coming back, what is known holds no place and takes none away
							await page.getByTestId("references-browse").click();
							await page.evaluate(() => {
								const seen: number[] = [];
								Object.assign(window, { emptyRowParts: seen });
								new MutationObserver(() => {
									for (const row of document.querySelectorAll(
										'[data-testid="shelf-made"]',
									))
										if (row.textContent?.includes("빈 영상"))
											seen.push(row.children.length);
								}).observe(document.body, { childList: true, subtree: true });
							});
							await page.getByTestId("references-shelf").click();
							await until(
								async () => (await picture("손보는 영상").count()) === 1,
								"the shelf is back",
							);
							await page.waitForTimeout(500);
							expect(
								await page.evaluate(() => [
									...new Set(
										(window as unknown as { emptyRowParts: number[] })
											.emptyRowParts,
									),
								]),
							).toEqual([1]);
							// a posted video with no picture of its post holds the place and shows the poster too
							await made("올린 영상").scrollIntoViewIfNeeded();
							await until(
								async () => asked.has(idOf("올린 영상")),
								"its poster is asked for",
							);
							expect(await parts("올린 영상")).toBe(2);
							expect(await picture("올린 영상").count()).toBe(0);
							drawn.add(idOf("올린 영상"));
							await until(
								async () => (await picture("올린 영상").count()) === 1,
								"the poster of the posted video",
							);
							// a closed project has no poster to ask for: the picture does not stay behind
							await post(`/api/projects/${idOf("올린 영상")}/close`, {});
							await shownAgain(page);
							await until(
								async () => (await parts("올린 영상")) === 1,
								"the picture goes with its project",
							);
							await post("/api/projects/open", {
								path: join(projects, "posted"),
							});
							await page.unroute(/\/api\/projects\/[^/]+\/poster/);
							return "보관함 holds the place of a poster being drawn, and shows words alone where none can come";
						},
					},
					{
						id: "narrow-windows",
						async run({ page }) {
							await page.goto(`${await daemon.launchUrl()}#/references`);
							for (const width of [1024, 760]) {
								await page.setViewportSize({ width, height: 800 });
								await page.getByTestId("post-card").first().waitFor();
								const over = await page
									.getByTestId("references-page")
									.evaluate((el) => el.scrollWidth - el.clientWidth);
								expect(over).toBe(0);
								await page.getByTestId("references-shelf").click();
								await page.getByTestId("shelf-card").first().waitFor();
								await page.getByTestId("references-browse").click();
							}
							expect(outside).toEqual([]);
							return "no sideways scroll at 1024 and 760, and nothing left this Mac but YouTube pictures";
						},
					},
				],
			});
			expect(report.status, reportLines(report, "").join("\n")).toBe("pass");
		} finally {
			await daemon.stop();
			model.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);

/** The window is looked at again. */
const shownAgain = (page: { evaluate(run: () => void): Promise<unknown> }) =>
	page.evaluate(() => {
		document.dispatchEvent(new Event("visibilitychange"));
	});

const focused = (locator: {
	evaluate(run: (el: Element) => boolean): Promise<boolean>;
}) =>
	until(
		() => locator.evaluate((el) => el === document.activeElement),
		"the focus",
	);

async function expectText(
	locator: { innerText(): Promise<string> },
	words: string,
) {
	await until(
		async () => (await locator.innerText()).includes(words),
		`the words ${words}`,
	);
}
