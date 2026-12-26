// End to end through the real daemon and CLI with the real ManimGL provider over a fake runner
// (packages/core/providers/test/fake-manim.ts via FISHCUT_PROVIDER_MODULES): manim.render refuses folders without
// scene.py, paths outside the project, words without times and cues outside the clip; then it places one placeholder
// segment on the frame's screen track, the worker draws the clip on a clock read from the script words, and the clip
// comes in through writeBack (no other record step). Undo takes the render back. The real runner draws in Proof AC-9.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-manim.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;
let calls: string;

beforeAll(async () => {
	root = tempDir("fc-manim.");
	calls = join(root, "calls.jsonl");
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_MANIM_CALLS: calls,
	});
	project = join(root, "diagram");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const segmentsOf = (doc: Node, track: string): Node[] =>
	doc.tracks.find((t: Node) => t.id === track)?.segments ?? [];
const assetOf = (doc: Node, id: string): Node =>
	doc.assets.find((m: Node) => m.id === id);
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const job = (params: object) =>
	run(["job", "manim.render", "--params", JSON.stringify(params), "--json"]);
const apply = (label: string, commands: object[]) =>
	run(["apply", "--label", label, JSON.stringify(commands), "--json"]);

describe("Manim diagram job through the daemon", () => {
	test("refuse bad params, place a placeholder, fill it with the clip on the word clock, undo", async () => {
		expect(
			(
				await cli(daemon.dataDir, [
					"create",
					project,
					"--frame",
					"manim-dark",
					"--json",
				])
			).code,
		).toBe(0);
		expect(
			(
				await apply("Script", [
					{
						type: "script.set",
						params: {
							lines: [
								{ id: "l1", text: "Keep 99% of it" },
								{ id: "l2", text: "Only 37% is left." },
							],
						},
					},
				])
			).code,
		).toBe(0);
		mkdirSync(join(project, "manim"));
		writeFileSync(join(project, "manim", "scene.py"), "from kit import *\n");
		writeFileSync(join(project, "manim", "numbers.json"), "{}\n");
		mkdirSync(join(project, "empty"));
		const outside = join(root, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "scene.py"), "x\n");
		symlinkSync(outside, join(project, "manim-link"));
		const revision = readDoc();

		const cues = { hook: { rate: "l1.w2" } };
		const refusals: [object, string, string][] = [
			[{}, "bad_params", "params.dir is required"],
			[{ dir: "../x" }, "bad_params", "portable path"],
			[{ dir: "nope" }, "not_found", "not a folder"],
			[{ dir: "empty" }, "not_found", "scene.py does not exist"],
			[{ dir: "manim-link" }, "bad_params", "resolves outside the project"],
			[{ dir: "manim", model: "hyperframes" }, "unknown_model", "visual_manim"],
			[
				{ dir: "manim", cues: { hook: { rate: "l9.w1" } } },
				"not_found",
				"l9.w1",
			],
			[{ dir: "manim", cues }, "bad_params", "has no time yet"],
			[{ dir: "manim", cues: { hook: [] } }, "bad_params", "{key: word}"],
			[{ dir: "manim", frames: 3 }, "bad_params", 'unknown param "frames"'],
		];
		for (const [params, code, message] of refusals) {
			const refused = await job({ duration_us: 1_000_000, ...params });
			expect(refused.json.error.code).toBe(code);
			expect(refused.json.error.message).toContain(message);
		}
		expect(readDoc()).toEqual(revision);
		expect(existsSync(calls)).toBe(false);

		// word times: l1 "Keep 99% of it" from 0.2 s, l2 from 1.0 s
		const times = [
			["l1.w1", 200_000, 300_000],
			["l1.w2", 320_000, 600_000],
			["l1.w3", 620_000, 700_000],
			["l1.w4", 720_000, 800_000],
			["l2.w1", 1_000_000, 1_100_000],
			["l2.w2", 1_120_000, 1_400_000],
			["l2.w3", 1_420_000, 1_500_000],
			["l2.w4", 1_520_000, 1_700_000],
		].map(([word_id, start_us, end_us]) => ({ word_id, start_us, end_us }));
		expect(
			(
				await apply("Word times", [
					{ type: "script.set_word_times", params: { times } },
				])
			).code,
		).toBe(0);
		const outsideClip = await job({
			dir: "manim",
			at_us: 500_000,
			duration_us: 1_000_000,
			cues,
		});
		expect(outsideClip.json.error.code).toBe("bad_params");
		expect(outsideClip.json.error.message).toContain("outside the clip");

		const started = await job({
			dir: "manim",
			model: "fake-manimgl-model",
			track_id: "trk_screen",
			at_us: 100_000,
			duration_us: 1_900_000,
			cues: {
				hook: {
					rate: "l1.w2",
					result: { word_id: "l2.w2", edge: "start", offset_us: 30_000 },
				},
			},
			scenes: { hook: "l1.w1", end: { word_id: "l2.w4", edge: "end" } },
		});
		expect(started.code).toBe(0);
		let doc = readDoc();
		const [placed] = segmentsOf(doc, "trk_screen");
		expect(assetOf(doc, placed.asset_id).kind).toBe("placeholder");
		expect([placed.at_us, placed.duration_us]).toEqual([100_000, 1_900_000]);

		const done = await run([
			"job-status",
			started.json.job.id,
			"--wait",
			"--json",
		]);
		expect(done.json.job.status).toBe("done");
		expect(done.json.job.result).toMatchObject({
			segment_id: placed.id,
			track_id: "trk_screen",
			frames: 57,
			duration_us: 1_900_000,
			late: [],
		});
		doc = readDoc();
		const [seg] = segmentsOf(doc, "trk_screen");
		expect(seg.id).toBe(placed.id);
		const clip = assetOf(doc, seg.asset_id);
		expect(clip.kind).toBe("video");
		expect(clip.props).toMatchObject({
			duration_us: 1_900_000,
			width: 1080,
			height: 1920,
			has_alpha: false,
			has_audio: false,
		});
		expect(clip.source.path).toMatch(/^media\/manim\/run_[^/]+\/clip\.mp4$/);
		expect(clip.provenance.provider).toBe("fake-manimgl");
		// the clock: µs from the clip's first frame (at_us 100 ms), read off the word times
		expect(clip.provenance.params).toMatchObject({
			model: "fake-manimgl-model",
			manim_dir: "manim",
			scene: "Main",
			clock: {
				fps: 30,
				duration_us: 1_900_000,
				cues: { hook: { rate: 220_000, result: 1_050_000 } },
				scenes: [
					{ id: "hook", start_us: 100_000, end_us: 1_600_000 },
					{ id: "end", start_us: 1_600_000, end_us: 1_900_000 },
				],
			},
		});
		expect(clip.provenance.params.render_recipe).toMatch(/^[0-9a-f]{64}$/);
		expect(clip.provenance.job_id).toMatch(/^job_/);
		const bytes = readFileSync(join(project, clip.source.path));
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(
			clip.source.sha256,
		);
		// the runner saw the clock in seconds and the scene folder, nothing of the document
		const [seen] = readFileSync(calls, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(seen.cues).toEqual({ hook: { rate: 0.22, result: 1.05 } });
		expect(seen.files).toEqual([
			"build/cues.json",
			"build/timeline.json",
			"manim/numbers.json",
			"manim/scene.py",
		]);
		// one system entry placed the placeholder; the clip came in through writeBack, not a second entry
		const shown = await run(["show", "--json"]);
		const labels = (shown.json.project?.undo ?? shown.json.undo ?? []).map(
			(e: Node) => e.label,
		);
		expect(labels.at(-1)).toBe("Manim 도식 시작");
		expect(labels.filter((l: string) => l === "Manim 도식 시작")).toEqual([
			"Manim 도식 시작",
		]);

		expect((await run(["undo", "--json"])).code).toBe(0);
		expect(segmentsOf(readDoc(), "trk_screen")).toEqual([]);
	}, 60_000);
});
