// AC-13 (cleanup): the GitHub state of the repository after the goal, read with `gh` only (no writes).
//   bun scripts/proof/lib/cleanup-check.ts [--data <cleanup.json>] [--snapshot <file.json>] [--save <file.json>]
// WHEN `gh` lists the repository THE SYSTEM SHALL show
//  1. open issues = exactly the external list of the data file, plus the tracking issue and its sub-issues; the
//     tracking issue may stay open while the goal branch exists (the goal is running) or the result PR is open;
//  2. every issue closed on or after the goal start has a closing comment (a comment within the data file's window
//     around the close), a closing commit or a closing PR;
//  3. every open PR is the goal's: a worker PR into the goal branch (base starts with the goal branch prefix), or
//     at most one other whose head starts with the goal branch prefix, or is $FISHCUT_AC13_RESULT_BRANCH, or whose body
//     closes the tracking issue (the result PR `goal_pr.py` opens). PRs in the data file's `external_prs` and PRs on
//     one of its `other_goal_branches` (base or head) belong to someone else and are not counted.
// The data file is scripts/proof/fixtures/cleanup.json. --snapshot reads a saved `gh` answer instead of asking
// (the tests feed canned JSON); --save writes what `gh` answered. Prints problems on stderr and one summary line last;
// exit 0 when everything holds, 1 when something does not, 2 when `gh` cannot be read.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ToolError } from "./exec.ts";

export const DATA_FILE = resolve(import.meta.dir, "../fixtures/cleanup.json");

export interface CleanupData {
	repo: string;
	/** YYYY-MM-DD: issues closed on or after this day are the goal's. */
	goal_start: string;
	tracking_issue: number;
	/** The goal branch (e.g. goal/capcut-flow); while it exists the goal runs and the tracking issue may be open. */
	goal_branch?: string;
	external_issues: number[];
	closing_comment_window: { before_min: number; after_min: number };
	goal_branch_prefix: string;
	/** Open PRs owned by other maintainer sessions outside this goal; the check ignores them. */
	external_prs?: number[];
	/** Other goals' branches (e.g. goal/capcut-render): a PR whose base or head is one of them belongs to that goal's tree and is ignored. */
	other_goal_branches?: string[];
}

export interface ClosedIssue {
	number: number;
	title: string;
	closedAt: string;
	/** What closed it, from the issue's close event: a commit or a PR. */
	closer:
		| { type: "Commit"; oid: string }
		| { type: "PullRequest"; number: number }
		| null;
	/** PRs whose merge closed the issue (`Closes #N`). */
	closingPrs: number[];
	comments: { createdAt: string; body: string }[];
}

export interface OpenPr {
	number: number;
	title: string;
	headRefName: string;
	baseRefName: string;
	body: string;
}

export interface Snapshot {
	as_of: string;
	openIssues: { number: number; title: string }[];
	closedIssues: ClosedIssue[];
	openPrs: OpenPr[];
	/** Numbers of the tracking issue's sub-issues (open or closed); missing in older snapshots. */
	subIssues?: number[];
	/** Whether the goal branch exists on GitHub; missing in older snapshots. */
	goalBranchExists?: boolean;
}

export interface CleanupReport {
	ok: boolean;
	problems: string[];
	/** Full lists behind the shortened problems. */
	details: string[];
	summary: string;
}

