// The rea-video steps that stop for an answer (survey, moments) and the close-up (tiles), with the stand-in program
// packages/core/providers/test/fake-rea-video.sh.
import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderError } from "../provider.ts";
import { ReaVideoProvider, SURVEY_STAMP, tilesArgs } from "./rea-video.ts";

const FAKE = join(import.meta.dir, "../test/fake-rea-video.sh");
const ENV = [
	"FISHCUT_REA_VIDEO_BIN",
	"FAKE_REA_LOG",
	"REA_VIDEO_HOME",
	"REA_VLM_API_KEY",
];
const START = new Map(ENV.map((k) => [k, process.env[k]]));
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	for (const [k, v] of START)
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
});

function setup() {
	const d = mkdtempSync(join(tmpdir(), "rea-steps-"));
	dirs.push(d);
	const video = join(d, "ref.mp4");
	writeFileSync(video, "fixture");
	const home = join(d, "person-home");
	mkdirSync(home);
	const log = join(d, "log.txt");
	writeFileSync(log, "");
	Object.assign(process.env, {
		FISHCUT_REA_VIDEO_BIN: FAKE,
		FAKE_REA_LOG: log,
		REA_VIDEO_HOME: home,
	});
	let runs = 0;
	/** A fresh work folder per run, as the worker gives. */
	const ctx = () => {
		const workDir = join(d, `work-${runs++}`);
		mkdirSync(workDir);
		return { workDir };
	};
	const bundle = join(d, "bundle");
	const analyze = () =>
		new ReaVideoProvider().analyze(
			{
				model: {} as never,
				video,
				duration_us: 3_000_000,
				language: "en",
				transcript: false,
				artifact_dir: bundle,
			},
			ctx(),
		);
	const answer = (path: string, value: object) =>
		writeFileSync(
			join(bundle, path),
			JSON.stringify({ filled: true, ...value }),
		);
	const json = (path: string) =>
		JSON.parse(readFileSync(join(bundle, path), "utf8"));
	return {
		d,
		video,
		home,
		ctx,
		bundle,
		analyze,
		answer,
		json,
		log: () => readFileSync(log, "utf8"),
	};
}

describe("rea-video survey", () => {
	test("stops at its question, goes on after the answer, and the next analysis cuts by it", async () => {
		const s = setup();
		const p = new ReaVideoProvider();
		expect(await p.survey(s.bundle, s.video, {}, s.ctx())).toEqual({
			status: "waiting",
			stage: "cuts",
			open: [{ task: "overview", images: ["survey/overview.jpg"] }],
		});
		// An unfinished survey is kept over an analysis, and the analysis says it was not used.
		await s.analyze();
		expect(s.json("fishcut-run.json").survey).toBe("unfinished");
		expect((await p.survey(s.bundle, s.video, {}, s.ctx())).status).toBe(
			"waiting",
		);

		s.answer("survey/overview.answer.json", { gaps: { g01: "cut .9" } });
		expect(await p.survey(s.bundle, s.video, {}, s.ctx())).toEqual({
			status: "done",
			open: [],
			shots: 3,
			cuts: 2,
			keyframes: 5,
		});
		await s.analyze();
		expect(s.json("fishcut-run.json").survey).toBe("used");
		expect(s.json("breakdown.json").survey).toBeDefined();
		// Still there for the analysis after that one.
		await s.analyze();
		expect(s.json("fishcut-run.json").survey).toBe("used");
		expect(s.log()).not.toContain(" --vlm");
	});

	test("a survey of another file starts over and is not carried into the analysis", async () => {
		const s = setup();
		const p = new ReaVideoProvider();
		await p.survey(s.bundle, s.video, {}, s.ctx());
		s.answer("survey/overview.answer.json", { gaps: {} });
		await p.survey(s.bundle, s.video, {}, s.ctx());

		writeFileSync(s.video, "the file behind the reference changed");
		await s.analyze();
		expect(s.json("fishcut-run.json").survey).toBe("of_another_file");
		expect(existsSync(join(s.bundle, "survey"))).toBe(false);
		expect((await p.survey(s.bundle, s.video, {}, s.ctx())).status).toBe(
			"waiting",
		);
		expect(s.json(SURVEY_STAMP).source_sha256).toMatch(/^[0-9a-f]{64}$/);
	});

	test("redo asks again", async () => {
		const s = setup();
		const p = new ReaVideoProvider();
		await p.survey(s.bundle, s.video, {}, s.ctx());
		s.answer("survey/overview.answer.json", { gaps: {} });
		expect((await p.survey(s.bundle, s.video, {}, s.ctx())).status).toBe(
			"done",
		);
		expect(
			(await p.survey(s.bundle, s.video, { redo: true }, s.ctx())).status,
		).toBe("waiting");
	});
});

