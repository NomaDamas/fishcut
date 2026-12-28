// The 소리 분리 scenario (#904) on a real daemon (with the fake separator) and a real headless Chromium. A blank
// project and a generated 3-second VP9 video with a steady tone, put in as a reference. 소리 분리 is on the 분석 작업면
// (#2198), in its folded 소리 분리.
//   reference-separate: 소리 분리 with the fake model runs reference.separate; one system history entry keeps the
//     말소리 and 배경음 files on the reference and leaves two 효과음 후보 notes (the fake's bursts at 1.2 s and 2.4 s),
//     listed with the reference's notes in time order and counted by the 효과음 후보 chip; the timeline gets no track
//   reference-stems-play: both parts load in their own players from the daemon, and the 배경음 plays
//   reference-sfx-seek: back in the panel, pressing a 효과음 후보's time seeks the reference player there
//   reference-separate-cli: the CLI reads the same candidates and stems
// Judgements read the daemon's document. reference-separate.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Note } from "@fishcut/core/document";
import type { Page } from "playwright";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	cli,
	createProject,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface ReferenceSeparateScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const SFX = "효과음 후보:";
const BURSTS_US = [1_200_000, 2_400_000];

const sfxOf = (s: Snapshot, ref: string): Note[] =>
	(s.doc.notes ?? [])
		.filter((n) => n.reference_id === ref && n.text.startsWith(SFX))
		.sort((a, b) => a.at_us - b.at_us);

/** The reference player's own clock (the element's currentTime), µs. */
async function videoUs(page: Page): Promise<number> {
	return page
		.getByTestId("reference-video")
		.evaluate((v) => Math.round((v as HTMLVideoElement).currentTime * 1e6));
}

