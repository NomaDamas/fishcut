// 전체 화면 미리보기 (#1639): one run against a real daemon and headless Chromium, with a video that has sound on the
// timeline. The preview area goes full screen by the playbar's button and by Shift+Ctrl+F / Shift+Cmd+F; the picture fits
// the screen at its own ratio (9:16 and 16:9), still there after the transition time, on the screenshot's pixels and
// when the screen changes size, with the same canvas element and the same compositor; the controls hide
// after the idle time and come back on a pointer move; playback runs on across going in and out; the edit keys wait
// while it is full screen; Esc goes out without clearing the selection. fullscreen.e2e.test.ts maps steps to tests.
// The desktop window (Electron) is not part of this run: it puts a real window into a full-screen Space on the person's
// display, so apps/web/README.md ("전체 화면 미리보기") says how it was checked by hand.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { FULLSCREEN_IDLE_MS } from "../src/features/playback/model/fullscreen.ts";
import {
	cli,
	createProject,
	importAndInsert,
	seg,
	settledScreen,
	snapshot,
} from "./edit-helpers.ts";

export interface FullscreenScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const VIEWPORT = { width: 1600, height: 1000 };
/** One frame of the clip (30 fps), µs; the time bar and the arrow keys step by it. */
const FRAME_US = 1_000_000 / 30;

interface FsRead {
	/** The test id of the page's full-screen element, or null. */
	element: string | null;
	flag: string | undefined;
	controls: string | null;
	focus: string | null;
	iw: number;
	ih: number;
	rect: { x: number; y: number; width: number; height: number };
	/** The canvas on screen is the very element the page marked before going full screen. */
	sameCanvas: boolean;
	cursor: string;
}

const readFs = (page: Page): Promise<FsRead> =>
	page.evaluate(() => {
		const area = document.querySelector<HTMLElement>(
			'[data-testid="preview-area"]',
		);
		const canvas = document.querySelector<HTMLCanvasElement>(
			'[data-testid="preview-canvas"]',
		);
		if (!area || !canvas) throw new Error("no preview area or canvas");
		const r = canvas.getBoundingClientRect();
		const active = document.activeElement as HTMLElement | null;
		return {
			element: document.fullscreenElement?.getAttribute("data-testid") ?? null,
			flag: area.dataset.fullscreen,
			controls: area.dataset.controls ?? null,
			focus: active?.dataset.testid ?? active?.tagName ?? null,
			iw: window.innerWidth,
			ih: window.innerHeight,
			rect: { x: r.x, y: r.y, width: r.width, height: r.height },
			sameCanvas:
				(window as unknown as { __fsCanvas?: Element }).__fsCanvas === canvas,
			cursor: getComputedStyle(area).cursor,
		};
	});

/** What the person sees, not what the layout says: the box of the lit (not black) pixels of a screenshot, in CSS px.
 * The PNG is decoded in the page (no image library in this harness). Read it with the controls hidden: they are lit too. */
const litBox = async (
	page: Page,
): Promise<{ x: number; y: number; width: number; height: number }> => {
	const png = await page.screenshot();
	return page.evaluate(async (base64) => {
		const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
		const bitmap = await createImageBitmap(new Blob([bytes]));
		const surface = document.createElement("canvas");
		surface.width = bitmap.width;
		surface.height = bitmap.height;
		const g = surface.getContext("2d", { willReadFrequently: true });
		if (!g) throw new Error("no 2d surface to read the screenshot");
		g.drawImage(bitmap, 0, 0);
		const px = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
		let x0 = bitmap.width;
		let y0 = bitmap.height;
		let x1 = -1;
		let y1 = -1;
		for (let y = 0; y < bitmap.height; y++)
			for (let x = 0; x < bitmap.width; x++) {
				const i = (y * bitmap.width + x) * 4;
				if ((px[i] ?? 0) + (px[i + 1] ?? 0) + (px[i + 2] ?? 0) > 60) {
					if (x < x0) x0 = x;
					if (x > x1) x1 = x;
					if (y < y0) y0 = y;
					if (y > y1) y1 = y;
				}
			}
		const scale = bitmap.width / window.innerWidth;
		return {
			x: x0 / scale,
			y: y0 / scale,
			width: (x1 - x0 + 1) / scale,
			height: (y1 - y0 + 1) / scale,
		};
	}, png.toString("base64"));
};

