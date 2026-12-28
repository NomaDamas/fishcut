// The reference.analyze worker with the rea-video model and its extras (#1220): a stand-in rea-video, the fake
// 곡 인식 provider (picked by the model's served_by) and the real WhatFontIs provider against a local fake
// server. The 폰트 식별 result the worker got must be the one it returns (it was once overwritten by a fixed
// manual_review block after the call), and the job record says which still went out.
import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	ModelCatalog,
	type ProviderSet,
} from "@fishcut/core/providers";
import { bundleLock } from "../src/analysis-bundle.ts";
import type { ApiError } from "../src/errors.ts";
import type { JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";
import {
	referenceAnalyzeJob,
	referenceMomentsJob,
	referenceReviewJob,
	referenceSurveyJob,
	referenceTilesJob,
} from "../src/reference-jobs.ts";
import {
	referenceAnalyzeWorker,
	referenceMomentsWorker,
	referenceReviewApplyWorker,
	referenceReviewPrepareWorker,
	referenceSurveyWorker,
	referenceTilesWorker,
} from "../src/reference-work.ts";
import type { WorkerJob } from "../src/worker.ts";

const FAKE_MUSIC = join(
	import.meta.dir,
	"../../../packages/core/providers/test/fake-music.ts",
);
const SET = [
	"FISHCUT_REA_VIDEO_BIN",
	"FAKE_REA_LOG",
	"REA_VIDEO_HOME",
	"FISHCUT_KEY_STORE",
	"WHATFONTIS_API_KEY",
	"FISHCUT_API_FAKE_ONLY",
	"FISHCUT_API_BASE_WHATFONTIS",
	"FISHCUT_PROVIDER_MODULES",
];
const dirs: string[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
	server?.stop(true);
	server = undefined;
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	for (const k of SET) delete process.env[k];
});

function setup(fontNames: readonly string[] = ["Demo Sans"]) {
	const d = mkdtempSync(join(tmpdir(), "rea-work-"));
	dirs.push(d);
	const bin = join(d, "rea-video");
	writeFileSync(
		bin,
		`#!/bin/sh
while [ "$1" != "-o" ]; do shift; done
shift; out=$1
mkdir -p "$out/shots"
printf 'frame' > "$out/shots/shot_002_first.jpg"
echo '{"tool":{"version":"9.9.9"},"summary":{"duration":3},"shots":[{"start":0,"text":{"items":[]}},{"start":1.5,"text":{"items":[{"text":"HI"}]},"assets":{"first_frame":"shots/shot_002_first.jpg"}}]}' > "$out/breakdown.json"
`,
	);
	chmodSync(bin, 0o755);
	const video = join(d, "ref.mp4");
	writeFileSync(video, "fixture");
	const forms: URLSearchParams[] = [];
	server = Bun.serve({
		port: 0,
		async fetch(req) {
			forms.push(new URLSearchParams(await req.text()));
			return Response.json(
				fontNames.map((title, i) => ({
					title,
					type: "Free",
					url: `https://example.test/f/${i}`,
				})),
			);
		},
	});
	Object.assign(process.env, {
		FISHCUT_REA_VIDEO_BIN: bin,
		REA_VIDEO_HOME: join(d, "rea-home"),
		FISHCUT_KEY_STORE: "memory",
		WHATFONTIS_API_KEY: "wfi-worker-test-key",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_WHATFONTIS: `http://127.0.0.1:${server.port}`,
		FISHCUT_PROVIDER_MODULES: FAKE_MUSIC,
	});
	const data = join(d, "data");
	mkdirSync(data);
	return { d, video, data, forms };
}

const ctx = (dataDir: string, notices: string[]) => ({
	dataDir,
	jobId: "job-test",
	signal: new AbortController().signal,
	progress: () => {},
	notice: (m: string) => notices.push(m),
});

