// `cuts` (glossary 잘라 낼 구간 제안, #672): list the silence, 군말 and retakes found in a recorded segment, and apply the ones
// the person picks. `cuts suggest <segment>` runs the job `cuts.suggest` (nothing in the document changes);
// `cuts show <job>` lists a finished job's suggestions; `cuts apply <job> --pick c1,c3` (or `--all` for every one
// that can be picked) sends the picked ones as ONE command batch, so one `undo` takes them all back. The command
// list is made by core's `cutCommands`, the same function the editor panel uses.
import {
	CutError,
	type CutSuggestion,
	type CutSuggestions,
	cutCommands,
} from "@fishcut/core/cuts";
import type { VideoDocument } from "@fishcut/core/document";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

const seconds = (us: number) => `${(us / 1e6).toFixed(2)}s`;
const KIND: { readonly [k: string]: string } = {
	silence: "silence",
	filler: "filler",
	retake: "retake",
};

/** Remote text can hold terminal escapes; print every control character as a space. */
const printable = (v: string): string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the point, control characters are removed
	v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

function line(s: CutSuggestion): string {
	const words = printable(s.words.join(" "));
	const kept = s.kept_words
		? ` -> said again: ${printable(s.kept_words.join(" "))}`
		: "";
	const note = s.selectable ? "" : `  [only shown: ${s.blocked ?? "differs"}]`;
	return `${s.id.padEnd(4)} ${(KIND[s.kind] ?? s.kind).padEnd(8)} ${seconds(s.from_us).padStart(8)} - ${seconds(s.to_us).padStart(8)}  ${words}${kept}${note}`;
}

/** The suggestions of a result as text. */
export function suggestionLines(r: CutSuggestions): string {
	if (r.heard_words === 0)
		return `${r.segment_id}: no speech heard in ${r.asset_id}; nothing to suggest`;
	const head = `${r.segment_id} (asset ${r.asset_id}, ${seconds(r.range.in_us)} - ${seconds(r.range.out_us)}, ${r.heard_words} words, ${r.language}): ${r.suggestions.length} suggestion${r.suggestions.length === 1 ? "" : "s"}`;
	return [head, ...r.suggestions.map(line)].join("\n");
}

async function suggestionsOf(
	client: DaemonClient,
	jobId: string,
): Promise<CutSuggestions> {
	const a = await client.requestOk(
		"GET",
		`/api/jobs/${encodeURIComponent(jobId)}`,
	);
	const job = a.job as { type: string; status: string; result: unknown };
	if (job.type !== "cuts.suggest")
		throw failure("usage", `job ${jobId} is a ${job.type}, not cuts.suggest`, {
			next: ["jobs"],
		});
	if (job.status !== "done")
		throw failure("not_ready", `job ${jobId} is ${job.status}`, {
			next: ["job-status", jobId, "--wait"],
			retryable: job.status === "running" || job.status === "queued",
		});
	return job.result as CutSuggestions;
}

export interface CutsOptions {
	readonly params?: { readonly [key: string]: unknown };
	readonly pick?: string;
	readonly all?: boolean;
	readonly actor?: string;
	readonly group?: string;
	readonly label?: string;
}

/** `cuts suggest <segment>` returns the job request; `cuts show <job>` and `cuts apply <job>` answer directly. */
export async function runCuts(
	args: readonly string[],
	o: CutsOptions,
	client: DaemonClient,
	base: string,
): Promise<Output | { readonly job: { type: string; params: object } }> {
	const [sub, target] = args;
	if (sub === "suggest") {
		if (!target)
			throw failure("usage", "cuts suggest needs a segment id", {
				next: ["show"],
			});
		return {
			job: {
				type: "cuts.suggest",
				params: { ...(o.params ?? {}), segment_id: target },
			},
		};
	}
	if (sub === "show") {
		if (!target)
			throw failure("usage", "cuts show needs a cuts.suggest job id", {
				next: ["jobs"],
			});
		const r = await suggestionsOf(client, target);
		return {
			value: { ok: true, job_id: target, cuts: r },
			human: suggestionLines(r),
		};
	}
	if (sub === "apply") {
		if (!target)
			throw failure("usage", "cuts apply needs a cuts.suggest job id", {
				next: ["jobs"],
			});
		const r = await suggestionsOf(client, target);
		const ids = o.all
			? r.suggestions.filter((s) => s.selectable).map((s) => s.id)
			: (o.pick ?? "")
					.split(",")
					.map((x) => x.trim())
					.filter(Boolean)
					.map((x) => (/^\d+$/.test(x) ? `c${x}` : x));
		if (ids.length === 0)
			throw failure(
				"usage",
				"cuts apply needs --pick c1,c3 or --all (nothing is cut until you choose)",
				{ next: ["cuts", "show", target] },
			);
		const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
		let plan: ReturnType<typeof cutCommands>;
		try {
			plan = cutCommands(doc, r, ids);
		} catch (error) {
			if (error instanceof CutError)
				throw failure(error.code, error.message, {
					next: ["cuts", "show", target],
				});
			throw error;
		}
		const a = await client.requestOk("POST", `${base}/apply`, {
			commands: plan.commands,
			actor: o.actor ?? "ai",
			label: o.label ?? "잘라 낼 구간 제안 적용",
			...(o.group ? { group: o.group } : {}),
		});
		return {
			value: { ...a, picked: plan.picked, removed_us: plan.removed_us },
			human: `cut ${plan.picked.join(", ")} (${seconds(plan.removed_us)} taken out, revision ${String(a.revision)}); one undo takes it back`,
		};
	}
	throw failure("usage", "cuts takes suggest, show or apply", {
		next: ["--help"],
	});
}
