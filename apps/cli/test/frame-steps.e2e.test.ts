// The 만들기 steps follow the frame (glossary 만들기 단계, #947 row 53) through the real daemon and CLI with fake speech
// and fake Manim providers: `templates steps` lists letterbox's six steps and manim-dark's steps without a title and
// with the Manim diagram after the narration; on a manim-dark project the title command is refused, and the steps the
// list names (script, narration, then manim.render of the frame's Manim folder onto its screen track) make the
// diagram clip, the same jobs the web 만들기 panel sends.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(120_000);

const FAKES = [
	join(REPO, "packages/core/providers/test/fake-speech.ts"),
	join(REPO, "packages/core/providers/test/fake-manim.ts"),
].join(":");
let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-frame-steps.");
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKES,
		FISHCUT_FAKE_MANIM_CALLS: join(root, "manim-calls.jsonl"),
	});
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;

describe("the 만들기 steps of a frame through the CLI", () => {
	// covers(command): frame-steps
	test("templates steps follows the frame; a manim-dark short takes script, narration and manim.render, no title", async () => {
		const steps = async (frame: string) => {
			const r = await cli(daemon.dataDir, [
				"templates",
				"steps",
				frame,
				"--json",
			]);
			expect(r.code).toBe(0);
			return r.json.steps as { id: string; label: string; sends: string[] }[];
		};
		expect((await steps("letterbox")).map((s) => s.id)).toEqual([
			"script",
			"title",
			"screen",
			"narration",
			"subtitles",
			"bgm",
		]);
		const manim = await steps("manim-dark");
		expect(manim.map((s) => s.id)).toEqual([
			"script",
			"narration",
			"manim",
			"subtitles",
			"bgm",
		]);
		expect(manim.find((s) => s.id === "manim")).toEqual({
			id: "manim",
			label: "Manim 도식",
			sends: ["manim.render"],
		});
		expect((await steps("canvas")).map((s) => s.id)).toContain("composition");
		const human = await cli(daemon.dataDir, [
			"templates",
			"steps",
			"manim-dark",
		]);
		expect(human.stdout).toContain("3. manim");
		const unknown = await cli(daemon.dataDir, [
			"templates",
			"steps",
			"nope",
			"--json",
		]);
		expect(unknown.code).not.toBe(0);
		expect(unknown.json.error.code).toBe("usage");

		const project = join(root, "diagram");
		const run = (args: string[]) =>
			cli(daemon.dataDir, ["--project", project, ...args]);
		const readDoc = (): Node =>
			JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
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
		expect(readDoc().frame).toBe("manim-dark");
		const script = await run([
			"apply",
			JSON.stringify({
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "기억의 99%는 사라진다" },
						{ id: "l2", text: "남는 것은 37%다" },
					],
				},
			}),
			"--json",
		]);
		expect(script.code).toBe(0);
		// the title step is not in manim-dark's list: its command is refused there
		const title = await run([
			"apply",
			JSON.stringify({
				type: "frame.set_title",
				params: { frame: "manim-dark", style: "diagram", lines: ["기억"] },
			}),
			"--json",
		]);
		expect(title.code).not.toBe(0);
		expect(JSON.stringify(title.json.error)).toContain("has no title lines");

		const synth = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				model: "fake-tts-model",
				voice: "x",
				track_id: "trk_narration",
			}),
			"--wait",
			"--json",
		]);
		expect(synth.json.job?.status).toBe("done");
		const align = await run([
			"speech",
			"align",
			"--params",
			JSON.stringify({
				segment_id: synth.json.job.result.segment_id,
				model: "fake-align-model",
			}),
			"--wait",
			"--json",
		]);
		expect(align.json.job?.status).toBe("done");

		mkdirSync(join(project, "manim"));
		writeFileSync(join(project, "manim", "scene.py"), "from kit import *\n");
		const drawn = await run([
			"job",
			"manim.render",
			"--params",
			JSON.stringify({
				dir: "manim",
				track_id: "trk_screen",
				model: "fake-manimgl-model",
			}),
			"--wait",
			"--json",
		]);
		expect(drawn.json.job?.status, drawn.stdout + drawn.stderr).toBe("done");
		const doc = readDoc();
		const screen = doc.tracks.find((t: Node) => t.id === "trk_screen");
		expect(screen.segments).toHaveLength(1);
		const clip = doc.assets.find(
			(m: Node) => m.id === screen.segments[0].asset_id,
		);
		expect(clip.kind).toBe("video");
		expect(clip.provenance.provider).toBe("fake-manimgl");
		expect(doc.tracks.some((t: Node) => t.id.startsWith("trk_title"))).toBe(
			false,
		);
	});
});
