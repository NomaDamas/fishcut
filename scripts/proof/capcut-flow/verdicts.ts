// AC-14 (flow parity): the checker of the verdict file. Its fields are in scripts/proof/README.md ("AC-14 흐름
// 판정 검사"); the file itself is local and git-ignored (research/2026-11-14-capcut-flow/external/verdicts.json).
//   bun scripts/proof/capcut-flow/verdicts.ts [--verdicts <file>] [--stages import,cut,...]
//
// WHEN the checker reads the verdict file THE SYSTEM SHALL find
//  1. all observed steps for every required stage (default all of STAGE_LABELS: import, cut, captions, music, export,
//     advanced);
//  2. every step with a unique `step` id, a known `stage`, an `action`, and both captures (`capcut_ref`,
//     `fishcut_ref`: PNG files, relative to the verdict file's folder or absolute, at least MIN_CAPTURE pixels);
//  3. `verdict` in {same, fixed, exception}; zero `open` steps;
//  4. per verdict the evidence: fixed -> `fixed_by` (a commit of this repository included in HEAD and in the capture build) and `feature`
//     (an id in scripts/proof/e2e/features.json); exception -> `reason`, `doc` (a git-tracked file of this
//     repository) and `doc_anchor` (text that the doc contains).
// Prints the problems on stderr and one summary line last; exit 0 when everything holds, 1 when not, 2 when the file
// is missing or not JSON.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { researchRoot } from "../../../packages/core/research-root.ts";
import { checkFeatureTable } from "../e2e/feature-table.ts";
import { pngSize } from "./png.ts";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
/**
 * Where the real verdict file lives (git-ignored, under the research root: the repo's own `research/`, else the main
 * worktree's, packages/core/research-root.ts); AC-14 reads $FISHCUT_AC14_VERDICTS instead when it is set.
 */
export const DEFAULT_VERDICTS = join(
	researchRoot(REPO_ROOT),
	"2026-11-14-capcut-flow/external/verdicts.json",
);
/**
 * The flow stages in flow order, with the name the comparison page shows (docs/glossary.md "흐름 단계"). The one list:
 * the checker, the page and `--stages` read it. `advanced` is the CapCut panel features first left out as advanced
 * (GOAL.md "advanced panel features"); the full AC-14 run requires it like the others.
 */
export const STAGE_LABELS = {
	import: "가져오기",
	cut: "조각 편집",
	captions: "자막",
	music: "음악",
	export: "내보내기 창",
	advanced: "고급 패널",
} as const;
export type Stage = keyof typeof STAGE_LABELS;
export const STAGES = Object.keys(STAGE_LABELS) as readonly Stage[];
export const VERDICTS = ["same", "fixed", "exception", "open"] as const;
/** Smallest capture (pixels) that counts as a whole editor window; a helper window or popup is smaller. */
export const MIN_CAPTURE = { width: 640, height: 400 };

export type Verdict = (typeof VERDICTS)[number];

export interface Step {
	/** Unique id, e.g. "import-1". */
	step: string;
	stage: Stage;
	/** What was done, in plain words. */
	action: string;
	capcut_ref: string;
	fishcut_ref: string;
	verdict: Verdict;
	/** fixed: commit sha included in checked HEAD and in the captured build. */
	fixed_by?: string;
	/** fixed: a feature id in scripts/proof/e2e/features.json. */
	feature?: string;
	/** exception: the Fishcut constraint that makes the difference. */
	reason?: string;
	/** exception: repository path of the screen's canonical doc that states the difference. */
	doc?: string;
	/** exception: text the doc contains where it states the difference. */
	doc_anchor?: string;
	/** Optional free note (shown on the comparison page). */
	note?: string;
}

export interface VerdictFile {
	schema: 1;
	as_of?: string;
	steps: Step[];
}

export interface Observations {
	schema: 1;
	steps: { step: string; stage: string }[];
}

