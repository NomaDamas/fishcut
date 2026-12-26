import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	hashDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	useHub,
	writeModel,
} from "../../../packages/core/providers/test/fake-hf.ts";
import { Daemon } from "../src/daemon.ts";
import { findElectron } from "../src/export/electron.ts";
import { projectOutputDir } from "../src/output.ts";
import {
	productionCliHelp,
	productionCliLimits,
	runProductionCli,
} from "../src/pi-production-cli.ts";
import type { Project } from "../src/project.ts";

let electron = true;
try {
	findElectron();
} catch {
	electron = false;
}
const root = realpathSync(mkdtempSync("/tmp/fc-pi-cli-"));
// the voice models these tests narrate with are here, on every machine (their files are made up: nothing reads them)
const leaveHub = useHub(join(root, "hub"));
let daemon: Daemon;
let project: Project;
const run = (argv: readonly string[], stdin?: string) =>
	runProductionCli(project, daemon.socketPath, argv, undefined, stdin);
beforeAll(async () => {
	for (const id of ["supertonic-3", "qwen3-tts-customvoice-1.7b"])
		await writeModel(join(root, "hub"), id);
	daemon = Daemon.launch({
		dataDir: join(root, "workspace"),
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	project = daemon.projects.open(join(root, "project"), {
		create: true,
		name: "Bridge fixture",
	}).project;
});
afterAll(async () => {
	await daemon.stop();
	leaveHub();
	rmSync(root, { recursive: true, force: true });
});
test("real CLI creates frame, script and subtitles through the selected daemon/document", async () => {
	expect(await run(["templates", "list"])).toMatchObject({
		ok: true,
		frames: expect.any(Array),
	});
	const catalog = (await run(["commands"])) as {
		commands: {
			type: string;
			description: string;
			params: Record<string, string>;
		}[];
	};
	expect(catalog.commands.find((c) => c.type === "script.set")).toMatchObject({
		description: expect.any(String),
		params: { lines: expect.any(String) },
	});
	expect(catalog.commands.some((c) => c.type === "asset.add")).toBe(false);
	const batch = [
		{ type: "frame.apply", params: { frame: "letterbox", style: "dev-demo" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "intro", text: "Intro text" },
					{ id: "main", text: "Next line" },
				],
			},
		},
		{ type: "script.estimate", params: {} },
		{
			type: "subtitles.build",
			params: { frame: "letterbox", style: "dev-demo" },
		},
	];
	expect(
		await run(["apply", JSON.stringify(batch), "--dry-run"]),
	).toMatchObject({ ok: true, dry_run: true });
	expect(project.doc.script.lines).toHaveLength(0);
	expect(await run(["apply", JSON.stringify(batch)])).toMatchObject({
		ok: true,
	});
	expect(project.doc.script.lines.map((l) => l.text)).toEqual([
		"Intro text",
		"Next line",
	]);
	expect(project.doc.tracks.some((t) => t.segments.length > 0)).toBe(true);
	expect(await run(["show", "--doc"])).toMatchObject({
		ok: true,
		script: { lines: expect.any(Array) },
	});
	// a name with no reading is listed and gets this video's reading through the same apply (#2193)
	const left = await run(["readings"]);
	expect(JSON.stringify(left)).toContain("Intro");
	expect(
		await run([
			"apply",
			JSON.stringify({
				type: "script.set_reading",
				params: { written: "Intro", spoken: "인트로" },
			}),
		]),
	).toMatchObject({ ok: true });
	expect(project.doc.script.readings).toEqual([
		{ written: "Intro", spoken: "인트로" },
	]);
}, 15_000);
test("gates, evidence and production notes use real command paths; no self-approval", async () => {
	expect(
		await run(
			["production-file", "write", "facts.md"],
			"Verified fixture facts",
		),
	).toMatchObject({ ok: true, file: { name: "facts.md" } });
	expect(await run(["production-file", "read", "facts.md"])).toMatchObject({
		ok: true,
		file: { text: "Verified fixture facts" },
	});
	expect(
		await run(["stage", "done", "facts", "--evidence=facts.md"]),
	).toMatchObject({ ok: true, stage: "facts" });
	expect(await run(["stage", "check", "--for=export"])).toMatchObject({
		ok: false,
		allowed: false,
	});
	expect(await run(["export"])).toMatchObject({
		ok: false,
		code: "stage_blocked",
		gate: "export",
	});
	expect(daemon.jobs.list(project)).toHaveLength(0);
	const outside = join(root, "secret");
	writeFileSync(outside, "private");
	symlinkSync(outside, join(project.dir, "visual_check.md"));
	expect(
		await run([
			"stage",
			"done",
			"visual_check",
			"--evidence",
			"visual_check.md",
		]),
	).toMatchObject({ ok: false });
}, 15_000);
test("unknown flags, equals syntax, params and excess positionals cannot select files, jobs, credentials or another project", async () => {
	const blocked = [
		["show", "--project=/other"],
		["show", "--", "--doc"],
		["notes", "../../other"],
		["templates", "list", "--socket", "/other"],
		["giphy", "search", "x", "--limit=3", "--limit=4"],
		["giphy", "import", "../../x", "--seconds=3"],
		["giphy", "import", "gif", "--seconds=NaN"],
		["production-file", "write", "../stages.json"],
		["stage", "approve", "facts"],
		["stage", "start", "script_approval"],
		[
			"apply",
			JSON.stringify({
				type: "asset.add",
				params: { source: { path: "/outside" } },
			}),
		],
		["review", "--reviewer", "arbitrary shell"],
		["job", "publish.upload"],
		[
			"speech",
			"synthesize",
			"--params",
			JSON.stringify({ confirm_paid: true }),
		],
		[
			"job",
			"visual_search.fetch",
			"--params",
			JSON.stringify({ source: "abc", id: "some", url: "file:///secret" }),
		],
		[
			"job",
			"captions.generate",
			"--params",
			JSON.stringify({ model: "../../something" }),
		],
		["production-file", "read", "facts.md", "--file=private"],
		["export", "--folder", "/tmp"],
	];
	for (const args of blocked)
		expect(await run(args)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
	expect(await run(["job-status", "not_mine"])).toMatchObject({ ok: false });
	expect(await run(["job-cancel", "not_mine"])).toMatchObject({ ok: false });
	const signal = AbortSignal.abort();
	expect(
		await runProductionCli(
			project,
			daemon.socketPath,
			["templates", "list"],
			signal,
		),
	).toMatchObject({ ok: false });
	expect(productionCliHelp()).toContain("giphy import");
}, 15_000);

test("the chat has no command that installs a skill, whatever a person has allowed it (#2542)", async () => {
	for (const onThisComputer of [true, false]) {
		for (const argv of [
			["agent", "template", "one"],
			["reference", "template-skill", "ref", "--install"],
			["reference", "template-skill", "ref"],
			["skills", "install", "/somewhere"],
			["skills", "enable", "some-skill"],
		])
			expect(
				await runProductionCli(
					project,
					daemon.socketPath,
					argv,
					undefined,
					undefined,
					async () => true,
					onThisComputer,
				),
				argv.join(" "),
			).toMatchObject({
				ok: false,
				message: expect.stringContaining("not available through the project"),
			});
		const help = productionCliHelp(onThisComputer);
		expect(help).not.toMatch(/^(?:agent|skills)\b/m);
		expect(help).not.toContain("template-skill");
	}
});

test("one command's --help and a refused option both give its usage and the keys of its params", async () => {
	const analyze = [
		"Usage: reference analyze <reference> [--wait] [--params VALUE]",
		"--params is one JSON object. Keys: model (required), language, transcript, full_analysis.",
		'Example: reference analyze <id> --params {"model":"rea-video-analysis","full_analysis":true} --wait',
	];
	for (const argv of [
		["reference", "analyze", "--help"],
		["reference", "analyze", "asset_1", "--help"],
	]) {
		const { ok, help } = (await run(argv)) as { ok: boolean; help: string };
		expect(ok).toBe(true);
		for (const line of analyze) expect(help).toContain(line);
		expect(help.length).toBeLessThan(700);
	}
	const refused = (await run([
		"reference",
		"analyze",
		"asset_1",
		"--model",
		"rea-video-analysis",
	])) as { ok: boolean; message: string };
	expect(refused.ok).toBe(false);
	for (const line of analyze) expect(refused.message).toContain(line);

	const group = (await run(["reference", "--help"])) as { help: string };
	expect(group.help.split("\n")).toContain(
		"reference survey <reference> [--wait] [--params VALUE]",
	);
	expect(group.help).not.toContain("export");
	expect(await run(["publish", "--help"])).toMatchObject({ ok: false });
	expect(productionCliHelp()).toContain("up to 4 minutes for the job of a");
	expect(productionCliLimits.referenceWaitMs).toBe(4 * 60_000);
});

test("an existing human gate permits export; only this project's job can be read or canceled", async () => {
	const owned = daemon.projects.open(join(root, "render-project"), {
		create: true,
		name: "Solid",
	}).project;
	expect(
		owned.apply({
			actor: "human",
			label: "fixture",
			commands: [
				{ type: "track.add", params: { id: "track", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "track",
						at_us: 0,
						duration_us: 300000,
						asset: {
							kind: "solid",
							props: { color: "#445566", width: 128, height: 128 },
						},
					},
				},
			],
		}).ok,
	).toBe(true);
	const own = (argv: string[], input?: string) =>
		runProductionCli(owned, daemon.socketPath, argv, undefined, input);
	expect(
		await own(
			["production-file", "write", "visual_check.md"],
			"Synthetic visual review evidence",
		),
	).toMatchObject({ ok: true });
	expect(
		await own([
			"stage",
			"done",
			"visual_check",
			"--evidence",
			"visual_check.md",
		]),
	).toMatchObject({ ok: true });
	// The bridge cannot create this human approval; seed it via the normal CLI in the fixture only.
	const approval = Bun.spawnSync([
		process.execPath,
		join(import.meta.dir, "../../cli/main.ts"),
		"stage",
		"approve",
		"draft_approval",
		"--project",
		owned.dir,
		"--quote",
		"Fixture human review",
		"--json",
	]);
	expect(approval.exitCode).toBe(0);
	expect(await own(["stage", "check", "--for=export"])).toMatchObject({
		ok: true,
		allowed: true,
	});
	const accepted = await own(["export", "--fps=24"]);
	const jobId = (accepted as { job: { id: string } }).job.id;
	expect(accepted).toMatchObject({
		ok: true,
		job: {
			id: expect.any(String),
			type: "export.render",
			project_id: owned.id,
		},
	});
	expect(await run(["job-status", jobId])).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	expect(await run(["job-cancel", jobId])).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	expect(await own(["job-status", jobId])).toMatchObject({
		job: { id: jobId, type: "export.render" },
	});
	try {
		findElectron();
	} catch {
		return;
	}
	await daemon.jobs.wait(jobId, 30000);
	const finished = (await own(["job-status", jobId])) as {
		job: {
			status: string;
			result: { filename: string; fps: { num: number; den: number } };
		};
	};
	expect(finished).toMatchObject({
		ok: true,
		job: {
			status: "done",
			result: {
				output_root: "project_renders",
				filename: expect.any(String),
				fps: { num: 24, den: 1 },
			},
		},
	});
	const filename = ((await own(["job-status", jobId])) as typeof finished).job
		.result.filename;
	const output = join(projectOutputDir(owned.dir), filename);
	expect(readFileSync(output).subarray(4, 8).toString()).toBe("ftyp");
	const probe = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"v:0",
		"-show_entries",
		"stream=codec_name,avg_frame_rate",
		"-of",
		"json",
		output,
	]);
	expect(JSON.parse(probe.stdout.toString()).streams[0]).toMatchObject({
		codec_name: "h264",
		avg_frame_rate: "24/1",
	});
	const times = Array.from({ length: 120 }, (_, i) =>
		i === 119 ? "0.1" : "0",
	).join(",");
	expect(await own(["frames", "--at", `${times},0`])).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	const frames = (await own([
		"frames",
		"--at",
		times,
		"--no-sheet",
		"--wait",
	])) as { job: { result: { files: string[] } } };
	const evidence = frames.job.result.files.find((f) =>
		f.endsWith("002-0.100s.png"),
	);
	if (!evidence) throw new Error("Missing decimal PNG evidence");
	expect(
		await own(["stage", "done", "visual_check", "--evidence", evidence]),
	).toMatchObject({ ok: true });
}, 60000);

