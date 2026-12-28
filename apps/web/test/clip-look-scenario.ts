// 속도, 곡선 속도, 속도 효과, 혼합 모드, 조정, 키프레임 곡선, the value graph and AI 화풍 through the screen (#1160): a
// real daemon serves the built app and a real headless Chromium works a blank project with one 4 s video (with sound)
// on the main track. The inspector's 속도 tab (표준: typed speed, a typed length and a slider step, 음높이 유지; 곡선: a
// preset, a dragged point, a point taken away, 사용자 지정 with +, 없음; 속도 효과: an effect brightens the fast
// middle of the preview), 혼합 모드 in 기본, the 조정 tab (typed values in the CapCut식 ranges, 자동 조정, a keyframe,
// the section's 초기화; the preview turns grey through the per-pixel path in the same Chromium), the keyframes (< ◇ >
// and the automatic second keyframe, the diamonds dragged, the right-click menu's quick curves, the 곡선 프리셋
// window, 사본 and Cmd+V, 삭제, and the value graph with a dragged bezier handle) and the AI 화풍 tab with no provider.
// Judgements read the daemon's document; each edit is checked to be one history entry. clip-look.e2e.test.ts maps the
// steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Locator, Page } from "playwright";
import { until as untilWithin } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	importAndInsert,
	keepWideArrangement,
	mouseDrag,
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { reachPaneLimit } from "./pane-size-helpers.ts";

/**
 * Bound for a wait on app state (a job finished, the document or the screen updated) under load. The wait returns as
 * soon as the state holds; the test's own timeout still ends the run.
 */
const LOAD_BOUND_MS = 120_000;

/** `until` with the load bound as its default, so no wait on app state in this scenario ends at 5 s. */
const until: typeof untilWithin = (read, what, ms = LOAD_BOUND_MS) =>
	untilWithin(read, what, ms);

export interface ClipLookScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const FPS = 30;

/**
 * A right-click at the element's middle with the pointer, as a person does. Playwright's locator click scrolls the
 * timeline first, and that scroll lands after the menu opened, which closes it (a scroll moves what a menu is for).
 */
async function rightClick(page: Page, target: Locator): Promise<void> {
	const box = await target.boundingBox();
	assert.ok(box, "the element is on screen");
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
		button: "right",
	});
}
const frameUs = 1_000_000 / FPS;

function clip(dir: string): string {
	mkdirSync(dir, { recursive: true });
	const out = join(dir, "bars.mp4");
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=540x960:rate=30:duration=4",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=4",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-g",
		"15",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
		out,
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
	return out;
}

/** Mean |r-g| + |g-b| of the preview canvas (0 = grey), read in the page. */
const previewColour = (ctx: StepContext) =>
	ctx.page.evaluate(() => {
		const c = document.querySelector<HTMLCanvasElement>(
			'[data-testid="preview-canvas"]',
		);
		if (!c) return -1;
		const t = document.createElement("canvas");
		t.width = c.width;
		t.height = c.height;
		const g = t.getContext("2d");
		if (!g) return -1;
		g.drawImage(c, 0, 0);
		const { data } = g.getImageData(0, 0, t.width, Math.floor(t.height / 2));
		let sum = 0;
		let n = 0;
		for (let i = 0; i < data.length; i += 4 * 97) {
			const [r, gg, b] = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
			sum += Math.abs(r - gg) + Math.abs(gg - b);
			n++;
		}
		return sum / n;
	});

/** Mean luminance (0..255) of the preview canvas's upper half, read in the page. */
const previewLuma = (ctx: StepContext) =>
	ctx.page.evaluate(() => {
		const c = document.querySelector<HTMLCanvasElement>(
			'[data-testid="preview-canvas"]',
		);
		if (!c) return -1;
		const t = document.createElement("canvas");
		t.width = c.width;
		t.height = c.height;
		const g = t.getContext("2d");
		if (!g) return -1;
		g.drawImage(c, 0, 0);
		const { data } = g.getImageData(0, 0, t.width, Math.floor(t.height / 2));
		let sum = 0;
		let n = 0;
		for (let i = 0; i < data.length; i += 4 * 97) {
			sum +=
				0.2126 * (data[i] ?? 0) +
				0.7152 * (data[i + 1] ?? 0) +
				0.0722 * (data[i + 2] ?? 0);
			n++;
		}
		return sum / n;
	});

