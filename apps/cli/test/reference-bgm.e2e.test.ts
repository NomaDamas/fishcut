// 원곡 찾기 through the real daemon and CLI (#1428, glossary 원곡, 원곡 구간). Fake providers (FISHCUT_PROVIDER_MODULES) stand
// in for MusicBrainz, yt-dlp and the Python aligner. `reference bgm <id> --wait` adds the song as an audio asset with its
// source facts and sha256 (not as a 출처 기록, docs/decisions.md 2026-11-18), keeps the
// record in analysis/references/<id>/bgm/bgm.json, and a second run reuses the asset; `reference bgm-record` reads it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const MODULES = [
	join(REPO, "packages/core/providers/test/fake-download.ts"),
	join(REPO, "packages/core/providers/test/fake-bgm.ts"),
].join(":");
let root: string;
let daemon: RunningDaemon;
let project: string;
let refId = "";

beforeAll(async () => {
	root = tempDir("fc-bgm.");
	const video = join(root, "remote.mp4");
	await makeReferenceFixture(video);
	const song = join(root, "song.wav");
	const made = Bun.spawn(
		[
			FFMPEG,
			"-nostdin",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=330:sample_rate=44100:duration=3",
			song,
		],
		{ stderr: "pipe" },
	);
	if ((await made.exited) !== 0)
		throw new Error(await new Response(made.stderr).text());
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: MODULES,
		FISHCUT_FAKE_DOWNLOAD_FILE: video,
		FISHCUT_FAKE_BGM_FILE: song,
	});
	project = join(root, "bgm");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);

describe("reference bgm from the CLI", () => {
	test("finds the song, adds it as an audio asset and keeps the record", async () => {
		expect((await run(["create", project, "--name", "bgm"])).code).toBe(0);
		const dl = await run([
			"reference",
			"download",
			"https://example.com/watch?v=abc",
			"--wait",
		]);
		expect(dl.code, dl.stderr).toBe(0);
		refId = dl.json.job.result.reference_id;
		const before = readDoc();
		const job = await run([
			"reference",
			"bgm",
			refId,
			"--params",
			JSON.stringify({ recognize: false }),
			"--wait",
		]);
		expect(job.code, job.stderr).toBe(0);
		expect(job.json.job.status).toBe("done");
		const result = job.json.job.result;
		expect(result.record.song).toMatchObject({
			title: "Pretty Little Baby",
			artist: "Connie Francis",
			status: "identified",
		});
		expect(result.record.segment).toMatchObject({
			status: "confirmed",
			speed: 1.1,
			original_start_us: 500_000,
			original_end_us: 2_700_000,
		});
		expect(result.record.usage).toMatchObject({
			gain_db: -6,
			fade_in_us: 250_000,
		});
		const doc = readDoc();
		expect(doc.assets.length).toBe(before.assets.length + 1);
		const asset = doc.assets.find((a: Node) => a.id === result.asset_id);
		expect(asset.kind).toBe("audio");
		expect(asset.source.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(asset.provenance.provider).toBe("yt-dlp-song");
		expect(asset.provenance.params).toMatchObject({
			role: "original-song",
			title: "Pretty Little Baby",
			artist: "Connie Francis",
			identification: "identified",
			source_url: "https://www.youtube.com/watch?v=FAKEFAKE123",
		});
		// not a 출처 기록: nothing here asks for a credit or a license
		expect(asset.provenance.params.fetched_at).toBeUndefined();
		expect(existsSync(join(project, asset.source.path))).toBe(true);
		expect(
			existsSync(join(project, `analysis/references/${refId}/bgm/bgm.json`)),
		).toBe(true);
		expect(result.record.audio).toMatchObject({
			asset_id: result.asset_id,
			sha256: asset.source.sha256,
		});
	});

	test("bgm-record reads it, and a second run reuses the asset", async () => {
		const read = await run(["reference", "bgm-record", refId]);
		expect(read.code, read.stderr).toBe(0);
		expect(read.json.record.song.artist).toBe("Connie Francis");
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"bgm-record",
			refId,
		]);
		expect(human.stdout).toContain(
			'"Pretty Little Baby" by Connie Francis (identified)',
		);
		expect(human.stdout).toContain("confirmed");
		expect(`${human.stdout}${human.stderr}`).not.toMatch(
			/copyright|저작권|권리/i,
		);
		const count = readDoc().assets.length;
		const again = await run([
			"reference",
			"bgm",
			refId,
			"--params",
			JSON.stringify({
				recognize: false,
				title: "Other Song",
				artist: "Some Band",
			}),
			"--wait",
		]);
		expect(again.code, again.stderr).toBe(0);
		expect(again.json.job.result.record.song).toMatchObject({
			title: "Other Song",
			artist: "Some Band",
		});
		expect(readDoc().assets.length).toBe(count);
		expect(`${again.stdout}${again.stderr}`).not.toMatch(
			/copyright|저작권|권리/i,
		);
	});

	test("refuses what it cannot do before any work starts", async () => {
		const noTitle = await run([
			"reference",
			"bgm",
			refId,
			"--params",
			JSON.stringify({ artist: "A" }),
		]);
		expect(noTitle.code).not.toBe(0);
		expect(noTitle.json.error.code).toBe("bad_params");
		const unknown = await run([
			"reference",
			"bgm",
			refId,
			"--params",
			JSON.stringify({ license: "x" }),
		]);
		expect(unknown.json.error.code).toBe("bad_params");
		const missing = await run(["reference", "bgm", "asset_nope"]);
		expect(missing.json.error.code).toBe("not_found");
		const none = await run(["reference", "bgm-record", "asset_nope"]);
		expect(none.json.error.code).toBe("not_found");
	});
});
