// The audio forecast measured on synthetic sound (#2298): it equals the export's audio stage step by step, finds the
// moment the first AAC encode read hot, and, as the daemon job, leaves the project exactly as it was. A tone pair at
// full scale (997 Hz + 11,987 Hz, the signal export-parts.test.ts uses for the post-AAC pass) is a mix the limiter
// holds at -1.8 dBTP and the AAC encode then reads above the ceiling, so the export turns the whole file down.
// The verdict's numbers are in audio-forecast.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	hashDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	decodeAudioSources,
	measureFile,
	SAMPLE_RATE,
} from "@fishcut/core/ffmpeg/audio";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { mixPlanner, Planner } from "@fishcut/core/planner";
import {
	encodeUnderCeiling,
	PEAK_TARGET_DBTP,
	writeMix,
} from "../src/export/audio.ts";
import { forecastExportAudio } from "../src/export/audio-forecast.ts";
import { JobQueue } from "../src/jobs.ts";
import { ProjectRegistry } from "../src/projects.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join("/tmp", "fc-fc."));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const kinds = createDefaultKinds();
const SHA = "0".repeat(64);
const SECONDS = 2;

/** A document with one audio segment `seg-a` on `music.wav` at `volume`. */
function audioDoc(volume: number): VideoDocument {
	const us = SECONDS * 1_000_000;
	return {
		...createDocument({ name: "forecast" }),
		assets: [
			createAsset(kinds, {
				id: "music",
				kind: "audio",
				name: "tone pair",
				source: { root: "project", path: "music.wav", sha256: SHA },
				props: { duration_us: us },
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
						duration_us: us,
						props: { volume },
					}),
				],
			}),
		],
	};
}

function toneFile(dir: string): string {
	const wav = join(dir, "music.wav");
	const gen = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`aevalsrc=0.85*sin(2*PI*997*t)+0.45*sin(2*PI*11987*t):s=48000:d=${SECONDS}:c=stereo`,
		"-c:a",
		"pcm_f32le",
		wav,
	]);
	expect(gen.exitCode).toBe(0);
	return wav;
}

/** The export's audio stage as export.ts runs it (step 1), without the forecast's own steps. */
async function exportStage(doc: VideoDocument, wav: string, work: string) {
	const planner = new Planner(doc, { sample_rate: SAMPLE_RATE });
	const pcm = await decodeAudioSources({ music: wav });
	const mixFile = join(work, "ref.f32");
	const m4a = join(work, "ref.m4a");
	const plans = mixPlanner(
		doc,
		(id) => pcm.get(id),
		{ sample_rate: SAMPLE_RATE },
		planner,
	);
	const mixPeak = writeMix(
		plans,
		(id) => pcm.get(id),
		SECONDS * SAMPLE_RATE,
		mixFile,
	);
	const passes = await encodeUnderCeiling(mixFile, m4a);
	return { mixPeak, passes, final: await measureFile(m4a) };
}

describe("forecastExportAudio: the export's audio stage without the picture", () => {
	test("a hot mix: same passes and loudness as the export's stage, the overshoot found and the sound named", async () => {
		const d = temp();
		const wav = toneFile(d);
		const doc = audioDoc(2);
		const reference = await exportStage(doc, wav, d);
		const work = join(d, "work");
		mkdirSync(work);
		const f = await forecastExportAudio({
			doc,
			sources: { music: wav },
			target_lufs: null,
			workDir: work,
		});
		// the forecast is the export's stage, not a formula next to it
		expect(f.audio_passes).toEqual(reference.passes);
		expect(f.integrated_loudness_lufs).toBe(reference.final.integrated_lufs);
		expect(f.true_peak_dbtp).toBe(
			reference.passes[reference.passes.length - 1]?.true_peak_dbtp ?? null,
		);
		expect(f.mix_true_peak_dbtp).toBeCloseTo(reference.mixPeak, 1);
		// the first encode read above what the export accepts, so the whole file was turned down
		expect(f.first_pass_true_peak_dbtp ?? -99).toBeGreaterThan(
			PEAK_TARGET_DBTP,
		);
		expect(f.correction_db).toBeLessThan(0);
		expect(f.correction_db).toBe(
			reference.passes[reference.passes.length - 1]?.gain_db ?? 0,
		);
		// the split: limiter output, then the correction (the final reading is the encode's, so within the meter's noise)
		expect(f.limiter_loudness_lufs).toBeTypeOf("number");
		expect(f.integrated_loudness_lufs as number).toBeCloseTo(
			(f.limiter_loudness_lufs as number) + f.correction_db,
			0,
		);
		// where and what
		const o = f.overshoot;
		expect(o).toBeDefined();
		expect(o?.at_us ?? -1).toBeGreaterThanOrEqual(0);
		expect(o?.at_us ?? 1e12).toBeLessThanOrEqual(SECONDS * 1e6);
		expect(o?.aac_dbtp ?? -99).toBeGreaterThan(o?.mix_dbtp ?? 99);
		expect(o?.sounds[0]).toMatchObject({
			segment_id: "seg-a",
			name: "tone pair",
		});
		// nothing but the forecast's own files, and the caller's folder is where they are
		expect(readdirSync(work).sort()).toEqual([
			"audio.m4a",
			"mix.f32",
			"mix.wav",
		]);
		expect(f.not_checked.length).toBeGreaterThan(0);
	}, 60_000);

	test("it warns when the export would come out below the target, with the first reading and the whole-file gain", async () => {
		const d = temp();
		const wav = toneFile(d);
		const doc = audioDoc(2);
		const work = join(d, "work");
		mkdirSync(work);
		const measured = await forecastExportAudio({
			doc,
			sources: { music: wav },
			target_lufs: null,
			workDir: work,
		});
		expect(measured.loudness_warning).toBeUndefined();
		// a target where the limiter leaves the mix: only the encode's correction can put the export below it
		const target = Math.round(measured.limiter_loudness_lufs as number);
		const f = await forecastExportAudio({
			doc,
			sources: { music: wav },
			target_lufs: target,
			workDir: work,
		});
		expect(f.loudness_delta_lu).toBeCloseTo(
			(f.integrated_loudness_lufs as number) - target,
			6,
		);
		expect(Math.abs(f.correction_db)).toBeGreaterThan(1);
		expect(f.loudness_warning).toContain("LU below");
		expect(f.loudness_warning).toContain("lowers the whole file by");
		expect(f.loudness_warning).toContain(
			"loudest there before the limiter: seg-a",
		);
	}, 60_000);

	test("a mix the encode keeps as it is: one pass, no overshoot, no warning at the level it reads", async () => {
		const d = temp();
		const wav = toneFile(d);
		const doc = audioDoc(0.25);
		const work = join(d, "work");
		mkdirSync(work);
		const first = await forecastExportAudio({
			doc,
			sources: { music: wav },
			target_lufs: null,
			workDir: work,
		});
		expect(first.audio_passes).toHaveLength(1);
		expect(first.correction_db).toBe(0);
		expect(first.overshoot).toBeUndefined();
		const f = await forecastExportAudio({
			doc,
			sources: { music: wav },
			target_lufs: Math.round(first.integrated_loudness_lufs as number),
			workDir: work,
		});
		expect(f.loudness_warning).toBeUndefined();
	}, 60_000);

	test("silence reads nothing: no loudness, no warning, one pass", async () => {
		const d = temp();
		const wav = join(d, "music.wav");
		const gen = Bun.spawnSync([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`anullsrc=r=48000:cl=stereo:d=${SECONDS}`,
			"-c:a",
			"pcm_f32le",
			wav,
		]);
		expect(gen.exitCode).toBe(0);
		const work = join(d, "work");
		mkdirSync(work);
		const f = await forecastExportAudio({
			doc: audioDoc(1),
			sources: { music: wav },
			target_lufs: -14,
			workDir: work,
		});
		expect(f.integrated_loudness_lufs).toBeNull();
		expect(f.loudness_delta_lu).toBeNull();
		expect(f.loudness_warning).toBeUndefined();
		expect(f.audio_passes).toEqual([{ gain_db: 0, true_peak_dbtp: null }]);
	}, 60_000);
});

