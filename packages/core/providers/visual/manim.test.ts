// VisualManim: the shipped ManimGL provider and model, the clock checks and files, and the program side
// (manim-cli.ts) run through the provider against a fake runner (test/fake-manim-runner.ts: ffmpeg test frames in
// place of ManimGL). The Python boundary: what reaches the runner (the request and the project it reads) is the
// scene folder and a clock, never the video document. The real runner draws in Proof AC-9 (diagram--manim-dark).
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import { FAKE_MANIM_MODEL, fakeManimProvider } from "../test/fake-manim.ts";
import type { ManimClock } from "./manim.ts";
import { checkClock, clockFiles } from "./manim-cli.ts";
import { MANIM_PRERENDER, ManimGlProvider } from "./manimgl.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-manim."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	delete process.env.FISHCUT_FAKE_MANIM_CALLS;
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const CLOCK: ManimClock = {
	fps: 30,
	duration_us: 400_000,
	cues: { hook: { rate: 100_000, grow: 250_000 } },
	scenes: [{ id: "main", start_us: 0, end_us: 400_000 }],
};

function sceneFolder(body = "from kit import *\n"): string {
	const dir = join(temp(), "manim");
	mkdirSync(join(dir, "__pycache__"), { recursive: true });
	writeFileSync(join(dir, "scene.py"), body);
	writeFileSync(join(dir, "numbers.json"), '{"p": 0.99}\n');
	writeFileSync(join(dir, "__pycache__", "scene.pyc"), "x");
	return dir;
}

const model = FAKE_MANIM_MODEL as unknown as ModelEntry;

async function render(
	dir: string,
	clock: ManimClock = CLOCK,
	size: [number, number] = [64, 96],
) {
	const workDir = temp();
	const calls = join(workDir, "calls.jsonl");
	process.env.FISHCUT_FAKE_MANIM_CALLS = calls;
	const progress: number[] = [];
	const clip = await fakeManimProvider().renderManim(
		{
			model,
			dir,
			clock,
			w: size[0],
			h: size[1],
			out: join(workDir, "out", "clip.mp4"),
		},
		{ workDir, progress: (f) => progress.push(f) },
	);
	return { clip, workDir, calls, progress };
}

