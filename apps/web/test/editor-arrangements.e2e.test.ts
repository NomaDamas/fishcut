// The editor's two arrangements on a real screen with a real daemon (#2471): where the panels stand in 가로 and 세로,
// following the video's ratio and the pick kept on this device, the AI 작업실's window-height column beside them (#2498),
// the preview canvas that is never built again (playback goes on over a change), the F6 walk and the smallest desktop
// window. The pure rules are in arrangement.test.ts. Skips (with a warning) when Chromium is missing.

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { serializeDocument } from "@fishcut/core/document";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { frameStartUs } from "@fishcut/core/planner";
import type { Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { cli, settledScreen } from "./edit-helpers.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

/** The fixture's two seconds of picture five times over (ten seconds, so it is still playing after a change), 16:9. */
function writeProject(dir: string) {
	const doc = writeFixtureProject(dir);
	const length = frameStartUs(FIXTURE.frames, FIXTURE.fps);
	const long = {
		...doc,
		canvas: { ...doc.canvas, width: 1920, height: 1080 },
		tracks: doc.tracks.map((track) =>
			track.id === "trk-video"
				? {
						...track,
						segments: track.segments.flatMap((segment) =>
							[0, 1, 2, 3, 4].map((i) => ({
								...segment,
								id: `${segment.id}-${i}`,
								at_us: i * length,
							})),
						),
					}
				: track,
		),
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(long));
	return long;
}

async function boxes(page: Page) {
	return page.evaluate(() => {
		const box = (selector: string) => {
			const el = document.querySelector<HTMLElement>(selector);
			if (!el) throw new Error(`missing ${selector}`);
			const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
			return { x, y, width, height, right, bottom };
		};
		return {
			arrangement: document
				.querySelector(".editor-panels")
				?.getAttribute("data-arrangement"),
			topbar: box(".editor-topbar"),
			grid: box(".editor-panels"),
			tools: box(".workspace-left"),
			preview: box(".workspace-canvas"),
			area: box(".preview-area"),
			right: box(".workspace-right"),
			timeline: box(".workspace-timeline"),
			// the AI 작업실's column, where it is open
			ai: document.querySelector(".editor-ai-column")
				? box(".editor-ai-column")
				: null,
			window: { width: innerWidth, height: innerHeight },
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
}

/** An open AI 작업실 stands at the window's right edge, the full height; the toolbar and the panels end where it starts. */
function expectColumn(b: Awaited<ReturnType<typeof boxes>>) {
	if (!b.ai) return;
	expect(b.ai.y).toBeCloseTo(0, 0);
	expect(b.ai.height).toBeCloseTo(b.window.height, 0);
	expect(b.ai.right).toBeCloseTo(b.window.width, 0);
	expect(b.topbar.right).toBeLessThanOrEqual(b.ai.x + 1);
	expect(b.grid.right).toBeLessThanOrEqual(b.ai.x + 1);
}

/** 가로: tools, preview and 속성 in a row, the timeline the whole width under them. */
function expectWide(b: Awaited<ReturnType<typeof boxes>>) {
	expect(b.arrangement).toBe("wide");
	expect(b.preview.x).toBeGreaterThan(b.tools.right);
	expect(b.right.x).toBeGreaterThan(b.preview.right);
	expect(b.timeline.y).toBeGreaterThan(b.preview.bottom);
	expect(b.timeline.width).toBeCloseTo(b.grid.width, 0);
	expect(b.overflow).toBeLessThanOrEqual(0);
	expectColumn(b);
}

/** 세로: tools, 속성, preview; the preview the whole height and the timeline under the first two. */
function expectTall(b: Awaited<ReturnType<typeof boxes>>) {
	expect(b.arrangement).toBe("tall");
	expect(b.right.x).toBeGreaterThan(b.tools.right);
	expect(b.preview.x).toBeGreaterThan(b.right.right);
	expect(b.preview.height).toBeCloseTo(b.grid.height, 0);
	expect(b.timeline.y).toBeGreaterThan(b.right.bottom);
	expect(b.timeline.x).toBeCloseTo(b.tools.x, 0);
	expect(b.timeline.right).toBeCloseTo(b.right.right, 0);
	expect(b.overflow).toBeLessThanOrEqual(0);
	expectColumn(b);
}

browserTest(
	"the editor stands 가로 or 세로 by the video's ratio or the pick, the AI 작업실 is a column of the window's height beside either, and the preview is never rebuilt",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-arrangement.");
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		mkdirSync(out, { recursive: true });
		let daemon: DaemonSession | undefined;
		let browser: BrowserSession | undefined;
		try {
			const folder = join(tmp, "projects", "arrangement");
			const doc = writeProject(folder);
			daemon = await startDaemon({
				attach: false,
				env: {
					HOME: tmp,
					PI_CODING_AGENT_DIR: join(tmp, "pi"),
					PI_OFFLINE: "1",
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_FFMPEG_CACHE: ffmpegCache(),
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				},
			});
			const host = daemon;
			await host.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ path: folder }),
			});
			browser = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const page = browser.page;
			await page.goto(await host.launchUrl());
			await page.goto(`${host.url}/#/p/${doc.id}`);

			const canvas = page.getByTestId("preview-canvas");
			const button = page.getByTestId("arrangement");
			const menu = page.getByTestId("arrangement-menu");
			const item = (name: string) =>
				menu.getByRole("menuitemradio", { name, exact: true });
			const pick = async (name: string) => {
				await button.click();
				await item(name).click();
				await menu.waitFor({ state: "detached" });
			};
			const resize = async (width: number, height: number) => {
				await page.setViewportSize({ width, height });
				await page.evaluate(
					() =>
						new Promise((done) =>
							requestAnimationFrame(() => requestAnimationFrame(done)),
						),
				);
			};
			const ratio = async (width: number, height: number) => {
				const set = await cli(host, [
					"--project",
					folder,
					"apply",
					JSON.stringify({ type: "canvas.set", params: { width, height } }),
					"--json",
				]);
				expect(set.code, `${set.stdout} ${set.stderr}`).toBe(0);
				await settledScreen(page, host, doc.id);
			};
			const kept = (key: string) =>
				page.evaluate((k) => localStorage.getItem(k), key);
			const drawn = async () => Number(await canvas.getAttribute("data-drawn"));

			// 1. a landscape video opens 가로, with the AI 작업실 open beside it: the side panels' defaults give their room to
			//    the preview, and shut, the picture is as large as it was without the column
			await until(async () => (await drawn()) > 0, "the first frame");
			const dock = page.getByTestId("ai-dock");
			const toggle = page.getByTestId("ai-dock-toggle");
			await dock.getByRole("textbox", { name: "프롬프트" }).waitFor();
			const wide = await boxes(page);
			expectWide(wide);
			expect(wide.ai?.width).toBeCloseTo(331, -0.5);
			expect(wide.tools.width).toBeCloseTo(300, -0.5);
			expect(wide.preview.width).toBeCloseTo(513, -0.5);
			expect(wide.right.width).toBeCloseTo(268, -0.5);
			// the picture itself (the preview keeps the video's ratio, #1642)
			const beside = await canvas.boundingBox();
			expect(beside?.width).toBeCloseTo(489, -0.5);
			expect(beside?.height).toBeCloseTo(275, -0.5);
			await browser.shot("wide-1440.png");
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			const alone = await boxes(page);
			expectWide(alone);
			expect(alone.ai).toBeNull();
			expect(alone.tools.width).toBeCloseTo(384, -0.5);
			const landscape = await canvas.boundingBox();
			expect(landscape?.width).toBeGreaterThanOrEqual(673);
			expect(landscape?.height).toBeGreaterThanOrEqual(378);
			await toggle.click();
			await dock.waitFor();
			await until(
				async () => (await boxes(page)).ai?.width === wide.ai?.width,
				"the column has slid open",
			);

			// 2. 배치 is a menu of three, the current choice checked; Esc, a press outside and the button close it
			expect(await button.getAttribute("aria-label")).toBe(
				"배치: 가로 (영상 비율에 맞춤)",
			);
			await button.focus();
			await page.keyboard.press("Enter");
			await item("영상 비율에 맞춤").waitFor();
			expect(await menu.getByRole("menuitemradio").count()).toBe(3);
			expect(await item("영상 비율에 맞춤").getAttribute("aria-checked")).toBe(
				"true",
			);
			expect(await button.getAttribute("aria-expanded")).toBe("true");
			await until(
				() =>
					item("영상 비율에 맞춤").evaluate(
						(el) => el === document.activeElement,
					),
				"the menu opens on the checked choice",
			);
			await browser.shot("menu-1440.png");
			await page.keyboard.press("Escape");
			await menu.waitFor({ state: "detached" });
			expect(await button.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await button.click();
			await menu.waitFor();
			await button.click();
			await menu.waitFor({ state: "detached" });
			await button.click();
			await menu.waitFor();
			await page.mouse.click(5, 300);
			await menu.waitFor({ state: "detached" });

			// 3. the same canvas goes on playing over a change of arrangement, by the pick and by the ratio
			await canvas.evaluate((el) => {
				(el as HTMLElement).dataset.sameElement = "1";
			});
			const playing = () =>
				page.getByTestId("play-toggle").getAttribute("data-playing");
			await page.getByTestId("play-toggle").click();
			await until(async () => (await playing()) === "1", "playing");
			const before = await drawn();
			await button.focus();
			await page.keyboard.press("Enter");
			await item("영상 비율에 맞춤").waitFor();
			await page.keyboard.press("End");
			await page.keyboard.press("Enter");
			await menu.waitFor({ state: "detached" });
			expectTall(await boxes(page));
			expect(await playing()).toBe("1");
			await until(
				async () => (await drawn()) > before + 5,
				"frames go on in 세로",
			);
			await pick("영상 비율에 맞춤");
			expectWide(await boxes(page));
			expect(await playing()).toBe("1");
			// a renderer built again would count its frames from 1
			expect(await drawn()).toBeGreaterThan(before + 5);
			expect(await canvas.getAttribute("data-same-element")).toBe("1");
			await page.getByTestId("play-toggle").click();

			// 4. following the ratio: a portrait canvas is 세로, its picture the column's full height
			await ratio(1080, 1920);
			const tall = await boxes(page);
			expectTall(tall);
			const picture = await canvas.boundingBox();
			expect(picture?.width).toBeCloseTo(411, -0.5);
			expect(picture?.height).toBeCloseTo(730, -0.5);
			expect(await canvas.getAttribute("data-same-element")).toBe("1");
			await browser.shot("tall-1440.png");
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			const openPicture = picture;
			expect(await canvas.boundingBox()).toMatchObject({
				width: openPicture?.width,
				height: openPicture?.height,
			});
			await toggle.click();
			await dock.waitFor();

			// 5. a pick holds whatever the ratio, over a reload; following again lets the ratio decide
			await pick("가로");
			expectWide(await boxes(page));
			expect(await kept("fishcut.editor-arrangement")).toBe("wide");
			await page.reload();
			await until(async () => (await drawn()) > 0, "the frame after a reload");
			expectWide(await boxes(page));
			expect(await button.getAttribute("aria-label")).toBe("배치: 가로");
			await pick("영상 비율에 맞춤");
			expect(await kept("fishcut.editor-arrangement")).toBeNull();
			expectTall(await boxes(page));

			// 6. the column is the AI 작업실's own: picking and clearing a segment changes neither it nor 속성, and nothing of
			//    this writes whether it is open
			const prompt = dock.getByRole("textbox", { name: "프롬프트" });
			const inspectorButton = page.getByRole("button", {
				name: "속성 패널",
				exact: true,
			});
			const inspector = page.locator("#editor-right-panel");
			const shown = async () => ({
				inspector: await inspector.isVisible(),
				dock: await dock.isVisible(),
				inspectorExpanded: await inspectorButton.getAttribute("aria-expanded"),
				dockExpanded: await toggle.getAttribute("aria-expanded"),
			});
			const BOTH = {
				inspector: true,
				dock: true,
				inspectorExpanded: "true",
				dockExpanded: "true",
			};
			const segment = page.locator('.tl-seg[data-segment-id="seg-clip-0"]');
			const keptOpen = await kept("fishcut.editor-ai-dock");
			await prompt.waitFor();
			expect(await shown()).toEqual(BOTH);
			const draft = Array.from({ length: 30 }, (_, i) => `줄 ${i}`).join("\n");
			await prompt.fill(draft);
			const scrolled = await prompt.evaluate((el) => {
				el.scrollTop = 40;
				return el.scrollTop;
			});
			expect(scrolled).toBeGreaterThan(0);
			await segment.click();
			await inspector
				.locator('.inspector[data-segment-id="seg-clip-0"]')
				.waitFor();
			expect(await shown()).toEqual(BOTH);
			await page.keyboard.press("Escape");
			await page.getByTestId("project-details").waitFor();
			expect(await shown()).toEqual(BOTH);
			expect(await prompt.inputValue()).toBe(draft);
			expect(await prompt.evaluate((el) => el.scrollTop)).toBe(scrolled);
			expect(await kept("fishcut.editor-ai-dock")).toBe(keptOpen);
			await prompt.fill("");

			// the button and the key open and shut it. The key works from a text field too, in 속성 and in the prompt
			expect(await toggle.getAttribute("title")).toBe(
				"AI 작업실 (⌘\\ / Ctrl+\\)",
			);
			expect(await toggle.getAttribute("aria-keyshortcuts")).toBe(
				"Meta+\\ Control+\\",
			);
			await segment.click();
			const field = inspector.locator('input[type="number"]').first();
			await field.focus();
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			expect(await kept("fishcut.editor-ai-dock")).toBe("closed");
			await page.keyboard.press("Control+Backslash");
			await prompt.waitFor();
			await until(
				() => prompt.evaluate((el) => el === document.activeElement),
				"the key puts the cursor in the prompt",
			);
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await page.keyboard.press("Meta+Backslash");
			await prompt.waitFor();
			// 속성 패널 folds 속성 alone, the AI 작업실 stays
			await inspectorButton.click();
			await inspector.waitFor({ state: "hidden" });
			expect(await shown()).toEqual({
				...BOTH,
				inspector: false,
				inspectorExpanded: "false",
			});
			await inspectorButton.click();
			await inspector.waitFor();

			// an approval the AI 작업실 waits for stays in sight whatever is selected
			const agentPath = "**/api/projects/*/agent";
			const waiting: PiAgentState = {
				messages: [],
				running: true,
				models: [],
				model: null,
				error: null,
				pending_approval: {
					id: crypto.randomUUID(),
					model: "fixture/voice",
					operation: "speech.synthesize",
				},
			};
			await page.route(agentPath, (route) =>
				route.fulfill({ json: { ok: true, agent: waiting } }),
			);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await dock.getByRole("button", { name: "1회 승인" }).waitFor();
			expect(await inspector.isVisible()).toBe(true);
			delete waiting.pending_approval;
			waiting.running = false;
			await dock
				.getByRole("button", { name: "1회 승인" })
				.waitFor({ state: "detached" });
			await page.unroute(agentPath);
			await page.keyboard.press("Escape");

			// playback goes on, on the same canvas, while the column opens, shuts, is dragged and turns into a drawer
			const goesOn = async (what: string, change: () => Promise<void>) => {
				const was = await drawn();
				await change();
				// a renderer built again would count its frames from 1, so right after the change the count has not dropped
				expect(await drawn(), what).toBeGreaterThanOrEqual(was);
				expect(await playing(), what).toBe("1");
				await until(async () => (await drawn()) > was + 3, `frames: ${what}`);
				expect(await canvas.getAttribute("data-same-element"), what).toBe("1");
			};
			const restart = async () => {
				if ((await playing()) === "1")
					await page.getByTestId("play-toggle").click();
				await page
					.getByTestId("timeline-ruler")
					.click({ position: { x: 1, y: 5 } });
				await page.getByTestId("play-toggle").click();
				await until(async () => (await playing()) === "1", "playing");
			};
			// the reload above built a new page: the canvas is marked again
			await canvas.evaluate((el) => {
				(el as HTMLElement).dataset.sameElement = "1";
			});
			await restart();
			await goesOn("shut", async () => {
				await page.keyboard.press("Control+Backslash");
				await dock.waitFor({ state: "detached" });
			});
			await goesOn("open", async () => {
				await page.keyboard.press("Control+Backslash");
				await dock.waitFor();
			});
			await restart();
			const edge = page.getByTestId("editor-ai-resizer");
			const column = async () => (await boxes(page)).ai?.width ?? 0;
			const usual = await column();
			await goesOn("dragged", async () => {
				await edge.press("ArrowLeft");
				expect(await column()).toBeCloseTo(usual + 24, 0);
				const grip = await edge.boundingBox();
				if (!grip) throw new Error("no splitter on the column's edge");
				await page.mouse.move(grip.x + grip.width / 2, 400);
				await page.mouse.down();
				await page.mouse.move(grip.x + grip.width / 2 - 40, 400, { steps: 4 });
				await page.mouse.up();
				expect(await column()).toBeCloseTo(usual + 64, 0);
			});
			expect(await kept("fishcut.editor-ai-width")).toBe(
				String(Math.round(usual + 64)),
			);
			await edge.dblclick();
			expect(await column()).toBeCloseTo(usual, 0);
			expect(await kept("fishcut.editor-ai-width")).toBeNull();
			await restart();
			await goesOn("a narrow window", async () => {
				await resize(1100, 900);
				await edge.waitFor({ state: "detached" });
			});
			await goesOn("wide again", async () => {
				await resize(1440, 900);
				await dock.waitFor();
			});
			await page.getByTestId("play-toggle").click();

			// 7. F6 walks toolbar, left panel, preview, 속성, timeline and the AI 작업실, in both arrangements
			const walk = async (stops: number) => {
				await page.evaluate(() =>
					(document.activeElement as HTMLElement | null)?.blur(),
				);
				const seen: string[] = [];
				for (let i = 0; i < stops; i++) {
					await page.keyboard.press("F6");
					seen.push(
						await page.evaluate(() => {
							const a = document.activeElement as HTMLElement;
							return (
								a.getAttribute("data-testid") ??
								a.getAttribute("aria-label") ??
								a.tagName
							);
						}),
					);
				}
				return seen;
			};
			const REGIONS = [
				"툴바",
				"왼쪽 패널",
				"미리보기",
				"inspector",
				"timeline",
				"ai-dock",
			];
			for (const name of ["가로", "세로"]) {
				await pick(name);
				expect(await walk(6), name).toEqual(REGIONS);
			}
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			expect(await walk(6)).toEqual([...REGIONS.slice(0, 5), "툴바"]);
			await toggle.click();
			await dock.waitFor();

			// 8. the panel widths are dragged in both; 세로 keeps its own preview width, and a double press forgets it. No edge
			//    reaches down over the timeline: along the timeline's ruler nothing is a splitter but its own top edge
			const coveredBy = () =>
				page.evaluate(() => {
					const row = document.querySelector(".workspace-timeline");
					if (!row) throw new Error("no timeline");
					const { left, right, top } = row.getBoundingClientRect();
					const found = new Set<string>();
					// an edge's hit area reaches 2px into the panel on each side, so the row's outermost pixels are not counted
					for (let x = left + 4; x < right - 4; x += 2) {
						const hit = document.elementFromPoint(x, top + 60);
						const edge = hit?.closest('[role="separator"]');
						if (edge && !row.contains(edge))
							found.add(edge.getAttribute("data-testid") ?? "separator");
					}
					return [...found];
				});
			for (const name of ["가로", "세로"]) {
				await pick(name);
				expect(await coveredBy(), name).toEqual([]);
			}
			await pick("세로");
			const previewEdge = page.getByTestId("preview-resizer");
			const start = (await boxes(page)).preview.width;
			await previewEdge.press("ArrowLeft");
			expect((await boxes(page)).preview.width).toBeCloseTo(start + 24, 0);
			expect(await kept("fishcut.tall-preview-width")).not.toBeNull();
			await previewEdge.dblclick();
			expect((await boxes(page)).preview.width).toBeCloseTo(start, 0);
			expect(await page.getByTestId("right-resizer").count()).toBe(0);
			await pick("가로");
			const right = (await boxes(page)).right.width;
			await page.getByTestId("right-resizer").press("ArrowLeft");
			expect((await boxes(page)).right.width).toBeCloseTo(right + 24, 0);
			await page.getByTestId("right-resizer").dblclick();
			expect((await boxes(page)).right.width).toBeCloseTo(right, 0);

			// 9. with 속성 or the timeline folded in 세로 the preview keeps its place and the rest fills
			await pick("세로");
			const full = await boxes(page);
			await inspectorButton.click();
			await page.locator(".workspace-right").waitFor({ state: "hidden" });
			const noRight = await page.locator(".workspace-left").boundingBox();
			expect(noRight?.width).toBeGreaterThan(full.tools.width);
			expect(
				(await page.locator(".workspace-canvas").boundingBox())?.x,
			).toBeCloseTo(full.preview.x, 0);
			await inspectorButton.click();
			await page.getByRole("button", { name: "타임라인", exact: true }).click();
			await page.locator(".workspace-timeline").waitFor({ state: "hidden" });
			expect(
				(await page.locator(".workspace-right").boundingBox())?.height,
			).toBeCloseTo(full.grid.height, 0);
			await page.getByRole("button", { name: "타임라인", exact: true }).click();

			/** How far the toolbar's and the timeline toolbar's contents run past their rows. */
			const overflowing = () =>
				page.evaluate(() =>
					[".editor-topbar", ".tl-toolbar"].map((selector) => {
						const el = document.querySelector(selector);
						if (!el) throw new Error(`missing ${selector}`);
						return el.scrollWidth - el.clientWidth;
					}),
				);
			// the toolbar's last buttons are whole inside it, and pressable
			const toolbarHolds = async (what: string) => {
				const bar = (await boxes(page)).topbar;
				for (const id of ["export", "app-settings", "ai-dock-toggle"]) {
					const button = page.getByTestId(id);
					const box = await button.boundingBox();
					expect(box?.width, `${what}: ${id}`).toBeGreaterThan(20);
					expect(
						(box?.x ?? 0) + (box?.width ?? 0),
						`${what}: ${id}`,
					).toBeLessThanOrEqual(bar.right);
					await button.click({ trial: true, timeout: 2000 });
				}
				expect(await overflowing(), what).toEqual([0, 0]);
			};

			// 10. the narrowest window that has the column: everything holds with it open, in a Mac app's window too (its
			//     buttons take the toolbar's start)
			await resize(1200, 800);
			await dock.waitFor();
			for (const mac of [false, true]) {
				await page.evaluate((on) => {
					if (on) document.documentElement.dataset.desktop = "mac";
					else delete document.documentElement.dataset.desktop;
				}, mac);
				for (const [name, check] of [
					["가로", expectWide],
					["세로", expectTall],
				] as const) {
					await pick(name);
					const b = await boxes(page);
					check(b);
					expect(b.ai?.width).toBeCloseTo(300, 0);
					expect(b.preview.width).toBeGreaterThanOrEqual(300);
					expect(b.tools.width).toBeGreaterThanOrEqual(280);
					expect(b.right.width).toBeGreaterThanOrEqual(240);
					await toolbarHolds(`${name} 1200 mac=${mac}`);
					await browser.shot(
						`${name === "가로" ? "wide" : "tall"}-1200${mac ? "-mac" : ""}.png`,
					);
				}
			}
			// what drags the window: the dock's head does, its buttons and the splitter on its edge do not (the last region
			// over a point, in page order, is the one that counts)
			const regionAt = (selector: string) =>
				page.evaluate((target) => {
					const at = document.querySelector(target)?.getBoundingClientRect();
					if (!at) throw new Error(`missing ${target}`);
					const x = at.left + at.width / 2;
					const y = Math.min(at.top + at.height / 2, 26);
					let last: string | null = null;
					for (const el of document.querySelectorAll("body *")) {
						const style = getComputedStyle(el);
						const region =
							style.getPropertyValue("-webkit-app-region") ||
							style.getPropertyValue("app-region");
						if (region !== "drag" && region !== "no-drag") continue;
						const r = el.getBoundingClientRect();
						if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
							last = region;
					}
					return last;
				}, selector);
			expect(await regionAt('[data-testid="ai-dock"] > header > h2')).toBe(
				"drag",
			);
			expect(await regionAt('[data-testid="ai-dock"] > header button')).toBe(
				"no-drag",
			);
			expect(await regionAt('[data-testid="editor-ai-resizer"]')).toBe(
				"no-drag",
			);
			await page.evaluate(() => {
				delete document.documentElement.dataset.desktop;
			});

			// 11. a narrow window: the AI 작업실 is a drawer; the smallest desktop window holds both arrangements
			for (const [width, height] of [
				[1100, 800],
				[960, 600],
			] as const) {
				await resize(width, height);
				expect(await page.locator(".editor-ai-column").count()).toBe(0);
				expect(await dock.count()).toBe(0);
				for (const [name, check] of [
					["가로", expectWide],
					["세로", expectTall],
				] as const) {
					await pick(name);
					const b = await boxes(page);
					check(b);
					expect(b.preview.width).toBeGreaterThanOrEqual(300);
					expect(b.tools.width).toBeGreaterThanOrEqual(280);
					expect(b.right.width).toBeGreaterThanOrEqual(240);
					expect(b.timeline.height).toBeGreaterThan(90);
					expect(await inspector.isVisible()).toBe(true);
					await toolbarHolds(`${name} ${width}`);
					await browser.shot(
						`${name === "가로" ? "wide" : "tall"}-${width}.png`,
					);
				}
			}

			// the key is in the settings' list of shortcuts
			await page.goto(`${host.url}/#/p/${doc.id}?settings=shortcuts`);
			await page.getByText("AI 작업실 열기 / 닫기").waitFor();
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	120_000,
);
