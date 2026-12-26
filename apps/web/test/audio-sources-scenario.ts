// The 받는 곳 list and the 무료 소리 settings section (#1224) on a real daemon and a real headless Chromium. The daemon's
// library folder is empty (a public checkout has no audio index), so the 오디오 tool's library list is empty; the daemon
// keeps keys in memory and calls no real service. Judgements read the page against packages/core/library/sources.json.
//   audio-sources-panel: the empty library list names where to get sounds (the manual sources: name link that opens
//     in a new tab, one-line condition, nothing else) and the 받는 곳 tab of the 오디오 panel shows the same list
//   sound-sources-settings: the settings screen's 무료 소리 section (`?settings=sounds`) groups manual and search sources,
//     ends the row of a source that needs a key with that key (Freesound: 등록, whose dialog has the signup page) and the
//     row of one that works without with its optional signup page (Openverse)
// audio-sources.e2e.test.ts maps the steps to the proof.
import assert from "node:assert/strict";
import {
	type AUDIO_SOURCES,
	audioSourcesOf,
} from "@fishcut/core/library/audio-sources";
import type { Locator } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { createProject } from "./edit-helpers.ts";

export interface AudioSourcesScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

/** Each source's row shows exactly its name as a new-tab link to the official page and its one-line condition. */
async function assertRows(
	root: Locator,
	sources: readonly (typeof AUDIO_SOURCES)[number][],
): Promise<void> {
	for (const s of sources) {
		const row = root.getByTestId(`audio-source-${s.id}`);
		assert.equal(await row.count(), 1, `${s.id} has a row`);
		const link = row.getByTestId(`audio-source-${s.id}-link`);
		assert.equal((await link.textContent())?.trim(), s.name);
		assert.equal(await link.getAttribute("class"), "source-link");
		assert.equal(await link.getAttribute("href"), s.url);
		assert.equal(await link.getAttribute("target"), "_blank");
		assert.match((await link.getAttribute("rel")) ?? "", /noreferrer/);
		assert.equal(
			(
				await row.getByTestId(`audio-source-${s.id}-condition`).textContent()
			)?.trim(),
			s.condition,
		);
		// name + condition only: no other control or paragraph in the row
		assert.equal(await row.locator("button, input, p").count(), 0);
	}
}

// d770495df: source links share the same resting and hovered appearance inside the editor list and the settings cards;
// in the settings the link is the name of a row, so it has the size of one (#2589).
async function checkSourceLinkPaint(
	container: Locator,
	text: { size: string; weight: string },
) {
	const links = container.locator('a[data-testid$="-link"]');
	const page = container.page();
	const previous = await page.evaluate(
		() => document.documentElement.dataset.theme,
	);
	try {
		const count = await links.count();
		assert.ok(count > 0, "this surface must expose source links");
		for (const theme of ["light", "dark"]) {
			await page.evaluate((theme) => {
				document.documentElement.dataset.theme = theme;
			}, theme);
			for (const link of await links.all()) {
				await page.mouse.move(0, 0);
				const paint = await link.evaluate((el) => {
					const style = getComputedStyle(el),
						probe = document.createElement("span");
					probe.style.color = "var(--accent-text)";
					el.appendChild(probe);
					const accent = getComputedStyle(probe).color;
					probe.remove();
					return {
						color: style.color,
						accent,
						size: style.fontSize,
						weight: style.fontWeight,
						line: style.textDecorationLine,
					};
				});
				assert.equal(paint.color, paint.accent);
				assert.deepEqual({ size: paint.size, weight: paint.weight }, text);
				assert.equal(paint.line, "none");
				await link.hover();
				assert.equal(
					await link.evaluate((el) => getComputedStyle(el).textDecorationLine),
					"underline",
				);
			}
		}
	} finally {
		await page.mouse.move(0, 0);
		await page.evaluate((theme) => {
			if (theme) document.documentElement.dataset.theme = theme;
			else delete document.documentElement.dataset.theme;
		}, previous);
	}
}

