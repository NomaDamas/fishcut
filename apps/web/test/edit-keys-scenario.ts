// The CapCut-style edit keys through the screen (#1720): a real daemon serves the built app and a real headless
// Chromium presses the keys and judges the daemon's document, not the page's copy. The project has a main track
// (clips a 0-1 s and b 1-2 s, the magnet on), an overlay text (0.5-1.3 s) and a locked track with a text (0-2 s).
// ⇧⌘B cuts every unlocked segment under the playhead in one history entry whatever is selected while ⌘B cuts only
// the selected one; P turns the main track's magnet off and on, one entry each, and does nothing while the main
// track is locked; B and A switch the timeline between 분할 모드 and 선택 모드; N turns 자동 스냅 off and on, and a drag lands
// on a neighbour's edge only while it is on; the keys typed in a text field change nothing; F6 and Shift+F6 walk the
// editor's regions (#1739). edit-keys.e2e.test.ts maps the steps to tests.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type Track,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameStartUs } from "@fishcut/core/planner";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	openProject,
	pxPerSecond,
	seekToFrame,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { CLIP_SOURCE, FIXTURE } from "./fixture-project.ts";

export interface EditKeysScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const FPS = FIXTURE.fps;
const frame = (k: number) => frameStartUs(k, FPS);
const SECOND = 1_000_000;

/** At this scale a frame is inside the 10 px snap reach and a one-frame trim crosses the drag slop. */
async function snapScale(page: StepContext["page"]): Promise<number> {
	let pps = await pxPerSecond(page);
	while ((pps * frame(1)) / SECOND > 8) {
		await page.getByTestId("zoom-out").click();
		pps = await pxPerSecond(page);
	}
	assert.ok(
		(pps * frame(1)) / SECOND >= 5,
		"a frame moves the pointer past the drag slop",
	);
	return pps;
}

