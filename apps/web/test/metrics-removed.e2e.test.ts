// proof: heavy browser
// A post gone from its channel on 지표 (#2792), through a daemon and headless Chromium in a window and on a phone: the
// row says 지움, the picked card and the opened detail say which post and why, and a phone's detail does not start with a
// gone post that has no numbers. The answer is invented (metrics-fixture.ts, marked here as a sync would).
import { expect } from "bun:test";
import { join } from "node:path";
import { metricsReport } from "@fishcut/core/publishing/metrics-report";
import type { Page } from "playwright";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { REMOVED_HINT } from "../src/pages/metrics/lib/removed.ts";
import { metricsFixture, pictureSvg, syncFixture } from "./metrics-fixture.ts";
import { PHONE, remoteSetup, TAILNET } from "./remote-setup.ts";

/**
 * The fixture with two posts gone: the first one of a video posted to three channels, whose numbers were never read, and
 * the only post of another.
 */
function answered() {
	const answer = metricsFixture();
	const { videos } = metricsReport(answer, { now: Date.now() });
	const several = videos.find((v) => v.posts.length > 2);
	const [single, there] = videos.filter(
		(v) => v.posts.length === 1 && v.values.views && v.tone !== "new",
	);
	const [gone, ...rest] = several?.posts ?? [];
	const only = single?.posts[0];
	if (!several || !gone || !rest.length || !only || !there?.posts[0])
		throw new Error("the fixture changed");
	for (const channel of answer.channel_analysis?.channels ?? [])
		for (const row of channel.videos) {
			if (row.id !== gone.id && row.id !== only.id) continue;
			Object.assign(row, { missing: true });
			if (row.id === gone.id)
				for (const read of row.observations)
					Object.assign(read, { values: {} });
		}
	return {
		answer,
		several: several.posts[0]?.videoId as string,
		gone: gone.videoId,
		rest: rest.map((post) => post.videoId),
		single: only.videoId,
		there: there.posts[0].videoId,
	};
}

/** The same answer where that video went up three times on two of its channels: the longest line under a name. */
function crowded() {
	const { answer, several } = answered();
	const { videos } = metricsReport(answer, { now: Date.now() });
	const video = videos.find((v) => v.posts.some((p) => p.videoId === several));
	const posts = video?.posts ?? [];
	const others = videos.flatMap((v) =>
		v.posts.length === 1 && !v.posts[0]?.removed ? v.posts : [],
	);
	const more = posts
		.slice(1)
		.flatMap(({ channelId }) =>
			others.filter((p) => p.channelId === channelId).slice(0, 2),
		);
	Object.assign(answer, {
		video_groups: {
			joined: [[...posts, ...more].map((p) => p.id)],
			apart: [],
		},
	});
	return answer;
}

async function open(page: Page, answer: ReturnType<typeof metricsFixture>) {
	await page.route("**/api/publishing/metrics*", (route) =>
		route.fulfill({ json: answer }),
	);
	await page.route("**/api/publishing/sync", (route) =>
		route.fulfill({ json: syncFixture() }),
	);
	await page.route("**/api/publishing/pictures/**", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: pictureSvg(new URL(route.request().url()).pathname),
		}),
	);
}

browserTest(
	"지표 marks a post gone from its channel in the table, the card and the detail, on a window and on a phone",
	async () => {
		const setup = await remoteSetup();
		const out = process.env.FISHCUT_E2E_OUT;
		const shot = async (page: Page, name: string) => {
			if (out) await page.screenshot({ path: join(out, `${name}.png`) });
		};
		try {
			const { answer, several, gone, rest, single, there } = answered();
			const window = await setup.browser.browser.newContext({
				viewport: { width: 1440, height: 900 },
				locale: "ko-KR",
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const page = await window.newPage();
			await open(page, answer);
			await page.goto(`${setup.origin}/#/metrics`);
			await page.getByTestId("channel-analysis").waitFor();
			await page.getByTestId("metrics-range-all").click();
			await page.getByTestId("metrics-more").click();
			const row = (id: string) => page.getByTestId(`metrics-video-${id}`);

			const word = row(several).locator("th em");
			expect(await word.innerText()).toBe("지움 1개");
			expect(await word.getAttribute("title")).toBe(REMOVED_HINT);
			expect(await row(single).locator("th em").innerText()).toBe("지움");
			expect(await row(there).locator("th em").count()).toBe(0);
			// the icon of the channel it is gone from says so to a reader
			expect(
				await row(several)
					.locator('th [role="img"][aria-label$="지움"]')
					.count(),
			).toBe(1);
			await shot(page, "table");

			await row(several).locator("th button").click();
			const card = page.getByTestId("metrics-card");
			await card.waitFor();
			const line = (id: string) =>
				card.getByTestId(`metrics-card-post-${id}`).innerText();
			expect(await line(gone)).toContain("지움");
			for (const id of rest) expect(await line(id)).not.toContain("지움");
			await shot(page, "card");
			await page.getByTestId("metrics-card-more").click();
			expect(
				await card.getByTestId(`metrics-removed-${gone}`).innerText(),
			).toBe(REMOVED_HINT);
			expect(
				await card.locator('[data-testid^="metrics-removed-"]').count(),
			).toBe(1);

			await row(single).locator("th button").click();
			await card.getByTestId("metrics-card-more").waitFor();
			expect(await card.innerText()).toContain("에 올림, 지움");
			expect(
				await card.locator('[data-testid^="metrics-card-post-"]').count(),
			).toBe(0);
			await shot(page, "card-single");

			// the narrowest table: the word stays inside the video's own cell, under icons that carry a count
			const narrow = await setup.browser.browser.newContext({
				viewport: { width: 700, height: 900 },
				locale: "ko-KR",
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const slim = await narrow.newPage();
			await open(slim, crowded());
			await slim.goto(`${setup.origin}/#/metrics`);
			await slim.getByTestId("channel-analysis").waitFor();
			await slim.getByTestId("metrics-range-all").click();
			await slim.getByTestId("metrics-more").click();
			const mark = slim.locator("th em", { hasText: "지움 1개" });
			expect(await mark.locator("..").innerText()).toMatch(/×3\s*×3/);
			expect(
				await mark.evaluate((el) => {
					const cell = el.closest("th") as Element;
					return (
						cell.getBoundingClientRect().right -
						el.getBoundingClientRect().right
					);
				}),
			).toBeGreaterThanOrEqual(0);
			await mark.scrollIntoViewIfNeeded();
			await shot(slim, "narrow");

			const phone = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const small = await phone.newPage();
			await open(small, answer);
			await small.goto(`${setup.origin}/`);
			await small.getByTestId("phone-sidebar").tap();
			await small.getByTestId("nav-metrics").tap();
			await small.getByTestId("channel-analysis").waitFor();
			await small.getByTestId("metrics-range-all").tap();
			await small.getByTestId("metrics-more").tap();
			const item = small.getByTestId(`metrics-video-${several}`);
			expect(await item.locator("small").innerText()).toContain("지움 1개");
			await item.locator("> button").tap();
			const detail = item.getByTestId("metrics-detail");
			await detail.waitFor();
			const order = await detail
				.locator('[data-testid^="metrics-post-"]')
				.evaluateAll((all) => all.map((el) => el.getAttribute("data-testid")));
			expect(order).toHaveLength(rest.length + 1);
			expect(order.at(-1)).toBe(`metrics-post-${gone}`);
			await detail
				.getByTestId(`metrics-removed-${gone}`)
				.scrollIntoViewIfNeeded();
			await shot(small, "phone");
		} finally {
			await setup.close();
		}
	},
	120_000,
);
