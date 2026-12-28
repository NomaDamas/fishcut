// Exercise the production cascade in Chromium with small copies of the relevant widgets' markup.
// The oracle composites the actual CSS colors on a one-pixel canvas before measuring WCAG text contrast.
import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Select } from "../src/shared/ui/Select.tsx";
import { cardFocus } from "./card-focus-helpers.ts";
import { contrastSamples, fieldEdgeContrast } from "./text-contrast-helpers.ts";

async function widgetStyles() {
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, "../src/app/styles.css")],
		target: "browser",
	});
	if (!built.success || !built.outputs[0])
		throw new Error(built.logs.join("\n"));
	return built.outputs[0].text();
}

/**
 * The theme variables the 지표 screen's CSS Modules use without a fallback, without those the screen declares itself (in a
 * module or as an inline style). `widgetStyles` holds only the global sheets, so these are read from the files.
 */
async function metricsModuleVariables() {
	const ui = join(import.meta.dir, "../src/pages/metrics/ui");
	const used = new Set<string>();
	const own = new Set<string>();
	for (const file of new Bun.Glob("*.{module.css,tsx}").scanSync(ui)) {
		const text = await Bun.file(join(ui, file)).text();
		for (const match of text.matchAll(/var\(\s*(--[-\w]+)\s*\)/g))
			used.add(match[1] as string);
		for (const match of text.matchAll(/(?:^\s*|")(--[-\w]+)(?="|\s*:)/gm))
			own.add(match[1] as string);
	}
	return [...used].filter((name) => !own.has(name));
}

const samples = [
	// 9cffc547f: a badge has its own fill and must be readable over any poster.
	'<div class="frame-poster"><span class="poster-badge" data-ink>기본</span></div>',
	'<div class="style-poster"><span class="poster-badge" data-ink>스타일</span></div>',
	// #2047: a project card's 틀 이름 is plain text in --text-2 on the start window's own ground (no fill of its own).
	'<div class="mac-window"><span class="frame-name" data-ink>레터박스</span></div>',
	// afe1a1ff5, 0f7c3dd37: statuses and fine print in the settings window.
	...["", "registered", "connected", "failed"].map(
		(s) =>
			`<div class="settings-view"><span class="key-badge" data-state="${s}" data-ink>${s}</span></div>`,
	),
	'<div class="settings-view"><dl class="key-more"><dt data-ink>조건</dt></dl></div>',
	'<div class="settings-view"><div class="source-row"><small data-ink>라이선스</small></div></div>',
	// #2589: the sidebar's own ground is darker than the page: 돌아가기, its group names, the find field and the row on
	// screen.
	'<div class="settings-view"><header class="settings-topbar"><button class="btn" style="background:none" data-ink>돌아가기</button></header></div>',
	'<div class="settings-view"><div class="settings-side"><div class="settings-nav-group" data-ink>기본</div></div></div>',
	'<div class="settings-view"><div class="settings-side"><label class="settings-find"><span data-ink>설정 찾기</span></label></div></div>',
	'<div class="settings-view"><div class="settings-side"><nav class="settings-nav"><button aria-current="true" data-ink>화면</button></nav></div></div>',
	'<div class="settings-view"><div class="ctx-menu"><div class="ctx-menu-item is-active"><span class="ctx-menu-hint" data-ink>움짤 검색(무료)</span></div></div></div>',
	'<div class="settings-view"><div class="ctx-menu"><div class="ctx-menu-item is-active is-danger" data-ink>지우기</div></div></div>',
	// c0cd52a6a, 295bec820: text on a panel, on a tinted drop area and on a resolved note.
	'<div class="source-row"><small data-ink>원본</small></div>',
	'<div class="bin-drop" data-ink>가져오기</div>',
	'<div class="review-note is-resolved"><span class="review-note-text" data-ink>확인</span></div>',
	'<button class="review-note-time" data-ink>0.1s</button>',
	'<span class="insp-unit" data-ink>px</span>',
	// 1974a870b, 4fdd8d657, 744871ca6: chosen menu entries are drawn on tinted backgrounds.
	'<div class="export-choice-item is-selected"><span class="export-choice-note" data-ink>1080p</span></div>',
	'<div class="ctx-menu-item is-active"><span class="ctx-menu-key" data-ink>⌘C</span></div>',
	'<div class="ratio-list"><div role="option" class="ratio-option" aria-selected="true"><small data-ink>1920 × 1080</small></div></div>',
	// 531c8e5db: SVG tick labels use fill, unlike ordinary text.
	'<div class="tl-graph"><svg><text class="tl-graph-label" data-ink>1</text></svg></div>',
	'<div class="speed-curve"><svg class="speed-curve-svg"><text class="speed-curve-tick" data-ink>10x</text></svg></div>',
];