export async function runAudioSourcesScenario(
	o: AudioSourcesScenarioOptions,
): Promise<ScenarioReport> {
	const manual = audioSourcesOf("manual");
	return runScenario({
		name: "audio-sources",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "audio-sources-panel",
				async run(ctx) {
					await createProject(ctx, "");
					const { page } = ctx;
					await page.getByTestId("rail-audio").click();
					await page.getByTestId("category-audio-music").click();
					// the empty library list says where to get sounds
					const empty = page.getByTestId("library-empty-sources");
					await empty.waitFor();
					await assertRows(empty, manual);
					assert.equal(
						await empty.getByTestId("audio-source-freesound").count(),
						0,
					);
					await ctx.shot("01-library-empty.png");
					// the 받는 곳 tab of the same panel
					await page.getByTestId("audio-music-sources").click();
					const list = page.getByTestId("audio-sources-list-music");
					await list.waitFor();
					await assertRows(list, manual);
					await checkSourceLinkPaint(list, { size: "12px", weight: "600" });
					assert.equal(await list.locator("li").count(), manual.length);
					await ctx.shot("02-sources-tab.png");
					// the sound effects category has it too
					await page.getByTestId("category-audio-sfx").click();
					await page.getByTestId("audio-sfx-sources").click();
					await page.getByTestId("audio-sources-list-sfx").waitFor();
					// keyboard: arrows walk the three views
					await page.getByTestId("audio-sfx-sources").focus();
					await page.keyboard.press("ArrowRight");
					await until(
						async () =>
							(await page
								.getByTestId("audio-sfx-library")
								.getAttribute("aria-selected")) === "true",
						"ArrowRight from 받는 곳 wraps to 라이브러리",
					);
					return `${manual.length} manual sources in the empty list and the 받는 곳 tab`;
				},
			},
			{
				id: "sound-sources-settings",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("app-settings").click();
					await page.getByTestId("settings-view").waitFor();
					await page.getByTestId("settings-section-sounds").click();
					assert.match(page.url(), /\?settings=sounds$/);
					// exactly one nav item is current: 무료 소리 (the 화면 default is not also selected)
					await page
						.locator(
							'[data-testid="settings-section-sounds"][aria-current="true"]',
						)
						.waitFor();
					assert.equal(
						await page
							.locator('.settings-nav button[aria-current="true"]')
							.count(),
						1,
					);
					// the previous item's fill fades out over the transition; wait it out before the screenshot
					await page.waitForFunction(() =>
						[
							...document.querySelectorAll(
								'.settings-nav button:not([aria-current="true"])',
							),
						].every(
							(b) => getComputedStyle(b).backgroundColor === "rgba(0, 0, 0, 0)",
						),
					);
					await page.getByTestId("sound-sources").waitFor();
					await assertRows(
						page.getByTestId("sound-sources-manual-list"),
						manual,
					);
					await checkSourceLinkPaint(page.getByTestId("sound-sources"), {
						size: "13px",
						weight: "500",
					});
					const api = audioSourcesOf("api");
					assert.ok(api.length >= 2, "the search sources are listed");
					for (const s of api) {
						const row = page.getByTestId(`sound-source-${s.id}`);
						assert.equal(await row.count(), 1, `${s.id} is listed`);
						const link = row.getByTestId(`sound-source-${s.id}-link`);
						assert.equal(await link.getAttribute("href"), s.url);
						assert.equal(await link.getAttribute("target"), "_blank");
						assert.ok(
							(await row.textContent())?.includes(s.condition),
							`${s.id} shows its condition`,
						);
						const signup = row.getByTestId(`sound-source-${s.id}-signup`);
						assert.equal(await signup.count(), s.key_required ? 0 : 1);
						if (!s.key_required) {
							assert.equal(await signup.getAttribute("href"), s.key_signup_url);
							assert.equal(await signup.getAttribute("target"), "_blank");
						}
						const key = row.getByTestId(`api-key-${s.key_name}`);
						assert.equal(
							await key.count(),
							s.key_required ? 1 : 0,
							`${s.id}: the row ends with a key only when a key is needed`,
						);
					}
					// the key is the one of API 키: 등록 opens its dialog with the signup page; no value on the page
					const key = page.getByTestId("api-key-FREESOUND_API_KEY");
					assert.equal(await key.getAttribute("data-present"), "false");
					await ctx.shot("03-settings-sounds.png");
					await key.getByTestId("api-key-FREESOUND_API_KEY-register").click();
					const dialog = page.getByTestId("api-key-FREESOUND_API_KEY-dialog");
					await dialog.waitFor();
					const issue = dialog.getByTestId("api-key-FREESOUND_API_KEY-issue");
					assert.equal(await issue.textContent(), "키 발급 페이지");
					assert.equal(
						await issue.getAttribute("href"),
						api.find((s) => s.id === "freesound")?.key_signup_url,
					);
					assert.equal(await issue.getAttribute("target"), "_blank");
					await page.keyboard.press("Escape");
					await dialog.waitFor({ state: "detached" });
					await page.getByTestId("settings-back").click();
					await page
						.getByTestId("settings-view")
						.waitFor({ state: "detached" });
					return "무료 소리 section: manual list, search sources, Openverse's optional signup page, Freesound's key and its dialog";
				},
			},
		],
	});
}
