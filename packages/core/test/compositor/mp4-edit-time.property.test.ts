import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demuxMp4 } from "../../compositor/index.ts";
import { FFMPEG, FFPROBE } from "../../ffmpeg/index.ts";

// d38e23217 (#1412): ignoring the MP4 edit list delayed the first displayed sample by the H.264 encoder's reorder delay.
test("every demuxed H.264 presentation timestamp agrees with ffprobe across encoder delays and frame rates", () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-mp4-edit-"));
	try {
		const file = join(dir, "synthetic.mp4");
		for (const rate of ["24", "30000/1001", "50"]) {
			for (const bFrames of [0, 1, 3]) {
				execFileSync(FFMPEG, [
					"-nostdin",
					"-v",
					"error",
					"-y",
					"-f",
					"lavfi",
					"-i",
					`testsrc2=size=32x32:rate=${rate}`,
					"-frames:v",
					"12",
					"-c:v",
					"libx264",
					"-bf",
					String(bFrames),
					"-x264-params",
					"b-adapt=0",
					"-threads",
					"1",
					"-video_track_timescale",
					"90000",
					file,
				]);
				const packetTimes = execFileSync(
					FFPROBE,
					[
						"-v",
						"error",
						"-select_streams",
						"v:0",
						"-show_packets",
						"-show_entries",
						"packet=pts",
						"-of",
						"csv=p=0",
						file,
					],
					{ encoding: "utf8" },
				)
					.trim()
					.split(/\s+/)
					.map(Number);
				expect(packetTimes).toHaveLength(12);
				const actual = demuxMp4(readFileSync(file));
				expect(actual.timescale).toBe(90_000);
				expect(actual.samples.map((sample) => sample.cts)).toEqual(packetTimes);
				expect(Math.min(...packetTimes)).toBe(0);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
