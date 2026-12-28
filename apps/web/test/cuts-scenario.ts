// The cut suggestion scenario (#672) on a real daemon (with the fake transcription provider) and a real headless
// Chromium. A blank project with a 12 s voice take on an audio track (a clip follows it on the same track).
//   cuts-suggest: the 잘라 낼 구간 제안 tool tab, 제안 찾기 with the fake model runs cuts.suggest; the list shows the silence,
//     the 음, the sentence said twice and the repeat that differs in a number (shown, no tick); the document and
//     history did not change
//   cuts-apply: ticking five of them and 자르기 is one history entry; the gaps close on the track; the applied ones
//     leave the list; one undo on the screen brings back the document hash
// Judgements read the daemon's document. cuts.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface CutsScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const voice = (doc: VideoDocument) =>
	doc.tracks
		.flatMap((t) => t.segments)
		.filter((s) => s.kind === "audio")
		.sort((a, b) => a.at_us - b.at_us);

export async function runCutsScenario(
	o: CutsScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const wav = join(o.outDir, "take.wav");
	let hash = "";
	let undoLength = 0;

	return runScenario({
		name: "cuts",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					const made = Bun.spawnSync([
						FFMPEG,
						"-nostdin",
						"-y",
						"-v",
						"error",
						"-f",
						"lavfi",
						"-i",
						"sine=frequency=300:duration=12",
						"-ar",
						"24000",
						wav,
					]);
					assert.equal(made.exitCode, 0);
					({ id } = await createProject(ctx, ""));
					const upload = async (file: string, name: string) =>
						(await o.daemon.json(`/api/projects/${id}/import?name=${name}`, {
							method: "POST",
							body: Bun.file(file),
							headers: { "content-type": "application/octet-stream" },
						})) as { asset: Record<string, unknown> };
					const tailWav = join(o.outDir, "tail.wav");
					const tone = Bun.spawnSync([
						FFMPEG,
						"-nostdin",
						"-y",
						"-v",
						"error",
						"-f",
						"lavfi",
						"-i",
						"sine=frequency=500:duration=1",
						"-ar",
						"24000",
						tailWav,
					]);
					assert.equal(tone.exitCode, 0);
					const tail = await upload(tailWav, "tail.wav");
					const imported = (await o.daemon.json(
						`/api/projects/${id}/import?name=take.wav`,
						{
							method: "POST",
							body: Bun.file(wav),
							headers: { "content-type": "application/octet-stream" },
						},
					)) as { asset: Record<string, unknown> };
					await o.daemon.json(`/api/projects/${id}/apply`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							commands: [
								{
									type: "track.add",
									params: { id: "trk_voice", type: "audio" },
								},
								{
									type: "segment.add",
									params: {
										track_id: "trk_voice",
										id: "seg_take",
										at_us: 0,
										duration_us: 12_000_000,
										asset: imported.asset,
									},
								},
								{
									type: "segment.add",
									params: {
										track_id: "trk_voice",
										id: "seg_tail",
										at_us: 12_000_000,
										duration_us: 1_000_000,
										asset: tail.asset,
									},
								},
							],
							actor: "ai",
							label: "녹음 넣기",
						}),
					});
					const s = await settledScreen(ctx.page, o.daemon, id);
					assert.equal(voice(s.doc).length, 2);
					return `project with a 12 s voice take and a clip after it, revision ${s.project.revision}`;
				},
			},
			{
				id: "cuts-suggest",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					hash = s0.hash;
					undoLength = s0.project.undo.length;
					await page.getByTestId("rail-cuts").click();
					await page.getByTestId("cuts").waitFor();
					await page.getByTestId("cuts-segment").selectOption("seg_take");
					await page
						.getByTestId("cuts-model")
						.selectOption("fake-transcribe-model");
					await page.getByTestId("cuts-suggest").click();
					await page.getByTestId("cuts-list").waitFor({ timeout: 20_000 });
					const rows = await page
						.getByTestId("cuts-list")
						.locator("li")
						.evaluateAll((items) =>
							items.map((li) => {
								const e = li as HTMLElement;
								return [
									e.dataset.testid,
									e.dataset.kind,
									Number(e.dataset.fromUs) / 1e6,
									Number(e.dataset.toUs) / 1e6,
									e.dataset.selectable,
								];
							}),
						);
					assert.deepEqual(rows, [
						["cut-c1", "silence", 0, 1.45, "true"],
						["cut-c2", "filler", 2.5, 2.8, "true"],
						["cut-c3", "retake", 2.5, 5.35, "true"],
						["cut-c4", "silence", 4.65, 5.35, "true"],
						["cut-c5", "retake", 7.6, 8.75, "false"],
						["cut-c6", "silence", 9.85, 12, "true"],
					]);
					assert.equal(
						await page.getByTestId("cut-pick-c5").isDisabled(),
						true,
						"a repeat that differs in a number cannot be ticked",
					);
					assert.equal(
						await page.getByTestId("cuts-apply").isDisabled(),
						true,
						"nothing is picked, nothing can be applied",
					);
					const s1 = await snap();
					assert.equal(s1.hash, hash, "suggesting edits nothing");
					assert.equal(s1.project.undo.length, undoLength);
					return "6 suggestions listed (the number-differing repeat has no tick); document hash and history unchanged";
				},
			},
			{
				id: "cuts-apply",
				async run(ctx) {
					const { page } = ctx;
					for (const c of ["c1", "c2", "c3", "c4", "c6"])
						await page.getByTestId(`cut-pick-${c}`).check();
					await page.getByTestId("cuts-apply").click();
					const s = await wait(
						(x) => x.project.undo.length === undoLength + 1,
						"one history entry for the cut",
						20_000,
					);
					assert.deepEqual(
						{
							label: s.project.undo.at(-1)?.label,
							actor: s.project.undo.at(-1)?.actor,
						},
						{ label: "잘라 낼 구간 제안 적용", actor: "human" },
					);
					const pieces = voice(s.doc).filter((x) => x.id !== "seg_tail");
					assert.deepEqual(
						pieces.map((x) => [x.at_us, x.source?.in_us, x.source?.out_us]),
						[
							[0, 1_450_000, 2_500_000],
							[1_050_000, 5_350_000, 9_850_000],
						],
					);
					assert.equal(
						voice(s.doc).find((x) => x.id === "seg_tail")?.at_us,
						12_000_000 - 6_450_000,
						"the clip after closes up",
					);
					await settledScreen(page, o.daemon, id);
					const left = await page
						.getByTestId("cuts-list")
						.locator("li")
						.evaluateAll((items) =>
							items.map((li) => (li as HTMLElement).dataset.testid),
						);
					assert.deepEqual(left, ["cut-c5"], "the applied ones leave the list");
					await page.getByTestId("undo").click();
					const back = await wait(
						(x) => x.project.undo.length === undoLength,
						"one undo",
					);
					assert.equal(
						back.hash,
						hash,
						"one undo brings the starting hash back",
					);
					return `5 picked cuts = one entry (${pieces.length} pieces left, tail clip moved to 5.55 s); one undo restored ${hash.slice(0, 12)}`;
				},
			},
		],
	});
}
