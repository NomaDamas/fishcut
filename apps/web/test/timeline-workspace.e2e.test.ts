// Measure the painted clips, not just column CSS: the complete short film
// should fit on entry, with the real track rows directly below the ruler.
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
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
import { keepWideArrangement, openEditorPage } from "./edit-helpers.ts";
import { writeTimelineWorkspaceFixture } from "./timeline-workspace-fixture.ts";

async function geometry(page: Page) {
	return page.evaluate(() => {
		const rect = (selector: string) => {
			const el = document.querySelector<HTMLElement>(selector);
			if (!el) throw new Error(`missing editor element ${selector}`);
			const { x, y, height, width, bottom, right } = el.getBoundingClientRect();
			return { x, y, height, width, bottom, right };
		};
		const timeline = document.querySelector<HTMLElement>(
			'[data-testid="timeline"]',
		);
		const scroller = rect('[data-testid="timeline-scroll"]');
		const head = Number(timeline?.dataset.headWidth);
		const cut = rect('.tl-seg[data-segment-id="cut-1"]'),
			end = rect('.tl-seg[data-segment-id="cut-2"]'),
			sound = rect('.tl-seg[data-segment-id="score"]');
		const ruler = rect('[data-testid="timeline-ruler"]'),
			picture = rect('.tl-row[data-track-id="picture"]'),
			audio = rect('.tl-row[data-track-id="sound"]');
		return {
			viewport: innerWidth,
			content: document.documentElement.scrollWidth,
			panel: rect("#editor-timeline-panel"),
			scroll: scroller,
			cut,
			end,
			sound,
			picture,
			audio,
			ruler,
			rowGap: Math.min(picture.y, audio.y) - ruler.bottom,
			fill: (end.right - cut.x) / (scroller.width - head),
			scale: Number(timeline?.dataset.pxPerSecond),
		};
	});
}

async function waitForFilmstrips(page: Page) {
	for (const id of ["cut-1", "cut-2"]) {
		await page
			.locator(
				`.tl-seg[data-segment-id="${id}"] [data-testid="frame-previews"] img`,
			)
			.first()
			.waitFor();
	}
}

function fits(g: Awaited<ReturnType<typeof geometry>>) {
	expect(g.content).toBeLessThanOrEqual(g.viewport);
	expect(g.fill).toBeGreaterThan(0.84);
	expect(g.end.right).toBeLessThanOrEqual(g.scroll.right + 1);
	expect(Math.abs(g.sound.right - g.end.right)).toBeLessThanOrEqual(2);
	expect(g.rowGap).toBeGreaterThanOrEqual(-1);
	expect(g.rowGap).toBeLessThanOrEqual(40);
}