test("narration resolves a preset or style and preserves sanitized nested failures", async () => {
	for (const [id, name] of [
		["facts", "facts.md"],
		["plan_research", "plan.md"],
		["hook_cta_research", "hook-cta.md"],
	] as const) {
		// facts.md is already there from the first test; a second write of it would be a conflict
		if (id !== "facts")
			expect(
				await run(["production-file", "write", name], `Fixture ${id}`),
			).toMatchObject({ ok: true });
		expect(
			await run(["stage", "done", id, `--evidence=${name}`]),
		).toMatchObject({ ok: true, stage: id });
	}
	expect(
		await run(
			["production-file", "write", "review_1.md"],
			"Fixture listener check",
		),
	).toMatchObject({ ok: true });
	expect(
		await run([
			"stage",
			"done",
			"script_listener_check",
			"--evidence",
			"review_1.md",
		]),
	).toMatchObject({ ok: true });
	expect(
		await run(
			["production-file", "write", "script.txt"],
			"Intro text\nNext line",
		),
	).toMatchObject({ ok: true });
	const approval = Bun.spawnSync([
		process.execPath,
		join(import.meta.dir, "../../cli/main.ts"),
		"stage",
		"approve",
		"script_approval",
		"--script",
		"script.txt",
		"--quote",
		"Fixture human approval",
		"--project",
		project.dir,
		"--json",
	]);
	expect(approval.exitCode).toBe(0);
	const orig = daemon.jobs.submit.bind(daemon.jobs);
	const seen: Record<string, unknown>[] = [];
	const submit = spyOn(daemon.jobs, "submit").mockImplementation(
		(p, type, params, ...rest) => {
			if (!type.startsWith("speech.")) return orig(p, type, params, ...rest);
			seen.push({ ...params });
			return {
				id: "job_fixture",
				type,
				project_id: p.id,
				status: "failed",
				progress: 0,
				result: null,
				error:
					"model_missing: file /private/tmp/private-model Authorization: Bearer sensitivevalue",
				failure: null,
				notes: [],
				message: null,
				created_at: "",
				finished_at: null,
			};
		},
	);
	try {
		for (const params of [
			{ preset: "ko-supertonic-m1" },
			{ style: "dev-demo" },
		]) {
			const r = await run([
				"speech",
				"synthesize",
				"--params",
				JSON.stringify(params),
			]);
			expect(r).toMatchObject({
				ok: false,
				job: {
					error: {
						code: "model_missing",
						message: expect.stringContaining("model_missing"),
					},
				},
			});
			expect(JSON.stringify(r)).not.toContain("sensitivevalue");
			expect(JSON.stringify(r)).not.toContain("private-model");
		}
		expect(seen).toHaveLength(2);
		expect(seen[0]?.model).toBe(seen[1]?.model);
	} finally {
		submit.mockRestore();
	}
}, 15000);
test("a Latin-letter word with no reading refuses the narration, and the words reach the in-app agent (#2193)", async () => {
	// "Intro" has this video's reading (the first test); "text" and "Next line" have none
	const refused = (await run([
		"speech",
		"synthesize",
		"--params",
		JSON.stringify({ preset: "ko-supertonic-m1" }),
	])) as { ok: boolean; code: string; reason?: string };
	expect(refused).toMatchObject({ ok: false, code: "reading_missing" });
	expect(refused.reason).toContain("text (intro)");
	expect(refused.reason).toContain("Next line (main)");
	expect(refused.reason).toContain("script.set_reading");
	// the agent reads the same list with `readings` and sets each through the same apply as any other edit
	const unreadOf = async () =>
		(
			(await run(["readings"])) as {
				lines: { id: string; unread: string[] }[];
			}
		).lines.map((l) => [l.id, l.unread]);
	expect(await unreadOf()).toEqual([
		["intro", ["text"]],
		["main", ["Next line"]],
	]);
	expect(
		await run([
			"apply",
			JSON.stringify([
				{
					type: "script.set_reading",
					params: { written: "text", spoken: "텍스트" },
				},
				{
					type: "script.set_reading",
					params: { written: "Next line", spoken: "넥스트 라인" },
				},
			]),
		]),
	).toMatchObject({ ok: true });
	expect(await unreadOf()).toEqual([
		["intro", []],
		["main", []],
	]);
	// a reading is not a script edit: the approved script still matches, so the same narration passes the gate again
	expect(
		await run(["stage", "check", "--for", "speech.synthesize"]),
	).toMatchObject({ ok: true, allowed: true });
}, 15000);
test("a configured API generation is submitted only after the matching human decision", async () => {
	const rows = daemon.models();
	const base = rows.find((m) => m.capability === "text_to_speech");
	if (!base) throw new Error("Missing fixture provider metadata");
	const models = spyOn(daemon, "models").mockReturnValue([
		{ ...base, id: "fixture-api", runs: "api", state: "configured" },
	]);
	const args = [
		"job",
		"speech.generate",
		"--params",
		JSON.stringify({ text: "fixture", model: "fixture-api" }),
	];
	const submit = spyOn(daemon.jobs, "submit").mockImplementation(
		(p, type, params) => {
			if (type === "speech.synthesize")
				expect(params.confirm_paid).toBeUndefined();
			else expect(params.confirm_paid).toBe(true);
			return {
				id: "job_fixture",
				type,
				project_id: p.id,
				status: "done",
				progress: 1,
				result: null,
				error: null,
				failure: null,
				notes: [],
				message: null,
				created_at: "",
				finished_at: null,
			};
		},
	);
	try {
		expect(await run(args)).toMatchObject({
			code: "paid_confirmation_required",
		});
		expect(
			await runProductionCli(
				project,
				daemon.socketPath,
				args,
				undefined,
				undefined,
				async () => false,
			),
		).toMatchObject({ code: "paid_confirmation_declined" });
		expect(submit).not.toHaveBeenCalled();
		expect(
			await runProductionCli(
				project,
				daemon.socketPath,
				args,
				undefined,
				undefined,
				async (req) =>
					req.model === "fixture-api" && req.operation === "speech.generate",
			),
		).toMatchObject({ ok: true });
		const narration = [
			"speech",
			"synthesize",
			"--params",
			JSON.stringify({ model: "fixture-api" }),
		];
		expect(
			await runProductionCli(
				project,
				daemon.socketPath,
				narration,
				undefined,
				undefined,
				async () => false,
			),
		).toMatchObject({ code: "paid_confirmation_declined" });
		expect(submit).toHaveBeenCalledTimes(1);
		expect(
			await runProductionCli(
				project,
				daemon.socketPath,
				narration,
				undefined,
				undefined,
				async (req) =>
					req.model === "fixture-api" && req.operation === "speech.synthesize",
			),
		).toMatchObject({ ok: true });
		expect(submit).toHaveBeenCalledTimes(2);
	} finally {
		submit.mockRestore();
		models.mockRestore();
	}
}, 15000);

