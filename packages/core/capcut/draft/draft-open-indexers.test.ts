// A draft held open only by macOS's indexers is looked at again, not refused at once (#1513). Spotlight's
// `mdworker_shared` opens freshly written draft files for a moment; an edit right after another one was refused with
// "CapCut has the draft open" and passed a few seconds later. `.locked`, a CapCut process or any other process still
// refuses at once. A fake `lsof` on PATH answers from a plan, one row per call (the last row repeats), with plainly
// fake process ids, as draft-sync.test.ts does (#1376).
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
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	draftHolders,
	draftOpenState,
	draftOpenStateSettled,
	INDEXER_COMMANDS,
	INDEXER_POLL_MS,
	INDEXER_WAIT_MS,
	indexerWait,
} from "./draft-sync.ts";

let root: string;
let state: string;
let draft: string;
let oldPath: string | undefined;

/** A short wait for the tests: long enough for a few looks, short enough to run fast. */
const SHORT = { waitMs: 3000, pollMs: 20 } as const;
const NONE = { waitMs: 0, pollMs: 20 } as const;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "fc-draft-indexers."));
	state = join(root, "state");
	mkdirSync(state);
	const bin = join(root, "bin");
	mkdirSync(bin);
	const fake = join(bin, "lsof");
	writeFileSync(
		fake,
		[
			"#!/bin/sh",
			`state='${state}'`,
			'n=$(cat "$state/count" 2>/dev/null || echo 0)',
			"n=$((n + 1))",
			'echo "$n" > "$state/count"',
			'row=$(sed -n "$n"p "$state/plan")',
			'[ -z "$row" ] && row=$(tail -n 1 "$state/plan")',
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
	rmSync(root, { recursive: true, force: true });
});

let n = 0;
beforeEach(() => {
	draft = join(root, `draft-${++n}`);
	mkdirSync(draft);
	rmSync(join(state, "count"), { force: true });
});

/** The next calls of `lsof` answer these rows; a row is the holders `pid:command` of one call, or `-` for nobody. */
function plan(...rows: string[]): void {
	writeFileSync(join(state, "plan"), `${rows.join("\n")}\n`);
}

const looks = (): number =>
	Number(readFileSync(join(state, "count"), "utf8").trim());

// #1513 (0dc9c4248): settling applies exactly to nonempty sets of indexer-only holders on unmarked drafts.
test("only generated sets consisting entirely of indexers can be polled again", () => {
	const names = ["mds", "mdworker", "CapCut", "tail"];
	for (let mask = 0; mask < 16; mask++) {
		const holders = names.flatMap((command, i) =>
			mask & (1 << i) ? [{ pid: String(400 + i), command }] : [],
		);
		const result = draftOpenState(draft, holders);
		expect(result.open).toBe(mask !== 0);
		expect(Boolean(result.indexersOnly)).toBe(mask > 0 && mask < 4);
	}
});

// #1376 (e6aa30f1b): concurrent lsof observations do not count as editors among other holders.
test("each generated lsof listing reports exactly the processes actually holding the draft", async () => {
	const names = ["lsof", "tail", "lsof", "CapCut"];
	for (let mask = 0; mask < 16; mask++) {
		const holders = names.flatMap((command, i) =>
			mask & (1 << i) ? [{ pid: String(700 + i), command }] : [],
		);
		plan(holders.map((h) => `${h.pid}:${h.command}`).join(" ") || "-");
		expect(await draftHolders(draft, NONE)).toEqual(
			holders.filter((h) => h.command !== "lsof"),
		);
	}
});

describe("the names the check waits for", () => {
	test("Spotlight's workers and daemons, nothing else", () => {
		expect([...INDEXER_COMMANDS].sort()).toEqual([
			"mds",
			"mds_stores",
			"mdworker",
			"mdworker_shared",
		]);
	});

	test("the wait is bounded and the environment can shorten it", () => {
		expect(INDEXER_WAIT_MS).toBeGreaterThan(0);
		expect(INDEXER_WAIT_MS).toBeLessThan(10_000);
		expect(indexerWait()).toEqual({
			waitMs: INDEXER_WAIT_MS,
			pollMs: INDEXER_POLL_MS,
		});
		const old = { ...process.env };
		try {
			process.env.FISHCUT_INDEXER_WAIT_MS = "250";
			process.env.FISHCUT_INDEXER_POLL_MS = "0";
			expect(indexerWait()).toEqual({ waitMs: 250, pollMs: 0 });
			process.env.FISHCUT_INDEXER_WAIT_MS = "soon";
			process.env.FISHCUT_INDEXER_POLL_MS = "-5";
			expect(indexerWait()).toEqual({
				waitMs: INDEXER_WAIT_MS,
				pollMs: INDEXER_POLL_MS,
			});
		} finally {
			process.env.FISHCUT_INDEXER_WAIT_MS = old.FISHCUT_INDEXER_WAIT_MS;
			process.env.FISHCUT_INDEXER_POLL_MS = old.FISHCUT_INDEXER_POLL_MS;
			if (old.FISHCUT_INDEXER_WAIT_MS === undefined)
				delete process.env.FISHCUT_INDEXER_WAIT_MS;
			if (old.FISHCUT_INDEXER_POLL_MS === undefined)
				delete process.env.FISHCUT_INDEXER_POLL_MS;
		}
	});
});