browserTest(
	"widget labels retain 4.5:1 contrast on their actual fills in both editor themes",
	async () => {
		const sheet = await widgetStyles();
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(samples.join(""));
			await page.addStyleTag({ content: sheet });
			for (const theme of ["light", "dark"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				await page.evaluate(async () => {
					await Promise.all(document.getAnimations().map((a) => a.finished));
				});
				const contrasts = await page
					.locator("[data-ink]")
					.evaluateAll(contrastSamples);
				expect(contrasts).toHaveLength(samples.length);
				for (const { ratio, control } of contrasts)
					expect(ratio, `${theme} ${control}`).toBeGreaterThanOrEqual(4.5);
			}
		} finally {
			await browser.close();
		}
	},
);

// 324f62a20: these card styles must apply outside the dialog rule that immediately precedes them.
// 14bbca2b9, a478f0166, b8f971889, 8c71ea957: focused card actions have one visible ring, a 24px hit area,
// and remain keyboard reachable on either face. Controls using an inset/parent ring suppress the outer shadow.
browserTest(
	"keyboard focus gives each card action one ring on light and dark poster faces",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				'<div class="text-look-item" style="margin:20px;width:120px"><button class="text-card" style="width:100%"><span class="text-card-face text-look-face" style="width:100%;height:120px"></span><span>프리셋</span></button><button class="text-look-add">+</button><button class="text-look-remove">×</button></div><div class="mac-filter"><input></div><div role="option" tabindex="0" class="ratio-option">16:9</div>',
			);
			await page.addStyleTag({ content: await widgetStyles() });
			const card = page.locator(".text-look-item");
			for (const theme of ["dark", "light"])
				for (const face of ["dark", "light"]) {
					await page.evaluate(
						([t, f]) => {
							document.documentElement.dataset.theme = t;
							const el = document.querySelector<HTMLElement>(".text-card-face");
							if (el) el.dataset.backdrop = f;
						},
						[theme, face],
					);
					for (const action of ["add", "remove"] as const) {
						const state = await cardFocus(page, card, action);
						expect(state.reached, `${theme}/${face}/${action}`).toBe(true);
						expect(state.size).toBeGreaterThanOrEqual(24);
						expect(state.shadow).toBe("none");
						expect(
							state.contrast,
							`${theme}/${face}/${action}`,
						).toBeGreaterThanOrEqual(3);
					}
					for (const selector of [".mac-filter input", ".ratio-option"]) {
						await page.keyboard.press("Tab");
						expect(
							await page
								.locator(selector)
								.evaluate(
									(el) =>
										el.matches(":focus-visible") &&
										getComputedStyle(el).boxShadow === "none",
								),
						).toBe(true);
					}
				}
			// Negative controls for both measurements: a programmatically focusable element can be missing from Tab order,
			// and a declared solid outline can still paint zero contrast.
			const add = card.locator(".text-look-add");
			await add.evaluate((el) => el.setAttribute("tabindex", "-1"));
			expect((await cardFocus(page, card, "add")).reached).toBe(false);
			await add.evaluate((el) => {
				el.removeAttribute("tabindex");
				(el as HTMLElement).style.setProperty(
					"outline-color",
					"transparent",
					"important",
				);
			});
			const invisible = await cardFocus(page, card, "add");
			expect(invisible.reached).toBe(true);
			expect(invisible.contrast).toBe(1);
		} finally {
			await browser.close();
		}
	},
);

