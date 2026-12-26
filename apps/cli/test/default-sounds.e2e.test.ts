// 기본 소리 (#2812), the command side: on a machine with no sounds and no key, `job frame.default_sound` lays the title
// card's sound and the music of a letterbox video through the real daemon and CLI, each fetched once from a pinned list
// that points at the local fake Openverse (packages/core/providers/test/fake-audio-search.ts); `apply frame.set_bgm`
// fits the music to a video that got longer and takes a sound of the person's own. FISHCUT_API_FAKE_ONLY=1 refuses any
// other address. The screen side is apps/web/test/default-sounds.e2e.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { endOf, type VideoDocument } from "@fishcut/core/document";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let fake: FakeAudioSearch;
let project: string;
const TONE = toneWav(4);

const pin = (id: string, kind: string, default_for: string, title: string) => ({
	id,
	kind,
	default_for,
	use_for: ["test"],
	source: "openverse",
	source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
	via: "wikimedia_audio",
	sha256: createHash("sha256").update(TONE).digest("hex"),
	bytes: TONE.length,
	duration_ms: 4000,
	license_id: "CC0-1.0",
	license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
	title,
	author: "Test Author",
	source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
});

beforeAll(async () => {
	fake = startFakeAudioSearch();
	fake.wav = TONE;
	root = tempDir("fc-default-sounds.");
	const list = join(root, "starter.json");
	writeFileSync(
		list,
		JSON.stringify({
			sounds: [
				pin("starter_bgm_test", "bgm", "bgm", "Test Song"),
				pin("starter_sfx_test", "sfx", "card_sfx", "Test Chime"),
			],
		}),
	);
	const empty = join(root, "no-library");
	mkdirSync(empty);
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_OPENVERSE: fake.base,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_STARTER_SOUNDS: list,
		FISHCUT_LIBRARY_AUDIO_DIR: empty,
	});
	project = join(root, "short");
	await cli(daemon.dataDir, ["create", project, "--frame", "letterbox"]);
});
afterAll(async () => {
	await daemon?.stop();
	fake.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const apply = (commands: object | object[]) =>
	run(["apply", JSON.stringify(commands)]);
const lay = (role: string) =>
	run([
		"job",
		"frame.default_sound",
		"--params",
		JSON.stringify({ role }),
		"--wait",
		"--json",
	]);
const doc = (): VideoDocument =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const on = (track: string) =>
	doc().tracks.find((t) => t.id === track)?.segments ?? [];
const ends = () => on("trk_bgm").map((s) => [s.at_us, endOf(s)]);

/** The narration's place until its end: what the music runs to. */
const voice = (id: string, at_us: number, duration_us: number) => ({
	type: "segment.add",
	params: {
		track_id: "trk_narration",
		id,
		at_us,
		duration_us,
		asset: {
			kind: "placeholder",
			props: { for_kind: "audio" },
			provenance: { provider: "import", recipe_hash: "d".repeat(64) },
		},
	},
});

// covers(command): default-sound
describe("기본 소리", () => {
	test("both sounds are laid without a key; the music follows a longer video and gives way to a chosen one", async () => {
		// the title is not placed yet: said at once, nothing fetched
		const early = await lay("card_sfx");
		expect(early.code).not.toBe(0);
		expect(early.stdout + early.stderr).toContain("frame.set_title");
		expect(fake.requests).toEqual([]);

		const made = await apply([
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "터미널 하나로 끝내는 영상 편집" },
						{ id: "l2", text: "명령 한 줄이면 다 바뀜" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로", "끝내는 영상 편집"],
				},
			},
			voice("seg_voice", 0, 10_000_000),
		]);
		expect(made.stderr).toBe("");
		expect(made.code).toBe(0);

		const chime = await lay("card_sfx");
		expect(chime.code).toBe(0);
		expect(chime.json.job.result).toMatchObject({
			sound: { id: "starter_sfx_test", name: "Test Chime" },
			fetched: true,
		});
		expect(on("trk_sfx")).toMatchObject([
			{
				id: "seg_card_sfx",
				anchors: { start: { word_id: "l1.w1", offset_us: 600_000 } },
			},
		]);

		const music = await lay("bgm");
		expect(music.code).toBe(0);
		expect(ends()).toEqual([
			[0, 4_000_000],
			[4_000_000, 8_000_000],
			[8_000_000, 10_000_000],
		]);
		const song = doc().assets.find((a) => a.id === on("trk_bgm")[0]?.asset_id);
		expect(song).toMatchObject({
			name: "Test Song",
			provenance: { params: { license_id: "CC0-1.0" } },
		});

		// the video got longer: the same command without a sound fits what is there
		expect((await apply(voice("seg_more", 10_000_000, 3_000_000))).code).toBe(
			0,
		);
		const fitted = await apply({
			type: "frame.set_bgm",
			params: { frame: "letterbox" },
		});
		expect(fitted.code).toBe(0);
		expect(ends().at(-1)).toEqual([12_000_000, 13_000_000]);

		// a sound the person chose takes its place, by the id a fetch answers
		fake.wav = toneWav(20);
		const found = await run([
			"audio-search",
			"whoosh",
			"--params",
			'{"kind":"sfx"}',
			"--json",
		]);
		const got = await run([
			"job",
			"audio_search.fetch",
			"--params",
			JSON.stringify({ source: "openverse", id: found.json.items[0].id }),
			"--wait",
			"--json",
		]);
		const asset_id = got.json.job.result.asset_id as string;
		const own = await apply({
			type: "frame.set_bgm",
			params: { frame: "letterbox", asset_id },
		});
		expect(own.code).toBe(0);
		expect(ends()).toEqual([[0, 13_000_000]]);
		expect(on("trk_bgm")[0]?.asset_id).toBe(asset_id);
	}, 60_000);

	test("the help names the job", async () => {
		const help = await cli(daemon.dataDir, ["--help"]);
		expect(help.stdout).toContain("job frame.default_sound");
	});
});
