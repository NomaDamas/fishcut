// A phone clip is stored sideways with a display matrix. The probe records the shown size and the turn, and the
// mp4 reader the compositor decodes with reads the same turn from the same file.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { demuxMp4, quarterTurns } from "@fishcut/core/compositor";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { ffprobe } from "../src/media-cache.ts";

let dir: string;

function ffmpeg(args: string[]): void {
	const r = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		...args,
	]);
	if (r.exitCode !== 0) throw new Error(r.stderr.toString().slice(-300));
}

/** 320x180 stored; `ccw` is ffmpeg's display_rotation (counterclockwise degrees). */
function clip(name: string, ccw: number): string {
	const plain = join(dir, "plain.mp4");
	const out = join(dir, name);
	ffmpeg([
		"-f",
		"lavfi",
		"-i",
		"testsrc=s=320x180:d=0.5:r=30",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		plain,
	]);
	ffmpeg(["-display_rotation", String(ccw), "-i", plain, "-c", "copy", out]);
	return out;
}

beforeAll(() => {
	dir = mkdtempSync(join("/tmp", "fc-rotation."));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("display rotation of a video file", () => {
	// d9589d023 (#947), 660e31321 (#1882): equivalent display matrices produce the same shown size and clockwise turn.
	test("probe and demux agree on the normalized quarter turn for a family of phone display matrices", async () => {
		for (const quarters of [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5]) {
			const file = clip(`generated-${quarters}.mp4`, quarters * 90);
			const turn = (((-quarters % 4) + 4) % 4) * 90;
			const odd = turn % 180 !== 0;
			expect(await ffprobe(file), String(quarters)).toMatchObject({
				rotation: turn,
				width: odd ? 180 : 320,
				height: odd ? 320 : 180,
			});
			expect(
				demuxMp4(new Uint8Array(readFileSync(file))),
				String(quarters),
			).toMatchObject({ rotation: turn, width: 320, height: 180 });
		}
	});
	test("-90 (a phone held upright): shown 180x320, turn 90 clockwise, the reader agrees", async () => {
		const file = clip("cw90.mp4", -90);
		const m = await ffprobe(file);
		expect(m).toMatchObject({ width: 180, height: 320, rotation: 90 });
		const track = demuxMp4(new Uint8Array(readFileSync(file)));
		expect(track).toMatchObject({ width: 320, height: 180, rotation: 90 });
	});

	test("90 (the other way): shown 180x320, turn 270", async () => {
		const file = clip("ccw90.mp4", 90);
		expect(await ffprobe(file)).toMatchObject({
			width: 180,
			height: 320,
			rotation: 270,
		});
		expect(demuxMp4(new Uint8Array(readFileSync(file))).rotation).toBe(270);
	});

	test("180 keeps the size", async () => {
		const file = clip("r180.mp4", 180);
		expect(await ffprobe(file)).toMatchObject({
			width: 320,
			height: 180,
			rotation: 180,
		});
		expect(demuxMp4(new Uint8Array(readFileSync(file))).rotation).toBe(180);
	});

	test("no matrix: coded size, no turn", async () => {
		const file = clip("plain-copy.mp4", 0);
		expect(await ffprobe(file)).toMatchObject({
			width: 320,
			height: 180,
			rotation: 0,
		});
		expect(demuxMp4(new Uint8Array(readFileSync(file))).rotation).toBe(0);
		expect(quarterTurns(270)).toBe(3);
	});
});
