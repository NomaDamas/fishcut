// The pictures of TikTok and Instagram cards on 레퍼런스 찾기 (glossary 후보 썸네일, #2229), end to end: a real daemon in
// this process, the built page in Chromium, a stand-in yt-dlp (an executable script) and a stand-in picture server (a
// function). A card that is on screen without a picture asks the daemon, and shows the same-origin file when it is kept;
// a card that is not on screen asks nothing; a platform that refuses is left alone and the page says so in one line.
// A dataset's rows in the same list do the same. Nothing leaves this machine: the page loads no picture server's address
// (only the YouTube row's own address, answered here), and no real yt-dlp is run.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DiscoveryRegistry } from "@fishcut/core/discovery";
import type { Page } from "playwright";
import {
	fillerRows,
	syntheticRows,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Daemon } from "../../server/src/daemon.ts";
import {
	fakePictureServer,
	fakeYtDlp,
	PNG,
} from "../../server/test/thumbnail-stand-ins.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(120_000);

const PIC = "https://p16-common-sign.tiktokcdn.com/obj/fixture.jpg?x-sig=one";
const IG_PIC = "https://scontent-fix1-1.cdninstagram.com/v/fixture.jpg?sig=two";
const tt = (n: number) =>
	`https://www.tiktok.com/@fixture_a/video/${7_000_000_000_000_000_100n + BigInt(n)}`;
const ig = (n: number) => `https://www.instagram.com/reel/FixtureCard${n}/`;

async function shot(page: Page, name: string) {
	const out = process.env.FISHCUT_E2E_OUT;
	if (!out) return;
	mkdirSync(out, { recursive: true });
	await page.screenshot({ path: join(out, `${name}.png`) });
}

