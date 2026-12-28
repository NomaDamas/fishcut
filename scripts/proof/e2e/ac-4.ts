// AC-4: WHEN a clip is moved in the web UI and then undone THE SYSTEM SHALL return the document to a hash equal to
// the starting one, and WHEN the AI edits through the CLI THE SYSTEM SHALL let the UI undo that edit as one
// history entry.
//   1. drag-undo   a real mouse drag in headless Chromium moves a clip (time and track) = one history entry; the
//                  undo button returns the daemon's document to the starting hash (redo returns the dragged one)
//   2. ai-undo     the real CLI applies an AI turn of two batches with one --group; one click on the undo button
//                  returns the document to the hash before the turn
// Hashes are of the document the daemon holds (scripts/proof/e2e/document-hash.ts), not the page's copy.
// Builds the web app into the work folder and starts its own daemon serving it (lib/daemon.sh, temp socket and
// port). Prints one PASS/FAIL line per part, then a summary line; exit 0 only when both pass.
//   bun scripts/proof/e2e/ac-4.ts [--work <folder>] [--out <folder for screenshots and report.json>]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildWeb } from "../../../apps/web/build.ts";
import {
	cli,
	mouseDrag,
	openProject,
	pxPerSecond,
	seg,
	segmentOf,
	settledScreen,
	short,
	snapshot,
	untilDaemon,
} from "../../../apps/web/test/edit-helpers.ts";
import { writeFixtureProject } from "../../../apps/web/test/fixture-project.ts";
import { startDaemon } from "./daemon.ts";
import { reportLines, runScenario } from "./scenario.ts";

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: { work: { type: "string" }, out: { type: "string" } },
});
const work =
	values.work ??
	process.env.FISHCUT_PROOF_WORK ??
	mkdtempSync(join(tmpdir(), "ac4."));
const outDir = values.out ?? join(work, "out");
mkdirSync(work, { recursive: true });
const projectDir = join(work, "project");
writeFixtureProject(projectDir);

