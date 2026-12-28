// The polish scenario (#1005): inspector sliders, timeline waveforms and the playhead line, by mouse and keyboard
// on a real daemon and a real headless Chromium. A picture and a sound (silent first half, loud second half) come
// in through the file picker. The sound clip shows its waveform once the daemon has the peaks (loud half drawn,
// silent half not), and still at a high zoom. Dragging the opacity slider and the locked scale slider is one
// history entry each (one undo brings the hash back), the locked scale keeps both axes equal, a typed percent is
// one entry, arrow keys on a slider are one entry, and with a keyframe the slider writes a keyframe at the
// playhead. The playhead line is grabbed in the lanes (ew-resize) and dragged: it seeks, the selection and the
// document stay. Judgements read the daemon's document. polish.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	importAndInsert,
	pxPerSecond,
	type Snapshot,
	seekToFrame,
	seg,
	segmentOf,
	settledScreen,
	short,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface PolishScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const FPS = { num: 30, den: 1 };

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const kindOf = (doc: VideoDocument, s: Segment) =>
	doc.assets.find((m) => m.id === s.asset_id)?.kind;
const all = (doc: VideoDocument) => doc.tracks.flatMap((t) => t.segments);
const num = (v: unknown, fallback: number) =>
	typeof v === "number" ? v : fallback;

/** Painted pixels (alpha > 0) of a canvas in its left and right halves. */
function paintedHalves(page: Page, assetId: string) {
	return page
		.locator(`[data-testid="waveform"][data-asset-id="${assetId}"]`)
		.first()
		.evaluate((el) => {
			const c = el as HTMLCanvasElement;
			const g = c.getContext("2d");
			if (!g) return { left: 0, right: 0, width: c.width };
			const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
			let left = 0;
			let right = 0;
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++)
					if ((data[(y * width + x) * 4 + 3] ?? 0) > 40) {
						if (x < width / 2) left++;
						else right++;
					}
			return { left, right, width: c.width };
		});
}

/** Presses the slider at `from` (0..1 of its track), moves to `to` in real mouse moves, releases. */
async function dragSlider(
	page: Page,
	testId: string,
	from: number,
	to: number,
): Promise<void> {
	await page.getByTestId(testId).scrollIntoViewIfNeeded();
	const box = await page.getByTestId(testId).boundingBox();
	if (!box) throw new Error(`${testId} has no box`);
	// the thumb travels the track less its own width (about 16 px)
	const x = (f: number) => box.x + 8 + f * (box.width - 16);
	const y = box.y + box.height / 2;
	await page.mouse.move(x(from), y);
	await page.mouse.down();
	await page.mouse.move(x(to), y, { steps: 12 });
	await page.mouse.up();
}

