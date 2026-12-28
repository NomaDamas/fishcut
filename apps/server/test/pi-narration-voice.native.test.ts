// 채널의 기본 목소리 in the AI 작업실 (#2290): `publish channel` shows and picks the channel the video goes to, the
// daemon's rule picks the voice of a narration, and the person says yes to a paid voice, whoever picked it. The real CLI
// and a real daemon with the fake speech providers; channels and voices are made up.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { piAgentActionLabel, piCliActivity } from "@fishcut/core/agent";
import type { Channel } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import {
	isChannelNumbersCall,
	type ProductionApprovalRequest,
	productionCliHelp,
	runProductionCli,
} from "../src/pi-production-cli.ts";
import type { Project } from "../src/project.ts";

type Answer = { ok: boolean; code?: string } & Record<string, unknown>;
const root = realpathSync(mkdtempSync("/tmp/fc-pi-voice-"));
const modules = process.env.FISHCUT_PROVIDER_MODULES;
let daemon: Daemon;
let project: Project;

const run = (
	argv: readonly string[],
	confirmPaid?: (request: ProductionApprovalRequest) => Promise<boolean>,
	{
		onThisComputer = true,
		ownVideo = true,
		stdin = undefined as string | undefined,
	} = {},
) =>
	runProductionCli(
		project,
		daemon.socketPath,
		argv,
		undefined,
		stdin,
		confirmPaid,
		onThisComputer,
		() => ownVideo,
	) as Promise<Answer>;
const narrate = (
	params: object,
	confirmPaid?: Parameters<typeof run>[1],
	...rest: string[]
) =>
	run(
		["speech", "synthesize", "--params", JSON.stringify(params), ...rest],
		confirmPaid,
	);
const pick = (ref: string) => run(["publish", "channel", ref]);
const channel = (
	id: string,
	name: string,
	description: string,
	voicePreset: string,
): Channel => ({
	id,
	platform: "youtube",
	name,
	createdAt: "2026-12-01T00:00:00Z",
	profile: { description, fetchedAt: "2026-12-01T00:00:00Z" },
	defaults: { voicePreset },
});

