// The hands-on scenario (#1001): what a person does in the first minutes with the mouse and the keyboard, the way
// they would do it, on a real daemon and a real headless Chromium. An empty project has nothing to export (the
// button is off); a video file dropped from the desktop on the timeline starts the main track and a picture dropped
// on the preview goes in at its edge nearest the playhead (#1094); S splits; the arrow keys nudge the selected picture and a run
// of presses is one history entry (one undo brings the hash back), while with nothing selected Left/Right step a
// frame and Escape clears the selection; keys typed into a field stay there, and Enter hands them back; a click
// on an empty lane clears the selection; Cmd/Ctrl + wheel zooms the timeline; double-clicking a text opens its
// words on the preview (typing replaces them, leaving keeps them as one entry, Escape drops them), and loading
// the document's bold text font leaves the screen's own labels as they were. Then (#1010) the 문구 box in 속성: Escape
// drops the typing, Cmd+Enter sends it; a dropped .txt is turned away in words and not copied; a click on a clip
// under the playhead line selects it. Judgements read the daemon's
// document. handling.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { FRAMES, regionTransform } from "@fishcut/core/templates";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	addTextButton,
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

export interface HandlingScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const FPS = { num: 30, den: 1 };
const W = 1080;
const H = 1920;

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

/** Drops `file` on the element `testId` at (fx, fy) of its box, the events a desktop drag sends. */
async function dropFile(
	page: Page,
	testId: string,
	file: string,
	type: string,
	at: { fx: number; fy: number },
): Promise<{ marked: boolean }> {
	const box = await page.getByTestId(testId).boundingBox();
	if (!box) throw new Error(`${testId} has no box`);
	const clientX = box.x + box.width * at.fx;
	const clientY = box.y + box.height * at.fy;
	const name = file.split("/").at(-1) ?? "file";
	const dataTransfer = await page.evaluateHandle(
		({ b64, name, type }) => {
			const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], name, { type }));
			return dt;
		},
		{ b64: readFileSync(file).toString("base64"), name, type },
	);
	const target = page.getByTestId(testId);
	const init = { dataTransfer, clientX, clientY, bubbles: true };
	await target.dispatchEvent("dragenter", init);
	await target.dispatchEvent("dragover", init);
	// the mark is React state set on dragover: wait for it to be drawn
	const marked = await until(
		async () =>
			(await page.getByTestId("drop-mark").count()) > 0 ||
			(await page.locator(".is-drop-target").count()) > 0,
		"the drop mark",
		3000,
	).then(
		() => true,
		() => false,
	);
	await target.dispatchEvent("drop", init);
	return { marked };
}

const kindOf = (doc: VideoDocument, segmentId: string) => {
	const found = segmentOf(doc, segmentId);
	return doc.assets.find((m) => m.id === found?.segment.asset_id)?.kind;
};
const segmentsOfKind = (doc: VideoDocument, kind: string) =>
	doc.tracks
		.flatMap((t) => t.segments)
		.filter((s) => kindOf(doc, s.id) === kind);
const num = (v: unknown, fallback: number) =>
	typeof v === "number" ? v : fallback;

