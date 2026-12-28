// proof: heavy browser
// 보기 (#2499): the Mac editor's preview with a 플랫폼 화면, its 여백 and a 미리보기 격자 over the picture, on a real screen
// with a real daemon. The places are measured against the picture's own box; the pointer goes through every one of them
// to the canvas; nothing reaches the document. The pure rules are in preview-view.test.ts. Skips (with a warning) when
// Chromium is missing.

import { afterAll, expect, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { safeZoneInsets } from "@fishcut/core/templates/safe-zones";
import type { Locator, Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { settledScreen, snapshot } from "./edit-helpers.ts";
import {
	box,
	chord,
	expectGrid,
	expectSameBox,
	hit,
	openEditor,
	out,
	SAVED,
	stopHost,
	takesNothing,
	tmp,
	writeProject,
} from "./preview-editor.ts";

setDefaultTimeout(180_000);
afterAll(stopHost);

/** The 여백's clear part against safe-zones.json, on the picture. */
async function expectZone(page: Page, app: "tiktok" | "instagram" | "youtube") {
	const picture = await box(page.getByTestId("preview-canvas"));
	const clear = await box(page.locator('[data-testid="preview-zone"] > b'));
	const insets = safeZoneInsets(app);
	for (const [side, at, want] of [
		["left", clear.x - picture.x, insets.left * picture.width],
		["top", clear.y - picture.y, insets.top * picture.height],
		[
			"right",
			picture.x + picture.width - (clear.x + clear.width),
			insets.right * picture.width,
		],
		[
			"bottom",
			picture.y + picture.height - (clear.y + clear.height),
			insets.bottom * picture.height,
		],
	] as const)
		expect(Math.abs(at - want), `${app} ${side}`).toBeLessThanOrEqual(1);
}

browserTest(
	"the 보기 menu picks a 플랫폼 화면, its 여백 and a 격자 by the keyboard, each in its place on the picture; only the 격자 is an edit",
	async () => {
		const e = await openEditor("menu", { width: 540, height: 960 });
		const { page, button, menu, item, pick } = e;
		try {
			const before = await e.revision();
			const area = page.getByTestId("preview-area");
			expect(await button.getAttribute("aria-label")).toBe("보기");
			expect(await button.getAttribute("data-on")).toBeNull();
			expect(await area.getAttribute("data-app-screen")).toBeNull();
			expect(await page.getByTestId("preview-screen").count()).toBe(0);
			expect(await page.getByTestId("preview-grid").count()).toBe(0);

			// the keyboard: Enter opens on the checked choice, arrows move, Enter picks, Escape gives the focus back
			const focused = (locator: Locator) =>
				locator.evaluate((el) => el === document.activeElement);
			await button.focus();
			await page.keyboard.press("Enter");
			await until(() => focused(item("view-app-none")), "on 영상만");
			expect(await button.getAttribute("aria-expanded")).toBe("true");
			expect(await menu.getByRole("menuitemradio").count()).toBe(4);
			// 여백, 눈금자, 안내선 표시, 안내선 잠금, 붙기, 격자 표시
			expect(await menu.getByRole("menuitemcheckbox").count()).toBe(6);
			expect(await item("view-app-none").getAttribute("aria-checked")).toBe(
				"true",
			);
			expect(await item("view-grid").getAttribute("aria-checked")).toBe(
				"false",
			);
			expect(await item("view-guides-clear").getAttribute("title")).toBe(
				"놓은 안내선이 없습니다",
			);
			expect(await item("view-zone").getAttribute("aria-disabled")).toBe(
				"true",
			);
			expect(await item("view-zone").getAttribute("title")).toBe(
				"플랫폼 화면을 고르면 켤 수 있습니다",
			);
			expect(await item("view-app-tiktok").locator("kbd").textContent()).toBe(
				chord(";"),
			);
			expect(await item("view-grid").locator("kbd").textContent()).toBe(
				chord("'"),
			);
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
			await menu.waitFor({ state: "detached" });
			expect(await focused(button)).toBe(true);
			expect(await button.getAttribute("aria-label")).toBe("보기: TikTok");
			await page.keyboard.press("Enter");
			await until(() => focused(item("view-app-tiktok")), "on TikTok");
			await page.keyboard.press("End");
			await until(() => focused(item("view-grid-settings")), "End: the last");
			await page.keyboard.press("Escape");
			await menu.waitFor({ state: "detached" });
			expect(await focused(button)).toBe(true);

			// each app stands on the picture, and 여백 is safe-zones.json's
			await pick("view-zone");
			const screen = page.getByTestId("preview-app");
			for (const [app, name] of [
				["tiktok", "TikTok"],
				["instagram", "Reels"],
				["youtube", "Shorts"],
			] as const) {
				await pick(`view-app-${app}`);
				expect(await screen.getAttribute("data-app")).toBe(app);
				expect(await button.getAttribute("aria-label")).toBe(
					`보기: ${name}, 여백`,
				);
				expectSameBox(await box(screen), await box(e.canvas));
				await expectZone(page, app);
				expect(await takesNothing(page)).toEqual([]);
				if (app === "tiktok") await e.browser.shot("shorts-tiktok-zone.png");
			}
			// the pictures without 여백, as a person mostly looks at them
			await pick("view-zone");
			await pick("view-app-instagram");
			expect(await page.getByTestId("preview-zone").count()).toBe(0);
			await e.browser.shot("shorts-reels.png");
			await pick("view-app-youtube");
			await e.browser.shot("shorts-shorts.png");
			await button.click();
			await menu.waitFor();
			await e.browser.shot("menu-open.png");
			await page.keyboard.press("Escape");

			// the three grids, on the picture alone: each is the document's, one history entry each (#2595)
			await pick("view-app-none");
			expect(await e.revision()).toBe(before);
			expect(await page.getByTestId("preview-screen").count()).toBe(0);
			for (const kind of ["thirds", "center", "square"] as const) {
				await pick(`view-grid-${kind}`);
				await page
					.locator(`[data-testid="preview-grid"][data-grid="${kind}"]`)
					.waitFor();
				await expectGrid(page, kind);
				expect(await takesNothing(page)).toEqual([]);
				await e.browser.shot(`shorts-grid-${kind}.png`);
			}
			expect((await e.doc()).grid).toEqual({ kind: "square", size: 45 });
			await pick("view-grid-none");
			await page.getByTestId("preview-grid").waitFor({ state: "detached" });
			expect(await button.getAttribute("data-on")).toBeNull();
			expect((await e.doc()).grid).toBeUndefined();
			expect(await e.revision()).toBe(before + 4);
			await page.keyboard.press("ControlOrMeta+z");
			await page.getByTestId("preview-grid").waitFor();
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"under a 플랫폼 화면, 여백 and 격자 the picture is picked, moved, scaled, turned and its words edited as before",
	async () => {
		const e = await openEditor(
			"under",
			{ width: 540, height: 960 },
			{
				[SAVED]: JSON.stringify({
					app: "tiktok",
					zone: true,
				}),
			},
			{ grid: { kind: "square", size: 45 } },
		);
		const { page, daemon, id } = e;
		try {
			const overlay = page.getByTestId("canvas-overlay");
			const picture = await box(e.canvas);
			const at = (fx: number, fy: number) => ({
				x: picture.x + picture.width * fx,
				y: picture.y + picture.height * fy,
			});
			const clip = async () =>
				(await snapshot(daemon, id)).doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === "seg-clip-0")?.props as {
					x?: number;
					scale_x?: number;
					rotation?: number;
				};
			const drag = async (
				from: { x: number; y: number },
				dx: number,
				dy: number,
			) => {
				const revision = await e.revision();
				await page.mouse.move(from.x, from.y);
				await page.mouse.down();
				await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
				await page.mouse.up();
				await until(
					async () => (await e.revision()) > revision,
					"the drag is in the document",
				);
				await settledScreen(page, daemon, id);
			};

			// a point under the app's buttons, its 여백 and the grid: the press lands on the canvas
			const rail = at(0.92, 0.7);
			const above = await page.evaluate(({ x, y }) => {
				return Array.from(
					document.querySelectorAll('[data-testid="preview-app"] *'),
				).filter((el) => {
					const r = el.getBoundingClientRect();
					return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
				}).length;
			}, rail);
			expect(above).toBeGreaterThan(1);
			expect(await hit(page, rail.x, rail.y)).toBe("canvas-overlay");
			await drag(rail, -60, -40);
			expect(await overlay.getAttribute("data-selected")).toBe("seg-clip-0");
			expect((await clip()).x).toBeLessThan(0);

			// the selection box and its handles are drawn over the layers: they come after them in the page
			const overlayIsLater = await page.evaluate(() => {
				const layer = document.querySelector('[data-testid="preview-grid"]');
				const top = document.querySelector('[data-testid="canvas-overlay"]');
				return !!(
					layer &&
					top &&
					layer.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING
				);
			});
			expect(overlayIsLater).toBe(true);
			const corner = await box(page.getByTestId("canvas-handle-se"));
			const se = {
				x: corner.x + corner.width / 2,
				y: corner.y + corner.height / 2,
			};
			expect(await hit(page, se.x, se.y)).toBe("canvas-handle-se");
			await drag(se, -picture.width * 0.2, -picture.height * 0.2);
			expect((await clip()).scale_x).toBeLessThan(1);
			const knob = await box(page.getByTestId("canvas-rotate"));
			await drag(
				{ x: knob.x + knob.width / 2, y: knob.y + knob.height / 2 },
				60,
				20,
			);
			expect((await clip()).rotation).not.toBe(0);

			// the words: a second in, the caption stands near the foot, under the app's own text
			await page.keyboard.press("Escape");
			await page.keyboard.press("Shift+ArrowRight");
			await until(
				async () =>
					(await overlay.getAttribute("data-boxes"))?.includes("seg-caption"),
				"the caption is drawn",
			);
			const line = await box(page.locator("#preview-object-seg-caption"));
			await page.mouse.dblclick(
				line.x + line.width / 2,
				line.y + line.height / 2,
			);
			const words = page.getByTestId("canvas-text-edit");
			await words.waitFor();
			await words.fill("아래에서 고친 글자");
			const revision = await e.revision();
			await words.press("ControlOrMeta+Enter");
			await until(
				async () => (await e.revision()) > revision,
				"the words are in the document",
			);
			const text = (await snapshot(daemon, id)).doc.assets.find(
				(a) => a.id === "caption",
			)?.props.text;
			expect(text).toBe("아래에서 고친 글자");
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"⌘' and ⌘; turn the last picked 격자 and 플랫폼 화면 off and on by the physical key, not from a field or a modal window, and the device remembers what shows",
	async () => {
		const e = await openEditor("keys", { width: 540, height: 960 });
		const { page, button, item, menu, pick } = e;
		try {
			const grid = page.getByTestId("preview-grid");
			const screen = page.getByTestId("preview-app");
			const shown = async () => ({
				grid: (await grid.count())
					? await grid.getAttribute("data-grid")
					: null,
				app: (await screen.count())
					? await screen.getAttribute("data-app")
					: null,
			});
			type Shown = { grid: string | null; app: string | null };
			const press = async (keys: string, want: Shown) => {
				await page.keyboard.press(keys);
				await page.evaluate(
					() => new Promise((done) => requestAnimationFrame(done)),
				);
				expect(await shown(), keys).toEqual(want);
			};
			const none = { grid: null, app: null };
			// no grid in the document yet: the key puts 3등분 in, one edit; after that it hides and shows it, no edit
			const empty = await e.revision();
			await page.keyboard.press("Meta+Quote");
			await grid.waitFor();
			expect(await shown()).toEqual({ grid: "thirds", app: null });
			expect(await e.revision()).toBe(empty + 1);
			await press("Meta+Quote", none);
			await press("Control+Quote", { grid: "thirds", app: null });
			await press("Control+Semicolon", { grid: "thirds", app: "tiktok" });
			await press("Meta+Semicolon", { grid: "thirds", app: null });
			await press("Meta+Quote", none);
			await press("Meta+Shift+Quote", none);
			await press("Meta+Alt+Semicolon", none);
			await press("Quote", none);

			await pick("view-app-instagram");
			await pick("view-grid-center");
			const both = { grid: "center", app: "instagram" };
			await until(async () => (await shown()).grid === "center", "중앙선");
			expect(await shown()).toEqual(both);
			const before = await e.revision();
			expect(before).toBe(empty + 2);
			await press("Meta+Semicolon", { grid: "center", app: null });
			await press("Meta+Quote", none);
			// the key stands beside what it brings back
			await button.click();
			await menu.waitFor();
			expect(await item("view-app-instagram").locator("kbd").count()).toBe(1);
			expect(await item("view-app-tiktok").locator("kbd").count()).toBe(0);
			expect(await item("view-grid").locator("kbd").count()).toBe(1);
			await page.keyboard.press("Escape");

			// what shows is remembered over a reload, and so is what the keys bring back
			await page.reload();
			await until(async () => (await e.drawn()) > 0, "the first frame again");
			expect(await shown()).toEqual(none);
			await press("Meta+Semicolon", { grid: null, app: "instagram" });
			await press("Meta+Quote", both);
			await page.reload();
			await until(async () => (await e.drawn()) > 0, "the first frame again");
			expect(await shown()).toEqual(both);

			// a Korean layout names the key otherwise; the physical key is the same
			await page.evaluate(() =>
				document.body.dispatchEvent(
					new KeyboardEvent("keydown", {
						code: "Quote",
						key: "ㅇ",
						metaKey: true,
						bubbles: true,
						cancelable: true,
					}),
				),
			);
			await until(async () => (await shown()).grid === null, "off by the code");
			await press("Meta+Quote", both);

			const prompt = page
				.getByTestId("ai-dock")
				.getByRole("textbox", { name: "프롬프트" });
			await prompt.focus();
			await press("Meta+Quote", both);
			await press("Meta+Semicolon", both);
			await page.getByTestId("canvas-size").click();
			const settings = page.getByTestId("project-settings");
			await settings.waitFor();
			await settings.locator("input").first().focus();
			await press("Meta+Quote", both);
			await settings.getByRole("button").last().focus();
			await press("Meta+Semicolon", both);
			await page.keyboard.press("Escape");
			await settings.waitFor({ state: "hidden" });
			await press("Meta+Quote", { grid: null, app: "instagram" });
			await press("Meta+Quote", both);

			expect(await e.revision()).toBe(before);
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"the same canvas plays on; a 16:9 video stands in a 9:16 screen with the 격자 on the video; full screen shows the same and a card preview none",
	async () => {
		const e = await openEditor("wide", { width: 960, height: 540 });
		const { page, button, item, menu, pick } = e;
		try {
			const before = await e.revision();
			const playing = () =>
				page.getByTestId("play-toggle").getAttribute("data-playing");
			await e.canvas.evaluate((el) => {
				(el as HTMLElement).dataset.sameElement = "1";
			});
			const plain = await box(e.canvas);
			await page.getByTestId("play-toggle").click();
			await until(async () => (await playing()) === "1", "playing");
			const drawn = await e.drawn();
			await page.keyboard.press("Meta+Semicolon");
			await page.keyboard.press("Meta+Quote");
			await page.getByTestId("preview-screen").waitFor();
			// the 격자 is an edit of the document, and the sound and the picture go on over it
			await page.getByTestId("preview-grid").waitFor();
			await until(async () => (await e.drawn()) > drawn + 5, "frames go on");
			expect(await playing()).toBe("1");
			expect(await e.canvas.getAttribute("data-same-element")).toBe("1");
			await page.keyboard.press("Meta+Semicolon");
			await page.keyboard.press("Meta+Semicolon");
			expect(await playing()).toBe("1");
			expect(await e.canvas.getAttribute("data-same-element")).toBe("1");
			await page.getByTestId("play-toggle").click();

			// the 9:16 screen is the largest the area holds; the video is its width, in its middle
			const screen = page.getByTestId("preview-screen");
			const inScreen = async () => {
				const s = await box(screen);
				const c = await box(e.canvas);
				const a = await box(page.getByTestId("preview-area"));
				expect(Math.abs(s.width / s.height - 9 / 16)).toBeLessThan(0.005);
				expect(s.x).toBeGreaterThanOrEqual(a.x - 0.5);
				expect(s.y).toBeGreaterThanOrEqual(a.y - 0.5);
				expect(s.y + s.height).toBeLessThanOrEqual(a.y + a.height + 0.5);
				expect(Math.abs(c.width - s.width)).toBeLessThanOrEqual(1);
				expect(Math.abs(c.width / c.height - 16 / 9)).toBeLessThan(0.01);
				expect(
					Math.abs(c.y + c.height / 2 - (s.y + s.height / 2)),
				).toBeLessThanOrEqual(1);
				expectSameBox(await box(page.getByTestId("preview-app")), s);
				return c;
			};
			const small = await inScreen();
			expect(small.width).toBeLessThan(plain.width);
			await expectGrid(page, "thirds");
			// the pointer surface lies on the video, so a box fits the picture it marks
			await until(async () => {
				const overlay = await box(page.getByTestId("canvas-overlay"));
				return (
					Math.abs(overlay.width - small.width) <= 1 &&
					Math.abs(overlay.y - small.y) <= 1
				);
			}, "the pointer surface follows the canvas");

			await button.click();
			await menu.waitFor();
			expect(await item("view-zone").getAttribute("aria-disabled")).toBe(
				"true",
			);
			expect(await item("view-zone").getAttribute("title")).toBe(
				"여백은 9:16 영상에만 있습니다",
			);
			await page.keyboard.press("Escape");
			expect(await page.getByTestId("preview-zone").count()).toBe(0);
			await e.browser.shot("wide-tiktok-thirds.png");

			// full screen: the same layers, and the controls stay on top
			await page.getByTestId("preview-fullscreen").click();
			const area = page.getByTestId("preview-area");
			await until(
				async () => (await area.getAttribute("data-fullscreen")) === "1",
				"full screen",
			);
			await until(
				async () => (await box(e.canvas)).width > small.width + 20,
				"the picture grows",
			);
			await inScreen();
			await expectGrid(page, "thirds");
			await page.mouse.move(300, 300);
			await page.mouse.move(320, 320);
			const play = await box(page.getByTestId("fullscreen-play"));
			expect(
				await hit(page, play.x + play.width / 2, play.y + play.height / 2),
			).toBe("fullscreen-play");
			expect(await e.canvas.getAttribute("data-same-element")).toBe("1");
			await e.browser.shot("wide-fullscreen.png");
			await page.keyboard.press("Meta+Quote");
			await page.getByTestId("preview-grid").waitFor({ state: "detached" });
			await page.keyboard.press("Meta+Quote");
			await page.getByTestId("preview-grid").waitFor();
			await page.getByTestId("fullscreen-exit").click();
			await until(
				async () => (await area.getAttribute("data-fullscreen")) === "0",
				"out of full screen",
			);

			// a 카드 미리보기 shows the card alone, and the keys leave the hidden choice as it is
			await page.getByTestId("rail-text").click();
			await page.getByTestId("category-text-effects").click();
			await page.getByTestId("text-effect-effect.blue-glow").click();
			await page.getByTestId("card-preview-head").waitFor();
			expect(await page.getByTestId("preview-screen").count()).toBe(0);
			expect(await page.getByTestId("preview-grid").count()).toBe(0);
			expect(await button.count()).toBe(0);
			expect(await area.getAttribute("data-app-screen")).toBeNull();
			const kept = () => page.evaluate((k) => localStorage.getItem(k), SAVED);
			const was = await kept();
			await page.keyboard.press("Meta+Quote");
			await page.keyboard.press("Meta+Semicolon");
			expect(await kept()).toBe(was);
			await page.getByTestId("card-preview-close").click();
			await page.getByTestId("preview-screen").waitFor();
			await page.getByTestId("preview-grid").waitFor();

			await pick("view-app-none");
			await until(
				async () => Math.abs((await box(e.canvas)).width - plain.width) <= 1,
				"the picture takes the area again",
			);
			expect(await e.canvas.getAttribute("data-same-element")).toBe("1");
			expect(await e.revision()).toBe(before + 1);
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"in a 300px preview column the title, the size line and 보기 stand side by side, none cut",
	async () => {
		const e = await openEditor(
			"narrow",
			{ width: 2160, height: 3840, fps: { num: 60000, den: 1001 } },
			{ "fishcut.tall-preview-width": "300" },
		);
		const { page, button, pick } = e;
		try {
			const head = page.locator(".preview-head");
			expect((await box(head)).width).toBeLessThanOrEqual(300);
			const size = page.getByTestId("canvas-size");
			expect(await size.textContent()).toBe("2160 × 3840 / 59.94fps");
			await pick("view-grid-thirds");
			const parts = [page.locator(".preview-title"), size, button];
			let right = (await box(head)).x;
			for (const part of parts) {
				const b = await box(part);
				expect(b.x).toBeGreaterThanOrEqual(right);
				right = b.x + b.width;
				expect(
					await part.evaluate((el) => el.scrollWidth - el.clientWidth),
				).toBeLessThanOrEqual(0);
			}
			expect(right).toBeLessThanOrEqual(
				(await box(head)).x + (await box(head)).width,
			);
			await head.screenshot({ path: join(out, "head-300.png") });
			await e.browser.shot("narrow-editor.png");
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"a phone's page has no 보기: neither what a device kept for the editor nor the document's 안내선 and 격자 are drawn there",
	async () => {
		const project = writeProject(
			"phone",
			{ width: 540, height: 960 },
			{
				guides: [{ id: "g", axis: "x", at: 100 }],
				grid: { kind: "square", size: 45 },
			},
		);
		const daemon = await startDaemon({
			attach: false,
			cmd: "bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}",
			env: {
				HOME: tmp,
				PI_CODING_AGENT_DIR: join(tmp, "pi"),
				PI_OFFLINE: "1",
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_FFMPEG_CACHE: ffmpegCache(),
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "phone-web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_PUBLIC_URL: "",
			},
		});
		const browser = await openBrowser({ outDir: out });
		try {
			const opened = (await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ path: project.folder }),
			})) as { project: { id: string } };
			const { url } = (await daemon.socketJson("/api/phone-pairing", {
				method: "POST",
			})) as { url: string };
			const context = await browser.browser.newContext({
				locale: "ko-KR",
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			});
			await context.addInitScript(
				([key, value]) => localStorage.setItem(key as string, value as string),
				[SAVED, JSON.stringify({ app: "tiktok", zone: true })],
			);
			const phone = await context.newPage();
			await phone.goto(url);
			await phone.getByLabel("휴대폰 이름").fill("시험 휴대폰");
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await phone
				.locator(`button[data-project-id="${opened.project.id}"]`)
				.click();
			const canvas = phone.getByTestId("preview-canvas");
			await until(
				async () => Number(await canvas.getAttribute("data-drawn")) > 0,
				"the first frame on the phone",
			);
			const absent = async () => {
				for (const id of [
					"preview-view",
					"preview-screen",
					"preview-grid",
					"preview-guides",
					"guide",
					"ruler-x",
				])
					expect(await phone.getByTestId(id).count(), id).toBe(0);
				expect(
					await phone
						.getByTestId("preview-area")
						.getAttribute("data-app-screen"),
				).toBeNull();
			};
			await absent();
			await phone.keyboard.press("Meta+Quote");
			await phone.keyboard.press("Meta+Semicolon");
			await absent();
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);
