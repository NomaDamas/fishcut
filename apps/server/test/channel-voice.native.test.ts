// 채널의 기본 목소리 (#2290) through a real daemon with the fake speech providers: the video's channel over
// `/publishing/channel`, `/speech/voice`, what `speech.synthesize` reads with and keeps, the paid voice nobody named, and
// a preset that a channel uses. The rule by itself: channel-voice.test.ts. Channels and voices are made up.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import type { Channel } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import type { Job } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";
import { publishJobTypes } from "../src/publishing/publishing.ts";

const channel = (id: string, name: string): Channel => ({
	id,
	platform: "youtube",
	name,
	createdAt: "2026-12-01T00:00:00Z",
});
let root: string;
let daemon: Daemon;
let projectId: string;
let projectDir: string;
const previous = process.env.FISHCUT_PROVIDER_MODULES;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
type Answer = { status: number; body: any };
async function call(
	path: string,
	body?: unknown,
	method?: string,
): Promise<Answer> {
	const res = await fetch(`http://localhost${path}`, {
		method: method ?? (body === undefined ? "GET" : "POST"),
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
const p = (tail = "") => `/api/projects/${projectId}${tail}`;
const pick = (ref: string | null) =>
	call(p("/publishing/channel"), { channel: ref });
const setVoice = (ref: string, voice_preset: string | null) =>
	call(`/api/publishing/channels/${encodeURIComponent(ref)}/defaults`, {
		voice_preset,
	});
const voice = async (query = "") =>
	(await call(p(`/speech/voice${query}`))).body;
const start = (type: string, params: object) =>
	call(p("/jobs"), { type, params });
async function run(type: string, params: object) {
	const started = await start(type, params);
	expect(started.status).toBe(200);
	return (await call(`/api/jobs/${started.body.job.id}?wait=30`)).body.job;
}
/** The provenance of the asset a finished narration made. */
async function madeWith(assetId: string) {
	const { doc } = (await call(p())).body;
	return doc.assets.find((a: { id: string }) => a.id === assetId).provenance
		.params;
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "fc-channel-voice."));
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectDir = join(root, "project");
	projectId = (
		await call("/api/projects/open", { path: projectDir, create: true })
	).body.project.id;
	await call(p("/apply"), {
		commands: [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 번째 줄입니다" },
						{ id: "l2", text: "두리의 대사입니다", speaker: "duri" },
					],
				},
			},
		],
	});
	for (const c of [
		channel("ch_ko", "두부랩 한국"),
		channel("ch_en", "Dubu Lab"),
	])
		daemon.publisher.store.saveChannel(c);
	const mine = { language: "ko", model: "fake-tts-model", rate: 6 };
	await call("/api/voice-presets", {
		...mine,
		id: "my.y",
		label: "두부 목소리",
		voice: "y",
	});
	await call("/api/voice-presets", {
		...mine,
		id: "my.paid",
		label: "유료 목소리",
		model: "paid-text_to_speech",
		voice: "x",
	});
});
afterAll(async () => {
	await daemon.stop();
	if (previous === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previous;
	rmSync(root, { recursive: true, force: true });
});

test("a video starts without a channel, takes one by name or id, and says none when it goes to none", async () => {
	const first = (await call(p("/publishing/channel"))).body;
	expect(first).toMatchObject({
		picked: false,
		channel: null,
		suggested: null,
	});
	expect(first.channels).toEqual([
		{
			id: "ch_ko",
			platform: "youtube",
			name: "두부랩 한국",
			description: null,
			voice_preset: null,
		},
		expect.objectContaining({ id: "ch_en" }),
	]);
	expect((await pick("두부랩 한국")).body).toMatchObject({
		picked: true,
		channel: "ch_ko",
	});
	expect((await pick("ch_en")).body.channel).toBe("ch_en");
	expect((await pick(null)).body).toMatchObject({
		picked: true,
		channel: null,
	});
	expect((await pick("nobody")).body.error.code).toBe("no_channel");
	// an open window hears of a channel somebody else picked: the CLI, the AI workroom, another window
	const heard: unknown[] = [];
	const stop = daemon.projects
		.get(projectId)
		.subscribe(({ event, data }) => heard.push([event, data]));
	await pick("두부랩 한국");
	await call(p("/publishing/channel"));
	await pick("nobody");
	await pick(null);
	stop();
	expect(heard).toEqual([
		["video_channel", { channel: "ch_ko" }],
		["video_channel", { channel: null }],
	]);
	for (const wrong of [undefined, 3])
		expect(
			(await call(p("/publishing/channel"), { channel: wrong })).body.error
				.code,
		).toBe("bad_params");
});

test("the channel a screen shows first is the one picked last for a video in the same language (#2944)", async () => {
	const video = async (name: string, frame?: string, style?: string) => {
		const { project } = (
			await call("/api/projects/open", { path: join(root, name), create: true })
		).body;
		const at = `/api/projects/${project.id}`;
		if (frame)
			await call(`${at}/apply`, {
				commands: [{ type: "frame.apply", params: { frame, style } }],
			});
		return async (channel?: string) =>
			(
				await call(
					`${at}/publishing/channel`,
					channel === undefined ? undefined : { channel },
				)
			).body;
	};
	const korean = (name: string) => video(name, "letterbox", "dev-demo");
	const english = (name: string) => video(name, "fullscreen", "hey-claude");
	const first = await korean("ko-1");
	expect(await first("ch_ko")).toMatchObject({
		channel: "ch_ko",
		suggested: null,
	});
	expect((await (await english("en-1"))()).suggested).toBeNull();
	await (await english("en-2"))("ch_en");
	// a video made elsewhere and only published here says no language: it speaks for its own kind and no other
	await (await video("plain-1"))("ch_en");
	const next = await korean("ko-2");
	expect(await next()).toMatchObject({ picked: false, suggested: "ch_ko" });
	await next("ch_en");
	await first("ch_ko");
	expect((await (await english("en-3"))()).suggested).toBe("ch_en");
	expect((await (await video("plain-2"))()).suggested).toBe("ch_en");
	expect((await (await korean("ko-3"))()).suggested).toBe("ch_ko");
});

test("a channel's voice is a preset this computer has", async () => {
	expect((await setVoice("ch_ko", "my.nobody")).body.error).toMatchObject({
		code: "bad_params",
		message: expect.stringContaining("my.y"),
	});
	expect((await setVoice("ch_ko", "my.y")).body.defaults).toEqual({
		voicePreset: "my.y",
	});
});

test("the answer tells the voice and why, for the video's channel or for one it asks about", async () => {
	await pick(null);
	expect(await voice()).toMatchObject({
		voice_from: "model",
		channel: null,
		note: expect.stringContaining("no channel is picked"),
	});
	expect(await voice("?channel=ch_ko")).toEqual({
		ok: true,
		language: "ko",
		voice_from: "channel",
		preset: { id: "my.y", label: "두부 목소리" },
		model: "fake-tts-model",
		voice: { mode: "preset", name: "y" },
		rate: 6,
		paid: false,
		channel: {
			id: "ch_ko",
			platform: "youtube",
			name: "두부랩 한국",
			unused: null,
		},
	});
	// asking changed nothing
	expect((await call(p("/publishing/channel"))).body.channel).toBeNull();
	await pick("ch_ko");
	expect((await voice()).voice_from).toBe("channel");
	expect((await voice("?channel=")).channel).toBeNull();
	expect(await voice("?channel=ch_en")).toMatchObject({
		channel: { unused: "unset" },
		note: expect.stringContaining('"Dubu Lab" has no default voice'),
	});
	expect(await voice("?language=en")).toMatchObject({
		channel: { unused: "language" },
		note: expect.stringContaining("does not speak en"),
	});
	const named = await voice("?model=fake-tts-model&voice=x&rate=9");
	expect(named).toMatchObject({ voice_from: "video", rate: 9 });
	expect(named).not.toHaveProperty("note");
	expect((await voice("?channel=nobody")).error.code).toBe("no_channel");
	expect((await voice("?line_ids=l1")).error.code).toBe("bad_params");
});

test("a narration nobody named a voice for is read by the channel's, and keeps that it was", async () => {
	await pick("ch_ko");
	const made = await run("speech.synthesize", { language: "ko" });
	expect(made.status).toBe("done");
	expect(made.result.voice_from).toBe("channel");
	expect(made.result).not.toHaveProperty("voice_note");
	expect(await madeWith(made.result.asset_id)).toMatchObject({
		voice: { mode: "preset", name: "y" },
		rate: 6,
		voice_from: "channel",
	});
	// the same voice named is the same file: nothing is read, or paid, again
	const same = await run("speech.synthesize", {
		preset: "my.y",
		segment_id: made.result.segment_id,
	});
	expect(same.result).toMatchObject({
		path: made.result.path,
		synthesized: 0,
		voice_from: "video",
	});
	// a video that goes to no channel is not, and its answer says so
	await pick(null);
	const none = await run("speech.synthesize", {
		model: "fake-tts-model",
		voice: "x",
		segment_id: made.result.segment_id,
	});
	expect(none.result.voice_from).toBe("video");
	await call(p("/undo"), {});
});

test("a paid voice that came with the channel is not called without a yes", async () => {
	await setVoice("ch_en", "my.paid");
	await pick("ch_en");
	const before = (await call(p())).body.project.revision;
	const refused = await start("speech.synthesize", {});
	expect(refused.body.error).toMatchObject({
		code: "paid_confirmation_required",
		message: expect.stringContaining('"Dubu Lab"'),
	});
	expect(refused.body.error.details.estimate).toBeDefined();
	// nothing was placed for it
	expect((await call(p())).body.project.revision).toBe(before);
	expect(
		(await start("speech.synthesize", { confirm_paid: "yes" })).body.error.code,
	).toBe("bad_params");
	// the sample asks the same way, as it did
	expect((await start("speech.sample", {})).body.error.code).toBe(
		"paid_confirmation_required",
	);
	// lines that only a speaker's own voice reads call no paid one
	const spoken = {
		line_ids: ["l2"],
		speakers: { duri: { model: "fake-tts-model", voice: "x" } },
	};
	// said yes, or named by the caller (#1724): the call is made
	for (const [i, params] of [
		{ confirm_paid: true },
		{ model: "paid-text_to_speech" },
		{ preset: "my.paid" },
		spoken,
	].entries()) {
		const started = await start("speech.synthesize", {
			...params,
			at_us: (i + 1) * 60_000_000,
		});
		expect(started.status).toBe(200);
		await call(`/api/jobs/${started.body.job.id}?wait=30`);
	}
});

test("a preset that a channel uses is not removed", async () => {
	const refused = await call("/api/voice-presets/my.y", undefined, "DELETE");
	expect(refused.body.error).toMatchObject({
		code: "voice_preset_in_use",
		message: expect.stringContaining('"두부랩 한국"'),
	});
	await setVoice("ch_ko", null);
	expect(
		(await call("/api/voice-presets/my.y", undefined, "DELETE")).status,
	).toBe(200);
});

test("the first channel a video was sent to is the video's, a picked one stays, and what was not sent leaves none", () => {
	const { publisher } = daemon;
	const upload = publishJobTypes(publisher).find(
		(t) => t.type === "publish.upload",
	);
	const at = (name: string) => {
		const dir = join(root, name);
		mkdirSync(join(dir, "exports"), { recursive: true });
		writeFileSync(join(dir, "exports", "short.mp4"), "render");
		return {
			dir,
			doc: { assets: [], tracks: [] },
			emit: (event: string, data: unknown) => heard.push([event, data]),
		} as unknown as Project;
	};
	const heard: unknown[] = [];
	/** Starts an upload; the answer ends it with the record's status and gives the job's notes. */
	const send = (project: Project, ref: string) => {
		const prepared = upload?.prepare(
			project,
			{ channel: ref, file: "exports/short.mp4", approval: "a".repeat(64) },
			{ local: true },
		);
		if (prepared?.requiresOpenProject !== false) throw new Error("no upload");
		const { project: folder, channel_id, approval } = prepared.worker;
		return (status = "complete") => {
			const result = {
				record: {
					id: "pub_1",
					status,
					project: folder,
					channelId: channel_id,
					approval,
				},
			} as Json;
			const job = { notes: [] as string[] };
			expect(prepared.finish(undefined, result, job as unknown as Job)).toBe(
				result,
			);
			return job.notes;
		};
	};
	const video = at("sent");
	const shownFirst = () =>
		["ko", undefined].map((l) => publisher.store.suggestedChannel(l)?.id);
	for (const status of ["failed", "uncertain"]) send(video, "ch_ko")(status);
	expect(publisher.store.videoChannel(video.dir).picked).toBe(false);
	expect(heard).toEqual([]);
	send(video, "ch_en")();
	send(video, "ch_ko")();
	expect(publisher.store.videoChannel(video.dir).channel?.id).toBe("ch_en");
	// this video says no language, so the channel of the Korean ones stays (#2944)
	expect(shownFirst()).toEqual(["ch_ko", "ch_en"]);
	expect(heard).toEqual([["video_channel", { channel: "ch_en" }]]);
	const none = at("none");
	publisher.store.pickVideoChannel(none.dir, undefined, undefined);
	send(none, "ch_ko")();
	expect(publisher.store.videoChannel(none.dir)).toEqual({ picked: true });
	// a video that is out stays out, whatever became of the state file meanwhile
	const end = send(at("unkept"), "ch_ko");
	const state = join(root, "data", "publishing", "state.json");
	const kept = readFileSync(state, "utf8");
	writeFileSync(state, "{");
	expect(end()).toEqual([
		expect.stringContaining("could not keep the channel for this video"),
	]);
	writeFileSync(state, kept);
});

test("publishing data that cannot be read says so instead of reading with another voice", async () => {
	writeFileSync(join(root, "data", "publishing", "state.json"), "{");
	expect((await start("speech.synthesize", {})).body.error.code).toBe(
		"storage_unavailable",
	);
	expect((await voice()).error.code).toBe("storage_unavailable");
});