export interface Env {
	observations: Observations;
	isAncestor(ancestor: string, descendant: string): boolean;
	/** Root of the repository (docs and commits are looked up here). */
	repoRoot: string;
	/** Folder that relative capture paths start from (the verdict file's folder). */
	base: string;
	stages: readonly string[];
	/** Feature ids of features.json that have a command test and a UI test (AC-5). */
	features: ReadonlySet<string>;
	/** Whether `sha` names a commit of the repository. */
	hasCommit(sha: string): boolean;
	/** Whether the repository path is tracked by git. */
	isTracked(path: string): boolean;
	minCapture?: { width: number; height: number };
}

export interface VerdictReport {
	ok: boolean;
	problems: string[];
	counts: Record<Verdict, number>;
	summary: string;
}

const SHA_RE = /^[0-9a-f]{7,40}$/;

export function resolveRef(base: string, ref: string): string {
	return isAbsolute(ref) ? ref : resolve(base, ref);
}

function captureProblem(
	env: Env,
	id: string,
	field: string,
	ref: unknown,
): string | null {
	if (typeof ref !== "string" || ref.trim() === "")
		return `${id}: ${field} is missing`;
	const path = resolveRef(env.base, ref);
	if (!existsSync(path) || !statSync(path).isFile())
		return `${id}: ${field} ${ref} does not exist`;
	const size = pngSize(path);
	if (size === null) return `${id}: ${field} ${ref} is not a PNG`;
	const min = env.minCapture ?? MIN_CAPTURE;
	if (size.width < min.width || size.height < min.height)
		return `${id}: ${field} ${ref} is ${size.width}x${size.height}, smaller than a whole window (${min.width}x${min.height})`;
	return null;
}

/** A repository-relative path that stays inside the repository. */
function repoPath(path: string): string | null {
	if (isAbsolute(path)) return null;
	const n = normalize(path);
	if (n.startsWith("..") || n === ".") return null;
	return n;
}

const text = (value: unknown): string =>
	typeof value === "string" ? value.trim() : "";

