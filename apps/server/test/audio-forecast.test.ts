// The audio forecast's verdict (#2298), pure: the numbers are the recorded exports of the case that raised the issue
// (a 61 s short, energetic profile -14 LUFS), not a formula. The measured run on synthetic sound is in
// audio-forecast.native.test.ts.
import { describe, expect, test } from "bun:test";
import { forecastWarning } from "../src/export/audio-forecast.ts";

const sounds = [
	{ segment_id: "seg_sfx_006", name: "coin", peak_dbfs: 1.2 },
	{ segment_id: "seg_nar", name: "Narration", peak_dbfs: -7.9 },
] as const;

describe("forecastWarning: what the export would read against the style's target", () => {
	test("the case that raised #2298: the limiter leaves -13.8, the first encode reads +2.2 dBTP, the file is turned down 3.5 dB", () => {
		const text = forecastWarning({
			final_lufs: -17.3,
			target_lufs: -14,
			limiter_lufs: -13.76,
			correction_db: -3.5,
			first_pass_true_peak_dbtp: 2.2,
			overshoot: { at_us: 4_807_063, sounds },
		});
		expect(text).toContain(
			"would read -17.3 LUFS, 3.3 LU below the style's -14 LUFS",
		);
		// the split the person acts on: what the mix is after the limiter, then what the encode does to the whole file
		expect(text).toContain("After the limiter the mix reads -13.8 LUFS");
		expect(text).toContain("AAC encode reads +2.2 dBTP around 4.81 s");
		expect(text).toContain("lowers the whole file by 3.5 dB");
		expect(text).toContain(
			"loudest there before the limiter: seg_sfx_006, seg_nar",
		);
		// remedies are a list and none is promised: the narration is not "the" fix
		expect(text).toContain("narration's peaks");
		expect(text).toContain("sounds playing there");
		expect(text).toContain("None is certain");
		expect(text).toContain("audio-mix.md");
	});

	test("the compressed copy of the same case (-13.5 LUFS, no correction) and the sound-effect-free mix (-14.3) do not warn", () => {
		expect(
			forecastWarning({
				final_lufs: -13.5,
				target_lufs: -14,
				limiter_lufs: -13.5,
				correction_db: 0,
				first_pass_true_peak_dbtp: -1.1,
			}),
		).toBeUndefined();
		expect(
			forecastWarning({
				final_lufs: -14.3,
				target_lufs: -14,
				limiter_lufs: -14.3,
				correction_db: 0,
				first_pass_true_peak_dbtp: -1.7,
			}),
		).toBeUndefined();
	});

	test("the tolerance is the export's 1 LU: -1.0 passes, -1.1 warns, above the target warns too", () => {
		const at = (final: number) =>
			forecastWarning({
				final_lufs: final,
				target_lufs: -14,
				limiter_lufs: final,
				correction_db: 0,
				first_pass_true_peak_dbtp: -1.5,
			});
		expect(at(-15)).toBeUndefined();
		expect(at(-15.1)).toContain("1.1 LU below");
		expect(at(-12.8)).toContain("1.2 LU above");
	});

	test("off the target with no correction: the level is the mix's own, and the text says the encode did not do it", () => {
		const text = forecastWarning({
			final_lufs: -17,
			target_lufs: -14,
			limiter_lufs: -17,
			correction_db: 0,
			first_pass_true_peak_dbtp: -3,
		});
		expect(text).toContain("3 LU below");
		expect(text).toContain("needed no correction");
		expect(text).not.toContain("lowers the whole file");
	});

	test("a correction below 0.05 dB is rounding, not a turned-down file", () => {
		const text = forecastWarning({
			final_lufs: -17,
			target_lufs: -14,
			limiter_lufs: -17,
			correction_db: -0.04,
			first_pass_true_peak_dbtp: -1.05,
		});
		expect(text).toContain("needed no correction");
	});

	test("nothing to compare: no style (no target), silence (no reading)", () => {
		expect(
			forecastWarning({
				final_lufs: -17.3,
				target_lufs: null,
				limiter_lufs: -13.8,
				correction_db: -3.5,
				first_pass_true_peak_dbtp: 2.2,
			}),
		).toBeUndefined();
		expect(
			forecastWarning({
				final_lufs: null,
				target_lufs: -14,
				limiter_lufs: null,
				correction_db: 0,
				first_pass_true_peak_dbtp: null,
			}),
		).toBeUndefined();
	});

	test("an unnamed overshoot still says what it can (no moment, no sounds, no limiter reading)", () => {
		const text = forecastWarning({
			final_lufs: -17.3,
			target_lufs: -14,
			limiter_lufs: null,
			correction_db: -3.5,
			first_pass_true_peak_dbtp: null,
		});
		expect(text).toContain("above the ceiling");
		expect(text).not.toContain("After the limiter");
		expect(text).not.toContain("around");
	});
});

describe("forecastWarning: a sound above the target is a level to lower, not an overshoot to remove", () => {
	test("above the target with a correction: the text does not send the person after the overshoot", () => {
		const text = forecastWarning({
			final_lufs: -7.1,
			target_lufs: -14,
			limiter_lufs: -3.4,
			correction_db: -3.7,
			first_pass_true_peak_dbtp: 2.4,
			overshoot: { at_us: 10_729, sounds },
		});
		expect(text).toContain("6.9 LU above the style's -14 LUFS");
		expect(text).toContain("After the limiter the mix reads -3.4 LUFS");
		expect(text).toContain("already lowers the whole file by 3.7 dB");
		expect(text).toContain("lower the narration, music or sound effect levels");
		// removing the overshoot would make it louder still
		expect(text).not.toContain("What can change it");
		expect(text).not.toContain("None is certain");
	});

	test("above the target without a correction: the same advice, no turn-down sentence", () => {
		const text = forecastWarning({
			final_lufs: -11,
			target_lufs: -14,
			limiter_lufs: -11,
			correction_db: 0,
			first_pass_true_peak_dbtp: -2,
		});
		expect(text).toContain("3 LU above");
		expect(text).toContain("lower the narration, music or sound effect levels");
		expect(text).not.toContain("already lowers");
	});
});