const CLOSES_RE = (n: number) =>
	new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${n}\\b`, "i");

/** A PR that belongs to someone else: listed in `external_prs`, or on another goal's branch (`other_goal_branches`). */
export function isExternalPr(pr: OpenPr, data: CleanupData): boolean {
	if (data.external_prs?.includes(pr.number)) return true;
	const others = data.other_goal_branches ?? [];
	return others.includes(pr.baseRefName) || others.includes(pr.headRefName);
}

/** A worker PR: it merges a row's branch into the goal branch (`goal_worker.py`), not into the default branch. */
export function isWorkerPr(pr: OpenPr, data: CleanupData): boolean {
	return pr.baseRefName.startsWith(data.goal_branch_prefix);
}

/** The open PR that is the goal's own (a worker PR, the goal branch, the named result branch, or a body that closes the tracking issue). */
export function isGoalPr(
	pr: OpenPr,
	data: CleanupData,
	resultBranch?: string,
): boolean {
	if (isWorkerPr(pr, data)) return true;
	if (pr.headRefName.startsWith(data.goal_branch_prefix)) return true;
	if (resultBranch && pr.headRefName === resultBranch) return true;
	return CLOSES_RE(data.tracking_issue).test(pr.body ?? "");
}

/** Why a closed issue counts as closed with a trace, or null when it has none. */
export function closingTrace(
	issue: ClosedIssue,
	data: CleanupData,
): string | null {
	if (issue.closer?.type === "Commit")
		return `commit ${issue.closer.oid.slice(0, 8)}`;
	if (issue.closer?.type === "PullRequest") return `PR #${issue.closer.number}`;
	if (issue.closingPrs.length > 0) return `PR #${issue.closingPrs[0]}`;
	const closed = Date.parse(issue.closedAt);
	const from = closed - data.closing_comment_window.before_min * 60_000;
	const to = closed + data.closing_comment_window.after_min * 60_000;
	const comment = issue.comments.find((c) => {
		const at = Date.parse(c.createdAt);
		return at >= from && at <= to && c.body.trim().length > 0;
	});
	return comment ? `comment ${comment.createdAt}` : null;
}

/** "#1, #2, ... (+n more)": short enough for the one-line summary; the full list goes to `details`. */
export function shortList(items: string[], max = 6): string {
	if (items.length <= max) return items.join(", ");
	return `${items.slice(0, max).join(", ")} (+${items.length - max} more)`;
}

