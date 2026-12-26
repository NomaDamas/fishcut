import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type {
	PiAgentModelUsage,
	PiAgentUsageSummary,
	PiAgentUsageTotals,
} from "@fishcut/core/agent";

type Usage = {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	totalTokens?: unknown;
	cost?: { total?: unknown };
};

const numberOf = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

function emptyTotals(): PiAgentUsageTotals {
	return {
		input_tokens: 0,
		output_tokens: 0,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		total_tokens: 0,
		cost_usd: 0,
	};
}

function add(totals: PiAgentUsageTotals, usage: Usage): void {
	const input = numberOf(usage.input);
	const output = numberOf(usage.output);
	const cacheRead = numberOf(usage.cacheRead);
	const cacheWrite = numberOf(usage.cacheWrite);
	const reportedTotal = numberOf(usage.totalTokens);
	totals.input_tokens += input;
	totals.output_tokens += output;
	totals.cache_read_tokens += cacheRead;
	totals.cache_write_tokens += cacheWrite;
	totals.total_tokens +=
		reportedTotal || input + output + cacheRead + cacheWrite;
	totals.cost_usd += numberOf(usage.cost?.total);
}

function modelUsage(
	byModel: Map<string, PiAgentModelUsage>,
	provider: unknown,
	model: unknown,
	usage: Usage,
): void {
	if (typeof provider !== "string" || typeof model !== "string") return;
	const key = `${provider}\0${model}`;
	let totals = byModel.get(key);
	if (!totals) {
		totals = { provider, model, ...emptyTotals() };
		byModel.set(key, totals);
	}
	add(totals, usage);
}

/** Summarize provider-reported usage without exposing prompt text or credentials. */
export function summarizePiUsage(
	entries: readonly SessionEntry[],
): PiAgentUsageSummary | undefined {
	const totals = emptyTotals();
	const byModel = new Map<string, PiAgentModelUsage>();
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const message = entry.message as {
			role?: unknown;
			provider?: unknown;
			model?: unknown;
			usage?: Usage;
		};
		if (!message.usage) continue;
		if (message.role === "assistant" || message.role === "toolResult")
			add(totals, message.usage);
		if (message.role === "assistant")
			modelUsage(byModel, message.provider, message.model, message.usage);
	}
	if (totals.total_tokens === 0 && byModel.size === 0) return undefined;
	return {
		totals,
		by_model: [...byModel.values()].sort((a, b) =>
			`${a.provider}\0${a.model}`.localeCompare(`${b.provider}\0${b.model}`),
		),
	};
}
