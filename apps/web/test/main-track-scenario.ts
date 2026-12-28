// The main track and overlay tracks through the screen (#1094 R4, docs/editor-structure.md 6, 7): a real daemon serves
// the built app and a real headless Chromium works an empty project the way a person does. The empty project shows a
// main track row before any segment exists, with a hint to drop video and pictures there, and no strip for a new
// overlay track until there is a track to sit above. Pictures put in go back to back on the main track; deleting one
// pulls the later ones in. The 자석 button turns the magnet off (a delete then leaves a gap) and on again (the gap
// closes), one history entry each. A bin card dropped on the strip above the top track makes a new overlay track
// above the others; a segment dragged onto the strip makes one too, and the track it left goes away once empty;
// dragged back onto the main track, its overlay track goes away. Track labels follow fixed rules and do not change
// when a segment is selected. Judgements read the daemon's document; main-track.e2e.test.ts maps the steps to
// feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Track, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	binCards,
	createProject,
	importAndInsert,
	mouseDrag,
	openBin,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface MainTrackScenarioOptions {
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

const mainOf = (doc: VideoDocument): Track | undefined =>
	doc.tracks.find((t) => t.main);
const overlays = (doc: VideoDocument): Track[] =>
	doc.tracks.filter((t) => t.type === "visual" && !t.main);
const startsOf = (t: Track | undefined) =>
	(t?.segments ?? []).map((s) => s.at_us);

export async function runMainTrackScenario(
	o: MainTrackScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const files = [
		picture(o.workDir, "main-a.png", "0xcc3333"),
		picture(o.workDir, "main-b.png", "0x33cc33"),
		picture(o.workDir, "main-c.png", "0x3333cc"),
	];
	const extra = picture(o.workDir, "overlay-d.png", "0xcccc33");
	let id = "";
	let dId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const labels = (ctx: StepContext) =>
		ctx.page
			.locator('[data-testid^="track-label-"]')
			.evaluateAll((els) => els.map((e) => e.textContent ?? ""));
	const magnet = (ctx: StepContext) => ctx.page.getByTestId("magnet-toggle");
	const strip = (ctx: StepContext) => ctx.page.getByTestId("new-overlay-drop");
	/** Drags a segment with the mouse until the pointer is over `to`'s middle (a strip or a lane). */
	const dragOnto = async (
		ctx: StepContext,
		segmentId: string,
		to: ReturnType<StepContext["page"]["locator"]>,
	) => {
		const from = await seg(ctx.page, segmentId).boundingBox();
		const box = await to.boundingBox();
		if (!from || !box) throw new Error("drag: no box");
		await mouseDrag(ctx.page, seg(ctx.page, segmentId), {
			dx: 0,
			dy: box.y + box.height / 2 - (from.y + from.height / 2),
		});
	};

	return runScenario({
		name: "main-track",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "main-stand-in",
				async run(ctx) {
					const made = await createProject(ctx, "");
					id = made.id;
					const s0 = await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(mainOf(s0.doc), undefined, "no main track yet");
					await ctx.page.getByTestId("main-stand-in").waitFor();
					assert.equal(
						await ctx.page.getByTestId("track-label-main").textContent(),
						"메인",
					);
					assert.equal(
						await ctx.page.getByTestId("main-drop-hint").count(),
						1,
						"the hint to drop video and pictures",
					);
					assert.equal(await magnet(ctx).isDisabled(), true);
					assert.equal(
						await strip(ctx).count(),
						0,
						"no new-overlay strip before the main track exists",
					);
					await ctx.shot("01-empty-main.png");
					await importAndInsert(ctx.page, files);
					const s1 = await wait(
						ctx,
						(s) => (mainOf(s.doc)?.segments.length ?? 0) === 3,
						"three pictures on the main track",
						30_000,
					);
					const main = mainOf(s1.doc);
					assert.ok(main);
					const [a, b, c] = main.segments;
					assert.ok(a && b && c);
					assert.deepEqual(startsOf(main), [
						0,
						a.duration_us,
						a.duration_us + b.duration_us,
					]);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await ctx.page.getByTestId("main-stand-in").count(), 0);
					assert.equal(
						await ctx.page
							.locator(`.tl-row.is-main[data-track-id="${main.id}"]`)
							.count(),
						1,
					);
					assert.equal(await magnet(ctx).getAttribute("aria-pressed"), "true");
					assert.equal(await strip(ctx).count(), 1, "the strip once it exists");
					return `an empty project showed the main track row with its hint; three pictures went on the main track back to back (${main.id}), the magnet on`;
				},
			},
			{
				id: "main-magnet",
				async run(ctx) {
					const s0 = await snap(ctx);
					const main = mainOf(s0.doc);
					const [a, b, c] = main?.segments ?? [];
					assert.ok(main && a && b && c);
					// magnet on: delete the first, the others pull in
					await seg(ctx.page, a.id).click();
					await ctx.page.getByTestId("delete").click();
					const s1 = await wait(
						ctx,
						(s) => (mainOf(s.doc)?.segments.length ?? 0) === 2,
						"the first picture deleted",
					);
					assert.deepEqual(startsOf(mainOf(s1.doc)), [0, b.duration_us]);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					// magnet off: one entry; a delete now leaves a gap
					await magnet(ctx).click();
					const s2 = await wait(
						ctx,
						(s) => mainOf(s.doc)?.main?.magnet === false,
						"the magnet off",
					);
					assert.equal(s2.project.undo.at(-1)?.label, "자석 끄기");
					assert.equal(s2.project.undo.length, s1.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await magnet(ctx).getAttribute("aria-pressed"), "false");
					await seg(ctx.page, b.id).click();
					await ctx.page.getByTestId("delete").click();
					const s3 = await wait(
						ctx,
						(s) => (mainOf(s.doc)?.segments.length ?? 0) === 1,
						"the second picture deleted",
					);
					assert.deepEqual(
						startsOf(mainOf(s3.doc)),
						[b.duration_us],
						"the gap stays with the magnet off",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.shot("02-magnet-off-gap.png");
					// magnet on again: the gap closes in the same entry
					await magnet(ctx).click();
					const s4 = await wait(
						ctx,
						(s) => mainOf(s.doc)?.main?.magnet === true,
						"the magnet on",
					);
					assert.deepEqual(startsOf(mainOf(s4.doc)), [0], "the gap closed");
					assert.equal(s4.project.undo.at(-1)?.label, "자석 켜기");
					assert.equal(s4.project.undo.length, s3.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					return "magnet on: a delete pulled the rest in; 자석 끄기 (one entry) then a delete left a gap; 자석 켜기 (one entry) closed it";
				},
			},
			{
				id: "overlay-strip",
				async run(ctx) {
					// a bin card dropped on the strip above the top track: a new overlay track above the others
					await openBin(ctx.page);
					const before = await binCards(ctx.page);
					await ctx.page.getByTestId("import-input").setInputFiles([extra]);
					const s0 = await wait(
						ctx,
						(s) => s.doc.assets.some((a) => a.name === "overlay-d.png"),
						"the fourth picture in the bin",
						30_000,
					);
					dId = s0.doc.assets.find((a) => a.name === "overlay-d.png")?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					const card = ctx.page.getByTestId(`bin-card-${dId}`);
					assert.ok(!before.includes(dId));
					await card.dragTo(strip(ctx));
					const s1 = await wait(
						ctx,
						(s) => overlays(s.doc).length === 1,
						"a new overlay track",
					);
					const [o1] = overlays(s1.doc);
					const main = mainOf(s1.doc);
					assert.ok(o1 && main);
					assert.equal(o1.segments[0]?.asset_id, dId);
					assert.ok(
						(o1.layer ?? 0) > (main.layer ?? 0),
						"the new track is above",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await ctx.page.getByTestId(`track-label-${o1.id}`).textContent(),
						"겹침 1",
					);
					// labels follow fixed rules: selecting a segment does not rename tracks
					const shown = await labels(ctx);
					for (const t of [o1, main]) {
						const first = t.segments[0];
						assert.ok(first);
						await seg(ctx.page, first.id).click();
						assert.deepEqual(await labels(ctx), shown, `select on ${t.id}`);
					}
					await ctx.shot("03-overlay-from-card.png");
					return `a card on the strip made overlay track ${o1.id} above the main track in one entry; labels ${JSON.stringify(shown)} stayed while selecting`;
				},
			},
			{
				id: "overlay-drag",
				async run(ctx) {
					const s0 = await snap(ctx);
					const [o1] = overlays(s0.doc);
					const d = o1?.segments[0];
					assert.ok(o1 && d);
					// the segment dragged onto the strip: another new overlay track; the one it left goes away
					await dragOnto(ctx, d.id, strip(ctx));
					const s1 = await wait(
						ctx,
						// the daemon shows a drag before it ends; the entry lands on release
						(s) =>
							s.project.undo.length > s0.project.undo.length &&
							overlays(s.doc).some(
								(t) => t.id !== o1.id && t.segments.some((x) => x.id === d.id),
							),
						"the segment on a new overlay track",
					);
					assert.equal(
						s1.doc.tracks.some((t) => t.id === o1.id),
						false,
						"the emptied overlay track went away",
					);
					assert.equal(overlays(s1.doc).length, 1);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					// dragged back onto the main track: the overlay track goes away
					const main = mainOf(s1.doc);
					assert.ok(main);
					await dragOnto(
						ctx,
						d.id,
						ctx.page.locator(`.tl-lane[data-track-id="${main.id}"]`),
					);
					const s2 = await wait(
						ctx,
						(s) =>
							s.project.undo.length > s1.project.undo.length &&
							mainOf(s.doc)?.segments.some((x) => x.id === d.id) === true,
						"the segment back on the main track",
					);
					assert.equal(s2.project.undo.length, s1.project.undo.length + 1);
					assert.equal(overlays(s2.doc).length, 0, "no overlay track left");
					assert.deepEqual(
						startsOf(mainOf(s2.doc)).slice(0, 1),
						[0],
						"the main track starts at 0",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.shot("04-overlay-gone.png");
					return `dragged onto the strip, the segment made ${overlays(s1.doc)[0]?.id} and ${o1.id} went away; dragged onto the main track, no overlay track was left`;
				},
			},
		],
	});
}
