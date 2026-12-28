// The reference scenario (#904, #2198) on a real daemon (with the fake reference analysis provider) and a real headless
// Chromium. A blank project; a generated 3-second VP9 video (black, white, grey: 편집점 at 1 s and 2 s).
//   reference-add: the 레퍼런스 tool tab, then 레퍼런스 넣기 with the file: one history entry adds an asset of
//     kind reference, the timeline gets no track or segment, and the panel shows the reference in its own player. The
//     panel has no analysis, 소리 분리 or note form (#2198 A1, A4), and the editor has listed no analysis, separation
//     or font model
//   reference-analyze: 분석 열기 opens the 분석 작업면 (it lists the analysis models only now); its head line has the
//     model and 전사 (on at first, #2420) and a new note's range is the first 3 s. 분석 실행 with the fake model runs
//     reference.analyze; the notes (two 편집점, three 전사 lines) are listed in time order on the reference's own time
//     with their 노트 종류 chips (편집점 2, 전사 3, 내가 쓴 것 0), a chip filters the list, and the panel lists them
//     with their kind; the 검토 panel and the ruler stay empty
//   reference-seek: pressing a note's time in the panel seeks the panel's player to it (the timeline playhead does
//     not move); in the 분석 작업면 a pressed note becomes the current one and, playing, the list follows the player;
//     a note written at a note's time is one entry on the reference, counted as 내가 쓴 것
//   reference-cli: the CLI reads the same notes with `notes --reference`
//   span-add: a 4-second text on the timeline (CLI); on the 분석 작업면, start 0, end 1.5 and a hypothesis: one entry
//     leaves a span note (end_us) on the reference, listed in the panel with its range
//   system-note-edit: a 전사 note the analysis left (author system) is edited on the 분석 작업면 with the same
//     note.set the CLI sends (one entry, author and kind stay, no delete button), the CLI reads it, and it is put back
//     (#2420)
//   span-edit: on the 분석 작업면, 노트 고치기 changes the hypothesis and the end (one note.set entry); clearing the end
//     makes it a note at one time, a second edit makes it a span again; a reversed range cannot be saved; a CLI edit
//     shows on the screen
//   span-remove: a second span note is deleted with its trash button in the panel (one entry)
//   span-compare: 구간 비교 shows the hypothesis and both ranges; from timeline start 1 s, 같이 재생 plays the
//     reference 0-2 s and the timeline 1-3 s together (sampled in step) and both stop on their range ends; nothing
//     is edited
//   span-cli: `reference compare <note> --at 1` gives the ranges and the hypothesis the screen shows
//   analysis-workspace: production playback pauses on entry; marker seek, range feedback, shortcut isolation,
//     reanalysis keeps human notes, the range loop, a draft survives choosing another item, return restores the
//     production view
//   analysis-remembers: after a reload the editor lists no analysis model until 분석 열기, and the 분석 작업면 starts
//     from the model and 전사 picked before (kept per project on this device; a 전사 turned off stays off)
//   analysis-missing-source: a source that fails to load can be retried; a deleted source leaves a return path
// Judgements read the daemon's document. reference.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Note } from "@fishcut/core/document";
import type { Page } from "playwright";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	missingFileErrors,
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

export interface ReferenceScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const notesOf = (s: Snapshot, ref: string): Note[] =>
	(s.doc.notes ?? [])
		.filter((n) => n.reference_id === ref)
		.sort((a, b) => a.at_us - b.at_us);

async function playerUs(page: Page): Promise<number> {
	return Number(
		await page.getByTestId("reference-video").getAttribute("data-time-us"),
	);
}

/** The reference player's own clock (the element's currentTime), µs. */
async function videoUs(page: Page): Promise<number> {
	return page
		.getByTestId("reference-video")
		.evaluate((v) => Math.round((v as HTMLVideoElement).currentTime * 1e6));
}

/** The ids the 분석 작업면's note list shows, top to bottom. */
function listedIds(page: Page): Promise<string[]> {
	return page
		.getByTestId("analysis-notes")
		.locator("button[data-note-id]")
		.evaluateAll((items) =>
			items.map((b) => (b as HTMLElement).dataset.noteId ?? ""),
		);
}

/** The 노트 종류 chips as they read. */
function kindChips(page: Page): Promise<string[]> {
	return page
		.locator("[data-testid^='analysis-kind-']")
		.evaluateAll((items) => items.map((b) => b.textContent ?? ""));
}

/** The note the 분석 작업면's list marks as the one the player is on. */
function currentRow(page: Page): Promise<string | null> {
	return page
		.getByTestId("analysis-notes")
		.locator("button[aria-current='true']")
		.evaluateAll((items) =>
			items.length === 1
				? ((items[0] as HTMLElement).dataset.noteId ?? null)
				: null,
		);
}

