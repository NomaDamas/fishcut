// A write in place that broke off and could not be put back (#1857) is its own failure for the CLI: the code
// `draft_rollback_failed`, not retryable, no next command, and the message names the backup. A read-back that did not
// match (the draft was put back) stays `internal`, a refusal stays `conflict`. Synthetic drafts only, a throwaway
// daemon (capcut-edit-env.ts).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { canonicalPath, restoreDraft } from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { draftFailure } from "../src/capcut-edit/engine.ts";
import { run } from "../src/cli.ts";
import { failure } from "../src/client.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-rollback-failed-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const CAPTION = "5EED0010-0000-4000-8000-000000000003";
const TIMELINES = "Timelines";
const SLOW = 60_000;

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const move = (draft: string, at: string) =>
	cli([
		"segment",
		"move",
		draft,
		"--segment",
		CAPTION,
		"--at",
		at,
		"--in-place",
		"--json",
	]);

/** Every file of a folder with its bytes, by relative path. */
function bytesOf(dir: string): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else files.set(relative(dir, p), readFileSync(p).toString("base64"));
		}
	};
	walk(dir);
	return files;
}

describe("draftFailure", () => {
	const refusal = (code: string) =>
		failure(code, `the daemon says ${code}`, { retryable: true });

	test("a rollback failure keeps its own code, is not retryable and has no next command", () => {
		const f = draftFailure(refusal("draft_rollback_failed")) as ReturnType<
			typeof failure
		>;
		expect(f.error.code).toBe("draft_rollback_failed");
		expect(f.error.message).toBe("the daemon says draft_rollback_failed");
		expect(f.error.retryable).toBe(false);
		expect(f.error.next_command).toBeNull();
		expect(f.error.next_argv).toBeNull();
	});

	test("the other draft refusals keep the codes the CLI gave them", () => {
		const code = (c: string) =>
			(draftFailure(refusal(c)) as ReturnType<typeof failure>).error.code;
		expect(code("draft_unverified")).toBe("internal");
		expect(code("draft_unsupported")).toBe("needs_mapping");
		expect(code("draft_missing")).toBe("not_found");
		expect(code("draft_changed")).toBe("conflict");
		expect(code("draft_open")).toBe("conflict");
		const next = draftFailure(refusal("draft_unverified")) as ReturnType<
			typeof failure
		>;
		expect(next.error.next_argv).toEqual(
			expect.arrayContaining(["capcut", "--help"]),
		);
	});
});

describe("a write that could not be put back", () => {
	test.skipIf(process.getuid?.() === 0)(
		"through the CLI: draft_rollback_failed, the backup is named, and restoreDraft puts the draft back",
		async () => {
			const parent = join(temp, "drafts");
			const draft = join(parent, "my-draft");
			cpSync(basic, draft, { recursive: true });
			// the first write of the history: a whole backup and a new folder
			const first = await move(draft, "1s");
			expect(first.code).toBe(0);
			const before = bytesOf(draft);
			// the folder of the main timeline cannot be written: its file cannot be replaced, nor put back
			const main = (
				JSON.parse(
					readFileSync(join(draft, TIMELINES, "project.json"), "utf8"),
				) as { main_timeline_id: string }
			).main_timeline_id;
			const timelineDir = join(draft, TIMELINES, main);
			chmodSync(timelineDir, 0o555);
			let failed: { code: number; out: string; err: string };
			try {
				failed = await move(draft, "2s");
			} finally {
				chmodSync(timelineDir, 0o755);
			}
			expect(failed.code).not.toBe(0);
			const text = failed.out !== "" ? failed.out : failed.err;
			const body = (
				JSON.parse(text) as {
					error: {
						code: string;
						message: string;
						retryable: boolean;
						next_command: string | null;
					};
				}
			).error;
			expect(body.code).toBe("draft_rollback_failed");
			expect(body.retryable).toBe(false);
			expect(body.next_command).toBeNull();
			// the message names the backup (the daemon's own folder: where it is does not matter here)
			const backup = /The backup (\S+-partial) holds the files/.exec(
				body.message,
			)?.[1];
			expect(backup).toBeDefined();
			expect(body.message).toContain("restoreDraft");
			// the backup holds the files as they were, and puts the draft back
			restoreDraft(backup as string, canonicalPath(draft), { holders: [] });
			expect(bytesOf(draft)).toEqual(before);
		},
		SLOW,
	);
});
