// The review scenario (#766, #680, #778) on a real daemon and a real headless Chromium. A blank project gets the
// seeded-defect draft of packages/core/test/fixtures/review-document.ts through the real CLI (two script lines with
// aligned words, a caption per line, a typo in the first caption and an invisible second caption).
//   list-keyboard: from the 검토 tool tab, keys only: Enter opens the panel, Tab enters the review list, the
//     first row is active, Down/Up/End/Home move between the lines; each move seeks the playhead to the line and
//     selects its one caption, and walking the list changes neither the document nor the history
//   note-ui: a note typed at the playhead (first line, its caption selected) is one history entry anchored to that
//     caption, shown in the list and on the timeline ruler
//   note-cli: the CLI reads that note, fixes the caption and resolves the note with the fixing entry; the screen
//     shows it resolved (list, ruler, tab badge gone)
//   review-loop-ui: a second note on the invisible caption, then the CLI review loop with the deterministic
//     reviewer fixes it in at most 3 rounds and resolves the note; the screen shows it, and one undo click takes
//     the whole loop back (its rounds share one group)
// Judgements read the daemon's document. review.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Note } from "@fishcut/core/document";
import type { Page } from "playwright";
import {
	REVIEW_COMMANDS,
	SEEDED_DEFECT_COMMANDS,
} from "../../../packages/core/test/fixtures/review-document.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	cli,
	createProject,
	REPO_ROOT,
	type Snapshot,
	settledScreen,
	short,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface ReviewScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const REVIEWER = join(REPO_ROOT, "apps/cli/test/fixtures/fake-reviewer.ts");

async function playheadUs(page: Page): Promise<number> {
	return Number(
		await page.getByTestId("playhead").getAttribute("data-time-us"),
	);
}

async function selectedSegment(page: Page): Promise<string | null> {
	return page.getByTestId("inspector").getAttribute("data-segment-id");
}

/** The active row, the playhead and the selection after a key, read from the screen. */
async function expectRow(
	page: Page,
	lineId: string,
	atUs: number,
	segmentId: string,
): Promise<string> {
	const row = page.getByTestId(`review-row-${lineId}`);
	await until(
		async () => (await row.getAttribute("aria-selected")) === "true",
		`row ${lineId} to be active`,
	);
	const active = await page
		.getByTestId("review-list")
		.getAttribute("aria-activedescendant");
	assert.equal(
		active,
		await row.getAttribute("id"),
		"the listbox points at it",
	);
	await until(
		async () => Math.abs((await playheadUs(page)) - atUs) < 1000,
		`the playhead at ${atUs} µs for ${lineId}`,
	);
	await until(
		async () => (await selectedSegment(page)) === segmentId,
		`${segmentId} selected for ${lineId}`,
	);
	return `${lineId}@${atUs / 1e6}s/${segmentId}`;
}

const notesOf = (s: Snapshot): readonly Note[] => s.doc.notes ?? [];

