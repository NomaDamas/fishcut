// 사진과 영상 검색 through the real daemon and CLI: `visual-search sources`, `visual-search <query>` and
// `job visual_search.fetch`, against the local fake Openverse images / Wikimedia Commons / Pexels / Pixabay
// (packages/core/providers/test/fake-visual-search.ts). FISHCUT_API_FAKE_ONLY=1 refuses any other address and keys
// live in a memory store, so no real service is called.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	type FakeVisualSearch,
	startFakeVisualSearch,
} from "../../../packages/core/providers/test/fake-visual-search.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let fake: FakeVisualSearch;
let project: string;

beforeAll(async () => {
	fake = startFakeVisualSearch();
	root = tempDir("fc-visual-search.");
	const png = join(root, "still.png");
	Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=48x64",
		"-frames:v",
		"1",
		png,
	]);
	fake.files = { ...fake.files, image: new Uint8Array(readFileSync(png)) };
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_OPENVERSE_IMAGES: fake.base,
		FISHCUT_API_BASE_WIKIMEDIA_COMMONS: fake.base,
		FISHCUT_API_BASE_PEXELS: fake.base,
		FISHCUT_API_BASE_PIXABAY: fake.base,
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

describe("visual-search", () => {
	test("sources, a default search, a CC BY search on Wikimedia Commons, a refused license and a missing key", async () => {
		const sources = await run(["visual-search", "sources"]);
		expect(sources.code).toBe(0);
		expect(sources.stdout).toContain("openverse-images");
		expect(sources.stdout).toContain("default, no key");
		expect(sources.stdout).toContain(
			"needs a key (PEXELS_API_KEY) https://www.pexels.com/api/",
		);
		const found = await run(["visual-search", "street", "--json"]);
		expect(found.code).toBe(0);
		expect(found.json.source).toBe("openverse-images");
		expect(found.json.items.length).toBe(4);
		const human = await run([
			"visual-search",
			"street",
			"--params",
			'{"source":"wikimedia-commons","licenses":["cc0","by"]}',
		]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("CC BY 4.0");
		const refused = await run([
			"visual-search",
			"street",
			"--params",
			'{"licenses":["by-nc"]}',
		]);
		expect(refused.code).not.toBe(0);
		expect(refused.stderr + refused.stdout).toContain("bad_params");
		const nokey = await run([
			"visual-search",
			"street",
			"--params",
			'{"source":"pexels"}',
		]);
		expect(nokey.code).not.toBe(0);
		expect(nokey.stderr + nokey.stdout).toContain("key_missing");
	});

	// covers(command): visual-search
	test("job visual_search.fetch puts the picture in the project with its 출처 기록", async () => {
		await run(["create", project]);
		const item = (await run(["visual-search", "street", "--json"])).json
			.items[0];
		const job = await run([
			"job",
			"visual_search.fetch",
			"--params",
			JSON.stringify({ source: "openverse-images", id: item.id }),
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
		expect(asset.kind).toBe("image");
		expect(asset.provenance.params).toMatchObject({
			source: "openverse-images",
			source_id: item.id,
			license_id: "CC0-1.0",
			source_url: item.source_url,
		});
	}, 30000);
});
