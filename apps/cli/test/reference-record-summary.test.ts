// `reference record` without --json: the kind on a shot's line is the one the 판독 answer decides (#2570), the same
// reading the remake plan and the 레퍼런스 템플릿 use. The record is made up.
import { expect, test } from "bun:test";
import { buildAnalysisRecord } from "@fishcut/core/providers";
import { recordSummary } from "../src/reference.ts";

test("a shot line shows a clear answer's kind, and marks a kind nobody settled", () => {
	const shot = (i: number, raw_probs: { [kind: string]: number }) => ({
		start: i,
		end: i + 1,
		base: { label: "code_render", confidence: 0.6, decided_by: "fused_agent" },
		deterministic: { probs: { code_render: 0.79 } },
		review: { raw_probs },
	});
	const record = buildAnalysisRecord({
		breakdown: {
			source: { duration: 2 },
			shots: [
				shot(0, { screen_capture: 0.75, code_render: 0.25 }),
				shot(1, { screen_capture: 0.55, code_render: 0.45 }),
			],
		},
	});
	const lines = recordSummary("ref_1", record).split("\n");
	expect(lines[1]).toStartWith("shot 1 0.00s-1.00s screen_capture ? camera");
	expect(lines[2]).toStartWith(
		"shot 2 1.00s-2.00s code_render (unsettled) ? camera",
	);
});