export async function runReviewScenario(
	o: ReviewScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let firstNote = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const run = (...args: string[]) =>
		cli(o.daemon, ["--project", dir, ...args, "--json"]);

	/** Types a note into the 검토 panel and sends it with Cmd+Enter (keys only). */
	const typeNote = async (page: Page, text: string, count: number) => {
		const field = page.getByTestId("note-text");
		await field.focus();
		await page.keyboard.type(text);
		await page.keyboard.press("Meta+Enter");
		return wait(
			(x) => notesOf(x).length === count,
			`note ${count} to be saved`,
		);
	};

	return runScenario({
		name: "review",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					({ id, path: dir } = await createProject(ctx, ""));
					const built = await run(
						"apply",
						JSON.stringify([...REVIEW_COMMANDS, ...SEEDED_DEFECT_COMMANDS]),
						"--label",
						"검토 시료",
					);
					assert.equal(built.json?.ok, true, built.stderr);
					const s = await settledScreen(ctx.page, o.daemon, id);
					return `seeded draft in ${dir}, revision ${s.project.revision}`;
				},
			},
			{
				id: "list-keyboard",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					// keys only from the tool tab: Enter opens 검토, Tab enters the list
					await page.getByTestId("rail-review").focus();
					await page.keyboard.press("Enter");
					await page.getByTestId("review-list").waitFor();
					await page.keyboard.press("Tab");
					const focused = await page.evaluate(
						() =>
							(document.activeElement as HTMLElement | null)?.dataset.testid,
					);
					assert.equal(focused, "review-list", "Tab lands on the review list");
					const seen = [await expectRow(page, "l1", 1_000_000, "cap_l1")];
					const label = await page
						.getByTestId("review-row-l1")
						.getAttribute("aria-label");
					assert.match(
						label ?? "",
						/^1번 줄, 00:01\.00부터 00:02\.80까지, 정렬 시각, 조각 1개: .*cap_l1.*안녕하새요 여러분$/,
						`the row reads its place, time, segments and words (${label})`,
					);
					await page.keyboard.press("ArrowDown");
					seen.push(await expectRow(page, "l2", 3_000_000, "cap_l2"));
					await page.keyboard.press("ArrowDown"); // the last row stays
					seen.push(await expectRow(page, "l2", 3_000_000, "cap_l2"));
					await page.keyboard.press("ArrowUp");
					seen.push(await expectRow(page, "l1", 1_000_000, "cap_l1"));
					await page.keyboard.press("End");
					seen.push(await expectRow(page, "l2", 3_000_000, "cap_l2"));
					await page.keyboard.press("Home");
					seen.push(await expectRow(page, "l1", 1_000_000, "cap_l1"));
					const s1 = await snap();
					assert.equal(s1.hash, s0.hash, "walking the list edits nothing");
					assert.equal(s1.project.undo.length, s0.project.undo.length);
					assert.equal(s1.project.revision, s0.project.revision);
					return `keys: Enter, Tab, Down, Down, Up, End, Home -> ${seen.join(" ")}; document ${short(s1.hash)} and revision ${s1.project.revision} unchanged`;
				},
			},
			{
				id: "note-ui",
				async run(ctx) {
					const { page } = ctx;
					const n0 = (await snap()).project.undo.length;
					const s = await typeNote(page, "자막 오타", 1);
					const note = notesOf(s)[0];
					assert.ok(note);
					firstNote = note.id;
					assert.deepEqual(
						{
							text: note.text,
							at: note.at_us,
							anchor: note.anchor,
							author: note.author,
							status: note.status,
						},
						{
							text: "자막 오타",
							at: 1_000_000,
							anchor: { segment_id: "cap_l1", offset_us: 0 },
							author: "human",
							status: "open",
						},
					);
					assert.equal(s.project.undo.length, n0 + 1, "one history entry");
					assert.equal(s.project.undo.at(-1)?.label, "노트 남기기");
					await settledScreen(page, o.daemon, id);
					await page.getByTestId(`note-${note.id}`).waitFor();
					assert.equal(
						await page
							.getByTestId(`timeline-note-${note.id}`)
							.getAttribute("data-status"),
						"open",
					);
					assert.match(
						(await page.getByTestId("review-row-l1").textContent()) ?? "",
						/노트 1/,
					);
					assert.equal(
						await page.getByTestId("rail-review").getAttribute("aria-label"),
						"검토, 열린 노트 1개",
					);
					return `note ${note.id} at 1.00s on cap_l1 by human, one entry; list, ruler and tool tab show it`;
				},
			},
			{
				id: "note-cli",
				async run(ctx) {
					const listed = await run("notes");
					assert.equal(listed.code, 0, listed.stderr);
					assert.deepEqual(
						listed.json.notes.map((n: Note) => [n.id, n.text, n.status]),
						[[firstNote, "자막 오타", "open"]],
						"the CLI reads the note left on the screen",
					);
					const fix = await run(
						"apply",
						JSON.stringify({
							type: "text.set_content",
							params: { segment_id: "cap_l1", text: "안녕하세요 여러분" },
						}),
						"--label",
						"자막 오타 고침",
					);
					const entry = fix.json?.entry?.id as string;
					assert.ok(entry, fix.stderr);
					const resolved = await run(
						"notes",
						"resolve",
						firstNote,
						"--text",
						"오타 고침",
						"--entry",
						entry,
					);
					assert.equal(
						resolved.json?.note?.status,
						"resolved",
						resolved.stderr,
					);
					await settledScreen(ctx.page, o.daemon, id);
					const row = ctx.page.getByTestId(`note-${firstNote}`);
					await until(
						async () => (await row.getAttribute("data-status")) === "resolved",
						"the screen to show the note resolved",
					);
					const shown = await ctx.page
						.getByTestId(`note-resolution-${firstNote}`)
						.textContent();
					assert.equal(shown, `AI가 해결: 오타 고침 (기록 ${entry})`);
					assert.equal(
						await ctx.page
							.getByTestId(`timeline-note-${firstNote}`)
							.getAttribute("data-status"),
						"resolved",
					);
					assert.equal(
						await ctx.page
							.getByTestId("rail-review")
							.getAttribute("aria-label"),
						null,
						"no open notes on the 검토 tab",
					);
					return `CLI listed ${firstNote}, fixed cap_l1 (entry ${entry}) and resolved it; the screen shows "${shown}"`;
				},
			},
			{
				id: "review-loop-ui",
				async run(ctx) {
					const { page } = ctx;
					// a click on the first row, then Down: the listbox keeps the arrow keys, so the caption the row
					// selected is not nudged in the preview (no edit), and the second line becomes active
					const h0 = await snap();
					await page.getByTestId("review-row-l1").click();
					await expectRow(page, "l1", 1_000_000, "cap_l1");
					await page.keyboard.press("ArrowDown");
					await expectRow(page, "l2", 3_000_000, "cap_l2");
					const h1 = await snap();
					assert.equal(h1.hash, h0.hash, "Down in the list nudged nothing");
					const s1 = await typeNote(page, "자막이 안 보임", 2);
					const second = notesOf(s1).find((n) => n.id !== firstNote);
					assert.equal(second?.anchor?.segment_id, "cap_l2");
					await settledScreen(page, o.daemon, id);
					const before = await snap();
					const loop = await run(
						"review",
						"--reviewer",
						`bun '${REVIEWER}' fix`,
						"--apply",
						"--group",
						"turn-review-ui",
					);
					assert.equal(loop.code, 0, loop.stderr);
					assert.equal(loop.json.stop_reason, "fixed");
					assert.ok(loop.json.rounds.length <= 3, "at most 3 rounds");
					const after = await settledScreen(page, o.daemon, id);
					const row = page.getByTestId(`note-${second?.id}`);
					await until(
						async () => (await row.getAttribute("data-status")) === "resolved",
						"the loop's resolve on the screen",
					);
					// one undo click takes the whole loop (one group) back
					await page.getByTestId("undo").click();
					const back = await wait(
						(x) => x.hash === before.hash,
						"one undo to bring the pre-loop document back",
					);
					await settledScreen(page, o.daemon, id);
					await until(
						async () => (await row.getAttribute("data-status")) === "open",
						"the note open again after the undo",
					);
					return `review loop: ${loop.json.stop_reason} after ${loop.json.rounds.length} round(s) (${loop.json.rounds.map((r: { summary?: string }) => r.summary).join("; ")}); ${short(before.hash)} -> ${short(after.hash)}; one undo -> ${short(back.hash)}`;
				},
			},
		],
	});
}
