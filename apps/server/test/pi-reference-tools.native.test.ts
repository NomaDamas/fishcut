// The chat agent's way through a full reference analysis (#2539): the real daemon, job workers and CLI with a stand-in
// rea-video (packages/core/providers/test/fake-rea-video.sh) and a stand-in downloader. No model is called: the test
// plays the agent and calls its tools, or gives pi-ai's stand-in model the answers of one turn and counts its requests.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
	InMemoryCredentialStore,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	type ExtensionToolContext,
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { REFERENCE_KIND } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { bundleLock, bundleToReplace } from "../src/analysis-bundle.ts";
import { Daemon } from "../src/daemon.ts";
import { cutPictureResponse, cutsInResult } from "../src/looked-cuts.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import { PICTURE_NOTE } from "../src/pi-pictures.ts";
import { productionCliLimits } from "../src/pi-production-cli.ts";
import { fishcutPiTools } from "../src/pi-tools.ts";
import type { Project } from "../src/project.ts";

const FIXTURES = join(import.meta.dir, "../../../packages/core/providers/test");
const FRAME = join(FIXTURES, "frame.jpg");
const root = realpathSync(mkdtempSync("/tmp/fc-pi-ref-"));
const log = join(root, "rea.log");
const hold = join(root, "hold");
const ENV = {
	FISHCUT_REA_VIDEO_BIN: join(FIXTURES, "fake-rea-video.sh"),
	FAKE_REA_LOG: log,
	FAKE_REA_HOLD: hold,
	REA_VIDEO_HOME: join(root, "rea-home"),
	FISHCUT_PROVIDER_MODULES: join(FIXTURES, "fake-download.ts"),
	FISHCUT_FAKE_DOWNLOAD_FILE: join(root, "video.mp4"),
};
const before = Object.keys(ENV).map((k) => [k, process.env[k]] as const);
let daemon: Daemon;
let project: Project;
let tools: ToolDefinition[];
let ref: string;
let others: string[];

const model = (input: string[], api = "openai-completions") =>
	({
		model: { provider: "test", id: "eyes", api, input },
	}) as unknown as ExtensionToolContext;
const eyes = model(["text", "image"]);

async function use(name: string, params: object, context = eyes) {
	const tool = tools.find((t) => t.name === name);
	if (!tool) throw new Error(`no tool ${name}`);
	return await tool.execute("call", params, undefined, undefined, context);
}
const answerOf = async (name: string, params: object, context = eyes) =>
	(await use(name, params, context)).details as Record<string, unknown>;
const cli = (...argv: string[]) => answerOf("fishcut_cli", { argv });
/** Runs one reference step and gives the job's result as the agent sees it. */
async function step(...argv: string[]) {
	const got = await cli("reference", ...argv, "--wait");
	expect(got, JSON.stringify(got)).toMatchObject({
		ok: true,
		job: { status: "done" },
	});
	return (got.job as { result: Record<string, unknown> }).result;
}
const bundle = () => bundleToReplace(project.dir, ref);
const cut = (id: string, label = "code_render") => ({
	id,
	label_probs: { [label]: 1 },
});
const EXPLAINED = {
	M1: {
		steps: ["*1.5 it changes"],
		what: "it changes",
		before: "nothing",
		sure: "seen",
	},
};
const kept = (path: string) =>
	JSON.parse(readFileSync(join(bundle(), path), "utf8"));

beforeAll(async () => {
	Object.assign(process.env, ENV);
	const made = Bun.spawnSync([
		FFMPEG,
		..."-nostdin -v error -y -f lavfi -i testsrc2=s=180x320:r=30:d=3".split(
			" ",
		),
		"-pix_fmt",
		"yuv420p",
		ENV.FISHCUT_FAKE_DOWNLOAD_FILE,
	]);
	expect(made.exitCode, made.stderr.toString()).toBe(0);
	daemon = Daemon.launch({
		dataDir: join(root, "workspace"),
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	project = daemon.projects.open(join(root, "project"), {
		create: true,
		name: "Reference",
	}).project;
	tools = fishcutPiTools(project, () => true, daemon.socketPath);
});
afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	for (const [k, v] of before)
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
});

