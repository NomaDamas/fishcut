// The planner's one mix point (#390) measured by the same probe AC-3 uses: ffmpeg ebur128 true peak. The core
// test (packages/core/planner/planner-audio.test.ts) checks the limiter with the planner's own 4x meter; this
// one checks that an independent meter agrees, on the 48 kHz float PCM before any encoder.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { renderMix } from "../../../packages/core/planner/index.ts";
import { Planner } from "../../../packages/core/planner/planner.ts";
import {
	audioDocument,
	RATE,
	sine,
} from "../../../packages/core/test/fixtures/audio-document.ts";
import { truePeakDbtp } from "../lib/true-peak.ts";
import { cleanTemps, tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

/** 32-bit float stereo WAV. */
function wav(channels: Float32Array[], rate: number): Uint8Array {
	const n = channels[0]?.length ?? 0;
	const c = channels.length;
	const data = n * c * 4;
	const buf = new ArrayBuffer(44 + data);
	const v = new DataView(buf);
	const str = (o: number, s: string) => {
		for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
	};
	str(0, "RIFF");
	v.setUint32(4, 36 + data, true);
	str(8, "WAVE");
	str(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 3, true); // IEEE float
	v.setUint16(22, c, true);
	v.setUint32(24, rate, true);
	v.setUint32(28, rate * c * 4, true);
	v.setUint16(32, c * 4, true);
	v.setUint16(34, 32, true);
	str(36, "data");
	v.setUint32(40, data, true);
	for (let i = 0; i < n; i++)
		for (let k = 0; k < c; k++)
			v.setFloat32(
				44 + (i * c + k) * 4,
				(channels[k] as Float32Array)[i] as number,
				true,
			);
	return new Uint8Array(buf);
}

// fs/4 at 45° puts every sample 3 dB under the waveform peak; 11,987 Hz is where ebur128 reads highest.
for (const hz of [RATE / 4, 11_987])
	test(`hot two-track mix at ${hz} Hz: ffmpeg ebur128 reads the input over 0 dBTP and the planner mix at or below -1 dBTP`, async () => {
		const hot = sine(10, hz, 0.95, Math.PI / 4);
		const doc = audioDocument([
			{ id: "a", at_us: 0, duration_us: 3_000_000 },
			{ id: "b", at_us: 1_000_000, duration_us: 2_000_000 },
		]);
		const planner = new Planner(doc);
		const pcm = () => hot;
		const dir = await tempDir("planner-peak-");
		// Input reference: the same sum with no limiter (gain 1 everywhere).
		const raw = [new Float32Array(3 * RATE), new Float32Array(3 * RATE)];
		const src = hot.channels[0] as Float32Array;
		for (let i = 0; i < 3 * RATE; i++) {
			const x =
				(src[i] as number) + (i >= RATE ? (src[i - RATE] as number) : 0);
			(raw[0] as Float32Array)[i] = x;
			(raw[1] as Float32Array)[i] = x;
		}
		const inFile = join(dir, "in.wav");
		await Bun.write(inFile, wav(raw, RATE));
		const outFile = join(dir, "out.wav");
		await Bun.write(
			outFile,
			wav(renderMix(planner, pcm, { from: 0, to: 3 * RATE }), RATE),
		);
		const input = await truePeakDbtp(inFile);
		const output = await truePeakDbtp(outFile);
		console.log(
			`${hz} Hz ffmpeg ebur128 true peak: input ${input} dBTP, planner mix ${output} dBTP`,
		);
		expect(input).toBeGreaterThan(0);
		expect(output).toBeLessThanOrEqual(-1);
	});
