// A trim on the main track through the screen, with a finger and a mouse (#1814): a real daemon serves the built app and a
// real headless Chromium works a project with three pictures on the magnet main track, the middle one bound to script
// words. A finger on the edge of a clip that is not selected only selects it (CapCut mobile), then trims; a finger
// drag that starts there changes nothing. A mouse drag shortening the clip before the bound one is taken and leaves a
// gap (the magnet cannot pull the bound one), and the edit band says so once the drag is let go; 오른쪽 지우기 leaves
// that gap too, without a warning. The same
// touch check runs in the phone layout. Judgements read the daemon's document; touch-trim.e2e.test.ts maps the steps to
// feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { CDPSession } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	cli,
	createProject,
	importAndInsert,
	mouseDrag,
	pxPerSecond,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface TouchTrimScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

function picture(dir: string, name: string, colour: string): string {
	const out = join(dir, name);
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`color=c=${colour}:s=320x240`,
		"-frames:v",
		"1",
		out,
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const mainOf = (doc: VideoDocument): Segment[] =>
	[...(doc.tracks.find((t) => t.main)?.segments ?? [])].sort(
		(a, b) => a.at_us - b.at_us,
	);

/** One finger: down at (x, y), `steps` moves to x + dx, up. The browser makes pointer events (`touch`) from them. */
async function touchDrag(
	cdp: CDPSession,
	x: number,
	y: number,
	dx: number,
	steps = 10,
): Promise<void> {
	const point = (px: number) => [{ x: px, y, id: 1 }];
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: point(x),
	});
	for (let i = 1; i <= steps; i++)
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: point(x + (dx * i) / steps),
		});
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [],
	});
}