const web = await buildWeb(join(work, "dist"));
const daemon = await startDaemon({
	attach: false,
	env: { FISHCUT_WEB_DIR: web },
});
let id = "";
let start = "";
const lines: string[] = [];
try {
	const report = await runScenario({
		name: "ac-4",
		url: await daemon.launchUrl(),
		daemon,
		outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "open",
				async run(ctx) {
					id = await openProject(ctx, projectDir);
					const s = await settledScreen(ctx.page, ctx.daemon, id);
					start = s.hash;
					return `fixture open, starting hash ${short(start)}`;
				},
			},
			{
				id: "drag-undo",
				async run(ctx) {
					const before = await snapshot(ctx.daemon, id);
					const from = segmentOf(before.doc, "seg-caption");
					if (!from) throw new Error("the fixture has no seg-caption");
					// a free lane for the clip: the drag moves it in time and onto that track
					await ctx.page.getByTestId("add-track-visual").click();
					const added = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.doc.tracks.length === before.doc.tracks.length + 1,
						"the new track",
					);
					const lane = added.doc.tracks.find(
						(t) => !before.doc.tracks.some((b) => b.id === t.id),
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const laneBox = await ctx.page
						.locator(`.tl-lane[data-track-id="${lane?.id}"]`)
						.boundingBox();
					const clipBox = await seg(ctx.page, "seg-caption").boundingBox();
					if (!laneBox || !clipBox) throw new Error("no lane or clip box");
					const pps = await pxPerSecond(ctx.page);
					const entries = added.project.undo.length;
					await mouseDrag(
						ctx.page,
						seg(ctx.page, "seg-caption"),
						{
							dx: -0.3 * pps,
							dy:
								laneBox.y +
								laneBox.height / 2 -
								(clipBox.y + clipBox.height / 2),
						},
						{ steps: 20 },
					);
					const moved = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.project.undo.length === entries + 1,
						"the drag to commit as one entry",
					);
					const now = segmentOf(moved.doc, "seg-caption");
					assert.equal(now?.track.id, lane?.id, "the clip changed track");
					assert.notEqual(
						now?.segment.at_us,
						from.segment.at_us,
						"the clip moved in time",
					);
					assert.notEqual(
						moved.hash,
						added.hash,
						"the drag changed the document",
					);
					await settledScreen(ctx.page, ctx.daemon, id);

					await ctx.page.getByTestId("undo").click();
					const undone = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.project.undo.length === entries,
						"the undo",
					);
					assert.equal(
						undone.hash,
						added.hash,
						"undo returns to the hash before the drag",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("redo").click();
					await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.hash === moved.hash,
						"the redo",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("undo").click();
					await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.hash === added.hash,
						"the second undo",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// and undoing the track the step added gives back the very first document
					await ctx.page.getByTestId("undo").click();
					const first = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.hash === start,
						"the document at open",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `drag (20 mouse moves, ${from.track.id} -> ${lane?.id}, ${from.segment.at_us} -> ${now?.segment.at_us} µs) = 1 entry; undo -> ${short(undone.hash)} = before the drag; redo/undo round trip; one more undo -> ${short(first.hash)} = starting hash`;
				},
			},
			{
				id: "ai-undo",
				async run(ctx) {
					const before = await settledScreen(ctx.page, ctx.daemon, id);
					const group = `ac4-turn-${Date.now()}`;
					const batches = [
						[
							{ type: "track.add", params: { id: "ai-trk", type: "visual" } },
							{
								type: "segment.add",
								params: {
									track_id: "ai-trk",
									id: "ai-text",
									asset: {
										id: "ai-text-m",
										kind: "text",
										props: { text: "AI가 넣은 글자" },
									},
									at_us: 0,
									duration_us: 1_000_000,
								},
							},
						],
						[
							{
								type: "segment.set_transform",
								params: {
									segment_id: "ai-text",
									props: { y: -0.5, opacity: 0.9 },
								},
							},
							{
								type: "segment.move",
								params: { segment_id: "seg-caption", at_us: 1_200_000 },
							},
						],
					];
					for (const [i, batch] of batches.entries()) {
						const r = await cli(ctx.daemon, [
							"--project",
							projectDir,
							"apply",
							JSON.stringify(batch),
							"--group",
							group,
							"--json",
						]);
						assert.equal(
							r.code,
							0,
							`CLI batch ${i + 1}: ${r.stdout} ${r.stderr}`,
						);
					}
					const ai = await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						ai.project.undo.length,
						before.project.undo.length + 2,
						"two AI batches",
					);
					assert.ok(
						ai.project.undo
							.slice(-2)
							.every((e) => e.actor === "ai" && e.group === group),
						"both entries are the AI's, in one group",
					);
					assert.notEqual(ai.hash, before.hash);
					await seg(ctx.page, "ai-text").waitFor();
					await ctx.page.getByTestId("undo").click();
					const back = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.project.undo.length === before.project.undo.length,
						"one undo of the AI turn",
					);
					assert.equal(
						back.hash,
						before.hash,
						"one click returns to the hash before the AI turn",
					);
					assert.equal(
						back.project.redo.length,
						2,
						"both batches wait to be redone",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await seg(ctx.page, "ai-text").count(),
						0,
						"the AI's text is gone from the timeline",
					);
					return `CLI turn ${group}: 2 batches (${short(ai.hash)}); one undo click -> ${short(back.hash)} = hash before the turn, 2 entries on redo`;
				},
			},
		],
	});
	lines.push(...reportLines(report, outDir).slice(0, -1));
	const part = (step: string, name: string) => {
		const s = report.steps.find((x) => x.id === step);
		return `${s?.status === "passed" ? "PASS" : "FAIL"} ${name}: ${s?.detail ?? "not run"}`;
	};
	console.log(part("drag-undo", "AC-4 drag-undo"));
	console.log(part("ai-undo", "AC-4 ai-undo"));
	for (const l of lines) console.error(l);
	const passed = report.status === "pass";
	console.log(
		passed
			? `UI drag + undo returns the starting document hash; a 2-batch CLI AI turn undoes with one UI click (screenshots ${outDir})`
			: `AC-4 failed: ${report.steps.find((s) => s.status === "failed")?.detail ?? report.setupError} (screenshots ${outDir})`,
	);
	process.exitCode = passed ? 0 : 1;
} finally {
	await daemon.stop();
}