function stepProblems(env: Env, step: Step, index: number): string[] {
	const id =
		typeof step.step === "string" && step.step ? step.step : `steps[${index}]`;
	const out: string[] = [];
	if (typeof step.step !== "string" || step.step.trim() === "")
		out.push(`${id}: step id is missing`);
	if (!(STAGES as readonly string[]).includes(step.stage))
		out.push(`${id}: stage "${step.stage}" is not one of ${STAGES.join(", ")}`);
	if (typeof step.action !== "string" || step.action.trim() === "")
		out.push(`${id}: action is missing`);
	for (const field of ["capcut_ref", "fishcut_ref"] as const) {
		const p = captureProblem(env, id, field, step[field]);
		if (p) out.push(p);
	}
	switch (step.verdict) {
		case "same":
			break;
		case "open":
			out.push(`${id}: verdict is open`);
			break;
		case "fixed": {
			const by = text(step.fixed_by);
			if (!SHA_RE.test(by) || !env.hasCommit(by))
				out.push(`${id}: fixed_by must be a commit sha of this repository`);
			else if (!env.isAncestor(by, "HEAD"))
				out.push(`${id}: fixed commit is not included in checked HEAD`);
			try {
				const capture = resolveRef(env.base, step.fishcut_ref);
				const m = JSON.parse(readFileSync(`${capture}.build.json`, "utf8"));
				const hash = createHash("sha256")
					.update(readFileSync(capture))
					.digest("hex");
				if (
					m.schema !== 1 ||
					m.sha256 !== hash ||
					!/^[0-9a-f]{40}$/.test(m.build?.git_sha ?? "") ||
					typeof m.build?.source_stamp !== "string" ||
					!/^[0-9a-f]{16}$/.test(m.build.source_stamp) ||
					typeof m.build?.started_at !== "string" ||
					!Number.isFinite(Date.parse(m.build.started_at)) ||
					m.build?.build_id !==
						`${m.build.git_sha.slice(0, 12)}-${Date.parse(m.build.started_at)}` ||
					typeof m.captured_at !== "string" ||
					!Number.isFinite(Date.parse(m.captured_at)) ||
					Date.parse(m.captured_at) < Date.parse(m.build.started_at) ||
					m.web_git_sha !== m.build.git_sha
				)
					out.push(
						`${id}: capture build record is invalid or does not match capture`,
					);
				else if (
					!env.hasCommit(m.build.git_sha) ||
					!env.isAncestor(by, m.build.git_sha) ||
					!env.isAncestor(m.build.git_sha, "HEAD")
				)
					out.push(
						`${id}: capture build does not include the fix in checked history`,
					);
			} catch {
				out.push(`${id}: missing or unreadable capture build record`);
			}
			const feature = text(step.feature);
			if (!feature) out.push(`${id}: fixed without feature`);
			else if (!env.features.has(feature))
				out.push(
					`${id}: feature "${feature}" is not a feature of scripts/proof/e2e/features.json with a command test and a UI test`,
				);
			break;
		}
		case "exception": {
			if (!text(step.reason)) out.push(`${id}: exception without reason`);
			const doc = text(step.doc);
			if (!doc) {
				out.push(
					`${id}: exception without doc (the screen's canonical doc that states the difference)`,
				);
				break;
			}
			const rel = repoPath(doc);
			const abs = rel === null ? null : join(env.repoRoot, rel);
			if (rel === null || abs === null)
				out.push(`${id}: doc ${doc} is not a path inside the repository`);
			else if (!existsSync(abs) || !statSync(abs).isFile())
				out.push(`${id}: doc ${doc} does not exist`);
			else if (!env.isTracked(rel))
				out.push(`${id}: doc ${doc} is not tracked by git`);
			else {
				const anchor = text(step.doc_anchor);
				if (!anchor)
					out.push(
						`${id}: exception without doc_anchor (the text in ${doc} that states it)`,
					);
				else if (!readFileSync(abs, "utf8").includes(anchor))
					out.push(`${id}: doc ${doc} does not contain "${anchor}"`);
			}
			break;
		}
		default:
			out.push(
				`${id}: verdict "${String(step.verdict)}" is not one of ${VERDICTS.join(", ")}`,
			);
	}
	return out;
}

export function checkVerdicts(file: VerdictFile, env: Env): VerdictReport {
	const problems: string[] = [];
	const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<
		Verdict,
		number
	>;
	const steps = Array.isArray(file?.steps) ? file.steps : [];
	if (file?.schema !== 1)
		problems.push(`schema is ${JSON.stringify(file?.schema)}, expected 1`);
	if (!Array.isArray(file?.steps)) problems.push("steps is not a list");
	const expected = new Map<string, string>();
	if (env.observations?.schema !== 1 || !Array.isArray(env.observations?.steps))
		problems.push("observation list is missing or invalid");
	else
		for (const item of env.observations.steps) {
			if (
				!item ||
				typeof item.step !== "string" ||
				!item.step.trim() ||
				!(STAGES as readonly string[]).includes(item.stage)
			) {
				problems.push("invalid observation");
				continue;
			}
			if (expected.has(item.step))
				problems.push(`${item.step}: duplicate observation`);
			expected.set(item.step, item.stage);
		}
	for (const [id, stage] of expected)
		if (env.stages.includes(stage) && !steps.some((s) => s?.step === id))
			problems.push(`${id}: observed step has no verdict`);
	const seen = new Set<string>();
	steps.forEach((step, i) => {
		if (!step || typeof step !== "object") {
			problems.push(`steps[${i}]: invalid step`);
			return;
		}
		if (!expected.has(step.step))
			problems.push(`${step.step}: unknown observation`);
		else if (expected.get(step.step) !== step.stage)
			problems.push(`${step.step}: observation stage mismatch`);
		if (typeof step.step === "string") {
			if (seen.has(step.step))
				problems.push(`${step.step}: step id is used twice`);
			seen.add(step.step);
		}
		if ((VERDICTS as readonly string[]).includes(step.verdict))
			counts[step.verdict] += 1;
		problems.push(...stepProblems(env, step, i));
	});
	for (const stage of env.stages)
		if (!steps.some((s) => s?.stage === stage))
			problems.push(`stage ${stage} has no step`);
	const partial =
		env.stages.length < STAGES.length ||
		STAGES.some((s) => !env.stages.includes(s))
			? ` (stages checked: ${env.stages.join(", ")})`
			: "";
	const tally = `${steps.length} steps: same ${counts.same}, fixed ${counts.fixed}, exception ${counts.exception}, open ${counts.open}`;
	return {
		ok: problems.length === 0,
		problems,
		counts,
		summary:
			problems.length === 0
				? `${tally}${partial}`
				: `${problems.length} problems; first: ${problems[0]} (${tally})${partial}`,
	};
}