export async function runHandlingScenario(
	o: HandlingScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const video = ffmpeg(join(o.workDir, "dropped.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"testsrc2=s=320x240:r=30:d=1",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-pix_fmt",
		"yuv420p",
	]);
	const picture = ffmpeg(join(o.workDir, "dropped.png"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x3366cc:s=400x300",
		"-frames:v",
		"1",
	]);
	const notes = join(o.workDir, "notes.txt");
	writeFileSync(notes, "not a picture");
	let id = "";
	/** The folder the daemon picked for the "hands" project (#1017). */
	let handsDir = "";
	let videoSeg = "";
	let imageSeg = "";
	let textSeg = "";
	/** Width of a regular-weight screen label before any document font was loaded. */
	let labelWidth = 0;

	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const playhead = (page: Page) =>
		page
			.getByTestId("playhead")
			.getAttribute("data-time-us")
			.then((v) => Number(v));
	const inspected = (page: Page) =>
		page.getByTestId("inspector").getAttribute("data-segment-id");
	/** The rendered width of a regular-weight label in the screen's font. */
	const measureLabel = (page: Page) =>
		page.evaluate(() => {
			const probe = document.createElement("span");
			probe.textContent = "레이어 타임라인 속성 Layers";
			probe.style.cssText =
				"position:absolute;visibility:hidden;font:400 16px var(--font);white-space:nowrap";
			document.body.append(probe);
			const w = probe.getBoundingClientRect().width;
			probe.remove();
			return w;
		});

	return runScenario({
		name: "editing-by-hand",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "empty-export",
				async run(ctx) {
					// #1017: a new project needs no folder; the daemon picks one and answers it
					const made = await createProject(ctx, "");
					id = made.id;
					handsDir = made.path;
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await ctx.page.getByTestId("export").isDisabled(),
						true,
						"an empty project has nothing to export",
					);
					labelWidth = await measureLabel(ctx.page);
					return `empty project ${id}: 내보내기 is off; a regular label is ${labelWidth.toFixed(1)}px`;
				},
			},
			{
				id: "drop-timeline",
				async run(ctx) {
					const s0 = await snap();
					const scroll = await ctx.page
						.getByTestId("timeline-scroll")
						.boundingBox();
					const ruler = await ctx.page
						.getByTestId("timeline-ruler")
						.boundingBox();
					if (!scroll || !ruler) throw new Error("the timeline has no box");
					const pps = await pxPerSecond(ctx.page);
					// the middle of frame 15 (0.5 s) of the lanes
					const fx = (ruler.x - scroll.x + (15.5 / 30) * pps) / scroll.width;
					const { marked } = await dropFile(
						ctx.page,
						"timeline-scroll",
						video,
						"video/mp4",
						{ fx, fy: 0.5 },
					);
					assert.ok(marked, "the timeline marks where the file would go");
					const s = await wait(
						(x) => segmentsOfKind(x.doc, "video").length === 1,
						"the dropped video",
					);
					const v = segmentsOfKind(s.doc, "video")[0];
					assert.ok(v);
					videoSeg = v.id;
					// the empty project has no main track yet: the drop makes one and the clip starts at 0 (#1094)
					assert.equal(v.at_us, 0, "the first clip starts the main track");
					assert.ok(
						segmentOf(s.doc, v.id)?.track.main,
						"the clip is on the main track",
					);
					assert.equal(s.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await ctx.page.getByTestId("export").isDisabled(),
						false,
						"내보내기 is on once there is something",
					);
					return `video dropped at 0.5 s of the timeline -> segment ${v.id} at ${v.at_us} µs on the new main track, one entry; 내보내기 on`;
				},
			},
			{
				id: "drop-preview",
				async run(ctx) {
					await seekToFrame(ctx.page, 20, FPS);
					const at = await playhead(ctx.page);
					const { marked } = await dropFile(
						ctx.page,
						"canvas-overlay",
						picture,
						"image/png",
						{ fx: 0.5, fy: 0.5 },
					);
					assert.ok(marked, "the editor marks that it takes the file");
					const s = await wait(
						(x) => segmentsOfKind(x.doc, "image").length === 1,
						"the dropped picture",
					);
					const p = segmentsOfKind(s.doc, "image")[0];
					assert.ok(p);
					imageSeg = p.id;
					// an empty project keeps the picture on the whole canvas (no placement props)
					assert.equal(p.props.scale_x ?? 1, 1);
					assert.equal(p.props.x ?? 0, 0);
					// the playhead (frame 20) is nearer the clip's end than its start: the picture goes in right after it
					const clip = segmentOf(s.doc, videoSeg);
					assert.equal(segmentOf(s.doc, p.id)?.track.id, clip?.track.id);
					assert.equal(
						p.at_us,
						(clip?.segment.at_us ?? 0) + (clip?.segment.duration_us ?? 0),
						`at the main track edge nearest the playhead (${at})`,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `picture dropped on the preview -> segment ${p.id} at ${p.at_us} µs on the main track, the edge nearest the playhead ${at}`;
				},
			},
			{
				id: "split-key",
				async run(ctx) {
					await seekToFrame(ctx.page, 24, FPS);
					await seg(ctx.page, videoSeg).click();
					const s0 = await snap();
					await ctx.page.keyboard.press("s");
					const s = await wait(
						(x) => x.project.undo.length === s0.project.undo.length + 1,
						"the split",
					);
					assert.equal(s.project.undo.at(-1)?.label, "조각 나누기");
					assert.equal(segmentsOfKind(s.doc, "video").length, 2);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `S on the selected video at frame 24 -> two video segments, one entry "조각 나누기"`;
				},
			},
			{
				id: "nudge",
				async run(ctx) {
					await seg(ctx.page, imageSeg).click();
					await until(
						async () => (await inspected(ctx.page)) === imageSeg,
						"the picture to be selected",
					);
					const s0 = await snap();
					const p0 = segmentOf(s0.doc, imageSeg)?.segment.props ?? {};
					for (let i = 0; i < 5; i++)
						await ctx.page.keyboard.press("ArrowRight");
					await ctx.page.keyboard.press("Shift+ArrowDown");
					const ex = num(p0.x, 0) + (2 * 5) / W;
					const ey = num(p0.y, 0) + (2 * 10) / H;
					const s1 = await wait((x) => {
						const p = segmentOf(x.doc, imageSeg)?.segment.props ?? {};
						return (
							Math.abs(num(p.x, 0) - ex) < 1e-4 &&
							Math.abs(num(p.y, 0) - ey) < 1e-4
						);
					}, "the nudged picture");
					assert.equal(
						s1.project.undo.length,
						s0.project.undo.length + 1,
						"six presses are one entry",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "조금씩 옮기기");
					assert.equal(
						await ctx.page
							.getByTestId("play-toggle")
							.getAttribute("data-playing"),
						"0",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.keyboard.press("Meta+z");
					const undone = await wait(
						(x) => x.project.undo.length === s0.project.undo.length,
						"the undo",
					);
					assert.equal(
						undone.hash,
						s0.hash,
						"one undo takes the whole run back",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// a press after the pause is a new entry
					await ctx.page.keyboard.press("ArrowLeft");
					await wait(
						(x) => x.project.undo.length === s0.project.undo.length + 1,
						"a new nudge",
					);
					await new Promise((r) => setTimeout(r, 700));
					await ctx.page.keyboard.press("ArrowLeft");
					const two = await wait(
						(x) => x.project.undo.length === s0.project.undo.length + 2,
						"a second run",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `5x Right + Shift+Down -> x ${ex.toFixed(4)} y ${ey.toFixed(4)} in one "조금씩 옮기기" entry, one Cmd+Z back to ${short(s0.hash)}; presses 0.7 s apart are two entries (${two.project.undo.length - s0.project.undo.length})`;
				},
			},
			{
				id: "tab-keys",
				async run(ctx) {
					// #1234: a focused tab keeps its arrows, Home and End; the selected picture does not move
					const { page } = ctx;
					await seg(page, imageSeg).click();
					await until(
						async () => (await inspected(page)) === imageSeg,
						"the picture to be selected",
					);
					const s0 = await snap();
					const tabs = page.locator(
						'[data-testid="inspector-tabs"] [role="tab"]',
					);
					const ids = await tabs.evaluateAll((els) =>
						els.map((e) => (e as HTMLElement).dataset.testid ?? ""),
					);
					assert.ok(ids.length >= 3, `the picture's tabs (${ids.join(", ")})`);
					const picked = () =>
						page
							.locator(
								'[data-testid="inspector-tabs"] [role="tab"][aria-selected="true"]',
							)
							.getAttribute("data-testid");
					const focused = () =>
						page.evaluate(
							() =>
								(document.activeElement as HTMLElement | null)?.dataset.testid,
						);
					await tabs.first().focus();
					for (const [k, want, what] of [
						["ArrowRight", ids[1], "ArrowRight picks the next tab"],
						["End", ids.at(-1), "End picks the last tab"],
						["Home", ids[0], "Home picks the first tab"],
						[
							"ArrowLeft",
							ids.at(-1),
							"ArrowLeft from the first wraps to the last",
						],
						[
							"ArrowRight",
							ids[0],
							"ArrowRight from the last wraps to the first",
						],
					] as const) {
						await page.keyboard.press(k);
						await until(
							async () =>
								(await picked()) === want && (await focused()) === want,
							what,
						);
					}
					await new Promise((r) => setTimeout(r, 300));
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "the picture did not move");
					assert.equal(
						s1.project.undo.length,
						s0.project.undo.length,
						"no 조금씩 옮기기 entry",
					);
					return `with the picture selected, the inspector's tabs (${ids.join(", ")}) take ArrowRight, End, Home and the wrap; the document stays ${short(s0.hash)}`;
				},
			},
			{
				id: "control-keys",
				async run(ctx) {
					// #1234: the radios of a radio group (트랙 높이, Base UI spans, not <input>s) keep their arrows, and a
					// switch (균일한 크기 조정) turns with Enter; the selected picture does not move. Space stays the
					// editor's play key on a switch, as on every button and checkbox (keys.ts)
					const { page } = ctx;
					await seg(page, imageSeg).click();
					await until(
						async () => (await inspected(page)) === imageSeg,
						"the picture to be selected",
					);
					const s0 = await snap();
					const focused = () =>
						page.evaluate(
							() =>
								(document.activeElement as HTMLElement | null)?.dataset.testid,
						);
					await page.getByTestId("track-settings").click();
					const group = page.getByRole("radiogroup", { name: "트랙 높이" });
					await group.waitFor();
					const radios = group.getByRole("radio");
					assert.equal(await radios.count(), 3, "낮게, 기본, 높게");
					const picked = () =>
						group
							.locator('[role="radio"][aria-checked="true"]')
							.getAttribute("data-testid");
					assert.equal(await picked(), "track-height-default");
					await page.getByTestId("track-height-default").focus();
					for (const [k, want, what] of [
						["ArrowDown", "track-height-high", "ArrowDown picks 높게"],
						[
							"ArrowDown",
							"track-height-low",
							"ArrowDown from 높게 wraps to 낮게",
						],
						["ArrowUp", "track-height-high", "ArrowUp from 낮게 wraps to 높게"],
						["ArrowLeft", "track-height-default", "ArrowLeft picks 기본"],
					] as const) {
						await page.keyboard.press(k);
						await until(
							async () =>
								(await picked()) === want && (await focused()) === want,
							what,
						);
					}
					// one tab stop per group: Tab leaves 트랙 높이 for the picked 오디오 파형 크기 radio
					await page.keyboard.press("Tab");
					const next = await focused();
					assert.ok(
						next?.startsWith("wave-size-") &&
							(await page.getByTestId(next).getAttribute("aria-checked")) ===
								"true",
						`Tab goes to the next group's picked radio (${next})`,
					);
					await page.keyboard.press("Escape");
					await group.waitFor({ state: "detached" });
					// the scale lock is a switch: role, aria-checked, Enter turns it
					await page.getByTestId("inspector-tab-main").click();
					const basic = page.getByTestId("inspector-subtab-basic");
					if (await basic.count()) await basic.click();
					const lock = page.getByTestId("scale-lock");
					assert.equal(await lock.getAttribute("role"), "switch");
					const on = () => lock.getAttribute("aria-checked");
					const was = await on();
					await lock.focus();
					await page.keyboard.press("Enter");
					await until(
						async () => (await on()) !== was,
						"Enter turns the switch",
					);
					await page.keyboard.press("Enter");
					await until(async () => (await on()) === was, "Enter turns it back");
					await new Promise((r) => setTimeout(r, 300));
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "the picture did not move");
					assert.equal(
						s1.project.undo.length,
						s0.project.undo.length,
						"no 조금씩 옮기기 entry",
					);
					return `with the picture selected, 트랙 높이 takes ArrowDown, ArrowUp, ArrowLeft and the wrap, Tab moves to 오디오 파형 크기 (${next}); 균일한 크기 조정 turns with Enter; the document stays ${short(s0.hash)}`;
				},
			},
			{
				id: "frame-keys",
				async run(ctx) {
					await ctx.page.keyboard.press("Escape");
					await until(
						async () => (await inspected(ctx.page)) === null,
						"Escape to clear the selection",
					);
					// #79, 9b9e508cb: the preview must not capture the keyboard away from the editor after a picture click.
					const canvas = await ctx.page
						.getByTestId("preview-canvas")
						.boundingBox();
					if (!canvas) throw new Error("the preview has no canvas");
					const transport = ctx.page.getByTestId("play-toggle");
					for (const fraction of [0.2, 0.5, 0.8]) {
						await ctx.page.mouse.click(
							canvas.x + canvas.width * fraction,
							canvas.y + canvas.height / 2,
						);
						await ctx.page.keyboard.press("Space");
						await until(
							async () =>
								(await transport.getAttribute("data-playing")) === "1",
							"space after preview click starts playback",
						);
						await ctx.page.keyboard.press("Space");
						await until(
							async () =>
								(await transport.getAttribute("data-playing")) === "0",
							"space pauses playback",
						);
						await ctx.page.keyboard.press("Escape");
					}
					const t0 = await playhead(ctx.page);
					const s0 = await snap();
					await ctx.page.keyboard.press("ArrowRight");
					await until(
						async () => (await playhead(ctx.page)) > t0,
						"a frame step",
					);
					const t1 = await playhead(ctx.page);
					await ctx.page.keyboard.press("ArrowLeft");
					await until(
						async () => (await playhead(ctx.page)) < t1,
						"a frame step back",
					);
					assert.equal(
						(await snap()).project.undo.length,
						s0.project.undo.length,
					);
					return `Escape cleared the selection; Right ${t0} -> ${t1} µs, Left back; no entry`;
				},
			},
			{
				id: "keys-in-fields",
				async run(ctx) {
					await seg(ctx.page, imageSeg).click();
					const field = ctx.page.getByTestId("field-opacity");
					await field.click();
					const s0 = await snap();
					await field.press("Backspace");
					await field.press("s");
					await field.press("Space");
					await field.press("ArrowLeft");
					await new Promise((r) => setTimeout(r, 300));
					const s1 = await snap();
					assert.equal(
						s1.hash,
						s0.hash,
						"keys typed in a field change nothing",
					);
					assert.ok(
						segmentOf(s1.doc, imageSeg),
						"Backspace in a field kept the picture",
					);
					assert.equal(
						await ctx.page
							.getByTestId("play-toggle")
							.getAttribute("data-playing"),
						"0",
					);
					await field.fill("50"); // percent (#1005)
					await field.press("Enter");
					const s2 = await wait(
						(x) => segmentOf(x.doc, imageSeg)?.segment.props.opacity === 0.5,
						"the opacity",
					);
					assert.equal(s2.project.undo.length, s0.project.undo.length + 1);
					assert.notEqual(
						await ctx.page.evaluate(() => document.activeElement?.tagName),
						"INPUT",
						"Enter hands the keys back",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `Backspace, s, Space, Left in 불투명도 changed nothing; 50% + Enter -> one entry, focus left the field`;
				},
			},
			{
				id: "lane-click",
				async run(ctx) {
					await seg(ctx.page, imageSeg).click();
					await until(
						async () => (await inspected(ctx.page)) === imageSeg,
						"the picture to be selected",
					);
					const lane = ctx.page.locator(
						`.tl-lane:has([data-segment-id="${imageSeg}"])`,
					);
					// an empty part: past the lane's last clip. The first media fitted the zoom to the whole timeline
					// (#1141); fit the whole timeline in view, then zoom out once to open room after it
					await ctx.page.getByTestId("zoom-fit").click();
					await ctx.page.getByTestId("zoom-out").click();
					await ctx.page
						.getByTestId("timeline-scroll")
						.evaluate((el) => el.scrollTo({ left: 0 }));
					const box = await lane.boundingBox();
					if (!box) throw new Error("the lane has no box");
					const end = await lane.evaluate((el) =>
						Math.max(
							...Array.from(
								el.querySelectorAll(".tl-seg"),
								(s) => s.getBoundingClientRect().right,
							),
						),
					);
					const visible = await ctx.page
						.getByTestId("timeline-scroll")
						.boundingBox();
					const right = Math.min(
						box.x + box.width,
						(visible?.x ?? 0) + (visible?.width ?? box.width),
					);
					assert.ok(
						right - end > 8,
						`room after the last clip (clip ends ${end}, lane ${box.x}+${box.width}, view ${visible?.x}+${visible?.width})`,
					);
					await ctx.page.mouse.click((end + right) / 2, box.y + box.height / 2);
					await until(
						async () => (await inspected(ctx.page)) === null,
						"the selection to clear",
					);
					// the pointer says what a press does: move on a clip, trim on its edges
					const cursors = await seg(ctx.page, imageSeg).evaluate((el) => ({
						clip: getComputedStyle(el).cursor,
						edge: getComputedStyle(el.querySelector(".tl-trim-end") as Element)
							.cursor,
					}));
					assert.equal(cursors.clip, "move");
					assert.equal(cursors.edge, "ew-resize");
					return `a click on an empty part of a lane clears the selection (and seeks); cursor ${cursors.clip} on a clip, ${cursors.edge} on its edges`;
				},
			},
			{
				id: "wheel-zoom",
				async run(ctx) {
					const scroll = await ctx.page
						.getByTestId("timeline-scroll")
						.boundingBox();
					if (!scroll) throw new Error("the timeline has no box");
					await ctx.page.mouse.move(scroll.x + 400, scroll.y + 60);
					const z0 = await pxPerSecond(ctx.page);
					await ctx.page.keyboard.down("Control");
					await ctx.page.mouse.wheel(0, -120);
					await ctx.page.keyboard.up("Control");
					await until(
						async () => (await pxPerSecond(ctx.page)) > z0,
						"zoom in",
					);
					const z1 = await pxPerSecond(ctx.page);
					await ctx.page.keyboard.down("Meta");
					await ctx.page.mouse.wheel(0, 240);
					await ctx.page.keyboard.up("Meta");
					await until(
						async () => (await pxPerSecond(ctx.page)) < z1,
						"zoom out",
					);
					const z2 = await pxPerSecond(ctx.page);
					// #79, f92438ba4. A single notch has a bounded scale change even on wheels reporting large deltas.
					for (const delta of [160, 480, 1400]) {
						for (const [modifier, direction] of [
							["Control", -1],
							["Meta", 1],
						] as const) {
							const before = await pxPerSecond(ctx.page);
							await ctx.page.keyboard.down(modifier);
							try {
								await ctx.page.mouse.wheel(0, direction * delta);
								await until(
									async () =>
										direction < 0
											? (await pxPerSecond(ctx.page)) > before
											: (await pxPerSecond(ctx.page)) < before,
									"wheel zoom state to update",
								);
							} finally {
								await ctx.page.keyboard.up(modifier);
							}
							const after = await pxPerSecond(ctx.page);
							const factor = direction < 0 ? after / before : before / after;
							assert.ok(
								factor <= 1.5 + 0.0001,
								`one wheel event of ${delta} changed zoom by ${factor}`,
							);
						}
					}
					return `Ctrl+wheel up ${z0.toFixed(0)} -> ${z1.toFixed(0)} px/s, Cmd+wheel down -> ${z2.toFixed(0)} px/s`;
				},
			},
			{
				id: "text-on-preview",
				async run(ctx) {
					await ctx.page.getByTestId("to-start").click();
					await addTextButton(ctx.page);
					const s0 = await wait(
						(x) => segmentsOfKind(x.doc, "text").length === 1,
						"the text",
					);
					textSeg = segmentsOfKind(s0.doc, "text")[0]?.id ?? "";
					const added = s0.doc.assets.find(
						(m) => m.id === segmentOf(s0.doc, textSeg)?.segment.asset_id,
					);
					assert.equal(
						added?.props.font_size,
						96,
						"a new text gets the readable default size",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// data-selected names the selection only once the drawn frame shows it: the double click picks from
					// that frame (#1194)
					const untilChosen = () =>
						until(
							async () =>
								(await ctx.page
									.getByTestId("canvas-overlay")
									.getAttribute("data-selected")) === textSeg,
							"the text selected on the preview",
						);
					await untilChosen();
					const box = await ctx.page
						.getByTestId("canvas-selection")
						.boundingBox();
					if (!box) throw new Error("no selection box");
					await ctx.page.mouse.dblclick(
						box.x + box.width / 2,
						box.y + box.height / 2,
					);
					const editor = ctx.page.getByTestId("canvas-text-edit");
					await editor.waitFor();
					await ctx.page.keyboard.type("새 문구");
					// an Enter pressed to finish leaves no empty line at the end
					await ctx.page.keyboard.press("Enter");
					await ctx.shot("text-on-preview-typing.png");
					// leaving the box keeps the words
					await ctx.page
						.getByTestId("timeline-ruler")
						.click({ position: { x: 4, y: 8 } });
					const s1 = await wait(
						(x) => x.project.undo.length === s0.project.undo.length + 1,
						"the words",
					);
					const mat = s1.doc.assets.find(
						(m) => m.id === segmentOf(s1.doc, textSeg)?.segment.asset_id,
					);
					assert.equal(mat?.props.text, "새 문구", "typing replaced the words");
					assert.equal(s1.project.undo.at(-1)?.label, "글자 고치기");
					await settledScreen(ctx.page, ctx.daemon, id);
					// Escape drops a change
					await ctx.page.getByTestId("canvas-overlay").click({
						position: { x: 4, y: 4 },
					});
					await seg(ctx.page, textSeg).click();
					await untilChosen();
					const box2 = await ctx.page
						.getByTestId("canvas-selection")
						.boundingBox();
					if (!box2) throw new Error("no selection box");
					await ctx.page.mouse.dblclick(
						box2.x + box2.width / 2,
						box2.y + box2.height / 2,
					);
					await editor.waitFor();
					await ctx.page.keyboard.type("버릴 글");
					await ctx.page.keyboard.press("Escape");
					await until(
						async () => (await editor.count()) === 0,
						"the editor to close",
					);
					await new Promise((r) => setTimeout(r, 300));
					const s2 = await snap();
					assert.equal(s2.hash, s1.hash, "Escape sent nothing");
					// the bold text font the preview loaded did not change the screen's own labels
					const after = await measureLabel(ctx.page);
					assert.ok(
						Math.abs(after - labelWidth) < 0.5,
						`a regular label stays ${labelWidth.toFixed(1)}px (now ${after.toFixed(1)}px)`,
					);
					return `new text at 96 px; double-click -> words on the preview, typing replaced them ("새 문구" + Enter -> "새 문구", one "글자 고치기" entry); Escape dropped "버릴 글"; labels ${after.toFixed(1)}px as before`;
				},
			},
			{
				id: "text-field-keys",
				async run(ctx) {
					// #1010: the 문구 box in 속성 behaves like the box on the preview
					await seg(ctx.page, textSeg).click();
					const box = ctx.page.getByTestId("text-content");
					await box.click();
					const s0 = await snap();
					const before = await box.inputValue();
					await ctx.page.keyboard.press("End");
					await ctx.page.keyboard.type(" 버릴 말");
					await ctx.page.keyboard.press("Escape");
					await new Promise((r) => setTimeout(r, 300));
					assert.notEqual(
						await ctx.page.evaluate(() => document.activeElement?.tagName),
						"TEXTAREA",
						"Escape leaves the box",
					);
					assert.equal(
						await box.inputValue(),
						before,
						"Escape drops the typing",
					);
					// leaving afterwards (a click elsewhere) sends nothing either
					await ctx.page
						.getByTestId("timeline-ruler")
						.click({ position: { x: 4, y: 8 } });
					await new Promise((r) => setTimeout(r, 300));
					assert.equal((await snap()).hash, s0.hash, "Escape sent nothing");
					await seg(ctx.page, textSeg).click();
					await box.click();
					await ctx.page.keyboard.press("End");
					await ctx.page.keyboard.type(" 더함");
					await ctx.page.keyboard.press("Meta+Enter");
					const s1 = await wait(
						(x) => x.project.undo.length === s0.project.undo.length + 1,
						"the words",
					);
					const mat = s1.doc.assets.find(
						(m) => m.id === segmentOf(s1.doc, textSeg)?.segment.asset_id,
					);
					assert.equal(mat?.props.text, `${before} 더함`);
					assert.notEqual(
						await ctx.page.evaluate(() => document.activeElement?.tagName),
						"TEXTAREA",
						"Cmd+Enter leaves the box",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `속성 문구: Escape dropped " 버릴 말" and left the box (no entry); Cmd+Enter sent "${mat?.props.text}" (one entry)`;
				},
			},
			{
				id: "drop-unsupported",
				async run(ctx) {
					const s0 = await snap();
					await dropFile(ctx.page, "timeline-scroll", notes, "text/plain", {
						fx: 0.5,
						fy: 0.5,
					});
					const band = ctx.page.getByTestId("edit-error");
					await band.waitFor();
					const said = await band.innerText();
					assert.match(said, /notes\.txt: 영상, 사진, 오디오 파일만/);
					await new Promise((r) => setTimeout(r, 300));
					assert.equal((await snap()).hash, s0.hash);
					assert.equal(
						existsSync(join(handsDir, "media/imported/notes.txt")),
						false,
						"the file was not copied into the project",
					);
					await ctx.shot("drop-unsupported.png");
					// the message closes with its button (#1700)
					await band.getByTestId("edit-error-close").click();
					await until(
						async () => (await band.count()) === 0,
						"the closed band to go",
					);
					return `a dropped .txt: "${said}", nothing changed or copied; 닫기 took the band away`;
				},
			},
			{
				id: "click-under-playhead",
				async run(ctx) {
					// #1010: the playhead's 12 px grab band on the lanes must not swallow a click on a clip under it
					const clip = await seg(ctx.page, imageSeg).boundingBox();
					const ruler = await ctx.page
						.getByTestId("timeline-ruler")
						.boundingBox();
					if (!clip || !ruler) throw new Error("no clip or ruler box");
					const x = clip.x + clip.width / 2;
					await ctx.page.mouse.click(x, ruler.y + ruler.height / 2);
					await ctx.page.keyboard.press("Escape");
					await until(
						async () => (await inspected(ctx.page)) === null,
						"no selection",
					);
					const grip = await ctx.page
						.getByTestId("playhead-grip")
						.boundingBox();
					if (!grip) throw new Error("no grip");
					const gx = grip.x + grip.width / 2;
					const y = clip.y + clip.height / 2;
					const under = await ctx.page.evaluate(
						([px, py]) =>
							document
								.elementFromPoint(px as number, py as number)
								?.getAttribute("data-testid"),
						[gx, y],
					);
					assert.equal(
						under,
						"playhead-grip",
						"the press lands on the grab band",
					);
					const t0 = await playhead(ctx.page);
					await ctx.page.mouse.click(gx, y);
					await until(
						async () => (await inspected(ctx.page)) === imageSeg,
						"the clip under the playhead to be selected",
					);
					assert.equal(await playhead(ctx.page), t0, "a click does not seek");
					return `a click on the clip under the playhead line selects it (playhead stays at ${t0} µs)`;
				},
			},
			{
				id: "frame-project-media",
				async run(ctx) {
					ctx.page = ctx.dashboard;
					await ctx.page.goto(await ctx.daemon.launchUrl());
					id = (await createProject(ctx, "letterbox")).id;
					await wait(
						(x) => x.doc.tracks.some((t) => t.id === "trk_card_title"),
						"the letterbox tracks",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("rail-media").click();
					// one from the button, one dropped on the preview: both fitted to the screen region
					await importAndInsert(ctx.page, picture);
					await wait(
						(x) => segmentsOfKind(x.doc, "image").length === 1,
						"the picked picture",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await dropFile(ctx.page, "canvas-overlay", video, "video/mp4", {
						fx: 0.5,
						fy: 0.5,
					});
					const s = await wait(
						(x) => segmentsOfKind(x.doc, "video").length === 1,
						"the dropped video",
					);
					const frame = FRAMES.find((f) => f.id === "letterbox");
					if (!frame) throw new Error("no letterbox frame");
					const expectFor = (w: number, h: number) =>
						regionTransform(frame, frame.regions.screen, {
							width: w,
							height: h,
						});
					const pic = segmentsOfKind(s.doc, "image")[0];
					const clip = segmentsOfKind(s.doc, "video")[0];
					assert.ok(pic && clip);
					assert.deepEqual(
						{
							x: pic.props.x,
							y: pic.props.y,
							scale_x: pic.props.scale_x,
							scale_y: pic.props.scale_y,
						},
						expectFor(400, 300),
					);
					assert.deepEqual(
						{
							x: clip.props.x,
							y: clip.props.y,
							scale_x: clip.props.scale_x,
							scale_y: clip.props.scale_y,
						},
						expectFor(320, 240),
					);
					for (const seg of [pic, clip])
						assert.equal(
							seg.props.scale_x,
							seg.props.scale_y,
							"a 4:3 file keeps its shape in the 6:5 screen region",
						);
					// the frame's screen track is the main track (B4 default): both files are on it, one after another
					for (const seg of [pic, clip]) {
						const track = segmentOf(s.doc, seg.id)?.track;
						assert.equal(
							track?.id,
							"trk_screen",
							"on the frame's screen track",
						);
						assert.ok(track?.main, "the screen track is the main track");
					}
					const [first, second] = [pic, clip].sort((a, b) => a.at_us - b.at_us);
					assert.equal(
						second?.at_us,
						(first?.at_us ?? 0) + (first?.duration_us ?? 0),
						"the second file follows the first",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `letterbox: picked picture and dropped video fitted inside the screen region without distortion (${JSON.stringify(expectFor(400, 300))}), one after another on the screen track (the main track)`;
				},
			},
		],
	});
}
