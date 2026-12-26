// `capcut check` (#2444, 초안 넘김 점검) on synthetic drafts in a temporary directory: the lines, the exit codes 0, 1 and 2,
// `--json`, and that it reads files only (no daemon). The checks themselves have their tests in
// packages/core/capcut/draft/draft-check.test.ts. A test draft lies in the system's temporary folder, which the check
// itself rejects for media, so the tests that need media to pass give their own temporary folders to `runCheck`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	changeJson,
	CHECK_OTHER_TIMELINE as OTHER,
	CHECK_TIMELINE as TIMELINE,
	writeCheckDraft,
} from "@fishcut/core/capcut/draft-check-fixture";
import { CHECK_USAGE, runCheck } from "../src/capcut-check.ts";
import { run } from "../src/cli.ts";

let temp: string;
let clip: string;
beforeAll(() => {
	temp = realpathSync(mkdtempSync(join(tmpdir(), "capcut-check-test-")));
	clip = join(temp, "project", "clip.mp4");
	mkdirSync(join(temp, "project"));
	writeFileSync(clip, "clip");
});
afterAll(() => {
	rmSync(temp, { recursive: true, force: true });
});

interface Answer {
	code: number;
	out: string[];
	err: string[];
}

/** The whole CLI (`run`), as the terminal calls it. */
async function cli(args: string[], cwd = temp): Promise<Answer> {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd,
	});
	return { code, out, err };
}

/** `capcut check` with the temporary folders given, so media in the test folder can pass. */
function check(args: string[], cwd = temp): Answer {
	const out: string[] = [];
	const err: string[] = [];
	const code = runCheck(
		["capcut", "check", ...args],
		{ out: (t) => out.push(t), err: (t) => err.push(t), cwd },
		{ scratchRoots: [] },
	);
	return { code, out, err };
}

let n = 0;
/** A draft of its own in its own folder, so tests do not see each other's drafts. */
function draft(spec: Parameters<typeof writeCheckDraft>[1] = {}): string {
	const root = join(temp, `case-${++n}`);
	mkdirSync(root);
	return writeCheckDraft(root, { videos: [clip], ...spec });
}

