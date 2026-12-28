// `./fishcut audio-forecast` end to end through the real daemon (#2298): a document in the explainer style (energetic
// profile, -14 LUFS) with a tone pair at full scale, the mix the limiter holds at -1.8 dBTP and the AAC encode then reads
// above the ceiling. The CLI prints the forecast level and the warning; the project stays as it was (no export record, no
// result folder). The measured values are tested in apps/server/test/audio-forecast.native.test.ts. No Electron needed:
// the forecast draws no picture.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const kinds = createDefaultKinds();
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-forecast.");
	daemon = await startDaemon(root);
	project = join(root, "project");
	mkdirSync(project);
	const gen = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"aevalsrc=0.85*sin(2*PI*997*t)+0.45*sin(2*PI*11987*t):s=48000:d=2:c=stereo",
		"-c:a",
		"pcm_f32le",
		join(project, "music.wav"),
	]);
	if (gen.exitCode !== 0) throw new Error(gen.stderr.toString());
	const doc = {
		...createDocument({ name: "forecast" }),
		style: "explainer",
		frame: "fullscreen",
		assets: [
			createAsset(kinds, {
				id: "music",
				kind: "audio",
				name: "tone pair",
				source: { root: "project", path: "music.wav", sha256: "0".repeat(64) },
				props: { duration_us: 2_000_000 },
			}),
		],
		tracks: [
			createTrack({
				id: "trk-a",
				type: "audio",
				segments: [
					createSegment(kinds, {
						id: "seg-a",
						kind: "audio",
						asset_id: "music",
						at_us: 0,
						duration_us: 2_000_000,
						props: { volume: 2 },
					}),
				],
			}),
		],
	};
	writeFileSync(join(project, "document.json"), serializeDocument(doc));
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

describe("audio-forecast", () => {
	test("--wait prints the level against the style's target, the warning and what was not checked; exit code 0", async () => {
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"audio-forecast",
			"--wait",
		]);
		expect(r.stderr).toBe("");
		expect(r.code).toBe(0);
		expect(r.stdout).toMatch(
			/ audio\.forecast done 100% LUFS -?\d+\.\d\/-14\.0 \(/,
		);
		expect(r.stdout).toContain("warning: the export would read");
		expect(r.stdout).toContain("the style's -14 LUFS");
		expect(r.stdout).toContain(
			"not checked: The video export measures the muxed file",
		);
	}, 60_000);

	test("--json carries the split, the passes, the overshoot and the document it read; the project is as it was", async () => {
		const before = readdirSync(project).sort();
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"audio-forecast",
			"--wait",
			"--json",
		]);
		expect(r.code).toBe(0);
		const result = r.json.job.result;
		expect(result.loudness_target_lufs).toBe(-14);
		expect(result.correction_db).toBeLessThan(0);
		expect(result.limiter_loudness_lufs).toBeTypeOf("number");
		expect(result.audio_passes.length).toBeGreaterThan(1);
		expect(result.overshoot.sounds[0].segment_id).toBe("seg-a");
		expect(result.document_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(result.not_checked.length).toBeGreaterThan(0);
		expect(existsSync(join(project, ".fishcut", "exports.jsonl"))).toBe(false);
		expect(existsSync(join(project, "renders"))).toBe(false);
		expect(readdirSync(project).sort()).toEqual(before);
	}, 60_000);

	test("it takes no params", async () => {
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"audio-forecast",
			"--params",
			'{"out":"x"}',
		]);
		expect(r.code).not.toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain('unknown param "out"');
	}, 60_000);
});
