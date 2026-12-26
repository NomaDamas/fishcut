// Export parts without the renderer: the post-AAC peak pass on a hot mix, font resolution, and which files an
// export reads. The full export (Electron renderer, daemon job, cancel) is apps/cli/test/export.e2e.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	decodePcm,
	measureIntegratedLoudness,
	measureTruePeak,
	parseIntegratedLoudness,
	SAMPLE_RATE,
} from "@fishcut/core/ffmpeg/audio";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Planner } from "@fishcut/core/planner";
import {
	CEILING_DBTP,
	correction,
	encodeUnderCeiling,
	loudnessWarning,
	PEAK_AIM_DBTP,
	PEAK_TARGET_DBTP,
	writeMix,
} from "../src/export/audio.ts";
import { LIBRARY_FONTS, pickFont, scanFonts } from "../src/export/fonts.ts";
import {
	exportSources,
	projectFile,
	SourceError,
} from "../src/export/sources.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join("/tmp", "fc-exp."));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const kinds = createDefaultKinds();
const SHA = "0".repeat(64);

/** A document with one audio segment on `music.wav` at `volume`, `seconds` long. */
function audioDoc(seconds: number, volume: number) {
	const us = seconds * 1_000_000;
	return {
		...createDocument({ name: "hot" }),
		assets: [
			createAsset(kinds, {
				id: "music",
				kind: "audio",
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

describe("export audio: the warning when the loudness is off the target (#1391)", () => {
	test("within 1 LU, or without a reading or target, there is none; further off warns both ways", () => {
		expect(loudnessWarning(-15.4, -16)).toBeUndefined();
		expect(loudnessWarning(-17, -16)).toBeUndefined();
		expect(loudnessWarning(null, -16)).toBeUndefined();
		expect(loudnessWarning(-16, null)).toBeUndefined();
		expect(loudnessWarning(-20.9, -16)).toContain("4.9 LU below");
		expect(loudnessWarning(-14.4, -16)).toContain("1.6 LU above");
		// 545d8b9d0 (#1391, #1392): the export reports deviations above one LU in either direction, at its 0.1-LU reporting precision.
		for (const target of [-24, -16, -14, -10]) {
			for (let tenth = -20; tenth <= 20; tenth++) {
				const measured = target + tenth / 10;
				const warning = loudnessWarning(measured, target);
				if (Math.abs(tenth) <= 10) expect(warning).toBeUndefined();
				else {
					expect(warning).toContain(
						`${Math.abs(tenth) / 10} LU ${tenth > 0 ? "above" : "below"}`,
					);
					expect(warning).toContain(`${target} LUFS`);
				}
			}
			expect(loudnessWarning(null, target)).toBeUndefined();
			expect(loudnessWarning(target, null)).toBeUndefined();
		}
	});
});

describe("export audio: the -1 dBTP ceiling after AAC", () => {
	test("parses integrated loudness from an ebur128 summary", () => {
		expect(parseIntegratedLoudness("I: -16.4 LUFS\nLRA: 3.1 LU\n")).toBe(-16.4);
		expect(parseIntegratedLoudness("I: -inf LUFS\n")).toBeNull();
	});

	test("the correction only lowers the gain and aims under the target", () => {
		expect(correction(0, -1.5)).toBeNull();
		expect(correction(0, Number.NEGATIVE_INFINITY)).toBeNull();
		expect(correction(0, -0.6)).toBeCloseTo(PEAK_AIM_DBTP + 0.6, 6);
		expect(correction(-0.7, -0.8)).toBeCloseTo(-0.7 + PEAK_AIM_DBTP + 0.8, 6);
		expect(PEAK_TARGET_DBTP).toBeLessThan(CEILING_DBTP);
	});

	test("a hot mix (+7.8 dBTP before the limiter) encodes to AAC at or under -1 dBTP", async () => {
		const d = temp();
		const wav = join(d, "music.wav");
		// 997 Hz + 11,987 Hz at full scale: the high partial is where the AAC overshoot and the meter error are worst.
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
			wav,
		]);
		expect(gen.exitCode).toBe(0);
		const doc = audioDoc(2, 2); // volume 2 = +6 dB on a +2.3 dBTP file
		const planner = new Planner(doc, { sample_rate: SAMPLE_RATE });
		const pcm = await decodePcm(wav);
		const mix = join(d, "mix.f32");
		const mixPeak = writeMix(
			planner,
			(id) => (id === "music" ? pcm : undefined),
			2 * SAMPLE_RATE,
			mix,
		);
		// The limiter holds the PCM at the planner's -1.8 dBTP target.
		expect(mixPeak).toBeLessThanOrEqual(-1.79);
		const m4a = join(d, "a.m4a");
		const passes = await encodeUnderCeiling(mix, m4a);
		const last = passes[passes.length - 1];
		expect(last?.true_peak_dbtp ?? 0).toBeLessThanOrEqual(PEAK_TARGET_DBTP);
		expect(await measureTruePeak(m4a)).toBeLessThanOrEqual(CEILING_DBTP);
		expect(await measureIntegratedLoudness(m4a)).toBeTypeOf("number");
		// The first AAC encode of the limited mix read hot: the pass is what brought it under.
		expect(passes[0]?.true_peak_dbtp ?? -99).toBeGreaterThan(PEAK_TARGET_DBTP);
		expect(passes.length).toBeGreaterThan(1);
		for (let i = 1; i < passes.length; i++)
			expect((passes[i] as { gain_db: number }).gain_db).toBeLessThan(
				(passes[i - 1] as { gain_db: number }).gain_db,
			);
	});

	test("silence stays silent and passes in one encode", async () => {
		const d = temp();
		const mix = join(d, "mix.f32");
		writeFileSync(mix, new Uint8Array(SAMPLE_RATE * 2 * 4));
		const passes = await encodeUnderCeiling(mix, join(d, "a.m4a"));
		expect(passes).toEqual([{ gain_db: 0, true_peak_dbtp: null }]);
	});
});

describe("export fonts", () => {
	test("the library has Pretendard; nearest weight, ties go heavier", () => {
		const fonts = scanFonts([LIBRARY_FONTS]);
		expect(fonts.map((f) => f.weight).sort()).toEqual([400, 600, 800]);
		expect(pickFont(fonts, "Pretendard", 600)?.weight).toBe(600);
		expect(pickFont(fonts, "Pretendard", 700)?.weight).toBe(800);
		expect(pickFont(fonts, "Pretendard", 500)?.weight).toBe(600);
		expect(pickFont(fonts, "Pretendard", 100)?.weight).toBe(400);
		expect(pickFont(fonts, "Nope", 400)).toBeUndefined();
	});

	test("a project font folder comes first for the same family and weight", () => {
		const d = temp();
		writeFileSync(join(d, "Pretendard-SemiBold.otf"), "x");
		writeFileSync(join(d, "Other-Bold.ttf"), "x");
		writeFileSync(join(d, "readme.txt"), "x");
		const fonts = scanFonts([d, LIBRARY_FONTS]);
		expect(pickFont(fonts, "Pretendard", 600)?.file).toBe(
			join(d, "Pretendard-SemiBold.otf"),
		);
		expect(pickFont(fonts, "Other", 700)?.weight).toBe(700);
	});
});

describe("export sources", () => {
	const visualDoc = (hidden: boolean, root = "project") => ({
		...createDocument({ name: "v" }),
		assets: [
			createAsset(kinds, {
				id: "clip",
				kind: "video",
				source: { root, path: "media/clip.mp4", sha256: SHA },
				props: { duration_us: 1_000_000, has_alpha: true, has_audio: true },
			}),
		],
		tracks: [
			{
				...createTrack({
					id: "trk-v",
					type: "visual",
					layer: 0,
					segments: [
						createSegment(kinds, {
							id: "seg-v",
							kind: "video",
							asset_id: "clip",
							at_us: 0,
							duration_us: 1_000_000,
						}),
					],
				}),
				hidden,
			},
		],
	});

	// 13b6919e4 (#1341): collecting export locators is independent of file availability and respects each track's visibility and mute.
	test("a resolver can name pending files across every visual/audio track state", () => {
		const dir = temp();
		for (const hidden of [false, true]) {
			for (const muted of [false, true]) {
				for (const video of [false, true]) {
					const base = visualDoc(hidden);
					const doc = {
						...base,
						tracks: base.tracks.map((t) => ({ ...t, muted })),
					};
					const file = join(dir, `pending-${hidden}-${muted}-${video}.mp4`);
					const result = exportSources(doc, () => file, { video });
					expect(Object.keys(result.visual)).toEqual(
						!hidden && video ? ["clip"] : [],
					);
					expect(result.audio).toEqual(muted ? {} : { clip: file });
				}
			}
		}
	});
	test("visible video is drawn and heard; a hidden track is only heard", () => {
		const d = temp();
		writeFileSync(join(d, "x"), "");
		const fileOf = () => "/abs/clip.mp4";
		expect(exportSources(visualDoc(false), fileOf)).toEqual({
			visual: {
				clip: { file: "/abs/clip.mp4", kind: "video", alpha: true },
			},
			audio: { clip: "/abs/clip.mp4" },
		});
		expect(exportSources(visualDoc(true), fileOf)).toEqual({
			visual: {},
			audio: { clip: "/abs/clip.mp4" },
		});
	});

	test("only existing project files resolve", () => {
		const d = temp();
		const doc = visualDoc(false);
		const m = doc.assets[0] as (typeof doc.assets)[number];
		expect(() => projectFile(d, m)).toThrow(SourceError);
		const other = visualDoc(false, "library").assets[0];
		expect(() => projectFile(d, other as typeof m)).toThrow(/root "library"/);
	});
});
