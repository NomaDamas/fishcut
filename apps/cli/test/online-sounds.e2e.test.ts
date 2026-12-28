// The command side of the sound panel's 온라인 view and 기본 소리 묶음 (#1225), through the real daemon and CLI against the
// local fake Openverse (packages/core/providers/test/fake-audio-search.ts): a search result fetched and placed on an
// audio track as an agent would, and the pinned CC0 sounds taken into 내 라이브러리 with `job library.install_starter`
// and read back with `starter-sounds`. FISHCUT_API_FAKE_ONLY=1 refuses any other address; keys live in memory.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

beforeAll(async () => {
	fake = startFakeAudioSearch();
	root = tempDir("fc-online-sounds.");
	const list = join(root, "starter.json");
	writeFileSync(
		list,
		JSON.stringify({
			sounds: [
				{
					id: "starter_bgm_sonata",
					kind: "bgm",
					use_for: ["cinematic"],
					source: "openverse",
					source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
					via: "wikimedia_audio",
					sha256: createHash("sha256").update(toneWav()).digest("hex"),
					bytes: toneWav().length,
					duration_ms: 500,
					license_id: "CC0-1.0",
					license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
					title: "Piano Sonata",
					author: "Frederic Chopin",
					source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
				},
			],
		}),
	);
	const empty = join(root, "no-library");
	mkdirSync(empty);
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_OPENVERSE: fake.base,
		FISHCUT_API_BASE_FREESOUND: fake.base,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_STARTER_SOUNDS: list,
		FISHCUT_LIBRARY_AUDIO_DIR: empty,
	});
	project = join(root, "short");
	await cli(daemon.dataDir, ["--project", project, "create", project]);
});
afterAll(async () => {
	await daemon?.stop();
	fake.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const doc = () =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));

// covers(command): online-sound-insert
describe("온라인: search, fetch, place", () => {
	test("a CC0 search result fetched with job audio_search.fetch goes on an audio track with its 출처 기록", async () => {
		const found = await run([
			"audio-search",
			"whoosh",
			"--params",
			'{"kind":"sfx"}',
			"--json",
		]);
		expect(found.code).toBe(0);
		const item = found.json.items[0];
		expect(item.license_id).toBe("CC0-1.0");
		const job = await run([
			"job",
			"audio_search.fetch",
			"--params",
			JSON.stringify({ source: "openverse", id: item.id }),
			"--wait",
			"--json",
		]);
		expect(job.code).toBe(0);
		const assetId = job.json.job.result.asset_id;
		const placed = await run([
			"apply",
			JSON.stringify({
				type: "segment.insert",
				params: { asset_id: assetId, at_us: 0, duration_us: 500_000 },
			}),
		]);
		expect(placed.code).toBe(0);
		const d = doc();
		const audio = d.tracks
			.filter((t: { type: string }) => t.type === "audio")
			.flatMap((t: { segments: { asset_id: string }[] }) => t.segments);
		expect(audio.map((s: { asset_id: string }) => s.asset_id)).toEqual([
			assetId,
		]);
		const asset = d.assets.find((a: { id: string }) => a.id === assetId);
		expect(asset.provenance.params).toMatchObject({
			source: "openverse",
			source_id: item.id,
			license_id: "CC0-1.0",
		});
	}, 30000);
});

// covers(command): starter-sounds
describe("기본 소리 묶음", () => {
	test("starter-sounds says what is here; job library.install_starter takes the pins; decline is kept", async () => {
		const before = await run(["starter-sounds", "--json"]);
		expect(before.code).toBe(0);
		expect(before.json).toMatchObject({
			answer: null,
			total: 1,
			installed: 0,
		});
		const human = await run(["starter-sounds"]);
		expect(human.stdout).toContain("기본 소리 묶음: 0/1 here");
		expect(human.stdout).toContain("job library.install_starter --wait");
		const job = await run([
			"job",
			"library.install_starter",
			"--wait",
			"--json",
		]);
		expect(job.code).toBe(0);
		expect(job.json.job.result).toMatchObject({
			added: 1,
			installed: 1,
			total: 1,
		});
		const after = await run(["starter-sounds", "--json"]);
		expect(after.json).toMatchObject({ answer: "installed", installed: 1 });
		const declined = await run(["starter-sounds", "decline", "--json"]);
		expect(declined.json.answer).toBe("declined");
		const bad = await run(["starter-sounds", "maybe"]);
		expect(bad.code).not.toBe(0);
	}, 30000);
});
