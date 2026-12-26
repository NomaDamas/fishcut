// What a recapture run has to make and what it made (recapture.ts, AC-14). Pure, so the unit test reads the same
// rules as the run. The observation list (steps.json) names every step; the verdict file beside it gives each step's
// `fishcut_ref`, the Fishcut capture the step's verdict shows. A run writes `<out>/<fishcut_ref>` (+ `.build.json`)
// once per ref: steps that share a ref share the capture. At the end every step is one of
//   driven       its ref was captured by its own recipe step
//   shared       its ref is another step's capture made in this run
//   in progress  its verdict is `open` (or it has no verdict yet): there is no Fishcut state to drive to yet
//   no recipe    no flow names it
//   failed       its recipe threw (the reason is the error), or an earlier step of its flow did (not reached)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, normalize } from "node:path";

export interface PlannedStep {
	step: string;
	stage: string;
	/** The verdict's fishcut_ref, or null when the verdict has none (open) or there is no verdict. */
	ref: string | null;
	verdict: string | null;
}

export type Outcome =
	| { kind: "driven"; path: string }
	| { kind: "shared"; with: string; path: string }
	| { kind: "in progress"; reason: string }
	| { kind: "no recipe"; reason: string }
	| { kind: "failed"; reason: string };

/** Reads the observation list and the verdict file (default: verdicts.json beside it) into one list in list order. */
export function loadPlan(
	stepsPath: string,
	verdictsPath = join(dirname(stepsPath), "verdicts.json"),
): PlannedStep[] {
	const steps = JSON.parse(readFileSync(stepsPath, "utf8")) as {
		steps?: { step?: unknown; stage?: unknown }[];
	};
	const verdicts = JSON.parse(readFileSync(verdictsPath, "utf8")) as {
		steps?: { step?: unknown; fishcut_ref?: unknown; verdict?: unknown }[];
	};
	if (!Array.isArray(steps.steps))
		throw new Error(`${stepsPath}: no steps list`);
	return planOf(
		steps.steps.map((s) => ({ step: String(s.step), stage: String(s.stage) })),
		(verdicts.steps ?? []).map((v) => ({
			step: String(v.step),
			fishcut_ref: typeof v.fishcut_ref === "string" ? v.fishcut_ref : "",
			verdict: typeof v.verdict === "string" ? v.verdict : "",
		})),
	);
}

export function planOf(
	steps: readonly { step: string; stage: string }[],
	verdicts: readonly { step: string; fishcut_ref: string; verdict: string }[],
): PlannedStep[] {
	const byStep = new Map(verdicts.map((v) => [v.step, v]));
	const seen = new Set<string>();
	return steps.map((s) => {
		if (seen.has(s.step)) throw new Error(`step ${s.step} is listed twice`);
		seen.add(s.step);
		const v = byStep.get(s.step);
		const ref = v?.fishcut_ref.trim() ?? "";
		if (ref && (isAbsolute(ref) || normalize(ref).startsWith("..")))
			throw new Error(
				`step ${s.step}: fishcut_ref ${ref} must stay inside the output folder`,
			);
		return {
			step: s.step,
			stage: s.stage,
			ref: ref || null,
			verdict: v?.verdict || null,
		};
	});
}

/** A flow's ordered steps, as recapture-flows.ts declares them. A stage can have several flows; the name is unique. */
export interface FlowSteps {
	name: string;
	stage: string;
	steps: readonly string[];
}

/**
 * Keeps track of one run. `target(step)` says where a step's capture goes (or why there is none); `captured` and
 * `failFlow` record what happened; `outcomes()` names every planned step's result.
 */
export class Recorder {
	readonly #plan: Map<string, PlannedStep>;
	readonly #out: string;
	readonly #flows: readonly FlowSteps[];
	/** ref -> the step that captured it. */
	readonly #made = new Map<string, string>();
	readonly #result = new Map<string, Outcome>();

	constructor(
		plan: readonly PlannedStep[],
		out: string,
		flows: readonly FlowSteps[],
	) {
		this.#plan = new Map(plan.map((p) => [p.step, p]));
		this.#out = out;
		this.#flows = flows;
	}

