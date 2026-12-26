// 목소리 프리셋 (#1675) through the real daemon and CLI with the fake speech provider: `voice-presets` lists the shared
// presets and mine, saves and removes mine in the daemon data folder (never in the project), and
// `speech synthesize --params '{"preset": "<id>"}'` makes the narration with the preset's model, voice and rate.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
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

beforeAll(async () => {
	root = tempDir("fc-voice-presets.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) => cli(daemon.dataDir, [...args, "--json"]);
const inProject = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);

describe("voice-presets", () => {
	test("list shows the shared presets; save keeps one of mine in the data folder; remove deletes it", async () => {
		const first = await run(["voice-presets", "list"]);
		expect(first.code, first.stderr).toBe(0);
		expect(first.json.shared.map((p: { id: string }) => p.id)).toEqual([
			"ko-supertonic-m1",
			"en-ryan-narrator",
		]);
		expect(first.json.mine).toEqual([]);

		const saved = await run([
			"voice-presets",
			"save",
			"my.cli-x",
			"--label",
			"내 시험 x",
			"--params",
			JSON.stringify({
				language: "ko",
				model: "fake-tts-model",
				voice: "x",
				rate: 9.5,
			}),
		]);
		expect(saved.code, saved.stderr + saved.stdout).toBe(0);
		expect(saved.json.preset).toMatchObject({
			id: "my.cli-x",
			label: "내 시험 x",
			rate: 9.5,
		});
		const file = join(daemon.dataDir, "voice-presets", "my.cli-x.json");
		expect(existsSync(file)).toBe(true);
		expect(JSON.parse(readFileSync(file, "utf8")).model).toBe("fake-tts-model");

		const listed = await run(["voice-presets"]);
		expect(listed.json.mine.map((p: { id: string }) => p.id)).toEqual([
			"my.cli-x",
		]);
		const human = await cli(daemon.dataDir, ["voice-presets", "list"]);
		expect(human.stdout).toContain("ko-supertonic-m1");
		expect(human.stdout).toContain("my.cli-x");

		// the label may also ride in --params; a rate left out is the model's default
		const second = await run([
			"voice-presets",
			"save",
			"my.cli-y",
			"--params",
			JSON.stringify({
				label: "라벨은 params",
				language: "ko",
				model: "fake-tts-model",
				voice: "y",
			}),
		]);
		expect(second.code, second.stderr + second.stdout).toBe(0);
		expect(second.json.preset).toMatchObject({
			label: "라벨은 params",
			rate: 8.5,
		});
		expect((await run(["voice-presets", "remove", "my.cli-y"])).code).toBe(0);
	});

	test("save and remove refuse what cannot be kept", async () => {
		const noId = await run(["voice-presets", "save", "--params", "{}"]);
		expect(noId.code).toBe(1);
		expect(noId.json.error.code).toBe("usage");
		const noParams = await run(["voice-presets", "save", "my.nothing"]);
		expect(noParams.code).toBe(1);
		expect(noParams.json.error.code).toBe("usage");
		const badModel = await run([
			"voice-presets",
			"save",
			"my.bad",
			"--params",
			JSON.stringify({ language: "ko", model: "no-such-model", voice: "x" }),
		]);
		expect(badModel.code).toBe(1);
		expect(badModel.json.error.code).toBe("bad_params");
		const shared = await run(["voice-presets", "remove", "ko-supertonic-m1"]);
		expect(shared.code).toBe(1);
		expect(shared.json.error.code).toBe("conflict");
		const none = await run(["voice-presets", "remove", "my.none"]);
		expect(none.code).toBe(1);
		expect(none.json.error.code).toBe("not_found");
		const unknown = await run(["voice-presets", "frob"]);
		expect(unknown.code).toBe(1);
	});

	test("speech synthesize --params '{\"preset\": ...}' makes the narration with the preset; the other params replace its fields", async () => {
		expect((await run(["create", project])).code).toBe(0);
		const setup = await inProject([
			"apply",
			JSON.stringify([
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "l1", text: "터미널 한 줄로 쓰는" },
							{ id: "l2", text: "오픈소스 세 개" },
						],
					},
				},
			]),
		]);
		expect(setup.code, setup.stderr + setup.stdout).toBe(0);

		const made = await inProject([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({ preset: "my.cli-x" }),
			"--wait",
		]);
		expect(made.code, made.stderr + made.stdout).toBe(0);
		expect(made.json.job.status).toBe("done");
		const paramsOf = (segmentId: string) => {
			const doc = JSON.parse(
				readFileSync(join(project, "document.json"), "utf8"),
			);
			const seg = doc.tracks
				.flatMap(
					(t: { segments: { id: string; asset_id: string }[] }) => t.segments,
				)
				.find((s: { id: string }) => s.id === segmentId);
			return doc.assets.find((a: { id: string }) => a.id === seg.asset_id)
				.provenance.params;
		};
		const segmentId = made.json.job.result.segment_id as string;
		expect(paramsOf(segmentId)).toMatchObject({
			model: "fake-tts-model",
			voice: { mode: "preset", name: "x" },
			rate: 9.5,
		});

		const replaced = await inProject([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				preset: "my.cli-x",
				voice: "y",
				rate: 7,
				segment_id: segmentId,
			}),
			"--wait",
		]);
		expect(replaced.code, replaced.stderr + replaced.stdout).toBe(0);
		expect(paramsOf(segmentId)).toMatchObject({
			voice: { name: "y" },
			rate: 7,
		});

		const unknown = await inProject([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({ preset: "my.not-saved" }),
			"--wait",
		]);
		expect(unknown.code).toBe(1);
		expect(unknown.json.error.code).toBe("bad_params");
		expect((await run(["voice-presets", "remove", "my.cli-x"])).code).toBe(0);
		const afterRemove = await inProject([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({ preset: "my.cli-x" }),
			"--wait",
		]);
		expect(afterRemove.json.error.code).toBe("bad_params");
	});
});