test("a voice model that is not on this computer: the answer asks the person to fetch it, and nothing starts (#1666)", async () => {
	const rows = daemon.models();
	let missing = "supertonic-3";
	const models = spyOn(daemon, "models").mockImplementation(() =>
		rows.map((m) =>
			m.runs === "local"
				? { ...m, state: m.id === missing ? "missing" : "configured" }
				: m,
		),
	);
	const submit = spyOn(daemon.jobs, "submit");
	const fetchIt = (id: string) => ({
		ok: false,
		code: "model_missing",
		message: expect.stringContaining(`fishcut models download ${id} --wait`),
	});
	const narrate = (params: object) =>
		run(["speech", "synthesize", "--params", JSON.stringify(params)]);
	try {
		expect(await narrate({ preset: "ko-supertonic-m1" })).toMatchObject(
			fetchIt(missing),
		);
		expect(
			await run([
				...["job", "speech.generate", "--params"],
				JSON.stringify({ text: "fixture", model: missing }),
			]),
		).toMatchObject(fetchIt(missing));
		// the narrator of this style is here in Korean; one of its speakers reads with a model that is not
		missing = "qwen3-tts-customvoice-1.7b";
		expect(await narrate({ style: "hey-claude" })).toMatchObject(
			fetchIt(missing),
		);
		expect(submit).not.toHaveBeenCalled();
	} finally {
		submit.mockRestore();
		models.mockRestore();
	}
}, 15000);