// 8085df4b0: a CSS var with no fallback silently loses its entire declaration if the theme does not define it.
browserTest(
	"every theme variable referenced without fallback in the metrics page resolves in both themes",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				'<div class="mac-window"><div class="metrics-page"></div></div>',
			);
			await page.addStyleTag({ content: await widgetStyles() });
			const modules = await metricsModuleVariables();
			expect(modules).toContain("--text-2");
			for (const theme of ["light", "dark"]) {
				const checked = await page.evaluate(
					([theme, modules]) => {
						document.documentElement.dataset.theme = theme;
						const page = document.querySelector(".metrics-page");
						if (!page) throw new Error("no metrics page");
						const style = getComputedStyle(page);
						const names = new Set<string>(modules);
						function scan(rules: CSSRuleList) {
							for (const rule of rules) {
								if (
									rule instanceof CSSStyleRule &&
									/\.(?:metrics|channels)[-\w]*/.test(rule.selectorText)
								) {
									for (const match of rule.style.cssText.matchAll(
										/var\(\s*(--[-\w]+)\s*\)/g,
									))
										names.add(match[1] as string);
								} else if (rule instanceof CSSGroupingRule) scan(rule.cssRules);
							}
						}
						for (const sheet of document.styleSheets) scan(sheet.cssRules);
						return {
							names: [...names],
							missing: [...names].filter(
								(name) => style.getPropertyValue(name).trim() === "",
							),
						};
					},
					[theme, modules] as const,
				);
				expect(checked.names.length).toBeGreaterThan(0);
				expect(checked.missing, theme).toEqual([]);
			}
		} finally {
			await browser.close();
		}
	},
);

// f9fd43732: discovery typography is local to discovery results; other surfaces using a card class retain their own labels.
browserTest(
	"discovery card typography stays inside the discovery result list across themes",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			// #2196: a card is its picture, the title and one byline
			const text =
				'<strong>제목</strong><span class="discovery-byline">설명</span>';
			const card = `<article class="discovery-card">${text}</article>`;
			await page.setContent(
				`<div class="mac-window"><main class="discovery"><div class="discovery-results">${card}</div></main><section id="elsewhere">${card}<article>${text}</article></section></div>`,
			);
			await page.addStyleTag({ content: await widgetStyles() });
			for (const theme of ["dark", "light"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				for (const tag of ["strong", "span"]) {
					const metrics = (selector: string) =>
						page.locator(selector).evaluate((el) => {
							const s = getComputedStyle(el);
							return [s.fontSize, s.color, s.overflowWrap];
						});
					expect(await metrics(`#elsewhere .discovery-card ${tag}`)).toEqual(
						await metrics(`#elsewhere article:not(.discovery-card) ${tag}`),
					);
					expect(await metrics(`.discovery-results ${tag}`)).not.toEqual(
						await metrics(`#elsewhere article:not(.discovery-card) ${tag}`),
					);
				}
			}
		} finally {
			await browser.close();
		}
	},
);

// 6bdccbd18: each kind of picked item retains its selection outline when focused, with two additional, distinguishable rings.
browserTest(
	"keyboard focus remains distinguishable from selection on every selected control surface",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				[
					'<div class="export-cover-kinds"><button aria-pressed="true">프레임</button></div>',
					'<div class="export-cover-images"><button aria-pressed="true">이미지</button></div>',
					'<button class="preset-cell is-on">서식</button>',
					'<button class="color-swatch is-on">색</button>',
					'<button class="discovery-card" aria-pressed="true">후보</button>',
					'<button class="discovery-account" aria-pressed="true">계정</button>',
				].join(""),
			);
			await page.addStyleTag({ content: await widgetStyles() });
			for (const theme of ["light", "dark"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				for (const button of await page.getByRole("button").all()) {
					await button.click();
					const before = await button.evaluate(
						(el) => getComputedStyle(el).boxShadow,
					);
					await page.keyboard.press("Tab");
					await button.focus();
					const after = await button.evaluate(
						(el) => getComputedStyle(el).boxShadow,
					);
					expect(after, theme).not.toBe(before);
					const rings = [
						...after.matchAll(/(rgba?\([^)]+\)) 0px 0px 0px ([\d.]+)px/g),
					];
					expect(rings, `${theme} ${after}`).toHaveLength(2);
					expect(Number(rings[0]?.[2])).toBeGreaterThanOrEqual(2);
					expect(
						Number(rings[1]?.[2]) - Number(rings[0]?.[2]),
					).toBeGreaterThanOrEqual(2);
					expect(rings[0]?.[1]).not.toBe(rings[1]?.[1]);
				}
			}
		} finally {
			await browser.close();
		}
	},
);