export function evaluateCleanup(
	data: CleanupData,
	snap: Snapshot,
	resultBranch?: string,
): CleanupReport {
	const problems: string[] = [];
	const details: string[] = [];
	const externalPrs = snap.openPrs.filter((p) => isExternalPr(p, data));
	snap = {
		...snap,
		openPrs: snap.openPrs.filter((p) => !isExternalPr(p, data)),
	};
	const goalPrs = snap.openPrs.filter((p) => isGoalPr(p, data, resultBranch));
	const resultPrOpen = goalPrs.some(
		(p) =>
			!isWorkerPr(p, data) &&
			!p.headRefName.startsWith(data.goal_branch_prefix),
	);
	const subIssues = new Set(snap.subIssues ?? []);
	const goalRunning = Boolean(data.goal_branch && snap.goalBranchExists);

	// 1. open issues
	const open = new Set(snap.openIssues.map((i) => i.number));
	const allowed = new Set(data.external_issues);
	const extra = snap.openIssues.filter(
		(i) =>
			!allowed.has(i.number) &&
			i.number !== data.tracking_issue &&
			!subIssues.has(i.number),
	);
	if (extra.length > 0) {
		const nums = extra.map((i) => `#${i.number}`);
		problems.push(
			`${extra.length} open issues outside the external list: ${shortList(nums)}`,
		);
		details.push(`open issues outside the external list: ${nums.join(", ")}`);
	}
	const missing = data.external_issues.filter((n) => !open.has(n));
	if (missing.length > 0)
		problems.push(
			`external issues are not open (they must stay untouched): ${missing.map((n) => `#${n}`).join(", ")}`,
		);
	if (open.has(data.tracking_issue) && !resultPrOpen && !goalRunning)
		problems.push(
			data.goal_branch
				? `tracking issue #${data.tracking_issue} is open but the goal branch ${data.goal_branch} is gone and no result PR is open`
				: `tracking issue #${data.tracking_issue} is open but no result PR is open`,
		);

	// 2. closed issues carry a trace
	const since = Date.parse(`${data.goal_start}T00:00:00Z`);
	const closed = snap.closedIssues.filter(
		(i) => Date.parse(i.closedAt) >= since,
	);
	const untraced = closed.filter((i) => closingTrace(i, data) === null);
	if (untraced.length > 0) {
		const nums = untraced.map((i) => `#${i.number}`);
		problems.push(
			`${untraced.length} issues closed without a comment, commit or PR: ${shortList(nums)}`,
		);
		details.push(`closed without a trace: ${nums.join(", ")}`);
	}

	// 3. open PRs
	const others = snap.openPrs.filter((p) => !isGoalPr(p, data, resultBranch));
	if (others.length > 0) {
		const prs = others.map((p) => `#${p.number}`);
		problems.push(
			`${others.length} open PRs that are not the goal's: ${shortList(prs)}`,
		);
		details.push(
			`open PRs that are not the goal's: ${others.map((p) => `#${p.number} (${p.headRefName})`).join(", ")}`,
		);
	}
	const workerPrs = snap.openPrs.filter((p) => isWorkerPr(p, data));
	const nonWorker = snap.openPrs.length - workerPrs.length;
	if (nonWorker > 1)
		problems.push(
			`${nonWorker} open PRs${workerPrs.length > 0 ? " besides worker PRs" : ""}; at most one (the result PR) may stay open`,
		);

	const summary = [
		`${data.repo} as of ${snap.as_of}:`,
		`open issues ${snap.openIssues.length} (external ${data.external_issues.length - missing.length}/${data.external_issues.length}, goal sub-issues ${snap.openIssues.filter((i) => subIssues.has(i.number)).length}, other ${extra.length}),`,
		`closed since ${data.goal_start} ${closed.length} (${closed.length - untraced.length} with a comment, commit or PR),`,
		`open PRs ${snap.openPrs.length} (goal's ${goalPrs.length}, worker ${workerPrs.length}${externalPrs.length > 0 ? `, external ${externalPrs.length}` : ""})`,
	].join(" ");
	return { ok: problems.length === 0, problems, details, summary };
}

async function gh(args: string[]): Promise<string> {
	const proc = Bun.spawn(["gh", ...args], {
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new ToolError(`gh ${args[0]} ${args[1] ?? ""} failed: ${err.trim()}`);
	return out;
}

function jsonLines<T>(text: string): T[] {
	return text
		.split("\n")
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l) as T);
}

const CLOSED_QUERY = `query($q: String!, $endCursor: String) {
  search(query: $q, type: ISSUE, first: 50, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on Issue {
      number title closedAt
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number } }
      timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent {
        closer { __typename ... on Commit { oid } ... on PullRequest { number } } } } }
      comments(last: 20) { nodes { createdAt body } }
    } }
  }
}`;

/** One level of sub-issues; the query nests it three deep (the page sizes keep it under GitHub's node limit), so a sub-issue of a sub-issue is the goal's too. */
const SUB = (first: number) => `subIssues(first: ${first}) { nodes { number`;
/** The tracking issue's sub-issues (nested up to 3 levels) and whether the goal branch exists. */
const GOAL_QUERY = `query($owner: String!, $name: String!, $n: Int!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $n) { ${SUB(100)} ${SUB(30)} ${SUB(30)} } } } } } } }
    ref(qualifiedName: $ref) { name }
  }
}`;

type SubNode = { subIssues?: { nodes: ({ number: number } & SubNode)[] } };

/** The numbers of every sub-issue below `root`, nested ones included (the tracking issue itself is not listed). */
export function flattenSubIssues(root: SubNode | null | undefined): number[] {
	const out: number[] = [];
	for (const n of root?.subIssues?.nodes ?? []) {
		out.push(n.number, ...flattenSubIssues(n));
	}
	return out;
}

