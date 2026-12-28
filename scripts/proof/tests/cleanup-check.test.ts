import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type CleanupData,
	evaluateCleanup,
	flattenSubIssues,
	loadData,
	type Snapshot,
} from "../lib/cleanup-check.ts";
import { cleanTemps, PROOF_DIR, sh, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const DATA: CleanupData = {
	repo: "example/repo",
	goal_start: "2026-11-09",
	tracking_issue: 947,
	external_issues: [209, 247],
	closing_comment_window: { before_min: 10, after_min: 1440 },
	goal_branch_prefix: "goal/",
};

/** A repository after a finished goal: externals and the tracking issue open, the result PR open, closes traced. */
function sample(): Snapshot {
	return {
		as_of: "2026-11-10T00:00:00Z",
		openIssues: [
			{ number: 209, title: "OAuth" },
			{ number: 247, title: "refresh" },
			{ number: 947, title: "tracking" },
		],
		closedIssues: [
			{
				number: 900,
				title: "closed by a commit",
				closedAt: "2026-11-09T10:06:02Z",
				closer: { type: "Commit", oid: "2cb98c9152ca0d23" },
				closingPrs: [],
				comments: [],
			},
			{
				number: 901,
				title: "closed by a PR",
				closedAt: "2026-11-09T10:05:59Z",
				closer: { type: "PullRequest", number: 996 },
				closingPrs: [996],
				comments: [],
			},
			{
				number: 902,
				title: "closed with a reason",
				closedAt: "2026-11-09T10:37:03Z",
				closer: null,
				closingPrs: [],
				comments: [
					{ createdAt: "2026-11-04T10:53:20Z", body: "old note" },
					{ createdAt: "2026-11-09T10:37:02Z", body: "current made this moot" },
				],
			},
			{
				// closed before the goal started: not the goal's, so no trace is needed
				number: 800,
				title: "earlier",
				closedAt: "2026-11-08T23:59:00Z",
				closer: null,
				closingPrs: [],
				comments: [],
			},
		],
		openPrs: [
			{
				number: 1100,
				title: "result",
				headRefName: "feat/current-finish",
				baseRefName: "main",
				body: "Closes #947\nCloses #1022",
			},
		],
	};
}

describe("AC-13 cleanup rules", () => {
	// f534b26a1 (#1294): descendants belong to the tracking issue regardless of the shape of its sub-issue tree.
	test("all issue numbers survive flattening across three levels of nesting", () => {
		type Node = { number: number; subIssues: { nodes: Node[] } };
		for (let shape = 0; shape < 32; shape++) {
			const root: Node = { number: 0, subIssues: { nodes: [] } };
			let layer = [root];
			let count = 0;
			for (let depth = 0; depth < 3; depth++) {
				const children: Node[] = [];
				for (const parent of layer) {
					const width = (shape + depth * 3 + parent.number * 5) % 4;
					for (let i = 0; i < width; i++) {
						const child: Node = { number: ++count, subIssues: { nodes: [] } };
						parent.subIssues.nodes.push(child);
						children.push(child);
					}
				}
				layer = children;
			}
			expect(
				flattenSubIssues(root).sort((a, b) => a - b),
				`shape ${shape}`,
			).toEqual(Array.from({ length: count }, (_, i) => i + 1));
		}
	});
	test("sample: the finished repository passes", () => {
		const r = evaluateCleanup(DATA, sample());
		expect(r.problems).toEqual([]);
		expect(r.ok).toBe(true);
		expect(r.summary).toContain("closed since 2026-11-09 3 (3 with");
	});

	test("an open goal branch PR counts as the goal's; the tracking issue then needs the result PR", () => {
		const s = sample();
		s.openPrs = [
			{
				number: 1101,
				title: "row",
				headRefName: "goal/current-finish",
				baseRefName: "main",
				body: "",
			},
		];
		const r = evaluateCleanup(DATA, s);
		expect(r.problems).toEqual([
			"tracking issue #947 is open but no result PR is open",
		]);
		s.openIssues = s.openIssues.filter((i) => i.number !== 947);
		expect(evaluateCleanup(DATA, s).ok).toBe(true);
	});

	test("the result branch can be named instead of closing the tracking issue in the body", () => {
		const s = sample();
		(s.openPrs[0] as { body: string }).body = "no keywords";
		expect(evaluateCleanup(DATA, s).ok).toBe(false);
		expect(evaluateCleanup(DATA, s, "feat/current-finish").ok).toBe(true);
	});

	test("control: an extra open issue fails and is named", () => {
		const s = sample();
		s.openIssues.push({ number: 1020, title: "glossary checker" });
		const r = evaluateCleanup(DATA, s);
		expect(r.ok).toBe(false);
		expect(r.problems[0]).toBe(
			"1 open issues outside the external list: #1020",
		);
	});

	test("control: a closed external issue fails (they stay untouched)", () => {
		const s = sample();
		s.openIssues = s.openIssues.filter((i) => i.number !== 247);
		expect(evaluateCleanup(DATA, s).problems).toEqual([
			"external issues are not open (they must stay untouched): #247",
		]);
	});

	test("control: a close without a comment, commit or PR fails; a comment far from the close does not count", () => {
		const s = sample();
		s.closedIssues.push({
			number: 903,
			title: "silent",
			closedAt: "2026-11-09T12:00:00Z",
			closer: null,
			closingPrs: [],
			comments: [{ createdAt: "2026-11-09T11:00:00Z", body: "an hour before" }],
		});
		const r = evaluateCleanup(DATA, s);
		expect(r.problems).toEqual([
			"1 issues closed without a comment, commit or PR: #903",
		]);
	});

	test("control: a second open PR fails, named with its branch in the details", () => {
		const s = sample();
		s.openPrs.push({
			number: 1006,
			title: "list card",
			headRefName: "feat/998-list-card-template",
			baseRefName: "main",
			body: "Closes #998",
		});
		const r = evaluateCleanup(DATA, s);
		expect(r.problems).toEqual([
			"1 open PRs that are not the goal's: #1006",
			"2 open PRs; at most one (the result PR) may stay open",
		]);
		expect(r.details).toContain(
			"open PRs that are not the goal's: #1006 (feat/998-list-card-template)",
		);
	});

	test("long lists are shortened in the problem and kept whole in the details", () => {
		const s = sample();
		for (let n = 1; n <= 10; n++) s.openIssues.push({ number: n, title: "x" });
		const r = evaluateCleanup(DATA, s);
		expect(r.problems[0]).toBe(
			"10 open issues outside the external list: #1, #2, #3, #4, #5, #6 (+4 more)",
		);
		expect(r.details[0]).toContain("#10");
	});

	test("the committed data file names the repository, the goal, its branch and the exact external issue list", () => {
		const d = loadData();
		expect(d.repo).toBe("NomaDamas/fishcut-dev");
		expect(d.goal_start).toBe("2026-11-18");
		expect(d.tracking_issue).toBe(1386);
		expect(d.goal_branch).toBe("goal/reference-remake");
		expect(d.external_issues).toEqual([
			156, 209, 247, 374, 393, 395, 409, 636, 646, 881, 902, 1128, 1234, 1270,
			1283, 1294, 1301, 1302, 1303, 1304, 1305, 1306, 1307, 1308, 1309, 1324,
			1368, 1390, 1391, 1392, 1393, 1394, 1395, 1396, 1397, 1398, 1399, 1400,
			1401, 1402, 1414, 1416, 1417, 1418, 1419, 1424, 1431,
		]);
		expect(d.external_prs).toEqual([1415, 1420, 1430]);
		expect(d.other_goal_branches).toEqual(["goal/capcut-render"]);
	});

	test("external PRs and another goal's branches are not the goal's and are not counted", () => {
		const data: CleanupData = {
			...DATA,
			external_prs: [77],
			other_goal_branches: ["goal/other"],
		};
		const pr = (number: number, head: string, base: string) => ({
			number,
			title: "t",
			headRefName: head,
			baseRefName: base,
			body: "",
		});
		const s = sample();
		s.openPrs.push(
			pr(77, "fix/x", "main"),
			pr(78, "feat/y", "goal/other"),
			pr(79, "goal/other", "main"),
		);
		const r = evaluateCleanup(data, s, "goal/result");
		expect(r.problems).toEqual([]);
		expect(r.summary).toContain("external 3");
		// without the lists the same PRs are problems
		expect(evaluateCleanup(DATA, s, "goal/result").ok).toBe(false);
	});

	test("a running goal: the tracking issue and its open sub-issues may be open while the goal branch exists", () => {
		const data: CleanupData = { ...DATA, goal_branch: "goal/flow" };
		const s = sample();
		s.openPrs = [];
		s.openIssues.push({ number: 950, title: "row 1" });
		s.subIssues = [950, 951];
		s.goalBranchExists = true;
		expect(evaluateCleanup(data, s).problems).toEqual([]);
		// the goal branch is gone and no result PR is open: the tracking issue must not stay open
		s.goalBranchExists = false;
		expect(evaluateCleanup(data, s).problems).toEqual([
			"tracking issue #947 is open but the goal branch goal/flow is gone and no result PR is open",
		]);
		// an open issue that is not a sub-issue is still outside the list
		s.goalBranchExists = true;
		s.subIssues = [951];
		expect(evaluateCleanup(data, s).problems).toEqual([
			"1 open issues outside the external list: #950",
		]);
	});

	test("a sub-issue of a sub-issue is the goal's too (nested levels are flattened)", () => {
		const root = {
			subIssues: {
				nodes: [
					{ number: 1309, subIssues: { nodes: [{ number: 1368 }] } },
					{ number: 1310 },
				],
			},
		};
		expect(flattenSubIssues(root)).toEqual([1309, 1368, 1310]);
		expect(flattenSubIssues(null)).toEqual([]);
	});

	test("worker PRs into the goal branch are the goal's and do not count against the one result PR", () => {
		const data: CleanupData = { ...DATA, goal_branch: "goal/flow" };
		const s = sample();
		const worker = (number: number) => ({
			number,
			title: "row",
			headRefName: `test/${number}-row`,
			baseRefName: "goal/flow",
			body: "Part of #947, closes #950",
		});
		s.openPrs.push(worker(1201), worker(1202));
		const r = evaluateCleanup(data, s);
		expect(r.problems).toEqual([]);
		expect(r.summary).toContain("open PRs 3 (goal's 3, worker 2)");
		// worker PRs alone do not make a result PR: the tracking issue then needs the running goal branch
		s.openPrs = [worker(1201)];
		expect(evaluateCleanup(data, s).problems).toEqual([
			"tracking issue #947 is open but the goal branch goal/flow is gone and no result PR is open",
		]);
		s.goalBranchExists = true;
		expect(evaluateCleanup(data, s).ok).toBe(true);
		// a stray PR into main is still caught next to worker PRs
		s.openPrs.push({
			number: 1006,
			title: "stray",
			headRefName: "feat/998-x",
			baseRefName: "main",
			body: "",
		});
		expect(evaluateCleanup(data, s).problems).toEqual([
			"1 open PRs that are not the goal's: #1006",
		]);
	});
});

describe("cleanup-check.ts CLI on canned gh answers", () => {
	async function run(snap: Snapshot) {
		const dir = tempDir();
		const data = join(dir, "data.json");
		const file = join(dir, "snap.json");
		writeFileSync(data, JSON.stringify(DATA));
		writeFileSync(file, JSON.stringify(snap));
		return sh([
			"bun",
			join(PROOF_DIR, "lib/cleanup-check.ts"),
			"--data",
			data,
			"--snapshot",
			file,
		]);
	}

	test("sample exits 0 with the summary; control exits 1 with the first problem last", async () => {
		const ok = await run(sample());
		expect(ok.code).toBe(0);
		expect(ok.stdout.trim()).toStartWith("example/repo as of");
		const s = sample();
		s.openIssues.push({ number: 1020, title: "x" });
		const bad = await run(s);
		expect(bad.code).toBe(1);
		expect(bad.stdout.trim()).toStartWith(
			"1 problems; first: 1 open issues outside the external list: #1020",
		);
	});
});
