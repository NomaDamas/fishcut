// 조각 애니메이션 (CapCut식, #1167), driven through the screen: a real daemon serves the built app and a real headless
// Chromium works a blank project with a 3 s clip and a text. The 애니메이션 tab's 인/아웃/조합 sub-tabs and preset
// grid (a click applies at once, one entry; 없음 takes it off), on a clip and on a text; the 길이 slider (a drag is
// one entry) and field (clamped to the segment); a combo replacing in and out; and the preview drawing the
// animation (its plan at the same frame changes and an undo brings it back). Judgements read the daemon's document;
// animation.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { frameAtUs } from "@fishcut/core/planner";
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
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface AnimationScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const FPS = 30;
const frameUs = 1_000_000 / FPS;
const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const CANVAS = "[data-testid=preview-canvas]";

async function dragSlider(
	page: Page,
	testId: string,
	from: number,
	to: number,
): Promise<void> {
	await page.getByTestId(testId).scrollIntoViewIfNeeded();
	const box = await page.getByTestId(testId).boundingBox();
	if (!box) throw new Error(`${testId} has no box`);
	const x = (f: number) => box.x + 8 + f * (box.width - 16);
	const y = box.y + box.height / 2;
	await page.mouse.move(x(from), y);
	await page.mouse.down();
	await page.mouse.move(x(to), y, { steps: 12 });
	await page.mouse.up();
}