beforeAll(async () => {
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = Daemon.launch({
		dataDir: join(root, "workspace"),
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	project = daemon.projects.open(join(root, "project"), {
		create: true,
		name: "두부 요리",
	}).project;
	project.apply({
		commands: [
			{
				type: "script.set",
				params: { lines: [{ id: "l1", text: "첫 번째 줄입니다" }] },
			},
		],
		actor: "human",
		label: "Fixture",
	});
	for (const [id, model, voice] of [
		["my.y", "fake-tts-model", "y"],
		["my.paid", "paid-text_to_speech", "x"],
	]) {
		const saved = await fetch("http://localhost/api/voice-presets", {
			method: "POST",
			body: JSON.stringify({
				id,
				label: id,
				model,
				voice,
				language: "ko",
				rate: 6,
			}),
			unix: daemon.socketPath,
		} as RequestInit);
		expect(saved.status).toBe(200);
	}
	for (const c of [
		channel(
			"ch_ko",
			"두부랩 한국",
			"한국어 요리 https://example.com/a",
			"my.y",
		),
		channel("ch_paid", "Dubu Lab", "cooking in English", "my.paid"),
	])
		daemon.publisher.store.saveChannel(c);
	// the stages a narration needs, the script's approval as the person's own terminal records it
	for (const [stage, note] of [
		["facts", "facts.md"],
		["plan_research", "plan.md"],
		["hook_cta_research", "hook-cta.md"],
		["script_listener_check", "review_1.md"],
	] as const) {
		writeFileSync(join(project.dir, note), `${stage}\n`);
		expect(
			await run(["stage", "done", stage, "--evidence", note]),
		).toMatchObject({ ok: true });
	}
	writeFileSync(join(project.dir, "script.txt"), "첫 번째 줄입니다\n");
	const approval = Bun.spawnSync([
		process.execPath,
		join(import.meta.dir, "../../cli/main.ts"),
		...["stage", "approve", "script_approval", "--script", "script.txt"],
		...["--quote", "좋아요", "--project", project.dir, "--json"],
	]);
	expect(approval.exitCode).toBe(0);
}, 60_000);
afterAll(async () => {
	await daemon.stop();
	if (modules === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = modules;
	rmSync(root, { recursive: true, force: true });
});

test("the chat sees the channels by what each says of itself, and picks one by name or id", async () => {
	expect(await run(["publish", "channel"])).toEqual({
		ok: true,
		picked: false,
		channel: null,
		channels: [
			{
				id: "ch_ko",
				platform: "youtube",
				name: "두부랩 한국",
				description: "한국어 요리 [link]",
				voice_preset: "my.y",
			},
			{
				id: "ch_paid",
				platform: "youtube",
				name: "Dubu Lab",
				description: "cooking in English",
				voice_preset: "my.paid",
			},
		],
	});
	expect(await pick("두부랩 한국")).toMatchObject({
		ok: true,
		picked: true,
		channel: "ch_ko",
	});
	const { store } = daemon.publisher;
	expect(store.videoChannel(project.dir).channel?.id).toBe("ch_ko");
	expect(await pick("none")).toMatchObject({ picked: true, channel: null });
	expect(store.videoChannel(project.dir)).toEqual({ picked: true });
	expect(await pick("nobody")).toMatchObject({ ok: false, code: "no_channel" });
	expect(await run(["publish", "channel", "ch_ko", "ch_paid"])).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
}, 30_000);

test("a phone's conversation has it too, one about someone else's video does not", async () => {
	const usage = "publish channel [<channel or none>]";
	for (const [onThisComputer, ownVideo] of [
		[true, true],
		[false, true],
	] as const) {
		expect(productionCliHelp(onThisComputer, ownVideo).split("\n")).toContain(
			usage,
		);
		expect(
			await run(["publish", "channel"], undefined, {
				onThisComputer,
				ownVideo,
			}),
		).toMatchObject({ ok: true });
	}
	for (const onThisComputer of [true, false]) {
		expect(productionCliHelp(onThisComputer, false)).not.toContain(
			"publish channel",
		);
		expect(
			await run(["publish", "channel"], undefined, {
				onThisComputer,
				ownVideo: false,
			}),
		).toMatchObject({ ok: false, code: "production_cli_error" });
	}
	const argv = ["publish", "channel", "ch_ko"];
	// a later turn of a phone keeps what this one answered: it tells no numbers
	expect(isChannelNumbersCall(argv)).toBe(false);
	expect(piCliActivity(argv)).toBe("video_channel");
	expect(
		piAgentActionLabel({ tool: "fishcut_cli", operation: "video_channel" }),
	).toBe("올릴 채널 정하기");
}, 30_000);

test("a narration that names no voice is read by the voice of the video's channel", async () => {
	await pick("ch_ko");
	const made = await narrate({}, undefined, "--wait");
	expect(made).toMatchObject({
		ok: true,
		job: { status: "done", result: { voice_from: "channel" } },
	});
	const segment = project.doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.kind === "audio");
	const asset = project.doc.assets.find((a) => a.id === segment?.asset_id);
	expect(asset?.provenance?.params).toMatchObject({
		model: "fake-tts-model",
		voice: { mode: "preset", name: "y" },
		rate: 6,
		voice_from: "channel",
	});
	// a voice the person asked the chat for is the one that reads
	const other = await narrate(
		{ model: "fake-tts-model", voice: "x", segment_id: segment?.id },
		undefined,
		"--wait",
	);
	expect(other).toMatchObject({
		job: { status: "done", result: { voice_from: "video" } },
	});
}, 60_000);

test("a paid voice asks the person, whether the chat named it or it came with the channel", async () => {
	await pick("ch_paid");
	const paid = "paid-text_to_speech";
	const asked: ProductionApprovalRequest[] = [];
	const says =
		(answer: boolean) => async (request: ProductionApprovalRequest) => {
			asked.push(request);
			return answer;
		};
	const submit = spyOn(daemon.jobs, "submit");
	try {
		for (const [i, named] of [
			{},
			{ model: paid },
			{ preset: "my.paid" },
		].entries()) {
			// beside the narration the test before left
			const params = { ...named, at_us: (i + 1) * 60_000_000 };
			asked.length = 0;
			submit.mockClear();
			expect(await narrate(params)).toMatchObject({
				ok: false,
				code: "paid_confirmation_required",
				model: paid,
			});
			expect(await narrate(params, says(false))).toMatchObject({
				ok: false,
				code: "paid_confirmation_declined",
			});
			expect(submit).not.toHaveBeenCalled();
			const sent = await narrate(params, says(true), "--wait");
			// the fixture's paid provider makes nothing: what counts is that it was asked once, after the yes
			expect(sent).toHaveProperty("job.type", "speech.synthesize");
			expect(asked).toEqual([
				expect.objectContaining({
					model: paid,
					operation: "speech.synthesize",
				}),
				expect.objectContaining({
					model: paid,
					operation: "speech.synthesize",
				}),
			]);
			expect(submit).toHaveBeenCalledTimes(1);
			// the model the person said yes to is the one the job is held to
			expect(submit.mock.calls[0]?.[2]).toMatchObject({
				model: paid,
				language: "ko",
			});
			// that yes is the workroom's own: the job is not told of one
			expect(submit.mock.calls[0]?.[2]).not.toHaveProperty("confirm_paid");
		}
	} finally {
		submit.mockRestore();
	}
}, 60_000);

test("what the daemon says of the voice reaches the chat", async () => {
	expect(await narrate({ preset: "my.nobody" })).toMatchObject({
		ok: false,
		code: "bad_params",
		reason: expect.stringContaining("my.y"),
	});
	expect(await narrate({ style: "nobody" })).toMatchObject({
		ok: false,
		code: "bad_params",
		reason: expect.stringContaining("dev-demo"),
	});
	// the channel's voice is gone from this computer
	const [first] = daemon.publisher.store.state().channels;
	daemon.publisher.store.saveChannel({
		...(first as Channel),
		defaults: { voicePreset: "my.gone" },
	});
	await pick("ch_ko");
	expect(await narrate({})).toMatchObject({
		ok: false,
		code: "voice_preset_missing",
		reason: expect.stringContaining("두부랩 한국"),
	});
	// the note of a narration the channel's voice did not read
	const note = "no channel is picked for this video";
	const submit = spyOn(daemon.jobs, "submit").mockImplementation(
		(p, type) =>
			({
				id: "job_fixture",
				type,
				project_id: p.id,
				status: "done",
				progress: 1,
				result: { voice_from: "style", voice_note: note },
				error: null,
				failure: null,
				notes: [],
				message: null,
				created_at: "",
				finished_at: null,
			}) as never,
	);
	try {
		expect(
			await narrate({ model: "fake-tts-model", voice: "x" }),
		).toMatchObject({
			job: { result: { voice_from: "style", voice_note: note } },
		});
	} finally {
		submit.mockRestore();
	}
}, 60_000);