describe("job audio.forecast: reads, writes nothing", () => {
	test("the document, its revision and history, the project folder and the data folder's tmp stay as they were", async () => {
		const root = temp();
		const project = join(root, "project");
		mkdirSync(project);
		toneFile(project);
		const doc = audioDoc(2);
		writeFileSync(join(project, "document.json"), serializeDocument(doc));
		const registry = new ProjectRegistry(
			new CommandRunner(kinds, createDefaultCommands()),
		);
		const opened = registry.open(project).project;
		const dataDir = join(root, "data");
		mkdirSync(dataDir);
		const queue = new JobQueue(dataDir, () => {});
		const listing = () =>
			readdirSync(project, { recursive: true }).map(String).sort();
		const before = {
			hash: hashDocument(opened.doc),
			revision: opened.revision,
			document: readFileSync(opened.documentPath, "utf8"),
			files: listing(),
			undo: opened.history.canUndo,
		};
		try {
			const job = queue.submit(opened, "audio.forecast", {}, (id) =>
				registry.get(id),
			);
			const done = await queue.wait(job.id, 60_000);
			expect(done.error).toBeNull();
			expect(done.status).toBe("done");
			const result = done.result as unknown as Record<string, unknown>;
			// the answer names the document it read, and it is the one still open
			expect(result.document_hash).toBe(before.hash);
			expect(result.revision).toBe(before.revision);
			expect(result.correction_db as number).toBeLessThan(0);
			expect(result.loudness_target_lufs).toBeNull();
			// the export's gates read exports.jsonl, the stage hash binds to the document: neither moved
			expect(hashDocument(opened.doc)).toBe(before.hash);
			expect(opened.revision).toBe(before.revision);
			expect(opened.history.canUndo).toBe(before.undo);
			expect(readFileSync(opened.documentPath, "utf8")).toBe(before.document);
			expect(listing()).toEqual(before.files);
			expect(existsSync(join(project, ".fishcut", "exports.jsonl"))).toBe(
				false,
			);
			expect(existsSync(join(project, "renders"))).toBe(false);
			// the worker's own files are gone
			const tmp = join(dataDir, "tmp");
			expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);
		} finally {
			queue.stop();
			registry.closeAll();
		}
	}, 90_000);

	test("an empty document and a missing sound are refused before any process starts", () => {
		const root = temp();
		const project = join(root, "project");
		mkdirSync(project);
		writeFileSync(
			join(project, "document.json"),
			serializeDocument(createDocument({ name: "empty" })),
		);
		const registry = new ProjectRegistry(
			new CommandRunner(kinds, createDefaultCommands()),
		);
		const opened = registry.open(project).project;
		const queue = new JobQueue(join(root, "data"), () => {});
		try {
			expect(() =>
				queue.submit(opened, "audio.forecast", {}, (id) => registry.get(id)),
			).toThrow(/no segments/);
			expect(() =>
				queue.submit(opened, "audio.forecast", { out: "x" }, (id) =>
					registry.get(id),
				),
			).toThrow(/unknown param/);
		} finally {
			queue.stop();
			registry.closeAll();
		}
	});
});