describe("capcut check: lines and exit code 0 or 1", () => {
	test("a clean draft prints one PASS line per check and READY, exit 0", () => {
		const d = draft();
		const { code, out, err } = check([d]);
		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out).toEqual([
			d,
			`  PASS draft_info.json id is ${TIMELINE}`,
			`  PASS Timelines/${TIMELINE}/ exists`,
			`  PASS Timelines/${TIMELINE}/draft_info.json id is ${TIMELINE}`,
			`  PASS Timelines/project.json main_timeline_id is ${TIMELINE}`,
			`  PASS timeline_layout.json lists ${TIMELINE}`,
			"  PASS media paths: 1 checked, all exist and lie outside temporary folders and other drafts",
			"  READY",
		]);
	});

	test("the folder is one place, the timeline id another: a failing check is a FAIL line, NOT READY and exit 1", () => {
		const d = draft();
		changeJson(join(d, "Timelines", "project.json"), "main_timeline_id", OTHER);
		const { code, out } = check([d]);
		expect(code).toBe(1);
		const text = out.join("\n");
		expect(text).toContain("  FAIL Timelines/project.json main_timeline_id is");
		expect(text).toContain("  NOT READY: 1 of 6 checks failed");
		expect(text).not.toMatch(/^ {2}READY$/m);
	});

	test("a failing media check lists the path and the reason under its line", () => {
		const gone = join(temp, "project", "gone.mp4");
		const { code, out } = check([draft({ videos: [clip, gone] })]);
		expect(code).toBe(1);
		const at = out.findIndex((l) => l.includes("FAIL media paths: 1 of 2"));
		expect(at).toBeGreaterThan(0);
		expect(out[at + 1]).toBe(`       ${gone} (missing)`);
	});

	test("a draft folder that is not there, a file that cannot be read: FAIL lines, exit 1 (not 2)", () => {
		const missing = join(temp, "nothing");
		const { code, out } = check([missing]);
		expect(code).toBe(1);
		expect(out).toEqual([
			missing,
			`  FAIL ${missing} is not a folder`,
			"  NOT READY: 1 of 1 checks failed",
		]);
		const d = draft();
		writeFileSync(join(d, "timeline_layout.json"), "{no");
		const bad = check([d]);
		expect(bad.code).toBe(1);
		expect(bad.out.join("\n")).toContain(
			"FAIL timeline_layout.json cannot be read",
		);
	});

	test("several drafts: each gets its lines and verdict, one bad draft makes the run exit 1", () => {
		const good = draft();
		const bad = draft();
		changeJson(
			join(bad, "Timelines", TIMELINE, "draft_info.json"),
			"id",
			OTHER,
		);
		const { code, out } = check([good, bad]);
		expect(code).toBe(1);
		expect(out.filter((l) => l === "  READY")).toHaveLength(1);
		expect(out.filter((l) => l.startsWith("  NOT READY"))).toHaveLength(1);
		expect(out.indexOf(good)).toBeLessThan(out.indexOf(bad));
		expect(check([good, good]).code).toBe(0);
	});

	test("--media-root limits where media may lie, once per folder", () => {
		const elsewhere = join(temp, "elsewhere", "clip.mp4");
		mkdirSync(join(temp, "elsewhere"), { recursive: true });
		writeFileSync(elsewhere, "clip");
		const d = draft({ videos: [clip, elsewhere] });
		expect(check([d]).code).toBe(0);
		const one = check([d, "--media-root", join(temp, "project")]);
		expect(one.code).toBe(1);
		expect(one.out.join("\n")).toContain(
			`${elsewhere} (outside the draft and the --media-root folders)`,
		);
		expect(
			check([
				d,
				"--media-root",
				join(temp, "project"),
				"--media-root",
				join(temp, "elsewhere"),
			]).code,
		).toBe(0);
	});

	test("a relative draft and a relative --media-root are against the current folder", () => {
		const d = draft();
		const root = join(temp, "elsewhere2");
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "a.mp4"), "x");
		const rel = draft({ videos: [join(root, "a.mp4")] });
		const parent = join(d, "..");
		const name = d.slice(parent.length + 1);
		expect(check([name], parent).code).toBe(0);
		const relName = rel.slice(join(rel, "..").length + 1);
		expect(
			check([relName, "--media-root", "../elsewhere2"], join(rel, "..")).code,
		).toBe(0);
	});

	test("a draft's own words never drive the terminal: control characters in a path become spaces", () => {
		const nasty = join(temp, "project", "x\u001b[2Jy\nfake READY.mp4");
		const { out } = check([draft({ videos: [nasty] })]);
		const all = out.join("\n");
		expect(all).not.toContain("\u001b");
		expect(all).toContain("x [2Jy fake READY.mp4 (missing)");
		expect(out.filter((l) => l === "  READY")).toEqual([]);
	});

	test("a stopped write's leftover folder beside the draft is a warning line, not a failure", () => {
		const d = draft();
		const aside = join(d, "..", `.${d.split("/").pop()}.fishcut-old`);
		mkdirSync(aside);
		const { code, out } = check([d]);
		expect(code).toBe(0);
		expect(out.at(-1)).toContain(`warning: ${aside} is what Fishcut set aside`);
		expect(out.at(-2)).toBe("  READY");
	});
});

describe("capcut check --json", () => {
	test("one object: ok, and per draft its path, ready, checks (id, ok, text, details) and warnings", () => {
		const good = draft();
		const bad = draft({ videos: [clip, join(temp, "project", "gone.mp4")] });
		const { code, out } = check([good, bad, "--json"]);
		expect(code).toBe(1);
		expect(out).toHaveLength(1);
		const body = JSON.parse(out[0] as string);
		expect(body.ok).toBe(false);
		expect(body.drafts.map((x: { draft: string }) => x.draft)).toEqual([
			good,
			bad,
		]);
		expect(body.drafts[0].ready).toBe(true);
		expect(body.drafts[0].warnings).toEqual([]);
		expect(body.drafts[0].checks.map((c: { id: string }) => c.id)).toEqual([
			"draft-info",
			"timeline-folder",
			"timeline-info",
			"main-timeline",
			"timeline-layout",
			"media-paths",
		]);
		const media = body.drafts[1].checks.at(-1);
		expect(media.ok).toBe(false);
		expect(media.unusable).toEqual([
			{ path: join(temp, "project", "gone.mp4"), problem: "missing" },
		]);
		expect(media.details).toEqual([
			`${join(temp, "project", "gone.mp4")} (missing)`,
		]);
	});

	test("all drafts ready: ok true, exit 0", () => {
		const { code, out } = check([draft(), "--json"]);
		expect(code).toBe(0);
		expect(JSON.parse(out[0] as string).ok).toBe(true);
	});
});