browserTest(
	"cards on screen get their pictures from the daemon, cards off screen ask nothing, a refusing platform is left alone and said so, and a dataset's rows do the same",
	async () => {
		const tmp = mkdtempSync("/tmp/fishcut-thumbs-e2e.");
		const saved = {
			key: process.env.FISHCUT_KEY_STORE,
			fake: process.env.FISHCUT_API_FAKE_ONLY,
		};
		process.env.FISHCUT_KEY_STORE = "memory";
		process.env.FISHCUT_API_FAKE_ONLY = "1";
		const tool = fakeYtDlp(join(tmp, "bin"));
		const pictures = fakePictureServer({
			[PIC]: { body: PNG },
			[IG_PIC]: { body: PNG },
		});
		tool.always({ out: PIC });
		const daemon = Daemon.launch({
			dataDir: join(tmp, "data"),
			socket: join(tmp, "d.sock"),
			port: 0,
			projectsRoot: join(tmp, "projects"),
			webDir: await buildWeb(join(tmp, "web")),
			channelSync: { auto: false },
			discoveryRegistry: new DiscoveryRegistry(),
			thumbnailFetch: {
				program: tool.program,
				fetch: pictures.fetch,
				gapMs: 40,
				pauseMs: 3_600_000,
				// the stand-in's one 429 is the refusal that pauses (a single refusal in yt-dlp's words does not, #2256)
				pauseAfter: 1,
			},
		});
		const browser = await openBrowser({ outDir: tmp });
		try {
			const service = daemon.referenceDiscovery;
			// a tall list: far more cards than the window shows
			const MANY = 36;
			for (let n = 0; n < MANY; n++)
				service.import({ url: tt(n), title: `합성 틱톡 후보 ${n}` });

			const context = await browser.browser.newContext({
				viewport: { width: 1280, height: 700 },
				locale: "ko-KR",
			});
			const outside: string[] = [];
			const calls: string[] = [];
			context.on("request", (r) => {
				const url = new URL(r.url());
				if (
					/^https?:$/.test(url.protocol) &&
					!["127.0.0.1", "localhost"].includes(url.hostname)
				)
					outside.push(r.url());
				if (r.method() === "POST" && url.pathname.endsWith("/thumbnails"))
					calls.push(r.postData() ?? "");
			});
			// the YouTube row's own address (the one origin the app allows) is answered here, never from the real CDN
			await context.route("https://i.ytimg.com/**", (route) =>
				route.fulfill({
					status: 200,
					contentType: "image/png",
					body: Buffer.from(PNG),
				}),
			);
			const page = await context.newPage();
			page.setDefaultTimeout(20_000);
			await page.goto(daemon.launchUrl);
			await page.goto(`${daemon.url}/#/references`);
			await page.getByTestId("references-page").waitFor();
			// an imported link has no publish day: only the whole period holds it
			await page.getByTestId("period-all").click();

			// 1. the cards on screen get a picture: the same-origin file, a real decoded image
			const cards = page.getByTestId("post-card");
			const pictured = page.getByTestId("card-picture");
			await until(
				async () => (await pictured.count()) >= 3,
				"the first cards to get their pictures",
			);
			const firstSrc = await pictured.first().getAttribute("src");
			expect(firstSrc).toMatch(
				/^\/api\/discover\/candidates\/.+\/thumbnail\?f=[0-9a-f]{32}\.png$/,
			);
			await until(
				async () =>
					await pictured.evaluateAll((els) =>
						els.every((e) => (e as HTMLImageElement).naturalWidth > 0),
					),
				"the pictures to decode",
			);
			await shot(page, "thumbs-1-candidates");

			// 2. only the cards that were on screen asked: with all of them on the page, not all of them asked
			await page.getByTestId("browse-more-rest").click();
			await until(async () => (await cards.count()) === MANY, "every card");
			await until(
				async () =>
					(await page.getByTestId("thumbnail-pause").count()) === 0 &&
					tool.calls().length > 0,
				"the first runs",
			);
			await Bun.sleep(600);
			const early = tool.calls().length;
			expect(early).toBeGreaterThan(0);
			expect(early).toBeLessThan(MANY);
			const askedEarly = calls.flatMap(
				(c) => (JSON.parse(c) as { ids: string[] }).ids,
			);
			// a card still queued is asked about again, so the ids are counted once each
			expect(new Set(askedEarly).size).toBeLessThan(MANY);

			// 3. scroll to the last card: it asks, and gets its picture
			const last = cards.last();
			await last.scrollIntoViewIfNeeded();
			await until(
				async () => (await last.getByTestId("card-picture").count()) === 1,
				"the last card to get its picture after it came on screen",
			);
			expect(tool.calls().length).toBeGreaterThan(early);
			// however often the page asked about a card, the platform was asked once for its link
			const links = tool.calls().map((c) => c.args.at(-1));
			expect(new Set(links).size).toBe(links.length);
			await shot(page, "thumbs-2-scrolled");

			// 4. Instagram refuses: the platform is left alone, said in one line, and its card stays "미리보기 없음"
			tool.perLink(
				{
					[ig(1)]: { err: "ERROR: HTTP Error 429: Too Many Requests", code: 1 },
				},
				{ out: PIC },
			);
			service.import({ url: ig(1), title: "합성 릴스 후보" });
			// the list reads again by itself; the service's button then leaves that card alone on the page
			await page.getByTestId("references-service-instagram").click();
			const igCard = cards.filter({ hasText: "합성 릴스 후보" });
			await igCard.scrollIntoViewIfNeeded();
			const pause = page.getByTestId("thumbnail-pause");
			await pause.waitFor();
			const line = (await pause.textContent()) ?? "";
			expect(line).toContain("Instagram");
			expect(line).toContain("그림 받기를");
			expect(line).toContain("까지 쉽니다");
			expect(line).not.toMatch(/https?:|cdninstagram|tiktokcdn/);
			expect(await igCard.getByText("미리보기 없음").count()).toBe(1);
			await shot(page, "thumbs-3-paused");
			await page.getByTestId("references-service-instagram").click();

			// 5. a dataset's rows: a TikTok row gets a file kept inside the dataset, a YouTube row keeps its own address
			const dataset = writeSyntheticDataset(join(tmp, "set"), {
				rows: [...syntheticRows(), ...fillerRows(2)],
			});
			await daemon.referenceDiscovery.datasets.install({ path: dataset });
			const tiktokRow = page.locator(
				'[data-testid="post-card"][data-id="tiktok:7000000000000000001"]',
			);
			await tiktokRow.scrollIntoViewIfNeeded();
			await until(
				async () => (await tiktokRow.getByTestId("card-picture").count()) === 1,
				"the dataset row to get its picture",
			);
			expect(
				await tiktokRow.getByTestId("card-picture").getAttribute("src"),
			).toMatch(
				/^\/api\/discover\/datasets\/.+\/picture\?f=[0-9a-f]{32}\.png$/,
			);
			const youtubeRow = page
				.locator('[data-testid="post-card"][data-platform="youtube"]')
				.first();
			await youtubeRow.scrollIntoViewIfNeeded();
			await until(
				async () =>
					(
						await pictured.evaluateAll((els) =>
							els.map((e) => (e as HTMLImageElement).src),
						)
					).some((s) => s.startsWith("https://i.ytimg.com/")),
				"the YouTube row to show its own address",
			);
			// the Instagram row is still without a picture: the platform is paused, and the line stays
			const igRow = page.locator(
				'[data-testid="post-card"][data-id="instagram:FixtureAAA1"]',
			);
			await igRow.scrollIntoViewIfNeeded();
			expect(await igRow.getByTestId("card-picture").count()).toBe(0);
			expect(await pause.textContent()).toContain("Instagram");
			await shot(page, "thumbs-4-dataset");

			// nothing but this daemon and the YouTube row's own address was asked for by the page
			expect(outside.every((u) => u.startsWith("https://i.ytimg.com/"))).toBe(
				true,
			);
			// and the picture servers' addresses were never in front of the page
			expect(JSON.stringify(await page.content())).not.toMatch(
				/tiktokcdn|cdninstagram/,
			);
		} finally {
			await browser.close();
			await daemon.stop();
			for (const [name, value] of [
				["FISHCUT_KEY_STORE", saved.key],
				["FISHCUT_API_FAKE_ONLY", saved.fake],
			] as const)
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	180_000,
);
