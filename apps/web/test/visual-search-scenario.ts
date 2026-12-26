// 사진과 영상 검색 in the 미디어 tool (#1260) on a real daemon and a real headless Chromium. The daemon's search
// sources point at a local fake Openverse images / Wikimedia Commons / NASA / Pexels / Pixabay / Coverr
// (packages/core/providers/test/fake-visual-search.ts) with FISHCUT_API_FAKE_ONLY=1; Pexels and Coverr have a test
// key in the daemon's environment and Pixabay has none. The page never calls a source: every image and video it loads is a
// daemon path.
//   visual-search-panel: the 사진과 영상 검색 category shows the kinds, the sources that hold the kind (the keyless one
//     first and picked), a search with 세로만 on keeps the portrait result, off keeps all, each card shows its license,
//     and the source's link (and Openverse's no-vouching line) sits under the results
//   visual-search-add: a result's + fetches it (visual_search.fetch, the asset keeps its 출처 기록) and puts it on the
//     timeline at the playhead as one entry
//   visual-search-video-credit: a Pexels video result has its length and moving preview; Wikimedia Commons (every
//     allowed license by default, decided 2026-11-15) marks a CC BY-SA result 「출처 표기 필요」 and states its
//     condition
//   visual-search-coverr: a Coverr API result (decided 2026-11-16) shows 「비상업」 on the card, says it on its +
//     and in its license line, and the results sit under Coverr's clickable logo (white on a dark screen, dark on a light one)
//   visual-search-key: Pixabay without a key shows its 키 없음 줄 (name, 키 없음, 「API 키 연결」, no key name, no key page
//     link), the button opens 「API 키」 where its row has no key, and 무료 사진, 영상 one section over holds the key page link
// visual-search.e2e.test.ts maps the steps to the proof.
import assert from "node:assert/strict";
import { visualSourcesOf } from "@fishcut/core/library/audio-sources";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { createProject, snapshot, untilDaemon } from "./edit-helpers.ts";
import { reachPaneLimit } from "./pane-size-helpers.ts";

export interface VisualSearchScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const results = (page: Page) =>
	page.getByTestId("visual-search-results").locator("li");

/** Searches and waits until the grid shows exactly what the daemon answered; returns that count. */
async function search(page: Page, words: string): Promise<number> {
	await page.getByTestId("visual-search-query").fill(words);
	const answered = page.waitForResponse((r) =>
		r.url().includes("/api/visual-search?"),
	);
	await page.getByTestId("visual-search-submit").click();
	const body = (await (await answered).json()) as { items: unknown[] };
	const n = body.items.length;
	await until(
		async () => ((await results(page).count()) === n ? true : undefined),
		`${n} results for "${words}" on the screen`,
	);
	return n;
}

