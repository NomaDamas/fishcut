// The 레퍼런스 panel (#904, #2543) on a real daemon (with the fake reference analysis provider) and a real headless
// Chromium. A project with a 4-second text on its timeline, the playhead a few frames in; a generated 3-second VP9 video
// (black, white, grey: 편집점 at 1 s and 2 s).
//   reference-add: the 레퍼런스 tool tab, then 레퍼런스 넣기 with the file: one history entry adds an asset of kind
//     reference, the timeline gets no track or segment, and the panel shows it as a card with its first picture standing
//     still. The panel analyses nothing, plays nothing itself and has no form for a note
//   reference-notes: `reference analyze` of the CLI leaves two 편집점 and three 전사 lines; the panel lists them in time
//     order with their 노트 종류, as the CLI reads them; the 검토 panel and the ruler stay empty
//   note-opens: pressing a note's time opens 같이 보기 with the reference at that time: nothing plays, the playhead stays,
//     nothing is edited
//   note-moves: with 같이 보기 open, another note moves the reference alone, also while both play
//   note-other-reference: one put in while 같이 보기 is open leaves the chosen one as it is; its name in the list gives it
//     that place, and then its notes move it
//   span-note: a 구간 노트 the CLI leaves is listed with both its ends, follows a CLI edit, opens at its start and is deleted
//     with its trash button (one entry)
//   picture-fails: a file that does not open leaves the card with its words
//   reference-gone: a reference deleted from the document leaves the panel and the preview
// The editor lists no analysis, separation or font model all the while (each listing reads the keychain in the daemon).
// Judgements read the daemon's document and the players themselves. reference.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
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

/** What is on screen: the reference beside the preview by its own player's clock, and the timeline's playhead. */
const shown = (page: Page) =>
	page.evaluate(() => {
		const el = <T extends HTMLElement>(id: string) =>
			document.querySelector<T>(`[data-testid="${id}"]`);
		const video = el<HTMLVideoElement>("beside-video");
		return {
			reference: el("beside-reference")?.dataset.referenceId ?? null,
			at_us: video ? Math.round(video.currentTime * 1e6) : null,
			still: !video || (video.paused && !video.seeking),
			playing: el("play-toggle")?.dataset.playing === "1",
			playhead: Number(el("playhead")?.dataset.timeUs),
		};
	});

const NEAR_US = 40_000;