test("reference download takes the public video pages of three sites and nothing else", async () => {
	const login = "user:pw";
	for (const link of [
		"https://www.instagram.com/p/abc/",
		"https://vm.tiktok.com/example123/",
		"https://example.com/video.mp4",
		`https://${login}@www.instagram.com/reel/abc/`,
		"file:///etc/passwd",
	])
		expect(await cli("reference", "download", link), link).toMatchObject({
			ok: false,
			code: "reference_link",
		});
	const links = {
		"https://www.tiktok.com/@example.one/video/7123456789012345678?is_from_webapp=1":
			"https://www.tiktok.com/@example.one/video/7123456789012345678",
		"https://youtube.com/shorts/abcdefghijk":
			"https://www.youtube.com/shorts/abcdefghijk",
		"https://www.instagram.com/reel/DAbc_123/?igsh=tracking":
			"https://www.instagram.com/reel/DAbc_123/",
	};
	const made: string[] = [];
	for (const [link, plain] of Object.entries(links)) {
		const result = await step("download", link);
		const asset = project.doc.assets.find((a) => a.id === result.reference_id);
		expect(asset?.kind).toBe(REFERENCE_KIND);
		expect(asset?.props.source_url).toBe(plain);
		made.push(String(result.reference_id));
	}
	[ref = "", ...others] = made;
}, 60_000);

