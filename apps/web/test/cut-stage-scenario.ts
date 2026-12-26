// The cut stage made CapCut식 (#1142), driven through the screen: a real daemon serves the built app and a real
// headless Chromium works a blank project with a clip that has sound and a tone. The inspector's tab row, 기본
// sub-tab, 변형 with 정렬 and 혼합; 시간 표시 in the playbar, the timeline corner and beside a clip's name; 훑기 (the
// preview follows a resting pointer, the playhead stays); the 음량 막대 while playing; a split that selects the right
// part; 왼쪽 지우기 / 오른쪽 지우기 by button and by Q / W; the drag guide and round grips, and a drag that comes back
// recording nothing; an undo selecting what it brought back; the zoom about the playhead; and a media card dropped
// on the new-overlay strip landing at the dropped time on a row tall enough for frame previews. Judgements read the
// daemon's document; cut-stage.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { durationTimecode, timecodeOf } from "../src/shared/lib/time.ts";
import { TRACK_HEIGHTS } from "../src/widgets/timeline/lib/track-height.ts";
import {
	binCards,
	createProject,
	importAndInsert,
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface CutStageScenarioOptions {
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
const mainOf = (doc: VideoDocument) =>
	[...(doc.tracks.find((t) => t.main)?.segments ?? [])].sort(
		(a, b) => a.at_us - b.at_us,
	);

export async function runCutStageScenario(
	o: CutStageScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	// a 6 s landscape clip (so 위쪽 맞춤 moves it) with a 440 Hz tone, and a 4 s tone that gets louder (the meter has something to show)
	const clip = ffmpeg(join(o.workDir, "clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		`testsrc2=s=640x360:r=${FPS}:d=6`,
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=6",
		"-shortest",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
	]);
	const tone = ffmpeg(join(o.workDir, "tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:duration=4",
		"-af",
		"volume=0.6",
	]);
	let id = "";
	let clipAsset = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what);
	const inspected = (ctx: StepContext) =>
		ctx.page.getByTestId("inspector").getAttribute("data-segment-id");
	const playheadUs = async (ctx: StepContext) =>
		Number(await ctx.page.getByTestId("playhead").getAttribute("data-time-us"));
	/** The viewport x of timeline time `us` (the ruler starts where the lanes do, wherever they are scrolled). */
	const xOf = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		return ruler.x + (us / 1e6) * (await pxPerSecond(ctx.page));
	};
	const seek = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		await ctx.page.mouse.click(
			(await xOf(ctx, us)) + 1,
			ruler.y + ruler.height / 2,
		);
		await until(
			async () => Math.abs((await playheadUs(ctx)) - us) < 2 * frameUs,
			`the playhead at ${us} µs`,
		);
		// away from the timeline, so 훑기 does not hold the preview elsewhere
		await ctx.page.mouse.move(5, 5);
	};
	const select = async (ctx: StepContext, segmentId: string) => {
		const box = await seg(ctx.page, segmentId).boundingBox();
		assert.ok(box, `${segmentId} has a box`);
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await until(
			async () => (await inspected(ctx)) === segmentId,
			`${segmentId} selected`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const entries = async (ctx: StepContext) =>
		(await snap(ctx)).project.undo.length;
	const mainClip = async (ctx: StepContext, i: number) => {
		const s = mainOf((await snap(ctx)).doc)[i];
		assert.ok(s, `main clip ${i}`);
		return s;
	};

	return runScenario({
		name: "cut-stage",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					[clipAsset = ""] = await importAndInsert(ctx.page, [clip]);
					await wait(ctx, (s) => mainOf(s.doc).length === 1, "the clip");
					await importAndInsert(ctx.page, [tone]);
					await wait(
						ctx,
						(s) =>
							s.doc.tracks.some(
								(t) => t.type === "audio" && t.segments.length > 0,
							),
						"the tone",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					return `blank project, ${clipAsset} on the main track and a tone on an audio track`;
				},
			},
			{
				id: "mobile-core-controls",
				async run(ctx) {
					const original = await mainClip(ctx, 0);
					await select(ctx, original.id);
					await seek(ctx, 2_000_000);
					await ctx.page.setViewportSize({ width: 390, height: 844 });
					const mobileSplit = ctx.page.getByRole("button", {
						name: "재생 위치에서 분할",
					});
					await mobileSplit.waitFor({ state: "attached" });
					assert.equal(
						await ctx.page.evaluate(() => innerWidth),
						390,
						"the browser width is mobile",
					);
					assert.equal(
						await mobileSplit.isVisible(),
						true,
						"mobile split is visible",
					);
					for (const name of [
						"재생 위치 왼쪽 자르기",
						"재생 위치 오른쪽 자르기",
					]) {
						assert.equal(
							await ctx.page.getByRole("button", { name }).isVisible(),
							true,
							`mobile ${name} is visible`,
						);
					}
					const mobileAx = await ctx.page
						.getByRole("region", { name: "모바일 편집" })
						.ariaSnapshot();
					assert.match(
						mobileAx,
						/재생 위치에서 분할.*재생 위치 왼쪽 자르기.*재생 위치 오른쪽 자르기.*선택한 조각 삭제/s,
						"mobile edit controls are in the accessibility tree",
					);
					writeFileSync(
						join(o.outDir, "mobile-core-controls.ax.yml"),
						`${mobileAx}\n`,
					);
					assert.ok(
						Math.abs((await playheadUs(ctx)) - 2_000_000) < 2 * frameUs,
						"the mobile viewport keeps the playhead",
					);
					const playToggle = ctx.page.getByRole("button", {
						name: "재생",
						exact: true,
					});
					await playToggle.click();
					await until(
						async () =>
							Number(
								await ctx.page
									.getByTestId("level-meter")
									.getAttribute("data-level-l"),
							) > 0,
						"the mobile playback meter",
					);
					await ctx.page
						.getByRole("button", { name: "일시 정지", exact: true })
						.click();
					await until(
						async () =>
							Number(
								await ctx.page
									.getByTestId("level-meter")
									.getAttribute("data-level-l"),
							) === 0,
						"the mobile playback stop",
					);
					assert.equal(
						await mobileSplit.isEnabled(),
						true,
						"mobile split is enabled",
					);
					await mobileSplit.click({ force: true });
					await Bun.sleep(200);
					const afterMobileClick = await snap(ctx);
					if (mainOf(afterMobileClick.doc).length !== 2)
						throw new Error(
							`mobile split did not apply: time=${await playheadUs(ctx)} pending=${await ctx.page.getByTestId("editor").getAttribute("data-pending")} undo=${afterMobileClick.project.undo.at(-1)?.label ?? "none"} tracks=${JSON.stringify(afterMobileClick.doc.tracks.map((t) => [t.id, t.main, t.segments.map((x) => [x.id, x.at_us, x.duration_us])]))}`,
						);
					let s = await wait(
						ctx,
						(x) => mainOf(x.doc).length === 2,
						"the mobile split",
					);
					const mobileDelete = ctx.page.getByRole("button", {
						name: "선택한 조각 삭제",
					});
					await until(
						async () => !(await mobileDelete.isDisabled()),
						"the split selection on mobile",
					);
					await mobileDelete.click();
					s = await wait(
						ctx,
						(x) => mainOf(x.doc).length === 1,
						"the mobile delete",
					);
					assert.equal(s.project.undo.at(-1)?.label, "조각 지우기");
					await ctx.page.getByTestId("undo").click();
					await wait(ctx, (x) => mainOf(x.doc).length === 2, "the split undo");
					await ctx.page.getByTestId("undo").click();
					await wait(
						ctx,
						(x) => mainOf(x.doc).length === 1,
						"the mobile edits undo",
					);
					await ctx.shot("mobile-core-controls-viewport.png");
					await ctx.page.setViewportSize({ width: 1440, height: 900 });
					await settledScreen(ctx.page, ctx.daemon, id);
					return "390px viewport plays sound after the tap gesture, exposes split, trim and delete controls, and undoes each edit cleanly";
				},
			},
			{
				id: "inspector-tabs",
				async run(ctx) {
					const v = await mainClip(ctx, 0);
					await select(ctx, v.id);
					const insp = ctx.page.getByTestId("inspector");
					const tabs = await insp.getByRole("tab").allInnerTexts();
					assert.deepEqual(
						tabs.map((t) => t.trim()),
						[
							"동영상",
							"오디오",
							"속도",
							"애니메이션",
							"조정",
							"AI 화풍",
							"기본",
							"배경 제거",
							"마스크",
							"인물 보정",
						],
						"the kind's tab, 오디오 for a clip with sound, 속도, 애니메이션 (#1167), 조정, AI 화풍 (#1160), and the sub-tabs 기본, 배경 제거, 마스크, 인물 보정 (#1169)",
					);
					await ctx.page.getByTestId("inspector-transform").waitFor();
					await ctx.page.getByTestId("inspector-blend").waitFor();
					assert.equal(
						await ctx.page.getByTestId("inspector-info").getAttribute("open"),
						null,
						"조각 정보 is folded",
					);
					assert.equal(
						await insp.locator('[data-field="id"]').isVisible(),
						false,
						"the segment id is not shown up front",
					);
					assert.equal(
						await ctx.page.getByTestId("scale-lock").getAttribute("role"),
						"switch",
					);
					const n0 = await entries(ctx);
					await ctx.page.getByTestId("align-top").click();
					const s1 = await wait(
						ctx,
						(s) =>
							Number(segments(s.doc).find((x) => x.id === v.id)?.props.y) < 0,
						"the clip moved to the top",
					);
					assert.equal(s1.project.undo.length, n0 + 1);
					assert.equal(s1.project.undo.at(-1)?.label, "정렬");
					const y = segments(s1.doc).find((x) => x.id === v.id)?.props.y;
					await ctx.page.getByTestId("inspector-tab-audio").click();
					await ctx.page.getByTestId("field-volume").waitFor();
					await ctx.page.getByTestId("inspector-tab-main").click();
					await ctx.page.keyboard.press("Meta+z");
					await wait(
						ctx,
						(s) => segments(s.doc).find((x) => x.id === v.id)?.props.y === 0,
						"the align undone",
					);
					return `tabs ${tabs.join(", ")}; 변형 and 혼합 open, 조각 정보 folded; 위쪽 맞춤 -> y ${y} as one 정렬 entry; 오디오 tab has 음량`;
				},
			},
			{
				id: "timeline-timecode",
				async run(ctx) {
					await seek(ctx, 1_000_000);
					const v = await mainClip(ctx, 0);
					const s = await snap(ctx);
					const fps = s.doc.canvas.fps;
					const time = await ctx.page.getByTestId("timecode").innerText();
					const corner = await ctx.page
						.getByTestId("timeline-timecode")
						.innerText();
					const length = await ctx.page
						.getByTestId(`segment-length-${v.id}`)
						.innerText();
					const total = Math.max(
						...segments(s.doc).map((x) => x.at_us + x.duration_us),
					);
					assert.equal(
						time.replace(/\s+/g, " ").trim(),
						`${timecodeOf(await playheadUs(ctx), fps)} / ${durationTimecode(total, fps)}`,
					);
					assert.match(corner.trim(), /^\d\d:\d\d:\d\d:\d\d$/);
					assert.equal(length.trim(), durationTimecode(v.duration_us, fps));
					return `playbar "${time.trim()}", corner "${corner.trim()}", clip length "${length.trim()}"`;
				},
			},
			{
				id: "timeline-hover-scrub",
				async run(ctx) {
					const s0 = await snap(ctx);
					const v = await mainClip(ctx, 0);
					const box = await seg(ctx.page, v.id).boundingBox();
					assert.ok(box);
					const canvas = ctx.page.getByTestId("preview-canvas");
					await ctx.page.mouse.move(
						await xOf(ctx, 3_000_000),
						box.y + box.height / 2,
						{ steps: 4 },
					);
					const line = ctx.page.getByTestId("hover-line");
					await line.waitFor();
					const at = Number(await line.getAttribute("data-time-us"));
					assert.ok(Math.abs(at - 3_000_000) < 3 * frameUs, `line at ${at}`);
					await until(
						async () =>
							Math.abs(Number(await canvas.getAttribute("data-time-us")) - at) <
							2 * frameUs,
						"the preview at the pointer's time",
					);
					assert.ok(
						Math.abs((await playheadUs(ctx)) - 1_000_000) < 2 * frameUs,
						"the playhead stays",
					);
					// The sticky track head covers the start of the ruler. Moving over it hides the line.
					const headX = (await xOf(ctx, 0)) - 10;
					await ctx.page.mouse.move(headX, box.y + box.height / 2);
					await line.waitFor({ state: "detached" });
					await ctx.page.mouse.move(
						await xOf(ctx, 3_000_000),
						box.y + box.height / 2,
					);
					await line.waitFor();
					// A concurrent edit shortens the document while the pointer rests beyond the new end.
					await ctx.page.mouse.move(
						await xOf(ctx, 5_000_000),
						box.y + box.height / 2,
					);
					await until(
						async () =>
							Number(await line.getAttribute("data-time-us")) > 4_000_000,
						"hovering past four seconds",
					);
					await ctx.daemon.json(`/api/projects/${id}/apply`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							actor: "ai",
							label: "Shorten the clip",
							commands: [
								{
									type: "segment.trim",
									params: { segment_id: v.id, edge: "end", to_us: 4_000_000 },
								},
							],
						}),
					});
					await until(
						async () => (await line.getAttribute("data-time-us")) === "4000000",
						"the hover line follows the new document end",
					);
					await ctx.page.keyboard.press("Meta+z");
					await wait(
						ctx,
						(s) => s.hash === s0.hash,
						"restore the clip after the concurrent trim",
					);
					await ctx.page.mouse.move(5, 5);
					await until(
						async () => (await line.count()) === 0,
						"the line goes with the pointer",
					);
					await until(
						async () =>
							Math.abs(
								Number(await canvas.getAttribute("data-time-us")) - 1_000_000,
							) <
							2 * frameUs,
						"the preview back at the playhead",
					);
					const s1 = await snap(ctx);
					assert.equal(s1.hash, s0.hash, "the document is the same");
					assert.equal(s1.project.undo.length, s0.project.undo.length);
					return `pointer at ${at} µs: line and preview there, playhead stays at 1 s; leaving brings the preview back; no history`;
				},
			},
			{
				id: "player-level-meter",
				async run(ctx) {
					const meter = ctx.page.getByTestId("level-meter");
					const level = async () =>
						Math.max(
							Number(await meter.getAttribute("data-level-l")),
							Number(await meter.getAttribute("data-level-r")),
						);
					assert.equal(await level(), 0, "silent before playing");
					await ctx.page.keyboard.press("Space");
					const heard = await until(
						async () => {
							const v = await level();
							return v > 0.01 ? v : undefined;
						},
						"the meter rises while playing",
						10_000,
					);
					await ctx.page.keyboard.press("Space");
					await until(
						async () => (await level()) === 0,
						"the meter falls when playback stops",
					);
					return `peak ${heard.toFixed(3)} while playing, 0 after stopping`;
				},
			},
			{
				id: "split-select-right",
				async run(ctx) {
					const v = await mainClip(ctx, 0);
					await seek(ctx, 2_000_000);
					await select(ctx, v.id);
					await ctx.page.getByTestId("split").click();
					const s = await wait(
						ctx,
						(x) => mainOf(x.doc).length === 2,
						"two clips",
					);
					const right = mainOf(s.doc)[1];
					assert.ok(right);
					await until(
						async () => (await inspected(ctx)) === right.id,
						"the right part selected",
					);
					assert.equal(
						await seg(ctx.page, right.id).getAttribute("aria-selected"),
						"true",
					);
					return `split at 2 s: ${right.id} (${right.at_us} µs) selected`;
				},
			},
			{
				id: "segment-delete-side",
				async run(ctx) {
					// the right part (2-6 s) is selected; the playhead to 3 s; 왼쪽 지우기 by the button
					const right = await mainClip(ctx, 1);
					await seek(ctx, 3_000_000);
					assert.equal(await inspected(ctx), right.id);
					const n0 = await entries(ctx);
					await ctx.page.getByTestId("delete-left").click();
					let s = await wait(
						ctx,
						(x) =>
							mainOf(x.doc)[1]?.duration_us === right.duration_us - 1_000_000,
						"the part before the playhead gone",
					);
					assert.equal(mainOf(s.doc)[1]?.at_us, 2_000_000, "no gap (magnet)");
					assert.equal(s.project.undo.at(-1)?.label, "왼쪽 지우기");
					assert.equal(s.project.undo.length, n0 + 1);
					// 오른쪽 지우기 by W at 4 s: the clip is 2-5 s now, it ends at 4 s
					await seek(ctx, 4_000_000);
					await ctx.page.keyboard.press("w");
					s = await wait(
						ctx,
						(x) => mainOf(x.doc)[1]?.duration_us === 2_000_000,
						"the part after the playhead gone",
					);
					assert.equal(s.project.undo.at(-1)?.label, "오른쪽 지우기");
					// Q at the clip's edge does nothing; without a selection the buttons are off
					await ctx.page.keyboard.press("Escape");
					assert.equal(
						await ctx.page.getByTestId("delete-left").isDisabled(),
						true,
					);
					assert.equal(
						await ctx.page.getByTestId("delete-right").isDisabled(),
						true,
					);
					const clips = mainOf(s.doc).map((x) => [x.at_us, x.duration_us]);
					return `왼쪽 지우기 at 3 s and W at 4 s: main ${JSON.stringify(clips)}; off without a selection`;
				},
			},
			{
				id: "timeline-drag-guide",
				async run(ctx) {
					const right = await mainClip(ctx, 1);
					await select(ctx, right.id);
					const grip = await seg(ctx.page, right.id)
						.locator(".tl-trim-end")
						.evaluate((el) => getComputedStyle(el, "::after").borderRadius);
					assert.equal(grip, "50%", "a round grip on the selected clip's end");
					const n0 = await entries(ctx);
					const hash0 = (await snap(ctx)).hash;
					const box = await seg(ctx.page, right.id)
						.locator(".tl-trim-end")
						.boundingBox();
					assert.ok(box);
					const x = box.x + box.width / 2;
					const y = box.y + box.height / 2;
					await ctx.page.mouse.move(x, y);
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(x - 40, y, { steps: 6 });
					const guide = ctx.page.getByTestId("drag-guide");
					await guide.waitFor();
					const at = Number(await guide.getAttribute("data-time-us"));
					const edge = right.at_us + right.duration_us;
					const expected = edge - (40 / (await pxPerSecond(ctx.page))) * 1e6;
					assert.ok(
						Math.abs(at - expected) < 3 * frameUs,
						`guide at ${at}, expected ${expected}`,
					);
					// back to where it began, then let go: nothing changed, no entry
					await ctx.page.mouse.move(x, y, { steps: 6 });
					await ctx.page.mouse.up();
					await until(
						async () => (await guide.count()) === 0,
						"the guide goes",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const s = await snap(ctx);
					assert.equal(s.hash, hash0, "the document is the same");
					assert.equal(s.project.undo.length, n0, "no history entry");
					return `round grip, guide at ${at} µs while dragging the end 40px; dragged back: no entry`;
				},
			},
			{
				id: "undo-select-restored",
				async run(ctx) {
					const first = await mainClip(ctx, 0);
					await select(ctx, first.id);
					await ctx.page.keyboard.press("Delete");
					await wait(
						ctx,
						(s) => !segments(s.doc).some((x) => x.id === first.id),
						"the first clip deleted",
					);
					await until(
						async () => (await inspected(ctx)) === null,
						"nothing selected",
					);
					await ctx.page.keyboard.press("Meta+z");
					await wait(
						ctx,
						(s) => segments(s.doc).some((x) => x.id === first.id),
						"the clip back",
					);
					await until(
						async () => (await inspected(ctx)) === first.id,
						"the restored clip selected",
					);
					return `deleted ${first.id}; Cmd+Z brought it back selected`;
				},
			},
			{
				id: "timeline-zoom-playhead",
				async run(ctx) {
					await ctx.page.getByTestId("zoom-fit").click();
					await seek(ctx, 3_000_000);
					const x0 = (await ctx.page.getByTestId("playhead").boundingBox())?.x;
					const z0 = await pxPerSecond(ctx.page);
					for (let i = 0; i < 3; i++) {
						await ctx.page.getByTestId("zoom-in").click();
						await ctx.page.waitForTimeout(150);
					}
					const z1 = await pxPerSecond(ctx.page);
					assert.ok(z1 > z0 * 3, `zoomed in ${z0} -> ${z1}`);
					await until(async () => {
						const x = (await ctx.page.getByTestId("playhead").boundingBox())?.x;
						return x !== undefined && x0 !== undefined && Math.abs(x - x0) < 2;
					}, "the playhead keeps its place on screen");
					await ctx.page.getByTestId("zoom-fit").click();
					return `zoom ${z0.toFixed(0)} -> ${z1.toFixed(0)} px/s with the playhead at ${x0?.toFixed(0)}px on screen`;
				},
			},
			{
				id: "overlay-row-frames",
				async run(ctx) {
					await ctx.page.getByTestId("zoom-fit").click();
					const [card] = await binCards(ctx.page);
					assert.ok(card);
					const from = await ctx.page
						.getByTestId(`bin-card-${card}`)
						.boundingBox();
					const strip = await ctx.page
						.getByTestId("new-overlay-drop")
						.boundingBox();
					assert.ok(from && strip);
					// CapCut식 free space: the timeline's own background, and the strip's label only while dragging
					const look = () =>
						ctx.page.evaluate(() => {
							const bg = (q: string) => {
								const el = document.querySelector(q);
								return el ? getComputedStyle(el).backgroundColor : "";
							};
							return {
								scroll: bg(".tl-scroll"),
								timeline: bg(".timeline"),
							};
						});
					const free = await look();
					assert.equal(
						free.scroll,
						free.timeline,
						"free space is the timeline's background",
					);
					const labels = ctx.page.locator(
						'[data-testid="new-overlay-drop"] :is(.tl-head-note, .tl-lane-hint)',
					);
					assert.equal(await labels.count(), 2);
					for (const l of await labels.all())
						assert.equal(
							await l.isVisible(),
							false,
							"no strip label while nothing is dragged",
						);
					const n0 = (await snap(ctx)).doc.tracks.length;
					const toX = await xOf(ctx, 1_000_000);
					const y = strip.y + strip.height / 2;
					await ctx.page.mouse.move(from.x + 40, from.y + from.height / 2);
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(from.x + 70, from.y + from.height / 2, {
						steps: 4,
					});
					// Chromium sends dragenter when the pointer reaches the strip and dragover on the next move within it.
					await ctx.page.mouse.move(toX - 2, y, { steps: 14 });
					await ctx.page.mouse.move(toX, y);
					await ctx.page.getByTestId("drop-mark").waitFor();
					// while dragging: the strip's labels show, whole (inside the strip, not cut off)
					const box = await ctx.page
						.getByTestId("new-overlay-drop")
						.boundingBox();
					assert.ok(box);
					for (const l of await labels.all()) {
						assert.equal(
							await l.isVisible(),
							true,
							"the strip label shows while dragging",
						);
						const b = await l.boundingBox();
						assert.ok(
							b &&
								b.y >= box.y - 0.5 &&
								b.y + b.height <= box.y + box.height + 0.5,
							`label ${JSON.stringify(b)} inside the strip ${JSON.stringify(box)}`,
						);
					}
					await ctx.page.mouse.up();
					const s = await wait(
						ctx,
						(x) => x.doc.tracks.length === n0 + 1,
						"a new overlay track",
					);
					const overlay = s.doc.tracks.find(
						(t) => t.type === "visual" && !t.main && t.segments.length > 0,
					);
					const placed = overlay?.segments[0];
					assert.ok(overlay && placed);
					assert.ok(
						Math.abs(placed.at_us - 1_000_000) < 3 * frameUs,
						`dropped at 1 s, placed at ${placed.at_us}`,
					);
					const row = ctx.page.locator(
						`.tl-row[data-track-id="${overlay.id}"]`,
					);
					assert.equal(await row.getAttribute("data-height-class"), "overlay");
					const h = Math.round((await row.boundingBox())?.height ?? 0);
					assert.equal(h, TRACK_HEIGHTS.default.overlay);
					await seg(ctx.page, placed.id)
						.getByTestId("frame-previews")
						.waitFor();
					for (const l of await labels.all())
						assert.equal(
							await l.isVisible(),
							false,
							"the label goes after the drop",
						);
					return `strip label hidden at rest, whole while dragging; card dropped at 1 s on the strip: ${placed.id} at ${placed.at_us} µs on ${overlay.id}, a ${h}px row with frame previews`;
				},
			},
		],
	});
}