describe("ManimGL provider", () => {
	test("is shipped and is the default visual_manim model", () => {
		const { registry, catalog } = createDefaultProviders();
		const p = registry.require(
			"manimgl",
			CAPABILITIES.visualManim,
		) as ManimGlProvider;
		expect(p).toBeInstanceOf(ManimGlProvider);
		expect(p.runner).toEqual(["python3", MANIM_PRERENDER]);
		expect(existsSync(MANIM_PRERENDER)).toBe(true);
		expect(catalog.pick(CAPABILITIES.visualManim, "en")?.id).toBe("manimgl");
		expect(catalog.pick(CAPABILITIES.visualManim, "ko")?.served_by).toBe(
			"manimgl",
		);
	});

	test("clock checks and the clock files", () => {
		expect(() => checkClock(CLOCK)).not.toThrow();
		for (const [fps, duration_us] of [
			[25, 580000],
			[50, 290000],
			[100, 145000],
		] as const)
			expect(clockFiles({ ...CLOCK, fps, duration_us }).timeline.frames).toBe(
				15,
			);
		for (const [duration_us, frames] of [
			[149999, 4],
			[150000, 5],
			[150001, 5],
			[1, 1],
		] as const)
			expect(clockFiles({ ...CLOCK, duration_us }).timeline.frames).toBe(
				frames,
			);
		const bad: [Partial<ManimClock>, string][] = [
			[{ fps: 29.97 }, "fps"],
			[{ duration_us: 0 }, "duration_us"],
			[{ cues: { hook: { rate: 500_000 } } }, "cue hook.rate"],
			[{ cues: { "bad group": {} } }, "is not a name"],
			[{ scenes: [] }, "at least one scene"],
			[
				{ scenes: [{ id: "a", start_us: 300_000, end_us: 100_000 }] },
				"ends before",
			],
		];
		for (const [patch, message] of bad)
			expect(() => checkClock({ ...CLOCK, ...patch })).toThrow(message);
		expect(clockFiles(CLOCK)).toEqual({
			timeline: {
				fps: 30,
				duration: 0.4,
				frames: 12,
				scenes: [{ id: "main", start: 0, end: 0.4 }],
			},
			cues: { hook: { rate: 0.1, grow: 0.25 } },
		});
	});

	test("draws the scene folder on the clock into one clip", async () => {
		const dir = sceneFolder();
		const { clip, calls, progress } = await render(dir);
		expect(clip).toMatchObject({
			frames: 12,
			fps: 30,
			w: 64,
			h: 96,
			duration_us: 400_000,
			late: [],
		});
		expect(clip.recipe).toMatch(/^[0-9a-f]{64}$/);
		expect(clip.sha256).toBe(
			createHash("sha256").update(readFileSync(clip.file)).digest("hex"),
		);
		expect(progress.at(-1)).toBe(1);
		const [seen] = readFileSync(calls, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		// the runner gets the reference flags, the copied scene folder (no __pycache__) and the clock in seconds
		expect(seen.args).toContain("--video-dir");
		expect(seen.args.at(-1)).toBe("64x96");
		expect(seen.files).toEqual([
			"build/cues.json",
			"build/timeline.json",
			"manim/numbers.json",
			"manim/scene.py",
		]);
		expect(seen.cues).toEqual({ hook: { rate: 0.1, grow: 0.25 } });
		// the person's folder is untouched
		expect(readdirSync(dir).sort()).toEqual([
			"__pycache__",
			"numbers.json",
			"scene.py",
		]);
	});

	test("the recipe follows the scene, the clock and the size", async () => {
		const dir = sceneFolder();
		const a = (await render(dir)).clip.recipe;
		expect((await render(dir)).clip.recipe).toBe(a);
		expect(
			(
				await render(dir, {
					...CLOCK,
					cues: { hook: { rate: 120_000, grow: 250_000 } },
				})
			).clip.recipe,
		).not.toBe(a);
		expect((await render(dir, CLOCK, [32, 48])).clip.recipe).not.toBe(a);
		expect((await render(sceneFolder("# other\n"))).clip.recipe).not.toBe(a);
	});

	test("late cues come back in the result", async () => {
		const { clip } = await render(sceneFolder("# LATE\n"));
		expect(clip.late).toEqual([
			"WARN: cue at 0.10s starts 2 frame(s) late; shorten the play before it",
		]);
	});

	test("python boundary: the runner reads a scene folder and a clock, never the document", async () => {
		const { workDir } = await render(sceneFolder());
		const forbidden =
			/document\.json|video-document|fishcut\.video|"tracks"|"assets"|"segments"|"anchors"|"script"/;
		const files = [
			join(workDir, "manim.request.json"),
			join(workDir, "project", "build", "timeline.json"),
			join(workDir, "project", "build", "cues.json"),
		];
		for (const f of files)
			expect(readFileSync(f, "utf8")).not.toMatch(forbidden);
		expect(
			Object.keys(
				JSON.parse(readFileSync(join(workDir, "manim.request.json"), "utf8")),
			).sort(),
		).toEqual(["clock", "dir", "h", "out", "params", "runner", "w"]);
	});

	test("refuses before the runner runs", async () => {
		const noScene = join(temp(), "empty");
		mkdirSync(noScene);
		const leaky = sceneFolder();
		const outside = join(temp(), "secret.json");
		writeFileSync(outside, "{}");
		symlinkSync(outside, join(leaky, "secret.json"));
		const cases: [string, ManimClock, [number, number], string][] = [
			[noScene, CLOCK, [64, 96], "has no scene.py"],
			[leaky, CLOCK, [64, 96], "outside the Manim folder"],
			[sceneFolder(), { ...CLOCK, fps: 0 }, [64, 96], "fps"],
			[sceneFolder(), CLOCK, [63, 96], "even whole number"],
		];
		for (const [dir, clock, size, message] of cases) {
			const workDir = temp();
			const calls = join(workDir, "calls.jsonl");
			process.env.FISHCUT_FAKE_MANIM_CALLS = calls;
			const error = await fakeManimProvider()
				.renderManim(
					{
						model,
						dir,
						clock,
						w: size[0],
						h: size[1],
						out: join(workDir, "clip.mp4"),
					},
					{ workDir },
				)
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(ProviderError);
			expect((error as ProviderError).code).toBe("provider_failed");
			expect((error as ProviderError).message).toContain(message);
			expect(existsSync(calls)).toBe(false);
		}
	});
});
