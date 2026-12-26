// Notes (#680) and the review loop (#778) through the real daemon and CLI. The project is the seeded-defect
// draft of packages/core/test/fixtures/review-document.ts (a caption typo and an invisible caption) built with the
// same command JSON; the reviewer is the deterministic program apps/cli/test/fixtures/fake-reviewer.ts (no model,
// no network, no paid API).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashDocument } from "../../../packages/core/document/index.ts";
import {
	REVIEW_COMMANDS,
	SEEDED_DEFECT_COMMANDS,
} from "../../../packages/core/test/fixtures/review-document.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const REVIEWER = join(REPO, "apps/cli/test/fixtures/fake-reviewer.ts");
const reviewerCmd = (mode: string) => `bun '${REVIEWER}' ${mode}`;

let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-review.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

/** A new project holding the seeded-defect draft; returns its folder. */
async function seededProject(name: string): Promise<string> {
	const dir = join(root, name);
	const created = await cli(daemon.dataDir, [
		"--no-start",
		"create",
		dir,
		"--json",
	]);
	expect(created.code).toBe(0);
	const built = await cli(
		daemon.dataDir,
		["--no-start", "--project", dir, "apply", "-", "--json"],
		{ stdin: JSON.stringify([...REVIEW_COMMANDS, ...SEEDED_DEFECT_COMMANDS]) },
	);
	expect(built.json?.ok).toBe(true);
	return dir;
}

async function doc(dir: string) {
	const shown = await cli(daemon.dataDir, [
		"--no-start",
		"--project",
		dir,
		"show",
		"--json",
	]);
	expect(shown.json?.ok).toBe(true);
	return shown.json;
}

const run = (dir: string, ...args: string[]) =>
	cli(daemon.dataDir, ["--no-start", "--project", dir, ...args]);

describe("notes through the CLI (#680)", () => {
	// covers(command): note-add, note-resolve
	test("add, list, follow the anchor, resolve with the entry, and keep them across a daemon restart", async () => {
		const dir = await seededProject("notes");
		const added = await run(
			dir,
			"notes",
			"add",
			"--text",
			"자막 오타",
			"--at",
			"3.5",
			"--segment",
			"cap_l2",
			"--actor",
			"human",
			"--json",
		);
		expect(added.code).toBe(0);
		const note = added.json.note;
		expect(note).toMatchObject({
			text: "자막 오타",
			at_us: 3_500_000,
			anchor: { segment_id: "cap_l2", offset_us: 500_000 },
			author: "human",
			status: "open",
		});
		const human = await run(dir, "notes");
		expect(human.stdout).toContain(`${note.id}    3.50s [open] 자막 오타`);

		// an earlier section grows: the caption moves 0.4 s later and the note goes with it
		const moved = await run(
			dir,
			"apply",
			JSON.stringify({
				type: "segment.move",
				params: { segment_id: "cap_l2", at_us: 3_400_000 },
			}),
			"--json",
		);
		expect(moved.json?.ok).toBe(true);
		const listed = await run(dir, "notes", "--json");
		expect(listed.json.notes).toEqual([
			expect.objectContaining({ id: note.id, at_us: 3_900_000 }),
		]);

		const fix = await run(
			dir,
			"apply",
			JSON.stringify({
				type: "text.set_content",
				params: { segment_id: "cap_l2", text: "오늘은 편집!" },
			}),
			"--json",
		);
		const entry = fix.json.entry.id as string;
		const resolved = await run(
			dir,
			"notes",
			"resolve",
			note.id,
			"--text",
			"느낌표 더함",
			"--entry",
			entry,
			"--json",
		);
		expect(resolved.json.note).toMatchObject({
			status: "resolved",
			resolution: { by: "ai", text: "느낌표 더함", entry_id: entry },
		});
		expect((await run(dir, "notes", "--json")).json.notes).toEqual([]);
		// one history entry per note change: add, resolve (plus the two edits)
		const shown = await doc(dir);
		expect(
			shown.project.undo.slice(-4).map((e: { label: string }) => e.label),
		).toEqual(["노트 남기기", "AI 편집", "AI 편집", "노트 해결"]);

		// the note is in document.json, so a new daemon reads it back
		const file = JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
		expect(file.notes[0]).toMatchObject({ id: note.id, status: "resolved" });
		await daemon.stop();
		daemon = await startDaemon(root);
		const after = await run(dir, "notes", "--all", "--json");
		expect(after.json.notes).toEqual([
			expect.objectContaining({ id: note.id, status: "resolved" }),
		]);
	});

	test("bad note requests are usage errors or rejected batches", async () => {
		const dir = await seededProject("bad-notes");
		const missing = await run(dir, "notes", "add", "--text", "x", "--json");
		expect(missing.code).toBe(1);
		expect(missing.json.error.code).toBe("usage");
		const dangling = await run(
			dir,
			"notes",
			"add",
			"--text",
			"x",
			"--at",
			"1",
			"--segment",
			"nope",
			"--json",
		);
		expect(dangling.json.error.code).toBe("batch_rejected");
		const unknown = await run(dir, "notes", "resolve", "nope", "--json");
		expect(unknown.json.error.code).toBe("batch_rejected");
	});
});

