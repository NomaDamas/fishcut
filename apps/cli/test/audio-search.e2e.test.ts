// 소리 검색 through the real daemon and CLI: `audio-search sources`, `audio-search <query>` and
// `job audio_search.fetch`, against the local fake Openverse/Freesound (packages/core/providers/test/fake-audio-search.ts).
// FISHCUT_API_FAKE_ONLY=1 refuses any other address and keys live in a memory store, so no real service is called.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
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
	root = tempDir("fc-audio-search.");
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_OPENVERSE: fake.base,
		FISHCUT_API_BASE_FREESOUND: fake.base,
		FISHCUT_API_BASE_COVERR_AUDIO: fake.base,
		FISHCUT_KEY_STORE: "memory",
	});
	project = join(root, "short");
});
afterAll(async () => {
	await daemon?.stop();
	fake.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);

describe("audio-search", () => {
	test("sources, a default search (every allowed license), a CC BY search, a refused license", async () => {
		const sources = await run(["audio-search", "sources"]);
		expect(sources.code).toBe(0);
		expect(sources.stdout).toContain("openverse    default, no key");
		expect(sources.stdout).toContain(
			"freesound    needs a key (FREESOUND_API_KEY) https://freesound.org/apiv2/apply/",
		);
		const found = await run(["audio-search", "whoosh", "--json"]);
		expect(found.code).toBe(0);
		expect(
			found.json.items.map((i: { license_id: string }) => i.license_id),
		).toEqual(["CC0-1.0", "CC0-1.0", "CC0-1.0", "CC-BY-4.0"]);
		const human = await run([
			"audio-search",
			"whoosh",
			"--params",
			'{"kind":"sfx","licenses":["by"]}',
		]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("CC BY 4.0");
		const refused = await run([
			"audio-search",
			"whoosh",
			"--params",
			'{"licenses":["by-nc"]}',
		]);
		expect(refused.code).not.toBe(0);
		expect(refused.stderr + refused.stdout).toContain("bad_params");
	});

	test("job audio_search.fetch puts the result in the project with its 출처 기록", async () => {
		await run(["create", project]);
		const found = await run(["audio-search", "whoosh", "--json"]);
		const item = found.json.items[0];
		const job = await run([
			"job",
			"audio_search.fetch",
			"--params",
			JSON.stringify({ source: "openverse", id: item.id }),
			"--wait",
			"--json",
		]);
		expect(job.code).toBe(0);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const asset = doc.assets.find(
			(a: { id: string }) => a.id === job.json.job.result.asset_id,
		);
		expect(asset.provenance.params).toMatchObject({
			source: "openverse",
			source_id: item.id,
			license_id: "CC0-1.0",
			author: item.author,
			source_url: item.source_url,
		});
	}, 30000);
});

// covers(command): online-coverr-music
describe("audio-search with Coverr music (#1270)", () => {
	test("off without a key; with the key the tracks are non-commercial and a fetch keeps the 출처 기록", async () => {
		const before = await run(["audio-search", "sources"]);
		expect(before.stdout).toContain(
			"coverr-audio needs a key (COVERR_API_KEY) https://api.coverr.co/docs/auth/",
		);
		const none = await run([
			"audio-search",
			"ambient",
			"--params",
			'{"source":"coverr-audio"}',
		]);
		expect(none.code).not.toBe(0);
		expect(none.stderr + none.stdout).toContain("key_missing");
		const saved = await cli(daemon.dataDir, ["keys", "set", "COVERR_API_KEY"], {
			stdin: "test-coverr-key-0123456789\n",
		});
		expect(saved.code).toBe(0);
		const found = await run([
			"audio-search",
			"ambient",
			"--params",
			'{"source":"coverr-audio","kind":"bgm"}',
			"--json",
		]);
		expect(found.code).toBe(0);
		expect(
			found.json.items.map(
				(i: {
					id: string;
					license_group: string;
					license_condition: string;
				}) => [i.id, i.license_group, i.license_condition],
			),
		).toEqual([
			["gpIAc9b7pk", "nc", "비상업 이용만"],
			["Qm3xT8vLd2", "nc", "비상업 이용만"],
		]);
		await run(["create", project]);
		const job = await run([
			"job",
			"audio_search.fetch",
			"--params",
			JSON.stringify({ source: "coverr-audio", id: "gpIAc9b7pk" }),
			"--wait",
			"--json",
		]);
		expect(job.code).toBe(0);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const asset = doc.assets.find(
			(a: { id: string }) => a.id === job.json.job.result.asset_id,
		);
		expect(asset.provenance.params).toMatchObject({
			source: "coverr-audio",
			source_id: "gpIAc9b7pk",
			license_id: "LicenseRef-Coverr-API",
		});
	}, 30000);
});