const canvasData = (page: Page) =>
	page.getByTestId("preview-canvas").evaluate((el) => ({
		timeUs: Number((el as HTMLCanvasElement).dataset.timeUs ?? -1),
		drawn: Number((el as HTMLCanvasElement).dataset.drawn ?? 0),
		scheduled: Number((el as HTMLCanvasElement).dataset.audioScheduled ?? 0),
	}));

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

export async function runFullscreenScenario(
	o: FullscreenScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	// 6 s of a 9:16 test picture with a tone, long enough to play through the steps; it fills the 9:16 canvas, so the screen shows where the picture ends
	const clip = ffmpeg(join(o.workDir, "clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"testsrc2=s=360x640:r=30:d=6",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:duration=6",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-pix_fmt",
		"yuv420p",
		"-shortest",
	]);
	let id = "";
	let projectDir = "";
	let segmentId = "";
	let canvas = { width: 0, height: 0 };
	let durationUs = 0;

	const fsOn = async (page: Page, what: string) =>
		until(async () => {
			const s = await readFs(page);
			return s.element === "preview-area" && s.flag === "1" ? s : undefined;
		}, `${what}: the preview area to be the full-screen element`);
	const fsOff = async (page: Page, what: string) =>
		until(async () => {
			const s = await readFs(page);
			return s.element === null && s.flag === "0" ? s : undefined;
		}, `${what}: the page to leave full screen`);
	/** The picture fits the screen: its own ratio, centred, touching the screen's edges on one axis and no more. */
	const assertFit = (s: FsRead, name: string) => {
		const ratio = canvas.width / canvas.height;
		assert.ok(
			Math.abs(s.rect.width / s.rect.height - ratio) < 0.01,
			`${name}: the picture keeps its ratio ${ratio.toFixed(4)}, got ${(s.rect.width / s.rect.height).toFixed(4)}`,
		);
		assert.ok(
			s.rect.width <= s.iw + 0.5 && s.rect.height <= s.ih + 0.5,
			`${name}: the picture fits inside the screen`,
		);
		assert.ok(
			Math.abs(s.rect.x + s.rect.width / 2 - s.iw / 2) < 1.5 &&
				Math.abs(s.rect.y + s.rect.height / 2 - s.ih / 2) < 1.5,
			`${name}: the picture is centred (black bars equal on both sides)`,
		);
		const touches =
			Math.abs(s.rect.width - s.iw) < 1.5 ||
			Math.abs(s.rect.height - s.ih) < 1.5;
		assert.ok(touches, `${name}: the picture is as large as the screen allows`);
	};
	const pickedSegment = (page: Page) =>
		page.getByTestId("inspector").getAttribute("data-segment-id");

	return runScenario({
		name: "fullscreen",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: VIEWPORT,
		steps: [
			{
				id: "setup",
				async run(ctx: StepContext) {
					const made = await createProject(ctx, "");
					id = made.id;
					projectDir = made.path;
					await importAndInsert(ctx.page, [clip]);
					await settledScreen(ctx.page, ctx.daemon, id);
					const s = await snapshot(ctx.daemon, id);
					canvas = s.doc.canvas;
					const first = s.doc.tracks.flatMap((t) => t.segments)[0];
					assert.ok(first, "the clip is on the timeline");
					segmentId = first.id;
					durationUs = first.duration_us;
					await seg(ctx.page, segmentId).click({ position: { x: 12, y: 10 } });
					await until(
						async () => (await pickedSegment(ctx.page)) === segmentId,
						"the inspector to show the clip",
					);
					await until(
						async () =>
							Number(
								await ctx.page
									.getByTestId("preview-canvas")
									.getAttribute("data-drawn"),
							) > 0,
						"the preview to draw a frame",
					);
					// the page marks its canvas: after going in and out it must still be this element
					await ctx.page.getByTestId("preview-canvas").evaluate((el) => {
						(window as unknown as { __fsCanvas?: Element }).__fsCanvas = el;
					});
					const at = await readFs(ctx.page);
					assert.equal(at.element, null, "not full screen to begin with");
					assert.equal(at.flag, "0");
					assert.equal(await ctx.page.getByTestId("fullscreen-bar").count(), 0);
					return `project ${id} (${projectDir}): clip ${segmentId} ${(durationUs / 1e6).toFixed(2)} s on a ${canvas.width}x${canvas.height} canvas`;
				},
			},
			{
				id: "button-enters",
				async run(ctx) {
					const p = ctx.page;
					const button = p.getByTestId("preview-fullscreen");
					await until(
						() => button.isEnabled(),
						"the 전체 화면 button to be on",
					);
					assert.match(
						(await button.getAttribute("title")) ?? "",
						/⇧⌘F|Ctrl\+Shift\+F/,
						"the tip names the key",
					);
					await button.click();
					const s = await fsOn(p, "the button");
					assertFit(s, "9:16 picture");
					assert.ok(
						s.sameCanvas,
						"the canvas is the same element, not re-created",
					);
					assert.equal(s.focus, "preview-area", "the focus is on the preview");
					assert.equal(
						await p.getByTestId("canvas-overlay").count(),
						0,
						"the pointer surface (pick, move, nudge) is gone",
					);
					const bar = p.getByTestId("fullscreen-bar");
					await bar.waitFor();
					assert.equal(await bar.getAttribute("data-shown"), "1");
					for (const t of [
						"fullscreen-play",
						"fullscreen-seek",
						"fullscreen-time",
						"fullscreen-exit",
					])
						assert.ok(await p.getByTestId(t).isVisible(), `${t} shows`);
					const time =
						(await p.getByTestId("fullscreen-time").textContent()) ?? "";
					assert.match(
						time,
						/^00:00:00:00 \/ 00:00:06:00$/,
						"the time is the playbar's",
					);
					// what the person sees: the whole screen, the picture inside it
					await p.screenshot({
						path: join(o.outDir, "fullscreen-preview.png"),
					});
					return `full screen by the button: canvas ${s.rect.width.toFixed(0)}x${s.rect.height.toFixed(0)} at (${s.rect.x.toFixed(0)}, ${s.rect.y.toFixed(0)}) on ${s.iw}x${s.ih}, same canvas, bar shows, overlay gone`;
				},
			},
			{
				id: "settled-fit",
				async run(ctx) {
					const p = ctx.page;
					const same = (a: FsRead["rect"], b: FsRead["rect"]) =>
						(["x", "y", "width", "height"] as const).every(
							(k) => Math.abs(a[k] - b[k]) <= 0.5,
						);
					const first = await readFs(p);
					// longer than a window's own full-screen transition (about 0.6 s on macOS): nothing is cached from the moment it went in
					await Bun.sleep(1600);
					const later = await readFs(p);
					assertFit(later, "9:16 picture 1.6 s after going in");
					assert.ok(
						same(first.rect, later.rect),
						"the picture did not move or resize after going in",
					);
					// what the person sees, with the controls out of the way: the lit pixels fill the screen's height
					await p.mouse.move(40, 40);
					const bar = p.getByTestId("fullscreen-bar");
					await until(
						async () => (await bar.getAttribute("data-shown")) === "0",
						"the controls to hide",
						FULLSCREEN_IDLE_MS + 4000,
					);
					await until(async () => !(await bar.isVisible()), "the bar to fade");
					const lit = await litBox(p);
					assert.ok(
						Math.abs(lit.height - later.ih) <= 2 &&
							Math.abs(lit.width - later.rect.width) <= 2 &&
							Math.abs(lit.x - later.rect.x) <= 2,
						`the picture on screen (${lit.width.toFixed(0)}x${lit.height.toFixed(0)} at ${lit.x.toFixed(0)}) fills the screen's height ${later.ih} at the canvas width ${later.rect.width.toFixed(0)}`,
					);
					// the screen changes size while in (a window resized, another display): the picture follows. setViewportSize cannot
					// resize a full-screen window, so the size goes through the device metrics the page lays out in
					const cdp = await p.context().newCDPSession(p);
					const sizeTo = (width: number, height: number) =>
						cdp.send("Emulation.setDeviceMetricsOverride", {
							width,
							height,
							deviceScaleFactor: 1,
							mobile: false,
						});
					await sizeTo(1000, 900);
					const small = await until(async () => {
						const s = await readFs(p);
						return s.element === "preview-area" && s.iw === 1000 && s.ih === 900
							? s
							: undefined;
					}, "the page to be 1000x900 in full screen");
					assertFit(small, "9:16 picture on 1000x900");
					assert.ok(
						Math.abs(small.rect.height - 900) <= 1.5,
						`on 1000x900 the picture is ${small.rect.height.toFixed(0)} px high`,
					);
					await sizeTo(VIEWPORT.width, VIEWPORT.height);
					const back = await until(async () => {
						const s = await readFs(p);
						return s.element === "preview-area" && s.iw === VIEWPORT.width
							? s
							: undefined;
					}, "the page to be back at its size in full screen");
					assertFit(back, "9:16 picture back on the first size");
					assert.ok(
						same(first.rect, back.rect),
						"back at the first size the picture is where it was",
					);
					await cdp.detach();
					return `picture ${later.rect.width.toFixed(0)}x${later.rect.height.toFixed(0)} unchanged 1.6 s after going in; the lit pixels (${lit.width.toFixed(0)}x${lit.height.toFixed(0)}) fill the ${later.ih} px height; the screen resized to 1000x900 -> ${small.rect.width.toFixed(0)}x${small.rect.height.toFixed(0)} and back`;
				},
			},
			{
				id: "playback-continues",
				async run(ctx) {
					const p = ctx.page;
					const before = await canvasData(p);
					await p.keyboard.press("Space");
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "1",
						"Space to play in full screen",
					);
					const grown = await until(async () => {
						const d = await canvasData(p);
						return d.timeUs > before.timeUs + 400_000 &&
							d.drawn > before.drawn + 5
							? d
							: undefined;
					}, "the same canvas to draw on while playing");
					const sound = await until(async () => {
						const d = await canvasData(p);
						return d.scheduled > 0 ? d : undefined;
					}, "the sound to be scheduled while playing in full screen");
					// out by the exit button while playing: the play goes on, in the editor again
					const t0 = (await canvasData(p)).timeUs;
					await p.getByTestId("fullscreen-exit").click();
					const out = await fsOff(p, "the exit button");
					assert.ok(out.sameCanvas, "the same canvas after going out");
					assert.equal(
						await p.getByTestId("play-toggle").getAttribute("data-playing"),
						"1",
						"still playing in the editor",
					);
					const t1 = await until(async () => {
						const d = await canvasData(p);
						return d.timeUs > t0 + 150_000 ? d : undefined;
					}, "the playhead to run on after leaving");
					// and in again by the key while it plays
					await p.keyboard.press("Control+Shift+F");
					const inAgain = await fsOn(p, "Ctrl+Shift+F");
					assert.ok(inAgain.sameCanvas, "the same canvas after going in again");
					const t2 = await until(async () => {
						const d = await canvasData(p);
						return d.timeUs > t1.timeUs + 150_000 ? d : undefined;
					}, "the playhead to run on after going in again");
					assert.equal(
						await p.getByTestId("fullscreen-play").getAttribute("data-playing"),
						"1",
					);
					return `Space plays in full screen (time ${before.timeUs} -> ${grown.timeUs}, ${grown.drawn - before.drawn} frames drawn, sound scheduled ${sound.scheduled}); out and in again with it playing: ${t0} -> ${t1.timeUs} -> ${t2.timeUs}, one canvas element throughout`;
				},
			},
			{
				id: "controls-hide-and-show",
				async run(ctx) {
					const p = ctx.page;
					const bar = p.getByTestId("fullscreen-bar");
					// pause so the picture is still; the controls hide after the idle time on their own
					await p.keyboard.press("Space");
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "0",
						"Space to pause",
					);
					await p.mouse.move(40, 40);
					await until(
						async () => (await bar.getAttribute("data-shown")) === "0",
						"the controls to hide",
						FULLSCREEN_IDLE_MS + 4000,
					);
					const hidden = await readFs(p);
					assert.equal(hidden.controls, "hidden");
					assert.equal(hidden.cursor, "none", "the pointer hides with them");
					// out of sight once the fade is done (visibility:hidden also takes it out of the tab order)
					await until(
						async () => !(await bar.isVisible()),
						"the bar to be out of sight",
					);
					assert.ok(
						!(await p.getByTestId("fullscreen-play").isVisible()),
						"its buttons are out of sight too",
					);
					// a pointer move brings them back
					await p.mouse.move(300, 300, { steps: 4 });
					await until(
						async () => (await bar.getAttribute("data-shown")) === "1",
						"the controls to come back on a pointer move",
					);
					assert.ok(await bar.isVisible());
					assert.notEqual((await readFs(p)).cursor, "none");
					// a pointer resting on them keeps them
					const box = await bar.boundingBox();
					assert.ok(box, "the bar has a box");
					await p.mouse.move(box.x + box.width / 2, box.y + box.height - 20, {
						steps: 3,
					});
					await Bun.sleep(FULLSCREEN_IDLE_MS + 700);
					assert.equal(
						await bar.getAttribute("data-shown"),
						"1",
						"a pointer on the bar keeps it",
					);
					// and once it leaves, the idle time starts again
					await p.mouse.move(40, 40, { steps: 3 });
					await until(
						async () => (await bar.getAttribute("data-shown")) === "0",
						"the controls to hide after the pointer left",
						FULLSCREEN_IDLE_MS + 4000,
					);
					// a key press brings them back too
					await p.keyboard.press("Shift");
					await until(
						async () => (await bar.getAttribute("data-shown")) === "1",
						"the controls to come back on a key",
					);
					return `controls hide after ${FULLSCREEN_IDLE_MS} ms (bar hidden, cursor none), return on a pointer move and a key, stay while the pointer is on them`;
				},
			},
			{
				id: "time-bar-and-keys",
				async run(ctx) {
					const p = ctx.page;
					const seek = p.getByTestId("fullscreen-seek");
					const docBefore = await snapshot(ctx.daemon, id);
					const at = async () =>
						Number(
							await p
								.getByTestId("fullscreen-time")
								.getAttribute("data-time-us"),
						);
					const box = await seek.boundingBox();
					assert.ok(box, "the time bar has a box");
					await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
					const half = await until(async () => {
						const t = await at();
						return Math.abs(t - durationUs / 2) < durationUs * 0.05
							? t
							: undefined;
					}, "a click in the middle of the time bar to seek to the middle");
					// the bar's own arrow key is one frame
					await seek.press("ArrowRight");
					const next = await until(async () => {
						const t = await at();
						return t > half ? t : undefined;
					}, "ArrowRight on the time bar to step");
					assert.ok(
						Math.abs(next - half - FRAME_US) < 700,
						`one frame on the bar's arrow key: ${next - half} us`,
					);
					// the page's own keys: Space and the arrows work with the clip still selected (no nudge)
					await p.mouse.click(6, 6);
					assert.equal((await readFs(p)).focus, "preview-area");
					const before = await at();
					await p.keyboard.press("ArrowRight");
					const stepped = await until(async () => {
						const t = await at();
						return t > before ? t : undefined;
					}, "ArrowRight in full screen to step a frame");
					assert.ok(
						Math.abs(stepped - before - FRAME_US) < 700,
						`one frame on the arrow key: ${stepped - before} us`,
					);
					await p.keyboard.press("ArrowLeft");
					await until(
						async () => (await at()) === before,
						"ArrowLeft to step back",
					);
					const after = await snapshot(ctx.daemon, id);
					assert.equal(
						after.hash,
						docBefore.hash,
						"seeking and stepping leave the document alone",
					);
					assert.equal(
						after.project.undo.length,
						docBefore.project.undo.length,
					);
					// the play button works by the pointer
					await p.getByTestId("fullscreen-play").click();
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "1",
						"the play button to play",
					);
					await p.getByTestId("fullscreen-play").click();
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "0",
						"the play button to pause",
					);
					// Space on a button that has the focus is the page's key, once: the button does not press itself as well
					await p.getByTestId("fullscreen-play").focus();
					await p.keyboard.press("Space");
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "1",
						"Space on the focused play button to play",
					);
					await Bun.sleep(300);
					assert.equal(
						await p.getByTestId("fullscreen-play").getAttribute("data-playing"),
						"1",
						"one press of Space is one toggle",
					);
					await p.keyboard.press("Space");
					await until(
						async () =>
							(await p
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "0",
						"Space to pause again",
					);
					return `time bar click -> ${half} us (middle of ${durationUs}), bar ArrowRight +${Math.round(next - half)} us, page ArrowRight/ArrowLeft one frame with the clip selected, play button and Space on it toggle once`;
				},
			},
			{
				id: "edit-keys-wait",
				async run(ctx) {
					const p = ctx.page;
					assert.equal((await readFs(p)).element, "preview-area");
					assert.equal(
						await pickedSegment(p),
						segmentId,
						"the clip is selected",
					);
					const before = await snapshot(ctx.daemon, id);
					// every edit key the editor has: none of them reaches the document in full screen
					for (const key of [
						"s",
						"q",
						"w",
						"Delete",
						"Backspace",
						"Meta+z",
						"Control+z",
						"Meta+b",
						"Control+b",
						"v",
					])
						await p.keyboard.press(key);
					await Bun.sleep(400);
					const after = await snapshot(ctx.daemon, id);
					assert.equal(after.hash, before.hash, "the document is unchanged");
					assert.equal(after.project.revision, before.project.revision);
					assert.equal(
						await pickedSegment(p),
						segmentId,
						"the selection is unchanged",
					);
					return `s, q, w, Delete, Backspace, undo, split and V pressed in full screen: document hash ${before.hash.slice(0, 12)} and revision ${before.project.revision} unchanged`;
				},
			},
			{
				id: "esc-and-keys-exit",
				async run(ctx) {
					const p = ctx.page;
					await p.keyboard.press("Escape");
					const out = await fsOff(p, "Esc");
					assert.equal(
						out.focus,
						"preview-fullscreen",
						"the focus goes back to the button that was used",
					);
					assert.equal(
						await pickedSegment(p),
						segmentId,
						"Esc left full screen and did not clear the selection",
					);
					assert.ok(out.sameCanvas);
					// the key goes in with either modifier and out again with the other
					await p.keyboard.press("Meta+Shift+F");
					await fsOn(p, "Shift+Cmd+F");
					await p.keyboard.press("Control+Shift+F");
					await fsOff(p, "Shift+Ctrl+F");
					await p.keyboard.press("Meta+Shift+F");
					await fsOn(p, "Shift+Cmd+F again");
					await p.keyboard.press("Meta+Shift+F");
					await fsOff(p, "Shift+Cmd+F out");
					// the system's own window full screen (Ctrl+Cmd+F) and a plain F are not this key
					await p.keyboard.press("Control+Meta+F");
					await p.keyboard.press("f");
					await Bun.sleep(300);
					assert.equal((await readFs(p)).element, null, "no other key goes in");
					// the settings screen opens outside the preview area, so full screen ends before it
					await p.getByTestId("preview-fullscreen").click();
					await fsOn(p, "the button before the settings");
					await p.keyboard.press("Control+,");
					await fsOff(p, "Ctrl+, (settings)");
					const dialog = p.getByTestId("settings-view");
					await dialog.waitFor();
					await p.getByTestId("settings-back").click();
					await dialog.waitFor({ state: "hidden" });
					return "Esc leaves full screen with the selection kept and the focus back on the button; Shift+Cmd+F and Shift+Ctrl+F go in and out; Ctrl+Cmd+F and F do not; opening the settings ends it";
				},
			},
			{
				id: "landscape-fit",
				async run(ctx) {
					const p = ctx.page;
					const set = await cli(ctx.daemon, [
						"--project",
						projectDir,
						"apply",
						JSON.stringify({
							type: "canvas.set",
							params: { width: 1920, height: 1080 },
						}),
						"--json",
					]);
					assert.equal(set.code, 0, `${set.stdout} ${set.stderr}`);
					await settledScreen(p, ctx.daemon, id);
					canvas = (await snapshot(ctx.daemon, id)).doc.canvas;
					assert.equal(canvas.width, 1920);
					await p.getByTestId("preview-fullscreen").click();
					const s = await fsOn(p, "the button on a 16:9 canvas");
					assertFit(s, "16:9 picture");
					assert.ok(
						Math.abs(s.rect.width - s.iw) < 1.5 && s.rect.y > 20,
						`16:9 on ${s.iw}x${s.ih}: full width, black bars above and below (${s.rect.y.toFixed(0)} px)`,
					);
					await p.screenshot({
						path: join(o.outDir, "fullscreen-preview-16x9.png"),
					});
					await p.getByTestId("fullscreen-exit").click();
					await fsOff(p, "the exit button");
					return `16:9 picture on ${s.iw}x${s.ih}: ${s.rect.width.toFixed(0)}x${s.rect.height.toFixed(0)} with bars of ${s.rect.y.toFixed(0)} px above and below`;
				},
			},
			{
				id: "mobile-workspace-viewport",
				async run({ page }) {
					await page.addInitScript(() => {
						Object.defineProperty(document, "fullscreenEnabled", {
							value: true,
						});
						Object.defineProperty(Element.prototype, "requestFullscreen", {
							value: async () => {
								throw new TypeError("Unsupported canvas");
							},
						});
					});
					await page.setViewportSize({ width: 390, height: 844 });
					await page.reload();
					const button = page.getByTestId("preview-fullscreen");
					await button.click();
					const area = page.getByRole("dialog", { name: "전체 화면 미리보기" });
					await area.waitFor();
					assertFit(await readFs(page), "viewport landscape picture on phone");
					assert.equal(
						await area.evaluate((el) => el === document.activeElement),
						true,
					);
					await page.keyboard.press("ArrowRight");
					const time = page.getByTestId("fullscreen-time");
					await until(
						async () => Number(await time.getAttribute("data-time-us")) > 0,
						"viewport key steps",
					);
					await page.keyboard.press("Space");
					await until(
						async () =>
							(await page
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "1",
						"viewport Space plays",
					);
					await page.keyboard.press("Space");
					await until(
						async () =>
							(await page
								.getByTestId("fullscreen-play")
								.getAttribute("data-playing")) === "0",
						"viewport Space pauses",
					);
					const slider = page.getByTestId("fullscreen-seek");
					await slider.focus();
					const before = Number(await slider.inputValue());
					await slider.press("ArrowRight");
					assert.equal(Number(await slider.inputValue()), before + 1);
					await slider.press("Control+Shift+F");
					await area.waitFor({ state: "hidden" });
					assert.equal(
						await button.evaluate((el) => el === document.activeElement),
						true,
					);
					await button.click();
					await page.keyboard.press("Escape");
					await area.waitFor({ state: "hidden" });
					return "mobile workspace uses the viewport after native refusal, preserves playback shortcuts, range keys, exit and focus";
				},
			},
		],
	});
}