describe("a write's own check (draftOpenStateSettled)", () => {
	test("only an indexer holds the draft at first, then nobody: it passes after looking again", () => {
		plan("111:mdworker_shared 112:mdworker_shared", "111:mdworker_shared", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(false);
		expect(result.reasons).toEqual([]);
		expect(looks()).toBe(3);
	});

	test("CapCut holds the draft: refused at once, with its command name", () => {
		plan("333:CapCut", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBeUndefined();
		expect(result.reasons).toEqual([
			"process 333 (CapCut) has files of this draft open",
		]);
		expect(looks()).toBe(1);
	});

	test("an indexer and another program: refused at once, both named", () => {
		plan("111:mdworker_shared 222:tail", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBeUndefined();
		expect(result.reasons).toEqual([
			"process 111 (mdworker_shared), 222 (tail) has files of this draft open",
		]);
		expect(looks()).toBe(1);
	});

	test("a process with no command name is unknown, so it is refused at once", () => {
		plan("111:", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBeUndefined();
		expect(result.reasons).toEqual([
			"process 111 has files of this draft open",
		]);
		expect(looks()).toBe(1);
	});

	test(".locked is there: refused at once even if only an indexer holds it", () => {
		writeFileSync(join(draft, ".locked"), "");
		plan("111:mdworker_shared", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBeUndefined();
		expect(result.reasons[0]).toContain("CapCut has the draft open");
		expect(result.reasons[0]).toContain("111 (mdworker_shared)");
		expect(looks()).toBe(1);
	});

	test("an indexer still holds it when the wait is over: refused, as indexers only", () => {
		plan("111:mdworker_shared 112:mdworker");
		const started = Date.now();
		// The wait is long next to one look: on a busy machine (parallel test workers, #2301) a look took longer than
		// 200 ms, the wait was over after one look and the test below saw one look instead of several.
		const result = draftOpenStateSettled(draft, { waitMs: 1000, pollMs: 20 });
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBe(true);
		expect(result.reasons).toEqual([
			"process 111 (mdworker_shared), 112 (mdworker) has files of this draft open",
		]);
		expect(looks()).toBeGreaterThan(1);
		expect(Date.now() - started).toBeLessThan(3000);
	});

	test("no wait at all (0 ms) refuses on the first look", () => {
		plan("111:mds_stores", "-");
		const result = draftOpenStateSettled(draft, NONE);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBe(true);
		expect(looks()).toBe(1);
	});

	test("an lsof that is itself in the list is not a holder", () => {
		plan("111:lsof 222:mdworker_shared", "-");
		const result = draftOpenStateSettled(draft, SHORT);
		expect(result.open).toBe(false);
		expect(looks()).toBe(2);
	});
});

describe("the single look (draftOpenState) does not wait", () => {
	test("indexers only: open, flagged, one look", () => {
		plan("111:mdworker_shared", "-");
		const result = draftOpenState(draft);
		expect(result.open).toBe(true);
		expect(result.indexersOnly).toBe(true);
		expect(looks()).toBe(1);
	});

	test("holders given by the caller carry their command names", () => {
		const result = draftOpenState(draft, [{ pid: "7", command: "CapCut" }]);
		expect(result.reasons).toEqual([
			"process 7 (CapCut) has files of this draft open",
		]);
		expect(result.indexersOnly).toBeUndefined();
	});
});

describe("the daemon's lookup (draftHolders)", () => {
	test("indexers at first, then nobody: answers nobody after looking again", async () => {
		plan("111:mdworker_shared", "111:mdworker_shared", "-");
		expect(await draftHolders(draft, SHORT)).toEqual([]);
		expect(looks()).toBe(3);
	});

	test("CapCut holds it: answers at once", async () => {
		plan("333:CapCut", "-");
		expect(await draftHolders(draft, SHORT)).toEqual([
			{ pid: "333", command: "CapCut" },
		]);
		expect(looks()).toBe(1);
	});

	test(".locked is there: answers at once", async () => {
		writeFileSync(join(draft, ".locked"), "");
		plan("111:mdworker_shared", "-");
		expect(await draftHolders(draft, SHORT)).toEqual([
			{ pid: "111", command: "mdworker_shared" },
		]);
		expect(looks()).toBe(1);
	});

	test("an indexer holds it past the wait: answers with it, so the write is refused", async () => {
		plan("111:mdworker_shared");
		const holders = await draftHolders(draft, { waitMs: 200, pollMs: 20 });
		expect(holders).toEqual([{ pid: "111", command: "mdworker_shared" }]);
		expect(looks()).toBeGreaterThan(1);
		expect(draftOpenState(draft, holders).indexersOnly).toBe(true);
	});

	test("a folder that is not there has no holders and no lookup", async () => {
		plan("111:mdworker_shared");
		expect(await draftHolders(join(root, "missing"), SHORT)).toEqual([]);
	});
});