export async function runReferenceScenario(
	o: ReferenceScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let ref = "";
	let other = "";
	/** Where the playhead was put in the setup. */
	let playhead = 0;
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const run = async (...args: string[]) => {
		const r = await cli(o.daemon, ["--project", dir, ...args, "--json"]);
		assert.equal(r.code, 0, r.stderr || r.stdout);
		return r.json;
	};
	const video = join(o.outDir, "reference.webm");
	const second = join(o.outDir, "second.webm");
	/** The capabilities of every /api/models request the page made. */
	const listed: string[] = [];
	const analysisListings = () =>
		listed.filter((c) =>
			[
				"reference_analysis",
				"reference_separation",
				"font_recognition",
			].includes(c),
		);
	/** Puts a file in through the panel and answers the new reference's id. */
	const addFile = async (page: Page, file: string) => {
		const had = (await snap()).doc.assets.map((m) => m.id);
		await page.getByTestId("reference-file").setInputFiles(file);
		const isNew = (m: { id: string; kind: string }) =>
			m.kind === "reference" && !had.includes(m.id);
		const s = await wait(
			(x) => x.doc.assets.some(isNew),
			"a reference asset in the document",
		);
		await settledScreen(page, o.daemon, id);
		return s.doc.assets.find(isNew)?.id ?? "";
	};
	/** Presses a note's time and waits for the reference there; the timeline has not moved and nothing was edited. */
	const press = async (page: Page, note: Note, reference: string) => {
		const before = await snap();
		await page.getByTestId(`reference-note-seek-${note.id}`).click();
		await until(async () => {
			const at = await shown(page);
			return (
				at.reference === reference &&
				at.still &&
				Math.abs((at.at_us ?? -1) - note.at_us) < NEAR_US
			);
		}, `the reference to stand at ${note.at_us} µs`);
		// long enough for a play that should not come
		await page.waitForTimeout(300);
		const at = await shown(page);
		assert.deepEqual(
			{ still: at.still, playing: at.playing, playhead: at.playhead },
			{ still: true, playing: false, playhead },
			"nothing plays and the timeline's playhead stays",
		);
		assert.ok(Math.abs((at.at_us ?? -1) - note.at_us) < NEAR_US);
		assert.equal((await snap()).hash, before.hash, "nothing is edited");
		return `${note.at_us / 1e6}s -> ${(at.at_us ?? 0) / 1e6}s`;
	};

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
					copyFileSync(video, second);
					// the editor opens in a page of its own: every page of this browser is heard
					ctx.page.context().on("request", (r) => {
						const u = new URL(r.url());
						if (u.pathname === "/api/models")
							listed.push(u.searchParams.get("capability") ?? "");
					});
					({ id, path: dir } = await createProject(ctx, ""));
					await run(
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
					);
					const { page } = ctx;
					await settledScreen(page, o.daemon, id);
					for (let i = 0; i < 6; i++)
						await page.getByLabel("한 프레임 앞으로").click();
					playhead = (await shown(page)).playhead;
					assert.ok(playhead > 0, "a playhead away from the start");
					return `project ${dir} with a 4 s text, playhead at ${playhead} µs; fixture ${video}`;
				},
			},
			{
				id: "reference-add",
				async run({ page }) {
					const s0 = await snap();
					await page.getByTestId("rail-reference").click();
					assert.equal(
						await page
							.getByTestId("rail-reference")
							.getAttribute("aria-selected"),
						"true",
					);
					const panel = page.getByTestId("references");
					await panel.waitFor();
					ref = await addFile(page, video);
					const s1 = await snap();
					const asset = s1.doc.assets.find((m) => m.id === ref);
					assert.ok(asset);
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
					assert.equal(
						await page.getByTestId("rail-reference").getAttribute("aria-label"),
						"레퍼런스 1개",
					);
					const card = panel.getByTestId("reference-card");
					assert.equal(await card.getAttribute("data-reference-id"), ref);
					assert.deepEqual(
						(await card.innerText()).split("\n").filter(Boolean),
						["reference.webm", "파일로 넣은 영상", "3초"],
					);
					const picture = card.getByTestId("reference-picture");
					await until(
						() =>
							picture.evaluate((v) => (v as HTMLVideoElement).readyState >= 2),
						"the first picture",
					);
					// the picture is all the panel has of the video: no player and no form
					assert.deepEqual(
						await panel.locator("video, audio").evaluateAll((all) =>
							all.map((v) => {
								const m = v as HTMLVideoElement;
								return [m.dataset.testid, m.controls, m.paused, m.muted];
							}),
						),
						[["reference-picture", false, true, true]],
					);
					assert.equal(await panel.getByText("분석 열기").count(), 0);
					assert.equal(await panel.locator("textarea").count(), 0);
					assert.equal((await shown(page)).reference, null);
					return `${ref} (${asset.props.duration_us} µs) added as a reference: one entry by human, tracks unchanged, its first picture on the card`;
				},
			},
			{
				id: "reference-notes",
				async run({ page }) {
					await run(
						"reference",
						"analyze",
						ref,
						"--params",
						JSON.stringify({ model: "fake-reference-model" }),
						"--wait",
					);
					const s = await wait(
						(x) => notesOf(x, ref).length === 5,
						"five analysis notes on the reference",
						20_000,
					);
					await settledScreen(page, o.daemon, id);
					const rows = await page
						.getByTestId("reference-notes")
						.locator("li")
						.evaluateAll((items) =>
							items.map((li) => [
								(li as HTMLElement).dataset.testid,
								li.querySelector(".review-note-text")?.textContent,
								li.querySelector("small")?.textContent,
							]),
						);
					assert.deepEqual(
						rows,
						notesOf(s, ref).map((n) => [
							`reference-note-${n.id}`,
							n.text,
							n.text.split(":")[0],
						]),
						"listed in time order with their kind",
					);
					assert.deepEqual(
						(await run("notes", "--reference", ref)).notes.map(
							(n: Note) => `reference-note-${n.id}`,
						),
						rows.map(([row]) => row),
						"the CLI reads the notes the screen shows",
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
					return "5 notes (2 편집점, 3 전사) of one CLI analysis listed in time order with their kind; 검토 and the ruler show none";
				},
			},
			{
				id: "note-opens",
				async run({ page }) {
					const cut = notesOf(await snap(), ref)[3];
					assert.equal(cut?.at_us, 2_000_000);
					assert.equal((await shown(page)).reference, null, "closed before");
					return `같이 보기 opened by the note: ${await press(page, cut, ref)}`;
				},
			},
			{
				id: "note-moves",
				async run({ page }) {
					const notes = notesOf(await snap(), ref);
					const [first, cut] = notes;
					assert.ok(first && cut);
					const moved = await press(page, cut, ref);
					// while both play a note only moves the reference: they go on
					await page.getByTestId("reference-play-together").click();
					await until(async () => (await shown(page)).playing, "both to play");
					await page.getByTestId(`reference-note-seek-${first.id}`).click();
					await until(async () => {
						const at = await shown(page);
						return at.playing && !at.still && (at.at_us ?? 9e9) < cut.at_us;
					}, "the reference to go on from the earlier note");
					await page.getByTestId("reference-play-together").click();
					await until(async () => (await shown(page)).still, "both to stop");
					playhead = (await shown(page)).playhead;
					return `open already: ${moved}; pressed while playing, both went on from ${first.at_us / 1e6}s`;
				},
			},
			{
				id: "note-other-reference",
				async run({ page }) {
					other = await addFile(page, second);
					assert.equal(
						await page
							.getByTestId("reference-card")
							.getAttribute("data-reference-id"),
						ref,
						"the one beside the preview stays the chosen one",
					);
					assert.equal((await shown(page)).reference, ref);
					await run(
						...["notes", "add", "--reference", other],
						...["--at", "1.5", "--text", "여기서 바뀐다"],
					);
					const [note] = notesOf(await snap(), other);
					assert.ok(note);
					await page.getByTestId(`reference-${other}`).click();
					await until(
						async () => (await shown(page)).reference === other,
						"the pressed one in its place",
					);
					await settledScreen(page, o.daemon, id);
					const seen = await press(page, note, other);
					await page.getByTestId(`reference-${ref}`).click();
					return `${other} took the place of ${ref} by its name, then its note: ${seen}`;
				},
			},
			{
				id: "span-note",
				async run({ page }) {
					const { note } = await run(
						...["notes", "add", "--reference", ref, "--at", "0.5"],
						...["--end", "1.5", "--text", "첫 문장이 질문이라 멈춘다"],
						...["--actor", "human"],
					);
					const row = page.getByTestId(`reference-note-${note.id}`);
					await row.getByText("구간 노트 / 내가 쓴 것").waitFor();
					assert.equal(
						await page
							.getByTestId(`reference-note-seek-${note.id}`)
							.textContent(),
						"00:00.50-00:01.50",
					);
					await run("notes", "set", note.id, "--text", "질문 뒤 침묵");
					await row.getByText("질문 뒤 침묵").waitFor();
					await settledScreen(page, o.daemon, id);
					const seen = await press(page, note, ref);
					const s = await snap();
					await row.getByRole("button", { name: "노트 지우기" }).click();
					const after = await wait(
						(x) => !notesOf(x, ref).some((n) => n.id === note.id),
						"the span note deleted",
					);
					assert.equal(after.project.undo.length, s.project.undo.length + 1);
					assert.equal(after.project.undo.at(-1)?.label, "노트 지우기");
					assert.equal(notesOf(after, ref).length, 5, "the others stay");
					await settledScreen(page, o.daemon, id);
					return `span note ${note.id} listed with both ends, edited by the CLI, opened at its start (${seen}), deleted in one entry`;
				},
			},
			{
				id: "picture-fails",
				async run({ page, expectErrors }) {
					const media = `/api/projects/${id}/media/${ref}`;
					expectErrors(missingFileErrors(media));
					const route = `**${media}`;
					await page.route(route, (r) =>
						r.fulfill({ status: 404, body: "missing" }),
					);
					await page.reload();
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("reference-picture").waitFor({
						state: "detached",
					});
					assert.equal(
						await page.getByTestId("reference-title").textContent(),
						"reference.webm",
					);
					await page.unroute(route);
					return "a file that does not open leaves the card with its title";
				},
			},
			{
				id: "reference-gone",
				async run({ page }) {
					const [cut] = notesOf(await snap(), ref);
					assert.ok(cut);
					await page.getByTestId(`reference-note-seek-${cut.id}`).click();
					await page.getByTestId("beside-reference").waitFor();
					const s = await snap();
					await run(
						"apply",
						JSON.stringify([
							...[ref, other].flatMap((r) =>
								notesOf(s, r).map((n) => ({
									type: "note.delete",
									params: { note_id: n.id },
								})),
							),
							...[ref, other].map((asset_id) => ({
								type: "asset.delete",
								params: { asset_id },
							})),
						]),
					);
					await page
						.getByText("레퍼런스가 없습니다", { exact: true })
						.waitFor();
					await page
						.getByTestId("beside-reference")
						.waitFor({ state: "detached" });
					assert.equal(await page.getByTestId("reference-card").count(), 0);
					assert.deepEqual(
						analysisListings(),
						[],
						"the editor lists no analysis, separation or font model",
					);
					return "both references deleted by the CLI: the panel is empty, 같이 보기 closed; no analysis model was ever listed";
				},
			},
		],
	});
}
