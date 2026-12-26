// Tiny real media for tests: an mp4 made with the pinned ffmpeg and a one-second wav written by hand.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";

function wav(): Buffer {
	const samples = Buffer.alloc(8000 * 2);
	const h = Buffer.alloc(44);
	h.write("RIFF", 0);
	h.writeUInt32LE(36 + samples.length, 4);
	h.write("WAVEfmt ", 8);
	h.writeUInt32LE(16, 16);
	h.writeUInt16LE(1, 20);
	h.writeUInt16LE(1, 22);
	h.writeUInt32LE(8000, 24);
	h.writeUInt32LE(16000, 28);
	h.writeUInt16LE(2, 32);
	h.writeUInt16LE(16, 34);
	h.write("data", 36);
	h.writeUInt32LE(samples.length, 40);
	return Buffer.concat([h, samples]);
}

/** Writes real.mp4 and real.wav into `dir` and returns their paths. */
export function makeRealMedia(dir: string): { mp4: string; wav: string } {
	mkdirSync(dir, { recursive: true });
	const mp4 = join(dir, "real.mp4");
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"testsrc=duration=0.5:size=64x64:rate=10",
		"-pix_fmt",
		"yuv420p",
		"-y",
		mp4,
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr.toString()}`);
	const w = join(dir, "real.wav");
	writeFileSync(w, wav());
	return { mp4, wav: w };
}