test("paged or redacted notes preserve their unsighted content during edits", async () => {
	const original = `${"a".repeat(11995)} Bearer hidden-token-value tail section`;
	const saved = (await run(
		["production-file", "write", "brief.md"],
		original,
	)) as { file: { sha256: string } };
	const first = (await run(["production-file", "read", "brief.md"])) as {
		file: { next_offset: number; text: string };
	};
	const later = (await run([
		"production-file",
		"read",
		"brief.md",
		"--offset",
		String(first.file.next_offset),
	])) as typeof first;
	expect(first.file.text + later.file.text).not.toContain("hidden-token");
	expect(later.file.text).toContain("tail section");
	const hash = saved.file.sha256;
	expect(
		await run(
			["production-file", "write", "brief.md", "--expected-sha", hash],
			"overwrite",
		),
	).toMatchObject({ ok: false, code: "production_file_partial_view" });
	const added = (await run(
		["production-file", "append", "brief.md", "--expected-sha", hash],
		" END",
	)) as { file: { sha256: string } };
	expect(
		await run(
			[
				"production-file",
				"edit",
				"brief.md",
				"--expected-sha",
				added.file.sha256,
			],
			JSON.stringify({ old: "tail section", new: "edited section" }),
		),
	).toMatchObject({ ok: true });
	expect(readFileSync(join(project.dir, "brief.md"), "utf8")).toBe(
		`${original.replace("tail section", "edited section")} END`,
	);
}, 15000);

