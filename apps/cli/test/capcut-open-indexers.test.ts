// The CLI when only a macOS indexer holds the draft (#1513): Spotlight's `mdworker_shared` opens freshly written draft
// files for a moment. An in-place edit looks again for a bounded time instead of refusing at once; CapCut, `.locked`
// and any other program still refuse at once, and the refusal names the processes. A fake `lsof` on PATH answers from the
// plan of the draft it is asked about, one row per call (the last row repeats), with plainly fake process ids. One write
// makes the daemon look twice within a few milliseconds, and a look can still come after its test is over: each draft has
// its own plan, and a call takes its number by making a folder, which two calls at once cannot both do.
import "./capcut-edit-env.ts";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { removeAfterTests } from "../../../scripts/test-cleanup.ts";
import { run } from "../src/cli.ts";

// A daemon takes the PATH and the wait it is started with, and the tests of other files may have started the one of
// `capcut-edit-env.ts` already, with the real `lsof`. So this file starts two daemons of its own, one that waits for an
// indexer long enough to see it let go ("patient") and one that gives up soon ("impatient"); the first call that names a
// data folder starts the daemon there with the PATH and wait of that moment. They go with their folders when the run is
// done (scripts/test-cleanup.ts).
const WAITS = { patient: "3000", impatient: "200" } as const;
const dataDirs = {
	patient: mkdtempSync(join("/tmp", "fc-indexers-patient.")),
	impatient: mkdtempSync(join("/tmp", "fc-indexers-impatient.")),
};
for (const dir of Object.values(dataDirs)) removeAfterTests(dir);

const temp = mkdtempSync(join(tmpdir(), "capcut-open-indexers-test-"));
const state = join(temp, "state");
const bin = join(temp, "bin");
const media = join(temp, "media-src");
const SEGMENT = "5EED0010-0000-4000-8000-000000000001";
let basic: string;
let oldPath: string | undefined;
const oldDataDir = process.env.FISHCUT_DATA_DIR;