test("a full analysis: every question comes with its pictures, every answer goes on by itself", async () => {
	const ask = (name: string, params: object = {}) =>
		answerOf(name, { reference_id: ref, ...params });
	/** A question as the model gets it: the names in `pictures` and that many image parts. */
	async function shown(name: string, params: object) {
		const got = await use(name, { reference_id: ref, ...params });
		const result = got.details as Record<string, unknown>;
		const images = got.content.filter((p) => p.type === "image");
		expect(images, JSON.stringify(result)).toHaveLength(
			(result.pictures as string[]).length,
		);
		expect(JSON.stringify(result)).not.toContain('"data"');
		// The question itself says to run rea-video and to write the answer file; a conversation can have a shell.
		if (result.content)
			expect(result.note).toContain("Do neither, even if you have a shell");
		return result;
	}

	expect(
		await ask("reference_answer", { step: "survey", answer: {} }),
	).toMatchObject({ ok: false, code: "no_question" });
	// The step starts with its question; fishcut_cli would give the same call as `next`.
	const question = await shown("reference_questions", { step: "survey" });
	expect(question).toMatchObject({
		ok: true,
		task: "overview",
		pages: 1,
		open: ["overview"],
		pictures: ["survey/overview.jpg"],
	});
	expect(await step("survey", ref)).toMatchObject({
		status: "waiting",
		open: [{ task: "overview", images: ["survey/overview.jpg"] }],
		next: { tool: "reference_questions", reference_id: ref, step: "survey" },
	});
	expect(
		await ask("reference_answer", {
			step: "survey",
			answer: { gaps: { g00: "cut" } },
		}),
	).toMatchObject({
		ok: false,
		code: "answer_rejected",
		not_saved: [expect.stringContaining("answer.gaps.g01: is missing")],
	});
	expect(kept("survey/overview.answer.json").filled).toBe(false);
	const surveyed = await ask("reference_answer", {
		step: "survey",
		answer: { gaps: { g01: "cut .9" } },
	});
	expect(kept("survey/overview.answer.json")).toEqual({
		gaps: { g01: "cut .9" },
		filled: true,
		by: "agent",
	});
	const full = { model: "rea-video-analysis", full_analysis: true };
	const analyze = [
		"reference",
		"analyze",
		ref,
		"--params",
		JSON.stringify(full),
		"--wait",
	];
	expect(surveyed).toMatchObject({
		ok: true,
		saved: "overview",
		status: "done",
		cuts: 2,
		next: { tool: "fishcut_cli", argv: analyze },
	});

	// No key of the chat turns the paid model on, even in an analysis that was asked to be full.
	expect(
		await cli(
			"reference",
			"analyze",
			ref,
			"--params",
			JSON.stringify({ ...full, confirm_paid: true }),
		),
	).toMatchObject({ ok: false });
	expect(await cli(...analyze)).toMatchObject({
		ok: true,
		job: {
			status: "done",
			result: {
				cuts: 2,
				lines: 2,
				survey: expect.stringMatching(/^used/),
				next: {
					tool: "reference_questions",
					reference_id: ref,
					step: "moments",
				},
			},
		},
	});
	expect(kept("fishcut-run.json")).toMatchObject({
		survey: "used",
		options: { vlm: false, asr: true },
	});

	const moments = [
		["find", { moments: ["1.0-2.0 reveal .9 it changes"] }],
		["pin_r1", { M1: { keep: "yes .9", reveal: "02" } }],
		["explain", EXPLAINED],
	] as const;
	let asked = await shown("reference_questions", { step: "moments" });
	for (const [i, [task, answer]] of moments.entries()) {
		expect(asked).toMatchObject({ ok: true, task });
		const given = { step: "moments", answer };
		if (i < moments.length - 1) asked = await shown("reference_answer", given);
		else
			expect(await ask("reference_answer", given)).toMatchObject({
				ok: true,
				saved: "explain",
				status: "done",
				moments: [{ id: "M1", kind: "reveal", at_us: 1_500_000 }],
				next: { tool: "reference_questions", step: "review" },
			});
	}
	// What was built on stays as it was.
	expect(
		await ask("reference_answer", {
			step: "moments",
			task: "find",
			answer: { moments: [] },
		}),
	).toMatchObject({ ok: false, code: "question_closed" });

	const review = await shown("reference_questions", { step: "review" });
	expect(review).toMatchObject({
		left: ["shot_001", "shot_002", "shot_003"],
		pictures: [
			"storyboard.jpg",
			"shots/shot_001.jpg",
			"shots/shot_002.jpg",
			"shots/shot_003.jpg",
			"packaging/st_001.jpg",
		],
	});
	expect(review.more_pictures).toBeUndefined();
	expect(review.cuts).toBeUndefined();
	// the conversation shows the person these cuts, each by the first frame rea-video left (#2542)
	const looked = cutsInResult("reference_questions", review);
	expect(looked.map(({ cut }) => cut)).toEqual([1, 2, 3]);
	for (const { reference_id, cut } of looked)
		expect(
			cutPictureResponse(project, reference_id, `${cut}`).headers.get(
				"content-type",
			),
		).toBe("image/jpeg");
	expect(String(review.content)).not.toContain("/srv/videos/");
	expect(String(review.content)).toContain("at most 200 characters");
	expect(
		await ask("reference_answer", {
			step: "review",
			answer: { shots: [cut("shot_001"), cut("shot_002", "screen_capture")] },
		}),
	).toMatchObject({ ok: true, saved: "review", left: ["shot_003"] });
	// The part that breaks a rule is named, the others stay saved, and an unfinished answer is not merged.
	expect(
		await ask("reference_answer", {
			step: "review",
			answer: {
				shots: [cut("shot_003")],
				story: { summary: "x".repeat(201), hook: "a test" },
			},
			finish: true,
		}),
	).toMatchObject({
		ok: true,
		left: [],
		not_saved: [
			"answer.story.summary: has 201 characters; at most 200 are kept",
		],
		note: expect.stringContaining("not applied yet"),
	});
	expect(kept("review_answers.json")).toMatchObject({
		by: "agent",
		shots: [
			cut("shot_001"),
			cut("shot_002", "screen_capture"),
			cut("shot_003"),
		],
		story: { summary: "", hook: "a test" },
	});
	expect(kept("breakdown.json").summary.reviewed_by).toBeUndefined();

	const close = await step(
		"tiles",
		ref,
		"--params",
		'{"start_us":0,"end_us":600000,"focus":[0.1,0.1,0.5,0.5]}',
	);
	expect(await shown("reference_look", { images: close.images })).toMatchObject(
		{ ok: true },
	);

	const labels = [
		// the answer said screen_capture: what the record says comes first and is marked
		{
			id: "shot_002",
			label: "code_render",
			confidence: 0.79,
			differs: true,
			answered: "screen_capture",
		},
		{ id: "shot_001", label: "code_render", confidence: 0.96 },
		{ id: "shot_003", label: "code_render", confidence: 0.63 },
	];
	expect(
		await ask("reference_answer", {
			step: "review",
			answer: { story: { summary: "a test" } },
			finish: true,
		}),
	).toMatchObject({ ok: true, status: "complete", reviewer: "eyes", labels });
	expect(kept("breakdown.json").summary.reviewed_by).toBe("eyes");
	expect(
		await step("review-apply", ref, "--params", '{"reviewer":"test-model"}'),
	).toMatchObject({ reviewer: "test-model", status: "complete", labels });
	expect(readFileSync(log, "utf8")).not.toContain(" --vlm");
}, 120_000);