test("visual jobs require one human decision per API call and return project media that can be placed on the timeline", async () => {
	const modelsBefore = process.env.FISHCUT_PROVIDER_MODULES;
	const logBefore = process.env.FIXTURE_CALL_LOG;
	const log = join(root, "visual-calls.log");
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/paid-cost-provider.ts",
	);
	process.env.FIXTURE_CALL_LOG = log;
	let isolated: Daemon | undefined;
	try {
		isolated = Daemon.launch({
			dataDir: join(root, "visual-workspace"),
			socket: join(root, "visual.sock"),
			projectsRoot: join(root, "visual-projects"),
			channelSync: { auto: false },
			gitSha: "fixture",
		});
		const socket = isolated.socketPath;
		const active = isolated.projects.open(join(root, "visual-project"), {
			create: true,
			name: "Visual fixture",
		}).project;
		const api = (
			args: string[],
			approve?: Parameters<typeof runProductionCli>[5],
		) => runProductionCli(active, socket, args, undefined, undefined, approve);
		const gen = (kind: "image" | "video", params: object) => [
			"job",
			`${kind}.generate`,
			"--params",
			JSON.stringify(params),
			"--wait",
		];
		const recorded = () =>
			existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
		for (const kind of ["image", "video"] as const) {
			const model = `cost-${kind}`;
			expect(
				await api([
					"models",
					"--params",
					JSON.stringify({ capability: `${kind}_generation` }),
				]),
			).toMatchObject({
				ok: true,
				models: expect.arrayContaining([
					expect.objectContaining({
						id: model,
						provider: "fixture-paid-cost",
						state: "configured",
					}),
				]),
			});
			const params = {
				model,
				prompt: "A blue tile",
				name: `Fixture ${kind}`,
				max_cost_usd: 1,
				...(kind === "image" ? { image_style: "clay" } : {}),
			};
			const before = recorded();
			const jobsBefore = isolated.jobs.list(active).length;
			const request = {
				model,
				operation: `${kind}.generate`,
				provider: "fixture-paid-cost",
				max_cost_usd: 1,
			};
			expect(await api(gen(kind, params))).toMatchObject({
				code: "paid_confirmation_required",
				...request,
			});
			expect(
				await api(gen(kind, params), async (input) => {
					expect(input).toMatchObject(request);
					return false;
				}),
			).toMatchObject({ code: "paid_confirmation_declined" });
			expect(isolated.jobs.list(active)).toHaveLength(jobsBefore);
			expect(
				await api(
					gen(kind, { ...params, confirm_paid: true }),
					async () => true,
				),
			).toMatchObject({ ok: false, code: "production_cli_error" });
			expect(
				await api(
					gen(kind, { ...params, input_path: "/tmp/private" }),
					async () => true,
				),
			).toMatchObject({ ok: false, code: "production_cli_error" });
			expect(
				await api(
					gen(kind, { ...params, max_cost_usd: 0.01 }),
					async () => true,
				),
			).toMatchObject({ ok: false, code: "paid_cost_over_limit" });
			expect(recorded()).toEqual(before);
			const answer = await api(gen(kind, params), async (input) => {
				expect(input).toMatchObject(request);
				return true;
			});
			const assetId = (answer as { job: { result: { asset_id: string } } }).job
				.result.asset_id;
			expect(answer).toMatchObject({
				ok: true,
				job: {
					status: "done",
					result: {
						asset_id: expect.any(String),
						provider: "fixture-paid-cost",
						model,
						estimate: { usd: 0.5 },
					},
				},
			});
			const asset = active.doc.assets.find((a) => a.id === assetId);
			expect(asset).toMatchObject({
				kind,
				provenance: { provider: "fixture-paid-cost", params: { model } },
			});
			expect(asset?.source?.sha256).toMatch(/^[a-f0-9]{64}$/);
			expect(
				active.apply({
					actor: "ai",
					label: "Place generated visual",
					commands: [
						{
							type: "segment.insert",
							params: {
								asset_id: assetId,
								to: "main",
								at_us: kind === "image" ? 0 : 1_000_000,
								duration_us: 1_000_000,
							},
						},
					],
				}).ok,
			).toBe(true);
			expect(
				active.doc.tracks
					.flatMap((t) => t.segments)
					.some((s) => s.asset_id === assetId),
			).toBe(true);
			expect(recorded()).toEqual([...before, `${kind} ${model}`]);
		}
		const approved = async () => {
			throw new Error(
				"Codex or Grok image must not start or request subscription quota",
			);
		};
		expect(
			await api(["models", "--params", '{"capability":"image_generation"}']),
		).toMatchObject({
			models: expect.arrayContaining([
				expect.objectContaining({
					id: "codex-image",
					state: "unsupported",
					reason: expect.stringContaining("AI Studio"),
				}),
				// #1929: the Grok CLI image model is a subscription agent like Codex, so AI Studio never lists it as usable
				expect.objectContaining({
					id: "grok-image",
					state: "unsupported",
					reason: expect.stringContaining("AI Studio"),
				}),
			]),
		});
		expect(
			await api(
				gen("image", { model: "codex-image", prompt: "a tile" }),
				approved,
			),
		).toMatchObject({ ok: false, code: "model_unavailable" });
		// grok-image is "configured" only where `grok` is on PATH; without it the job is refused as an unconfigured model.
		// Either way it is refused before any approval is asked and no job starts.
		expect(
			await api(
				gen("image", { model: "grok-image", prompt: "a tile" }),
				approved,
			),
		).toMatchObject({ ok: false });
		expect(isolated.jobs.list(active)).toHaveLength(2);
	} finally {
		await isolated?.stop();
		if (modelsBefore === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
		else process.env.FISHCUT_PROVIDER_MODULES = modelsBefore;
		if (logBefore === undefined) delete process.env.FIXTURE_CALL_LOG;
		else process.env.FIXTURE_CALL_LOG = logBefore;
	}
}, 30_000);

