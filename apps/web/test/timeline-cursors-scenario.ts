// The timeline's cursors (#1633): the pointer says what a press on each thing would do, and while a drag is on the whole
// page keeps the drag's cursor. A real daemon serves the built app and a real headless Chromium works a project with a
// video that has sound, a sound file and a text. Chromium gives the cursor as a keyword (`getComputedStyle`), not the
// picture the system draws, so these steps judge the keyword the screen asks for at the point under the pointer, and
// that the point is on the thing meant. timeline-cursors.e2e.test.ts maps the steps to feature ids; the table of
// cursors is in apps/web/README.md ("타임라인의 커서").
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
import {
	addTextButton,
	cli,
	createProject,
	importAndInsert,
	seekToFrame,
	seg,
	settledScreen,
	snapshot,
} from "./edit-helpers.ts";

export interface TimelineCursorsScenarioOptions {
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

/** Where on a target's box to point (0..1 across and down), the middle by default. */
interface At {
	fx?: number;
	fy?: number;
}

/**
 * The cursor asked for at a point of `selector`'s box, and whether the element there is that target (or inside it):
 * a cursor read over some other element would prove nothing.
 */
async function cursorOf(
	page: Page,
	selector: string,
	at: At = {},
): Promise<{ cursor: string; onTarget: boolean; x: number; y: number }> {
	const target = page.locator(selector).first();
	const box = await target.boundingBox();
	if (!box) throw new Error(`${selector} has no box`);
	const x = box.x + box.width * (at.fx ?? 0.5);
	const y = box.y + box.height * (at.fy ?? 0.5);
	const read = await target.evaluate(
		(el, [px, py]) => {
			const under = document.elementFromPoint(px ?? 0, py ?? 0);
			return {
				cursor: under ? getComputedStyle(under).cursor : "none",
				onTarget: !!under && (under === el || el.contains(under)),
			};
		},
		[x, y] as const,
	);
	return { ...read, x, y };
}

export async function runTimelineCursorsScenario(
	o: TimelineCursorsScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	// a video with sound (its sound band and keyframes), a sound file (fade handles, volume line) and a text
	const video = ffmpeg(join(o.workDir, "clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"testsrc2=s=320x240:r=30:d=4",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:duration=4",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-pix_fmt",
		"yuv420p",
		"-shortest",
	]);
	const tone = ffmpeg(join(o.workDir, "tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=3",
	]);
	let id = "";
	let projectDir = "";
	let videoSeg = "";
	let videoTrack = "";
	let audioSeg = "";
	let audioTrack = "";
	let textSeg = "";
	const keyframeTimes = [500_000, 2_000_000];

	/** Asserts the cursor under the pointer at a point of `selector` and returns one line for the report. */
	const expectCursor = async (
		page: Page,
		name: string,
		selector: string,
		expected: string,
		at?: At,
	) => {
		const got = await cursorOf(page, selector, at);
		assert.ok(
			got.onTarget,
			`${name}: the point (${Math.round(got.x)}, ${Math.round(got.y)}) of ${selector} is under another element`,
		);
		assert.equal(got.cursor, expected, name);
		return `${name} ${expected}`;
	};
	const segSel = (segmentId: string) =>
		`.tl-seg[data-segment-id="${segmentId}"]`;
	const apply = async (commands: unknown) => {
		const r = await cli(o.daemon, [
			"--project",
			projectDir,
			"apply",
			JSON.stringify(commands),
			"--json",
		]);
		assert.equal(r.code, 0, `CLI apply: ${r.stdout} ${r.stderr}`);
	};
	const dragCursor = (page: Page) =>
		page.evaluate(() => document.documentElement.dataset.dragCursor ?? null);
	/** What the page asks for over a spot that is nothing to grab: the editor's path text, at the top of the window. */
	const SPOT = '[data-testid="editor-path"]';
	const spotCursor = (page: Page) =>
		page.locator(SPOT).evaluate((el) => getComputedStyle(el).cursor);
	const select = async (page: Page, segmentId: string) => {
		await seg(page, segmentId).click();
		await until(
			async () =>
				(await page
					.getByTestId("inspector")
					.getAttribute("data-segment-id")) === segmentId,
			`${segmentId} to be selected`,
		);
	};
	const center = async (page: Page, selector: string) => {
		const box = await page.locator(selector).first().boundingBox();
		assert.ok(box, `${selector} has a box`);
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	/**
	 * A drag the way a person makes it: press on `selector`, carry the pointer over to the editor's path text far from
	 * every lane, and show that the page asks for `cursor` there (where it would ask for its own otherwise); then end
	 * it with `end` and show that the page is back to its own cursors. Returns one line for the report.
	 */
	const heldDrag = async (
		page: Page,
		name: string,
		selector: string,
		cursor: string,
		end: "release" | "escape",
		at?: At,
	) => {
		const own = await spotCursor(page);
		assert.notEqual(own, cursor, `${name}: ${SPOT} has its own cursor`);
		const from = await cursorOf(page, selector, at);
		assert.ok(from.onTarget, `${name}: the press point is on ${selector}`);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		// past the slop, along the lane first, so the drag has begun before the pointer leaves it
		await page.mouse.move(from.x + 12, from.y + 2, { steps: 4 });
		const spot = await center(page, SPOT);
		await page.mouse.move(spot.x, spot.y, { steps: 12 });
		assert.equal(
			await dragCursor(page),
			cursor,
			`${name}: held while dragging`,
		);
		assert.equal(
			await spotCursor(page),
			cursor,
			`${name}: over an unrelated element`,
		);
		if (end === "escape") await page.keyboard.press("Escape");
		else await page.mouse.up();
		assert.equal(await dragCursor(page), null, `${name}: let go (${end})`);
		assert.equal(await spotCursor(page), own, `${name}: the page's own again`);
		if (end === "escape") await page.mouse.up();
		return `${name} ${cursor} held, ${end}d`.replace("escaped", "Escape");
	};

	return runScenario({
		name: "timeline-cursors",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx: StepContext) {
					const made = await createProject(ctx, "");
					id = made.id;
					projectDir = made.path;
					await importAndInsert(ctx.page, [video]);
					await settledScreen(ctx.page, ctx.daemon, id);
					await importAndInsert(ctx.page, [tone]);
					await settledScreen(ctx.page, ctx.daemon, id);
					await addTextButton(ctx.page);
					await settledScreen(ctx.page, ctx.daemon, id);
					const s = await snapshot(ctx.daemon, id);
					const all = s.doc.tracks.flatMap((track) =>
						track.segments.map((segment) => ({ segment, track })),
					);
					const v = all.find((x) => x.track.main !== undefined);
					const a = all.find((x) => x.track.type === "audio");
					const t = all.find((x) => x.segment.id !== v?.segment.id && x !== a);
					assert.ok(v && a && t, "a video, a sound and a text on the timeline");
					videoSeg = v.segment.id;
					videoTrack = v.track.id;
					audioSeg = a.segment.id;
					audioTrack = a.track.id;
					textSeg = t.segment.id;
					await apply(
						keyframeTimes.map((at_us, i) => ({
							type: "keyframe.set",
							params: {
								segment_id: videoSeg,
								prop: "opacity",
								at_us,
								value: i === 0 ? 1 : 0.5,
							},
						})),
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the playhead off every cut, so its line is not on a trim edge
					await seekToFrame(ctx.page, 20, FPS);
					return `project ${id}: video ${videoSeg} (main, keyframes at ${keyframeTimes.join(", ")}), sound ${audioSeg} (audio track), text ${textSeg}`;
				},
			},
			{
				id: "cursors-at-rest",
				async run(ctx) {
					const p = ctx.page;
					// nothing selected: Escape clears what the text just added left selected
					await p.keyboard.press("Escape");
					await until(
						async () =>
							(await p
								.getByTestId("inspector")
								.getAttribute("data-segment-id")) === null,
						"the selection to clear",
					);
					const lines: string[] = [];
					// the ruler seeks on a press and scrubs on a drag; it was a text bar
					lines.push(
						await expectCursor(
							p,
							"ruler",
							'[data-testid="timeline-ruler"]',
							"pointer",
							{ fx: 0.5, fy: 0.5 },
						),
					);
					// a clip is carried
					for (const [name, segmentId] of [
						["video clip", videoSeg],
						["sound clip", audioSeg],
						["text clip", textSeg],
					] as const)
						lines.push(
							await expectCursor(p, name, segSel(segmentId), "move", {
								fx: 0.5,
								fy: 0.5,
							}),
						);
					// its edges are trimmed, selected or not
					lines.push(
						await expectCursor(
							p,
							"trim end (clip not selected)",
							`${segSel(audioSeg)} .tl-trim-end`,
							"ew-resize",
						),
					);
					// the playhead's line scrubs
					lines.push(
						await expectCursor(
							p,
							"playhead line",
							'[data-testid="playhead-grip"]',
							"ew-resize",
						),
					);
					// the dividers move up and down
					lines.push(
						await expectCursor(
							p,
							"track row edge",
							`[data-testid="track-resize-${audioTrack}"]`,
							"row-resize",
						),
					);
					lines.push(
						await expectCursor(
							p,
							"timeline top edge",
							'[data-testid="timeline-resizer"]',
							"row-resize",
						),
					);
					// nothing to grab in the empty part of a lane: no cursor of its own
					const empty = await cursorOf(
						p,
						`.tl-lane[data-track-id="${audioTrack}"]`,
						{
							fx: 0.95,
							fy: 0.5,
						},
					);
					lines.push(`empty lane ${empty.cursor}`);
					assert.ok(
						!["move", "ew-resize", "grab", "grabbing", "not-allowed"].includes(
							empty.cursor,
						),
						"an empty lane shows no drag cursor",
					);
					// a switched-off button says so
					const deleteButton = p.getByTestId("delete-left");
					assert.equal(
						await deleteButton.isDisabled(),
						true,
						"nothing selected: the cut-left button is off",
					);
					lines.push(
						await expectCursor(
							p,
							"switched-off button",
							'[data-testid="delete-left"]',
							"not-allowed",
						),
					);
					return lines.join("; ");
				},
			},
			{
				id: "trim-edge-shows",
				async run(ctx) {
					const p = ctx.page;
					const edge = p.locator(`${segSel(audioSeg)} .tl-trim-end`);
					const paint = () =>
						edge.evaluate((el) => getComputedStyle(el).backgroundColor);
					await p.mouse.move(5, 5);
					const before = await paint();
					const c = await center(p, `${segSel(audioSeg)} .tl-trim-end`);
					await p.mouse.move(c.x, c.y);
					const over = await paint();
					assert.notEqual(over, before, "the edge shows under the pointer");
					assert.equal(before, "rgba(0, 0, 0, 0)", "and is clear when not");
					return `a clip's trim edge (not selected) goes from ${before} to ${over} under the pointer`;
				},
			},
			{
				id: "cursors-on-selected",
				async run(ctx) {
					const p = ctx.page;
					const lines: string[] = [];
					// a sound clip's fade handles are knobs carried sideways; its volume line moves up and down
					await select(p, audioSeg);
					lines.push(
						await expectCursor(
							p,
							"fade-in handle",
							`[data-testid="fade-handle-in-${audioSeg}"]`,
							"grab",
						),
					);
					lines.push(
						await expectCursor(
							p,
							"fade-out handle",
							`[data-testid="fade-handle-out-${audioSeg}"]`,
							"grab",
						),
					);
					lines.push(
						await expectCursor(
							p,
							"volume line",
							`[data-testid="volume-line-${audioSeg}"]`,
							"ns-resize",
						),
					);
					lines.push(
						await expectCursor(
							p,
							"trim end (selected)",
							`${segSel(audioSeg)} .tl-trim-end`,
							"ew-resize",
						),
					);
					// a keyframe diamond is carried in time; the value graph's point up and down
					await select(p, videoSeg);
					const first = keyframeTimes[0];
					lines.push(
						await expectCursor(
							p,
							"keyframe diamond",
							`[data-testid="kf-mark-${videoSeg}-${first}"]`,
							"grab",
						),
					);
					await p.keyboard.press("Alt+k");
					await p.getByTestId(`value-graph-${videoSeg}`).waitFor();
					lines.push(
						await expectCursor(
							p,
							"value graph point",
							`[data-testid="value-graph-point-${first}"]`,
							"ns-resize",
						),
					);
					return lines.join("; ");
				},
			},
			{
				id: "cursor-held-while-dragging",
				async run(ctx) {
					const p = ctx.page;
					// the value graph from the last step is closed again so its row does not move the lanes
					await p.keyboard.press("Alt+k");
					await p
						.getByTestId(`value-graph-${videoSeg}`)
						.waitFor({ state: "detached" });
					const lines: string[] = [];
					// a clip carried: `grabbing`; Escape drops the drag and the cursor with it
					const before = (await snapshot(ctx.daemon, id)).hash;
					await select(p, audioSeg);
					lines.push(
						await heldDrag(
							p,
							"carry a clip",
							segSel(audioSeg),
							"grabbing",
							"escape",
							{
								fx: 0.5,
								fy: 0.3,
							},
						),
					);
					lines.push(
						await heldDrag(
							p,
							"trim an edge",
							`${segSel(audioSeg)} .tl-trim-end`,
							"ew-resize",
							"escape",
						),
					);
					lines.push(
						await heldDrag(
							p,
							"fade handle",
							`[data-testid="fade-handle-in-${audioSeg}"]`,
							"grabbing",
							"escape",
						),
					);
					lines.push(
						await heldDrag(
							p,
							"volume line",
							`[data-testid="volume-line-${audioSeg}"]`,
							"ns-resize",
							"escape",
						),
					);
					await select(p, videoSeg);
					lines.push(
						await heldDrag(
							p,
							"keyframe diamond",
							`[data-testid="kf-mark-${videoSeg}-${keyframeTimes[1]}"]`,
							"grabbing",
							"escape",
						),
					);
					assert.equal(
						(await snapshot(ctx.daemon, id)).hash,
						before,
						"Escape dropped every drag: the document is as it was",
					);
					// the pointer let go: a drag that is finished is finished
					lines.push(
						await heldDrag(
							p,
							"scrub the playhead line",
							'[data-testid="playhead-grip"]',
							"ew-resize",
							"release",
							{ fx: 0.5, fy: 0.6 },
						),
					);
					lines.push(
						await heldDrag(
							p,
							"scrub the ruler",
							'[data-testid="timeline-ruler"]',
							"ew-resize",
							"release",
							{ fx: 0.3, fy: 0.5 },
						),
					);
					lines.push(
						await heldDrag(
							p,
							"carry a clip, then let go",
							segSel(textSeg),
							"grabbing",
							"release",
							{ fx: 0.5, fy: 0.5 },
						),
					);
					lines.push(
						await heldDrag(
							p,
							"resize a track row",
							`[data-testid="track-resize-${audioTrack}"]`,
							"row-resize",
							"release",
						),
					);
					lines.push(
						await heldDrag(
							p,
							"resize the timeline",
							'[data-testid="timeline-resizer"]',
							"row-resize",
							"release",
						),
					);
					// a right press on the ruler is no drag: its button-up may never reach the page, so nothing is held
					const ruler = await center(p, '[data-testid="timeline-ruler"]');
					await p.mouse.move(ruler.x, ruler.y);
					await p.mouse.down({ button: "right" });
					assert.equal(
						await dragCursor(p),
						null,
						"a right press on the ruler holds no cursor",
					);
					await p.mouse.up({ button: "right" });
					lines.push("right press on the ruler holds nothing");
					await settledScreen(p, ctx.daemon, id);
					return lines.join("; ");
				},
			},
			{
				id: "cursors-on-locked-track",
				async run(ctx) {
					const p = ctx.page;
					await apply({
						type: "track.set",
						params: { track_id: videoTrack, locked: true },
					});
					await settledScreen(p, ctx.daemon, id);
					await select(p, videoSeg);
					// the drags above left the playhead somewhere on the clip: back off its middle
					await seekToFrame(p, 20, FPS);
					const lines: string[] = [];
					// a press on a locked clip still selects it: its body keeps the arrow
					lines.push(
						await expectCursor(p, "locked clip", segSel(videoSeg), "default", {
							fx: 0.6,
							fy: 0.5,
						}),
					);
					// its edges only trim, and that is refused
					lines.push(
						await expectCursor(
							p,
							"locked trim end",
							`${segSel(videoSeg)} .tl-trim-end`,
							"not-allowed",
						),
					);
					// a keyframe still seeks, but cannot be carried
					lines.push(
						await expectCursor(
							p,
							"locked keyframe diamond",
							`[data-testid="kf-mark-${videoSeg}-${keyframeTimes[0]}"]`,
							"default",
						),
					);
					await p.keyboard.press("Alt+k");
					await p.getByTestId(`value-graph-${videoSeg}`).waitFor();
					lines.push(
						await expectCursor(
							p,
							"locked value graph point",
							`[data-testid="value-graph-point-${keyframeTimes[0]}"]`,
							"not-allowed",
						),
					);
					// the unlocked tracks are as they were
					lines.push(
						await expectCursor(
							p,
							"clip on an unlocked track",
							segSel(audioSeg),
							"move",
						),
					);
					return lines.join("; ");
				},
			},
			{
				id: "grab-areas",
				async run(ctx) {
					const p = ctx.page;
					const width = async (selector: string) =>
						(await p.locator(selector).first().boundingBox())?.width ?? 0;
					const height = async (selector: string) =>
						(await p.locator(selector).first().boundingBox())?.height ?? 0;
					const trim = await width(`${segSel(audioSeg)} .tl-trim-end`);
					const line = await width('[data-testid="playhead-grip"]');
					const row = await height(
						`[data-testid="track-resize-${audioTrack}"]`,
					);
					assert.ok(trim >= 8, `a clip's trim edge is ${trim}px wide`);
					assert.ok(
						line >= 12,
						`the playhead's line is ${line}px wide to grab`,
					);
					assert.ok(row >= 5, `a row's edge is ${row}px tall to grab`);
					return `trim edge ${trim}px, playhead line ${line}px, row edge ${row}px`;
				},
			},
		],
	});
}