describe("capcut check: a wrong command line is exit 2", () => {
	test("no draft: the error and the help text, nothing on stdout", async () => {
		const { code, out, err } = await cli(["capcut", "check"]);
		expect(code).toBe(2);
		expect(out).toEqual([]);
		expect(err[0]).toBe(
			"error usage: capcut check takes one or more draft folders",
		);
		expect(err.slice(1).join("\n")).toBe(CHECK_USAGE);
	});

	test.each([
		[["--bogus"], "error usage: capcut check does not take --bogus"],
		[["--out", "x"], "error usage: capcut check does not take --out"],
		[["--dry-run"], "error usage: capcut check does not take --dry-run"],
		[["--project", "p"], "error usage: capcut check does not take --project"],
		[["--confirm"], "error usage: capcut check does not take --confirm"],
	])("the flag %p that check does not take", async (flags, message) => {
		const d = draft();
		const { code, out, err } = await cli(["capcut", "check", d, ...flags]);
		expect(code).toBe(2);
		expect(out).toEqual([]);
		expect(err[0]).toBe(message);
	});

	test("--media-root without a folder", async () => {
		const { code, err } = await cli([
			"capcut",
			"check",
			draft(),
			"--media-root",
		]);
		expect(code).toBe(2);
		expect(err[0]).toStartWith("error usage:");
	});

	test("a flag before the subcommand is the same", async () => {
		const { code, err } = await cli(["capcut", "--bogus", "check", draft()]);
		expect(code).toBe(2);
		expect(err[0]).toBe("error usage: capcut check does not take --bogus");
	});

	test("the daemon's flags are not check's: --data-dir and --socket are exit 2 wherever they stand", async () => {
		const d = draft();
		for (const args of [
			["capcut", "check", d, "--data-dir", temp],
			["--data-dir", temp, "capcut", "check", d],
			["capcut", "check", d, "--socket", join(temp, "s.sock")],
		]) {
			const { code, out, err } = await cli(args);
			expect(code).toBe(2);
			expect(out).toEqual([]);
			expect(err[0]).toStartWith("error usage: capcut check does not take --");
		}
	});

	test("--media-root may stand before the words, and then it counts for check only", async () => {
		const d = draft({ videos: [] });
		const before = await cli(["--media-root", temp, "capcut", "check", d]);
		expect(before.code).toBe(0);
		expect(before.out.at(-1)).toBe("  READY");
		const between = await cli(["capcut", "--media-root", temp, "check", d]);
		expect(between.code).toBe(0);
		// every other capcut command still refuses it
		for (const args of [
			["--media-root", temp, "capcut", "resources", d],
			["capcut", "resources", d, "--media-root", temp],
			["capcut", "loudness", d, "--media-root", temp],
		]) {
			const { code, err } = await cli(args);
			expect(code).toBe(1);
			expect(err.join("\n")).toContain("media-root");
		}
	});

	test("--json gives the error as an object on stdout", async () => {
		const { code, out, err } = await cli(["capcut", "check", "--json"]);
		expect(code).toBe(2);
		expect(err).toEqual([]);
		const body = JSON.parse(out[0] as string);
		expect(body.ok).toBe(false);
		expect(body.error.code).toBe("usage");
		expect(body.error.message).toBe(
			"capcut check takes one or more draft folders",
		);
	});

	test("--help prints the help text, exit 0, even with a draft or a wrong flag beside it", async () => {
		for (const args of [[], [draft()], ["--bogus"]]) {
			const { code, out } = await cli(["capcut", "check", "--help", ...args]);
			if (args[0] === "--bogus") expect(code).toBe(2);
			else {
				expect(code).toBe(0);
				expect(out).toEqual([CHECK_USAGE]);
			}
		}
	});

	test("capcut --help lists it", async () => {
		const { out } = await cli(["capcut", "--help"]);
		expect(out.join("\n")).toContain(CHECK_USAGE);
	});

	test("a different capcut command still answers a usage error with 1", async () => {
		const { code } = await cli(["capcut", "loudness"]);
		expect(code).toBe(1);
	});
});

describe("capcut check through the whole CLI", () => {
	test("a draft without media: exit 0, the lines on stdout", async () => {
		const d = draft({ videos: [] });
		const { code, out, err } = await cli(["capcut", "check", d]);
		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out.at(-1)).toBe("  READY");
	});

	test("a draft with media in the system's temporary folder: exit 1 and says why", async () => {
		const { code, out } = await cli(["capcut", "check", draft()]);
		expect(code).toBe(1);
		expect(out.join("\n")).toContain("(in a temporary folder)");
	});

	test("--json through the whole CLI", async () => {
		const { code, out } = await cli([
			"capcut",
			"check",
			draft({ videos: [] }),
			"--json",
		]);
		expect(code).toBe(0);
		expect(JSON.parse(out[0] as string).ok).toBe(true);
	});

	test("paths with spaces stay whole", async () => {
		const root = join(temp, "User Data", "Projects");
		mkdirSync(root, { recursive: true });
		const d = writeCheckDraft(root, { name: "my draft", videos: [] });
		const { code, out } = await cli(["capcut", "check", d]);
		expect(code).toBe(0);
		expect(out[0]).toBe(d);
	});
});