export async function runPolishScenario(
	o: PolishScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	// 1 s of silence, then 1 s of a 0.8 full-scale tone
	const sound = ffmpeg(join(o.workDir, "half-loud.wav"), [
		"-f",
		"lavfi",
		"-i",
		"aevalsrc=if(lt(t\\,1)\\,0\\,0.8*sin(2*PI*330*t)):s=48000:d=2",
	]);
	const picture = ffmpeg(join(o.workDir, "card.png"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x2a9d8f:s=360x640",
		"-frames:v",
		"1",
	]);
	let id = "";
	let pictureSeg = "";
	let soundSeg = "";
	let soundMat = "";

	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const props = (s: Snapshot, segId: string) =>
		segmentOf(s.doc, segId)?.segment.props ?? {};
	/** Waits until the drag's gesture is closed and committed (the daemon has no open gesture). */
	const committed = (n: number, what: string) =>
		wait(
			(x) =>
				x.project.undo.length === n &&
				(x.project as unknown as { gesture: unknown }).gesture === null,
			what,
		);
	const undoTo = async (ctx: { page: Page }, hash: string) => {
		await ctx.page.getByTestId("undo").click();
		const back = await wait(
			(x) => x.hash === hash,
			"undo to bring the hash back",
		);
		await settledScreen(ctx.page, o.daemon, id);
		return back;
	};

	return runScenario({
		name: "polish",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "import",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					for (const file of [picture, sound]) {
						const before = (await snap()).project.undo.length;
						await importAndInsert(ctx.page, file);
						await wait(
							(x) => x.project.undo.length === before + 2, // import into the bin, then +
							`${file} to go in`,
							20_000,
						);
						await settledScreen(ctx.page, o.daemon, id);
					}
					const s = await snap();
					const pic = all(s.doc).find((x) => kindOf(s.doc, x) === "image");
					const snd = all(s.doc).find((x) => kindOf(s.doc, x) === "audio");
					assert.ok(pic && snd, "a picture and a sound segment");
					pictureSeg = pic.id;
					soundSeg = snd.id;
					soundMat = snd.asset_id;
					return `picture ${pictureSeg}, sound ${soundSeg} (asset ${soundMat})`;
				},
			},
			{
				id: "waveform",
				async run(ctx) {
					const wave = ctx.page.locator(
						`.tl-seg[data-segment-id="${soundSeg}"] [data-testid="waveform"]`,
					);
					await wave.waitFor({ timeout: 15_000 });
					const peaks = Number(await wave.getAttribute("data-peaks"));
					assert.ok(
						peaks >= 390 && peaks <= 410,
						`about 200 peaks/s x 2 s, got ${peaks}`,
					);
					const halves = await paintedHalves(ctx.page, soundMat);
					assert.ok(
						halves.right > 10 * Math.max(1, halves.left),
						`the loud half is drawn, the silent half is not (${JSON.stringify(halves)})`,
					);
					// zoomed far in, the canvas covers the visible part, not the whole 2 s clip
					for (let i = 0; i < 6; i++)
						await ctx.page.getByTestId("zoom-in").click();
					const pps = await pxPerSecond(ctx.page);
					await until(async () => {
						const b = await wave.boundingBox();
						return b && b.width > 0 ? b : undefined;
					}, "the zoomed waveform");
					const clip = await seg(ctx.page, soundSeg).boundingBox();
					const zoomed = await wave.boundingBox();
					const view = await ctx.page
						.getByTestId("timeline-scroll")
						.boundingBox();
					assert.ok(clip && zoomed && view);
					assert.ok(
						zoomed.width < clip.width && zoomed.width <= 3 * view.width + 1024,
						`drawn only near the view: canvas ${zoomed.width.toFixed(0)}px of a ${clip.width.toFixed(0)}px clip`,
					);
					await ctx.page.getByTestId("zoom-fit").click();
					await settledScreen(ctx.page, o.daemon, id);
					return `waveform of ${soundMat}: ${peaks} peaks, painted px left/right ${halves.left}/${halves.right}; at ${pps.toFixed(0)} px/s the canvas is ${zoomed.width.toFixed(0)}px of a ${clip.width.toFixed(0)}px clip`;
				},
			},
			{
				id: "slider-opacity",
				async run(ctx) {
					await seg(ctx.page, pictureSeg).click();
					await settledScreen(ctx.page, o.daemon, id);
					const s0 = await snap();
					const n0 = s0.project.undo.length;
					// c03b119bb: focusing and blurring, an equivalent numeric spelling, and an invalid or empty edit
					// must not change the persisted document or make an undo entry. The actual field restores a rejected edit.
					const input = ctx.page.getByTestId("field-opacity");
					const prior = await input.inputValue();
					for (const mode of ["untouched", "equivalent", "empty", "invalid"]) {
						await input.focus();
						if (mode === "equivalent")
							await input.fill(Number(prior).toFixed(2));
						if (mode === "empty") await input.fill("");
						if (mode === "invalid") {
							await input.fill("");
							await input.pressSequentially("-");
						}
						await input.press(mode === "empty" ? "Enter" : "Tab");
						const after = await snap();
						assert.equal(after.hash, s0.hash, mode);
						assert.equal(after.project.undo.length, n0, mode);
						assert.equal(Number(await input.inputValue()), Number(prior), mode);
						assert.notEqual(await input.inputValue(), "", mode);
					}
					await dragSlider(ctx.page, "slider-opacity", 0.95, 0.4);
					const s1 = await committed(n0 + 1, "one entry for the drag");
					const op = num(props(s1, pictureSeg).opacity, 1);
					assert.ok(Math.abs(op - 0.4) < 0.05, `opacity near 40% (${op})`);
					await settledScreen(ctx.page, o.daemon, id);
					assert.equal(
						await ctx.page.getByTestId("field-opacity").inputValue(),
						String(Number((op * 100).toFixed(1))),
						"the field shows the percent",
					);
					const back = await undoTo(ctx, s0.hash);
					return `slider drag 95% -> 40%: opacity ${op}, one entry (${n0} -> ${n0 + 1}); one undo restored ${short(back.hash)}`;
				},
			},
			{
				id: "slider-scale",
				async run(ctx) {
					const s0 = await snap();
					const n0 = s0.project.undo.length;
					assert.equal(
						await ctx.page
							.getByTestId("scale-lock")
							.getAttribute("aria-checked"),
						"true",
						"scale starts locked",
					);
					assert.equal(await ctx.page.getByTestId("field-scale_x").count(), 0);
					await dragSlider(ctx.page, "slider-scale", 0.25, 0.6);
					const s1 = await committed(n0 + 1, "one entry for the scale drag");
					const p = props(s1, pictureSeg);
					assert.ok(num(p.scale_x, 1) > 1.5, `scaled up (${p.scale_x})`);
					assert.equal(p.scale_x, p.scale_y, "locked: both axes the same");
					const back = await undoTo(ctx, s0.hash);
					// typing a percent is one entry too
					await ctx.page.getByTestId("field-scale").fill("150");
					await ctx.page.getByTestId("field-scale").press("Enter");
					const typed = await wait(
						(x) => props(x, pictureSeg).scale_x === 1.5,
						"typed 150%",
					);
					assert.equal(props(typed, pictureSeg).scale_y, 1.5);
					assert.equal(typed.project.undo.length, n0 + 1);
					await settledScreen(ctx.page, o.daemon, id);
					// unlocked: X and Y each get a slider
					await ctx.page.getByTestId("scale-lock").click();
					await ctx.page.getByTestId("slider-scale_y").waitFor();
					await dragSlider(ctx.page, "slider-scale_y", 0.2, 0.05);
					const free = await committed(n0 + 2, "one entry for the Y drag");
					const fp = props(free, pictureSeg);
					assert.equal(fp.scale_x, 1.5, "X stays");
					assert.ok(num(fp.scale_y, 1) < 1.5, `Y alone moved (${fp.scale_y})`);
					await settledScreen(ctx.page, o.daemon, id);
					return `locked drag: scale ${p.scale_x} x ${p.scale_y}, one entry, undo -> ${short(back.hash)}; typed 150% one entry; unlocked Y drag -> ${fp.scale_x} x ${fp.scale_y}`;
				},
			},
			{
				id: "slider-keys",
				async run(ctx) {
					const s0 = await snap();
					const n0 = s0.project.undo.length;
					const slider = ctx.page.getByTestId("slider-rotation");
					await slider.focus();
					for (let i = 0; i < 5; i++) await slider.press("ArrowRight");
					const s1 = await wait(
						(x) => props(x, pictureSeg).rotation === 5,
						"five arrow steps",
					);
					assert.equal(
						s1.project.undo.length,
						n0 + 1,
						"a run of arrows is one entry",
					);
					// Space still plays from a focused slider (it is not a text field)
					await settledScreen(ctx.page, o.daemon, id);
					const back = await undoTo(ctx, s0.hash);
					return `5 x ArrowRight on the rotation slider -> rotation 5°, one entry; undo -> ${short(back.hash)}`;
				},
			},
			{
				id: "slider-keyframe",
				async run(ctx) {
					await seekToFrame(ctx.page, 10, FPS);
					await ctx.page.getByTestId("kf-opacity").click();
					const k1 = await wait(
						(x) =>
							(segmentOf(x.doc, pictureSeg)?.segment.keyframes?.opacity
								?.length ?? 0) === 1,
						"the first opacity keyframe",
					);
					await settledScreen(ctx.page, o.daemon, id);
					await seekToFrame(ctx.page, 60, FPS);
					const n0 = k1.project.undo.length;
					await dragSlider(ctx.page, "slider-opacity", 0.95, 0.2);
					const s1 = await committed(
						n0 + 1,
						"one entry for the keyframed drag",
					);
					const s = segmentOf(s1.doc, pictureSeg)?.segment;
					const column = s?.keyframes?.opacity ?? [];
					assert.equal(
						column.length,
						2,
						"the drag set a keyframe at the playhead",
					);
					assert.ok(
						Math.abs((column[1]?.value as number) - 0.2) < 0.05,
						`the new keyframe holds ~20% (${column[1]?.value})`,
					);
					assert.equal(
						s?.props.opacity ?? 1,
						props(k1, pictureSeg).opacity ?? 1,
						"the plain value stays",
					);
					await settledScreen(ctx.page, o.daemon, id);
					return `◆ at frame 10, slider at frame 60 -> keyframes ${column.map((k) => `${k.at_us}:${k.value}`).join(", ")}; one entry`;
				},
			},
			{
				id: "playhead-drag",
				async run(ctx) {
					await seekToFrame(ctx.page, 15, FPS);
					await seg(ctx.page, soundSeg).click();
					await settledScreen(ctx.page, o.daemon, id);
					const s0 = await snap();
					const grip = ctx.page.getByTestId("playhead-grip");
					const g = await grip.boundingBox();
					const lane = await ctx.page
						.locator(
							`.tl-lane[data-track-id="${segmentOf(s0.doc, soundSeg)?.track.id}"]`,
						)
						.boundingBox();
					assert.ok(g && lane);
					const x = g.x + g.width / 2;
					const y = lane.y + lane.height / 2;
					const under = await ctx.page.evaluate(
						([px, py]) => {
							const el = document.elementFromPoint(
								px ?? 0,
								py ?? 0,
							) as HTMLElement;
							return {
								testId: el?.dataset.testid,
								cursor: getComputedStyle(el).cursor,
							};
						},
						[x, y],
					);
					assert.equal(
						under.testId,
						"playhead-grip",
						"the line is on top of the clip",
					);
					assert.equal(under.cursor, "ew-resize");
					const pps = await pxPerSecond(ctx.page);
					const t0 = Number(
						await ctx.page.getByTestId("playhead").getAttribute("data-time-us"),
					);
					const dx = Math.round(0.8 * pps);
					await ctx.page.mouse.move(x, y);
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(x + dx, y, { steps: 10 });
					await ctx.page.mouse.up();
					const t1 = await until(async () => {
						const t = Number(
							await ctx.page
								.getByTestId("playhead")
								.getAttribute("data-time-us"),
						);
						return t > t0 ? t : undefined;
					}, "the playhead to follow the drag");
					assert.ok(
						Math.abs(t1 - t0 - (dx / pps) * 1e6) < 2e6 / 30,
						`moved by the drag: ${t0} -> ${t1} (${dx}px at ${pps} px/s)`,
					);
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "the document did not change");
					assert.equal(s1.project.undo.length, s0.project.undo.length);
					assert.equal(
						await ctx.page
							.getByTestId("inspector")
							.getAttribute("data-segment-id"),
						soundSeg,
						"the selection stays",
					);
					return `grabbed the line over the sound clip (cursor ${under.cursor}) and dragged ${dx}px: ${t0} -> ${t1} µs; document and selection unchanged`;
				},
			},
		],
	});
}