export async function runTouchTrimScenario(
	o: TouchTrimScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const files = [
		picture(o.workDir, "touch-a.png", "0xcc3333"),
		picture(o.workDir, "touch-b.png", "0x33cc33"),
		picture(o.workDir, "touch-c.png", "0x3333cc"),
	];
	let id = "";
	let dir = "";
	let ids: string[] = [];
	let cdp: CDPSession | undefined;
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: Parameters<typeof untilDaemon>[2], what: string) =>
		untilDaemon(o.daemon, id, ok, what);
	/** The centre of a clip's trim edge on the screen. */
	const edge = async (ctx: StepContext, clip: string, end: "start" | "end") => {
		const box = await ctx.page.getByTestId(`trim-${end}-${clip}`).boundingBox();
		assert.ok(box, `${clip}'s ${end} edge has a box`);
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	const selectedNow = (ctx: StepContext, clip: string) =>
		seg(ctx.page, clip).getAttribute("aria-selected");
	/** Quiet time for the screen to act on a press that should do nothing, then the daemon's state. */
	const afterQuiet = async (ctx: StepContext) => {
		await ctx.page.waitForTimeout(500);
		await settledScreen(ctx.page, ctx.daemon, id);
		return snap();
	};
	const touch = async (ctx: StepContext) => {
		if (!cdp) {
			cdp = await ctx.page.context().newCDPSession(ctx.page);
			await cdp.send("Emulation.setTouchEmulationEnabled", {
				enabled: true,
				maxTouchPoints: 1,
			});
		}
		return cdp;
	};

	return runScenario({
		name: "touch-trim",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					const made = await createProject(ctx, "");
					id = made.id;
					dir = made.path;
					await importAndInsert(ctx.page, files);
					const s = await wait(
						(x) => mainOf(x.doc).length === 3,
						"three pictures on the main track",
					);
					ids = mainOf(s.doc).map((x) => x.id);
					const middle = ids[1];
					assert.ok(middle);
					// the middle one is bound to a word, so the magnet cannot pull it
					const bound = await cli(ctx.daemon, [
						"--project",
						dir,
						"apply",
						JSON.stringify([
							{
								type: "script.set",
								params: {
									lines: [
										{
											id: "l1",
											text: "하나 둘",
											words: [
												{ id: "w1", text: "하나" },
												{ id: "w2", text: "둘" },
											],
										},
									],
								},
							},
							{
								type: "segment.set_anchors",
								params: {
									segment_id: middle,
									start: { word_id: "w2", edge: "start", offset_us: 0 },
								},
							},
						]),
					]);
					assert.equal(bound.code, 0, bound.stderr || bound.stdout);
					const after = await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						mainOf(after.doc).find((x) => x.id === middle)?.anchors?.start
							?.word_id,
						"w2",
					);
					await ctx.page.getByTestId("zoom-fit").click();
					return `three pictures ${ids.join(", ")} on the magnet main track, ${middle} bound to a word`;
				},
			},
			{
				id: "touch-edge-selects-first",
				async run(ctx) {
					const [a, , c] = ids;
					assert.ok(a && c);
					const finger = await touch(ctx);
					await ctx.page.keyboard.press("Escape");
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					assert.notEqual(
						await selectedNow(ctx, c),
						"true",
						"nothing selected",
					);
					const pps = await pxPerSecond(ctx.page);
					const e0 = await edge(ctx, c, "end");
					// a finger dragged from the edge of a clip that is not selected: no trim, no history entry, not selected
					await touchDrag(finger, e0.x, e0.y, -0.4 * pps);
					const idle = await afterQuiet(ctx);
					assert.equal(idle.hash, before.hash, "the document is the same");
					assert.equal(idle.project.undo.length, before.project.undo.length);
					assert.notEqual(
						await selectedNow(ctx, c),
						"true",
						"still not selected",
					);
					// a tap on the edge selects the clip
					await touchDrag(finger, e0.x, e0.y, 0, 1);
					await until(
						async () => (await selectedNow(ctx, c)) === "true",
						`${c} selected by the tap`,
					);
					const tapped = await afterQuiet(ctx);
					assert.equal(tapped.hash, before.hash, "a tap changes nothing");
					// now the same drag trims it, as one entry
					const e1 = await edge(ctx, c, "end");
					await touchDrag(finger, e1.x, e1.y, -0.4 * pps);
					const done = await wait(
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the end trim to commit",
					);
					assert.equal(done.project.undo.at(-1)?.label, "끝 다듬기");
					const was = mainOf(before.doc).find((x) => x.id === c);
					const now = mainOf(done.doc).find((x) => x.id === c);
					assert.ok(
						(now?.duration_us ?? 0) < (was?.duration_us ?? 0),
						`${c} is shorter: ${was?.duration_us} -> ${now?.duration_us} µs`,
					);
					return `a finger drag on ${c}'s edge did nothing and a tap selected it; the next drag trimmed it ${was?.duration_us} -> ${now?.duration_us} µs`;
				},
			},
			{
				id: "mouse-trim-before-bound-warns",
				async run(ctx) {
					const [a, b] = ids;
					assert.ok(a && b);
					await ctx.page.keyboard.press("Escape");
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const pps = await pxPerSecond(ctx.page);
					// the mouse trims at once, selected or not: shortening a leaves a gap before the bound ${b}
					await mouseDrag(ctx.page, ctx.page.getByTestId(`trim-end-${a}`), {
						dx: -0.5 * pps,
					});
					const done = await wait(
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the end trim to commit",
					);
					assert.equal(done.project.undo.at(-1)?.label, "끝 다듬기");
					const clipA = mainOf(done.doc).find((x) => x.id === a);
					const clipB = mainOf(done.doc).find((x) => x.id === b);
					const wasB = mainOf(before.doc).find((x) => x.id === b);
					assert.ok(clipA && clipB && wasB);
					assert.equal(clipB.at_us, wasB.at_us, "the bound clip stays");
					const gap = clipB.at_us - (clipA.at_us + clipA.duration_us);
					assert.ok(gap > 0, `a gap before ${b}: ${gap} µs`);
					const band = ctx.page.getByTestId("edit-error");
					await band.waitFor();
					const text = (await band.textContent()) ?? "";
					assert.ok(
						text.includes("틈이 남았습니다") &&
							text.includes("단어에 묶인 조각이라 자석이 당기지 않습니다"),
						`the band says a gap was left: ${text}`,
					);
					// the band stays for this step's screenshot; the next step closes it
					return `the drag was taken: ${a} ends ${gap} µs before the bound ${b}, and the band said "${text}"`;
				},
			},
			{
				id: "delete-right-leaves-the-gap",
				async run(ctx) {
					const [a, b] = ids;
					assert.ok(a && b);
					const warned = ctx.page.getByTestId("edit-error-close");
					if (await warned.isVisible()) await warned.click();
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const clipA = mainOf(before.doc).find((x) => x.id === a);
					const clipB = mainOf(before.doc).find((x) => x.id === b);
					assert.ok(clipA && clipB);
					// the playhead in the middle of a, a selected: 오른쪽 지우기 trims to it and b stays where its word is
					const box = await seg(ctx.page, a).boundingBox();
					assert.ok(box);
					await ctx.page.mouse.click(
						box.x + box.width / 2,
						box.y + box.height / 2,
					);
					await until(
						async () => (await selectedNow(ctx, a)) === "true",
						`${a} selected`,
					);
					const ruler = await ctx.page
						.getByTestId("timeline-ruler")
						.boundingBox();
					assert.ok(ruler);
					const pps = await pxPerSecond(ctx.page);
					await ctx.page.mouse.click(
						ruler.x + ((clipA.at_us + clipA.duration_us / 2) / 1e6) * pps,
						ruler.y + ruler.height / 2,
					);
					await ctx.page.getByTestId("delete-right").click();
					const done = await wait(
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"오른쪽 지우기 to commit",
					);
					assert.equal(done.project.undo.at(-1)?.label, "오른쪽 지우기");
					const nowA = mainOf(done.doc).find((x) => x.id === a);
					const nowB = mainOf(done.doc).find((x) => x.id === b);
					assert.ok(
						(nowA?.duration_us ?? 0) < clipA.duration_us,
						"a is shorter",
					);
					assert.equal(nowB?.at_us, clipB.at_us, "the bound clip stays");
					return `오른쪽 지우기 shortened ${a} ${clipA.duration_us} -> ${nowA?.duration_us} µs and ${b} stayed at ${nowB?.at_us} µs`;
				},
			},
			{
				id: "touch-edge-selects-first-on-a-phone",
				async run(ctx) {
					const [a] = ids;
					assert.ok(a);
					const finger = await touch(ctx);
					await ctx.page.setViewportSize({ width: 390, height: 844 });
					await ctx.page.keyboard.press("Escape");
					await ctx.page
						.getByTestId("zoom-fit")
						.click()
						.catch(() => undefined);
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					await seg(ctx.page, a).waitFor();
					assert.notEqual(
						await selectedNow(ctx, a),
						"true",
						"nothing selected",
					);
					const e0 = await edge(ctx, a, "end");
					await touchDrag(finger, e0.x, e0.y, -12);
					const idle = await afterQuiet(ctx);
					assert.equal(idle.hash, before.hash, "the document is the same");
					assert.equal(idle.project.undo.length, before.project.undo.length);
					await touchDrag(finger, e0.x, e0.y, 0, 1);
					await until(
						async () => (await selectedNow(ctx, a)) === "true",
						`${a} selected by the tap on a phone`,
					);
					return `at 390 px a finger drag from ${a}'s edge changed nothing and a tap selected it`;
				},
			},
		],
	});
}