export async function runAnimationScenario(
	o: AnimationScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const clip = ffmpeg(join(o.workDir, "clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		`testsrc2=s=640x360:r=${FPS}:d=3`,
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
	]);
	let id = "";
	let clipId = "";
	let textId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what);
	const props = (s: Snapshot, segmentId: string) =>
		segments(s.doc).find((x) => x.id === segmentId)?.props ?? {};
	const committed = (ctx: StepContext, n: number, what: string) =>
		wait(
			ctx,
			(x) =>
				x.project.undo.length === n &&
				(x.project as unknown as { gesture: unknown }).gesture === null,
			what,
		);
	const select = async (ctx: StepContext, segmentId: string) => {
		const box = await seg(ctx.page, segmentId).boundingBox();
		assert.ok(box, `${segmentId} has a box`);
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await until(
			async () =>
				(await ctx.page
					.getByTestId("inspector")
					.getAttribute("data-segment-id")) === segmentId,
			`${segmentId} selected`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const openTab = async (ctx: StepContext) => {
		await ctx.page.getByTestId("inspector-tab-animation").click();
		await ctx.page.getByTestId("animation-panel").waitFor();
	};
	const pressed = (ctx: StepContext, testId: string) =>
		ctx.page.getByTestId(testId).getAttribute("aria-pressed");
	const seek = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		await ctx.page.mouse.click(
			ruler.x + (us / 1e6) * (await pxPerSecond(ctx.page)) + 1,
			ruler.y + ruler.height / 2,
		);
		const playhead = await until(async () => {
			const value = await ctx.page
				.getByTestId("playhead")
				.getAttribute("data-time-us");
			const timeUs = Number(value);
			return value !== null && Math.abs(timeUs - us) < 2 * frameUs
				? { timeUs }
				: undefined;
		}, `the playhead at ${us} µs`);
		await ctx.page.mouse.move(5, 5);
		return playhead.timeUs;
	};
	// The editor revision and playhead can settle before the canvas draws. The boxes' hash is set
	// once the drawn frame and its boxes both belong to the screen's current document.
	const planAt = (ctx: StepContext, frame: number) =>
		ctx.page.locator(CANVAS).evaluate((el, expectedFrame) => {
			const { frame, boxesPlan, planHash } = (el as HTMLCanvasElement).dataset;
			return frame === expectedFrame && planHash && boxesPlan === planHash
				? planHash
				: undefined;
		}, String(frame));

	return runScenario({
		name: "animation",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [clip]);
					const s1 = await wait(
						ctx,
						(s) => segments(s.doc).some((x) => x.kind === "video"),
						"the clip",
					);
					clipId = segments(s1.doc).find((x) => x.kind === "video")?.id ?? "";
					await addTextButton(ctx.page);
					const s2 = await wait(
						ctx,
						(s) => segments(s.doc).some((x) => x.kind === "text"),
						"the text",
					);
					textId = segments(s2.doc).find((x) => x.kind === "text")?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					return `blank project, a 3 s clip ${clipId} and a text ${textId}`;
				},
			},
			{
				id: "animation-presets",
				async run(ctx) {
					await select(ctx, clipId);
					await openTab(ctx);
					const subtabs = await ctx.page
						.getByTestId("animation-panel")
						.getByRole("tab")
						.allInnerTexts();
					assert.deepEqual(
						subtabs.map((t) => t.trim()),
						["인", "아웃", "조합"],
					);
					assert.equal(await pressed(ctx, "animation-preset-in-none"), "true");
					// a group of toggle buttons, not a listbox (#1738): an arrow key would add one history entry per step
					const grid = ctx.page
						.getByTestId("animation-panel")
						.getByRole("group", { name: "애니메이션 프리셋" });
					assert.equal(
						await ctx.page
							.getByTestId("animation-panel")
							.getByRole("listbox")
							.count(),
						0,
					);
					const cards = await grid.getByRole("button").count();
					assert.ok(cards >= 6, `a grid of presets (${cards})`);
					const n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("animation-preset-in-rise").click();
					const s1 = await wait(
						ctx,
						(s) => props(s, clipId).animation_in === "rise",
						"in = rise on the clip",
					);
					assert.equal(s1.project.undo.length, n0 + 1, "one entry");
					assert.equal(s1.project.undo.at(-1)?.label, "애니메이션 넣기");
					await until(
						async () =>
							(await pressed(ctx, "animation-preset-in-rise")) === "true",
						"the picked card lit",
					);
					assert.equal(
						await ctx.page.getByTestId("field-animation_in_us").inputValue(),
						"0.5",
						"the length reads 0.5 s",
					);
					// a text has the same tab
					await select(ctx, textId);
					await openTab(ctx);
					await ctx.page.getByTestId("animation-preset-in-fade").click();
					const s2 = await wait(
						ctx,
						(s) => props(s, textId).animation_in === "fade",
						"in = fade on the text",
					);
					assert.equal(s2.project.undo.length, n0 + 2);
					await until(
						async () =>
							(await pressed(ctx, "animation-preset-in-fade")) === "true",
						"the text's fade card selected",
					);
					// 없음 takes it off
					await ctx.page.getByTestId("animation-preset-in-none").click();
					const s3 = await wait(
						ctx,
						(s) => !("animation_in" in props(s, textId)),
						"the text's in removed",
					);
					assert.equal(s3.project.undo.at(-1)?.label, "애니메이션 빼기");
					return `인/아웃/조합 tabs, ${cards} cards; clip in = rise in one entry (${n0} -> ${n0 + 1}), text in = fade, 없음 removed it`;
				},
			},
			{
				id: "animation-length",
				async run(ctx) {
					await select(ctx, clipId);
					await openTab(ctx);
					await ctx.page.getByTestId("slider-animation_in_us").waitFor();
					const n0 = (await snap(ctx)).project.undo.length;
					await dragSlider(ctx.page, "slider-animation_in_us", 0.13, 0.6);
					const s1 = await committed(ctx, n0 + 1, "one entry for the drag");
					const dragged = Number(props(s1, clipId).animation_in_us);
					assert.ok(
						dragged > 1_000_000 && dragged < 2_500_000,
						`the drag lengthened it (${dragged} µs)`,
					);
					const field = ctx.page.getByTestId("field-animation_in_us");
					await until(
						async () => Number(await field.inputValue()) === dragged / 1e6,
						"the duration field to show the committed drag",
					);
					await field.fill("1.2");
					await field.press("Enter");
					const s2 = await wait(
						ctx,
						(s) => props(s, clipId).animation_in_us === 1_200_000,
						"typed 1.2 s",
					);
					assert.equal(s2.project.undo.length, n0 + 2);
					await settledScreen(ctx.page, ctx.daemon, id);
					await field.fill("99");
					await field.press("Enter");
					const s3 = await wait(
						ctx,
						(s) => props(s, clipId).animation_in_us === 3_000_000,
						"clamped to the clip's 3 s",
					);
					return `drag -> ${dragged} µs (one entry), typed 1.2 s, typed 99 s clamped to ${props(s3, clipId).animation_in_us} µs`;
				},
			},
			{
				id: "animation-combo",
				async run(ctx) {
					await select(ctx, clipId);
					await openTab(ctx);
					await ctx.page.getByTestId("animation-tab-combo").click();
					await ctx.page.getByTestId("animation-preset-combo-pulse").click();
					const s1 = await wait(
						ctx,
						(s) =>
							props(s, clipId).animation_combo === "pulse" &&
							!("animation_in" in props(s, clipId)),
						"combo = pulse replaced in",
					);
					await ctx.page.getByTestId("animation-tab-in").click();
					assert.equal(await pressed(ctx, "animation-preset-in-none"), "true");
					await ctx.page.getByTestId("animation-tab-out").click();
					await ctx.page.getByTestId("animation-preset-out-fade").click();
					const s2 = await wait(
						ctx,
						(s) =>
							props(s, clipId).animation_out === "fade" &&
							!("animation_combo" in props(s, clipId)),
						"out = fade replaced the combo",
					);
					// the preview draws it: the plan at 2.9 s differs from the plan without the out animation
					const timeUs = await seek(ctx, 2_900_000);
					const frame = frameAtUs(timeUs, s2.doc.canvas.fps);
					await settledScreen(ctx.page, ctx.daemon, id);
					const withOut = await until(
						() => planAt(ctx, frame),
						`the out animation's plan at frame ${frame}`,
					);
					await ctx.page.getByTestId("undo").click();
					await wait(ctx, (s) => s.hash === s1.hash, "undo to the combo");
					await settledScreen(ctx.page, ctx.daemon, id);
					await until(async () => {
						const plan = await planAt(ctx, frame);
						return plan !== undefined && plan !== withOut;
					}, "the preview's plan changes with the undo");
					await ctx.page.getByTestId("redo").click();
					await wait(ctx, (s) => s.hash === s2.hash, "redo the out");
					await settledScreen(ctx.page, ctx.daemon, id);
					await until(
						async () => (await planAt(ctx, frame)) === withOut,
						"the redo draws the same plan again",
					);
					return `combo pulse replaced in; out fade replaced the combo; the preview plan at 2.9 s follows undo and redo (${withOut.slice(0, 8)})`;
				},
			},
		],
	});
}
