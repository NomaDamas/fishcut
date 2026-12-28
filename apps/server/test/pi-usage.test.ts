import { expect, test } from "bun:test";
import { summarizePiUsage } from "../src/pi-usage.ts";

test("summarizePiUsage aggregates provider cache reads and writes without prompt content", () => {
	const result = summarizePiUsage([
		{
			type: "message",
			id: "assistant-1",
			parentId: null,
			timestamp: "2026-12-19T00:00:00.000Z",
			message: {
				role: "assistant",
				provider: "openai",
				model: "codex",
				content: [{ type: "text", text: "done" }],
				usage: {
					input: 10,
					output: 3,
					cacheRead: 7,
					cacheWrite: 2,
					totalTokens: 22,
					cost: { total: 0.01 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			},
		},
		{
			type: "message",
			id: "tool-1",
			parentId: "assistant-1",
			timestamp: "2026-12-19T00:00:01.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "project_inspect",
				content: [{ type: "text", text: "private result" }],
				isError: false,
				usage: {
					input: 1,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 1,
					cost: { total: 0 },
				},
				timestamp: Date.now(),
			},
		},
	] as never);

	expect(result).toEqual({
		totals: {
			input_tokens: 11,
			output_tokens: 3,
			cache_read_tokens: 7,
			cache_write_tokens: 2,
			total_tokens: 23,
			cost_usd: 0.01,
		},
		by_model: [
			{
				provider: "openai",
				model: "codex",
				input_tokens: 10,
				output_tokens: 3,
				cache_read_tokens: 7,
				cache_write_tokens: 2,
				total_tokens: 22,
				cost_usd: 0.01,
			},
		],
	});
});