test("audio-forecast: the embedded Pi runs the read-only sound forecast and sees the split, the overshoot and the whole warning (#2298)", async () => {
	// a tone pair at full scale on an explainer-style document (energetic profile, -14 LUFS): the limiter holds the mix
	// and the AAC encode reads above the ceiling, so the export would turn the whole file down
	const dir = join(root, "forecast-project");
	mkdirSync(dir, { recursive: true });
	const gen = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"aevalsrc=0.85*sin(2*PI*997*t)+0.45*sin(2*PI*11987*t):s=48000:d=2:c=stereo",
		"-c:a",
		"pcm_f32le",
		join(dir, "music.wav"),
	]);
	expect(gen.exitCode).toBe(0);
	const kinds = createDefaultKinds();
	writeFileSync(
		join(dir, "document.json"),
		serializeDocument({
			...createDocument({ name: "forecast" }),
			style: "explainer",
			frame: "fullscreen",
			assets: [
				createAsset(kinds, {
					id: "music",
					kind: "audio",
					name: "tone pair",
					source: {
						root: "project",
						path: "music.wav",
						sha256: "0".repeat(64),
					},
					props: { duration_us: 2_000_000 },
				}),
			],
			tracks: [
				createTrack({
					id: "trk-a",
					type: "audio",
					segments: [
						createSegment(kinds, {
							id: "seg-a",
							kind: "audio",
							asset_id: "music",
							at_us: 0,
							duration_us: 2_000_000,
							props: { volume: 2 },
						}),
					],
				}),
			],
		}),
	);
	const forecast = daemon.projects.open(dir).project;
	const before = {
		hash: hashDocument(forecast.doc),
		revision: forecast.revision,
	};
	expect(productionCliHelp()).toContain("audio-forecast [--wait]");
	const own = (argv: string[]) =>
		runProductionCli(forecast, daemon.socketPath, argv);
	// no stage gate names it: it runs on a project with no stage done
	const done = (await own(["audio-forecast", "--wait"])) as {
		ok: boolean;
		job: { type: string; status: string; result: Record<string, unknown> };
	};
	// toMatchObject with asymmetric matchers overwrites the matched values of the actual object (Bun 1.4): read a copy
	const seen = JSON.parse(JSON.stringify(done.job.result)) as Record<
		string,
		unknown
	>;
	expect(done).toMatchObject({
		ok: true,
		job: {
			type: "audio.forecast",
			status: "done",
			result: {
				loudness_target_lufs: -14,
				integrated_loudness_lufs: expect.any(Number),
				loudness_delta_lu: expect.any(Number),
				limiter_loudness_lufs: expect.any(Number),
				correction_db: expect.any(Number),
				first_pass_true_peak_dbtp: expect.any(Number),
				audio_passes: expect.arrayContaining([
					expect.objectContaining({ gain_db: 0 }),
				]),
				overshoot: {
					at_us: expect.any(Number),
					mix_dbtp: expect.any(Number),
					aac_dbtp: expect.any(Number),
					sounds: [expect.objectContaining({ segment_id: "seg-a" })],
				},
				not_checked: [expect.stringContaining("muxed file")],
			},
		},
	});
	expect(seen.correction_db as number).toBeLessThan(0);
	// the whole warning reaches the agent, to its last words (the pointer to the doc)
	const warning = String(seen.loudness_warning);
	expect(warning).toContain("the export would read");
	expect(
		warning.endsWith(".agents/skills/fishcut/references/audio-mix.md"),
	).toBe(true);
	// read-only: the document it read is still the open one, unchanged
	expect(hashDocument(forecast.doc)).toBe(before.hash);
	expect(forecast.revision).toBe(before.revision);
	// it takes no arguments
	expect(await own(["audio-forecast", "--at", "1"])).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	// and it is this project's job like any other
	expect(
		await run([
			"job-status",
			(done as unknown as { job: { id: string } }).job.id,
		]),
	).toMatchObject({ ok: false, code: "production_cli_error" });
}, 60_000);
test("guides are read and changed through the production CLI, and nothing else passes", async () => {
	expect(await run(["guides"])).toMatchObject({
		ok: true,
		canvas: { width: expect.any(Number), height: expect.any(Number) },
		guides: [],
		grid: null,
	});
	const added = (await run([
		"guides",
		"add",
		"--y=300",
		"--name",
		"title",
	])) as {
		guide: { id: string };
	};
	expect(added).toMatchObject({
		ok: true,
		guide: { axis: "y", at: 300, name: "title", position: expect.any(Number) },
	});
	expect(
		await run(["guides", "set", added.guide.id, "--at", "400", "--name="]),
	).toMatchObject({ ok: true, guide: { at: 400 } });
	expect(
		await run(["guides", "grid", "--columns", "2", "--margin", "10,20,30,40"]),
	).toMatchObject({
		ok: true,
		grid: {
			columns: 2,
			rows: 1,
			margin: { top: 10, right: 20, bottom: 30, left: 40 },
			x: [
				[40, expect.any(Number)],
				[expect.any(Number), expect.any(Number)],
			],
		},
	});
	expect(await run(["guides", "list"])).toMatchObject({
		guides: [{ id: added.guide.id }],
	});
	for (const args of [
		["guides", "add", "--x", "-5"],
		["guides", "add", "--x", "1", "--group", "g"],
		["guides", "delete", "../x"],
		["guides", "grid", "--preset", "golden"],
		["guides", "nope"],
	])
		expect(await run(args)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
	// the edge path as Pi sees it: boxes come through the answer's filter, each picture with its time
	project.apply({
		commands: [
			{ type: "track.add", params: { id: "trk_box", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_box",
					id: "seg_box",
					at_us: 0,
					duration_us: 1_000_000,
					props: { x: -0.5, y: 0.5 },
					asset: {
						id: "asset_box",
						kind: "text",
						props: {
							text: "가나다",
							font_family: "Pretendard",
							font_weight: 800,
							font_size: 100,
						},
					},
				},
			},
		],
		actor: "human",
		label: "Fixture",
	});
	if (electron) {
		const drawn = (await run(["frames", "--at", "0.2,0.6", "--wait"])) as {
			job: {
				result: {
					pictures: {
						time_us: number;
						boxes: { segment_id: string; left: number; bottom: number }[];
					}[];
				};
			};
		};
		const { pictures } = drawn.job.result;
		expect(pictures.map((p) => p.time_us)).toEqual([200_000, 600_000]);
		expect(pictures[0]?.boxes.find((b) => b.segment_id === "seg_box")).toEqual({
			segment_id: "seg_box",
			left: expect.any(Number),
			top: expect.any(Number),
			right: expect.any(Number),
			bottom: expect.any(Number),
		} as never);
	}
	await run(["guides", "delete", added.guide.id]);
	await run(["guides", "grid", "--preset", "none"]);
	await run(["guides", "clear"]);
	expect(project.doc.guides).toBeUndefined();
	expect(project.doc.grid).toBeUndefined();
	expect(productionCliHelp()).toContain("guides grid [--preset VALUE]");
	expect(productionCliHelp()).toContain("[--guides]");
}, 120_000);