export async function runReferenceScenario(
	o: ReferenceScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let ref = "";
	let span = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const video = join(o.outDir, "reference.webm");
	// the capabilities of every /api/models request the page made
	const listed: string[] = [];
	const analysisListings = (from = 0) =>
		listed
			.slice(from)
			.filter((c) =>
				[
					"reference_analysis",
					"reference_separation",
					"font_recognition",
				].includes(c),
			);

	return runScenario({
		name: "reference",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await makeReferenceFixture(video);
					// every model listing a page of this browser asks for (the editor opens in a page of its own): the
					// editor lists no analysis, separation or font model until 분석 열기 (#2198; each listing reads the
					// keychain in the daemon)
					ctx.page.context().on("request", (r) => {
						const u = new URL(r.url());
						if (u.pathname === "/api/models")
							listed.push(u.searchParams.get("capability") ?? "");
					});
					({ id, path: dir } = await createProject(ctx, ""));
					const s = await settledScreen(ctx.page, o.daemon, id);
					return `blank project ${dir}, revision ${s.project.revision}; fixture ${video}`;
				},
			},
			{
				id: "reference-add",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page.getByTestId("rail-reference").click();
					assert.equal(
						await page
							.getByTestId("rail-reference")
							.getAttribute("aria-selected"),
						"true",
					);
					await page.getByTestId("references").waitFor();
					await page.getByTestId("reference-file").setInputFiles(video);
					const s1 = await wait(
						(x) => x.doc.assets.some((m) => m.kind === "reference"),
						"a reference asset in the document",
					);
					const asset = s1.doc.assets.find((m) => m.kind === "reference");
					assert.ok(asset);
					ref = asset.id;
					assert.equal(asset.name, "reference.webm");
					assert.equal(asset.source?.path, "media/imported/reference.webm");
					assert.deepEqual(s1.doc.tracks, s0.doc.tracks, "no track or segment");
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					assert.deepEqual(
						{
							label: s1.project.undo.at(-1)?.label,
							actor: s1.project.undo.at(-1)?.actor,
						},
						{ label: "레퍼런스 넣기", actor: "human" },
					);
					await settledScreen(page, o.daemon, id);
					const player = page.getByTestId("reference-video");
					assert.equal(await player.getAttribute("data-reference-id"), ref);
					await until(
						() =>
							player.evaluate(
								(v) =>
									(v as HTMLVideoElement).readyState >= 1 &&
									(v as HTMLVideoElement).duration > 2.9,
							),
						"the reference player to load the video",
					);
					assert.equal(
						await page.getByTestId("rail-reference").getAttribute("aria-label"),
						"레퍼런스 1개",
					);
					// the panel lists, plays, opens the 분석 작업면 and compares; it does not analyse or take notes (#2198)
					const panel = page.getByTestId("references");
					for (const hook of [
						"reference-model",
						"reference-analyze",
						"reference-transcript",
						"reference-stems",
						"reference-note-text",
						"reference-span-form",
					])
						assert.equal(await panel.getByTestId(hook).count(), 0, hook);
					assert.deepEqual(
						analysisListings(),
						[],
						"the editor lists no analysis, separation or font model before 분석 열기",
					);
					return `${ref} (${asset.props.duration_us} µs) added as a reference: one entry by human, tracks unchanged, its player loaded; no analysis control in the panel, no model listed`;
				},
			},
			{
				id: "reference-analyze",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("reference-open-analysis").click();
					const workspace = page.getByTestId("reference-workspace");
					await workspace.waitFor();
					await until(
						async () => analysisListings().includes("reference_analysis"),
						"the 분석 작업면 to list the analysis models when it opens",
					);
					assert.equal(
						await page.getByTestId("analysis-transcript").isChecked(),
						true,
						"전사 is on at first (#2420)",
					);
					assert.deepEqual(
						[
							await page.getByTestId("analysis-range-start").inputValue(),
							await page.getByTestId("analysis-range-end").inputValue(),
						],
						["0", "3"],
						"a new note's range is the first 3 s (#904)",
					);
					await page
						.getByTestId("analysis-model")
						.selectOption("fake-reference-model");
					const n0 = (await snap()).project.undo.length;
					await page.getByTestId("analysis-run").click();
					const s = await wait(
						(x) => notesOf(x, ref).length === 5,
						"five analysis notes on the reference",
						20_000,
					);
					assert.deepEqual(
						notesOf(s, ref).map((n) => [n.at_us, n.text, n.author]),
						[
							[100_000, "전사: 줄 1", "system"],
							[1_000_000, "편집점: 컷 2 시작, 앞 컷 1.00초", "system"],
							[1_100_000, "전사: 줄 2", "system"],
							[2_000_000, "편집점: 컷 3 시작, 앞 컷 1.00초", "system"],
							[2_100_000, "전사: 줄 3", "system"],
						],
					);
					assert.equal(s.project.undo.length, n0 + 1, "one history entry");
					assert.deepEqual(
						{
							label: s.project.undo.at(-1)?.label,
							actor: s.project.undo.at(-1)?.actor,
						},
						{ label: "레퍼런스 분석", actor: "system" },
					);
					await settledScreen(page, o.daemon, id);
					await until(
						async () =>
							(await page.getByTestId("analysis-status").textContent()) ===
							"편집점 2개, 전사 3줄",
						"the 분석 작업면 to report the analysis",
					);
					// the list in time order with the kind chips (A2)
					assert.deepEqual(
						await listedIds(page),
						notesOf(s, ref).map((n) => n.id),
						"listed in time order",
					);
					assert.deepEqual(await kindChips(page), [
						"전체 5",
						"편집점 2",
						"전사 3",
						"효과음 후보 0",
						"내가 쓴 것 0",
					]);
					await page.getByTestId("analysis-kind-cut").click();
					assert.deepEqual(
						await listedIds(page),
						notesOf(s, ref)
							.filter((n) => n.text.startsWith("편집점:"))
							.map((n) => n.id),
						"the 편집점 chip lists the 편집점 only",
					);
					await page.getByTestId("analysis-kind-all").click();
					await page.getByTestId("reference-analysis-back").click();
					await workspace.waitFor({ state: "detached" });
					const listed = await page
						.getByTestId("reference-notes")
						.locator("li")
						.evaluateAll((items) =>
							items.map((li) => Number((li as HTMLElement).dataset.atUs)),
						);
					assert.deepEqual(
						listed,
						notesOf(s, ref).map((n) => n.at_us),
						"the panel lists them in time order",
					);
					assert.equal(
						await page
							.getByTestId(`reference-note-${notesOf(s, ref)[1]?.id}`)
							.locator("small")
							.first()
							.textContent(),
						"편집점",
						"with their kind, not who wrote them",
					);
					// reference notes are not timeline notes: no 검토 tab count, no ruler flag, not in 검토
					assert.equal(
						await page.getByTestId("rail-review").getAttribute("aria-label"),
						null,
					);
					assert.equal(
						await page.locator("[data-testid^='timeline-note-']").count(),
						0,
					);
					await page.getByTestId("rail-review").click();
					assert.equal(
						await page.getByTestId("note-list").locator("li").count(),
						0,
					);
					await page.getByTestId("rail-reference").click();
					return `5 notes (2 편집점, 3 전사) in one system entry from the 분석 작업면, listed in time order with chips; the panel lists them with their kind; 검토 and the ruler show none`;
				},
			},
			{
				id: "reference-seek",
				async run(ctx) {
					const { page } = ctx;
					const playhead = await page
						.getByTestId("playhead")
						.getAttribute("data-time-us");
					const s0 = await snap();
					const seen: string[] = [];
					for (const n of [notesOf(s0, ref)[3], notesOf(s0, ref)[1]]) {
						assert.ok(n);
						await page.getByTestId(`reference-note-seek-${n.id}`).click();
						await until(
							async () =>
								Math.abs((await videoUs(page)) - n.at_us) < 40_000 &&
								Math.abs((await playerUs(page)) - n.at_us) < 40_000,
							`the reference player at ${n.at_us} µs`,
						);
						seen.push(`${n.at_us / 1e6}s -> ${(await videoUs(page)) / 1e6}s`);
					}
					assert.equal(
						await page.getByTestId("playhead").getAttribute("data-time-us"),
						playhead,
						"the timeline playhead stays",
					);
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "seeking edits nothing");
					// on the 분석 작업면 the list follows the player (A3)
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await until(
						() =>
							page
								.getByTestId("analysis-video")
								.evaluate((v) => (v as HTMLVideoElement).readyState >= 1),
						"the 분석 작업면's video",
					);
					const [first, , , cut2] = notesOf(s0, ref);
					assert.ok(first && cut2);
					await page.getByTestId(`analysis-note-${first.id}`).click();
					await until(
						async () => (await currentRow(page)) === first.id,
						"the pressed note to be the current one",
					);
					await page.getByTestId("analysis-play").click();
					await until(
						async () => {
							const c = await currentRow(page);
							return c !== null && c !== first.id;
						},
						"the current note to follow the playing video",
						5_000,
					);
					const followed = await currentRow(page);
					await page.getByTestId("analysis-play").click();
					await page.getByTestId(`analysis-note-${cut2.id}`).click();
					await until(
						async () =>
							(await currentRow(page)) === cut2.id &&
							Math.abs(
								Number(
									await page
										.getByTestId("analysis-video")
										.getAttribute("data-time-us"),
								) - cut2.at_us,
							) < 40_000,
						"the pressed 편집점 to be current, the video at its time",
					);
					// a note written at that note's time sits on the reference, counted as 내가 쓴 것
					assert.deepEqual(
						[
							await page.getByTestId("analysis-range-start").inputValue(),
							await page.getByTestId("analysis-range-end").inputValue(),
						],
						["2", ""],
						"the pressed note's time fills the range",
					);
					await page.getByTestId("analysis-feedback").fill("여기서 효과음");
					await page.getByTestId("analysis-feedback-add").click();
					const s2 = await wait(
						(x) => notesOf(x, ref).length === 6,
						"the typed note on the reference",
					);
					const mine = notesOf(s2, ref).find((n) => n.author === "human");
					assert.ok(mine);
					assert.equal(mine.text, "여기서 효과음");
					assert.equal(mine.at_us, cut2.at_us);
					assert.equal(mine.end_us, undefined);
					assert.equal(mine.anchor, undefined);
					assert.equal(s2.project.undo.at(-1)?.label, "레퍼런스 노트 남기기");
					await settledScreen(page, o.daemon, id);
					await page.getByTestId(`analysis-note-${mine.id}`).waitFor();
					assert.equal(
						await page.getByTestId("analysis-kind-mine").textContent(),
						"내가 쓴 것 1",
					);
					assert.equal(
						await page
							.getByTestId(`analysis-note-${mine.id}`)
							.getAttribute("data-kind"),
						"mine",
					);
					await page.getByTestId("reference-analysis-back").click();
					await page.getByTestId(`reference-note-${mine.id}`).waitFor();
					return `seeks: ${seen.join(", ")}; playhead stayed at ${playhead}; the list followed the video from ${first.id} to ${followed}; note ${mine.id} at ${mine.at_us / 1e6}s on ${ref} (내가 쓴 것 1)`;
				},
			},
			{
				id: "reference-cli",
				async run() {
					const r = await cli(o.daemon, [
						"--project",
						dir,
						"notes",
						"--reference",
						ref,
						"--json",
					]);
					assert.equal(r.code, 0, r.stderr);
					const s = await snap();
					assert.deepEqual(
						r.json.notes.map((n: Note) => n.id),
						notesOf(s, ref).map((n) => n.id),
						"the CLI reads the notes the screen shows",
					);
					const timeline = await cli(o.daemon, [
						"--project",
						dir,
						"notes",
						"--json",
					]);
					assert.deepEqual(timeline.json.notes, []);
					return `CLI notes --reference ${ref}: ${r.json.notes.length} notes; notes (timeline): 0`;
				},
			},
			{
				id: "span-add",
				async run(ctx) {
					const { page } = ctx;
					const mine = await cli(o.daemon, [
						"--project",
						dir,
						"apply",
						JSON.stringify([
							{ type: "track.add", params: { id: "trk_mine", type: "visual" } },
							{
								type: "segment.add",
								params: {
									track_id: "trk_mine",
									id: "mine_a",
									asset: {
										id: "txt_mine",
										kind: "text",
										props: { text: "내 훅" },
									},
									at_us: 0,
									duration_us: 4_000_000,
								},
							},
						]),
						"--json",
					]);
					assert.equal(mine.code, 0, mine.stderr);
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await page.getByTestId("analysis-range-start").fill("0");
					await page.getByTestId("analysis-range-end").fill("1.5");
					await page
						.getByTestId("analysis-feedback")
						.fill("첫 문장이 질문이라 멈춘다");
					const n0 = (await snap()).project.undo.length;
					await page.getByTestId("analysis-feedback-add").click();
					const s = await wait(
						(x) => notesOf(x, ref).some((n) => n.end_us !== undefined),
						"a span note on the reference",
					);
					span = notesOf(s, ref).find((n) => n.end_us !== undefined)?.id ?? "";
					const note = notesOf(s, ref).find((n) => n.id === span);
					assert.deepEqual(
						{
							at_us: note?.at_us,
							end_us: note?.end_us,
							text: note?.text,
							author: note?.author,
							reference_id: note?.reference_id,
						},
						{
							at_us: 0,
							end_us: 1_500_000,
							text: "첫 문장이 질문이라 멈춘다",
							author: "human",
							reference_id: ref,
						},
					);
					assert.equal(s.project.undo.length, n0 + 1, "one history entry");
					assert.equal(s.project.undo.at(-1)?.label, "레퍼런스 노트 남기기");
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("reference-analysis-back").click();
					const item = page.getByTestId(`reference-note-${span}`);
					assert.equal(await item.getAttribute("data-end-us"), "1500000");
					assert.equal(
						await page.getByTestId(`reference-note-seek-${span}`).textContent(),
						"00:00.00-00:01.50",
					);
					assert.equal(
						await page.locator("[data-testid^='timeline-note-']").count(),
						0,
						"a reference span is not a timeline note",
					);
					return `span note ${span} 0-1.5 s on ${ref} in one entry by human from the 분석 작업면, listed in the panel as 00:00.00-00:01.50`;
				},
			},
			{
				id: "system-note-edit",
				async run(ctx) {
					const { page } = ctx;
					// every note is edited on the screen, the ones an analysis left too (#2420): the same note.set the CLI
					// sends, one entry each; the author stays system, so the kind and a rerun's replacing stay as they were
					const s0 = await snap();
					const target = notesOf(s0, ref).find(
						(n) => n.author === "system" && n.text.startsWith("전사:"),
					);
					assert.ok(target);
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await page.getByTestId(`analysis-note-${target.id}`).click();
					const edit = async (text: string) => {
						await page.getByTestId("analysis-note-edit").click();
						await page.getByTestId("analysis-feedback").fill(text);
						const n = (await snap()).project.undo.length;
						await page.getByTestId("analysis-feedback-add").click();
						const s = await wait(
							(x) => x.project.undo.length === n + 1,
							"the edit as one entry",
						);
						assert.equal(s.project.undo.at(-1)?.label, "레퍼런스 노트 고치기");
						await settledScreen(page, o.daemon, id);
						return notesOf(s, ref).find((x) => x.id === target.id);
					};
					const changed = await edit("전사: 줄 (화면에서 고침)");
					assert.deepEqual(
						[changed?.text, changed?.author, changed?.at_us],
						["전사: 줄 (화면에서 고침)", "system", target.at_us],
					);
					assert.equal(
						await page
							.getByTestId(`analysis-note-${target.id}`)
							.getAttribute("data-kind"),
						"transcript",
					);
					// the analysis notes are only edited here: the delete stays the panel's trash for them
					assert.equal(
						await page.getByTestId("analysis-note-delete").count(),
						0,
					);
					const read = await cli(o.daemon, [
						"--project",
						dir,
						"notes",
						"--reference",
						ref,
						"--json",
					]);
					assert.equal(read.code, 0, read.stderr);
					assert.equal(
						(read.json.notes as Note[]).find((n) => n.id === target.id)?.text,
						"전사: 줄 (화면에서 고침)",
						"the CLI reads the edit",
					);
					const back = await edit(target.text);
					assert.equal(back?.text, target.text);
					await page.getByTestId("reference-analysis-back").click();
					return `the 전사 note ${target.id} (author system) edited from the 분석 작업면 in one note.set entry, still system and 전사, read by the CLI, put back`;
				},
			},
			{
				id: "span-edit",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await page.getByTestId(`analysis-note-${span}`).click();
					const edit = async (fields: { text?: string; end?: string }) => {
						await page.getByTestId("analysis-note-edit").click();
						if (fields.text !== undefined)
							await page.getByTestId("analysis-feedback").fill(fields.text);
						if (fields.end !== undefined)
							await page.getByTestId("analysis-range-end").fill(fields.end);
						const n = (await snap()).project.undo.length;
						await page.getByTestId("analysis-feedback-add").click();
						const s = await wait(
							(x) => x.project.undo.length === n + 1,
							"the edit as one entry",
						);
						assert.equal(s.project.undo.at(-1)?.label, "레퍼런스 노트 고치기");
						await settledScreen(page, o.daemon, id);
						return notesOf(s, ref).find((n) => n.id === span);
					};
					const a = await edit({ text: "질문 + 1초 편집점", end: "2" });
					assert.deepEqual(
						[a?.text, a?.at_us, a?.end_us],
						["질문 + 1초 편집점", 0, 2_000_000],
					);
					const b = await edit({ end: "" });
					assert.equal(b?.end_us, undefined, "an empty end makes a plain note");
					assert.equal(
						await page.getByTestId(`reference-note-compare-${span}`).count(),
						0,
						"a plain note has no 구간 비교",
					);
					const c = await edit({ end: "2" });
					assert.equal(c?.end_us, 2_000_000);
					// a reversed range cannot be saved: nothing is sent
					await page.getByTestId("analysis-note-edit").click();
					await page.getByTestId("analysis-range-end").fill("0");
					const before = (await snap()).hash;
					assert.equal(
						await page.getByTestId("analysis-feedback-add").isDisabled(),
						true,
					);
					await page
						.getByTestId("reference-workspace")
						.getByRole("alert")
						.filter({ hasText: "끝이 시작보다 앞" })
						.waitFor();
					assert.equal((await snap()).hash, before);
					await page.getByTestId("analysis-edit-cancel").click();
					await page.getByTestId("analysis-range-end").fill("2");
					// a CLI edit shows on the screen
					const cliEdit = await cli(o.daemon, [
						"--project",
						dir,
						"notes",
						"set",
						span,
						"--text",
						"질문 + 1초 편집점 (CLI)",
						"--json",
					]);
					assert.equal(cliEdit.code, 0, cliEdit.stderr);
					await until(
						async () =>
							(await page
								.getByTestId(`analysis-note-${span}`)
								.locator("span")
								.textContent()) === "질문 + 1초 편집점 (CLI)",
						"the CLI edit on the screen",
					);
					await page.getByTestId("reference-analysis-back").click();
					return "on the 분석 작업면: hypothesis and end edited (0-2 s), made a plain note and a span again, one note.set entry each; a reversed range not saveable; a CLI edit shown";
				},
			},
			{
				id: "span-remove",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await page.getByTestId("analysis-range-start").fill("2");
					await page.getByTestId("analysis-range-end").fill("3");
					await page.getByTestId("analysis-feedback").fill("지울 구간");
					await page.getByTestId("analysis-feedback-add").click();
					const s = await wait(
						(x) => notesOf(x, ref).some((n) => n.text === "지울 구간"),
						"a second span note",
					);
					const gone = notesOf(s, ref).find((n) => n.text === "지울 구간");
					assert.ok(gone);
					assert.equal(gone.end_us, 3_000_000);
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("reference-analysis-back").click();
					await page
						.getByTestId(`reference-note-${gone.id}`)
						.getByRole("button", { name: "노트 지우기" })
						.click();
					const s2 = await wait(
						(x) => !notesOf(x, ref).some((n) => n.id === gone.id),
						"the span note deleted",
					);
					assert.equal(s2.project.undo.length, s.project.undo.length + 1);
					assert.equal(s2.project.undo.at(-1)?.label, "노트 지우기");
					assert.ok(notesOf(s2, ref).some((n) => n.id === span));
					await settledScreen(page, o.daemon, id);
					return `span note ${gone.id} (2-3 s) added on the 분석 작업면 and deleted with its trash button in the panel, one entry each; ${span} stays`;
				},
			},
			{
				id: "span-compare",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page.getByTestId(`reference-note-compare-${span}`).click();
					const view = page.getByTestId("span-compare");
					await view.waitFor();
					assert.equal(
						await view.getByTestId("span-compare-hypothesis").textContent(),
						"질문 + 1초 편집점 (CLI)",
					);
					assert.equal(
						await view
							.getByTestId("span-compare-reference-range")
							.textContent(),
						"00:00.00-00:02.00",
					);
					assert.equal(
						await view.getByTestId("span-compare-timeline-range").textContent(),
						"00:00.00-00:02.00",
						"the timeline side starts where the span starts by default",
					);
					await view.getByTestId("span-compare-at").fill("1");
					await until(
						async () =>
							(await view
								.getByTestId("span-compare-timeline-range")
								.textContent()) === "00:01.00-00:03.00",
						"the timeline range from 1 s",
					);
					await view.getByTestId("span-compare-play").click();
					await until(
						async () => (await view.getAttribute("data-playing")) === "1",
						"the compare to play",
					);
					// sample both players while they play: each inside its range, and in step
					const samples: string[] = [];
					for (let i = 0; i < 3; i++) {
						await page.waitForTimeout(300);
						const both = await page.evaluate(() => {
							const v = document.querySelector(
								"[data-testid='reference-video']",
							) as HTMLVideoElement;
							const head = document.querySelector("[data-testid='playhead']");
							return {
								video: Math.round(v.currentTime * 1e6),
								paused: v.paused,
								playhead: Number(head?.getAttribute("data-time-us")),
							};
						});
						if (both.paused) break;
						assert.ok(
							both.video >= 0 && both.video <= 2_050_000,
							`reference at ${both.video}`,
						);
						assert.ok(
							both.playhead >= 1_000_000 && both.playhead <= 3_050_000,
							`timeline at ${both.playhead}`,
						);
						assert.ok(
							Math.abs(both.video - (both.playhead - 1_000_000)) < 200_000,
							`in step: reference ${both.video}, timeline ${both.playhead}`,
						);
						samples.push(`${both.video / 1e6}/${both.playhead / 1e6}`);
					}
					assert.ok(samples.length >= 2, `samples while playing: ${samples}`);
					await until(
						async () => (await view.getAttribute("data-playing")) === null,
						"both players to stop on their range ends",
						10_000,
					);
					const end = await page.evaluate(() => ({
						video: Math.round(
							(
								document.querySelector(
									"[data-testid='reference-video']",
								) as HTMLVideoElement
							).currentTime * 1e6,
						),
						paused: (
							document.querySelector(
								"[data-testid='reference-video']",
							) as HTMLVideoElement
						).paused,
						playhead: Number(
							document
								.querySelector("[data-testid='playhead']")
								?.getAttribute("data-time-us"),
						),
					}));
					assert.equal(end.paused, true);
					assert.ok(
						Math.abs(end.video - 2_000_000) < 40_000,
						`end ${end.video}`,
					);
					assert.equal(end.playhead, 3_000_000);
					assert.equal((await snap()).hash, s0.hash, "comparing edits nothing");
					await view.getByTestId("span-compare-close").click();
					assert.equal(await page.getByTestId("span-compare").count(), 0);
					return `reference 0-2 s with timeline 1-3 s; samples (reference/timeline s) ${samples.join(", ")}; stopped at ${end.video / 1e6}/${end.playhead / 1e6}; document unchanged`;
				},
			},
			{
				id: "span-cli",
				async run() {
					const r = await cli(o.daemon, [
						"--project",
						dir,
						"reference",
						"compare",
						span,
						"--at",
						"1",
						"--json",
					]);
					assert.equal(r.code, 0, r.stderr);
					const c = r.json.compare;
					assert.equal(c.note.text, "질문 + 1초 편집점 (CLI)");
					assert.deepEqual(
						[c.reference.start_us, c.reference.end_us],
						[0, 2_000_000],
					);
					assert.deepEqual(
						[c.timeline.start_us, c.timeline.end_us],
						[1_000_000, 3_000_000],
					);
					assert.deepEqual(
						c.timeline.segments.map((g: { id: string }) => g.id),
						["mine_a"],
					);
					return `CLI reference compare ${span} --at 1: reference 0-2 s, timeline 1-3 s, ${c.reference.notes.length} reference notes in the span`;
				},
			},
			{
				id: "analysis-workspace",
				async run({ page }) {
					await page.getByTestId("play-toggle").click();
					await page.getByTestId("reference-open-analysis").click();
					assert.equal(
						await page.getByTestId("play-toggle").getAttribute("data-playing"),
						"0",
						"entering source analysis pauses production playback",
					);
					await page.getByTestId("reference-analysis-back").click();
					const selected = page.locator('.tl-seg[data-segment-id="mine_a"]');
					await selected.click();
					for (let i = 0; i < 4; i++) await page.getByTestId("zoom-in").click();
					await page.evaluate(
						() =>
							new Promise<void>((resolve) =>
								requestAnimationFrame(() =>
									requestAnimationFrame(() => resolve()),
								),
							),
					);
					await page.getByTestId("timeline-scroll").evaluate((el) => {
						el.scrollLeft = 80;
					});
					const before = await page.evaluate(() => ({
						time: document
							.querySelector('[data-testid="playhead"]')
							?.getAttribute("data-time-us"),
						zoom: document
							.querySelector('[data-testid="timeline"]')
							?.getAttribute("data-px-per-second"),
						scroll: document.querySelector('[data-testid="timeline-scroll"]')
							?.scrollLeft,
						selected: document
							.querySelector(".tl-seg.is-selected")
							?.getAttribute("data-segment-id"),
					}));
					const s0 = await snap();
					await page.getByTestId("reference-open-analysis").click();
					const workspace = page.getByTestId("reference-workspace");
					await workspace.waitFor();
					assert.equal(
						await page
							.getByTestId("reference-analysis-dialog")
							.getAttribute("aria-modal"),
						"true",
					);
					await until(
						() =>
							page
								.getByTestId("analysis-video")
								.evaluate((el) => (el as HTMLVideoElement).readyState >= 1),
						"source video metadata",
					);
					const sourceNote = notesOf(s0, ref).find(
						(n) => n.at_us === 1_000_000,
					);
					assert.ok(sourceNote);
					await page.getByTestId(`analysis-marker-${sourceNote.id}`).click();
					await until(
						async () =>
							Math.abs(
								Number(
									await page
										.getByTestId("analysis-video")
										.getAttribute("data-time-us"),
								) - 1_000_000,
							) < 50000,
						"source annotation seeks source",
					);
					for (const key of [
						"Delete",
						"s",
						"Meta+z",
						"Meta+v",
						"ArrowRight",
						"Space",
					])
						await page.keyboard.press(key);
					assert.equal(
						(await snap()).hash,
						s0.hash,
						"production edits stay isolated while source workspace owns keys",
					);
					await page.getByTestId("analysis-range-start").fill("0.5");
					await page.getByTestId("analysis-range-end").fill("1.5");
					await page
						.getByTestId("analysis-feedback")
						.fill("정적이 긴장보다 웃음을 만든다");
					await page.getByTestId("analysis-feedback-add").click();
					const added = await wait(
						(s) =>
							notesOf(s, ref).some(
								(n) => n.text === "정적이 긴장보다 웃음을 만든다",
							),
						"workspace human feedback persisted",
					);
					const feedback = notesOf(added, ref).find(
						(n) => n.text === "정적이 긴장보다 웃음을 만든다",
					);
					assert.ok(feedback);
					assert.equal(feedback.author, "human");
					assert.equal(feedback.at_us, 500000);
					assert.equal(feedback.end_us, 1500000);
					assert.deepEqual(
						added.doc.tracks,
						s0.doc.tracks,
						"source feedback does not alter production tracks",
					);
					await page
						.getByTestId("analysis-model")
						.selectOption("fake-reference-model");
					await page.getByTestId("analysis-run").click();
					await until(
						async () =>
							/^편집점 \d+개, 전사 \d+줄$/.test(
								await page.getByTestId("analysis-status").innerText(),
							),
						"analysis done",
					);
					assert.deepEqual(
						notesOf(await snap(), ref).find((n) => n.id === feedback.id),
						feedback,
						"reanalysis preserves human feedback",
					);
					const sourceDuration = await page
						.getByTestId("analysis-video")
						.evaluate((v) => (v as HTMLVideoElement).duration);
					await page.getByTestId("analysis-range-start").fill("2.7");
					await page
						.getByTestId("analysis-range-end")
						.fill(String(sourceDuration));
					await workspace
						.getByRole("button", { name: "구간 반복", exact: true })
						.click();
					await page.getByTestId("analysis-video").evaluate((v) => {
						const w = window as unknown as { __loopEnded?: boolean };
						w.__loopEnded = false;
						const el = v as HTMLVideoElement;
						let last = 0;
						// The loop wraps either through `ended` or through a timeupdate past the range end.
						el.addEventListener("ended", () => {
							w.__loopEnded = true;
						});
						el.addEventListener("timeupdate", () => {
							if (el.currentTime < last - 0.5) w.__loopEnded = true;
							last = el.currentTime;
						});
					});
					await page.getByTestId("analysis-play").click();
					await page.waitForFunction(
						() => {
							const v = document.querySelector<HTMLVideoElement>(
								'[data-testid="analysis-video"]',
							);
							const w = window as unknown as { __loopEnded?: boolean };
							return !!v && w.__loopEnded === true && !v.paused && !v.ended;
						},
						undefined,
						{ timeout: 15000 },
					);
					assert.equal(
						await page
							.getByTestId("analysis-video")
							.evaluate((v) => (v as HTMLVideoElement).paused),
						false,
						"loop reaching source end resumes playback",
					);
					await page.getByTestId("analysis-play").click();
					await page
						.getByTestId("analysis-feedback")
						.fill("아직 쓰는 중인 감상");
					await page.getByTestId(`analysis-marker-${feedback.id}`).click();
					assert.equal(
						await page.getByTestId("analysis-feedback").inputValue(),
						"아직 쓰는 중인 감상",
						"choosing another item never discards input",
					);
					await page.getByTestId("reference-analysis-back").click();
					assert.equal(await workspace.count(), 0);
					const after = await page.evaluate(() => ({
						time: document
							.querySelector('[data-testid="playhead"]')
							?.getAttribute("data-time-us"),
						zoom: document
							.querySelector('[data-testid="timeline"]')
							?.getAttribute("data-px-per-second"),
						scroll: document.querySelector('[data-testid="timeline-scroll"]')
							?.scrollLeft,
						selected: document
							.querySelector(".tl-seg.is-selected")
							?.getAttribute("data-segment-id"),
					}));
					assert.deepEqual(
						after,
						before,
						"return preserves playhead, selection, zoom and scroll",
					);
					assert.equal(
						await page.getByTestId("play-toggle").getAttribute("data-playing"),
						"0",
					);
					await page.getByTestId(`reference-note-${feedback.id}`).waitFor();
					await page.getByTestId("reference-open-analysis").click();
					assert.equal(
						await page.getByTestId("analysis-feedback").inputValue(),
						"아직 쓰는 중인 감상",
						"return and reopen retains draft",
					);
					assert.equal(
						await page.getByTestId("analysis-range-start").inputValue(),
						"2.7",
						"source range retained",
					);
					await page.getByTestId("analysis-feedback").fill("");
					await page.getByTestId("reference-analysis-back").click();
					return "source seek and human range feedback; mutation shortcuts isolated; reanalysis preserved feedback; exact production time/selection/zoom/scroll restored";
				},
			},
			{
				id: "analysis-remembers",
				async run({ page }) {
					await page.reload();
					await settledScreen(page, o.daemon, id);
					const before = listed.length;
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("reference-video").waitFor();
					assert.equal(
						analysisListings(before).length,
						0,
						"the reloaded editor lists no analysis model before 분석 열기",
					);
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					await until(
						async () =>
							(await page.getByTestId("analysis-model").inputValue()) ===
							"fake-reference-model",
						"the model picked before, once the list is read",
					);
					assert.equal(
						await page.getByTestId("analysis-transcript").isChecked(),
						true,
						"전사 is on, the way it starts",
					);
					// a person's off choice is kept for this project (#2420)
					await page.getByTestId("analysis-transcript").uncheck();
					await page.reload();
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("reference-video").waitFor();
					await page.getByTestId("reference-open-analysis").click();
					await page.getByTestId("reference-workspace").waitFor();
					assert.equal(
						await page.getByTestId("analysis-transcript").isChecked(),
						false,
						"전사 stays off after the person turned it off",
					);
					await page.getByTestId("analysis-transcript").check();
					await page.getByTestId("reference-analysis-back").click();
					return "after a reload: no analysis model listed until 분석 열기; the 분석 작업면 starts on fake-reference-model with 전사 on; 전사 turned off stays off after a reload (this project), turned on again";
				},
			},
			{
				id: "analysis-missing-source",
				async run({ page, expectErrors }) {
					expectErrors(missingFileErrors(`/api/projects/${id}/media/${ref}`));
					const route = `**/api/projects/${id}/media/${ref}`;
					await page.route(route, (r) =>
						r.fulfill({ status: 404, body: "missing" }),
					);
					await page.getByTestId("reference-open-analysis").click();
					await page
						.getByTestId("reference-workspace")
						.getByRole("alert")
						.filter({ hasText: "레퍼런스를 불러오지" })
						.waitFor();
					await page.unroute(route);
					await page
						.getByRole("button", { name: "다시 불러오기", exact: true })
						.click();
					await until(
						() =>
							page
								.getByTestId("analysis-video")
								.evaluate((v) => (v as HTMLVideoElement).readyState >= 1),
						"source retry loads",
					);
					const current = await snap();
					const commands = notesOf(current, ref).map((n) => ({
						type: "note.delete",
						params: { note_id: n.id },
					}));
					const deleted = await cli(o.daemon, [
						"--project",
						dir,
						"apply",
						JSON.stringify([
							...commands,
							{ type: "asset.delete", params: { asset_id: ref } },
						]),
						"--json",
					]);
					assert.equal(deleted.code, 0, deleted.stderr);
					await page
						.getByText("이 레퍼런스가 더 이상 없습니다", { exact: true })
						.waitFor();
					await page.getByTestId("reference-analysis-back").click();
					assert.equal(
						await page.getByTestId("reference-workspace").count(),
						0,
					);
					await page
						.getByText("레퍼런스가 없습니다", { exact: true })
						.waitFor();
					return "source load failure is visible and retryable; deleting source while open leaves an explicit return path";
				},
			},
		],
	});
}