// f5e066061: a light editor field edge must separate it from its panel by at least 3:1; the dark theme specifies a transparent border.
browserTest(
	"text and select fields have a visible light edge and a transparent dark border",
	async () => {
		const browser = await chromium.launch();
		try {
			// no fade: the box's edge takes --dur to reach the other theme's colour
			const page = await browser.newPage({ reducedMotion: "reduce" });
			// the app's own control: a bare select kept its edge here while the box a person sees had lost it (#2951)
			const select = renderToStaticMarkup(
				createElement(Select<"a">, {
					className: "insp-select",
					value: "a",
					options: [["a", "가"]],
					onPick: () => {},
				}),
			);
			await page.setContent(
				`<main class="studio-app"><div class="workspace-right"><div class="inspector" style="display:grid;padding:16px;gap:12px"><input class="insp-input" data-field/>${select}<textarea class="insp-textarea" data-field></textarea></div></div><div class="workspace-left"><div class="generation-panel"><textarea data-field></textarea></div></div></main>`,
			);
			await page.addStyleTag({ content: await widgetStyles() });
			const fields = page.locator("[data-field], .select-root");
			for (const theme of ["light", "dark"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				if (theme === "dark") {
					expect(
						await fields.evaluateAll((nodes) =>
							nodes.every(
								(el) =>
									getComputedStyle(el).borderTopColor === "rgba(0, 0, 0, 0)",
							),
						),
					).toBe(true);
					continue;
				}
				expect(await fields.count()).toBe(4);
				for (const field of await fields.all()) {
					const ratio = await fieldEdgeContrast(page, field);
					expect(
						ratio,
						await field.evaluate((el) => el.outerHTML),
					).toBeGreaterThanOrEqual(3);
				}
			}
		} finally {
			await browser.close();
		}
	},
);

// #2589: the settings draw their cards and rows with a soft line of their own, which high contrast strengthens too.
browserTest(
	"high contrast gives the settings a card line that stands out and darker small print",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				'<div class="settings-view"><div style="grid-area:content;padding:24px"><div class="setting-rows" data-card><div class="setting-row"><span class="setting-desc" data-ink>설명</span></div></div></div></div>',
			);
			await page.addStyleTag({ content: await widgetStyles() });
			for (const theme of ["light", "dark"])
				for (const asked of ["the system", "the page"]) {
					await page.emulateMedia({
						contrast: asked === "the system" ? "more" : "no-preference",
					});
					await page.evaluate(
						([t, c]) => {
							document.documentElement.dataset.theme = t;
							document.documentElement.dataset.contrast = c;
						},
						[theme, asked === "the page" ? "high" : "normal"],
					);
					const card = page.locator("[data-card]");
					expect(
						await fieldEdgeContrast(page, card),
						`${theme} line, ${asked}`,
					).toBeGreaterThanOrEqual(3);
					const [text] = await page
						.locator("[data-ink]")
						.evaluateAll(contrastSamples);
					expect(text?.ratio, `${theme} text, ${asked}`).toBeGreaterThanOrEqual(
						7,
					);
				}
		} finally {
			await browser.close();
		}
	},
);