/** Reads the repository state with read-only `gh` calls. */
export async function fetchSnapshot(data: CleanupData): Promise<Snapshot> {
	const openIssues = JSON.parse(
		await gh([
			"issue",
			"list",
			"-R",
			data.repo,
			"--state",
			"open",
			"--limit",
			"1000",
			"--json",
			"number,title",
		]),
	) as { number: number; title: string }[];
	const openPrs = JSON.parse(
		await gh([
			"pr",
			"list",
			"-R",
			data.repo,
			"--state",
			"open",
			"--limit",
			"200",
			"--json",
			"number,title,headRefName,baseRefName,body",
		]),
	) as OpenPr[];
	type Raw = {
		number: number;
		title: string;
		closedAt: string;
		closedByPullRequestsReferences: { nodes: { number: number }[] };
		timelineItems: {
			nodes: {
				closer: {
					__typename: string;
					oid?: string;
					number?: number;
				} | null;
			}[];
		};
		comments: { nodes: { createdAt: string; body: string }[] };
	};
	const raw = jsonLines<Raw>(
		await gh([
			"api",
			"graphql",
			"--paginate",
			"-f",
			`q=repo:${data.repo} is:issue is:closed closed:>=${data.goal_start}`,
			"-f",
			`query=${CLOSED_QUERY}`,
			"--jq",
			".data.search.nodes[] | tojson",
		]),
	);
	const closedIssues: ClosedIssue[] = raw.map((r) => {
		const c = r.timelineItems.nodes[0]?.closer ?? null;
		return {
			number: r.number,
			title: r.title,
			closedAt: r.closedAt,
			closer:
				c?.__typename === "Commit" && c.oid
					? { type: "Commit", oid: c.oid }
					: c?.__typename === "PullRequest" && c.number !== undefined
						? { type: "PullRequest", number: c.number }
						: null,
			closingPrs: r.closedByPullRequestsReferences.nodes.map((n) => n.number),
			comments: r.comments.nodes,
		};
	});
	const [owner, name] = data.repo.split("/");
	const goal = JSON.parse(
		await gh([
			"api",
			"graphql",
			"-f",
			`owner=${owner}`,
			"-f",
			`name=${name}`,
			"-F",
			`n=${data.tracking_issue}`,
			"-f",
			`ref=refs/heads/${data.goal_branch ?? ""}`,
			"-f",
			`query=${GOAL_QUERY}`,
		]),
	) as {
		data: {
			repository: {
				issue: SubNode | null;
				ref: { name: string } | null;
			};
		};
	};
	return {
		as_of: new Date().toISOString(),
		openIssues,
		closedIssues,
		openPrs,
		subIssues: flattenSubIssues(goal.data.repository.issue),
		goalBranchExists: Boolean(data.goal_branch && goal.data.repository.ref),
	};
}

export function loadData(file = DATA_FILE): CleanupData {
	return JSON.parse(readFileSync(file, "utf8")) as CleanupData;
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				data: { type: "string" },
				snapshot: { type: "string" },
				save: { type: "string" },
			},
		});
		const data = loadData(values.data ? resolve(values.data) : DATA_FILE);
		const snap = values.snapshot
			? (JSON.parse(readFileSync(resolve(values.snapshot), "utf8")) as Snapshot)
			: await fetchSnapshot(data);
		if (values.save)
			writeFileSync(
				join(resolve(values.save)),
				`${JSON.stringify(snap, null, "\t")}\n`,
			);
		const r = evaluateCleanup(
			data,
			snap,
			process.env.FISHCUT_AC13_RESULT_BRANCH || undefined,
		);
		for (const p of r.problems) console.error(`problem: ${p}`);
		for (const d of r.details) console.error(`  ${d}`);
		console.log(
			r.ok
				? r.summary
				: `${r.problems.length} problems; first: ${r.problems[0]} (${r.summary})`,
		);
		process.exit(r.ok ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		console.log(
			`AC-13 check could not read GitHub: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
}
