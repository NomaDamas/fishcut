// The basic-edit scenario (F7): a real daemon serves the built app, a real headless Chromium edits the fixture
// project with the mouse and keyboard only, and every step checks the daemon's document (not the page's copy):
// add tracks, drag a clip in time and onto another track (one history entry), undo/redo by button and keys, trim
// both edges, split at the playhead, delete, swap layers, add text and edit it, apply a style preset, add a
// subtitle, set position/scale/rotation/opacity, keyframe opacity at two playhead times, import a video, an image
// and an audio file through the file picker, set volume and fades, an AI turn through the real CLI undone by one
// click, and export an mp4 from the export button. editing.e2e.test.ts maps each step to its feature ids.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { mainInsertAt } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameStartUs, propAt } from "@fishcut/core/planner";
import {
	coverFileOf,
	exportSize,
} from "@fishcut/core/protocol/export-settings";
import { until as untilWithin } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	addTextButton,
	cli,
	importAndInsert,
	layerButton,
	mouseDrag,
	openProject,
	pxPerSecond,
	REPO_ROOT,
	type Snapshot,
	seekToFrame,
	seg,
	segmentOf,
	settledScreen,
	short,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

/**
 * Bound for a wait on app state (a job finished, the document or the screen updated) under load. The wait returns as
 * soon as the state holds; the test's own timeout still ends the run.
 */
const LOAD_BOUND_MS = 120_000;

/** `until` with the load bound as its default, so no wait on app state in this scenario ends at 5 s. */
const until: typeof untilWithin = (read, what, ms = LOAD_BOUND_MS) =>
	untilWithin(read, what, ms);

export interface EditingScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
	/** Run the export step (needs Electron). Default true. */
	export?: boolean;
}

const FPS = FIXTURE.fps;
const frame = (k: number) => frameStartUs(k, FPS);

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

/** Files the person picks in the import step (outside the project folder, like a Downloads folder). */
function pickedFiles(dir: string): {
	video: string;
	image: string;
	audio: string;
} {
	mkdirSync(dir, { recursive: true });
	const video = join(dir, "picked-clip.mp4");
	copyFileSync(
		join(REPO_ROOT, "scripts/proof/bench/compositor/fixtures/clip-b.mp4"),
		video,
	);
	const image = ffmpeg(join(dir, "picked-still.png"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x3366cc:s=320x240",
		"-frames:v",
		"1",
	]);
	const audio = ffmpeg(join(dir, "picked-tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=f=330:d=1.5",
		"-ac",
		"2",
		"-ar",
		"48000",
	]);
	return { video, image, audio };
}

const allSegments = (doc: VideoDocument) =>
	doc.tracks.flatMap((t) => t.segments);