describe("reference.analyze worker with rea-video", () => {
	// 7d612aeb4 (#1220): optional analysis workers use the service named by the selected catalog model, including the language's default music model.
	test("analysis preparation selects the optional models and services independently", () => {
		const s = setup();
		const sources = ["en", "ko"];
		const entry = (
			id: string,
			capability: string,
			served_by: string,
			default_for: string[] = [],
		) => ({
			id,
			label: id,
			capability,
			served_by,
			languages: sources,
			default_for,
			params: {},
		});
		const catalog = new ModelCatalog([
			entry("analysis", CAPABILITIES.referenceAnalysis, "rea-video"),
			...sources.map((lang) =>
				entry(
					`music-${lang}`,
					CAPABILITIES.musicRecognition,
					`recognizer-${lang}`,
					[lang],
				),
			),
			...["a", "b"].map((id) =>
				entry(`font-${id}`, CAPABILITIES.fontRecognition, `fonts-${id}`),
			),
		]);
		const set = {
			catalog,
			registry: { require: () => {}, get: () => undefined },
		} as unknown as ProviderSet;
		const project = {
			dir: s.d,
			doc: {
				...createDocument({ name: "fixture" }),
				assets: [
					{
						id: "ref",
						kind: "reference",
						props: { duration_us: 3_000_000 },
						source: { root: "project", path: "ref.mp4" },
					},
				],
			},
		} as unknown as Project;
		for (const language of sources) {
			for (const music of [false, true]) {
				for (const font of ["", "a", "b"]) {
					const { worker } = referenceAnalyzeJob(set).prepare(
						project,
						{
							reference_id: "ref",
							model: "analysis",
							language,
							music_recognition: music,
							...(font ? { font_model: `font-${font}` } : {}),
						},
						{ local: true },
					);
					expect([worker.music_model, worker.music_provider]).toEqual(
						music
							? [`music-${language}`, `recognizer-${language}`]
							: [undefined, undefined],
					);
					expect([worker.font_model, worker.font_provider]).toEqual(
						font ? [`font-${font}`, `fonts-${font}`] : [undefined, undefined],
					);
				}
			}
		}
	});

	// 7d612aeb4 (#1220): the worker must keep the chosen font provider's actual candidates even when the independent music provider cannot return matches.
	test.each([
		{ fontCount: 0, durationSeconds: 3, matches: [true] },
		{ fontCount: 1, durationSeconds: 24, matches: [true, false] },
		{ fontCount: 3, durationSeconds: 60, matches: [true, false, true] },
	])(
		"worker preserves $fontCount font candidates across independent music outcomes and cancellation",
		async ({ fontCount, durationSeconds, matches }) => {
			const names = Array.from({ length: fontCount }, (_, i) => `Font ${i}`);
			const s = setup(names);
			const params = {
				provider: "rea-video",
				model: "rea-video-analysis",
				language: "en",
				transcript: false,
				music_provider: "fake-music",
				music_model: "fake-music-model",
				font_provider: "whatfontis",
				font_model: "whatfontis-identify",
				allow_paid: true,
				duration_us: durationSeconds * 1_000_000,
			};
			for (const outcome of ["ok", "offline"]) {
				const video = join(s.d, `${outcome}.mp4`);
				writeFileSync(video, "synthetic video");
				const notices: string[] = [];
				const output = (await referenceAnalyzeWorker.run(
					{ ...params, video, artifact_dir: join(s.d, outcome) },
					ctx(s.data, notices),
				)) as {
					analysis: {
						font_candidates: {
							status: string;
							sent: { frame: string; service: string };
							candidates: { name: string }[];
						};
						music_recognition: {
							status: string;
							model?: string;
							matches?: { matched: boolean }[];
							reason?: string;
						};
					};
				};
				const f = output.analysis.font_candidates;
				expect(f.sent).toEqual({
					frame: "shots/shot_002_first.jpg",
					service: "whatfontis",
				});
				expect(notices.some((n) => n.includes(f.sent.frame))).toBe(true);
				expect(f.status).toBe(fontCount ? "complete" : "no_match");
				expect(f.candidates.map((c) => c.name)).toEqual(names);
				const music = output.analysis.music_recognition;
				if (outcome === "ok") {
					expect(music.status).toBe("complete");
					expect(music.model).toBe("fake-music-model");
					expect(music.matches?.map((m) => m.matched)).toEqual([...matches]);
				} else {
					expect(music.status).toBe("unavailable");
					expect(music.reason).toContain("network");
				}
			}
			const controller = new AbortController();
			const context = {
				...ctx(s.data, []),
				signal: controller.signal,
				notice: () => controller.abort(),
			};
			await expect(
				referenceAnalyzeWorker.run(
					{ ...params, video: s.video, artifact_dir: join(s.d, "cancelled") },
					context,
				),
			).rejects.toThrow();
			expect(controller.signal.aborted).toBe(true);
		},
	);

	// 7d612aeb4, 9ddae45f0 (#1220): a font request keeps its own paid decision across repeated analyses of the same local clip.
	test("each analysis requests font identification only for its own approved run", async () => {
		const s = setup();
		let calls = 0;
		for (const [i, approved] of [true, false, true, false].entries()) {
			const r = (await referenceAnalyzeWorker.run(
				{
					provider: "rea-video",
					model: "rea-video-analysis",
					video: s.video,
					duration_us: 3_000_000,
					language: "en",
					transcript: false,
					artifact_dir: join(s.d, `font-${i}`),
					font_provider: "whatfontis",
					font_model: "whatfontis-identify",
					allow_paid: approved,
				},
				ctx(s.data, []),
			)) as { analysis: { font_candidates: { status: string } } };
			if (approved) calls++;
			expect(s.forms).toHaveLength(calls);
			expect(r.analysis.font_candidates.status === "complete").toBe(approved);
		}
	});
	test("keeps the 폰트 식별 candidates, says which still was sent, and recognizes music with the picked model", async () => {
		const s = setup();
		const artifacts = join(
			s.d,
			"project",
			"analysis",
			"references",
			"r1",
			"rea-video",
		);
		const notices: string[] = [];
		const raw = (await referenceAnalyzeWorker.run(
			{
				provider: "rea-video",
				model: "rea-video-analysis",
				video: s.video,
				duration_us: 3_000_000,
				language: "en",
				transcript: false,
				artifact_dir: artifacts,
				music_provider: "fake-music",
				music_model: "fake-music-model",
				font_provider: "whatfontis",
				font_model: "whatfontis-identify",
				allow_paid: true,
			},
			ctx(s.data, notices),
		)) as { cuts_us: number[]; analysis: { [k: string]: Json } };
		expect(raw.cuts_us).toEqual([1_500_000]);
		expect(raw.analysis.font_candidates).toMatchObject({
			status: "complete",
			model: "whatfontis-identify",
			sent: { frame: "shots/shot_002_first.jpg", service: "whatfontis" },
			candidates: [{ name: "Demo Sans", license: "free" }],
		});
		expect(s.forms).toHaveLength(1);
		expect(s.forms[0]?.get("urlimagebase64")).toBe(
			Buffer.from("frame").toString("base64"),
		);
		expect(notices.join("\n")).toContain("shots/shot_002_first.jpg");
		expect(raw.analysis.music_recognition).toMatchObject({
			status: "complete",
			model: "fake-music-model",
		});
		// the 분석 묶음 is in the project and nothing in it carries the key
		const run = readFileSync(join(artifacts, "fishcut-run.json"), "utf8");
		expect(run).toContain("9.9.9");
		expect(JSON.stringify(raw)).not.toContain("wfi-worker-test-key");
	});

	test("without a paid confirmation the 폰트 식별 is a status, not a call", async () => {
		const s = setup();
		const raw = (await referenceAnalyzeWorker.run(
			{
				provider: "rea-video",
				model: "rea-video-analysis",
				video: s.video,
				duration_us: 3_000_000,
				language: "en",
				transcript: false,
				artifact_dir: join(s.d, "a"),
				font_provider: "whatfontis",
				font_model: "whatfontis-identify",
			},
			ctx(s.data, []),
		)) as { analysis: { [k: string]: Json } };
		expect(raw.analysis.font_candidates).toMatchObject({
			status: "unavailable",
		});
		expect(
			String((raw.analysis.font_candidates as { reason: string }).reason),
		).toContain("paid_call_not_allowed");
		expect(s.forms).toHaveLength(0);
	});
});

