// The narration voice effect has two implementations while the composition mixer (mix_audio.py, which the list-card composition
// build runs) still runs: this TypeScript port (voice-fx.ts, the daemon) and
// packages/core/providers/visual/hyperframes/python/voice_fx.py.
// Both read the one preset file (voice-fx.json). This test feeds the same inputs to both and demands the same regions,
// the same weight expressions and the same ffmpeg graph, so the two cannot drift apart (audit J2).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	fxBranch,
	planVoiceFx,
	type VoiceFxConfig,
	voiceFxGraph,
	weightExpr,
} from "./voice-fx.ts";

const REPO = join(import.meta.dir, "../../../..");
const SCRIPTS = join(REPO, "packages/core/providers/visual/hyperframes/python");
const LINES: readonly (readonly [string, number, number])[] = [
	["l1", 0.2, 2.0],
	["l2", 2.4, 4.0],
	["l3", 4.5, 6.0],
];
const DURATION = 7;
const GAINS = { radio: -3.5, megaphone: 1.25, room: 0 };

const CASES: readonly { name: string; cfg: VoiceFxConfig }[] = [
	{ name: "whole narration", cfg: { preset: "radio" } },
	{ name: "one line", cfg: { lines: { l2: "megaphone" } } },
	{
		name: "whole narration but one line",
		cfg: { preset: "radio", lines: { l3: "none" } },
	},
	{
		name: "two presets, neighbours",
		cfg: { preset: "radio", lines: { l2: "megaphone" } },
	},
	{ name: "stacked", cfg: { lines: { l1: "megaphone+room" } } },
];

interface PyRegion {
	preset: string;
	start: number;
	end: number;
	fade_in: number;
	fade_out: number;
	lines: string[];
}

function python(): {
	regions: PyRegion[];
	weight: string;
	graph: string;
	branch: string;
}[] {
	const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
import voice_fx
out = []
for case in json.load(sys.stdin):
    regions = voice_fx.plan(case["cfg"], [tuple(x) for x in case["lines"]], case["duration"])
    out.append({
        "regions": regions,
        "weight": voice_fx.weight_expr(regions, case["duration"]),
        "graph": voice_fx.voice_graph(regions, case["duration"], case["gains"]) if regions else "",
        "branch": voice_fx.branch("megaphone+room", "[a]", "[b]", "t"),
    })
print(json.dumps(out))
`;
	const run = Bun.spawnSync(["python3", "-c", code], {
		stdin: new TextEncoder().encode(
			JSON.stringify(
				CASES.map((c) => ({
					cfg: c.cfg,
					lines: LINES,
					duration: DURATION,
					gains: GAINS,
				})),
			),
		),
	});
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return JSON.parse(run.stdout.toString());
}

describe("voice effect: voice-fx.ts and voice_fx.py on the same input", () => {
	const py = python();
	for (const [i, c] of CASES.entries()) {
		test(`${c.name}: same regions, weights and graph`, () => {
			const ts = planVoiceFx(
				c.cfg,
				LINES.map(([id, s, e]) => ({
					id,
					start_us: Math.round(s * 1e6),
					end_us: Math.round(e * 1e6),
				})),
				DURATION * 1e6,
			);
			const p = py[i];
			if (!p) throw new Error("no python answer");
			expect(
				ts.map((r) => ({
					preset: r.preset,
					start: r.start_s,
					end: r.end_s,
					fade_in: r.fade_in_s,
					fade_out: r.fade_out_s,
					lines: [...r.lines],
				})),
			).toEqual(
				p.regions.map((r) => ({
					preset: r.preset,
					start: r.start,
					end: r.end,
					fade_in: r.fade_in,
					fade_out: r.fade_out,
					lines: r.lines,
				})),
			);
			if (ts.length > 0) {
				expect(weightExpr(ts, DURATION)).toBe(p.weight);
				expect(voiceFxGraph(ts, DURATION, GAINS)).toBe(p.graph);
			}
		});
	}

	test("a stacked preset becomes the same filter chain", () => {
		const p = py[0];
		if (!p) throw new Error("no python answer");
		expect(fxBranch("megaphone+room", "[a]", "[b]", "t")).toBe(p.branch);
	});
});
