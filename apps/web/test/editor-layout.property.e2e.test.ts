import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { keepWideArrangement, openEditorPage } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";
import { reachPaneLimit } from "./pane-size-helpers.ts";
import { contrastSamples, fieldEdgeContrast } from "./text-contrast-helpers.ts";

// debff17aa, 680fbdf13: tab labels stay on one line at every inspector width. The animation header stays pinned (33c72e1ac).
// b174f5e06: words on speed cards wrap as units. 7611c52c9, 35de953e4: axis labels stay left of the editable curve.
async function checkInspector(page: Page) {
	for (const limit of ["min", "max"] as const) {
		await reachPaneLimit(page, "right", limit);
		const inspector = page.getByTestId("inspector");
		const tabs = inspector.getByRole("tab");
		expect(await tabs.count()).toBeGreaterThan(3);
		for (const tab of await tabs.all()) {
			expect(await tab.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe(
				"nowrap",
			);
		}
		await page.getByTestId("inspector-tab-animation").click();
		const head = inspector.locator(".anim-head");
		expect(await head.evaluate((el) => getComputedStyle(el).position)).toBe(
			"sticky",
		);
		const labels = inspector.locator(".anim-name");
		expect(await labels.count()).toBeGreaterThan(0);
		expect(
			await labels.evaluateAll((els) =>
				els.every((el) => getComputedStyle(el).wordBreak === "keep-all"),
			),
		).toBe(true);
		await page.getByTestId("inspector-tab-speed").click();
		await page.getByTestId("speed-mode-effect").click();
		const cards = inspector.locator(".speed-preset");
		expect(await cards.count()).toBeGreaterThan(1);
		expect(
			await cards.evaluateAll((els) =>
				els.every((el) => getComputedStyle(el).wordBreak === "keep-all"),
			),
		).toBe(true);
		await page.getByTestId("speed-mode-curve").click();
		await page.getByTestId("speed-curve-preset-custom").click();
		const svg = page.getByTestId("speed-curve-editor");
		await svg.locator(".speed-curve-point").first().waitFor();
		const labelRight = await svg
			.locator(".speed-curve-tick")
			.evaluateAll((nodes) =>
				nodes.map((el) => el.getBoundingClientRect().right),
			);
		const pointLeft = await svg
			.locator(".speed-curve-point")
			.evaluateAll((nodes) =>
				nodes.map((el) => el.getBoundingClientRect().left),
			);
		expect(labelRight.length).toBeGreaterThan(0);
		expect(pointLeft.length).toBeGreaterThan(0);
		expect(Math.max(...labelRight)).toBeLessThan(Math.min(...pointLeft));
		await page.getByTestId("speed-curve-preset-none").click();
		await page.getByTestId("speed-mode-normal").click();
	}
}

// f5e066061: a non-painted border keeps its computed color. Test the real opacity field's visible edge and a contrasting fill.
async function checkFieldEdge(page: Page) {
	await page.locator('.tl-seg[data-segment-id="seg-clip"]').click();
	const field = page.getByTestId("field-opacity");
	const previous = await page.evaluate(() => {
		const previous = document.documentElement.dataset.theme;
		document.documentElement.dataset.theme = "light";
		return previous;
	});
	try {
		expect(await fieldEdgeContrast(page, field)).toBeGreaterThanOrEqual(3);
		for (const [css, visible] of [
			["border-top-style:none!important;border-top-width:0!important", false],
			["border-top-style:solid!important;border-top-width:0!important", false],
			["border-top-color:transparent!important", false],
			["border-top:none!important;background-color:black!important", true],
		] as const) {
			const override = await page.addStyleTag({
				content: `[data-testid="field-opacity"]{${css}}`,
			});
			try {
				const contrast = await fieldEdgeContrast(page, field);
				if (visible) expect(contrast, css).toBeGreaterThanOrEqual(3);
				else expect(contrast, css).toBeLessThan(3);
			} finally {
				await override.evaluate((el) => {
					el.parentNode?.removeChild(el);
				});
			}
		}
	} finally {
		await page.evaluate((t) => {
			if (t) document.documentElement.dataset.theme = t;
			else delete document.documentElement.dataset.theme;
		}, previous);
	}
}

// 62feb4e57, 089fcdbd7: short windows must keep all text cards and inspector fields reachable by wheel,
// without scrolling the inspector header or tabs out of sight.
async function checkPanelScrolling(page: Page) {
	await page.locator('.tl-seg[data-segment-id="seg-caption"]').click();
	await page.getByTestId("rail-text").click();
	await page.getByTestId("category-text-effects").click();
	const inspector = page.getByTestId("inspector");
	const header = inspector.locator(".insp-head");
	const tabs = inspector.getByRole("tablist").first();
	expect(await tabs.getByRole("tab").first().innerText()).toBe("글자");
	for (const height of [500, 620]) {
		await page.setViewportSize({ width: 960, height });
		const beforeHeader = await header.boundingBox(),
			beforeTabs = await tabs.boundingBox();
		if (!beforeHeader || !beforeTabs)
			throw Error("expected inspector header and tabs");
		for (const panel of [
			page.locator(".workspace-left .text-panel:visible"),
			inspector.locator(".insp-tabpanel:visible"),
		]) {
			await panel.evaluate((el) => (el.scrollTop = 0));
			const box = await panel.boundingBox();
			if (!box) throw Error("fixture scroll panel is hidden");
			const max = await panel.evaluate(
				(el) => el.scrollHeight - el.clientHeight,
			);
			expect(max, `overflow at height ${height}`).toBeGreaterThan(1);
			await page.mouse.move(box.x + box.width / 2, box.y + box.height - 6);
			await page.mouse.wheel(0, max + 500);
			await until(
				() =>
					panel.evaluate(
						(el) =>
							el.scrollTop > 0 &&
							el.scrollHeight - el.clientHeight - el.scrollTop <= 2,
					),
				"wheel reaches the last row",
			);
		}
		expect((await header.boundingBox())?.y).toBeCloseTo(beforeHeader.y, 1);
		expect((await tabs.boundingBox())?.y).toBeCloseTo(beforeTabs.y, 1);
	}
}
// 5284d365e, a632ce659, 9f6e245d4, f33bd3c6f, e4937a82b, 875949ebd, d892bf91e, 11d7e3a66:
// each arrangement must agree about which panels are drawn, focusable and represented by track rows.
// 64c5a786e, 3c2043dd3, 5866ee015, 87106dbdd, a8ee82045: exactly one visible modal, even with the inspector folded.
browserTest(
	"panel folds, keyboard traversal and modal placement agree across desktop sizes",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-layout-props-"));
		try {
			const dir = join(tmp, "fixture");
			writeFixtureProject(dir);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			try {
				const browser = await openBrowser({ outDir: join(tmp, "out") });
				try {
					let { page } = browser;
					await page.goto(await daemon.launchUrl());
					await keepWideArrangement(page);
					// 5d74d9c04: app chrome ignores accidental text selection while inputs remain editable in each theme.
					for (const theme of ["light", "dark"]) {
						await page.evaluate((v) => {
							document.documentElement.dataset.theme = v;
						}, theme);
						expect(
							await page
								.locator(".mac-window")
								.evaluate((el) => getComputedStyle(el).userSelect),
						).toBe("none");
						for (const field of await page
							.locator(".mac-window input:visible")
							.all())
							expect(
								await field.evaluate((el) => getComputedStyle(el).userSelect),
							).toBe("text");
					}
					// 0f294c0be: the import link highlights only its contents rather than spanning the entire start card.
					for (const width of [960, 1280, 1440]) {
						await page.setViewportSize({ width, height: 800 });
						const geometry = await page
							.getByTestId("bundle-import-section")
							.evaluate((el) => {
								const button = el.querySelector("button");
								if (!button) throw Error("fixture has no bundle import button");
								const range = document.createRange();
								range.selectNodeContents(button);
								return {
									link: button.getBoundingClientRect().width,
									text: range.getBoundingClientRect().width,
									card: el.getBoundingClientRect().width,
								};
							});
						expect(geometry.link).toBeLessThan(geometry.card);
						expect(geometry.link - geometry.text).toBeLessThan(20);
					}
					await page.getByTestId("open-existing").click();
					await page.getByTestId("project-path").fill(dir);
					page = await openEditorPage(page, () =>
						page.getByTestId("project-open").click(),
					);
					await page.locator(".tl-seg").first().waitFor();
					await checkFieldEdge(page);
					await checkPanelScrolling(page);
					const layers = [
						{ name: "왼쪽 패널", region: ".workspace-left" },
						{ name: "속성 패널", region: ".workspace-right" },
						{ name: "타임라인", region: ".workspace-timeline" },
					];
					for (const width of [960, 1440]) {
						await page.setViewportSize({ width, height: 800 });
						// 69f1fbfac, ed639c1b8: the scroll calculation stops at each visible tab list, even when it overflows.
						// ae1b67b44: only the media list, never a card inside it, adds a tab stop.
						await page.getByTestId("rail-media").click();
						const media = page.getByTestId("bin-list");
						expect(await media.getAttribute("tabindex")).toBe("0");
						// b081e5039, c9e9d84f6, c1c178ca5: every order and filter label fits at both extremes of panel width.
						for (const edge of ["min", "max"] as const) {
							await reachPaneLimit(page, "left", edge);
							for (const picker of await page
								.locator(".bin-toolbar select")
								.all()) {
								for (const value of await picker
									.locator("option")
									.evaluateAll((items) =>
										items.map((o) => (o as HTMLOptionElement).value),
									)) {
									await picker.selectOption(value);
									const fits = await picker.evaluate((el) => {
										const s = el as HTMLSelectElement;
										const ctx = document
											.createElement("canvas")
											.getContext("2d");
										if (!ctx) throw new Error("no canvas");
										ctx.font = getComputedStyle(s).font;
										return (
											ctx.measureText(s.selectedOptions[0]?.textContent ?? "")
												.width <=
											s.clientWidth - 8
										);
									});
									expect(fits, `${width}/${edge}/${value}`).toBe(true);
								}
								await picker.selectOption({ index: 0 });
							}
							expect(
								await page
									.locator(".bin-toolbar")
									.evaluate((el) =>
										Array.from(el.children).every(
											(c) =>
												c.getBoundingClientRect().right <=
												el.getBoundingClientRect().right + 1,
										),
									),
							).toBe(true);
							const button = await page
								.getByTestId("import-media")
								.boundingBox();
							expect(button?.height ?? Infinity).toBeLessThan(36);
						}
						const cards = media.getByRole("option");
						expect(await cards.count()).toBeGreaterThan(0);
						expect(
							await cards.evaluateAll((nodes) =>
								nodes.every((el) => (el as HTMLElement).tabIndex === -1),
							),
						).toBe(true);
						// 35d219038: the draggable playhead grip starts below the ruler; clicking the ruler still seeks.
						const grip = await page.getByTestId("playhead-grip").boundingBox();
						const ruler = await page.locator(".tl-ruler").boundingBox();
						if (!grip || !ruler)
							throw new Error("fixture lacks timeline ruler and playhead");
						expect(grip.y).toBeGreaterThanOrEqual(ruler.y + ruler.height - 1);
						// f0bb12e55: the disabled and enabled delete button expose the same action name at the start of its hint.
						const deleteButton = page.getByTestId("delete");
						const deleteLabel = await deleteButton.getAttribute("aria-label");
						expect(await deleteButton.getAttribute("title")).toStartWith(
							deleteLabel ?? "삭제",
						);
						// Selecting a clip opens the inspector's full tab row.
						await page.locator('.tl-seg[data-segment-id="seg-clip"]').click();
						expect(await deleteButton.getAttribute("title")).toStartWith(
							deleteLabel ?? "삭제",
						);
						// d9be7ad3e: tab arrows traverse tabs while a picture is selected; the timeline playhead stays put.
						const playhead = page.getByTestId("playhead");
						const before = await playhead.getAttribute("data-time-us");
						await page.getByTestId("rail-media").focus();
						await page.keyboard.press("ArrowRight");
						expect(
							await page
								.getByTestId("rail-audio")
								.evaluate((el) => el === document.activeElement),
						).toBe(true);
						expect(await playhead.getAttribute("data-time-us")).toBe(before);
						await page.keyboard.press("ArrowLeft");
						// 381dbc115: inactive tab text remains readable against each actual editor panel in either palette.
						for (const theme of ["dark", "light"]) {
							await page.evaluate((t) => {
								document.documentElement.dataset.theme = t;
							}, theme);
							// 520be024e: actual and stand-in timeline track lanes use the lane paint or selected-lane paint in both themes.
							const lanes = await page
								.locator(
									".tl-row[data-track-id] > .tl-lane,.tl-row.is-stand-in > .tl-lane",
								)
								.evaluateAll((nodes) =>
									nodes.map((el) => {
										const selected = el
											.closest(".tl-row")
											?.querySelector(".tl-seg.is-selected");
										const probe = document.createElement("span");
										probe.style.backgroundColor = selected
											? "var(--lane-selected)"
											: "var(--lane)";
										el.append(probe);
										const expected = getComputedStyle(probe).backgroundColor;
										probe.remove();
										return {
											actual: getComputedStyle(el).backgroundColor,
											expected,
										};
									}),
								);
							expect(lanes.length).toBeGreaterThan(0);
							for (const lane of lanes) expect(lane.actual).toBe(lane.expected);
							const labels = page.locator(
								'[role="tab"][aria-selected="false"]:visible',
							);
							const contrasts = await labels.evaluateAll(contrastSamples);
							expect(contrasts.length).toBeGreaterThan(0);
							for (const { control, ratio } of contrasts)
								expect(
									ratio,
									`${width}px ${theme} ${control}`,
								).toBeGreaterThanOrEqual(4.5);
						}
						const tabLists = page.locator('[role="tablist"]:visible');
						for (const list of await tabLists.all()) {
							const ok = await list.evaluate((el) =>
								Array.from(el.querySelectorAll<HTMLElement>('[role="tab"]'))
									.filter((tab) => tab.getClientRects().length > 0)
									.every((tab) => tab.offsetParent === el),
							);
							expect(
								ok,
								(await list.getAttribute("aria-label")) ?? "tab list",
							).toBe(true);
						}
						await checkInspector(page);
						// 4b3fd2b6c: either settings keyboard chord returns from the full-screen preview to the settings document.
						for (const modifier of ["Control", "Meta"]) {
							await page.getByTestId("preview-fullscreen").click();
							await page.waitForFunction(
								() => document.fullscreenElement !== null,
							);
							await page.keyboard.press(`${modifier}+,`);
							await page.getByTestId("settings-view").waitFor();
							await page.waitForFunction(
								() => document.fullscreenElement === null,
							);
							await page.getByTestId("settings-back").click();
						}
						// 20304c451: Space activates whichever fold control the keyboard reached, then activating it again restores the panel.
						for (const layer of layers) {
							const control = page.getByRole("button", {
								name: layer.name,
								exact: true,
							});
							await page.keyboard.press("Tab");
							await control.focus();
							const was = await control.getAttribute("aria-expanded");
							await page.keyboard.press("Space");
							expect(await control.getAttribute("aria-expanded")).not.toBe(was);
							await page.keyboard.press("Space");
							expect(await control.getAttribute("aria-expanded")).toBe(was);
						}
						for (let mask = 0; mask < 8; mask++) {
							const state = `width=${width}, open mask=${mask}`;
							for (const [index, layer] of layers.entries()) {
								const toggle = page.getByRole("button", {
									name: layer.name,
									exact: true,
								});
								const shown = (mask & (1 << index)) !== 0;
								if (
									((await toggle.getAttribute("aria-expanded")) === "true") !==
									shown
								)
									await toggle.click();
								expect(
									await page.locator(layer.region).isVisible(),
									state,
								).toBe(shown);
							}
							const stops = [
								".editor-topbar",
								...(mask & 1 ? [".workspace-left"] : []),
								".preview",
								...(mask & 2 ? [".inspector"] : []),
								...(mask & 4 ? [".timeline"] : []),
								...((await page
									.locator(".editor-ai-column #ai-dock")
									.isVisible())
									? ["#ai-dock"]
									: []),
							];
							await page
								.getByRole("button", { name: "왼쪽 패널", exact: true })
								.focus();
							for (let i = 1; i <= stops.length; i++) {
								await page.keyboard.press("F6");
								expect(
									await page
										.locator(
											`${stops[i % stops.length]}[data-region-focus]:focus`,
										)
										.count(),
									state,
								).toBe(1);
							}
							// a632ce659: reverse traversal visits exactly the same visible regions and wraps back to the toolbar.
							for (let i = 1; i <= stops.length; i++) {
								await page.keyboard.press("Shift+F6");
								expect(
									await page
										.locator(
											`${stops[(stops.length - i) % stops.length]}[data-region-focus]:focus`,
										)
										.count(),
									state,
								).toBe(1);
							}
							// Focus a fold control in the toolbar: ordinary focus must lose F6's ring.
							await page
								.getByRole("button", { name: "타임라인", exact: true })
								.focus();
							expect(
								await page.locator("[data-region-focus]").count(),
								state,
							).toBe(0);
							if (mask & 4) {
								const grid = page.getByRole("grid", {
									name: "타임라인",
									exact: true,
								});
								expect(
									await grid.getByRole("row").count(),
									state,
								).toBeGreaterThan(0);
								expect(
									await grid
										.locator(
											':scope > :not([role="row"]):not([aria-hidden="true"])',
										)
										.count(),
									state,
								).toBe(0);
								expect(
									await page
										.getByTestId("new-overlay-drop")
										.locator(".tl-lane-hint")
										.isVisible(),
									state,
								).toBe(false);
							}
							await page.getByTestId("canvas-size").click();
							const settings = page.getByTestId("project-settings");
							expect(await settings.count(), state).toBe(1);
							expect(
								await settings.evaluate(
									(el) =>
										el.matches(":modal") && el.getClientRects().length > 0,
								),
								state,
							).toBe(true);
							await page.getByTestId("project-settings-ratio").click();
							const choices = page.getByTestId("project-settings-ratio-list");
							const box = await choices.boundingBox();
							if (!box) throw new Error(`${state}: missing ratio list`);
							expect(box.x, state).toBeGreaterThanOrEqual(0);
							expect(box.x + box.width, state).toBeLessThanOrEqual(width + 1);
							expect(box.y, state).toBeGreaterThanOrEqual(0);
							expect(box.y + box.height, state).toBeLessThanOrEqual(801);
							await page.keyboard.press("Escape");
							expect(
								await page
									.getByTestId("project-settings-ratio")
									.evaluate((el) => el === document.activeElement),
								state,
							).toBe(true);
							await page.getByTestId("project-settings-cancel").click();
						}
						await page.getByTestId("export").click();
						expect(
							await page
								.getByTestId("export-dialog-backdrop")
								.evaluate((el) => el.matches(":modal")),
						).toBe(true);
						// 39ef3eb4c, 13f8ea86b, 9583eca68: lists above and below their launchers fit the window and return focus when their container scrolls.
						for (const height of [600, 900]) {
							await page.setViewportSize({ width, height });
							for (const option of ["resolution", "fps"]) {
								const face = page.getByTestId(`export-${option}`);
								await face.click();
								const list = page.getByTestId(`export-${option}-list`);
								await list.waitFor();
								const bounds = await list.boundingBox();
								if (!bounds) throw new Error(`hidden ${option}`);
								expect(bounds.x).toBeGreaterThanOrEqual(0);
								expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
								expect(bounds.y).toBeGreaterThanOrEqual(0);
								expect(bounds.y + bounds.height).toBeLessThanOrEqual(
									height + 1,
								);
								expect(
									await list.locator(':focus[role="option"]').count(),
								).toBe(1);
								await page
									.locator(".export-dialog-body")
									.dispatchEvent("scroll");
								await list.waitFor({ state: "hidden" });
								expect(
									await face.evaluate((el) => el === document.activeElement),
								).toBe(true);
							}
						}
						await page.keyboard.press("Escape");
					}
					// Settings can cover an in-progress export choice. The first Escape returns to it;
					// subsequent Escapes close the list and then the export dialog.
					await page.getByTestId("export").click();
					const exportDialog = page.getByTestId("export-dialog-backdrop");
					const resolution = page.getByTestId("export-resolution");
					await resolution.click();
					const choices = page.getByTestId("export-resolution-list");
					await choices.waitFor();
					const selected = await choices
						.getByRole("option", { selected: true })
						.innerText();
					await page.keyboard.press("Meta+,");
					const settingsBack = page.getByTestId("settings-back");
					await settingsBack.waitFor();
					await settingsBack.press("Escape");
					await page
						.getByTestId("settings-view")
						.waitFor({ state: "detached" });
					await choices.waitFor();
					expect(
						await choices.getByRole("option", { selected: true }).innerText(),
					).toBe(selected);
					await page.keyboard.press("Escape");
					await choices.waitFor({ state: "hidden" });
					expect(
						await exportDialog.evaluate((el) => el.matches(":modal")),
					).toBe(true);
					await page.keyboard.press("Escape");
					await exportDialog.waitFor({ state: "detached" });
					// c55a1e9b2: the phone toolbar may wrap labels between Korean words, keeping syllables together.
					for (const width of [360, 390, 600, 760]) {
						await page.setViewportSize({ width, height: 760 });
						const tools = page.locator(".editor-topbar .chrome-button:visible");
						expect(await tools.count()).toBeGreaterThan(0);
						expect(
							await tools.evaluateAll((items) =>
								items.every(
									(el) => getComputedStyle(el).wordBreak === "keep-all",
								),
							),
						).toBe(true);
					}
				} finally {
					await browser.close();
				}
			} finally {
				await daemon.stop();
			}
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	120_000,
);