test("the whole analysis takes a model 13 requests, each following what the last answer said", async () => {
	const [id = ""] = others;
	process.env.FAKE_REA_LIVE = "1";
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const fake = fauxProvider({
		provider: "fishcut-requests",
		models: [{ id: "eyes", input: ["text", "image"] }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });

	const answers: Record<string, object> = {
		overview: { gaps: { g01: "cut .9" } },
		kf_01: { look: "screen_capture .8" },
		find: { moments: ["1.0-2.0 reveal .9 it changes"] },
		pin_r1: { M1: { keep: "yes .9", reveal: "02" } },
		pin_r2: { M1: { reveal: "after" } },
		explain: EXPLAINED,
	};
	// The mistakes of the first run with a real model, which cost it four refusals.
	const review = {
		shots: ["shot_001", "shot_002", "shot_003"].map((shot) => ({
			...cut(shot),
			embedded_assets: [{ kind: "screenshot", what: "an editor" }],
		})),
		story: { summary: "x".repeat(230) },
		aspects: { camera: "handheld" },
	};
	const repaired = {
		shots: review.shots.map((shot) => ({
			id: shot.id,
			embedded_assets: [{ kind: "screenshot", description: "an editor" }],
		})),
		story: { summary: "a test" },
		aspects: { camera: { setups: "handheld" } },
	};
	const requests: string[] = [];
	/** The agent: it does what the last tool result says, and knows no command by itself. */
	const agent = (context: TranscriptContext) => {
		const call = (name: string, params: object) => {
			requests.push(name);
			return fauxAssistantMessage(fauxToolCall(name, { ...params }), {
				stopReason: "toolUse",
			});
		};
		const last = context.messages.at(-1);
		if (last?.role !== "toolResult") {
			// Pi's own tools (read, bash) are on only in some conversations; the analysis must not need them.
			const names = getCurrentTools(context.messages).map((t) => t.name);
			expect(names).toContain("reference_look");
			expect(names).not.toContain("read");
			return call("reference_questions", { reference_id: id, step: "survey" });
		}
		const [part] = last.content;
		let got = JSON.parse(part?.type === "text" ? part.text : "{}");
		const images = last.content.filter((p) => p.type === "image").length;
		if (got.ok !== true) throw new Error(`refused: ${JSON.stringify(got)}`);
		if (got.job) got = got.job.result;
		const reply = (answer: object, finish?: true) =>
			call("reference_answer", {
				reference_id: id,
				step: got.step,
				answer,
				...(finish ? { finish } : {}),
			});
		if (got.content) {
			// The question is answered from this very request, so its pictures have to be in it.
			expect(images, got.task).toBe(got.pictures.length);
			expect(images, got.task).toBeGreaterThan(0);
			expect(got, got.task).toMatchObject({ pages: 1 });
			expect(got.more_pictures, got.task).toBeUndefined();
			if (got.task === "review") {
				expect(got.pictures.slice(0, 3)).toEqual([
					"storyboard.jpg",
					"shots/shot_001.jpg",
					"shots/shot_001_strip.jpg",
				]);
				expect(got.note).toContain("judge how the cut was made from both");
				return reply(review, true);
			}
			return reply(answers[got.task] ?? {});
		}
		if (got.not_saved) {
			expect(got.not_saved).toHaveLength(5);
			return reply(repaired, true);
		}
		if (got.next) {
			const { tool, ...params } = got.next;
			return call(tool, params);
		}
		requests.push("the last words");
		expect(got.labels).toHaveLength(3);
		return fauxAssistantMessage("The analysis is complete.");
	};
	fake.setResponses(Array.from({ length: 40 }, () => agent));
	const host = new PiAgentHost(join(root, "sessions"), async () => runtime);
	try {
		await host.prompt(
			"p",
			{ text: `Analyse ${id} in full`, model: "fishcut-requests/eyes" },
			tools,
		);
		while (host.isRunning("p")) await Bun.sleep(20);
		const { error, messages } = await host.state("p");
		expect(error, requests.join("\n")).toBeNull();
		expect(messages.at(-1)?.text).toBe("The analysis is complete.");
	} finally {
		delete process.env.FAKE_REA_LIVE;
		await host.dispose();
	}
	expect(requests).toEqual([
		"reference_questions", // survey: overview
		"reference_answer", // -> kf_01
		"reference_answer", // -> the call of the analysis
		"fishcut_cli", // reference analyze
		"reference_questions", // moments: find
		"reference_answer", // -> pin_r1
		"reference_answer", // -> pin_r2
		"reference_answer", // -> explain
		"reference_answer", // -> the call of the review
		"reference_questions", // review, with the strip of each cut
		"reference_answer", // five parts not saved
		"reference_answer", // repaired and applied
		"the last words",
	]);
	const journal = readdirSync(join(root, "sessions"), {
		recursive: true,
		encoding: "utf8",
	})
		.filter((name) => name.endsWith(".jsonl"))
		.map((name) => readFileSync(join(root, "sessions", name), "utf8"))
		.join("\n");
	expect(journal).toContain(PICTURE_NOTE);
	expect(journal).not.toContain('"type":"image"');
}, 120_000);

describe("the wait of a call", () => {
	test("a reference job that outlasts it is not lost: the answer is saved and the call to go on is given", async () => {
		const [, id = ""] = others;
		const { referenceWaitMs } = productionCliLimits;
		const params = { reference_id: id, step: "survey" };
		/** One call that starts a job which does not end within the wait; then the job ends. */
		const cutShort = async (name: string, given: object) => {
			productionCliLimits.referenceWaitMs = 300;
			writeFileSync(hold, "");
			try {
				const got = await answerOf(name, given);
				// expect() puts its matchers into the object it compares, so the call to go on is read first
				return { got, argv: [...(got.next as { argv: string[] }).argv] };
			} finally {
				rmSync(hold);
				productionCliLimits.referenceWaitMs = referenceWaitMs;
			}
		};
		const started = await cutShort("reference_questions", params);
		expect(started.got).toMatchObject({
			ok: true,
			job: { status: "running" },
			next: {
				tool: "fishcut_cli",
				argv: ["job-status", expect.stringMatching(/^job_/), "--wait"],
			},
		});
		expect(await cli(...started.argv)).toMatchObject({
			job: {
				status: "done",
				result: { next: { tool: "reference_questions", step: "survey" } },
			},
		});
		const answered = await cutShort("reference_answer", {
			...params,
			answer: { gaps: { g01: "cut" } },
		});
		expect(answered.got).toMatchObject({
			ok: true,
			saved: "overview",
			job: { status: "running" },
			next: { tool: "fishcut_cli" },
		});
		expect(await cli(...answered.argv)).toMatchObject({
			job: { result: { status: "done", next: { tool: "fishcut_cli" } } },
		});
	}, 60_000);

	test("a job that fails after an answer says that the answer is saved, and how to try again", async () => {
		const [, id = ""] = others;
		const lock = bundleLock(bundleToReplace(project.dir, id));
		await step("survey", id, "--params", '{"redo":true}');
		const bin = process.env.FISHCUT_REA_VIDEO_BIN;
		process.env.FISHCUT_REA_VIDEO_BIN = join(root, "none");
		try {
			expect(
				await answerOf("reference_answer", {
					reference_id: id,
					step: "survey",
					answer: { gaps: { g01: "cut" } },
				}),
			).toMatchObject({
				ok: false,
				code: expect.stringMatching(/^[a-z_]+$/),
				saved: "overview",
				job: { status: "failed" },
				next: { tool: "reference_questions", reference_id: id, step: "survey" },
			});
		} finally {
			process.env.FISHCUT_REA_VIDEO_BIN = bin;
		}
		expect(existsSync(lock)).toBe(false);
		// the call it named goes on from the saved answer
		expect(
			await answerOf("reference_questions", {
				reference_id: id,
				step: "survey",
			}),
		).toMatchObject({ ok: true, status: "done" });
	}, 60_000);
});

describe("what the tools refuse", () => {
	const look = (...images: string[]) =>
		answerOf("reference_look", { reference_id: ref, images });

	test("a model without pictures is told so, and cannot answer from names", async () => {
		for (const context of [
			model(["text"]),
			model(["text", "image"], "pi-virtual"),
			{} as ExtensionToolContext,
		])
			for (const [name, params] of [
				["reference_look", { images: ["storyboard.jpg"] }],
				["reference_questions", { step: "review" }],
				["reference_answer", { step: "review", answer: {} }],
			] as const) {
				const got = await use(name, { reference_id: ref, ...params }, context);
				expect(got.details).toMatchObject({
					ok: false,
					code: "model_without_vision",
				});
				expect(got.content.every((p) => p.type === "text")).toBe(true);
			}
	});

	test("only ordinary pictures inside the 분석 묶음 are shown", async () => {
		const dir = bundle();
		// a review rewrites the stand-in's 분석 묶음, not its shots
		expect(await look("shots/shot_001.jpg")).toMatchObject({ ok: true });
		const secret = join(root, "secret.jpg");
		copyFileSync(FRAME, secret);
		linkSync(secret, join(dir, "shots/hard.jpg"));
		mkdirSync(join(root, "elsewhere"));
		copyFileSync(FRAME, join(root, "elsewhere/a.jpg"));
		writeFileSync(join(dir, "shots/text.jpg"), "id_rsa");
		mkdirSync(join(dir, "shots/folder.jpg"));
		copyFileSync(FRAME, join(dir, "shots/large.jpg"));
		truncateSync(join(dir, "shots/large.jpg"), 4 * 1024 * 1024);
		for (const [path, code] of [
			["shots/hard.jpg", "not_plain"],
			["shots/folder.jpg", "not_plain"],
			["../../../../document.json", "not_a_picture"],
			["../../../../../secret.jpg", "bad_path"],
			["shots/../../../../../secret.jpg", "bad_path"],
			[secret, "bad_path"],
			["./storyboard.jpg", "bad_path"],
			["fishcut-run.json", "not_a_picture"],
			["shots/text.jpg", "not_a_picture"],
			["shots/large.jpg", "too_large"],
			["shots/none.jpg", "not_found"],
		] as const) {
			const got = await use("reference_look", {
				reference_id: ref,
				images: ["storyboard.jpg", path],
			});
			expect(got.details, path).toMatchObject({ ok: false, code });
			expect(got.content, path).toHaveLength(1);
			expect(JSON.stringify(got), path).not.toContain(root);
		}

		// A link or an id that leads out closes the whole folder to every tool, whatever picture is asked for.
		for (const [name, target] of [
			["shots/link.jpg", secret],
			["linked", join(root, "elsewhere")],
		] as const) {
			symlinkSync(target, join(dir, name));
			const got = await look("storyboard.jpg");
			expect(got).toMatchObject({ ok: false, code: "bad_params" });
			expect(got.message).toContain(`${name} is a symbolic link`);
			expect(got.message).toContain("run reference.analyze again");
			expect(await cli("reference", "record", ref)).toMatchObject({
				ok: false,
				code: "bad_analysis_bundle",
				reason: expect.stringContaining(`${name} is a symbolic link`),
			});
			rmSync(join(dir, name));
		}
		const asked = join(dir, "moments/look/find.task.json");
		const task = readFileSync(asked, "utf8");
		writeFileSync(asked, task.replace('"find"', '"../../../x"'));
		for (const [name, params] of [
			["reference_look", { images: ["storyboard.jpg"] }],
			["reference_questions", { step: "moments" }],
			["reference_answer", { step: "review", answer: {}, finish: true }],
		] as const)
			expect(
				await answerOf(name, { reference_id: ref, ...params }),
				name,
			).toMatchObject({ ok: false, code: "bad_params" });
		writeFileSync(asked, task);

		// a link in place of the 분석 묶음 or of any folder above it
		for (const up of [0, 1, 2, 3]) {
			const level = resolve(dir, ...Array<string>(up).fill(".."));
			renameSync(level, `${level}-moved`);
			symlinkSync(`${level}-moved`, level);
			expect(await look("storyboard.jpg"), level).toMatchObject({
				code: "bad_params",
			});
			rmSync(level);
			renameSync(`${level}-moved`, level);
		}
	});

	test("a review of many cuts brings the pictures of the next cuts with each answer", async () => {
		const dir = bundle();
		const tasksFile = join(dir, "review_tasks.json");
		const answersFile = join(dir, "review_answers.json");
		const saved = [tasksFile, answersFile].map(
			(file) => [file, readFileSync(file, "utf8")] as const,
		);
		const ids = Array.from(
			{ length: 10 },
			(_, i) => `shot_${String(i + 1).padStart(3, "0")}`,
		);
		const made: string[] = [];
		const images = (id: string) => {
			for (const path of [`shots/${id}.jpg`, `shots/${id}_strip.jpg`])
				if (!existsSync(join(dir, path))) {
					copyFileSync(FRAME, join(dir, path));
					made.push(path);
				}
			return { sheet: `shots/${id}.jpg`, strip: `shots/${id}_strip.jpg` };
		};
		writeFileSync(
			tasksFile,
			JSON.stringify({
				instructions: "look",
				storyboard: "storyboard.jpg",
				shots: ids.map((id, i) => ({ id, index: i + 1, images: images(id) })),
			}),
		);
		writeFileSync(
			answersFile,
			JSON.stringify({ shots: ids.map((id) => ({ id, label_probs: {} })) }),
		);
		const picturesOf = (cuts: string[]) => [
			"storyboard.jpg",
			...cuts.flatMap((id) => [`shots/${id}.jpg`, `shots/${id}_strip.jpg`]),
		];
		const call = async (name: string, params: object) => {
			const { content, details } = await use(name, {
				reference_id: ref,
				step: "review",
				...params,
			});
			return {
				got: details as Record<string, unknown>,
				parts: content.filter((p) => p.type === "image").length,
			};
		};
		try {
			const asked = await call("reference_questions", {});
			expect(asked.got).toMatchObject({
				cuts: ids.slice(0, 7),
				pictures: picturesOf(ids.slice(0, 7)),
				left: ids,
			});
			expect(asked.parts).toBe(15);
			const numbers = (name: string, details: unknown) =>
				cutsInResult(name, details).map(({ cut }) => cut);
			expect(numbers("reference_questions", asked.got)).toEqual([
				1, 2, 3, 4, 5, 6, 7,
			]);
			// Part of what was shown: the same pictures are still in front of the model, so none come again.
			const some = await call("reference_answer", {
				answer: { shots: ids.slice(0, 5).map((id) => cut(id)) },
			});
			expect(some.got).toMatchObject({ ok: true, left: ids.slice(5) });
			expect(some.parts).toBe(0);
			// The rest of it, with one part wrong and `finish` too early.
			const next = await call("reference_answer", {
				answer: {
					shots: ids.slice(5, 7).map((id) => cut(id)),
					story: { summary: "x".repeat(201) },
				},
				finish: true,
			});
			expect(next.got).toMatchObject({
				ok: true,
				saved: "review",
				cuts: ids.slice(7),
				left: ids.slice(7),
				pictures: picturesOf(ids.slice(7)),
				not_saved: [expect.stringContaining("answer.story.summary")],
				note: expect.stringContaining("not applied yet"),
			});
			expect(next.parts).toBe(7);
			expect(numbers("reference_answer", next.got)).toEqual([8, 9, 10]);
			// Another turn has lost the pictures: the question gives those of the first open cuts.
			const again = await call("reference_questions", {});
			expect(again.got).toMatchObject({ cuts: ids.slice(7) });
			expect(again.parts).toBe(7);
			const last = await call("reference_answer", {
				answer: { shots: ids.slice(7).map((id) => cut(id)) },
				finish: true,
			});
			expect(last.got).toMatchObject({ ok: true, status: "complete" });
		} finally {
			for (const [file, text] of saved) writeFileSync(file, text);
			for (const path of made) rmSync(join(dir, path));
		}
	});

	test("a question file that names a picture outside neither lists it nor gets it shown", async () => {
		const secret = join(root, "secret.jpg");
		const file = join(bundle(), "review_tasks.json");
		const text = readFileSync(file, "utf8");
		const tasks = JSON.parse(text);
		const outside = [secret, "../../../../../secret.jpg"];
		tasks.shots[0].images = { sheet: secret, strip: outside[1] };
		writeFileSync(file, JSON.stringify(tasks));
		const asked = await answerOf("reference_questions", {
			reference_id: ref,
			step: "review",
		});
		expect(asked.pictures).toEqual([
			"storyboard.jpg",
			"shots/shot_002.jpg",
			"shots/shot_003.jpg",
			"packaging/st_001.jpg",
		]);
		expect(asked.more_pictures).toBeUndefined();
		for (const path of outside) {
			const got = await use("reference_look", {
				reference_id: ref,
				images: [path],
			});
			expect(got.details).toMatchObject({ ok: false, code: "bad_path" });
			expect(got.content.every((p) => p.type === "text")).toBe(true);
		}
		writeFileSync(file, text);
	});

	test("an answer goes only to the file rea-video left, never through a link", async () => {
		const file = join(bundle(), "review_answers.json");
		const outside = join(root, "outside.json");
		renameSync(file, outside);
		symlinkSync(outside, file);
		const text = readFileSync(outside, "utf8");
		const answer = { story: { summary: "changed" } };
		const send = () =>
			answerOf("reference_answer", {
				reference_id: ref,
				step: "review",
				answer,
			});
		expect(await send()).toMatchObject({ ok: false, code: "bad_params" });
		rmSync(file);
		linkSync(outside, file);
		expect(await send()).toMatchObject({ ok: false, code: "not_plain" });
		expect(readFileSync(outside, "utf8")).toBe(text);
		rmSync(file);
		renameSync(outside, file);

		writeFileSync(bundleLock(bundle()), `${process.pid}\n`);
		expect(await send()).toMatchObject({ ok: false, code: "analysis_busy" });
		rmSync(bundleLock(bundle()));
		expect(await send()).toMatchObject({ ok: true });
		expect(
			await answerOf("reference_answer", {
				reference_id: ref,
				step: "review",
				answer: { story: { summary: "x".repeat(70_000) } },
			}),
		).toMatchObject({ ok: false, code: "answer_too_large" });
	});

	test("a 분석 묶음 of another file is stale, and another asset has none", async () => {
		const run = join(bundle(), "fishcut-run.json");
		const text = readFileSync(run, "utf8");
		writeFileSync(run, text.replace(/"source_sha256": "\w{8}/, "$&0"));
		expect(await look("storyboard.jpg")).toMatchObject({ code: "stale" });
		writeFileSync(run, text);
		expect(existsSync(run)).toBe(true);
		expect(
			await answerOf("reference_look", {
				reference_id: "ast_missing",
				images: ["storyboard.jpg"],
			}),
		).toMatchObject({ ok: false, code: "not_found" });
	});
});

test("an analysis made before the survey was finished says that it did not use it", async () => {
	expect(await step("survey", ref, "--params", '{"redo":true}')).toMatchObject({
		status: "waiting",
	});
	expect(
		await step("analyze", ref, "--params", '{"model":"rea-video-analysis"}'),
	).toMatchObject({
		survey: expect.stringMatching(/^not used: .*open questions/),
	});
}, 60_000);
