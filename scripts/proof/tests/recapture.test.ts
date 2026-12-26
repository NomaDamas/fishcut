// recapture-plan.ts: which capture each step gets, steps sharing one capture, steps still in progress, a flow that
// throws, steps no flow drives, the report lines, and the samples a run brings in. Synthetic step ids only.
import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FLOWS } from "../capcut-flow/recapture-flows.ts";
import {
	loadPlan,
	pickMedia,
	planOf,
	Recorder,
	reportLines,
} from "../capcut-flow/recapture-plan.ts";
import { STAGES } from "../capcut-flow/verdicts.ts";
import { cleanTemps, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const STEPS = [
	{ step: "a-1", stage: "a" },
	{ step: "a-2", stage: "a" },
	{ step: "a-3", stage: "a" },
	{ step: "a-4", stage: "a" },
	{ step: "b-1", stage: "b" },
	{ step: "b-2", stage: "b" },
	{ step: "c-1", stage: "c" },
];
const VERDICTS = [
	{ step: "a-1", fishcut_ref: "shots/a-1.png", verdict: "fixed" },
	{ step: "a-2", fishcut_ref: "shots/a-2.png", verdict: "same" },
	// a-3 shows the same screen as a-1
	{ step: "a-3", fishcut_ref: "shots/a-1.png", verdict: "fixed" },
	{ step: "a-4", fishcut_ref: "shots/a-4.png", verdict: "fixed" },
	{ step: "b-1", fishcut_ref: "shots/b-1.png", verdict: "fixed" },
	{ step: "b-2", fishcut_ref: "", verdict: "open" },
	{ step: "c-1", fishcut_ref: "shots/c-1.png", verdict: "exception" },
];
const FLOW_STEPS = [
	{ name: "a", stage: "a", steps: ["a-1", "a-2", "a-3", "a-4"] },
	{ name: "b", stage: "b", steps: ["b-1", "b-2"] },
];

describe("recapture plan", () => {
	test("each step gets its verdict's ref; an open verdict has none", () => {
		const plan = planOf(STEPS, VERDICTS);
		expect(plan.map((p) => p.ref)).toEqual([
			"shots/a-1.png",
			"shots/a-2.png",
			"shots/a-1.png",
			"shots/a-4.png",
			"shots/b-1.png",
			null,
			"shots/c-1.png",
		]);
		expect(plan[5]?.verdict).toBe("open");
	});

	test("a ref outside the output folder or a step listed twice is refused", () => {
		expect(() =>
			planOf(STEPS.slice(0, 1), [
				{ step: "a-1", fishcut_ref: "../x.png", verdict: "fixed" },
			]),
		).toThrow("must stay inside the output folder");
		expect(() =>
			planOf(STEPS.slice(0, 1), [
				{ step: "a-1", fishcut_ref: "/tmp/x.png", verdict: "fixed" },
			]),
		).toThrow("must stay inside the output folder");
		expect(() => planOf([STEPS[0], STEPS[0]] as never, VERDICTS)).toThrow(
			"listed twice",
		);
	});

	test("a run: driven, shared, failed at the throw and not reached after it, in progress, no recipe", () => {
		const r = new Recorder(planOf(STEPS, VERDICTS), "/out", FLOW_STEPS);
		// flow a: a-1 and a-2 captured, a-3 shares a-1's capture, then the flow throws before a-4
		for (const step of ["a-1", "a-2"]) {
			const t = r.target(step);
			if (!("path" in t)) throw new Error(`no path for ${step}`);
			r.captured(step, t.path);
		}
		expect(r.target("a-1")).toEqual({ path: "/out/shots/a-1.png" });
		expect(r.target("a-3")).toEqual({
			skip: "shots/a-1.png was captured for a-1",
		});
		expect(r.failFlow("a", "timed out waiting for the button")).toBe("a-4");
		// flow b throws first thing: b-1 fails, b-2 has no ref (in progress), nothing else
		expect(r.target("b-2")).toEqual({ skip: "b-2 has no fishcut_ref" });
		expect(r.failFlow("b", "no video segment")).toBe("b-1");
		const outcomes = Object.fromEntries(
			r.outcomes().map((o) => [o.step, o.outcome]),
		);
		expect(outcomes["a-1"]).toEqual({
			kind: "driven",
			path: "/out/shots/a-1.png",
		});
		expect(outcomes["a-3"]).toEqual({
			kind: "shared",
			with: "a-1",
			path: "/out/shots/a-1.png",
		});
		expect(outcomes["a-4"]).toEqual({
			kind: "failed",
			reason: "timed out waiting for the button",
		});
		expect(outcomes["b-1"]).toEqual({
			kind: "failed",
			reason: "no video segment",
		});
		expect(outcomes["b-2"]).toEqual({
			kind: "in progress",
			reason: "verdict open has no fishcut_ref",
		});
		expect(outcomes["c-1"]).toEqual({
			kind: "no recipe",
			reason: "no flow drives this step",
		});
		expect(reportLines(r.outcomes())).toEqual([
			"not driven a-4 (a): timed out waiting for the button",
			"not driven b-1 (b): no video segment",
			"not driven c-1 (c): no flow drives this step",
			"in progress b-2 (b): verdict open has no fishcut_ref",
			"7 steps: driven 2, shared 1, failed 2, no recipe 1, in progress 1",
		]);
	});

	test("a step after the throw is reported as not reached", () => {
		const r = new Recorder(planOf(STEPS, VERDICTS), "/out", FLOW_STEPS);
		expect(r.failFlow("a", "boom")).toBe("a-1");
		const out = Object.fromEntries(
			r.outcomes().map((o) => [o.step, o.outcome]),
		);
		expect(out["a-2"]).toEqual({
			kind: "failed",
			reason: "not reached: a-1 failed",
		});
	});

	test("two flows of one stage: one throwing leaves the other's steps alone", () => {
		const r = new Recorder(planOf(STEPS, VERDICTS), "/out", [
			{ name: "a: first", stage: "a", steps: ["a-1", "a-2"] },
			{ name: "a: second", stage: "a", steps: ["a-4"] },
		]);
		expect(r.failFlow("a: first", "boom")).toBe("a-1");
		const t = r.target("a-4");
		if (!("path" in t)) throw new Error("no path for a-4");
		r.captured("a-4", t.path);
		const out = Object.fromEntries(
			r.outcomes().map((o) => [o.step, o.outcome.kind]),
		);
		expect([out["a-1"], out["a-2"], out["a-4"]]).toEqual([
			"failed",
			"failed",
			"driven",
		]);
	});

	test("loadPlan reads the list and the verdict file beside it", () => {
		const dir = tempDir();
		writeFileSync(
			join(dir, "steps.json"),
			JSON.stringify({ schema: 1, steps: STEPS }),
		);
		writeFileSync(
			join(dir, "verdicts.json"),
			JSON.stringify({ schema: 1, steps: VERDICTS }),
		);
		const plan = loadPlan(join(dir, "steps.json"));
		expect(plan.length).toBe(7);
		expect(plan[2]).toEqual({
			step: "a-3",
			stage: "a",
			ref: "shots/a-1.png",
			verdict: "fixed",
		});
	});

	test("the samples are the largest video file and the largest sound file", () => {
		const dir = tempDir();
		writeFileSync(join(dir, "small.mp4"), "x");
		writeFileSync(join(dir, "big.mp4"), "x".repeat(100));
		writeFileSync(join(dir, "a.m4a"), "x".repeat(10));
		writeFileSync(join(dir, "music.wav"), "x".repeat(50));
		writeFileSync(join(dir, "notes.txt"), "x".repeat(500));
		expect(pickMedia(dir)).toEqual({
			video: join(dir, "big.mp4"),
			audio: join(dir, "music.wav"),
		});
		const empty = tempDir();
		expect(() => pickMedia(empty)).toThrow(
			"needs a video file and a sound file",
		);
	});

	test("the flows cover the flow stages in order, each step once, each name once", () => {
		expect([...new Set(FLOWS.map((f) => f.stage))]).toEqual([...STAGES]);
		const order = FLOWS.map((f) => STAGES.indexOf(f.stage as never));
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(new Set(FLOWS.map((f) => f.name)).size).toBe(FLOWS.length);
		const all = FLOWS.flatMap((f) => f.steps);
		expect(new Set(all).size).toBe(all.length);
		for (const f of FLOWS)
			for (const step of f.steps)
				expect(step.startsWith(`${f.stage}-`)).toBe(true);
	});
});
