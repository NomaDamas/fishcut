// 올릴 채널 and a channel's 기본 목소리 (#2290) through the real CLI and daemon with the fake speech provider: `create
// --channel` in each way a video is made, `publish channel`, `publish defaults` with a voice preset, `speech voice`, and
// a narration that the channel's voice reads. The channels are made up and written into the data folder; no service.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-speech.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;

const channel = (id: string, name: string, description?: string) => ({
	id,
	platform: "youtube",
	name,
	createdAt: "2026-12-01T00:00:00Z",
	...(description
		? { profile: { description, fetchedAt: "2026-12-01T00:00:00Z" } }
		: {}),
});

beforeAll(async () => {
	root = tempDir("fc-channel-voice.");
	const publishing = join(root, "data", "publishing");
	mkdirSync(publishing, { recursive: true });
	writeFileSync(
		join(publishing, "state.json"),
		JSON.stringify({
			version: 1,
			channels: [
				channel("ch_ko", "두부랩 한국", "한국어로 올리는 채널"),
				channel("ch_en", "Dubu Lab"),
			],
			copies: {},
			copyHistory: {},
			selections: {},
		}),
	);
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
});
afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) => cli(daemon.dataDir, [...args, "--json"]);
const said = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const inProject = (args: string[], dir = project) =>
	cli(daemon.dataDir, ["--project", dir, ...args, "--json"]);
const channelOf = async (dir: string) =>
	(await inProject(["publish", "channel"], dir)).json;

describe("the channel a video goes to", () => {
	test("create --channel keeps it; one that is not there makes nothing", async () => {
		const nowhere = join(root, "nowhere");
		const refused = await run(["create", nowhere, "--channel", "nobody"]);
		expect(refused.code).toBe(1);
		expect(refused.json.error.code).toBe("no_channel");
		expect(existsSync(nowhere)).toBe(false);

		const made = await run(["create", project, "--channel", "두부랩 한국"]);
		expect(made.code, made.stderr + made.stdout).toBe(0);
		expect(made.json.video_channel).toBe("ch_ko");
		expect(await channelOf(project)).toMatchObject({
			picked: true,
			channel: "ch_ko",
		});
		// the next video is shown the channel picked last, and has none itself
		const next = join(root, "next");
		await run(["create", next]);
		expect(await channelOf(next)).toMatchObject({
			picked: false,
			channel: null,
			suggested: "ch_ko",
		});
		// one in a language no channel was picked for yet is shown none (#2944)
		const english = join(root, "english");
		await run([
			"create",
			english,
			...["--frame", "fullscreen", "--style", "hey-claude"],
		]);
		expect((await channelOf(english)).suggested).toBeNull();
		const opened = await run(["open", next, "--channel", "ch_en"]);
		expect(opened.json.error.code).toBe("usage");
	});

	test("create --channel with a frame and a style is remembered for the language of the style (#2944)", async () => {
		const start = async (name: string, ...flags: string[]) => {
			const dir = join(root, name);
			const made = await run(["create", dir, ...flags]);
			expect(made.code, made.stderr + made.stdout).toBe(0);
			return dir;
		};
		const korean = ["--frame", "letterbox", "--style", "dev-demo"];
		const english = ["--frame", "fullscreen", "--style", "hey-claude"];
		await start("en-1", ...english, "--channel", "ch_en");
		await start("ko-1", ...korean, "--channel", "ch_ko");
		const shownFirst = async (name: string, ...flags: string[]) =>
			(await channelOf(await start(name, ...flags))).suggested;
		expect(await shownFirst("en-2", ...english)).toBe("ch_en");
		expect(await shownFirst("ko-2", ...korean)).toBe("ch_ko");
	});

	test("a new edition goes where its original goes, a language version to the one that is named", async () => {
		// an edition is made of a video with something on its timeline
		await inProject([
			"apply",
			'{"type":"text.insert_combo","params":{"combo_id":"combo.headline","at_us":0}}',
		]);
		const edition = join(root, "edition");
		const copied = await run([
			"create",
			edition,
			"--from",
			project,
			"--edition",
		]);
		expect(copied.code, copied.stdout + copied.stderr).toBe(0);
		expect((await channelOf(edition)).channel).toBe("ch_ko");
		const other = join(root, "edition-en");
		await run([
			"create",
			other,
			"--from",
			project,
			"--edition",
			"--channel",
			"ch_en",
		]);
		expect((await channelOf(other)).channel).toBe("ch_en");

		const version = join(root, "version");
		await run(["create", version, "--from", project, "--lang", "en"]);
		expect((await channelOf(version)).picked).toBe(false);
		const named = join(root, "version-en");
		const made = await run([
			"create",
			named,
			"--from",
			project,
			"--lang",
			"en",
			"--channel",
			"Dubu Lab",
		]);
		expect(made.json.video_channel, made.stdout).toBe("ch_en");
	});

	test("publish channel shows the channels to pick from with their descriptions, and changes the pick", async () => {
		const shown = await said(["publish", "channel"]);
		expect(shown.stdout).toContain(
			"this video goes to: 두부랩 한국 (youtube, ch_ko)",
		);
		expect(shown.stdout).toContain("한국어로 올리는 채널");
		expect((await said(["publish", "channel", "none"])).stdout).toContain(
			"this video goes to: no channel",
		);
		expect(
			(await inProject(["publish", "channel", "nobody"])).json.error.code,
		).toBe("no_channel");
		await inProject(["publish", "channel", "ch_ko"]);
		expect((await channelOf(project)).channel).toBe("ch_ko");
	});
});

test("a channel's voice reads a narration that names none; speech voice says so before and the result after", async () => {
	await inProject([
		"apply",
		JSON.stringify([
			{
				type: "script.set",
				params: { lines: [{ id: "l1", text: "터미널 한 줄로 쓰는" }] },
			},
		]),
	]);
	await run([
		"voice-presets",
		"save",
		"my.tofu",
		"--params",
		JSON.stringify({
			language: "ko",
			model: "fake-tts-model",
			voice: "y",
			rate: 6,
		}),
	]);
	expect((await said(["speech", "voice"])).stdout).toContain(
		'the channel "두부랩 한국" has no default voice',
	);
	const set = await said([
		"publish",
		"defaults",
		"ch_ko",
		"--params",
		'{"voice_preset":"my.tofu"}',
	]);
	expect(set.stdout, set.stderr).toContain("voice_preset: my.tofu");
	expect((await said(["speech", "voice"])).stdout.trim()).toBe(
		'ko: fake-tts-model y (my.tofu), 6 syllables/s: the default voice of the channel "두부랩 한국"',
	);
	expect(
		(
			await inProject([
				"speech",
				"voice",
				"--params",
				'{"channel":"ch_en","rate":7}',
			])
		).json,
	).toMatchObject({ rate: 7, channel: { id: "ch_en", unused: "unset" } });

	const made = await inProject([
		"speech",
		"synthesize",
		"--wait",
		"--skip-stage-check",
	]);
	expect(made.code, made.stdout + made.stderr).toBe(0);
	expect(made.json.job.result).toMatchObject({ voice_from: "channel" });
	expect(
		(await run(["voice-presets", "remove", "my.tofu"])).json.error.code,
	).toBe("voice_preset_in_use");
}, 60_000);
