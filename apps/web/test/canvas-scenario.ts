// The preview and layer-order scenario (#997): a real daemon serves the built app and a real headless Chromium
// starts an empty project the way a person does (글자, then a picture from the file picker into the media bin and
// its + button, so the picture covers the text), then works on the preview with the mouse only: a click picks the top drawn segment, dragging
// it moves it, a corner handle scales it (keeping the ratio; Shift frees each axis), the handle above the box rotates it, Escape
// drops a drag, the conversion holds when the canvas changes size, and a keyframed field gets a keyframe. Then the
// track heads: their up and down buttons change the order (the preview then picks the text), and a locked layer is passed through. Every drag must add exactly one history entry and one undo
// must bring back the document hash from before it; judgements read the daemon's document. Last, a letterbox
// project's 글자 button must not put the text on one of the frame's tracks. canvas.e2e.test.ts maps the steps to
// feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	addTextButton,
	createProject,
	importAndInsert,
	keepWideArrangement,
	layerButton,
	type Snapshot,
	seekToFrame,
	segmentOf,
	settledScreen,
	short,
	snapshot,
	untilBoxesCurrent,
	untilDaemon,
	untilPreviewShows,
} from "./edit-helpers.ts";

export interface CanvasScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const FPS = { num: 30, den: 1 };

function still(dir: string): string {
	mkdirSync(dir, { recursive: true });
	const out = join(dir, "picked-still.png");
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=0x3366cc:s=480x320",
		"-frames:v",
		"1",
		out,
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
	return out;
}

interface CssBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

async function boxOf(page: Page, testId: string): Promise<CssBox> {
	const box = await page.getByTestId(testId).boundingBox();
	if (!box) throw new Error(`${testId} has no box`);
	return box;
}

/** Press at `from`, `steps` real mouse moves to `to`, release (with keys held if asked). */
async function drag(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
	options: { steps?: number; shift?: boolean; free?: boolean } = {},
): Promise<void> {
	await page.mouse.move(from.x, from.y);
	if (options.shift) await page.keyboard.down("Shift");
	// Cmd: where the pointer goes, not onto the picture's middle or a line near it (#2595)
	if (options.free) await page.keyboard.down("Meta");
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: options.steps ?? 16 });
	await page.mouse.up();
	if (options.shift) await page.keyboard.up("Shift");
	if (options.free) await page.keyboard.up("Meta");
}

const centre = (b: CssBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const visualOrder = (doc: VideoDocument) =>
	doc.tracks
		.filter((t) => t.type === "visual")
		.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0))
		.map((t) => t.id);
const num = (v: unknown, fallback: number) =>
	typeof v === "number" ? v : fallback;

