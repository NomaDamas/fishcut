// Word starts of recorded speech (#1716, rules.json `recorded_onset`): the rule on synthetic word and pause lists, and
// the pauses measured in a synthetic signal relative to its peak. All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { ProviderError } from "../provider.ts";
import { recordedOnsets } from "./align-words.ts";
import { detectSilences, parseMaxVolume, recordedPauses } from "./audio.ts";
import { SPEECH_RULES } from "./estimate.ts";

const root = mkdtempSync(join(tmpdir(), "fc-onset."));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const pause = (from: number, to: number) => ({
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const starts = (words: readonly { start_us: number }[]) =>
	words.map((x) => x.start_us / 1e6);

describe("recordedOnsets: the rule (#1716)", () => {
	const rules = SPEECH_RULES.recorded_onset;

	// f2e0cabc0 (#1716): shifting a word onto a nearby pause end must preserve its end, order, and the preceding speech.
	test("pause corrections obey both microsecond limits and leave preceding sounds in order", () => {
		for (const origin of [800_000, 2_000_000, 51_000_000]) {
			for (const delta of [-200_001, -200_000, -1, 0, 1, 200_000, 200_001]) {
				for (const blocks of [false, true]) {
					const previous = {
						text: ".",
						start_us: origin - 400_000,
						end_us: origin + (blocks ? 1 : -1),
					};
					const word = {
						text: "말",
						start_us: origin + delta,
						end_us: origin + 500_000,
					};
					const words = [word, previous];
					const result = recordedOnsets(words, [
						{ start_us: origin - 350_000, end_us: origin },
					]);
					const move = !blocks && delta !== 0 && Math.abs(delta) <= 200_000;
					expect(result).toEqual({
						words: [
							{ ...word, start_us: move ? origin : word.start_us },
							previous,
						],
						moved: Number(move),
					});
				}
			}
		}
	});

	test("the rule's numbers are the ones #1716 measured", () => {
		expect(rules).toMatchObject({
			below_peak_db: 35,
			min_silence_us: 80_000,
			late_us: 200_000,
			max_shift_us: 200_000,
		});
		expect(rules._about).toContain("n=7");
		expect(rules._about).toContain("2026-11-25");
		// the narration rule of #748 stays as it was
		expect(SPEECH_RULES.onset).toMatchObject({
			threshold_db: -40,
			min_silence_us: 80_000,
		});
	});

	test("a start inside a pause moves to the pause's end", () => {
		const r = recordedOnsets(
			[w("앞", 0.1, 0.6), w("뒤", 0.75, 1.2)],
			[pause(0.65, 0.9)],
		);
		expect(starts(r.words)).toEqual([0.1, 0.9]);
		expect(r.words[1]?.end_us).toBe(1_200_000);
		expect(r.moved).toBe(1);
	});

	test("a start up to late_us after a pause moves back to the pause's end; the word before stays", () => {
		const r = recordedOnsets(
			[w("앞", 0.1, 0.7), w("뒤", 1.06, 1.5)],
			[pause(0.65, 0.9)],
		);
		// the word before the pause ends inside it and keeps its times
		expect(r.words[0]).toEqual(w("앞", 0.1, 0.7));
		expect(starts(r.words)).toEqual([0.1, 0.9]);
		expect(r.moved).toBe(1);
	});

	test("beyond the bounds the start stays: later than late_us after the pause, or more than max_shift_us inside it", () => {
		const late = [w("앞", 0.1, 0.6), w("뒤", 0.9 + 0.201, 1.5)];
		expect(recordedOnsets(late, [pause(0.65, 0.9)])).toEqual({
			words: late,
			moved: 0,
		});
		const deep = [w("앞", 0.1, 0.6), w("뒤", 0.66, 1.5)];
		expect(recordedOnsets(deep, [pause(0.65, 0.9)])).toEqual({
			words: deep,
			moved: 0,
		});
		// the same words with the bound widened move: the bound is what kept them
		expect(
			recordedOnsets(deep, [pause(0.65, 0.9)], {
				late_us: 200_000,
				max_shift_us: 300_000,
			}).moved,
		).toBe(1);
	});

	test("no pauses: every word as heard", () => {
		const words = [w("하나", 0.1, 0.5), w("둘", 0.9, 1.3)];
		const r = recordedOnsets(words, []);
		expect(r.moved).toBe(0);
		expect(r.words).toEqual(words);
		expect(r.words[1]).toBe(words[1]);
	});

	test("a pause that runs to the word's end does not empty the word", () => {
		const words = [w("앞", 0.1, 0.5), w("뒤", 0.7, 0.85)];
		expect(recordedOnsets(words, [pause(0.6, 0.9)]).moved).toBe(0);
		expect(recordedOnsets(words, [pause(0.6, 0.85)]).moved).toBe(0);
	});

	test("a lone mark is not the first word after a pause; a start never moves into or before a word heard ahead of it", () => {
		// the mark inside the pause is passed over: the word after it moves
		const marked = recordedOnsets(
			[w("앞", 0.1, 0.6), w(".", 0.7, 0.75), w("뒤", 1.0, 1.5)],
			[pause(0.65, 0.9)],
		);
		expect(starts(marked.words)).toEqual([0.1, 0.7, 0.9]);
		expect(marked.moved).toBe(1);
		// a mark heard after the pause's end stays ahead of the word: the word keeps its start
		const after = [w("앞", 0.1, 0.6), w(".", 0.95, 1.0), w("뒤", 1.05, 1.5)];
		expect(recordedOnsets(after, [pause(0.65, 0.9)])).toEqual({
			words: after,
			moved: 0,
		});
		// the word before is heard past the pause's end: the pause is not between them
		const over = [w("앞", 0.1, 0.95), w("뒤", 1.0, 1.5)];
		expect(recordedOnsets(over, [pause(0.65, 0.9)]).moved).toBe(0);
	});

	test("each pause moves its own first word once, in the order the words came", () => {
		const r = recordedOnsets(
			[w("셋", 2.1, 2.5), w("하나", 0.1, 0.5), w("둘", 1.05, 1.6)],
			[pause(1.7, 2.0), pause(0.6, 1.0)],
		);
		expect(r.words.map((x) => x.text)).toEqual(["셋", "하나", "둘"]);
		expect(starts(r.words)).toEqual([2.0, 0.1, 1.0]);
		expect(r.moved).toBe(2);
	});
});

async function ffmpeg(args: string[]): Promise<void> {
	const p = Bun.spawn([FFMPEG, "-nostdin", "-y", "-v", "error", ...args], {
		stderr: "pipe",
	});
	if ((await p.exited) !== 0)
		throw new Error(await new Response(p.stderr).text());
}

describe("recordedPauses: pauses below the file's peak (#1716)", () => {
	test("a quiet hum between two loud stretches is a pause at peak - 35 dB, not at the narration's -40 dB", async () => {
		// a 0.9 tone (-0.9 dBFS), 0.3 s of a 0.012 hum (-38.4 dBFS, room noise), the tone again
		const src = join(root, "speech.wav");
		await ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"aevalsrc='if(between(t,1.0,1.3),0.012*sin(2*PI*120*t),0.9*sin(2*PI*440*t))':s=24000:d=2",
			"-c:a",
			"pcm_s16le",
			src,
		]);
		const pauses = await recordedPauses(src);
		expect(pauses).toHaveLength(1);
		const [p] = pauses as [{ start_us: number; end_us: number }];
		expect(Math.abs(p.start_us - 1_000_000)).toBeLessThan(20_000);
		expect(Math.abs(p.end_us - 1_300_000)).toBeLessThan(20_000);
		const narration = await detectSilences(src, {
			thresholdDb: SPEECH_RULES.onset.threshold_db,
			minSilenceUs: SPEECH_RULES.onset.min_silence_us,
		});
		expect(narration).toEqual([]);
		// rule off (no pauses) and on: the word heard 80 ms late starts where the hum ends
		const heard = [w("one", 0.1, 0.95), w("two", 1.38, 1.9)];
		expect(starts(recordedOnsets(heard, []).words)).toEqual([0.1, 1.38]);
		const on = recordedOnsets(heard, pauses);
		expect(on.moved).toBe(1);
		expect(on.words[1]?.start_us).toBe(p.end_us);
	});

	test("a file ffmpeg cannot read, or one with no sound, is refused for the caller to pass the words through", async () => {
		const fake = join(root, "fake.mp4");
		writeFileSync(fake, "fake bytes of a clip");
		await expect(recordedPauses(fake)).rejects.toBeInstanceOf(ProviderError);
		const picture = join(root, "picture.mp4");
		await ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=black:s=16x16:d=0.5",
			"-c:v",
			"mpeg4",
			picture,
		]);
		await expect(recordedPauses(picture)).rejects.toBeInstanceOf(ProviderError);
		expect(parseMaxVolume("[Parsed_volumedetect_0] max_volume: -inf dB")).toBe(
			undefined,
		);
		expect(parseMaxVolume("[Parsed_volumedetect_0] max_volume: -0.9 dB")).toBe(
			-0.9,
		);
	});
});