function git(args: string[], cwd: string): boolean {
	return (
		Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "ignore" })
			.exitCode === 0
	);
}

/** The environment of a real run: this repository's git and features.json. */
export function repoEnv(
	verdictFile: string,
	stages: readonly string[] = STAGES,
	repoRoot = REPO_ROOT,
	observationFile = join(dirname(resolve(verdictFile)), "steps.json"),
): Env {
	let observations: Observations = { schema: 1, steps: [] };
	try {
		observations = JSON.parse(readFileSync(observationFile, "utf8"));
	} catch {
		observations = {} as Observations;
	}
	return {
		observations,
		isAncestor: (a, b) => git(["merge-base", "--is-ancestor", a, b], repoRoot),
		repoRoot,
		base: dirname(resolve(verdictFile)),
		stages,
		features: new Set(
			checkFeatureTable()
				.rows.filter((r) => r.command.length > 0 && r.ui.length > 0)
				.map((r) => r.id),
		),
		hasCommit: (sha) => git(["cat-file", "-e", `${sha}^{commit}`], repoRoot),
		isTracked: (path) =>
			git(["ls-files", "--error-unmatch", "--", path], repoRoot),
	};
}

export function parseStages(text: string | undefined): string[] {
	if (!text?.trim()) return [...STAGES];
	return text
		.split(/[\s,]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			verdicts: { type: "string" },
			stages: { type: "string" },
			final: { type: "boolean" },
		},
	});
	const file = resolve(
		REPO_ROOT,
		values.final
			? DEFAULT_VERDICTS
			: values.verdicts ||
					process.env.FISHCUT_AC14_VERDICTS ||
					DEFAULT_VERDICTS,
	);
	const stages = values.final
		? [...STAGES]
		: parseStages(values.stages ?? process.env.FISHCUT_AC14_STAGES);
	const unknown = stages.filter(
		(s) => !(STAGES as readonly string[]).includes(s),
	);
	if (unknown.length > 0) {
		console.log(
			`unknown stage ${unknown.join(", ")} (use ${STAGES.join(", ")})`,
		);
		process.exit(2);
	}
	if (!existsSync(file)) {
		console.log(
			`verdict file ${file} does not exist: record the flow steps first (fields: scripts/proof/README.md "AC-14 흐름 판정 검사")`,
		);
		process.exit(2);
	}
	let data: VerdictFile;
	try {
		data = JSON.parse(readFileSync(file, "utf8")) as VerdictFile;
	} catch (e) {
		console.log(
			`verdict file ${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
	const r = checkVerdicts(data, repoEnv(file, stages));
	for (const p of r.problems) console.error(`problem: ${p}`);
	console.log(r.summary);
	process.exit(r.ok ? 0 : 1);
}