	/**
	 * Where `step`'s capture goes: a path to write, or `skip` with the reason (no ref, or the ref was already made in
	 * this run, in which case the step is recorded as shared).
	 */
	target(step: string): { path: string } | { skip: string } {
		const p = this.#plan.get(step);
		if (!p) return { skip: `${step} is not in the observation list` };
		if (!p.ref) return { skip: `${step} has no fishcut_ref` };
		const path = join(this.#out, p.ref);
		const by = this.#made.get(p.ref);
		if (by && by !== step) {
			this.#result.set(step, { kind: "shared", with: by, path });
			return { skip: `${p.ref} was captured for ${by}` };
		}
		return { path };
	}

	captured(step: string, path: string): void {
		const p = this.#plan.get(step);
		if (!p?.ref) throw new Error(`${step}: nothing to capture`);
		this.#made.set(p.ref, step);
		this.#result.set(step, { kind: "driven", path });
	}

	/** The flow `name` threw: its first step without a result failed with `reason`, the later ones were not reached. */
	failFlow(name: string, reason: string): string | undefined {
		const flow = this.#flows.find((f) => f.name === name);
		let first: string | undefined;
		for (const step of flow?.steps ?? []) {
			if (this.#result.has(step) || !this.#plan.get(step)?.ref) continue;
			if (!first) {
				first = step;
				this.#result.set(step, { kind: "failed", reason });
			} else
				this.#result.set(step, {
					kind: "failed",
					reason: `not reached: ${first} failed`,
				});
		}
		return first;
	}

	outcomes(): { step: string; stage: string; outcome: Outcome }[] {
		const recipe = new Set(this.#flows.flatMap((f) => f.steps));
		return [...this.#plan.values()].map((p) => {
			const done = this.#result.get(p.step);
			if (done) return { step: p.step, stage: p.stage, outcome: done };
			if (!p.ref)
				return {
					step: p.step,
					stage: p.stage,
					outcome: {
						kind: "in progress",
						reason: p.verdict
							? `verdict ${p.verdict} has no fishcut_ref`
							: "no verdict yet",
					},
				};
			// a step whose ref another step of the run made (listed before its recipe ran, or with no recipe)
			const by = this.#made.get(p.ref);
			if (by)
				return {
					step: p.step,
					stage: p.stage,
					outcome: { kind: "shared", with: by, path: join(this.#out, p.ref) },
				};
			return {
				step: p.step,
				stage: p.stage,
				outcome: recipe.has(p.step)
					? { kind: "failed", reason: "its flow did not capture it" }
					: { kind: "no recipe", reason: "no flow drives this step" },
			};
		});
	}
}

/** The report lines: one per step not driven (in progress listed apart), then the summary line last. */
export function reportLines(
	outcomes: readonly { step: string; stage: string; outcome: Outcome }[],
): string[] {
	const count = (k: Outcome["kind"]) =>
		outcomes.filter((o) => o.outcome.kind === k).length;
	const lines: string[] = [];
	for (const o of outcomes)
		if (o.outcome.kind === "failed" || o.outcome.kind === "no recipe")
			lines.push(`not driven ${o.step} (${o.stage}): ${o.outcome.reason}`);
	for (const o of outcomes)
		if (o.outcome.kind === "in progress")
			lines.push(`in progress ${o.step} (${o.stage}): ${o.outcome.reason}`);
	lines.push(
		`${outcomes.length} steps: driven ${count("driven")}, shared ${count("shared")}, failed ${count("failed")}, no recipe ${count("no recipe")}, in progress ${count("in progress")}`,
	);
	return lines;
}

const VIDEO = new Set([".mp4", ".mov", ".m4v", ".webm"]);
const AUDIO = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac"]);

/**
 * The samples the flows bring in: the largest video file and the largest sound file of the folder (the flow samples;
 * smaller files beside them are fixtures of other checks). `--video` and `--audio` name them instead.
 */
export function pickMedia(folder: string): { video: string; audio: string } {
	const files = readdirSync(folder).map((n) => ({
		path: join(folder, n),
		ext: extname(n).toLowerCase(),
		size: statSync(join(folder, n)).size,
	}));
	const largest = (exts: Set<string>) =>
		files
			.filter((f) => exts.has(f.ext))
			.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))[0]?.path;
	const video = largest(VIDEO);
	const audio = largest(AUDIO);
	if (!video || !audio)
		throw new Error(`${folder} needs a video file and a sound file`);
	return { video, audio };
}