browserTest(
	"contrast agrees with Chromium's painted pixels for nested opacity and opaque child surfaces",
	async () => {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				'<style>body{background:white}.sample{width:40px;height:10px}.sample::after{display:block;margin-left:20px;width:20px;height:10px;background:currentColor;content:""}</style><div id="outer"><div id="inner"><div class="sample"></div></div></div>',
			);
			const sample = page.locator(".sample");
			// This screenshot oracle uses monochrome swatches: each channel has the same sRGB value.
			const linear = (v: number) =>
				v / 255 <= 0.04045
					? v / 255 / 12.92
					: ((v / 255 + 0.055) / 1.055) ** 2.4;
			for (const group of [0.25, 0.75])
				for (const nested of [0.5, 1])
					for (const opaque of [false, true]) {
						await page.evaluate(
							({ group, nested, opaque }) => {
								const outer = document.getElementById("outer") as HTMLElement;
								const inner = document.getElementById("inner") as HTMLElement;
								const sample = document.querySelector<HTMLElement>(
									".sample",
								) as HTMLElement;
								outer.style.opacity = String(group);
								inner.style.opacity = String(nested);
								sample.style.backgroundColor = opaque ? "black" : "transparent";
								sample.style.color = opaque ? "white" : "black";
							},
							{ group, nested, opaque },
						);
						const [measured] = await sample.evaluateAll(contrastSamples);
						if (!measured) throw Error("fixture swatch missing");
						const image = PNG.sync.read(await sample.screenshot());
						const surface = image.data[(5 * image.width + 5) * 4] ?? 0,
							ink = image.data[(5 * image.width + 35) * 4] ?? 0;
						const a = linear(surface),
							b = linear(ink);
						const painted = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
						// Canvas and Chromium's final compositor can round the same blend one sRGB byte apart.
						const bright = Math.max(surface, ink),
							dark = Math.min(surface, ink);
						const lower =
							(linear(Math.max(0, bright - 1)) + 0.05) /
							(linear(Math.min(255, dark + 1)) + 0.05);
						const upper =
							(linear(Math.min(255, bright + 1)) + 0.05) /
							(linear(Math.max(0, dark - 1)) + 0.05);
						const witness = `group=${group} nested=${nested} opaque=${opaque}, Chromium=${painted}`;
						expect(measured.ratio, witness).toBeGreaterThanOrEqual(
							lower - 1e-6,
						);
						expect(measured.ratio, witness).toBeLessThanOrEqual(upper + 1e-6);
						if (group === 0.25 && nested === 1 && !opaque)
							expect(measured.ratio).toBeLessThan(2);
					}
		} finally {
			await browser.close();
		}
	},
);

// 848d485c1: generic timeline and step button styles must not override the primary hover, pressed or disabled paint.
browserTest(
	"primary buttons retain their interactive state colors inside editor surfaces",
	async () => {
		const built = await Bun.build({
			entrypoints: [join(import.meta.dir, "primary-button-fixture.tsx")],
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		const js = built.outputs.find((file) => file.path.endsWith(".js")),
			css = built.outputs.find((file) => file.path.endsWith(".css"));
		if (!built.success || !js || !css) throw Error(built.logs.join("\n"));
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.route("http://fixture.test/**", async (route) => {
				const path = new URL(route.request().url()).pathname;
				if (path === "/app.js")
					return route.fulfill({
						contentType: "application/javascript",
						body: await js.text(),
					});
				if (path === "/app.css")
					return route.fulfill({
						contentType: "text/css",
						body: await css.text(),
					});
				return route.fulfill({
					contentType: "text/html",
					body: '<div id="root"></div><link rel="stylesheet" href="/app.css"/><script src="/app.js"></script>',
				});
			});
			await page.goto("http://fixture.test/");
			const disable = page.getByRole("checkbox");
			await disable.waitFor();
			expect(await page.getByRole("button").count()).toBe(2);
			for (const theme of ["light", "dark"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				for (const control of await page.getByRole("button").all()) {
					const check = async (token: string) => {
						await control.evaluate(async (el) => {
							await Promise.all(el.getAnimations().map((a) => a.finished));
						});
						const colors = await control.evaluate((el, name) => {
							const probe = document.createElement("span");
							probe.style.backgroundColor = `var(${name})`;
							el.appendChild(probe);
							const pair = [
								getComputedStyle(el).backgroundColor,
								getComputedStyle(probe).backgroundColor,
							];
							probe.remove();
							return pair;
						}, token);
						expect(colors[0], `${theme}/${token}`).toBe(colors[1]);
					};
					await disable.uncheck();
					await control.hover();
					await check("--btn-hover");
					await page.mouse.down();
					await check("--btn-active");
					await page.mouse.up();
					await disable.check();
					await control.hover();
					await check("--fill-3");
				}
			}
		} finally {
			await browser.close();
		}
	},
);