export async function runVisualSearchScenario(
	o: VisualSearchScenarioOptions,
): Promise<ScenarioReport> {
	let projectId = "";
	return runScenario({
		name: "visual-search",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "visual-search-panel",
				async run(ctx) {
					projectId = (await createProject(ctx, "")).id;
					const { page } = ctx;
					await page.getByTestId("rail-media").click();
					await page.getByTestId("category-media-search").click();
					const panel = page.getByTestId("visual-search");
					await panel.waitFor();
					for (const k of ["photo", "illustration", "video"])
						await page.getByTestId(`visual-kind-${k}`).waitFor();
					// photos: every source that holds photos, the keyless Openverse images picked
					await page.getByTestId("visual-source-openverse-images").waitFor();
					const tabs = await page
						.getByTestId("visual-sources")
						.locator("[role=tab]")
						.evaluateAll((els) => els.map((e) => e.getAttribute("data-item")));
					assert.deepEqual(tabs, [
						"openverse-images",
						"wikimedia-commons",
						"nasa-images",
						"pexels",
						"pixabay",
					]);
					assert.equal(
						await page
							.getByTestId("visual-source-openverse-images")
							.getAttribute("aria-selected"),
						"true",
					);
					assert.equal(
						await page.getByTestId("visual-search-portrait").isChecked(),
						true,
					);
					// 세로만 on: the fake's answer has one portrait photo
					assert.equal(await search(page, "street"), 1);
					const card = results(page).first();
					const img = card.locator("img");
					assert.match(
						(await img.getAttribute("src")) ?? "",
						/^\/api\/visual-search\/preview\/openverse-images\//,
					);
					await until(
						() =>
							img.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
						"the still loads from the daemon",
					);
					assert.match(
						(await card.locator("small").textContent()) ?? "",
						/^CC0 1\.0$/,
					);
					// 세로만 off: all four
					await page.getByTestId("visual-search-portrait").uncheck();
					assert.equal(await search(page, "street"), 4);
					const foot = page.getByTestId("visual-search-provider");
					assert.equal(
						await foot.locator("a").getAttribute("href"),
						"https://openverse.org/",
					);
					assert.match((await foot.textContent()) ?? "", /보증하지 않고/);
					// the stills are drawn before the picture is taken
					await page.waitForFunction(() =>
						[
							...document.querySelectorAll(
								'[data-testid="visual-search-results"] img',
							),
						].every((i) => (i as HTMLImageElement).complete),
					);
					await ctx.shot("01-photo-results.png");
					return "4 sources for photos, 1 portrait of 4, CC0 on each card, the source link under the results";
				},
			},
			{
				id: "visual-search-add",
				async run(ctx) {
					const { page } = ctx;
					const before = await snapshot(o.daemon, projectId);
					const card = results(page).first();
					await card.hover();
					await card.getByRole("button").click();
					const after = await untilDaemon(
						o.daemon,
						projectId,
						(s) =>
							s.doc.tracks.some((t) =>
								t.segments.some((g) =>
									s.doc.assets.some(
										(a) =>
											a.id === g.asset_id &&
											a.provenance?.params?.source === "openverse-images",
									),
								),
							),
						"the fetched picture is on the timeline",
						20000,
					);
					const asset = after.doc.assets.find(
						(a) => a.provenance?.params?.source === "openverse-images",
					);
					assert.ok(asset, "the fetched asset");
					assert.equal(asset.kind, "image");
					assert.equal(asset.provenance?.params?.license_id, "CC0-1.0");
					// one system entry for the fetch and one entry for putting it on the timeline
					const labels = after.project.undo.map((u) => u.label);
					assert.ok(labels.includes("받은 사진"), labels.join(", "));
					assert.ok(labels.includes("검색 결과 넣기"), labels.join(", "));
					assert.equal(
						after.project.undo.length - before.project.undo.length,
						2,
					);
					await ctx.shot("02-added.png");
					return `asset ${asset.id} fetched with its 출처 기록 and placed at the playhead`;
				},
			},
			{
				id: "visual-search-video-credit",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("visual-search-portrait").check();
					await page.getByTestId("visual-kind-video").click();
					const tabs = await page
						.getByTestId("visual-sources")
						.locator("[role=tab]")
						.evaluateAll((els) => els.map((e) => e.getAttribute("data-item")));
					assert.deepEqual(tabs, [
						"wikimedia-commons",
						"nasa-images",
						"pexels",
						"pixabay",
						"coverr",
					]);
					await page.getByTestId("visual-source-pexels").click();
					assert.equal(await search(page, "street"), 1);
					const v = results(page).first();
					assert.equal(
						(await v.locator("i").first().textContent())?.trim(),
						"0:12",
					);
					assert.match(
						(await v.locator("video").getAttribute("src")) ?? "",
						/^\/api\/visual-search\/preview-video\/pexels\/video-900000041$/,
					);
					assert.match(
						(await v.locator("small").textContent()) ?? "",
						/Pexels License/,
					);
					await ctx.shot("03-pexels-video.png");
					// Wikimedia Commons photos by default: a CC BY-SA one needs a credit line and states its condition
					await page.getByTestId("visual-kind-photo").click();
					await page.getByTestId("visual-source-wikimedia-commons").click();
					assert.equal(await search(page, "street"), 2);
					const lines = await results(page)
						.locator("small")
						.evaluateAll((els) => els.map((e) => e.textContent?.trim()));
					assert.deepEqual(lines, [
						"CC BY-SA 4.0, 출처 표기 필요, 동일조건변경허락(CC BY-SA)",
						"CC BY 4.0, 출처 표기 필요",
					]);
					await ctx.shot("04-commons-cc-by-sa.png");

					// c8ff6bcac: every source name fits its tab, including when they wrap to multiple rows at narrow panel widths.
					// License conditions stay multiline on the results instead of disappearing behind an ellipsis.
					for (const edge of ["min", "max"] as const) {
						await reachPaneLimit(page, "left", edge);
						const tabList = page.getByTestId("visual-sources");
						const widths = await tabList.getByRole("tab").evaluateAll((els) =>
							els.map((el) => {
								const range = document.createRange();
								range.selectNodeContents(el);
								return [
									range.getBoundingClientRect().width,
									el.getBoundingClientRect().width,
								];
							}),
						);
						assert.ok(widths.length >= 5);
						for (const [label, button] of widths)
							assert.ok(
								(label ?? Infinity) <= (button ?? 0) + 1,
								`${edge} source name fits`,
							);
						const labels = results(page).locator("small");
						assert.ok((await labels.count()) > 0);
						assert.ok(
							await labels.evaluateAll((els) =>
								els.every((el) => getComputedStyle(el).whiteSpace !== "nowrap"),
							),
						);
					}
					return "a Pexels video with its length and moving preview; a CC BY-SA result needs a credit line and states 동일조건변경허락";
				},
			},
			{
				id: "visual-search-coverr",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("visual-kind-video").click();
					await page.getByTestId("visual-source-coverr").click();
					assert.equal(await search(page, "city"), 1);
					const card = results(page).first();
					assert.equal(
						(await card.getByTestId(/-nc$/).textContent())?.trim(),
						"비상업",
					);
					assert.match(
						(await card.getByRole("button").getAttribute("aria-label")) ?? "",
						/\(비상업 이용만\)$/,
					);
					assert.equal(
						(await card.locator("small").textContent())?.trim(),
						"Coverr API (non-commercial), 출처 표기 필요, 비상업 이용만",
					);
					const foot = page.getByTestId("visual-search-provider");
					const link = foot.getByTestId("visual-search-provider-link");
					assert.equal(await link.getAttribute("href"), "https://coverr.co/");
					assert.match((await foot.textContent()) ?? "", /비상업 이용만/);
					// Coverr's API documentation asks for its clickable logo: the official file, read by the daemon
					const logo = link.locator("img");
					assert.equal(await logo.getAttribute("alt"), "Coverr");
					const logoSrc = (await logo.getAttribute("src")) ?? "";
					assert.match(
						logoSrc,
						/^\/api\/visual-search\/brand\/coverr\/(white|dark)$/,
					);
					await until(
						() =>
							logo.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
						"the Coverr logo loads from the daemon",
					);
					// a dark screen takes the white file, a light one the dark file; the shots keep both
					await page.emulateMedia({ colorScheme: "dark" });
					await until(
						async () =>
							(await link.locator("img").getAttribute("data-variant")) ===
							"white"
								? true
								: undefined,
						"the white logo on a dark screen",
					);
					await until(
						() =>
							link
								.locator("img")
								.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
						"the white logo loads",
					);
					await foot.scrollIntoViewIfNeeded();
					await ctx.shot("06-coverr-logo-dark.png");
					await page.emulateMedia({ colorScheme: "light" });
					await until(
						async () =>
							(await link.locator("img").getAttribute("data-variant")) ===
							"dark"
								? true
								: undefined,
						"the dark logo on a light screen",
					);
					await until(
						() =>
							link
								.locator("img")
								.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
						"the dark logo loads",
					);
					// other sources' cards carry no such mark
					await page.getByTestId("visual-source-pexels").click();
					await search(page, "street");
					assert.equal(await results(page).getByTestId(/-nc$/).count(), 0);
					await page.getByTestId("visual-source-coverr").click();
					await search(page, "city");
					await page.waitForFunction(() =>
						[
							...document.querySelectorAll(
								'[data-testid="visual-search-results"] img',
							),
						].every((i) => (i as HTMLImageElement).complete),
					);
					await page
						.getByTestId("visual-search-provider")
						.scrollIntoViewIfNeeded();
					await ctx.shot("05-coverr-non-commercial.png");
					return "a Coverr result is marked 비상업 on the card, its + and its license line, under its clickable logo, white on dark and dark on light";
				},
			},
			{
				id: "visual-search-key",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("visual-source-pixabay").click();
					const row = page.getByTestId("visual-search-key");
					await row.waitFor();
					// the 키 없음 줄: the source's name, 키 없음 and one button; no sentence, no key page link, no key name
					assert.equal(await row.textContent(), "Pixabay 키 없음API 키 연결");
					assert.equal(
						await page.getByTestId("visual-search-signup").count(),
						0,
					);
					assert.equal(
						await page.getByTestId("visual-search-submit").isDisabled(),
						true,
					);
					await ctx.shot("06-pixabay-needs-key.png");
					// the button opens the dialog that takes this key, over API 키 (#2589)
					await page.getByTestId("visual-search-open-keys").click();
					await page.getByTestId("api-keys").waitFor();
					assert.match(page.url(), /\?settings=keys&key=PIXABAY_API_KEY$/);
					const dialog = page.getByTestId("api-key-PIXABAY_API_KEY-dialog");
					await dialog.waitFor();
					assert.equal(
						await page.getByTestId("api-key-PIXABAY_API_KEY").count(),
						0,
						"no row before there is a key",
					);
					await page.keyboard.press("Escape");
					await dialog.waitFor({ state: "detached" });
					assert.match(page.url(), /\?settings=keys$/);
					// the sources and their keys are in 무료 사진, 영상 too
					await page.getByTestId("settings-section-pictures").click();
					await page.getByTestId("picture-sources").waitFor();
					assert.match(page.url(), /\?settings=pictures$/);
					for (const s of visualSourcesOf("api")) {
						const listed = page.getByTestId(`picture-source-${s.id}`);
						assert.equal(await listed.count(), 1, `${s.id} is listed`);
						// a needed key is taken by the row's own 등록; only an optional one leaves a link to its signup page
						assert.equal(
							await page.getByTestId(`picture-source-${s.id}-signup`).count(),
							s.key_signup_url && !s.key_required ? 1 : 0,
						);
					}
					// a source's row ends with its key: Pixabay has none (등록), Pexels has the test key from the environment
					const pixabay = page
						.getByTestId("picture-source-pixabay")
						.getByTestId("api-key-PIXABAY_API_KEY");
					assert.equal(await pixabay.getAttribute("data-present"), "false");
					assert.equal(
						await pixabay
							.getByTestId("api-key-PIXABAY_API_KEY-register")
							.count(),
						1,
					);
					assert.equal(
						await page
							.getByTestId("picture-source-pexels")
							.getByTestId("api-key-PEXELS_API_KEY")
							.getAttribute("data-present"),
						"true",
					);
					for (const s of visualSourcesOf("manual"))
						await page.getByTestId(`audio-source-${s.id}`).waitFor();
					// the dialog's opening fade ends before the picture is taken
					await page.waitForFunction(() =>
						document.getAnimations().every((a) => a.playState !== "running"),
					);
					await ctx.shot("07-settings-pictures.png");
					return "Pixabay shows its 키 없음 줄, the button opens the dialog that takes the Pixabay key, 무료 사진, 영상 holds the sources and their keys";
				},
			},
		],
	});
}