export async function runReferenceSeparateScenario(
	o: ReferenceSeparateScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let ref = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const video = join(o.outDir, "reference.webm");

	return runScenario({
		name: "reference-separate",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await makeReferenceFixture(video);
					({ id, path: dir } = await createProject(ctx, ""));
					const { page } = ctx;
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("references").waitFor();
					await page.getByTestId("reference-file").setInputFiles(video);
					const s = await wait(
						(x) => x.doc.assets.some((m) => m.kind === "reference"),
						"a reference asset in the document",
					);
					ref = s.doc.assets.find((m) => m.kind === "reference")?.id ?? "";
					await settledScreen(page, o.daemon, id);
					assert.equal(
						await page.getByTestId("reference-stems").count(),
						0,
						"소리 분리 is not in the panel",
					);
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await page
						.getByTestId("analysis-separate")
						.locator(":scope > summary")
						.click();
					assert.equal(
						await page.getByTestId("reference-stem-vocals").count(),
						0,
						"no parts before a 소리 분리",
					);
					assert.equal(
						await page.getByTestId("reference-separate").textContent(),
						"소리 분리",
					);
					return `blank project ${dir}; reference ${ref} from ${video}`;
				},
			},
			{
				id: "reference-separate",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page
						.getByTestId("reference-separate-model")
						.selectOption("fake-separation-model");
					await page.getByTestId("reference-separate").click();
					const s = await wait(
						(x) =>
							sfxOf(x, ref).length === 2 &&
							typeof x.doc.assets.find((m) => m.id === ref)?.props
								.background_path === "string",
						"two 효과음 후보 and the stems on the reference",
						20_000,
					);
					const asset = s.doc.assets.find((m) => m.id === ref);
					assert.ok(asset);
					assert.match(
						String(asset.props.vocals_path),
						/^media\/stems\/run_[0-9a-f]{12}\/vocals\.wav$/,
					);
					assert.equal(asset.props.separated_with, "fake-separation 1");
					const times = sfxOf(s, ref).map((n) => n.at_us);
					for (const [i, t] of times.entries())
						assert.ok(
							Math.abs(t - (BURSTS_US[i] ?? 0)) <= 15_000,
							`candidate ${i} at ${t}`,
						);
					for (const n of sfxOf(s, ref)) assert.equal(n.author, "system");
					assert.deepEqual(s.doc.tracks, s0.doc.tracks, "no track or segment");
					assert.equal(s.project.undo.length, s0.project.undo.length + 1);
					assert.deepEqual(
						{
							label: s.project.undo.at(-1)?.label,
							actor: s.project.undo.at(-1)?.actor,
						},
						{ label: "소리 분리", actor: "system" },
					);
					await settledScreen(page, o.daemon, id);
					await until(
						async () =>
							(await page
								.getByTestId("reference-separate-status")
								.textContent()) === "효과음 후보 2개",
						"the 분석 작업면 to report the candidates",
					);
					assert.equal(
						await page.getByTestId("analysis-kind-sfx").textContent(),
						"효과음 후보 2",
					);
					assert.deepEqual(
						await page
							.getByTestId("analysis-notes")
							.locator("button[data-note-id]")
							.evaluateAll((items) =>
								items.map((b) => (b as HTMLElement).dataset.kind),
							),
						["sfx", "sfx"],
					);
					const listed = await page
						.getByTestId("reference-notes")
						.locator("li")
						.evaluateAll((items) =>
							items.map((li) => [
								Number((li as HTMLElement).dataset.atUs),
								li.querySelector(".review-note-text")?.textContent ?? "",
							]),
						);
					assert.deepEqual(
						listed.map(([at]) => at),
						times,
						"the candidates are in the reference's notes",
					);
					for (const [, text] of listed)
						assert.ok(String(text).startsWith(SFX), String(text));
					assert.equal(
						await page.getByTestId("reference-separated-with").textContent(),
						"fake-separation 1",
					);
					assert.equal(
						await page.getByTestId("reference-separate").textContent(),
						"다시 소리 분리",
					);
					return `stems ${String(asset.props.vocals_path)}, ${String(asset.props.background_path)}; candidates at ${times.join(", ")} µs in one system entry`;
				},
			},
			{
				id: "reference-stems-play",
				async run(ctx) {
					const { page } = ctx;
					const seen: string[] = [];
					for (const stem of ["vocals", "background"]) {
						const audio = page.getByTestId(`reference-stem-audio-${stem}`);
						await until(
							() =>
								audio.evaluate(
									(a) =>
										(a as HTMLAudioElement).readyState >= 1 &&
										Math.abs((a as HTMLAudioElement).duration - 3) < 0.1,
								),
							`the ${stem} player to load its file`,
						);
						seen.push(
							`${stem} ${await audio.evaluate((a) => (a as HTMLAudioElement).duration.toFixed(2))}s`,
						);
					}
					const bg = page.getByTestId("reference-stem-audio-background");
					await bg.evaluate((a) => (a as HTMLAudioElement).play());
					await until(
						() => bg.evaluate((a) => (a as HTMLAudioElement).currentTime > 0.2),
						"the 배경음 to play",
					);
					await bg.evaluate((a) => (a as HTMLAudioElement).pause());
					return `${seen.join(", ")}; 배경음 played`;
				},
			},
			{
				id: "reference-sfx-seek",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					const n = sfxOf(s0, ref)[1];
					assert.ok(n);
					await page.getByTestId("reference-analysis-back").click();
					await page.getByTestId(`reference-note-seek-${n.id}`).click();
					await until(
						async () => Math.abs((await videoUs(page)) - n.at_us) < 40_000,
						`the reference player at ${n.at_us} µs`,
					);
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "seeking edits nothing");
					return `seek to ${n.at_us / 1e6}s -> ${(await videoUs(page)) / 1e6}s`;
				},
			},
			{
				id: "reference-separate-cli",
				async run() {
					const r = await cli(o.daemon, [
						"--project",
						dir,
						"reference",
						"list",
						"--json",
					]);
					assert.equal(r.code, 0, r.stderr);
					const s = await snap();
					const asset = s.doc.assets.find((m) => m.id === ref);
					const listed = r.json.references.find(
						(m: { id: string }) => m.id === ref,
					);
					assert.equal(listed.props.vocals_path, asset?.props.vocals_path);
					assert.equal(
						listed.props.background_path,
						asset?.props.background_path,
					);
					const notes = await cli(o.daemon, [
						"--project",
						dir,
						"notes",
						"--reference",
						ref,
						"--json",
					]);
					assert.deepEqual(
						notes.json.notes
							.filter((n: Note) => n.text.startsWith(SFX))
							.map((n: Note) => n.id),
						sfxOf(s, ref).map((n) => n.id),
						"the CLI reads the candidates the screen shows",
					);
					return `CLI: stems ${String(listed.props.vocals_path)}; ${sfxOf(s, ref).length} 효과음 후보`;
				},
			},
		],
	});
}