describe("rea-video moments", () => {
	test("asks find, pin and explain in turn and ends with the moments; the person's rea-video home stays as it was", async () => {
		const s = setup();
		await s.analyze();
		writeFileSync(join(s.home, "prefs.json"), '{"vlm":"on"}');
		const p = new ReaVideoProvider();
		process.env.REA_VLM_API_KEY = "vlm-secret-for-test";
		const answers: [string, object][] = [
			["find", { moments: ["1.0-2.0 reveal .9 it changes"] }],
			["pin_r1", { M1: { keep: "yes .9", reveal: "02" } }],
			["explain", { M1: { steps: ["*1.5 it changes"] } }],
		];
		for (const [task, value] of answers) {
			expect(await p.moments(s.bundle, s.video, {}, s.ctx())).toEqual({
				status: "waiting",
				stage: task,
				open: [{ task, images: [`moments/look/${task}.jpg`] }],
			});
			s.answer(`moments/look/${task}.answer.json`, value);
		}
		// This time rea-video ends in a sentence, not JSON.
		expect(await p.moments(s.bundle, s.video, {}, s.ctx())).toEqual({
			status: "done",
			open: [],
			moments: [
				{
					id: "M1",
					kind: "reveal",
					at_us: 1_500_000,
					what: "the colour changes",
				},
			],
		});
		expect(s.log()).toContain("--no-vlm");
		expect(s.log()).not.toContain(" --vlm");
		// Where the video is went into a home of the run, never into the person's.
		expect(existsSync(join(s.home, "sources.json"))).toBe(false);
		expect(
			(await p.moments(s.bundle, s.video, { redo: true }, s.ctx())).stage,
		).toBe("find");
	});

	test("nothing worth a moment is an empty list", async () => {
		const s = setup();
		await s.analyze();
		const p = new ReaVideoProvider();
		await p.moments(s.bundle, s.video, {}, s.ctx());
		writeFileSync(
			join(s.bundle, "moments/look/find.answer.json"),
			'{"filled": true, "moments": []}',
		);
		expect(await p.moments(s.bundle, s.video, {}, s.ctx())).toEqual({
			status: "done",
			open: [],
			moments: [],
		});
	});
});