export async function runEditingScenario(
	o: EditingScenarioOptions,
): Promise<ScenarioReport> {
	const projectDir = join(o.workDir, "project");
	mkdirSync(o.workDir, { recursive: true });
	writeFixtureProject(projectDir);
	const files = pickedFiles(join(o.workDir, "picked"));
	let id = "";
	let s0: Snapshot | undefined;
	/** The visual and audio tracks the track-add step made. */
	let newVisual = "";
	let newAudio = "";
	let textId = "";
	let audioSeg = "";

	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms ?? LOAD_BOUND_MS);
	const select = async (ctx: StepContext, segmentId: string) => {
		// The playhead grip covers the right half's leading edge after a split. Click the clip body.
		await seg(ctx.page, segmentId).click();
		await until(
			async () =>
				(await ctx.page
					.getByTestId("inspector")
					.getAttribute("data-segment-id")) === segmentId,
			`the inspector to show ${segmentId}`,
		);
	};
	/** Plays from frame k for `ms` and pauses; returns the preview's sound counters for that play. */
	const playFor = async (
		ctx: StepContext,
		k: number,
		ms: number,
		/** What the counters must show before pausing; a loaded machine schedules and decodes later than `ms`. */
		ready: (c: { scheduled: number; peak: number; decoded: number }) => boolean,
	) => {
		await seekToFrame(ctx.page, k, FPS);
		const toggle = ctx.page.getByTestId("play-toggle");
		const read = async () => {
			const d = await ctx.page.getByTestId("preview-canvas").evaluate((el) => ({
				...(el as HTMLCanvasElement).dataset,
			}));
			return {
				scheduled: Number(d.audioScheduled ?? 0),
				peak: Number(d.audioPeak ?? 0),
				decoded: Number(d.audioDecoded ?? 0),
			};
		};
		await toggle.click();
		await Bun.sleep(ms);
		// still playing: keep playing until the counters show what the step asserts, within the load bound
		await untilWithin(
			async () => ready(await read()),
			"the preview sound counters",
			LOAD_BOUND_MS,
		).catch(() => {});
		await toggle.click();
		return await read();
	};
	const fill = async (ctx: StepContext, field: string, value: string) => {
		const input = ctx.page.getByTestId(`field-${field}`);
		await input.fill(value);
		await input.press("Enter");
	};

	return runScenario({
		name: "editing",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "open-project",
				async run(ctx) {
					id = await openProject(ctx, projectDir);
					s0 = await settledScreen(ctx.page, ctx.daemon, id);
					return `project ${id} open at revision ${s0.project.revision}, hash ${short(s0.hash)}`;
				},
			},
			{
				id: "track-add",
				async run(ctx) {
					const before = await snap(ctx);
					await ctx.page.getByTestId("add-track-visual").click();
					await ctx.page.getByTestId("add-track-audio").click();
					const after = await wait(
						ctx,
						(s) => s.doc.tracks.length === before.doc.tracks.length + 2,
						"two new tracks",
					);
					const known = new Set(before.doc.tracks.map((t) => t.id));
					const added = after.doc.tracks.filter((t) => !known.has(t.id));
					newVisual = added.find((t) => t.type === "visual")?.id ?? "";
					newAudio = added.find((t) => t.type === "audio")?.id ?? "";
					assert.ok(newVisual && newAudio, "one visual and one audio track");
					const top = Math.max(
						...before.doc.tracks
							.filter((t) => t.type === "visual")
							.map((t) => t.layer ?? 0),
					);
					assert.equal(
						after.doc.tracks.find((t) => t.id === newVisual)?.layer,
						top + 1,
						"a new visual track goes on top",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page
						.locator(`.tl-lane[data-track-id="${newVisual}"]`)
						.waitFor();
					return `added visual ${newVisual} (layer ${top + 1}) and audio ${newAudio}; both lanes on screen`;
				},
			},
			{
				id: "segment-move",
				async run(ctx) {
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const pps = await pxPerSecond(ctx.page);
					const from = await seg(ctx.page, "seg-caption").boundingBox();
					const lane = await ctx.page
						.locator(`.tl-lane[data-track-id="${newVisual}"]`)
						.boundingBox();
					if (!from || !lane) throw new Error("no caption or lane box");
					const dx = -0.25 * pps;
					const dy = lane.y + lane.height / 2 - (from.y + from.height / 2);
					await mouseDrag(
						ctx.page,
						seg(ctx.page, "seg-caption"),
						{ dx, dy },
						{ steps: 16 },
					);
					const after = await wait(
						ctx,
						(s) => s.project.undo.length === before.project.undo.length + 1,
						"the drag to commit",
					);
					const found = segmentOf(after.doc, "seg-caption");
					assert.equal(
						found?.track.id,
						newVisual,
						"the caption moved onto the new track",
					);
					const want = frame(30) - 250_000;
					assert.ok(
						Math.abs((found?.segment.at_us ?? 0) - want) <= frame(1),
						`caption starts at ${found?.segment.at_us} µs, wanted about ${want}`,
					);
					assert.equal(after.project.undo.at(-1)?.label, "조각 옮기기");
					assert.equal(after.project.undo.at(-1)?.actor, "human");
					await settledScreen(ctx.page, ctx.daemon, id);
					return `16 mouse moves -> 1 history entry "조각 옮기기"; caption on ${newVisual} at ${found?.segment.at_us} µs`;
				},
			},
			{
				id: "undo-redo",
				async run(ctx) {
					const dragged = await settledScreen(ctx.page, ctx.daemon, id);
					const beforeDrag = dragged.project.undo.length - 1;
					await ctx.page.getByTestId("undo").click();
					const undone = await wait(
						ctx,
						(s) => s.project.undo.length === beforeDrag,
						"the undo button",
					);
					assert.equal(
						segmentOf(undone.doc, "seg-caption")?.segment.at_us,
						frame(30),
						"undo puts the caption back",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("redo").click();
					const redone = await wait(
						ctx,
						(s) => s.hash === dragged.hash,
						"the redo button",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const mod = process.platform === "darwin" ? "Meta" : "Control";
					await ctx.page.locator("body").click({ position: { x: 5, y: 5 } });
					await ctx.page.keyboard.press(`${mod}+z`);
					await wait(ctx, (s) => s.hash === undone.hash, `${mod}+Z`);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.keyboard.press(`${mod}+Shift+z`);
					await wait(ctx, (s) => s.hash === redone.hash, `${mod}+Shift+Z`);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `undo button -> ${short(undone.hash)}, redo button -> ${short(redone.hash)} (= dragged), ${mod}+Z and ${mod}+Shift+Z the same`;
				},
			},
			{
				id: "segment-trim",
				async run(ctx) {
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const s = segmentOf(before.doc, "seg-caption")?.segment;
					if (!s) throw new Error("no caption");
					const pps = await pxPerSecond(ctx.page);
					await mouseDrag(
						ctx.page,
						ctx.page.getByTestId("trim-end-seg-caption"),
						{ dx: -0.2 * pps },
					);
					const a = await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the end trim to commit",
					);
					const t1 = segmentOf(a.doc, "seg-caption")?.segment;
					assert.equal(t1?.at_us, s.at_us, "an end trim keeps the start");
					assert.ok(
						Math.abs((t1?.duration_us ?? 0) - (s.duration_us - 200_000)) <=
							frame(1),
						`end trim: ${s.duration_us} -> ${t1?.duration_us} µs`,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await mouseDrag(
						ctx.page,
						ctx.page.getByTestId("trim-start-seg-caption"),
						{ dx: 0.1 * pps },
					);
					const b = await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length + 2,
						"the start trim to commit",
					);
					const t2 = segmentOf(b.doc, "seg-caption")?.segment;
					const end1 = (t1?.at_us ?? 0) + (t1?.duration_us ?? 0);
					assert.equal(
						(t2?.at_us ?? 0) + (t2?.duration_us ?? 0),
						end1,
						"a start trim keeps the end",
					);
					assert.ok(
						(t2?.at_us ?? 0) > (t1?.at_us ?? 0),
						"the start moved right",
					);
					assert.deepEqual(
						b.project.undo.slice(-2).map((e) => e.label),
						["끝 다듬기", "시작 다듬기"],
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `end edge ${s.duration_us} -> ${t1?.duration_us} µs, start edge ${t1?.at_us} -> ${t2?.at_us} µs, one entry each`;
				},
			},
			{
				id: "segment-split",
				async run(ctx) {
					await select(ctx, "seg-clip");
					await seekToFrame(ctx.page, 30, FPS);
					await ctx.page.getByTestId("split").click();
					const after = await wait(
						ctx,
						(s) =>
							(s.doc.tracks.find((t) => t.id === "trk-video")?.segments
								.length ?? 0) === 2,
						"the clip to be split",
					);
					const [left, right] =
						after.doc.tracks.find((t) => t.id === "trk-video")?.segments ?? [];
					assert.equal(left?.duration_us, frame(30));
					assert.equal(right?.at_us, frame(30));
					assert.equal(
						right?.source?.in_us,
						frame(30),
						"the right half starts at the cut in the source",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `split seg-clip at frame 30: ${left?.id} 0..${left?.duration_us} µs, ${right?.id} from ${right?.at_us} µs (source in ${right?.source?.in_us})`;
				},
			},
			{
				id: "segment-delete",
				async run(ctx) {
					const before = await snap(ctx);
					const right = before.doc.tracks.find((t) => t.id === "trk-video")
						?.segments[1];
					if (!right) throw new Error("no right half");
					await select(ctx, right.id);
					await ctx.page.getByTestId("delete").click();
					const after = await wait(
						ctx,
						(s) => !segmentOf(s.doc, right.id),
						"the delete",
					);
					assert.ok(
						after.doc.assets.some((m) => m.id === right.asset_id),
						"the asset stays in the pool",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the keyboard way: select the left half, press Delete, then undo it
					const left = before.doc.tracks.find((t) => t.id === "trk-video")
						?.segments[0];
					if (!left) throw new Error("no left half");
					await select(ctx, left.id);
					await ctx.page.keyboard.press("Delete");
					await wait(ctx, (s) => !segmentOf(s.doc, left.id), "Delete key");
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("undo").click();
					await wait(
						ctx,
						(s) => !!segmentOf(s.doc, left.id),
						"undo of the Delete key",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `delete button removed ${right.id} (asset kept); Delete key removed ${left.id}, undo brought it back`;
				},
			},
			{
				id: "layer-order",
				async run(ctx) {
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const layer = (s: Snapshot, t: string) =>
						s.doc.tracks.find((x) => x.id === t)?.layer;
					const top = layer(before, newVisual);
					const below = layer(before, "trk-caption");
					await (await layerButton(ctx.page, newVisual, "down")).click();
					const after = await wait(
						ctx,
						(s) =>
							layer(s, newVisual) === below && layer(s, "trk-caption") === top,
						"the layer swap",
					);
					assert.equal(
						after.project.undo.length,
						before.project.undo.length + 1,
						"a swap is one entry",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const heads = await ctx.page
						.locator(".tl-lane-visual")
						.evaluateAll((els) =>
							els.map((e) => (e as HTMLElement).dataset.trackId),
						);
					assert.equal(
						heads[0],
						"trk-caption",
						"the timeline lists the higher layer first",
					);
					await (await layerButton(ctx.page, newVisual, "up")).click();
					await wait(ctx, (s) => layer(s, newVisual) === top, "the swap back");
					await settledScreen(ctx.page, ctx.daemon, id);
					return `layer down: ${newVisual} ${top} -> ${below}, trk-caption ${below} -> ${top} (one entry, lanes reorder); layer up swaps back`;
				},
			},
			{
				id: "text-add",
				async run(ctx) {
					await seekToFrame(ctx.page, 15, FPS);
					const before = await snap(ctx);
					await addTextButton(ctx.page);
					const after = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).length === allSegments(before.doc).length + 1,
						"a new text segment",
					);
					const known = new Set(allSegments(before.doc).map((s) => s.id));
					const added = allSegments(after.doc).find((s) => !known.has(s.id));
					assert.equal(added?.kind, "text");
					assert.equal(
						added?.at_us,
						frame(15),
						"text starts at the playhead frame",
					);
					textId = added?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await until(
						async () =>
							(await ctx.page
								.getByTestId("inspector")
								.getAttribute("data-segment-id")) === textId,
						"the new text to be selected",
					);
					// #1012 (QA2 L6): no internal key (text_in ...) as a row name in the inspector
					const names = await ctx.page
						.getByTestId("inspector")
						.locator(".insp-row dt")
						.allInnerTexts();
					assert.ok(
						names.every((n) => !/^[a-z]+(_[a-z]+)+$/.test(n.trim())),
						`inspector rows: ${names.join(", ")}`,
					);
					const area = ctx.page.getByTestId("text-content");
					await area.fill("안녕하세요 편집기");
					await ctx.page.getByTestId("field-x").click(); // blur sends it
					const typed = await wait(
						ctx,
						(s) =>
							s.doc.assets.find((m) => m.id === added?.asset_id)?.props.text ===
							"안녕하세요 편집기",
						"the typed text",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `text ${textId} at ${added?.at_us} µs, content set to "${typed.doc.assets.find((m) => m.id === added?.asset_id)?.props.text}"`;
				},
			},
			{
				id: "text-style-preset",
				async run(ctx) {
					const before = await snap(ctx);
					const mat = segmentOf(before.doc, textId)?.segment.asset_id;
					// the 글자 서식 프리셋 grid (CapCut식, #1143): a cell applies the preset's look only
					await ctx.page.getByTestId("text-preset-sample.title").click();
					const after = await wait(
						ctx,
						(s) =>
							s.doc.assets.find((m) => m.id === mat)?.props.style_preset ===
							"sample.title",
						"the preset to apply",
					);
					const props = after.doc.assets.find((m) => m.id === mat)?.props;
					assert.equal(props?.font_size, 96);
					assert.equal(props?.stroke_width, 6);
					assert.equal(
						props?.text,
						"안녕하세요 편집기",
						"a preset keeps the content",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `preset sample.title on ${textId}: font_size ${props?.font_size}, stroke ${props?.stroke_width}px ${props?.stroke_color}, content kept`;
				},
			},
			{
				id: "subtitle-add",
				async run(ctx) {
					await seekToFrame(ctx.page, 40, FPS);
					const before = await snap(ctx);
					await addTextButton(ctx.page, true);
					const after = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).length === allSegments(before.doc).length + 1,
						"a new subtitle",
					);
					const known = new Set(allSegments(before.doc).map((s) => s.id));
					const added = allSegments(after.doc).find((s) => !known.has(s.id));
					const where = added ? segmentOf(after.doc, added.id) : undefined;
					const mat = after.doc.assets.find((m) => m.id === added?.asset_id);
					assert.equal(
						where?.track.name,
						"자막",
						"a subtitle goes on the 자막 track",
					);
					assert.equal(mat?.props.style_preset, "letterbox.subtitle");
					assert.equal(added?.props.y, 0.7, "a subtitle sits low");
					await settledScreen(ctx.page, ctx.daemon, id);
					return `subtitle ${added?.id} on track ${where?.track.id} (자막) at ${added?.at_us} µs, preset ${mat?.props.style_preset}`;
				},
			},
			{
				id: "transform",
				async run(ctx) {
					await select(ctx, textId);
					const before = await snap(ctx);
					// position reads in canvas pixels from the centre, Y upward (CapCut식, #1143): 0.25 and -0.4 stored
					const { width, height } = before.doc.canvas;
					await fill(ctx, "x", String((0.25 * width) / 2));
					await fill(ctx, "y", String((0.4 * height) / 2));
					// scale reads in percent behind the aspect lock: unlock to set each axis (#1005)
					await ctx.page.getByTestId("scale-lock").click();
					await fill(ctx, "scale_x", "150");
					await fill(ctx, "scale_y", "125");
					await fill(ctx, "rotation", "-12");
					await fill(ctx, "opacity", "80");
					const after = await wait(
						ctx,
						(s) => segmentOf(s.doc, textId)?.segment.props.opacity === 0.8,
						"the six transform fields",
					);
					const p = segmentOf(after.doc, textId)?.segment.props;
					assert.deepEqual(
						[p?.x, p?.y, p?.scale_x, p?.scale_y, p?.rotation, p?.opacity],
						[0.25, -0.4, 1.5, 1.25, -12, 0.8],
					);
					assert.equal(
						after.project.undo.length,
						before.project.undo.length + 6,
						"one entry per field",
					);
					assert.deepEqual(
						Object.keys(
							segmentOf(after.doc, textId)?.segment.edited ?? {},
						).sort(),
						[
							"props.opacity",
							"props.rotation",
							"props.scale_x",
							"props.scale_y",
							"props.x",
							"props.y",
						],
						"the person's fields are marked edited",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `x ${p?.x}, y ${p?.y}, scale ${p?.scale_x}x${p?.scale_y}, rotation ${p?.rotation}, opacity ${p?.opacity}: six entries, all marked edited`;
				},
			},
			{
				id: "keyframes",
				async run(ctx) {
					const s = segmentOf((await snap(ctx)).doc, textId)?.segment;
					if (!s) throw new Error("no text");
					await seekToFrame(ctx.page, 20, FPS);
					await ctx.page.getByTestId("kf-opacity").click();
					await wait(
						ctx,
						(x) =>
							segmentOf(x.doc, textId)?.segment.keyframes?.opacity?.length ===
							1,
						"the first opacity keyframe",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await ctx.page
							.getByTestId("kf-opacity")
							.getAttribute("aria-pressed"),
						"true",
					);
					await seekToFrame(ctx.page, 60, FPS);
					await fill(ctx, "opacity", "20");
					const after = await wait(
						ctx,
						(x) =>
							segmentOf(x.doc, textId)?.segment.keyframes?.opacity?.length ===
							2,
						"the second opacity keyframe",
					);
					const t = segmentOf(after.doc, textId)?.segment;
					const column = t?.keyframes?.opacity ?? [];
					assert.deepEqual(
						column.map((k) => [k.at_us, k.value]),
						[
							[frame(20) - s.at_us, 0.8],
							[frame(60) - s.at_us, 0.2],
						],
					);
					assert.equal(
						t?.props.opacity,
						0.8,
						"typing with keyframes sets a keyframe, not the prop",
					);
					// the inspector reads the curve at the playhead: halfway between the two
					await settledScreen(ctx.page, ctx.daemon, id);
					await seekToFrame(ctx.page, 40, FPS);
					const mid = t ? propAt(t, "opacity", frame(40) - t.at_us, 1) : 0;
					const shown = Number(
						await ctx.page
							.locator('[data-field="props.opacity"] dd')
							.getAttribute("data-value"),
					);
					assert.ok(
						Math.abs(shown - mid) < 1e-3,
						`inspector shows ${shown}, curve says ${mid}`,
					);
					// the toggle on an existing keyframe removes it, then undo restores it
					await seekToFrame(ctx.page, 60, FPS);
					await ctx.page.getByTestId("kf-opacity").click();
					await wait(
						ctx,
						(x) =>
							segmentOf(x.doc, textId)?.segment.keyframes?.opacity?.length ===
							1,
						"the toggle to remove the keyframe",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("undo").click();
					await wait(
						ctx,
						(x) =>
							segmentOf(x.doc, textId)?.segment.keyframes?.opacity?.length ===
							2,
						"undo of the removal",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `opacity keyframes at local ${column.map((k) => `${k.at_us}µs=${k.value}`).join(", ")}; inspector at frame 40 shows ${shown.toFixed(3)} (curve ${mid.toFixed(3)}); toggle removes, undo restores`;
				},
			},
			{
				id: "insert-media",
				async run(ctx) {
					await seekToFrame(ctx.page, 70, FPS);
					const before = await snap(ctx);
					await importAndInsert(ctx.page, [
						files.video,
						files.image,
						files.audio,
					]);
					const after = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).length === allSegments(before.doc).length + 3,
						"three inserted segments",
						30_000,
					);
					const known = new Set(allSegments(before.doc).map((s) => s.id));
					const added = allSegments(after.doc).filter((s) => !known.has(s.id));
					const kinds = added.map((s) => s.kind).sort();
					assert.deepEqual(kinds, ["audio", "image", "video"]);
					for (const s of added) {
						const m = after.doc.assets.find((x) => x.id === s.asset_id);
						assert.equal(m?.source?.root, "project");
						assert.ok(
							existsSync(join(projectDir, m?.source?.path ?? "-")),
							`${m?.source?.path} is in the project`,
						);
					}
					// the import is one entry (asset.add for the three files), the + that puts the picked cards on the
					// timeline is one more (#1094): three files are two 되돌리기 in all
					assert.equal(
						after.project.undo.length,
						before.project.undo.length + 2,
						"three files: one import entry and one insert entry",
					);
					assert.deepEqual(
						after.project.undo.slice(-2).map((e) => e.label),
						["파일 3개 가져오기", "보관함에서 3개 넣기"],
					);
					// video and picture line up on the main track from its edge nearest the playhead, in the order picked
					const clip = added.find((s) => s.kind === "video");
					const still = added.find((s) => s.kind === "image");
					assert.ok(clip && still);
					const main = after.doc.tracks.find((t) => t.main !== undefined);
					assert.ok(main, "the document has a main track");
					assert.equal(segmentOf(after.doc, clip.id)?.track.id, main.id);
					assert.equal(segmentOf(after.doc, still.id)?.track.id, main.id);
					assert.equal(
						clip.at_us,
						mainInsertAt(before.doc, createDefaultKinds(), frame(70)),
						"the clip starts at the main track edge nearest the playhead",
					);
					assert.equal(
						still.at_us,
						clip.at_us + clip.duration_us,
						"the picture follows the clip",
					);
					const audio = added.find((s) => s.kind === "audio");
					audioSeg = audio?.id ?? "";
					assert.equal(segmentOf(after.doc, audioSeg)?.track.type, "audio");
					assert.equal(audio?.at_us, frame(70), "sound starts at the playhead");
					assert.ok(
						Math.abs((audio?.duration_us ?? 0) - 1_500_000) < 30_000,
						`audio length ${audio?.duration_us} µs is the file's`,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					for (const s of added) await seg(ctx.page, s.id).waitFor();
					return `file picker -> ${added.map((s) => `${s.kind} ${s.id} at ${s.at_us} µs (${s.duration_us} µs)`).join(", ")}, one entry; video and picture in a row on main track ${main.id}, files under media/imported/`;
				},
			},
			{
				id: "audio",
				async run(ctx) {
					await select(ctx, audioSeg);
					// volume reads in dB (#1144): -6.0206 dB is half
					// each edit is built from the screen's document: let it take the previous one first, and wait for all three
					// values in the daemon's document (not only the last) before reading them
					await fill(ctx, "volume", "-6.0206");
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await fill(ctx, "fade_in_us", "0.2");
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await fill(ctx, "fade_out_us", "0.3");
					const after = await wait(
						ctx,
						(s) => {
							const q = segmentOf(s.doc, audioSeg)?.segment.props;
							return (
								q?.volume === 0.5 &&
								q?.fade_in_us === 200_000 &&
								q?.fade_out_us === 300_000
							);
						},
						"volume and fades",
					);
					const p = segmentOf(after.doc, audioSeg)?.segment.props;
					assert.deepEqual(
						[p?.volume, p?.fade_in_us, p?.fade_out_us],
						[0.5, 200_000, 300_000],
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the preview sounds the planner's mix: silent where nothing plays (the control), the tone where it does
					const silent = await playFor(ctx, 0, 300, (c) => c.scheduled > 0);
					const loud = await playFor(
						ctx,
						72,
						500,
						(c) => c.decoded >= 1 && c.peak > 0.01,
					);
					assert.ok(
						silent.scheduled > 0,
						"the preview scheduled sound while playing",
					);
					assert.equal(
						silent.peak,
						0,
						"nothing sounds in the first second, so the mix is silent",
					);
					assert.ok(loud.decoded >= 1, "the tone was decoded");
					assert.ok(
						loud.peak > 0.01,
						`the mix over the tone peaks at ${loud.peak}`,
					);
					return `audio ${audioSeg}: volume ${p?.volume}, fade in ${p?.fade_in_us} µs, fade out ${p?.fade_out_us} µs; preview sound: ${silent.scheduled} samples peak ${silent.peak} from 0s, ${loud.scheduled} samples peak ${loud.peak} over the tone`;
				},
			},
			{
				id: "ai-turn-undo",
				async run(ctx) {
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const group = `turn-${Date.now()}`;
					const a = await cli(ctx.daemon, [
						"--project",
						projectDir,
						"apply",
						JSON.stringify([
							{ type: "track.add", params: { id: "ai-track", type: "visual" } },
							{
								type: "segment.add",
								params: {
									track_id: "ai-track",
									id: "ai-title",
									asset: {
										id: "ai-title-m",
										kind: "text",
										props: { text: "AI 제목" },
									},
									at_us: frame(80),
									duration_us: frame(30),
								},
							},
						]),
						"--group",
						group,
						"--json",
					]);
					assert.equal(a.code, 0, `CLI apply 1: ${a.stdout} ${a.stderr}`);
					const b = await cli(ctx.daemon, [
						"--project",
						projectDir,
						"apply",
						JSON.stringify({
							type: "segment.set_transform",
							params: { segment_id: "ai-title", props: { y: -0.6 } },
						}),
						"--group",
						group,
						"--json",
					]);
					assert.equal(b.code, 0, `CLI apply 2: ${b.stdout} ${b.stderr}`);
					const ai = await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(ai.project.undo.length, before.project.undo.length + 2);
					assert.ok(
						ai.project.undo
							.slice(-2)
							.every((e) => e.actor === "ai" && e.group === group),
					);
					await seg(ctx.page, "ai-title").waitFor();
					await ctx.page.getByTestId("undo").click();
					const back = await wait(
						ctx,
						(s) => !segmentOf(s.doc, "ai-title"),
						"one undo of the AI turn",
					);
					assert.equal(
						back.hash,
						before.hash,
						"one click returns to the hash before the AI turn",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("redo").click();
					const again = await wait(
						ctx,
						(s) => s.hash === ai.hash,
						"one redo of the AI turn",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `CLI: 2 batches in group ${group}; one undo click -> ${short(back.hash)} = before the turn, one redo -> ${short(again.hash)}`;
				},
			},
			...(o.export === false
				? []
				: [
						{
							id: "export-dialog",
							async run(ctx: StepContext) {
								const s = await settledScreen(ctx.page, ctx.daemon, id);
								const exportsDir = s.project.output_path;
								assert.ok(
									exportsDir,
									"the daemon reports this project's default output directory",
								);
								const files = () =>
									existsSync(exportsDir) ? readdirSync(exportsDir) : [];
								const before = files();
								await ctx.page.getByTestId("export").click();
								const dialog = ctx.page.getByTestId("export-dialog");
								await dialog.waitFor();
								assert.equal(
									await ctx.page.getByTestId("export-name").inputValue(),
									s.doc.name,
									"the name starts as the document's",
								);
								assert.equal(
									await ctx.page.getByTestId("export-folder").innerText(),
									exportsDir,
									"the screen shows the daemon's output directory",
								);
								// a browser tab has no native folder picker: it says why the folder is fixed (#1164)
								assert.equal(
									await ctx.page.getByTestId("export-folder-pick").count(),
									0,
								);
								assert.match(
									await ctx.page.getByTestId("export-folder-note").innerText(),
									/브라우저 탭에서는 폴더를 고를 수 없어/,
								);
								// the cover has no caption; 커버 편집 sits under it (#1164)
								assert.equal(
									await dialog.getByText("재생 헤드 자리의 화면").count(),
									0,
								);
								const cover = ctx.page.getByTestId("export-cover");
								assert.equal(
									await cover.getAttribute("data-cover-kind"),
									"frame",
								);
								const firstPicture = await cover
									.locator("img")
									.getAttribute("src");
								await ctx.page.getByTestId("export-cover-edit").click();
								await ctx.page.getByTestId("export-cover-panel").waitFor();
								const step = Number(
									await ctx.page
										.getByTestId("export-cover-time")
										.getAttribute("step"),
								);
								await ctx.page
									.getByTestId("export-cover-time")
									.fill(String(step * 10));
								await until(
									async () =>
										(await cover.getAttribute("data-cover-us")) ===
											String(step * 10) &&
										(await cover.locator("img").getAttribute("src")) !==
											firstPicture
											? true
											: undefined,
									"the cover to show the picked frame",
								);
								const images = s.doc.assets.filter((a) => a.kind === "image");
								if (images.length > 0)
									await ctx.page.getByTestId("export-cover-kind-image").click();
								let imageNote = "no image asset: 사진 단추가 꺼짐";
								if (images.length === 0)
									assert.equal(
										await ctx.page
											.getByTestId("export-cover-kind-image")
											.isDisabled(),
										true,
									);
								else {
									const pick = images[0]?.id as string;
									// 사진 pre-selects the first picture: nothing to pick, export stays on (#1740)
									assert.equal(
										await cover.getAttribute("data-cover-asset"),
										pick,
									);
									assert.equal(
										await ctx.page.getByTestId("export-start").isEnabled(),
										true,
									);
									await ctx.page
										.getByTestId(`export-cover-image-${pick}`)
										.click();
									assert.equal(
										await cover.getAttribute("data-cover-asset"),
										pick,
									);
									assert.match(
										(await cover.locator("img").getAttribute("src")) ?? "",
										new RegExp(pick),
									);
									imageNote = `image ${pick} as the cover`;
								}
								await ctx.page.getByTestId("export-cover-kind-frame").click();
								// every list opens in the window, with the values Fishcut can make
								const options = async (field: string) => {
									await ctx.page.getByTestId(`export-${field}`).click();
									const list = ctx.page.getByTestId(`export-${field}-list`);
									await list.waitFor();
									const ids = await list
										.locator('[role="option"]')
										.evaluateAll((els) =>
											els.map((e) =>
												(e.getAttribute("data-testid") ?? "").replace(
													/^export-[a-z-]+-option-/,
													"",
												),
											),
										);
									await ctx.page.keyboard.press("Escape");
									await list.waitFor({ state: "detached" });
									return ids;
								};
								assert.deepEqual(await options("resolution"), [
									"",
									"480p",
									"720p",
									"1080p",
									"2k",
									"4k",
									"8k",
								]);
								assert.deepEqual(await options("bitrate"), [
									"lower",
									"recommended",
									"higher",
									"custom",
								]);
								assert.deepEqual(await options("codec"), [
									"h264",
									"hevc",
									"hevc_alpha",
									"prores_422",
									"prores_422_lt",
									"prores_422_hq",
								]);
								assert.deepEqual(await options("container"), ["mp4", "mov"]);
								assert.deepEqual(await options("fps"), [
									"24",
									"25",
									"29.97",
									"30",
									"50",
									"59.94",
									"60",
								]);
								assert.equal(
									await dialog.isVisible(),
									true,
									"Escape in a list closes only the list",
								);
								// ProRes goes into mov: picking it moves the file format and fixes the bitrate
								await ctx.page.getByTestId("export-codec").click();
								await ctx.page
									.getByTestId("export-codec-option-prores_422")
									.click();
								assert.equal(
									await ctx.page
										.getByTestId("export-container")
										.getAttribute("data-value"),
									"mov",
								);
								assert.equal(
									await ctx.page.getByTestId("export-bitrate").isDisabled(),
									true,
								);
								// the 오디오 section folds; 취소 closes the dialog and writes nothing
								await ctx.page.getByTestId("export-audio-fold").click();
								assert.equal(
									await ctx.page
										.getByTestId("export-audio-fold")
										.getAttribute("aria-expanded"),
									"true",
								);
								const estimate = await ctx.page
									.getByTestId("export-estimate")
									.innerText();
								assert.match(
									estimate,
									/길이: \d+초 \| 크기: 약 [\d.]+ (MB|GB)/,
								);
								await ctx.page.getByTestId("export-cancel").click();
								await dialog.waitFor({ state: "detached" });
								const jobs = (await ctx.daemon.json(
									`/api/projects/${id}/jobs`,
								)) as { jobs: { type: string }[] };
								assert.equal(
									jobs.jobs.filter((j) => j.type === "export.render").length,
									0,
									"취소 starts no export",
								);
								assert.deepEqual(files(), before, "취소 writes no file");
								assert.equal(
									await ctx.page.getByTestId("export-status").count(),
									0,
								);
								// 멈추기 stops a running export and leaves no file
								await ctx.page.getByTestId("export").click();
								await dialog.waitFor();
								await ctx.page.getByTestId("export-name").fill("stopped");
								const band = ctx.page.getByTestId("export-status");
								// Hold submission until after Stop so a fast local daemon also exercises the pending job ID.
								let submit!: () => void;
								const pending = new Promise<void>((resolve) => {
									submit = resolve;
								});
								const jobsUrl = `**/api/projects/${id}/jobs`;
								await ctx.page.route(
									jobsUrl,
									async (route) => {
										if (route.request().method() === "POST") await pending;
										await route.continue();
									},
									{ times: 1 },
								);
								try {
									await ctx.page.getByTestId("export-start").click();
									await ctx.page.getByTestId("export-stop").click();
									assert.equal(await band.getAttribute("data-job-id"), "");
								} finally {
									submit();
								}
								const stopped = await until(
									async () => {
										const v = await band.getAttribute("data-status");
										return v === "running" ? undefined : v;
									},
									"the export to stop",
									60_000,
								);
								assert.equal(stopped, "canceled", await band.innerText());
								assert.ok(
									!files().some((f) => f.startsWith("stopped")),
									"no stopped.* file",
								);
								return `dialog: name ${s.doc.name}, browser-tab folder note, no cover caption, 커버 편집 frame at ${step * 10} µs and ${imageNote}, lists resolution (8K)/bitrate/codec (HEVC 알파)/file format/frame rate as expected, ProRes -> mov with a fixed bitrate, "${estimate}"; 취소 -> no job, no file; 멈추기 -> canceled, no file`;
							},
						},
						{
							id: "export",
							async run(ctx: StepContext) {
								const s = await settledScreen(ctx.page, ctx.daemon, id);
								await ctx.page.getByTestId("export").click();
								await ctx.page.getByTestId("export-dialog").waitFor();
								await ctx.page.getByTestId("export-resolution").click();
								await ctx.page
									.getByTestId("export-resolution-option-720p")
									.click();
								await ctx.page.getByTestId("export-fps").click();
								await ctx.page.getByTestId("export-fps-option-25").click();
								await ctx.page.getByTestId("export-audio-on").check();
								await ctx.page.getByTestId("export-audio-fold").click();
								await ctx.page.getByTestId("export-audio-file").click();
								await ctx.page
									.getByTestId("export-audio-file-option-wav")
									.click();
								await ctx.page.getByTestId("export-cover-edit").click();
								const coverStep = Number(
									await ctx.page
										.getByTestId("export-cover-time")
										.getAttribute("step"),
								);
								await ctx.page
									.getByTestId("export-cover-time")
									.fill(String(coverStep * 5));
								await ctx.page.getByTestId("export-start").click();
								const band = ctx.page.getByTestId("export-status");
								await band.waitFor();
								const status = await until(
									async () => {
										const v = await band.getAttribute("data-status");
										return v === "done" || v === "failed" ? v : undefined;
									},
									"the export to finish",
									180_000,
								);
								assert.equal(status, "done", await band.innerText());
								const file = (await band.getAttribute("data-file")) ?? "";
								assert.ok(existsSync(file), `${file} exists`);
								assert.equal(dirname(file), s.project.output_path);
								const probe = Bun.spawnSync([
									FFPROBE,
									"-v",
									"error",
									"-show_entries",
									"stream=codec_type,width,height,r_frame_rate",
									"-of",
									"json",
									file,
								]);
								const streams = (
									JSON.parse(probe.stdout.toString()) as {
										streams: {
											codec_type: string;
											width?: number;
											height?: number;
											r_frame_rate?: string;
										}[];
									}
								).streams;
								const video = streams.find((x) => x.codec_type === "video");
								const want = exportSize(FIXTURE, "720p");
								assert.equal(video?.width, want.width);
								assert.equal(video?.height, want.height);
								assert.equal(video?.r_frame_rate, "25/1");
								assert.ok(
									streams.some((x) => x.codec_type === "audio"),
									"the mp4 has sound",
								);
								const wav = await ctx.page
									.getByTestId("export-audio-path")
									.getAttribute("title");
								assert.ok(wav?.endsWith(".wav") && existsSync(wav), `${wav}`);
								// The daemon reports the cover's own destination for this export.
								const jobId = await band.getAttribute("data-job-id");
								const { job } = (await ctx.daemon.json(
									`/api/jobs/${jobId}`,
								)) as { job: { result: { cover_file: string } } };
								const coverFile = job.result.cover_file;
								assert.equal(basename(coverFile), basename(coverFileOf(file)));
								const coverProbe = JSON.parse(
									Bun.spawnSync([
										FFPROBE,
										"-v",
										"error",
										"-show_entries",
										"stream=codec_name,width,height",
										"-of",
										"json",
										coverFile,
									]).stdout.toString(),
								) as {
									streams: {
										codec_name: string;
										width: number;
										height: number;
									}[];
								};
								assert.deepEqual(coverProbe.streams[0], {
									codec_name: "mjpeg",
									width: want.width,
									height: want.height,
								});
								const after = await snap(ctx);
								assert.equal(
									after.hash,
									s.hash,
									"export does not edit the document",
								);
								return `export dialog 720P / 25fps / 오디오 WAV / cover frame -> ${file} (${video?.width}x${video?.height} ${video?.r_frame_rate} + audio), ${wav} and ${coverFile} (${want.width}x${want.height} JPEG), document unchanged`;
							},
						},
					]),
		],
	});
}