// #2539: analysis, moments and review each read the 분석 묶음's breakdown.json and write it back whole.
describe("one job at a time on a 분석 묶음", () => {
	const FAKE = join(
		import.meta.dir,
		"../../../packages/core/providers/test/fake-rea-video.sh",
	);
	test("a job that meets another one says so, and the next one runs", async () => {
		const s = setup();
		process.env.FISHCUT_REA_VIDEO_BIN = FAKE;
		const dir = join(s.d, "project", "rea-video");
		const survey = () =>
			referenceSurveyWorker.run(
				{ artifact_dir: dir, video: s.video, redo: false },
				ctx(s.data, []),
			);
		mkdirSync(dirname(dir), { recursive: true });
		writeFileSync(bundleLock(dir), `${process.pid}\n`);
		await expect(survey()).rejects.toThrow(/^analysis_busy: /);
		rmSync(bundleLock(dir));
		expect(await survey()).toMatchObject({ status: "waiting" });
		// The lock of a worker that was killed does not hold the next job up.
		writeFileSync(bundleLock(dir), "999999\n");
		expect(await survey()).toMatchObject({ status: "waiting" });
	});
});

describe("which file a step is about", () => {
	test("moments and tiles refuse a 분석 묶음 of another file; survey and tiles need none", () => {
		const s = setup();
		const project = {
			dir: s.d,
			doc: {
				...createDocument({ name: "fixture" }),
				assets: [
					{
						id: "ref",
						kind: "reference",
						props: { duration_us: 3_000_000 },
						source: { root: "project", path: "ref.mp4", sha256: "now" },
					},
				],
			},
		} as unknown as Project;
		const prepare = (job: JobType, params: { [key: string]: Json } = {}) => {
			try {
				return job.prepare(
					project,
					{ reference_id: "ref", ...params },
					{ local: true },
				).worker.artifact_dir;
			} catch (error) {
				return (error as ApiError).body.code;
			}
		};
		const range = { start_us: 0, end_us: 1_000_000 };
		const dir = join(s.d, "analysis", "references", "ref", "rea-video");
		expect(prepare(referenceSurveyJob)).toBe(dir);
		expect(prepare(referenceTilesJob, range)).toBe(dir);
		expect(prepare(referenceMomentsJob)).toBe("not_found");

		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "breakdown.json"), "{}");
		const analysed = (sha: string) =>
			writeFileSync(
				join(dir, "fishcut-run.json"),
				JSON.stringify({ source_sha256: sha }),
			);
		analysed("before");
		expect(prepare(referenceMomentsJob)).toBe("stale");
		expect(prepare(referenceTilesJob, range)).toBe("stale");
		expect(prepare(referenceSurveyJob)).toBe(dir);
		analysed("now");
		expect(prepare(referenceMomentsJob)).toBe(dir);
		expect(prepare(referenceMomentsJob, { vlm: true })).toBe("bad_params");
	});
});

