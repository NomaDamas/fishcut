// End to end through the real daemon and CLI with the fake music provider (FISHCUT_PROVIDER_MODULES):
// `job music.recognize` returns matches for a file in the project and leaves the document, its revision and
// the history alone. Windows are checked before a worker starts; provider failures come back as job errors.
// No network: the fake provider is a local program.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-music.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-music.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const doc = () => readFileSync(join(project, "document.json"), "utf8");

/** A 6 s silent audio file ffmpeg makes; the fake provider never decodes it, the worker only measures it. */
async function makeAudio(path: string): Promise<void> {
	const p = Bun.spawn(
		[
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"anullsrc=r=22050:cl=mono",
			"-t",
			"6",
			path,
		],
		{ stdout: "ignore", stderr: "pipe" },
	);
	if ((await p.exited) !== 0)
		throw new Error(await new Response(p.stderr).text());
}

describe("music.recognize through the daemon", () => {
	test("returns matches and leaves the document and its history alone", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--json"])).code,
		).toBe(0);
		await makeAudio(join(project, "ref.wav"));
		await makeAudio(join(project, "ref-ratelimited.wav"));
		await makeAudio(join(project, "ref-garbage.wav"));
		const before = await run(["show", "--json"]);
		const savedBefore = doc();

		const types = await run(["jobs", "--types", "--json"]);
		expect(JSON.stringify(types.json)).toContain("music.recognize");

		// no segments: the worker listens to default windows (a 6 s file is one window, the whole file)
		const started = await run([
			"job",
			"music.recognize",
			"--params",
			'{"path":"ref.wav","model":"fake-music-model"}',
			"--wait",
			"--json",
		]);
		expect(started.code).toBe(0);
		expect(started.json.job.status).toBe("done");
		expect(started.json.job.result).toMatchObject({
			path: "ref.wav",
			provider: "fake-music",
			model: "fake-music-model",
		});
		expect(started.json.job.result.matches).toEqual([
			{
				start_us: 0,
				duration_us: 6_000_000,
				matched: true,
				title: "Fake Song",
				artist: "Fake Artist",
				url: "https://example.invalid/track/42",
				isrc: "XX0000000001",
				provider_track_id: "42",
			},
		]);

		// named windows: matched and unmatched windows are both normal results
		const named = await run([
			"job",
			"music.recognize",
			"--params",
			JSON.stringify({
				path: "ref.wav",
				model: "fake-music-model",
				segments: [
					{ start_us: 0, duration_us: 2_000_000 },
					{ start_us: 2_000_000, duration_us: 2_000_000 },
				],
			}),
			"--wait",
			"--json",
		]);
		expect(named.json.job.status).toBe("done");
		expect(
			named.json.job.result.matches.map((m: { matched: boolean }) => m.matched),
		).toEqual([true, false]);

		// the document, the revision and the undo list did not change
		const after = await run(["show", "--json"]);
		expect(after.json.project.revision).toBe(before.json.project.revision);
		expect(after.json.project.undo).toEqual(before.json.project.undo);
		expect(doc()).toBe(savedBefore);
	});

	test("refuses bad params before a worker starts", async () => {
		writeFileSync(join(root, "outside.wav"), "x");
		symlinkSync(join(root, "outside.wav"), join(project, "link.wav"));
		const code = async (params: object) =>
			(
				await run([
					"job",
					"music.recognize",
					"--params",
					JSON.stringify({ model: "fake-music-model", ...params }),
					"--json",
				])
			).json.error?.code;
		expect(await code({})).toBe("bad_params");
		expect(await code({ path: "../outside.wav" })).toBe("bad_params");
		expect(await code({ path: "/etc/hosts" })).toBe("bad_params");
		expect(await code({ path: "link.wav" })).toBe("bad_params");
		expect(await code({ path: "missing.wav" })).toBe("not_found");
		expect(await code({ path: "ref.wav", extra: 1 })).toBe("bad_params");
		expect(await code({ path: "ref.wav", model: "nope" })).toBe(
			"unknown_model",
		);
		expect(
			await code({
				path: "ref.wav",
				segments: [{ start_us: 0, duration_us: 99_000_000 }],
			}),
		).toBe("bad_params");
		expect(await code({ path: "ref.wav", segments: [] })).toBe("bad_params");
	});

	test("provider failures end the job with the provider's code", async () => {
		const failed = async (path: string) => {
			const r = await run([
				"job",
				"music.recognize",
				"--params",
				JSON.stringify({ path, model: "fake-music-model" }),
				"--wait",
				"--json",
			]);
			return r.json.job;
		};
		const limited = await failed("ref-ratelimited.wav");
		expect(limited.status).toBe("failed");
		expect(limited.error).toStartWith("rate_limited:");
		const garbage = await failed("ref-garbage.wav");
		expect(garbage.status).toBe("failed");
		expect(garbage.error).toStartWith("bad_result:");
	});
});