export async function runClipLookScenario(
	o: ClipLookScenarioOptions,
): Promise<ScenarioReport> {
	const file = clip(o.workDir);
	let id = "";
	let clipId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what, LOAD_BOUND_MS);
	const segOf = (doc: VideoDocument): Segment | undefined =>
		doc.tracks.flatMap((t) => t.segments).find((s) => s.id === clipId);
	const theClip = (s: Snapshot) => segOf(s.doc) as Segment;
	const inspected = (ctx: StepContext) =>
		ctx.page.getByTestId("inspector").getAttribute("data-segment-id");
	const playheadUs = async (ctx: StepContext) =>
		Number(await ctx.page.getByTestId("playhead").getAttribute("data-time-us"));
	const seek = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		await ctx.page.mouse.click(
			ruler.x + (us / 1e6) * (await pxPerSecond(ctx.page)) + 1,
			ruler.y + ruler.height / 2,
		);
		await until(
			async () => Math.abs((await playheadUs(ctx)) - us) < 2 * frameUs,
			`the playhead at ${us} µs`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const select = async (ctx: StepContext) => {
		if ((await inspected(ctx)) === clipId) return;
		const box = await seg(ctx.page, clipId).boundingBox();
		assert.ok(box, "the clip has a box");
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
		await until(async () => (await inspected(ctx)) === clipId, "clip selected");
		await ctx.page.mouse.move(5, 5);
	};
	const tab = async (ctx: StepContext, name: string) => {
		await ctx.page.getByTestId(`inspector-tab-${name}`).click();
		await until(
			async () =>
				(await ctx.page
					.getByTestId(`inspector-tab-${name}`)
					.getAttribute("aria-selected")) === "true",
			`the ${name} tab`,
		);
	};
	const typeField = async (ctx: StepContext, name: string, value: string) => {
		const f = ctx.page.getByTestId(`field-${name}`);
		await f.fill(value);
		await f.press("Enter");
	};
	/** Waits for one more history entry with `label` and the document test. */
	const oneEntry = async (
		ctx: StepContext,
		n0: number,
		label: string,
		ok: (s: Snapshot) => boolean,
		what: string,
	) => {
		const s = await wait(
			ctx,
			(x) => x.project.undo.length >= n0 + 1 && ok(x),
			what,
		);
		assert.equal(s.project.undo.length, n0 + 1, `${what}: one entry`);
		assert.equal(s.project.undo.at(-1)?.label, label);
		return s;
	};

	return runScenario({
		name: "clip-look",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await keepWideArrangement(ctx.page);
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [file]);
					const s = await wait(
						ctx,
						(x) =>
							x.doc.tracks.some((t) =>
								t.segments.some((g) => g.kind === "video"),
							),
						"the video on the main track",
					);
					clipId =
						s.doc.tracks
							.flatMap((t) => t.segments)
							.find((g) => g.kind === "video")?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					await select(ctx);
					const tabs = await ctx.page
						.locator('[data-testid^="inspector-tab-"]')
						.allInnerTexts();
					assert.deepEqual(
						tabs.map((t) => t.trim()),
						["동영상", "오디오", "속도", "애니메이션", "조정", "AI 화풍"],
					);
					// the six tabs overflow the inspector; the list opens at its start, 동영상 whole (#1250: Base UI
					// scrolls the selected tab into view, so the list is the tabs' offsetParent)
					await new Promise((r) => setTimeout(r, 300));
					assert.equal(
						await ctx.page
							.getByTestId("inspector-tabs")
							.evaluate((e) => e.scrollLeft),
						0,
						"the inspector's tab list starts at 동영상",
					);
					return `blank project, the 4 s clip ${clipId}; tabs ${tabs.join(" / ")}`;
				},
			},
			{
				id: "segment-speed",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "speed");
					await ctx.page.getByTestId("inspector-speed").waitFor();
					assert.equal(
						await ctx.page.getByTestId("field-speed").inputValue(),
						"1",
					);
					await ctx.page.getByTestId("tick-speed-100").waitFor();
					let n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "speed", "2");
					const s = await oneEntry(
						ctx,
						n0,
						"속도 바꾸기",
						(x) => theClip(x).duration_us === 2_000_000,
						"2x: the clip is 2 s",
					);
					assert.deepEqual(theClip(s).source, { in_us: 0, out_us: 4_000_000 });
					// 기간: the length at 1x, then the new one in its field
					assert.ok(
						(await ctx.page.getByTestId("speed-length").innerText()).includes(
							"4",
						),
					);
					await until(
						async () =>
							(await ctx.page
								.getByTestId("field-speed-duration")
								.inputValue()) === "2",
						"the new length reads 2 s",
					);
					// the timeline clip follows the length
					const pps = await pxPerSecond(ctx.page);
					await until(async () => {
						const b = await seg(ctx.page, clipId).boundingBox();
						return !!b && Math.abs(b.width - 2 * pps) < 3;
					}, "the clip 2 s wide on the timeline");
					// a slider step is one entry too (log scale: one step up from 2x)
					n0 = s.project.undo.length;
					const slider = ctx.page.getByTestId("slider-speed");
					await slider.focus();
					await slider.press("ArrowRight");
					const s2 = await oneEntry(
						ctx,
						n0,
						"속도 바꾸기",
						(x) => theClip(x).duration_us < 2_000_000,
						"one slider step faster",
					);
					// 음높이 유지 is on by default; off is stored as keep_pitch false
					const pitch = ctx.page.getByTestId("keep-pitch");
					assert.equal(await pitch.getAttribute("aria-checked"), "true");
					n0 = s2.project.undo.length;
					await pitch.click();
					await oneEntry(
						ctx,
						n0,
						"음높이 유지 끄기",
						(x) => theClip(x).props.keep_pitch === false,
						"keep_pitch false",
					);
					await pitch.click();
					await wait(
						ctx,
						(x) => !("keep_pitch" in theClip(x).props),
						"keep_pitch back to its default",
					);
					// a typed length sets the speed: 1 s of a 4 s source is 4x, one entry
					n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "speed-duration", "1");
					await oneEntry(
						ctx,
						n0,
						"속도 바꾸기",
						(x) => theClip(x).duration_us === 1_000_000,
						"a 1 s length: 4x",
					);
					// 음높이 유지 is on 표준 only
					await ctx.page.getByTestId("speed-mode-curve").click();
					assert.equal(await ctx.page.getByTestId("keep-pitch").count(), 0);
					await ctx.page.getByTestId("speed-mode-normal").click();
					await ctx.page.getByTestId("speed-reset").click();
					await wait(
						ctx,
						(x) => theClip(x).duration_us === 4_000_000,
						"초기화: back to 1x",
					);
					return `typed 2x -> 2 s (one entry), a slider step -> ${(4_000_000 / theClip(s2).duration_us).toFixed(2)}x, 음높이 유지 off/on, a typed 1 s length -> 4x, 초기화 back to 1x`;
				},
			},
			{
				id: "segment-speed-curve",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "speed");
					await ctx.page.getByTestId("speed-mode-curve").click();
					let n0 = (await snap(ctx)).project.undo.length;
					const cards = await ctx.page
						.locator('[data-testid^="speed-curve-preset-"]')
						.count();
					assert.equal(cards, 8, "없음, 사용자 지정 and six presets");
					await ctx.page.getByTestId("speed-curve-preset-jump_cut").click();
					const s = await oneEntry(
						ctx,
						n0,
						"곡선 속도: 점프컷",
						(x) => theClip(x).keyframes?.speed?.length === 5,
						"the preset's five points",
					);
					const d0 = theClip(s).duration_us;
					assert.ok(d0 < 4_000_000, `faster on average: ${d0}`);
					await ctx.page.getByTestId("speed-curve-editor").waitFor();
					assert.equal(
						await ctx.page
							.getByTestId("speed-curve-preset-jump_cut")
							.getAttribute("aria-pressed"),
						"true",
					);
					// the 5x middle point dragged down: slower, longer, one entry
					n0 = s.project.undo.length;
					await mouseDrag(ctx.page, ctx.page.getByTestId("speed-point-2"), {
						dx: 0,
						dy: 30,
					});
					const s2 = await oneEntry(
						ctx,
						n0,
						"곡선 속도 바꾸기",
						(x) => (theClip(x).keyframes?.speed?.[2]?.value ?? 5) < 5,
						"the middle point lower",
					);
					assert.ok(theClip(s2).duration_us > d0, "the clip got longer");
					// now a hand-shaped curve: 사용자 지정 is the selected card
					assert.equal(
						await ctx.page
							.getByTestId("speed-curve-preset-custom")
							.getAttribute("aria-pressed"),
						"true",
					);
					// a double-click on a point takes it away
					n0 = s2.project.undo.length;
					await ctx.page.getByTestId("speed-point-2").dblclick();
					await oneEntry(
						ctx,
						n0,
						"곡선 속도 점 빼기",
						(x) => theClip(x).keyframes?.speed?.length === 4,
						"four points left",
					);
					await ctx.page.getByTestId("speed-curve-preset-none").click();
					const s3 = await wait(
						ctx,
						(x) => !theClip(x).keyframes?.speed,
						"no curve",
					);
					// 사용자 지정 from nothing: three points at 1x; + puts one at the playhead
					await ctx.page.getByTestId("speed-curve-preset-custom").click();
					await wait(
						ctx,
						(x) =>
							theClip(x)
								.keyframes?.speed?.map((k) => k.value)
								.join() === "1,1,1",
						"three 1x points",
					);
					await seek(ctx, 1_000_000);
					n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("speed-curve-add").click();
					await oneEntry(
						ctx,
						n0,
						"곡선 속도 점 넣기",
						(x) => theClip(x).keyframes?.speed?.length === 4,
						"a fourth point at the playhead",
					);
					await ctx.page.getByTestId("speed-curve-preset-none").click();
					await wait(ctx, (x) => !theClip(x).keyframes?.speed, "no curve");
					await ctx.page.getByTestId("speed-mode-normal").click();
					await typeField(ctx, "speed", "1");
					await wait(
						ctx,
						(x) => theClip(x).duration_us === 4_000_000,
						"back to 1x",
					);
					return `점프컷 -> ${d0} µs, middle point down -> ${theClip(s2).duration_us} µs (사용자 지정), point removed, 없음 (${theClip(s3).duration_us} µs), 사용자 지정 + a point at the playhead, back to 1x`;
				},
			},
			{
				id: "segment-speed-effect",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "speed");
					await ctx.page.getByTestId("speed-mode-effect").click();
					assert.equal(
						await ctx.page.locator('[data-testid^="speed-effect-"]').count(),
						7,
						"없음, five effects and 초기화",
					);
					const n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("speed-effect-flash").click();
					const s = await oneEntry(
						ctx,
						n0,
						"속도 효과: 플래시",
						(x) => theClip(x).props.speed_effect === "flash",
						"플래시 with its ramp",
					);
					const c = theClip(s);
					assert.equal(c.keyframes?.speed?.length, 5);
					assert.ok(c.duration_us < 4_000_000, "the ramp shortens the clip");
					// the look: the fast middle is brighter than the start
					await seek(ctx, Math.round(c.duration_us * 0.1));
					await until(async () => (await previewLuma(ctx)) > 0, "a frame");
					const calm = await previewLuma(ctx);
					await seek(ctx, Math.round(c.duration_us * 0.5));
					let last = 0;
					await until(async () => {
						last = await previewLuma(ctx);
						return last > calm + 40;
					}, "the fast middle flashes").catch((e) => {
						throw new Error(
							`${e} (luma ${calm.toFixed(0)} -> ${last.toFixed(0)})`,
						);
					});
					const flash = await previewLuma(ctx);
					await ctx.page.getByTestId("speed-effect-reset").click();
					const s2 = await wait(
						ctx,
						(x) =>
							!("speed_effect" in theClip(x).props) &&
							!theClip(x).keyframes?.speed,
						"no effect, no curve",
					);
					await ctx.page.getByTestId("speed-mode-normal").click();
					await typeField(ctx, "speed", "1");
					await wait(
						ctx,
						(x) => theClip(x).duration_us === 4_000_000,
						"back to 1x",
					);
					return `플래시 -> ${c.duration_us} µs, preview luma ${calm.toFixed(0)} at the start, ${flash.toFixed(0)} in the fast middle; 초기화 (${theClip(s2).duration_us} µs)`;
				},
			},
			{
				id: "segment-blend",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "main");
					const field = ctx.page.getByTestId("field-blend");
					await field.waitFor();
					assert.equal(await field.inputValue(), "normal");
					const n0 = (await snap(ctx)).project.undo.length;
					await field.selectOption("screen");
					await oneEntry(
						ctx,
						n0,
						"혼합 모드 바꾸기",
						(x) => theClip(x).props.blend === "screen",
						"screen",
					);
					await field.selectOption("normal");
					await wait(
						ctx,
						(x) => !("blend" in theClip(x).props),
						"normal again (field cleared)",
					);
					return "혼합 모드 screen, then 기본 (cleared), one entry each";
				},
			},
			{
				id: "segment-adjust",
				async run(ctx) {
					await select(ctx);
					await seek(ctx, 1_000_000);
					await until(
						async () => (await previewColour(ctx)) > 20,
						"the bars drawn in colour",
					);
					const colour = await previewColour(ctx);
					await tab(ctx, "adjust");
					await ctx.page.getByTestId("inspector-adjust").waitFor();
					assert.equal(
						await ctx.page.getByTestId("adjust-reset").isDisabled(),
						true,
					);
					await ctx.page.getByLabel("LUT 파일").setInputFiles({
						name: "gray.cube",
						mimeType: "text/plain",
						buffer: Buffer.from("LUT_3D_SIZE 2\n" + "0.5 0.5 0.5\n".repeat(8)),
					});
					await wait(
						ctx,
						(x) => String(theClip(x).props.lut).startsWith("luts/"),
						"project LUT",
					);
					await until(async () => {
						const v = await previewColour(ctx);
						return v >= 0 && v < 5;
					}, "gray LUT shown");
					await typeField(ctx, "lut_intensity", "35");
					await wait(
						ctx,
						(x) => theClip(x).props.lut_intensity === 0.35,
						"35 percent",
					);
					await ctx.page.getByTestId("lut-remove").click();
					await wait(ctx, (x) => !("lut" in theClip(x).props), "LUT removed");
					await until(
						async () => (await previewColour(ctx)) > 20,
						"colour restored",
					);
					// 15 sliders in three groups
					assert.equal(
						await ctx.page
							.locator(
								'[data-testid="inspector-adjust-basic"] [data-field^="props."]',
							)
							.count(),
						15,
					);
					let n0 = (await snap(ctx)).project.undo.length;
					// CapCut식 ranges: -50..50 shown for the centred ones
					await typeField(ctx, "saturation", "-50");
					await oneEntry(
						ctx,
						n0,
						"채도 바꾸기",
						(x) => theClip(x).props.saturation === -1,
						"saturation -1",
					);
					// shadows go through the per-pixel path of the compositor (a scratch canvas in this Chromium)
					n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "shadows", "10");
					await oneEntry(
						ctx,
						n0,
						"어두운 영역 바꾸기",
						(x) => theClip(x).props.shadows === 0.2,
						"shadows 0.2",
					);
					await until(
						async () => (await previewColour(ctx)) < 6,
						"the preview grey",
					);
					const grey = await previewColour(ctx);
					assert.equal(
						await ctx.page.locator(".preview-head .warn").count(),
						0,
						"no preview error",
					);
					// the one-sided ones read 0..100; grain is drawn too (still no preview error)
					n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "grain", "50");
					await oneEntry(
						ctx,
						n0,
						"입자 바꾸기",
						(x) => theClip(x).props.grain === 0.5,
						"grain 0.5",
					);
					// a keyframe on an adjustment
					n0 = (await snap(ctx)).project.undo.length;
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await ctx.page.getByTestId("kf-brightness").click();
					await oneEntry(
						ctx,
						n0,
						"키프레임 넣기/빼기",
						(x) => theClip(x).keyframes?.brightness?.length === 1,
						"a brightness keyframe",
					);
					// the section's 초기화: values and keyframes, one entry
					n0 = (await snap(ctx)).project.undo.length;
					// the reset is built from the screen's document: wait until it shows the keyframe just made
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await ctx.page.getByTestId("adjust-reset").click();
					await oneEntry(
						ctx,
						n0,
						"조정 초기화",
						(x) =>
							!("saturation" in theClip(x).props) &&
							!("shadows" in theClip(x).props) &&
							!("grain" in theClip(x).props) &&
							!theClip(x).keyframes?.brightness,
						"all adjustments gone",
					);
					await until(
						async () => (await previewColour(ctx)) > 20,
						"colour again",
					);
					// 자동 조정 reads the picture and sets the sliders, one entry
					n0 = (await snap(ctx)).project.undo.length;
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await ctx.page.getByTestId("adjust-auto").click();
					const auto = await oneEntry(
						ctx,
						n0,
						"자동 조정",
						(x) =>
							"exposure" in theClip(x).props ||
							"temperature" in theClip(x).props ||
							"contrast" in theClip(x).props,
						"automatic values",
					);
					const set = Object.keys(theClip(auto).props).filter((k) =>
						["exposure", "contrast", "temperature", "tint"].includes(k),
					);
					assert.equal(
						await ctx.page.getByTestId("adjust-apply-all").isDisabled(),
						true,
						"전체 적용 is off with one picture clip",
					);
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await ctx.page.getByTestId("adjust-reset").click();
					await wait(
						ctx,
						(x) => !set.some((k) => k in theClip(x).props),
						"automatic values reset",
					);
					return `preview colour ${colour.toFixed(1)} -> ${grey.toFixed(1)} with saturation -50 and shadows 10, grain 50, a brightness keyframe, 초기화 (one entry), 자동 조정 set ${set.join(", ")}`;
				},
			},
			{
				id: "keyframe-easing",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "main");
					await seek(ctx, 500_000);
					await ctx.page.getByTestId("kf-opacity").click();
					await wait(
						ctx,
						(x) => theClip(x).keyframes?.opacity?.length === 1,
						"the first opacity keyframe",
					);
					await seek(ctx, 2_000_000);
					await typeField(ctx, "opacity", "50");
					const s = await wait(
						ctx,
						(x) => theClip(x).keyframes?.opacity?.length === 2,
						"the second opacity keyframe",
					);
					const [k0, k1] = theClip(s).keyframes?.opacity ?? [];
					assert.ok(k0 && k1);
					// both diamonds on the selected clip, where the keyframes are
					const pps = await pxPerSecond(ctx.page);
					const clipBox = await seg(ctx.page, clipId).boundingBox();
					const d0 = ctx.page.getByTestId(`kf-mark-${clipId}-${k0.at_us}`);
					const d1 = ctx.page.getByTestId(`kf-mark-${clipId}-${k1.at_us}`);
					await d0.waitFor();
					await d1.waitFor();
					const b0 = await d0.boundingBox();
					assert.ok(clipBox && b0);
					assert.ok(
						Math.abs(
							b0.x + b0.width / 2 - (clipBox.x + (k0.at_us / 1e6) * pps),
						) < 4,
						"the diamond at its keyframe's time",
					);
					// dragged 0.5 s to the right: keyframe.move, one entry
					let n0 = s.project.undo.length;
					await mouseDrag(ctx.page, d0, { dx: pps / 2 });
					const s2 = await oneEntry(
						ctx,
						n0,
						"키프레임 옮기기",
						(x) =>
							Math.abs(
								(theClip(x).keyframes?.opacity?.[0]?.at_us ?? 0) -
									(k0.at_us + 500_000),
							) <=
							2 * frameUs,
						"the first keyframe 0.5 s later",
					);
					const moved = theClip(s2).keyframes?.opacity?.[0];
					assert.ok(moved);
					// right-click: the 키프레임 곡선 menu; 천천히 시작 is one entry
					const dm = ctx.page.getByTestId(`kf-mark-${clipId}-${moved.at_us}`);
					await rightClick(ctx.page, dm);
					await ctx.page.getByTestId("kf-menu").waitFor();
					assert.equal(
						await ctx.page.getByTestId("context-menu").count(),
						0,
						"a diamond's right-click opens its own menu, not the clip's",
					);
					n0 = s2.project.undo.length;
					await ctx.page.getByTestId("menu-item-kf-easing-ease_in").click();
					const s3 = await oneEntry(
						ctx,
						n0,
						"키프레임 곡선: 천천히 시작",
						(x) =>
							theClip(x).keyframes?.opacity?.[0]?.interp === "bezier" &&
							theClip(x).keyframes?.opacity?.[0]?.bezier?.[2] === 1,
						"ease in on the first keyframe",
					);
					await until(
						async () => (await dm.getAttribute("data-easing")) === "ease_in",
						"the diamond shows its curve",
					);
					// 곡선 프리셋 모두 보기: 14 cards, a click applies at once
					await rightClick(ctx.page, dm);
					await ctx.page.getByTestId("menu-item-kf-presets-open").click();
					await ctx.page.getByTestId("kf-presets").waitFor();
					assert.equal(
						await ctx.page.locator('[data-testid^="kf-preset-"]').count(),
						14,
						"14 curve cards",
					);
					n0 = s3.project.undo.length;
					await ctx.page.getByTestId("kf-preset-sine_out").click();
					await oneEntry(
						ctx,
						n0,
						"키프레임 곡선: 사인 아웃",
						(x) =>
							theClip(x).keyframes?.opacity?.[0]?.bezier?.join() ===
							"0.61,1,0.88,1",
						"사인 아웃 on the first keyframe",
					);
					await until(
						async () =>
							(await ctx.page
								.getByTestId("kf-preset-sine_out")
								.getAttribute("aria-pressed")) === "true",
						"the card shows it is the curve",
					);
					await ctx.page.getByTestId("kf-presets-close").click();
					await until(
						async () =>
							(await ctx.page.getByTestId("kf-presets").count()) === 0,
						"the window closed",
					);
					return `diamonds at ${k0.at_us} and ${k1.at_us} µs; dragged to ${moved.at_us}; 천천히 시작; 곡선 프리셋 사인 아웃`;
				},
			},
			{
				id: "keyframe-value-graph",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "main");
					const first = theClip(await snap(ctx)).keyframes?.opacity?.[0];
					assert.ok(first, "the opacity keyframes of keyframe-easing");
					const row = ctx.page.locator(
						`.tl-row:has([data-segment-id="${clipId}"])`,
					);
					const h0 = (await row.boundingBox())?.height ?? 0;
					const dm = ctx.page.getByTestId(`kf-mark-${clipId}-${first.at_us}`);
					await rightClick(ctx.page, dm);
					await ctx.page.getByTestId("menu-item-kf-graph-toggle").click();
					const graph = ctx.page.getByTestId(`value-graph-${clipId}`);
					await graph.waitFor();
					assert.equal(await graph.getAttribute("data-prop"), "opacity");
					await until(
						async () => ((await row.boundingBox())?.height ?? 0) > h0 + 100,
						"the row grows for the graph",
					);
					// the bezier handles of the eased move, one dragged: a custom curve on opacity, one entry
					const handle = ctx.page.getByTestId(
						`value-graph-handle-${first.at_us}-0`,
					);
					await handle.waitFor();
					let n0 = (await snap(ctx)).project.undo.length;
					await mouseDrag(ctx.page, handle, { dx: 10, dy: 25 });
					const s = await oneEntry(
						ctx,
						n0,
						"키프레임 곡선: 사용자 곡선",
						(x) => {
							const k = theClip(x).keyframes?.opacity?.[0];
							return (
								k?.interp === "bezier" &&
								!!k.bezier &&
								k.bezier.join() !== "0.61,1,0.88,1"
							);
						},
						"a custom curve from the handle",
					);
					await until(
						async () => (await dm.getAttribute("data-easing")) === "custom",
						"the diamond shows a custom curve",
					);
					// a keyframe point dragged up: its value, one entry (the playhead moved off it first: its line is grabbable)
					const second = theClip(s).keyframes?.opacity?.[1];
					assert.ok(second);
					await seek(ctx, 3_500_000);
					n0 = s.project.undo.length;
					await mouseDrag(
						ctx.page,
						ctx.page.getByTestId(`value-graph-point-${second.at_us}`),
						{ dx: 0, dy: -20 },
					);
					const s2 = await oneEntry(
						ctx,
						n0,
						"키프레임 값 바꾸기",
						(x) =>
							(theClip(x).keyframes?.opacity?.[1]?.value ?? 0) > second.value,
						"the second keyframe higher",
					);
					// Alt+K hides it again
					await ctx.page.keyboard.press("Alt+KeyK");
					await until(async () => (await graph.count()) === 0, "graph hidden");
					await until(
						async () =>
							Math.abs(((await row.boundingBox())?.height ?? 0) - h0) < 2,
						"the row back to its height",
					);
					return `graph of opacity, row ${h0} px -> taller; handle -> bezier ${theClip(s).keyframes?.opacity?.[0]?.bezier?.join(",")}; second value ${second.value} -> ${theClip(s2).keyframes?.opacity?.[1]?.value}; Alt+K hides it`;
				},
			},
			{
				id: "keyframe-copy-delete",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "main");
					const s0 = await snap(ctx);
					const ks = theClip(s0).keyframes?.opacity ?? [];
					assert.equal(ks.length, 2);
					const [k0, k1] = ks as [(typeof ks)[0], (typeof ks)[0]];
					// < ◇ >: from after the last keyframe, < goes to it, then to the first
					await seek(ctx, 3_000_000);
					await ctx.page.getByTestId("kf-opacity-prev").click();
					await until(
						async () =>
							Math.abs((await playheadUs(ctx)) - k1.at_us) < 2 * frameUs,
						"< to the second keyframe",
					);
					await ctx.page.getByTestId("kf-opacity-prev").click();
					await until(
						async () =>
							Math.abs((await playheadUs(ctx)) - k0.at_us) < 2 * frameUs,
						"< to the first keyframe",
					);
					assert.equal(
						await ctx.page
							.getByTestId("kf-opacity")
							.getAttribute("aria-pressed"),
						"true",
						"◇ is filled on a keyframe",
					);
					// 사본 on the first diamond, Cmd+V at 3 s: one entry with its value and curve (the playhead off the
					// diamond first: its line is grabbable)
					await seek(ctx, 3_000_000);
					await select(ctx);
					const dm = ctx.page.getByTestId(`kf-mark-${clipId}-${k0.at_us}`);
					await rightClick(ctx.page, dm);
					await ctx.page.getByTestId("menu-item-kf-copy").click();
					let n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.keyboard.press("ControlOrMeta+KeyV");
					const s = await oneEntry(
						ctx,
						n0,
						"키프레임 붙여넣기",
						(x) => (theClip(x).keyframes?.opacity?.length ?? 0) === 3,
						"a third keyframe at 3 s",
					);
					const pasted = theClip(s).keyframes?.opacity?.[2];
					assert.equal(pasted?.value, k0.value);
					assert.deepEqual(pasted?.bezier, k0.bezier);
					// a pressed diamond and Delete: that keyframe goes, the clip stays
					const dp = ctx.page.getByTestId(`kf-mark-${clipId}-${pasted?.at_us}`);
					await dp.click();
					await until(
						async () => (await dp.getAttribute("data-picked")) === "true",
						"the diamond picked",
					);
					n0 = s.project.undo.length;
					await ctx.page.keyboard.press("Delete");
					await oneEntry(
						ctx,
						n0,
						"키프레임 삭제",
						(x) => (theClip(x).keyframes?.opacity?.length ?? 0) === 2,
						"two keyframes again, the clip kept",
					);
					// 삭제 from the menu
					await rightClick(
						ctx.page,
						ctx.page.getByTestId(`kf-mark-${clipId}-${k1.at_us}`),
					);
					n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("menu-item-kf-delete").click();
					await oneEntry(
						ctx,
						n0,
						"키프레임 삭제",
						(x) => (theClip(x).keyframes?.opacity?.length ?? 0) === 1,
						"one keyframe left",
					);
					return `< twice to ${k1.at_us} and ${k0.at_us} µs; 사본 + Cmd+V at 3 s (value ${pasted?.value}, same curve); Delete on the pasted diamond; 삭제 from the menu`;
				},
			},
			{
				// the clip's timeline menu (#1168) beside the diamonds' own menu: a right-click on the clip body opens the
				// clip menu and never the keyframe menu; its 값 그래프 item is the same toggle as Alt+K (#1185)
				id: "clip-menu-value-graph",
				async run(ctx) {
					await select(ctx);
					const s0 = await snap(ctx);
					assert.ok(
						Object.values(theClip(s0).keyframes ?? {}).some(
							(c) => c.length > 0,
						),
						"the clip keeps a keyframe from the steps before",
					);
					const graph = ctx.page.getByTestId(`value-graph-${clipId}`);
					assert.equal(await graph.count(), 0, "the graph starts closed");
					const openClipMenu = async () => {
						// the clip body away from the diamond row and the playhead (3 s after the paste): 45% along, a third down
						const box = await seg(ctx.page, clipId).boundingBox();
						assert.ok(box, "the clip has a box");
						await ctx.page.mouse.click(
							box.x + box.width * 0.45,
							box.y + box.height / 3,
							{ button: "right" },
						);
						await ctx.page.getByTestId("context-menu").waitFor();
						assert.equal(
							await ctx.page.getByTestId("kf-menu").count(),
							0,
							"the clip body opens the clip menu, not the keyframe menu",
						);
					};
					await openClipMenu();
					const item = ctx.page.getByTestId("menu-item-value-graph");
					assert.notEqual(await item.getAttribute("aria-disabled"), "true");
					assert.match((await item.innerText()).trim(), /^값 그래프 보기/);
					const n0 = s0.project.undo.length;
					await item.click();
					await graph.waitFor();
					await openClipMenu();
					assert.match(
						(
							await ctx.page.getByTestId("menu-item-value-graph").innerText()
						).trim(),
						/^값 그래프 숨기기/,
					);
					await ctx.page.getByTestId("menu-item-value-graph").click();
					await graph.waitFor({ state: "detached" });
					assert.equal(
						(await snap(ctx)).project.undo.length,
						n0,
						"the graph is a view: no history entry",
					);
					return "clip body right-click: context-menu, no kf-menu; 값 그래프 보기 opens the graph, 값 그래프 숨기기 closes it, no entry";
				},
			},
			{
				// 속도 효과 from the clip's timeline menu (#1185): a submenu of 없음 and the effects, the current one checked
				id: "clip-menu-speed-effect",
				async run(ctx) {
					await select(ctx);
					const openSub = async () => {
						const box = await seg(ctx.page, clipId).boundingBox();
						assert.ok(box, "the clip has a box");
						await ctx.page.mouse.click(
							box.x + box.width * 0.45,
							box.y + box.height / 3,
							{ button: "right" },
						);
						await ctx.page.getByTestId("context-menu").waitFor();
						await ctx.page.getByTestId("menu-item-speed-effect").hover();
						await ctx.page.getByTestId("context-menu-speed-effect").waitFor();
					};
					await openSub();
					assert.equal(
						await ctx.page
							.getByTestId("menu-item-speed-effect-none")
							.getAttribute("aria-checked"),
						"true",
					);
					let n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("menu-item-speed-effect-flash").click();
					const s = await oneEntry(
						ctx,
						n0,
						"속도 효과: 플래시",
						(x) => theClip(x).props.speed_effect === "flash",
						"플래시 on the clip",
					);
					const length = theClip(s).duration_us;
					await openSub();
					assert.equal(
						await ctx.page
							.getByTestId("menu-item-speed-effect-flash")
							.getAttribute("aria-checked"),
						"true",
						"the current effect is checked",
					);
					n0 = s.project.undo.length;
					await ctx.page.getByTestId("menu-item-speed-effect-none").click();
					await oneEntry(
						ctx,
						n0,
						"속도 효과 없애기",
						(x) => theClip(x).props.speed_effect === undefined,
						"the effect taken away",
					);
					return `속도 효과 > 플래시 (length ${length} µs, one entry, checked after), 없음 takes it away (one entry)`;
				},
			},
			{
				id: "ai-restyle",
				async run(ctx) {
					await select(ctx);
					await tab(ctx, "restyle");
					const panel = ctx.page.getByTestId("inspector-restyle");
					await until(
						async () => (await panel.getAttribute("data-state")) !== "loading",
						"the model list",
					);
					assert.equal(await panel.getAttribute("data-state"), "no_provider");
					await ctx.page.getByTestId("restyle-no-provider").waitFor();
					// 35289ea03: the restyle prompt row spans the inspector's content grid at its two allowed width limits.
					for (const limit of ["min", "max"] as const) {
						await reachPaneLimit(ctx.page, "right", limit);
						const fills = await panel.locator(".insp-text").evaluate((el) => {
							const group = el.closest(".insp-group");
							if (!group) return false;
							const a = el.getBoundingClientRect(),
								b = group.getBoundingClientRect();
							return (
								Math.abs(a.left - b.left) <= 1 &&
								Math.abs(a.right - b.right) <= 1
							);
						});
						assert.equal(fills, true, limit);
					}
					assert.equal(
						await ctx.page.getByTestId("restyle-start").isDisabled(),
						true,
					);
					assert.equal(
						await ctx.page.getByTestId("restyle-prompt").isDisabled(),
						true,
					);
					return "AI 화풍: no video_restyle model, the tab says so and its controls are off";
				},
			},
		],
	});
}