describe("a 분석 묶음 from someone else", () => {
	test("a question file's pictures outside the folder are not passed on", async () => {
		const s = setup();
		await s.analyze();
		const look = join(s.bundle, "moments", "look");
		mkdirSync(look, { recursive: true });
		const secret = join(s.d, "secret.jpg");
		writeFileSync(secret, "secret");
		writeFileSync(
			join(look, "find.task.json"),
			JSON.stringify({
				id: "find",
				images: [secret, "../secret.jpg", 7, "moments/look/find.jpg"],
			}),
		);
		writeFileSync(join(look, "find.answer.json"), '{"filled":false}');
		const asked = await new ReaVideoProvider().moments(
			s.bundle,
			s.video,
			{},
			s.ctx(),
		);
		expect(asked.open).toEqual([
			{ task: "find", images: ["moments/look/find.jpg"] },
		]);
	});

	test("no step opens a video or a picture that breakdown.json names outside the folder", async () => {
		const s = setup();
		await s.analyze();
		const other = join(s.d, "private.mp4");
		writeFileSync(other, "private");
		const p = new ReaVideoProvider();
		const steps = [
			() => p.moments(s.bundle, s.video, {}, s.ctx()),
			() => p.prepareReview(s.bundle, s.video, s.ctx()),
			() => p.applyReview(s.bundle, s.video, "agent", s.ctx()),
		];
		const file = join(s.bundle, "breakdown.json");
		const made = s.json("breakdown.json");
		const naming = (source: object) =>
			JSON.stringify({ ...made, source: { ...made.source, ...source } });
		writeFileSync(join(s.d, "log.txt"), "");
		for (const text of [
			naming({ path: other }),
			naming({ path: "../private.mp4" }),
			naming({ path: ["ref.mp4"] }),
			// rea-video would look for the bare name in the person's own list and beside the folder
			naming({ sha256_head: undefined }),
			// Python's JSON takes NaN and JavaScript's does not: what cannot be read here is not trusted
			naming({ path: other }).replace("{", '{"x":NaN,'),
		])
			for (const step of steps) {
				writeFileSync(file, text);
				const refused = await step().catch((e) => e);
				expect((refused as ProviderError).code, text).toBe("bad_request");
				expect(readFileSync(file, "utf8")).toBe(text);
			}
		expect(readFileSync(join(s.d, "log.txt"), "utf8")).toBe("");

		for (const [i, shot] of [
			{ assets: { first_frame: other } },
			// rea-video reads a picture whatever its name ends with
			{ assets: { last_frame: "../private.mp4" } },
			{ layers: [{ files: ["shots/../../private.mp4"] }] },
		].entries()) {
			const text = JSON.stringify({ ...made, shots: [shot] });
			for (const step of steps) {
				writeFileSync(file, text);
				const refused = await step().catch((e) => e);
				expect((refused as ProviderError).code, `${i}`).toBe("bad_request");
				expect(readFileSync(file, "utf8")).toBe(text);
			}
		}
		expect(readFileSync(join(s.d, "log.txt"), "utf8")).toBe("");

		// Words on screen can look like a path, and what a folder names in itself is fine.
		writeFileSync(
			file,
			JSON.stringify({
				...made,
				shots: [
					{
						text: { items: [{ text: other }] },
						layers: [{ texts: ["/bin/sh", "../private.mp4"] }],
						assets: { first_frame: "shots/shot_001_first.jpg" },
						"own / drama clip": "and/or",
					},
				],
			}),
		);
		expect(await steps[1]?.()).toMatchObject({ shots: [{}, {}, {}] });

		for (const path of ["ref.mp4", s.video, "/moved/away/ref.mp4"]) {
			writeFileSync(file, naming({ path }));
			expect(await steps[1]?.()).toMatchObject({ shots: [{}, {}, {}] });
		}
	});
});

describe("rea-video close-up", () => {
	test("puts the rows in the folder's zoom/ and answers paths inside the folder", async () => {
		const s = setup();
		await s.analyze();
		const p = new ReaVideoProvider();
		const made = await p.closeUp(
			s.bundle,
			s.video,
			{ start_us: 1_000_000, end_us: 1_400_000, every_us: 50_000 },
			s.ctx(),
		);
		expect(made.images).toEqual([
			"zoom/t1000-1400-50_1.jpg",
			"zoom/t1000-1400-50_2.jpg",
		]);
		for (const image of made.images)
			expect(readFileSync(join(s.bundle, image)).subarray(0, 2)).toEqual(
				Buffer.from([0xff, 0xd8]),
			);
		const err = await p
			.closeUp(
				s.bundle,
				s.video,
				{ start_us: 0, end_us: 2_500_000, every_us: 100_000 },
				s.ctx(),
			)
			.catch((e: unknown) => e);
		expect((err as ProviderError).code).toBe("bad_request");
	});

	test("arguments: a row of six, four when enlarged, one large frame when it is one", () => {
		const cells = (r: Parameters<typeof tilesArgs>[2]) => {
			const args = tilesArgs("/v.mp4", "/o.jpg", r);
			const at = (name: string) => args[args.indexOf(name) + 1];
			return [at("--cols"), at("--cell"), at("--max")];
		};
		const range = { start_us: 0, end_us: 1_200_000, every_us: 100_000 };
		expect(cells(range)).toEqual(["6", "320", "12"]);
		expect(cells({ ...range, focus: [0.1, 0.2, 0.5, 0.6] })).toEqual([
			"4",
			"480",
			"12",
		]);
		expect(cells({ ...range, end_us: 100_000 })).toEqual(["1", "960", "1"]);
		expect(
			tilesArgs("/v.mp4", "/o.jpg", {
				...range,
				focus: [0.1, 0.2, 0.5, 0.6],
				grid: true,
			}),
		).toContain("0.1,0.2,0.5,0.6");
	});
});
