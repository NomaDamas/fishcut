// CapCut's "copy" makes a draft with the same draft id as its source (#1329). Two such drafts import as two projects
// that open together in one throwaway daemon; the draft ids are never changed; importing one folder again gives the
// same project id. All values plainly fake (synthetic draft).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";
import {
	cleanup,
	cli as daemonCli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let original: string;
let copy: string;

async function local(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: root,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const draftId = (dir: string): string =>
	JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")).id;
const projectId = (dir: string): string =>
	JSON.parse(readFileSync(join(dir, "document.json"), "utf8")).id;

beforeAll(async () => {
	root = realpathSync(tempDir("fc-copy-ids."));
	const base = join(root, "base");
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(base, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text, "utf8");
	}
	original = join(root, "drafts/1113-복사");
	copy = join(root, "drafts/1113-쇼츠");
	cpSync(join(base, "synthetic-empty"), original, { recursive: true });
	cpSync(join(base, "synthetic-empty"), copy, { recursive: true });
	daemon = await startDaemon(join(root, "data"), {});
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

describe("drafts that share a draft id (CapCut copy)", () => {
	test("the two drafts really share one draft id", () => {
		expect(draftId(original)).toBe(draftId(copy));
	});

	test("they import as two projects with different ids, and both open in one daemon", async () => {
		const a = join(root, "projects/a");
		const b = join(root, "projects/b");
		expect((await local(["capcut", "import", original, "--out", a])).code).toBe(
			0,
		);
		expect((await local(["capcut", "import", copy, "--out", b])).code).toBe(0);
		expect(projectId(a)).not.toBe(projectId(b));
		for (const p of [a, b]) {
			const r = await daemonCli(daemon.dataDir, ["open", p, "--json"]);
			expect(r.code).toBe(0);
		}
	});

	test("each project writes back with its draft id unchanged, and the draft re-imports as the same project", async () => {
		const a = join(root, "projects/a");
		const b = join(root, "projects/b");
		const outA = join(root, "written/fishcut-test-a");
		const outB = join(root, "written/fishcut-test-b");
		expect((await local(["capcut", "write", a, "--out", outA])).code).toBe(0);
		expect((await local(["capcut", "write", b, "--out", outB])).code).toBe(0);
		expect(draftId(outA)).toBe(draftId(original));
		expect(draftId(outB)).toBe(draftId(copy));
		// idempotent: the same draft folder imported again is the same project id
		const again = join(root, "projects/a-again");
		expect(
			(await local(["capcut", "import", original, "--out", again])).code,
		).toBe(0);
		expect(projectId(again)).toBe(projectId(a));
		// a written draft keeps its project id on the way back in, so the two stay apart
		const backA = join(root, "projects/back-a");
		const backB = join(root, "projects/back-b");
		await local(["capcut", "import", outA, "--out", backA]);
		await local(["capcut", "import", outB, "--out", backB]);
		expect(projectId(backA)).toBe(projectId(a));
		expect(projectId(backB)).toBe(projectId(b));
	});
});