describe("links in a project from someone else", () => {
	const FAKE = join(
		import.meta.dir,
		"../../../packages/core/providers/test/fake-rea-video.sh",
	);
	const LEVELS = ["analysis", "references", "ref", "rea-video"];
	const range = { start_us: 0, end_us: 1_000_000 };
	/** Every file under a folder with its text. */
	const tree = (dir: string) =>
		Object.fromEntries(
			readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((e) => e.isFile())
				.map((e) => join(e.parentPath, e.name))
				.sort()
				.map((f) => [f, readFileSync(f, "utf8")]),
		);
	/** What the steps need to run, so that only the link can be the reason of a refusal. */
	function bundle(dir: string) {
		mkdirSync(join(dir, "survey"), { recursive: true });
		mkdirSync(join(dir, "moments", "look"), { recursive: true });
		mkdirSync(join(dir, "zoom"));
		for (const [name, text] of [
			["breakdown.json", '{"source":{"path":"ref.mp4","sha256_head":"head"}}'],
			["fishcut-run.json", '{"source_sha256":"now"}'],
			["fishcut-survey.json", '{"source_sha256":"another"}'],
			["review_answers.json", '{"shots":[]}'],
			["review_tasks.json", '{"shots":[]}'],
			["survey/keep.json", "{}"],
			["moments/look/keep.json", "{}"],
			["zoom/keep.jpg", "picture"],
		] as const)
			writeFileSync(join(dir, name), text);
	}

	test("a link at any level of the folder is refused before a job starts, and its target stays as it was", () => {
		const s = setup();
		const project = {
			dir: s.d,
			doc: {
				...createDocument({ name: "fixture" }),
				assets: [
					{
						id: "ref",
						kind: "reference",
						props: { duration_us: 3_000_000 },
						source: { root: "project", path: "ref.mp4", sha256: "now" },
					},
				],
			},
		} as unknown as Project;
		const analyze = referenceAnalyzeJob({
			catalog: new ModelCatalog([
				{
					id: "analysis",
					label: "analysis",
					capability: CAPABILITIES.referenceAnalysis,
					served_by: "rea-video",
					languages: ["en"],
					default_for: [],
					params: {},
				},
			]),
			registry: { require: () => {}, get: () => undefined },
		} as unknown as ProviderSet);
		const jobs: [JobType, { [key: string]: Json }][] = [
			[analyze, { model: "analysis", language: "en" }],
			[referenceSurveyJob, {}],
			[referenceMomentsJob, {}],
			[referenceTilesJob, range],
			[referenceReviewJob("prepare"), {}],
			[referenceReviewJob("apply"), { reviewer: "agent" }],
		];
		const prepare = ([job, params]: (typeof jobs)[number]) =>
			job.prepare(project, { reference_id: "ref", ...params }, { local: true });
		const dir = join(s.d, ...LEVELS);
		bundle(dir);
		for (const job of jobs)
			expect(prepare(job).worker.artifact_dir, job[0].type).toBe(dir);

		const outside = join(s.d, "outside");
		for (const [i, name] of LEVELS.entries()) {
			const level = join(s.d, ...LEVELS.slice(0, i + 1));
			renameSync(level, outside);
			const before = tree(outside);
			for (const target of [outside, join(s.d, "nowhere")]) {
				symlinkSync(target, level);
				for (const job of jobs)
					expect(() => prepare(job), `${job[0].type} at ${name}`).toThrow(
						expect.objectContaining({
							status: 400,
							body: expect.objectContaining({ code: "bad_params" }),
						}),
					);
				rmSync(level);
			}
			expect(tree(outside)).toEqual(before);
			renameSync(outside, level);
		}
	});

	test("a link inside the folder stops every step before rea-video runs or a file changes", async () => {
		const s = setup();
		const log = join(s.d, "log.txt");
		writeFileSync(log, "");
		process.env.FISHCUT_REA_VIDEO_BIN = FAKE;
		process.env.FAKE_REA_LOG = log;
		const dir = join(s.d, "project", "rea-video");
		bundle(dir);
		const steps = [
			referenceSurveyWorker,
			referenceMomentsWorker,
			referenceTilesWorker,
			referenceReviewPrepareWorker,
			referenceReviewApplyWorker,
		];
		const run = (step: WorkerJob) =>
			step.run(
				{
					artifact_dir: dir,
					video: s.video,
					provider: "rea-video",
					model: "rea-video-analysis",
					duration_us: 3_000_000,
					language: "en",
					transcript: false,
					redo: true,
					request: { ...range, every_us: 500_000 },
					reviewer: "agent",
				},
				ctx(s.data, []),
			);
		const outside = join(s.d, "outside");
		for (const child of [
			"survey",
			"moments",
			"moments/look",
			"zoom",
			"fishcut-survey.json",
			"review_tasks.json",
			"review_answers.json",
			"breakdown.json",
		]) {
			renameSync(join(dir, child), outside);
			symlinkSync(outside, join(dir, child));
			const before = tree(s.d);
			for (const step of steps)
				await expect(run(step), `${step.type} with ${child}`).rejects.toThrow(
					`bad_params: the 분석 묶음 cannot be used: ${child} is a symbolic link; run reference.analyze again`,
				);
			expect(tree(s.d)).toEqual(before);
			rmSync(join(dir, child));
			renameSync(outside, join(dir, child));
		}
		expect(readFileSync(log, "utf8")).toBe("");
		// Without a link the same calls run.
		for (const step of steps) await run(step);
		expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(5);
	});

	test.each([
		["moments/look/find.task.json", '{"id":"../../../../outside/x"}'],
		["moments/look/find.task.json", '{"id":"<outside>/x"}'],
		["moments/look/find.task.json", '{"id":"*"}'],
		["survey/survey.json", '{"rounds":[["overview"],["../../../outside/x"]]}'],
		["survey/survey.json", '{"rounds":[["overview"]],"found":NaN}'],
		["survey/survey.j\u017fon", '{"rounds":[["../../../outside/x"]]}'],
	])(
		"%s with %s stops every step before rea-video runs, and an analysis makes the folder anew",
		async (path, hostile) => {
			const s = setup();
			const log = join(s.d, "log.txt");
			writeFileSync(log, "");
			process.env.FISHCUT_REA_VIDEO_BIN = FAKE;
			process.env.FAKE_REA_LOG = log;
			const dir = join(s.d, "project", "rea-video");
			bundle(dir);
			// The survey is of the reference's own file, so the analysis would carry it over.
			const sha256 = new Bun.CryptoHasher("sha256");
			sha256.update(readFileSync(s.video));
			writeFileSync(
				join(dir, "fishcut-survey.json"),
				JSON.stringify({ source_sha256: sha256.digest("hex") }),
			);
			const outside = join(s.d, "outside");
			mkdirSync(outside);
			for (const name of ["x.task.json", "x.answer.json", "x_reveal_1.50s.jpg"])
				writeFileSync(join(outside, name), "outside");
			writeFileSync(join(dir, path), hostile.replace("<outside>", outside));
			const run = (step: WorkerJob) =>
				step.run(
					{
						artifact_dir: dir,
						video: s.video,
						provider: "rea-video",
						model: "rea-video-analysis",
						duration_us: 3_000_000,
						language: "en",
						transcript: false,
						redo: false,
						request: { ...range, every_us: 500_000 },
						reviewer: "agent",
					},
					ctx(s.data, []),
				);
			const before = tree(s.d);
			for (const step of [
				referenceSurveyWorker,
				referenceMomentsWorker,
				referenceTilesWorker,
				referenceReviewPrepareWorker,
				referenceReviewApplyWorker,
			])
				await expect(run(step), step.type).rejects.toThrow(
					`bad_params: the 분석 묶음 cannot be used: ${path} `,
				);
			expect(tree(s.d)).toEqual(before);
			expect(readFileSync(log, "utf8")).toBe("");

			// What the message says to do works: nothing of the old folder is left but a survey that may be opened.
			await run(referenceAnalyzeWorker);
			expect(
				JSON.parse(readFileSync(join(dir, "fishcut-run.json"), "utf8")).survey,
			).toBe(path.startsWith("survey") ? "unusable" : "unfinished");
			expect(await run(referenceMomentsWorker)).toMatchObject({
				status: "waiting",
				open: [{ task: "find" }],
			});
			expect(tree(outside)).toEqual(
				Object.fromEntries(
					Object.entries(before).filter(([f]) => f.startsWith(`${outside}/`)),
				),
			);
		},
	);

	test("an analysis over a folder with links replaces it and leaves their targets alone", async () => {
		const s = setup();
		process.env.FISHCUT_REA_VIDEO_BIN = FAKE;
		const dir = join(s.d, "project", "rea-video");
		bundle(dir);
		const outside = join(s.d, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "keep.jpg"), "outside");
		for (const name of ["survey", "zoom"]) {
			rmSync(join(dir, name), { recursive: true });
			symlinkSync(outside, join(dir, name));
		}
		await referenceAnalyzeWorker.run(
			{
				artifact_dir: dir,
				video: s.video,
				provider: "rea-video",
				model: "rea-video-analysis",
				duration_us: 3_000_000,
				language: "en",
				transcript: false,
			},
			ctx(s.data, []),
		);
		expect(readdirSync(outside)).toEqual(["keep.jpg"]);
		expect(readFileSync(join(outside, "keep.jpg"), "utf8")).toBe("outside");
		expect(readdirSync(dir)).not.toContain("zoom");
		expect(
			JSON.parse(readFileSync(join(dir, "fishcut-run.json"), "utf8")).survey,
		).toBe("unusable");
	});

	test("the survey stamp is replaced, not written through: a second name of the old file keeps its text", async () => {
		const s = setup();
		process.env.FISHCUT_REA_VIDEO_BIN = FAKE;
		const dir = join(s.d, "project", "rea-video");
		mkdirSync(dir, { recursive: true });
		const outside = join(s.d, "outside.json");
		const kept = '{"source_sha256":"outside"}';
		writeFileSync(outside, kept);
		linkSync(outside, join(dir, "fishcut-survey.json"));
		await referenceSurveyWorker.run(
			{ artifact_dir: dir, video: s.video, redo: false },
			ctx(s.data, []),
		);
		expect(readFileSync(outside, "utf8")).toBe(kept);
		expect(readFileSync(join(dir, "fishcut-survey.json"), "utf8")).not.toBe(
			kept,
		);
		expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
	});
});