beforeAll(() => {
	mkdirSync(state);
	mkdirSync(bin);
	mkdirSync(media);
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(temp, "src", rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	basic = join(temp, "src", "synthetic-basic");
	const fake = join(bin, "lsof");
	writeFileSync(
		fake,
		[
			"#!/bin/sh",
			'for dir in "$@"; do :; done', // the draft is the last argument
			`looks='${state}'/$(basename "$(dirname "$dir")")`,
			"n=1",
			'while [ -d "$looks" ] && ! mkdir "$looks/$n" 2>/dev/null; do n=$((n + 1)); done',
			'row=$(sed -n "$n"p "$looks/plan")',
			'[ -z "$row" ] && row=$(tail -n 1 "$looks/plan")',
			"for item in $row; do",
			'  [ "$item" = "-" ] && continue',
			'  pid=$(echo "$item" | cut -d: -f1)',
			'  cmd=$(echo "$item" | cut -d: -f2-)',
			'  printf \'p%s\\nc%s\\nf3\\n\' "$pid" "$cmd"',
			"done",
			"",
		].join("\n"),
	);
	chmodSync(fake, 0o755);
	oldPath = process.env.PATH;
	process.env.PATH = `${bin}:${oldPath ?? ""}`;
});

afterAll(() => {
	process.env.PATH = oldPath;
	process.env.FISHCUT_DATA_DIR = oldDataDir;
	delete process.env.FISHCUT_INDEXER_WAIT_MS;
	delete process.env.FISHCUT_INDEXER_POLL_MS;
	rmSync(temp, { recursive: true, force: true });
});

let n = 0;
let draft: string;
beforeEach(() => {
	draft = join(temp, `draft-${++n}`, "my-draft");
	mkdirSync(join(draft, ".."), { recursive: true });
	cpSync(basic, draft, { recursive: true });
});

/** The plan of this test's draft and one folder per call of `lsof` about it. */
const looksDir = () => join(state, `draft-${n}`);

/** The next calls of `lsof` answer these rows (`pid:command` of each holder, or `-` for nobody), counted from zero. */
function plan(...rows: string[]): void {
	rmSync(looksDir(), { recursive: true, force: true });
	mkdirSync(looksDir());
	writeFileSync(join(looksDir(), "plan"), `${rows.join("\n")}\n`);
}

/** How many times `lsof` was asked about this test's draft. */
const looks = (): number => readdirSync(looksDir()).length - 1;

async function cli(args: string[], daemon: keyof typeof WAITS = "patient") {
	process.env.FISHCUT_DATA_DIR = dataDirs[daemon];
	process.env.FISHCUT_INDEXER_WAIT_MS = WAITS[daemon];
	process.env.FISHCUT_INDEXER_POLL_MS = "20";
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

const snapshot = (dir: string) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.sort()
		.map((f) => {
			try {
				return [f, readFileSync(join(dir, f), "utf8")];
			} catch {
				return [f, null];
			}
		});

const edit = () => [
	"segment",
	"delete",
	draft,
	"--segment",
	SEGMENT,
	"--in-place",
];

describe("capcut in-place edits while an indexer holds the draft (#1513)", () => {
	// 0dc9c4248: a shrinking, indexer-only holder set may release before any later recheck.
	for (const count of [1, 2, 4]) {
		test(`a generated set of ${count} Spotlight readers drains before the edit`, async () => {
			const names = Array.from(
				{ length: count },
				(_, i) => `${5000 + i}:mdworker_shared`,
			);
			plan(...names.map((_, i) => names.slice(i).join(" ")), "-");
			const result = await cli(edit());
			expect(result.code).toBe(0);
			expect(looks()).toBeGreaterThanOrEqual(count + 1);
		});
	}
	test("an indexer holds it for a moment: the edit looks again and goes through", async () => {
		plan(
			"4101:mdworker_shared 4102:mdworker_shared",
			"4101:mdworker_shared",
			"-",
		);
		const r = await cli(edit());
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		// the CLI looked three times before it passed, and the daemon asked once more before it wrote
		expect(looks()).toBeGreaterThanOrEqual(4);
	});

	test("an indexer never lets go: refused as a retry, naming the process, and nothing is written", async () => {
		plan("4101:mdworker_shared");
		const before = snapshot(draft);
		const r = await cli(edit(), "impatient");
		expect(r.code).toBe(1);
		expect(r.err).toContain("4101 (mdworker_shared)");
		expect(r.err).toContain("macOS indexer");
		expect(r.err).not.toContain("refusing to edit a draft CapCut has open");
		expect(r.err).toContain("retryable: yes");
		expect(looks()).toBeGreaterThan(1);
		expect(snapshot(draft)).toEqual(before);
	});

	test("the CLI's look is clean and the daemon's lookup meets an indexer: the daemon looks again and writes", async () => {
		// the failure of the report: "CapCut has the draft open ... process N has files of this draft open" came from the
		// daemon's write, a moment after the CLI's own look had passed
		plan("-", "4101:mdworker_shared", "4101:mdworker_shared", "-");
		const r = await cli(edit());
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		expect(looks()).toBeGreaterThanOrEqual(4);
	});

	test("the CLI's look is clean and the daemon's lookup meets an indexer that never lets go: the daemon refuses, naming it", async () => {
		plan("-", "4101:mdworker_shared");
		const before = snapshot(draft);
		const r = await cli(edit(), "impatient");
		expect(r.code).toBe(1);
		expect(r.err).toContain("4101 (mdworker_shared)");
		expect(r.err).toContain("macOS indexer");
		expect(r.err).not.toContain("CapCut has the draft open");
		expect(r.err).toContain("retryable: yes");
		expect(snapshot(draft)).toEqual(before);
	});

	test("CapCut holds it: refused at once, naming CapCut's process", async () => {
		plan("4201:CapCut", "-");
		const before = snapshot(draft);
		const r = await cli(edit());
		expect(r.code).toBe(1);
		expect(r.err).toContain("refusing to edit a draft CapCut has open");
		expect(r.err).toContain("4201 (CapCut)");
		expect(looks()).toBe(1);
		expect(snapshot(draft)).toEqual(before);
	});

	// 0dc9c4248: every real process holding the file must be named on an immediate refusal.
	test("an indexer mixed with any ordinary holders is refused immediately and names exactly those processes", async () => {
		const others = [
			[4301, "tail"],
			[4302, "Preview"],
			[4303, "CapCut"],
		] as const;
		for (let mask = 1; mask < 8; mask++) {
			const held = [
				[4101, "mdworker_shared"],
				...others.filter((_, i) => mask & (1 << i)),
			];
			plan(held.map(([pid, command]) => `${pid}:${command}`).join(" "), "-");
			const r = await cli(edit());
			expect(r.code).toBe(1);
			expect(r.err).toContain("refusing to edit a draft CapCut has open");
			expect(r.err).toContain(
				held.map(([pid, command]) => `${pid} (${command})`).join(", "),
			);
			expect(looks()).toBe(1);
		}
	});

	test(".locked is there: refused at once even if only an indexer holds it", async () => {
		writeFileSync(join(draft, ".locked"), "");
		plan("4101:mdworker_shared", "-");
		const r = await cli(edit());
		expect(r.code).toBe(1);
		expect(r.err).toContain(".locked");
		expect(r.err).toContain("refusing to edit a draft CapCut has open");
		expect(looks()).toBe(1);
	});

	// 0dc9c4248 (#1513): show reports each process from a single observation.
	// Spotlight readers alone leave the open badge off in both text and JSON.
	test("capcut show distinguishes Spotlight readers from CapCut in text and JSON", async () => {
		const indexers = ["mdworker", "mdworker_shared", "mds", "mds_stores"];
		const before = snapshot(draft);
		for (let mask = 0; mask < 1 << indexers.length; mask++) {
			const readers = indexers.filter((_, bit) => (mask & (1 << bit)) !== 0);
			for (const capcutOpen of [false, true]) {
				const commands = capcutOpen ? [...readers, "CapCut"] : readers;
				const holders = commands.map((command, i) => ({
					pid: 4101 + i,
					command,
				}));
				const row =
					holders.map(({ pid, command }) => `${pid}:${command}`).join(" ") ||
					"-";
				plan(row, "-");
				const json = await cli(["show", draft, "--json"]);
				expect(json.code, json.err).toBe(0);
				const shown = JSON.parse(json.out);
				expect(shown.open_in_capcut).toBe(capcutOpen);
				expect(
					shown.open_reasons.join(" ").match(/\d+ \([^)]+\)/g) ?? [],
				).toEqual(holders.map(({ pid, command }) => `${pid} (${command})`));
				expect(looks()).toBe(1);

				plan(row, "-");
				const text = await cli(["show", draft]);
				expect(text.code, text.err).toBe(0);
				expect(text.out.includes("[open in CapCut]")).toBe(capcutOpen);
				expect(text.out).not.toContain("[open in CapCut: unknown]");
				expect(looks()).toBe(1);
			}
		}
		expect(snapshot(draft)).toEqual(before);
	}, 30_000);
});