describe("review loop through the CLI (#778)", () => {
	// covers(command): review-loop
	test("the seeded-defect draft ends fixed in at most 3 rounds, with the report and resolved notes", async () => {
		const dir = await seededProject("loop");
		await run(
			dir,
			"notes",
			"add",
			"--text",
			"자막 오타",
			"--at",
			"1.5",
			"--segment",
			"cap_l1",
			"--actor",
			"human",
		);
		const start = hashDocument((await doc(dir)).doc);

		// without --apply: one dry run, nothing changes
		const dry = await run(
			dir,
			"review",
			"--reviewer",
			reviewerCmd("fix"),
			"--json",
		);
		expect(dry.code).toBe(0);
		expect(dry.json.stop_reason).toBe("dry_run");
		expect(dry.json.rounds[0].dry_run.ok).toBe(true);
		expect(hashDocument((await doc(dir)).doc)).toBe(start);

		const report = join(root, "loop-report.json");
		const applied = await run(
			dir,
			"review",
			"--reviewer",
			reviewerCmd("fix"),
			"--apply",
			"--report",
			report,
			"--group",
			"turn-review",
		);
		expect(applied.code).toBe(0);
		expect(applied.stdout).toContain("review: fixed after 3 round(s)");
		const saved = JSON.parse(readFileSync(report, "utf8"));
		expect(saved.stop_reason).toBe("fixed");
		expect(saved.rounds.length).toBeLessThanOrEqual(3);
		const shown = await doc(dir);
		expect(saved.document_hash_after).toBe(hashDocument(shown.doc));
		const d = shown.doc;
		expect(
			d.assets.find((a: { id: string }) => a.id === "txt_l1").props.text,
		).toBe("안녕하세요 여러분");
		const fixEntry = saved.rounds[0].applied.entry_id;
		expect(d.notes[0]).toMatchObject({
			status: "resolved",
			resolution: { by: "ai", entry_id: fixEntry },
		});
		expect(
			shown.project.undo.slice(-3).map((e: { group: string }) => e.group),
		).toEqual(["turn-review", "turn-review", "turn-review"]);

		// one undo takes the whole loop back (one group = one turn)
		const undone = await run(dir, "undo", "--json");
		expect(undone.json.undone).toHaveLength(3);
		expect(hashDocument((await doc(dir)).doc)).toBe(start);
	});

	test("a failed batch leaves the document hash as it was and the loop stops with error", async () => {
		const dir = await seededProject("reject");
		const before = await doc(dir);
		const failed = await run(
			dir,
			"review",
			"--reviewer",
			reviewerCmd("reject"),
			"--apply",
			"--json",
		);
		expect(failed.code).toBe(1);
		expect(failed.json.stop_reason).toBe("error");
		expect(failed.json.rounds[0].dry_run.ok).toBe(false);
		expect(failed.json.rounds[0].dry_run.errors[0].code).toBe("overlap");
		const after = await doc(dir);
		expect(hashDocument(after.doc)).toBe(hashDocument(before.doc));
		expect(after.project.revision).toBe(before.project.revision);
		expect(failed.json.document_hash_after).toBe(hashDocument(before.doc));
	});

	test("the round limit, a reviewer that fails, and a bad --rounds each stop cleanly", async () => {
		const dir = await seededProject("limits");
		const limit = await run(
			dir,
			"review",
			"--reviewer",
			reviewerCmd("never-done"),
			"--apply",
			"--json",
		);
		expect(limit.json.stop_reason).toBe("round_limit");
		expect(limit.json.rounds).toHaveLength(3);

		const script = join(root, "broken-reviewer.sh");
		writeFileSync(script, "echo not json\n");
		const broken = await run(
			dir,
			"review",
			"--reviewer",
			`sh '${script}'`,
			"--apply",
			"--json",
		);
		expect(broken.code).toBe(1);
		expect(broken.json.stop_reason).toBe("error");
		expect(broken.json.message).toMatch(/not one JSON object/);

		const rounds = await run(
			dir,
			"review",
			"--reviewer",
			reviewerCmd("fix"),
			"--rounds",
			"4",
			"--json",
		);
		expect(rounds.json.error.code).toBe("usage");
		const none = await run(dir, "review", "--json");
		expect(none.json.error.code).toBe("usage");
	});
});