browserTest(
	"a 10.7s two-track edit fits the full-width timeline; folds, manual zoom and fullscreen retain their own state",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-timeline-view.");
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		mkdirSync(out, { recursive: true });
		let daemon: DaemonSession | undefined, browser: BrowserSession | undefined;
		try {
			const folder = join(tmp, "projects", "작업실의 오후");
			const doc = writeTimelineWorkspaceFixture(folder);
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
			await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ path: folder }),
			});
			browser = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const dashboard = browser.page;
			await dashboard.goto(await daemon.launchUrl());
			// the fixture's video is taller than it is wide and would open 세로; this is the full-width timeline of 가로
			await keepWideArrangement(dashboard);
			await dashboard.getByTestId("nav-videos").click();
			await dashboard
				.getByRole("searchbox", { name: "영상 검색" })
				.fill(doc.name);
			const editor = await openEditorPage(dashboard, () =>
				dashboard.locator(`button[data-project-id="${doc.id}"]`).click(),
			);
			const timeline = editor.getByTestId("timeline");
			await editor.getByTestId("ai-dock").waitFor();
			await editor.locator('.tl-seg[data-segment-id="cut-1"]').click();
			await editor.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.drawn,
					) > 0,
			);
			await waitForFilmstrips(editor);
			await editor.mouse.move(8, 8);
			const first = await geometry(editor);
			const ai = await editor.getByTestId("ai-dock").boundingBox(),
				inspector = await editor.locator("#editor-right-panel").boundingBox();
			if (!ai || !inspector)
				throw new Error("Desktop inspector and AI must both appear");
			writeFileSync(
				join(out, "timeline-geometry.json"),
				JSON.stringify({ initial: first, ai, inspector }, null, 2),
			);
			await browser.shot("desktop-1440.png", editor);
			await editor.emulateMedia({ colorScheme: "dark" });
			await editor.locator('html[data-theme="dark"]').waitFor();
			await editor.screenshot({
				path: join(out, "desktop-1440-dark.png"),
				animations: "disabled",
			});
			await editor.emulateMedia({ colorScheme: "light" });
			// the AI 작업실 takes the window's right edge, the full height (#2498): the timeline is as wide as what it leaves
			expect(first.panel.width).toBeGreaterThan(0.95 * ai.x);
			expect(first.panel.right).toBeLessThanOrEqual(ai.x + 1);
			expect(ai.y).toBeLessThanOrEqual(1);
			expect(ai.y + ai.height).toBeGreaterThanOrEqual(899);
			expect(ai.x).toBeGreaterThanOrEqual(inspector.x + inspector.width - 2);
			// more than 350px of the full-width timeline was a quarter of it; the AI 작업실 takes 331px of the window now
			expect(first.cut.width).toBeGreaterThan(0.3 * first.panel.width);
			expect(first.picture.height).toBeGreaterThanOrEqual(40);
			expect(first.cut.height).toBeGreaterThan(30);
			expect(first.sound.height).toBeGreaterThan(23);
			fits(first);

			await timeline.getByTestId("zoom-in").click();
			const manual = (await geometry(editor)).scale;
			expect(manual).toBeGreaterThan(first.scale);
			const toggleAI = editor.getByTestId("ai-dock-toggle");
			await toggleAI.click();
			await editor.getByTestId("ai-dock").waitFor({ state: "detached" });
			await editor.setViewportSize({ width: 1280, height: 800 });
			await until(
				async () => (await geometry(editor)).viewport === 1280,
				"resize",
			);
			expect((await geometry(editor)).scale).toBe(manual);
			await toggleAI.click();
			await editor.getByTestId("editor-ai-resizer").press("ArrowLeft");
			expect((await geometry(editor)).scale).toBe(manual);
			const inspectorToggle = editor.getByRole("button", {
				name: "속성 패널",
				exact: true,
			});
			await inspectorToggle.click();
			expect(await editor.locator("#editor-right-panel").isVisible()).toBe(
				false,
			);
			await inspectorToggle.click();
			const toggleTimeline = editor.getByRole("button", {
				name: "타임라인",
				exact: true,
			});
			await toggleTimeline.click();
			await timeline.waitFor({ state: "hidden" });
			await toggleTimeline.click();
			await timeline.waitFor();
			expect((await geometry(editor)).scale).toBe(manual);
			const beforeResize = await geometry(editor);
			await editor.getByTestId("timeline-resizer").press("ArrowUp");
			expect((await geometry(editor)).panel.height).toBeGreaterThan(
				beforeResize.panel.height,
			);
			await timeline.getByTestId("zoom-fit").click();
			const fit1280 = await geometry(editor);
			fits(fit1280);
			await browser.shot("desktop-1280.png", editor);

			// A maximized timeline still leaves the AI prompt reachable in a short laptop window.
			await editor.setViewportSize({ width: 1280, height: 600 });
			const grip = editor.getByTestId("timeline-resizer");
			const edge = await grip.boundingBox();
			if (!edge) throw new Error("Missing timeline height control");
			const grabX = edge.x + edge.width / 2;
			await editor.mouse.move(grabX, edge.y + edge.height / 2);
			await editor.mouse.down();
			await editor.mouse.move(grabX, 5);
			await editor.mouse.up();
			await until(
				async () => (await geometry(editor)).panel.height >= 430,
				"enlarged timeline",
			);
			const prompt = editor
				.getByTestId("ai-dock")
				.getByRole("textbox", { name: "프롬프트" });
			await prompt.click({ timeout: 4000 });
			expect(await prompt.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			const clickablePrompt = await prompt.evaluate((el) => {
				const rect = el.getBoundingClientRect();
				return el.contains(
					document.elementFromPoint(
						rect.x + rect.width / 2,
						rect.y + rect.height / 2,
					),
				);
			});
			expect(clickablePrompt).toBe(true);
			await grip.dblclick();
			await editor.setViewportSize({ width: 1440, height: 900 });
			await until(
				async () => (await geometry(editor)).scale > fit1280.scale,
				"fit tracks the wider window",
			);
			fits(await geometry(editor));
			await editor.getByTestId("preview-fullscreen").click();
			await editor.getByTestId("fullscreen-exit").click();
			await timeline.waitFor();
			fits(await geometry(editor));

			const mobile = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				userAgent:
					"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1",
			});
			try {
				const phone = await mobile.newPage();
				await phone.goto(await daemon.launchUrl());
				await phone.goto(`${daemon.url}/#/p/${doc.id}`);
				await phone.locator('.tl-seg[data-segment-id="cut-1"]').waitFor();
				await phone.getByTestId("preview-canvas").waitFor();
				await waitForFilmstrips(phone);
				const narrow = await geometry(phone);
				fits(narrow);
				expect(narrow.cut.width).toBeGreaterThan(44);
				await phone.screenshot({ path: join(out, "mobile-390.png") });
				writeFileSync(
					join(out, "timeline-geometry.json"),
					JSON.stringify(
						{
							initial: first,
							ai,
							inspector,
							fit1280,
							manualScale: manual,
							narrow,
						},
						null,
						2,
					),
				);
				await phone.getByTestId("preview-fullscreen").click();
				await phone.getByTestId("fullscreen-exit").click();
				fits(await geometry(phone));
			} finally {
				await mobile.close();
			}
			const after = (await daemon.socketJson(`/api/projects/${doc.id}`)) as {
				doc: typeof doc;
			};
			expect(after.doc.tracks).toEqual(doc.tracks);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	60000,
);