/** The project: main track (a, b), an overlay text, and a locked track with a text over the whole 2 s. */
function writeProject(dir: string): VideoDocument {
	mkdirSync(join(dir, "media"), { recursive: true });
	const clip = join(dir, FIXTURE.clip);
	copyFileSync(CLIP_SOURCE, clip);
	const bytes = readFileSync(clip);
	const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	const kinds = createDefaultKinds();
	const video = (id: string, at: number) =>
		createSegment(kinds, {
			id,
			kind: "video",
			asset_id: "clip",
			at_us: at * SECOND,
			duration_us: SECOND,
			source: { in_us: at * SECOND, out_us: (at + 1) * SECOND },
			props: {},
		});
	const text = (id: string, at: number, duration: number) =>
		createSegment(kinds, {
			id,
			kind: "text",
			asset_id: "caption",
			at_us: Math.round(at * SECOND),
			duration_us: Math.round(duration * SECOND),
			props: { y: 0.7 },
		});
	const locked: Track = {
		...createTrack({
			id: "trk-locked",
			type: "visual",
			name: "잠긴 줄",
			layer: 2,
			segments: [text("seg-locked", 0, 2)],
		}),
		locked: true,
	};
	const doc: VideoDocument = {
		...createDocument({
			name: "edit keys fixture",
			id: "5c1d7e2a-9b3f-4a6d-8c0e-1f2a3b4c5d6e",
			canvas: { width: FIXTURE.width, height: FIXTURE.height, fps: FPS },
		}),
		assets: [
			createAsset(kinds, {
				id: "clip",
				kind: "video",
				name: "clip-a.mp4",
				source: {
					root: "project",
					path: FIXTURE.clip,
					sha256: sha,
					bytes: bytes.length,
				},
				props: {
					duration_us: frameStartUs(FIXTURE.frames, FPS),
					width: FIXTURE.width,
					height: FIXTURE.height,
					has_audio: false,
				},
			}),
			createAsset(kinds, {
				id: "caption",
				kind: "text",
				props: {
					text: "단축키 시험",
					font_family: "Pretendard",
					font_weight: 600,
					font_size: 44,
					color: "#ffffff",
					align: "center",
					max_width: 0.8,
				},
			}),
		],
		tracks: [
			locked,
			createTrack({
				id: "trk-over",
				type: "visual",
				name: "겹침",
				layer: 1,
				segments: [text("seg-over", 0.5, 0.8)],
			}),
			createTrack({
				id: "trk-main",
				type: "visual",
				name: "영상",
				layer: 0,
				main: { magnet: true },
				segments: [video("seg-a", 0), video("seg-b", 1)],
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc;
}

const segmentsOf = (doc: VideoDocument, trackId: string) =>
	(doc.tracks.find((t) => t.id === trackId)?.segments ?? [])
		.map((s) => [s.at_us, s.duration_us] as const)
		.sort((a, b) => a[0] - b[0]);

export async function runEditKeysScenario(
	o: EditKeysScenarioOptions,
): Promise<ScenarioReport> {
	const projectDir = join(o.workDir, "project");
	mkdirSync(o.workDir, { recursive: true });
	writeProject(projectDir);
	let id = "";

	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: Parameters<typeof untilDaemon>[2], what: string) =>
		untilDaemon(o.daemon, id, ok, what, 30_000);
	const settle = (ctx: StepContext) => settledScreen(ctx.page, ctx.daemon, id);
	const magnetButton = (ctx: StepContext) =>
		ctx.page.getByTestId("magnet-toggle");
	/** Selects a segment the way a person does (a click inside it, away from its trim edges). */
	const select = async (ctx: StepContext, segmentId: string) => {
		await seg(ctx.page, segmentId).click({ position: { x: 40, y: 10 } });
		await ctx.page.waitForFunction(
			(sid) =>
				document
					.querySelector(`.tl-seg[data-segment-id="${sid}"]`)
					?.getAttribute("aria-selected") === "true",
			segmentId,
		);
	};
	/** What the keys must leave alone: the document, its history and what the toolbar shows. */
	const stateOf = async (ctx: StepContext) => {
		const s = await snap();
		return {
			hash: s.hash,
			revision: s.project.revision,
			entries: s.project.undo.length,
			magnet: await magnetButton(ctx).getAttribute("aria-pressed"),
			snap: await ctx.page
				.getByTestId("snap-toggle")
				.getAttribute("aria-pressed"),
			mode: await ctx.page.getByTestId("timeline").getAttribute("data-mode"),
		};
	};

	return runScenario({
		name: "edit-keys",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "open-project",
				async run(ctx) {
					id = await openProject(ctx, projectDir);
					const s0 = await settle(ctx);
					assert.equal(
						s0.doc.tracks.find((t) => t.main !== undefined)?.id,
						"trk-main",
					);
					assert.equal(
						await magnetButton(ctx).getAttribute("aria-pressed"),
						"true",
					);
					return `project ${id} open: a main track with the magnet on, an overlay text and a locked track`;
				},
			},
			{
				id: "split-all",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await settle(ctx);
					const at = frame(21);
					await seekToFrame(page, 21, FPS);
					await select(ctx, "seg-a");
					// ⇧⌘B: every unlocked segment under the playhead, the selected one or not, one history entry
					await page.keyboard.press("Shift+Meta+B");
					const s1 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"one new history entry",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "모든 트랙 분할");
					assert.deepEqual(segmentsOf(s1.doc, "trk-main"), [
						[0, at],
						[at, SECOND - at],
						[SECOND, SECOND],
					]);
					assert.deepEqual(segmentsOf(s1.doc, "trk-over"), [
						[0.5 * SECOND, at - 0.5 * SECOND],
						[at, 1.3 * SECOND - at],
					]);
					assert.deepEqual(
						segmentsOf(s1.doc, "trk-locked"),
						[[0, 2 * SECOND]],
						"the locked track's segment stays whole",
					);
					await settle(ctx);
					// one undo brings the document back exactly
					await page.keyboard.press("Meta+z");
					const s2 = await wait(
						(s) => s.project.revision > s1.project.revision,
						"the undo",
					);
					assert.equal(s2.hash, s0.hash, "undo restores the document");
					await settle(ctx);
					// ⌘B: only the selected segment
					await select(ctx, "seg-a");
					await page.keyboard.press("Meta+b");
					const s3 = await wait(
						(s) => s.project.undo.length === s2.project.undo.length + 1,
						"the ⌘B split",
					);
					assert.equal(s3.project.undo.at(-1)?.label, "조각 나누기");
					assert.deepEqual(segmentsOf(s3.doc, "trk-main"), [
						[0, at],
						[at, SECOND - at],
						[SECOND, SECOND],
					]);
					assert.deepEqual(
						segmentsOf(s3.doc, "trk-over"),
						[[0.5 * SECOND, 0.8 * SECOND]],
						"⌘B leaves the overlay text whole",
					);
					await settle(ctx);
					await page.keyboard.press("Meta+z");
					const s4 = await wait(
						(s) => s.project.revision > s3.project.revision,
						"the undo",
					);
					assert.equal(s4.hash, s0.hash);
					await settle(ctx);
					// nothing selected: ⇧⌘B still cuts them all (the selection does not matter)
					await page.keyboard.press("Escape");
					await page.keyboard.press("Shift+Meta+B");
					const s5 = await wait(
						(s) => s.project.undo.length === s4.project.undo.length + 1,
						"the second ⇧⌘B",
					);
					assert.equal(segmentsOf(s5.doc, "trk-over").length, 2);
					await settle(ctx);
					await page.keyboard.press("Meta+z");
					await wait((s) => s.hash === s0.hash, "the document as it was");
					await settle(ctx);
					return `at frame 21 ⇧⌘B cut the main track and the overlay text in one entry (모든 트랙 분할) and left the locked one whole, undone by one Cmd+Z; ⌘B cut only the selected a; ⇧⌘B with nothing selected cut them all`;
				},
			},
			{
				id: "magnet-key",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await settle(ctx);
					await page.keyboard.press("p");
					const s1 = await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.main?.magnet ===
							false,
						"the magnet off",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "자석 끄기");
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settle(ctx);
					assert.equal(
						await magnetButton(ctx).getAttribute("aria-pressed"),
						"false",
					);
					await page.keyboard.press("Meta+z");
					const s2 = await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.main?.magnet ===
							true,
						"the magnet back on by undo",
					);
					assert.equal(s2.hash, s0.hash);
					await settle(ctx);
					await page.keyboard.press("p");
					await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.main?.magnet ===
							false,
						"the magnet off again",
					);
					await settle(ctx);
					await page.keyboard.press("p");
					const s3 = await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.main?.magnet ===
							true,
						"the magnet on by the key",
					);
					assert.equal(s3.project.undo.at(-1)?.label, "자석 켜기");
					assert.equal(s3.project.undo.length, s0.project.undo.length + 2);
					await settle(ctx);
					// a locked main track: the button is off and the key does nothing
					await page.getByTestId("track-lock-trk-main").click();
					await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.locked === true,
						"the main track locked",
					);
					const locked = await settle(ctx);
					assert.equal(await magnetButton(ctx).isDisabled(), true);
					await page.keyboard.press("p");
					await Bun.sleep(300);
					const after = await snap();
					assert.equal(
						after.hash,
						locked.hash,
						"P changed a locked main track",
					);
					assert.equal(after.project.undo.length, locked.project.undo.length);
					await page.getByTestId("track-lock-trk-main").click();
					await wait(
						(s) =>
							s.doc.tracks.find((t) => t.id === "trk-main")?.locked === false,
						"the main track unlocked",
					);
					await settle(ctx);
					return "P turned the magnet off and on, one entry each (자석 끄기, 자석 켜기), the button followed, Cmd+Z restored the document; with the main track locked P did nothing";
				},
			},
			{
				id: "split-mode",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await settle(ctx);
					const pps = await pxPerSecond(page);
					const timeline = page.getByTestId("timeline");
					const pressed = (testId: string) =>
						page.getByTestId(testId).getAttribute("aria-pressed");
					assert.equal(await timeline.getAttribute("data-mode"), "select");
					assert.equal(await pressed("mode-select"), "true");
					assert.equal(await pressed("mode-split"), "false");
					// where on the page a clip's body and its two edges are, and what cursor the screen asks for there
					const spot = async (
						segmentId: string,
						where: "body" | "start" | "end",
					) => {
						const box = await seg(page, segmentId).boundingBox();
						if (!box) throw new Error(`no box for ${segmentId}`);
						const x =
							where === "body"
								? box.x + box.width / 2
								: where === "start"
									? box.x + 3
									: box.x + box.width - 3;
						return { x, y: box.y + box.height / 2 };
					};
					const cursorAt = (at: { x: number; y: number }) =>
						page.evaluate(({ x, y }) => {
							const el = document.elementFromPoint(x, y);
							return el ? getComputedStyle(el).cursor : "";
						}, at);
					assert.equal(await cursorAt(await spot("seg-over", "body")), "move");
					assert.equal(
						await cursorAt(await spot("seg-over", "start")),
						"ew-resize",
					);
					// B: 분할 모드, shown on the toolbar and on the timeline
					await page.keyboard.press("b");
					await until(
						async () => (await timeline.getAttribute("data-mode")) === "split",
						"the timeline in 분할 모드",
					);
					assert.equal(await pressed("mode-split"), "true");
					assert.equal(await pressed("mode-select"), "false");
					assert.equal(
						await cursorAt(await spot("seg-over", "body")),
						"crosshair",
					);
					assert.equal(
						await cursorAt(await spot("seg-over", "end")),
						"crosshair",
					);
					assert.equal(
						await cursorAt(await spot("seg-locked", "body")),
						"not-allowed",
						"a locked track's clip cannot be cut",
					);
					// a press on the clip, with the pointer moving on while it is down: one cut at the pointer, no move
					const ruler = await page.getByTestId("timeline-ruler").boundingBox();
					const over = await seg(page, "seg-over").boundingBox();
					if (!ruler || !over) throw new Error("no ruler or clip box");
					const x = ruler.x + 0.9 * pps + 2;
					const y = over.y + over.height / 2;
					await page.mouse.move(x, y);
					await page.mouse.down();
					await page.mouse.move(x + 40, y, { steps: 8 });
					await page.mouse.up();
					const s1 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"the cut",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "조각 나누기");
					assert.deepEqual(
						segmentsOf(s1.doc, "trk-over"),
						[
							[0.5 * SECOND, frame(27) - 0.5 * SECOND],
							[frame(27), 1.3 * SECOND - frame(27)],
						],
						"cut where the pointer was (frame 27), and no part moved",
					);
					assert.deepEqual(
						segmentsOf(s1.doc, "trk-main"),
						segmentsOf(s0.doc, "trk-main"),
					);
					assert.equal(
						await timeline.getAttribute("data-mode"),
						"split",
						"the mode stays",
					);
					// the right part is the one selected (the click that ended the press did not take it)
					const right = s1.doc.tracks
						.find((t) => t.id === "trk-over")
						?.segments.find((x) => x.at_us === frame(27));
					assert.ok(right);
					await until(
						async () =>
							(await seg(page, right.id).getAttribute("aria-selected")) ===
							"true",
						"the right part selected",
					);
					await settle(ctx);
					// an edge is not a trim here: a press 3 px inside the end of clip b cuts there, the drag after it trims nothing
					const bEnd = await spot("seg-b", "end");
					await page.mouse.move(bEnd.x, bEnd.y);
					await page.mouse.down();
					await page.mouse.move(bEnd.x - 30, bEnd.y, { steps: 6 });
					await page.mouse.up();
					const s2 = await wait(
						(s) => s.project.undo.length === s1.project.undo.length + 1,
						"the cut at the edge",
					);
					const cutB = frameStartUs(
						Math.floor(((2 * SECOND - (3 / pps) * SECOND) * 30) / SECOND),
						FPS,
					);
					assert.equal(s2.project.undo.at(-1)?.label, "조각 나누기");
					assert.deepEqual(segmentsOf(s2.doc, "trk-main"), [
						[0, SECOND],
						[SECOND, cutB - SECOND],
						[cutB, 2 * SECOND - cutB],
					]);
					await settle(ctx);
					// a locked track's clip is not cut (the press only selects it)
					const lockedSpot = await spot("seg-locked", "body");
					await page.mouse.click(lockedSpot.x, lockedSpot.y);
					await Bun.sleep(300);
					const s3 = await snap();
					assert.equal(s3.hash, s2.hash, "a locked clip was cut");
					assert.equal(s3.project.undo.length, s2.project.undo.length);
					// A: back to 선택 모드, where a drag moves the clip again
					await page.keyboard.press("a");
					await until(
						async () => (await timeline.getAttribute("data-mode")) === "select",
						"the timeline in 선택 모드",
					);
					assert.equal(await pressed("mode-select"), "true");
					assert.equal(await pressed("mode-split"), "false");
					// the left part of the cut clip, at 0.6 s (its middle is under the playhead, whose line scrubs); it moves 0.1 s
					// earlier, where there is room (the right part is behind it)
					const leftPart = { x: ruler.x + 0.6 * pps, y };
					assert.equal(await cursorAt(leftPart), "move");
					await page.mouse.move(leftPart.x, leftPart.y);
					await page.mouse.down();
					await page.mouse.move(leftPart.x - 16, leftPart.y, { steps: 8 });
					await page.mouse.up();
					const s4 = await wait(
						(s) => s.project.undo.length === s3.project.undo.length + 1,
						"the move",
					);
					assert.equal(s4.project.undo.at(-1)?.label, "조각 옮기기");
					assert.notEqual(
						segmentsOf(s4.doc, "trk-over")[0]?.[0],
						0.5 * SECOND,
						"the clip moved",
					);
					await settle(ctx);
					// the toolbar's two buttons do what B and A do
					await page.getByTestId("mode-split").click();
					assert.equal(await timeline.getAttribute("data-mode"), "split");
					await page.getByTestId("mode-select").click();
					assert.equal(await timeline.getAttribute("data-mode"), "select");
					// back to the project as it was
					for (let n = 0; n < 3; n++) {
						await page.keyboard.press("Meta+z");
						await until(
							async () =>
								(await snap()).project.undo.length ===
								s4.project.undo.length - n - 1,
							"an undo",
						);
					}
					assert.equal(
						(await snap()).hash,
						s0.hash,
						"three undos restore the document",
					);
					await settle(ctx);
					return "B put the timeline in 분할 모드 (toolbar and data-mode, crosshair over a clip and its edges, not-allowed over the locked one); a press on the clip cut it at the pointer's frame (조각 나누기, one entry) with the right part selected and no move although the pointer moved on; a press 3 px inside a clip's end cut there and trimmed nothing; the locked track's clip was not cut; A went back (cursors move and ew-resize) and a drag moved the clip again (조각 옮기기); the two toolbar buttons do the same; three undos restored the document";
				},
			},
			{
				id: "snap-drag",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await settle(ctx);
					const pps = await snapScale(page);
					const toggle = page.getByTestId("snap-toggle");
					const stored = () =>
						page.evaluate(() => localStorage.getItem("fishcut.timeline-snap"));
					// 자동 스냅 is on to begin with
					assert.equal(await toggle.getAttribute("aria-pressed"), "true");
					assert.equal(await stored(), null);
					const bStart = s0.doc.tracks
						.find((t) => t.id === "trk-main")
						?.segments.find((x) => x.id === "seg-b")?.at_us;
					assert.equal(bStart, SECOND);
					const overOf = (doc: VideoDocument) =>
						doc.tracks
							.find((t) => t.id === "trk-over")
							?.segments.find((x) => x.id === "seg-over")?.at_us;
					assert.equal(overOf(s0.doc), 0.5 * SECOND);
					// Aim one frame past clip b. Whole CSS pixels give an exact pointer delta in Chromium; the next whole pixel at
					// or past it, since a move keeps whole frames by rounding down and a shorter delta would stay on clip b.
					const dx = Math.ceil(((frame(31) - 0.5 * SECOND) * pps) / SECOND);
					const rawStart = Math.round(0.5 * SECOND + (dx / pps) * SECOND);
					const drag = async (during: () => Promise<void>) => {
						const box = await seg(page, "seg-over").boundingBox();
						if (!box) throw new Error("no box for seg-over");
						const x = Math.round(box.x + box.width * 0.75);
						const y = box.y + box.height / 2;
						await page.mouse.move(x, y);
						await page.mouse.down();
						await page.mouse.move(x + dx, y, { steps: 12 });
						await during();
						await page.mouse.up();
					};
					const guideAt = () =>
						page.getByTestId("drag-guide").getAttribute("data-time-us");
					// on: the start lands on clip b's start and the guide stands there while the pointer is still down
					await drag(async () => {
						await until(
							async () => (await page.getByTestId("drag-guide").count()) === 1,
							"the guide line",
						);
						assert.equal(
							await guideAt(),
							String(SECOND),
							"the guide stands on the edge it stuck to",
						);
					});
					const s1 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"the snapped move",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "조각 옮기기");
					assert.equal(overOf(s1.doc), bStart, "the start stuck to clip b");
					await settle(ctx);
					await page.keyboard.press("Meta+z");
					await wait((s) => s.hash === s0.hash, "the document as it was");
					await settle(ctx);
					// N: off (the button and the kept choice follow); the same drag lands where the pointer put it, a frame on
					await page.keyboard.press("n");
					await until(
						async () => (await toggle.getAttribute("aria-pressed")) === "false",
						"자동 스냅 off",
					);
					assert.equal(await stored(), "off");
					await drag(async () => {
						await until(
							async () => (await page.getByTestId("drag-guide").count()) === 1,
							"the guide line",
						);
						assert.equal(
							await guideAt(),
							String(rawStart),
							"with 자동 스냅 off the guide stands where the pointer put the start",
						);
					});
					const s2 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"the unsnapped move",
					);
					assert.equal(
						overOf(s2.doc),
						frame(31),
						"the start is where the pointer put it (frame 31), not on clip b",
					);
					await settle(ctx);
					await page.keyboard.press("Meta+z");
					await wait((s) => s.hash === s0.hash, "the document as it was");
					await settle(ctx);
					// N again: on
					await page.keyboard.press("n");
					await until(
						async () => (await toggle.getAttribute("aria-pressed")) === "true",
						"자동 스냅 on",
					);
					assert.equal(await stored(), null);
					// the toolbar button does what N does, and it is a screen choice: neither touches the document
					await toggle.click();
					assert.equal(await toggle.getAttribute("aria-pressed"), "false");
					await toggle.click();
					assert.equal(await toggle.getAttribute("aria-pressed"), "true");
					const end = await snap();
					assert.equal(end.hash, s0.hash);
					assert.equal(end.project.undo.length, s0.project.undo.length);
					return "with 자동 스냅 on, dragging the overlay text a frame past clip b put its start on clip b's start and the guide stood there (조각 옮기기, one entry); after N the same drag landed on frame 31 with the guide at the pointer; N and the toolbar button turn 자동 스냅 on and off (aria-pressed, the kept choice) and leave the document alone";
				},
			},
			{
				id: "snap-trim-again",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await settle(ctx);
					const pps = await snapScale(page);
					const startOf = (doc: VideoDocument) =>
						doc.tracks
							.find((t) => t.id === "trk-over")
							?.segments.find((x) => x.id === "seg-over")?.at_us;
					assert.equal(startOf(s0.doc), 0.5 * SECOND);
					// the start edge of the overlay text (a press 2 px inside it), dragged by `dx` px
					const trimStart = async (dx: number) => {
						const box = await seg(page, "seg-over").boundingBox();
						if (!box) throw new Error("no box for seg-over");
						const x = box.x + 2;
						const y = box.y + box.height / 2;
						await page.mouse.move(x, y);
						await page.mouse.down();
						await page.mouse.move(x + dx, y, { steps: 8 });
						await page.mouse.up();
					};
					// a first trim, 0.1 s in: nothing is within reach of 0.6 s, and the playhead follows the edge there
					await trimStart(0.1 * pps);
					const s1 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"the first trim",
					);
					assert.equal(startOf(s1.doc), 0.6 * SECOND);
					await settle(ctx);
					const head = Number(
						await page.getByTestId("playhead").getAttribute("data-time-us"),
					);
					assert.equal(head, 0.6 * SECOND, "the playhead followed the edge");
					// a second trim of one frame: the playhead is on the edge now, but it is the clip's own edge and does
					// not pull it back, so the edge moves one frame
					await trimStart((frame(1) * pps) / SECOND);
					const s2 = await wait(
						(s) => s.project.undo.length === s1.project.undo.length + 1,
						"the second trim",
					);
					assert.equal(
						startOf(s2.doc),
						frame(19),
						"the edge moved a frame, it did not stick back to the playhead",
					);
					await settle(ctx);
					await page.keyboard.press("Meta+z");
					await wait((s) => s.hash === s1.hash, "the second trim undone");
					await page.keyboard.press("Meta+z");
					await wait((s) => s.hash === s0.hash, "the document as it was");
					await settle(ctx);
					return "after one start trim the playhead stands on the clip's own edge; a second trim of one frame still moved the edge to frame 19 instead of sticking back to the playhead";
				},
			},
			{
				id: "keys-in-a-field",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("rail-media").click();
					await page.getByTestId("category-media-search").click();
					const field = page.getByTestId("visual-search-query");
					await field.click();
					const before = await stateOf(ctx);
					await page.keyboard.type("pban");
					await page.keyboard.press("Shift+Meta+B");
					await Bun.sleep(300);
					assert.equal(
						await field.inputValue(),
						"pban",
						"the letters went into the field",
					);
					assert.deepEqual(await stateOf(ctx), before);
					await field.fill("");
					return "p, b, a, n and ⇧⌘B typed in a text field left the document, its history, the mode and the toolbar as they were";
				},
			},
			{
				id: "space-on-buttons",
				async run(ctx) {
					const { page } = ctx;
					const playing = () =>
						page.getByTestId("play-toggle").getAttribute("data-playing");
					const magnet = magnetButton(ctx);
					const entries = async () => (await snap()).project.undo.length;
					const n0 = await entries();
					// near the start, so playing has room before the end
					await seekToFrame(page, 3, FPS);
					assert.equal(await playing(), "0", "stopped at first");
					// by the keyboard: after a Tab the button takes Space and playback stays stopped
					await page.mouse.move(5, 5);
					await page.keyboard.press("Tab");
					await magnet.focus();
					const m0 = await magnet.getAttribute("aria-pressed");
					await page.keyboard.press("Space");
					await until(
						async () => (await magnet.getAttribute("aria-pressed")) !== m0,
						"the focused button pressed by Space",
					);
					await Bun.sleep(300);
					assert.equal(await playing(), "0", "Space did not play");
					await page.keyboard.press("Space");
					await until(
						async () => (await magnet.getAttribute("aria-pressed")) === m0,
						"the button pressed back by Space",
					);
					// by the mouse: a press ends the keyboard walk, the click leaves the focus on the button, and Space plays and
					// pauses
					await magnet.click();
					await until(
						async () => (await magnet.getAttribute("aria-pressed")) !== m0,
						"the click pressed it",
					);
					const m1 = await magnet.getAttribute("aria-pressed");
					await page.keyboard.press("Space");
					await until(
						async () => (await playing()) === "1",
						"Space plays after a click on a button",
					);
					assert.equal(
						await magnet.getAttribute("aria-pressed"),
						m1,
						"the button was not pressed again",
					);
					await page.keyboard.press("Space");
					await until(
						async () => (await playing()) === "0",
						"Space pauses again",
					);
					await magnet.click();
					await until(
						async () => (await magnet.getAttribute("aria-pressed")) === m0,
						"the magnet restored",
					);
					// a clip is a button too, but the timeline plays on Space whichever way the focus got there
					await page.keyboard.press("Tab");
					await page.locator(".tl-seg").first().focus();
					await page.keyboard.press("Space");
					await until(
						async () => (await playing()) === "1",
						"Space plays on a keyboard-focused clip",
					);
					await page.keyboard.press("Space");
					await until(
						async () => (await playing()) === "0",
						"Space pauses on the clip",
					);
					// the magnet is a track setting, one entry per press: two by Space, two by the mouse, none from playing
					assert.equal(await entries(), n0 + 4, "four presses, four entries");
					// the panel fold buttons in the toolbar (#1731) are buttons like the magnet: walked to by Tab, Space folds and
					// unfolds the panel and playback stays stopped (the focus() above only stands in for a Tab; this walks it)
					const fold = page.getByRole("button", {
						name: "속성 패널",
						exact: true,
					});
					await page.mouse.move(5, 5);
					await page.evaluate(() =>
						(document.activeElement as HTMLElement | null)?.blur(),
					);
					let walked = false;
					for (let i = 0; i < 80 && !walked; i++) {
						await page.keyboard.press("Tab");
						walked = await page.evaluate(
							() =>
								document.activeElement?.getAttribute("aria-label") ===
								"속성 패널",
						);
					}
					assert.ok(walked, "Tab reaches the 속성 패널 fold button");
					const open0 = await fold.getAttribute("aria-expanded");
					await page.keyboard.press("Space");
					await until(
						async () => (await fold.getAttribute("aria-expanded")) !== open0,
						"Space on the Tab-focused fold button folds the panel",
					);
					assert.equal(
						await playing(),
						"0",
						"Space on a fold button did not play",
					);
					await page.keyboard.press("Space");
					await until(
						async () => (await fold.getAttribute("aria-expanded")) === open0,
						"Space unfolds it again",
					);
					return "a toolbar button focused by Tab is pressed by Space and playback stays stopped; after a mouse click Space plays and pauses and the button is not pressed again; a clip focused by Tab still plays on Space; the panel fold buttons walked to by Tab fold and unfold on Space";
				},
			},
			{
				id: "region-keys",
				async run(ctx) {
					const { page } = ctx;
					/** What holds the focus: a region's own name (its label or test id), or what else it is. */
					const stop = () =>
						page.evaluate(() => {
							const a = document.activeElement as HTMLElement | null;
							if (!a || a === document.body) return "body";
							const name =
								a.getAttribute("data-testid") ??
								a.getAttribute("aria-label") ??
								a.tagName.toLowerCase();
							// a button may carry a region's name (the fold buttons are named like the panels they fold)
							return a.tagName === "BUTTON" ? `button:${name}` : name;
						});
					const press = async (key: string) => {
						await page.keyboard.press(key);
						return stop();
					};
					const layout = (name: string) =>
						page.getByRole("button", { name, exact: true });
					// Check the five editing regions with AI folded. The layout property suite also walks the AI column.
					const aiToggle = page.getByTestId("ai-dock-toggle");
					if ((await aiToggle.getAttribute("aria-expanded")) === "true")
						await aiToggle.click();
					const state0 = await stateOf(ctx);
					// from nothing focused: F6 goes round the five regions in order and wraps; each stop shows a 2px ring
					await page.mouse.move(5, 5);
					await page.evaluate(() =>
						(document.activeElement as HTMLElement | null)?.blur(),
					);
					const order = [
						"툴바",
						"왼쪽 패널",
						"미리보기",
						"inspector",
						"timeline",
					];
					for (const [i, name] of order.entries()) {
						assert.equal(await press("F6"), name, `F6 press ${i + 1}`);
						const look = await page.evaluate(() => {
							const a = document.activeElement as HTMLElement;
							const c = getComputedStyle(a);
							return {
								visible: a.matches(":focus-visible"),
								outline: `${c.outlineStyle} ${c.outlineWidth}`,
								shadow: c.boxShadow,
								tabindex: a.getAttribute("tabindex"),
							};
						});
						assert.deepEqual(
							look,
							{
								visible: true,
								outline: "solid 2px",
								shadow: "none",
								tabindex: "-1",
							},
							`${name} shows its ring and is out of the Tab order`,
						);
					}
					assert.equal(await press("F6"), "툴바", "F6 wraps to the toolbar");
					assert.equal(
						await press("Shift+F6"),
						"timeline",
						"Shift+F6 wraps back to the timeline",
					);
					assert.equal(await press("Shift+F6"), "inspector");
					// Tab goes on into the region it stands on: the next control after the region, which is inside it
					await page.keyboard.press("Tab");
					assert.ok(
						await page.evaluate(() =>
							document
								.querySelector(".workspace-right")
								?.contains(document.activeElement),
						),
						"Tab from the inspector region goes to a control inside the inspector",
					);
					// the three fold buttons are in the toolbar, so they are the toolbar region: F6 from one goes to the next
					// region and Shift+F6 wraps to the last one
					await layout("왼쪽 패널").focus();
					assert.equal(await stop(), "button:왼쪽 패널");
					assert.equal(await press("F6"), "왼쪽 패널");
					await layout("속성 패널").focus();
					assert.equal(await press("Shift+F6"), "timeline");
					// a side panel's width handle is in no region (it sits in the row after the inspector, before the timeline):
					// F6 goes to the first region after it in the page's order, Shift+F6 to the last one before it
					await page.getByTestId("left-resizer").focus();
					assert.equal(await stop(), "left-resizer");
					assert.equal(await press("F6"), "timeline");
					await page.getByTestId("left-resizer").focus();
					assert.equal(await press("Shift+F6"), "inspector");
					// a click on a bare spot of a region focuses the same container, and the first key after it (Space, to
					// play) turns :focus-visible on: that focus must not wear the ring F6 draws, and it is not marked
					const bareSpot = (sel: string) =>
						page.evaluate((s) => {
							const box = document.querySelector<HTMLElement>(s);
							if (!box) return null;
							const r = box.getBoundingClientRect();
							const own =
								'button,input,select,textarea,a,summary,[tabindex],[role="button"],[contenteditable="true"]';
							for (let fy = 0.95; fy > 0.05; fy -= 0.05)
								for (let fx = 0.05; fx < 0.96; fx += 0.05) {
									const x = r.left + r.width * fx;
									const y = r.top + r.height * fy;
									const hit = document.elementFromPoint(x, y);
									if (hit && box.contains(hit) && hit.closest(own) === box)
										return { x, y };
								}
							return null;
						}, sel);
					const clicked: string[] = [];
					for (const [sel, name] of [
						[".editor-topbar", "툴바"],
						[".workspace-left", "왼쪽 패널"],
						[".workspace-canvas .preview", "미리보기"],
						[".workspace-right .inspector", "inspector"],
						[".workspace-timeline .timeline", "timeline"],
					] as const) {
						const spot = await bareSpot(sel);
						if (!spot) continue; // the left panel is covered by its own panels
						// the focus F6 left on a container keeps its mark until it goes: start from none
						await page.evaluate(() =>
							(document.activeElement as HTMLElement | null)?.blur(),
						);
						await page.mouse.click(spot.x, spot.y);
						assert.equal(await stop(), name, `${name}: the click focuses it`);
						await page.keyboard.press("Space");
						const look = await page.evaluate(() => {
							const a = document.activeElement as HTMLElement;
							const c = getComputedStyle(a);
							return {
								marked: a.hasAttribute("data-region-focus"),
								inset: c.outlineStyle !== "none" && c.outlineOffset === "-2px",
							};
						});
						assert.deepEqual(
							look,
							{ marked: false, inset: false },
							`${name}: a click then Space draws no F6 ring`,
						);
						await page.keyboard.press("Space"); // pause again
						clicked.push(name);
					}
					assert.ok(
						clicked.length >= 3,
						`the click check reached ${clicked.join(", ")}`,
					);
					// F6 after a click marks again, and the ring is back
					await page.keyboard.press("F6");
					assert.equal(
						await page.evaluate(() =>
							document.activeElement?.hasAttribute("data-region-focus"),
						),
						true,
						"F6 marks the region it lands on",
					);
					// a folded panel is skipped
					await layout("속성 패널").click();
					await layout("왼쪽 패널").click();
					assert.equal(await press("F6"), "미리보기", "left folded: skipped");
					assert.equal(
						await press("F6"),
						"timeline",
						"inspector folded: skipped",
					);
					assert.equal(await press("F6"), "툴바");
					assert.equal(await press("Shift+F6"), "timeline");
					assert.equal(await press("Shift+F6"), "미리보기");
					await layout("타임라인").click();
					// from the timeline fold button (in the toolbar), with only the toolbar and the preview shown
					assert.equal(
						await press("F6"),
						"미리보기",
						"all but the preview folded",
					);
					assert.equal(await press("F6"), "툴바");
					assert.equal(await press("F6"), "미리보기");
					for (const name of ["속성 패널", "왼쪽 패널", "타임라인"])
						await layout(name).click();
					// a text field lets F6 go: the typing stays, and nothing is edited
					await page.getByTestId("rail-media").click();
					await page.getByTestId("category-media-search").click();
					const field = page.getByTestId("visual-search-query");
					await field.click();
					await page.keyboard.type("pban");
					assert.equal(
						await press("F6"),
						"미리보기",
						"F6 leaves the field for the next region",
					);
					assert.equal(
						await field.inputValue(),
						"pban",
						"the field kept its text",
					);
					await field.fill("");
					// F6 must not move focus to the hidden editor.
					await page.getByTestId("app-settings").click();
					const dialog = page.getByTestId("settings-view");
					await dialog.waitFor();
					await page.keyboard.press("F6");
					assert.ok(
						await page.evaluate(
							() =>
								!document
									.querySelector('[data-testid="editor"]')
									?.contains(document.activeElement),
						),
						"F6 in Settings leaves the hidden editor untouched",
					);
					await page.keyboard.press("Escape");
					await dialog.waitFor({ state: "detached" });
					assert.deepEqual(
						await stateOf(ctx),
						state0,
						"walking the regions changed no document, history, mode or toolbar state",
					);
					return "F6 walks the toolbar, left panel, preview, inspector and timeline with a 2px ring on each, wraps, Shift+F6 goes back, folded panels are skipped, F6 leaves a text field without touching it, Settings keeps focus away from the hidden editor, the targets are out of the Tab order, a click then Space draws no ring on a region";
				},
			},
		],
	});
}