export async function runCanvasScenario(
	o: CanvasScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const picture = still(join(o.workDir, "picked"));
	let id = "";
	let textSeg = "";
	let textTrack = "";
	let imageSeg = "";
	let imageTrack = "";

	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const selectedOnCanvas = (ctx: StepContext) =>
		ctx.page.getByTestId("canvas-overlay").getAttribute("data-selected");
	/** Clicks the preview at a fraction of the canvas and waits for the overlay to show `expect` selected. */
	const clickCanvas = async (
		ctx: StepContext,
		fx: number,
		fy: number,
		expect: string,
	) => {
		// the click picks from the last drawn frame: wait until it shows the segment (#1192)
		if (expect) await untilPreviewShows(ctx.page, expect);
		const c = await boxOf(ctx.page, "preview-canvas");
		await ctx.page.mouse.click(c.x + c.width * fx, c.y + c.height * fy);
		await until(
			async () => (await selectedOnCanvas(ctx)) === expect,
			`the preview to select ${expect || "nothing"}`,
		);
	};
	/** One drag = exactly one entry with `label`; one undo brings back the hash from before it. */
	const oneEntryAndUndo = async (
		ctx: StepContext,
		before: Snapshot,
		after: Snapshot,
		label: string,
	) => {
		assert.equal(after.project.undo.length, before.project.undo.length + 1);
		assert.equal(after.project.undo.at(-1)?.label, label);
		await settledScreen(ctx.page, ctx.daemon, id);
		await ctx.page.getByTestId("undo").click();
		const undone = await wait(
			ctx,
			(x) => x.project.undo.length === before.project.undo.length,
			"the undo",
		);
		assert.equal(undone.hash, before.hash, "one undo restores the document");
		await settledScreen(ctx.page, ctx.daemon, id);
		// the next drag grabs the box and handles of the restored document's frame (#1196)
		await untilBoxesCurrent(ctx.page);
		return undone;
	};
	const image = (s: Snapshot) => {
		const found = segmentOf(s.doc, imageSeg);
		if (!found) throw new Error("the picture segment is gone");
		return found.segment;
	};

	return runScenario({
		name: "preview-canvas-and-layers",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "empty-project",
				async run(ctx) {
					await keepWideArrangement(ctx.page);
					id = (await createProject(ctx, "")).id;
					await addTextButton(ctx.page);
					const withText = await wait(
						ctx,
						(x) => x.doc.tracks.some((t) => t.segments.length === 1),
						"the text",
					);
					const tt = withText.doc.tracks.find((t) => t.segments.length);
					textTrack = tt?.id ?? "";
					textSeg = tt?.segments[0]?.id ?? "";
					await importAndInsert(ctx.page, picture);
					const s = await wait(
						ctx,
						(x) => x.doc.tracks.filter((t) => t.segments.length).length === 2,
						"the picture",
					);
					const it = s.doc.tracks.find(
						(t) => t.segments.length && t.id !== textTrack,
					);
					imageTrack = it?.id ?? "";
					imageSeg = it?.segments[0]?.id ?? "";
					// the picture starts the main track under the text (#1094: the main track is the bottom one)
					assert.ok(it?.main, "the picture made the main track");
					assert.deepEqual(visualOrder(s.doc), [textTrack, imageTrack]);
					await settledScreen(ctx.page, ctx.daemon, id);
					const before = await ctx.page
						.locator(".tl-head-name b")
						.allTextContents();
					// fixed labels (#1094, docs/editor-structure.md 6): the picture's track is 메인, the text's 글자 (#1143)
					assert.deepEqual(before, ["글자", "메인"]);
					// the steps below edit a picture in front: bring it up with its layer button
					await (await layerButton(ctx.page, imageTrack, "up")).click();
					await wait(
						ctx,
						(x) => visualOrder(x.doc)[0] === imageTrack,
						"the picture in front",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the labels stay with their tracks when the order changes
					const names = await ctx.page
						.locator(".tl-head-name b")
						.allTextContents();
					assert.deepEqual(names, ["메인", "글자"]);
					return `empty project: text on ${textTrack}, the picture on the main track ${imageTrack} under it, then brought in front; rows ${names.join(", ")}`;
				},
			},
			{
				id: "canvas-pick",
				async run(ctx) {
					await clickCanvas(ctx, 0.5, 0.5, imageSeg);
					await until(
						async () =>
							(await ctx.page
								.getByTestId("inspector")
								.getAttribute("data-segment-id")) === imageSeg,
						"the inspector to show the picture",
					);
					const sel = await boxOf(ctx.page, "canvas-selection");
					const c = await boxOf(ctx.page, "preview-canvas");
					// 480x320 fitted into the 1080x1920 canvas: full width, 2/3 of the width tall
					assert.ok(
						Math.abs(sel.width - c.width) < 2,
						"box as wide as the canvas",
					);
					assert.ok(
						Math.abs(sel.height - (c.width * 320) / 480) < 2,
						"box as tall as the fitted picture",
					);
					// outside the picture and the text: nothing
					await clickCanvas(ctx, 0.5, 0.05, "");
					await clickCanvas(ctx, 0.5, 0.5, imageSeg);
					return "a click picks the picture over the text (top layer), the box matches the drawn picture, a click on empty canvas clears";
				},
			},
			{
				id: "canvas-move",
				async run(ctx) {
					const s0 = await settledScreen(ctx.page, ctx.daemon, id);
					const c = await boxOf(ctx.page, "preview-canvas");
					const from = centre(c);
					await drag(
						ctx.page,
						from,
						{ x: from.x + 60, y: from.y + 90 },
						{ free: true },
					);
					const s1 = await wait(
						ctx,
						(x) => x.project.undo.length > s0.project.undo.length,
						"the move",
					);
					const p = image(s1).props;
					const ex = (2 * 60) / c.width;
					const ey = (2 * 90) / c.height;
					assert.ok(Math.abs(num(p.x, 0) - ex) < 0.01, `x ${p.x} ~ ${ex}`);
					assert.ok(Math.abs(num(p.y, 0) - ey) < 0.01, `y ${p.y} ~ ${ey}`);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.shot("03a-moved-before-undo.png");
					await oneEntryAndUndo(ctx, s0, s1, "캔버스에서 옮기기");
					return `16 mouse moves -> one entry, x ${p.x} y ${p.y} (expected ${ex.toFixed(4)}, ${ey.toFixed(4)}), undo hash ${short(s0.hash)}`;
				},
			},
			{
				id: "canvas-scale",
				async run(ctx) {
					const s0 = await snap(ctx);
					const h = centre(await boxOf(ctx.page, "canvas-handle-se"));
					await drag(ctx.page, h, { x: h.x + 40, y: h.y + 20 });
					const s1 = await wait(
						ctx,
						(x) => x.project.undo.length > s0.project.undo.length,
						"the scale",
					);
					const kept = image(s1).props;
					assert.ok(num(kept.scale_x, 1) > 1);
					assert.equal(
						kept.scale_x,
						kept.scale_y,
						"a plain corner drag keeps the ratio (CapCut)",
					);
					await oneEntryAndUndo(ctx, s0, s1, "배율 바꾸기");
					const h2 = centre(await boxOf(ctx.page, "canvas-handle-se"));
					await drag(
						ctx.page,
						h2,
						{ x: h2.x + 40, y: h2.y + 5 },
						{ shift: true },
					);
					const s2 = await wait(
						ctx,
						(x) => x.project.undo.length > s0.project.undo.length,
						"the scale with Shift",
					);
					const free = image(s2).props;
					assert.ok(num(free.scale_x, 1) > 1 && num(free.scale_y, 1) > 1);
					assert.notEqual(free.scale_x, free.scale_y, "Shift frees each axis");
					await oneEntryAndUndo(ctx, s0, s2, "배율 바꾸기");
					return `corner: ${kept.scale_x} x ${kept.scale_y}; with Shift: ${free.scale_x} x ${free.scale_y}; each one entry, undone to ${short(s0.hash)}`;
				},
			},
			{
				id: "canvas-rotate",
				async run(ctx) {
					const s0 = await snap(ctx);
					const sel = centre(await boxOf(ctx.page, "canvas-selection"));
					const r = centre(await boxOf(ctx.page, "canvas-rotate"));
					const radius = sel.y - r.y;
					// a quarter turn clockwise about the box centre, in 16 moves along the arc
					await ctx.page.mouse.move(r.x, r.y);
					await ctx.page.mouse.down();
					for (let i = 1; i <= 16; i++) {
						const a = -Math.PI / 2 + (i / 16) * (Math.PI / 2);
						await ctx.page.mouse.move(
							sel.x + radius * Math.cos(a),
							sel.y + radius * Math.sin(a),
						);
					}
					await ctx.page.mouse.up();
					const s1 = await wait(
						ctx,
						(x) => x.project.undo.length > s0.project.undo.length,
						"the rotation",
					);
					const rot = num(image(s1).props.rotation, 0);
					assert.ok(Math.abs(rot - 90) < 1.5, `rotation ${rot} ~ 90`);
					await ctx.page
						.getByTestId("canvas-selection")
						.evaluate((el) => (el as HTMLElement).style.transform)
						.then((t) => assert.match(t, /rotate\(/));
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.shot("05a-rotated-before-undo.png");
					await oneEntryAndUndo(ctx, s0, s1, "회전");
					return `the handle above the box turned it ${rot} degrees in one entry; undone to ${short(s0.hash)}`;
				},
			},
			{
				id: "canvas-escape",
				async run(ctx) {
					const s0 = await snap(ctx);
					const from = centre(await boxOf(ctx.page, "preview-canvas"));
					await ctx.page.mouse.move(from.x, from.y);
					await ctx.page.keyboard.down("Meta");
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(from.x + 80, from.y + 40, { steps: 10 });
					// the drag is live: the daemon shows the moved picture before the release
					await wait(ctx, (x) => num(image(x).props.x, 0) > 0, "the live drag");
					// #79, e5f61fdaf: an ordinary mouse drag keeps updating after it leaves the preview's hit area.
					const canvas = await boxOf(ctx.page, "preview-canvas");
					const originalX = num(image(s0).props.x, 0);
					for (const delta of [-0.59, 0.6, -0.52]) {
						await ctx.page.mouse.move(from.x + delta * canvas.width, from.y, {
							steps: 5,
						});
						await wait(
							ctx,
							(state) =>
								Math.abs(
									num(image(state).props.x, 0) -
										Math.max(-1, Math.min(1, originalX + 2 * delta)),
								) < 0.02,
							`drag outside the canvas to normalized offset ${delta}`,
						);
					}
					await ctx.page.keyboard.up("Meta");
					await ctx.page.keyboard.press("Escape");
					await ctx.page.mouse.up();
					const s1 = await wait(
						ctx,
						(x) => x.hash === s0.hash,
						"the cancelled drag",
					);
					await Bun.sleep(300);
					const s2 = await snap(ctx);
					assert.equal(s2.hash, s0.hash);
					assert.equal(s2.project.undo.length, s0.project.undo.length);
					return `the picture followed the pointer during the drag; Escape put it back (hash ${short(s1.hash)}) with no history entry`;
				},
			},
			{
				id: "canvas-fit",
				async run(ctx) {
					const before = await boxOf(ctx.page, "preview-canvas");
					await ctx.page
						.getByRole("button", { name: "타임라인", exact: true })
						.click();
					await until(async () => {
						const b = await boxOf(ctx.page, "preview-canvas");
						return b.height > before.height + 50;
					}, "the canvas to grow");
					await Bun.sleep(200);
					const c = await boxOf(ctx.page, "preview-canvas");
					const s0 = await snap(ctx);
					const from = centre(c);
					await drag(
						ctx.page,
						from,
						{ x: from.x - 50, y: from.y },
						{ free: true },
					);
					const s1 = await wait(
						ctx,
						(x) => x.project.undo.length > s0.project.undo.length,
						"the move at the new size",
					);
					const x = num(image(s1).props.x, 0);
					const ex = (-2 * 50) / c.width;
					assert.ok(Math.abs(x - ex) < 0.01, `x ${x} ~ ${ex}`);
					await oneEntryAndUndo(ctx, s0, s1, "캔버스에서 옮기기");
					await ctx.page
						.getByRole("button", { name: "타임라인", exact: true })
						.click();
					await ctx.page.getByTestId("timeline").waitFor();
					// the selection box follows the canvas back to its smaller size
					await until(async () => {
						const cv = await boxOf(ctx.page, "preview-canvas");
						const sel = await boxOf(ctx.page, "canvas-selection");
						return (
							cv.width < c.width - 50 &&
							Math.abs(sel.width - cv.width) < 2 &&
							Math.abs(sel.x - cv.x) < 2
						);
					}, "the selection box to follow the smaller canvas");
					return `canvas ${before.width.toFixed(0)}px -> ${c.width.toFixed(0)}px wide: a 50px drag is x ${x} (expected ${ex.toFixed(4)})`;
				},
			},
			{
				id: "inspector-fold",
				async run(ctx) {
					// #1700: folding 속성 takes the panel away (it went to the next grid cell before) and gives its width to the
					// preview; the project settings window, drawn outside that panel, still opens from the canvas size
					const fold = ctx.page.getByRole("button", {
						name: "속성 패널",
						exact: true,
					});
					const panel = ctx.page.locator(".workspace-right");
					const cell = ctx.page.locator(".workspace-canvas");
					const before = await cell.boundingBox();
					await fold.click();
					await until(
						async () => !(await panel.isVisible()),
						"the 속성 panel to go",
					);
					assert.equal(
						await ctx.page.getByTestId("inspector").isVisible(),
						false,
					);
					const after = await cell.boundingBox();
					assert.ok(before && after);
					assert.ok(
						after.width >= before.width + 200 &&
							Math.abs(after.height - before.height) < 2,
						`the preview cell is ${after.width}x${after.height}, was ${before.width}x${before.height}`,
					);
					await ctx.page.getByTestId("canvas-size").click();
					await ctx.page
						.getByTestId("project-settings")
						.waitFor({ state: "visible" });
					await ctx.page.getByTestId("project-settings-cancel").click();
					await fold.click();
					await until(
						async () => panel.isVisible(),
						"the 속성 panel to come back",
					);
					return `속성 folded: the preview cell ${before.width.toFixed(0)} -> ${after.width.toFixed(0)}px wide, the panel hidden, the project settings opened`;
				},
			},
			{
				id: "canvas-keyframe",
				async run(ctx) {
					await clickCanvas(ctx, 0.5, 0.5, imageSeg);
					await ctx.page.getByTestId("kf-x").click();
					const sk = await wait(
						ctx,
						(x) => (image(x).keyframes?.x?.length ?? 0) === 1,
						"the x keyframe at 0",
					);
					await seekToFrame(ctx.page, 30, FPS);
					await settledScreen(ctx.page, ctx.daemon, id);
					const from = centre(await boxOf(ctx.page, "preview-canvas"));
					await drag(ctx.page, from, { x: from.x + 70, y: from.y });
					const s1 = await wait(
						ctx,
						(x) => x.project.undo.length > sk.project.undo.length,
						"the keyframed move",
					);
					const seg = image(s1);
					const column = seg.keyframes?.x ?? [];
					assert.equal(column.length, 2, "a second keyframe at the playhead");
					assert.ok(num(column[1]?.value, 0) > 0);
					assert.equal(
						seg.props.x,
						image(sk).props.x,
						"the plain x is untouched",
					);
					await oneEntryAndUndo(ctx, sk, s1, "캔버스에서 옮기기");
					await ctx.page.getByTestId("undo").click();
					await wait(
						ctx,
						(x) => (image(x).keyframes?.x?.length ?? 0) === 0,
						"the keyframe undone",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `with a keyframe on x, a drag at 1 s added a keyframe there (value ${column[1]?.value}) and left the plain x alone`;
				},
			},
			{
				id: "layer-buttons",
				async run(ctx) {
					const s0 = await snap(ctx);
					assert.equal(
						await (await layerButton(ctx.page, imageTrack, "up")).isDisabled(),
						true,
						"the front row cannot go further up",
					);
					await ctx.page.keyboard.press("Escape");
					await (await layerButton(ctx.page, textTrack, "up")).click();
					const s1 = await wait(
						ctx,
						(x) => visualOrder(x.doc)[0] === textTrack,
						"the up button",
					);
					await oneEntryAndUndo(ctx, s0, s1, "레이어 위로");
					await (await layerButton(ctx.page, imageTrack, "down")).click();
					const s2 = await wait(
						ctx,
						(x) => visualOrder(x.doc)[0] === textTrack,
						"the down button",
					);
					await oneEntryAndUndo(ctx, s0, s2, "레이어 아래로");
					return "the up arrow on the text and the down arrow on the picture each swap them in one entry; undone";
				},
			},
			{
				id: "locked-pass-through",
				async run(ctx) {
					const s0 = await snap(ctx);
					await ctx.page
						.locator(`.tl-row[data-track-id="${imageTrack}"]`)
						.getByRole("button", { name: "잠그기" })
						.click();
					await wait(
						ctx,
						(x) => x.doc.tracks.some((t) => t.id === imageTrack && t.locked),
						"the lock",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await clickCanvas(ctx, 0.5, 0.5, textSeg);
					await ctx.page
						.locator(`.tl-row[data-track-id="${imageTrack}"]`)
						.getByRole("button", { name: "잠금 풀기" })
						.click();
					await wait(
						ctx,
						(x) => x.doc.tracks.some((t) => t.id === imageTrack && !t.locked),
						"the unlock",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await clickCanvas(ctx, 0.5, 0.5, imageSeg);
					const s1 = await snap(ctx);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 2);
					return "with the picture locked, a click on it picks the text under it; unlocked, the picture again";
				},
			},
			{
				id: "letterbox-text",
				async run(ctx) {
					ctx.page = ctx.dashboard;
					await ctx.page.goto(await ctx.daemon.launchUrl());
					id = (await createProject(ctx, "letterbox")).id;
					const framed = await wait(
						ctx,
						(x) => x.doc.tracks.some((t) => t.id === "trk_card_title"),
						"the letterbox tracks",
					);
					const own = new Set(framed.doc.tracks.map((t) => t.id));
					await addTextButton(ctx.page);
					const s = await wait(
						ctx,
						(x) =>
							x.doc.tracks.some(
								(t) => !own.has(t.id) && t.segments.length === 1,
							),
						"the text on a new track",
					);
					for (const t of s.doc.tracks)
						if (own.has(t.id))
							assert.equal(t.segments.length, 0, `${t.id} stays empty`);
					const added = s.doc.tracks.find((t) => !own.has(t.id));
					// #1094: a new overlay track sits right above the screen track (the main track), under the frame's
					// title, subtitle and title card tracks, so a picture or text never covers them
					const order = visualOrder(s.doc);
					assert.equal(
						order.indexOf(added?.id ?? ""),
						order.indexOf("trk_screen") - 1,
						"the new text is right above the screen track",
					);
					assert.ok(
						order.indexOf("trk_title_1") < order.indexOf(added?.id ?? ""),
						"the title lines stay in front of it",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await clickCanvas(ctx, 0.5, 0.5, added?.segments[0]?.id ?? "");
					return `letterbox: 글자 made its own overlay track ${added?.id} right above the screen track, under the frame's upper tracks; the frame's 8 visual tracks stay empty; the preview picks the text`;
				},
			},
		],
	});
}
