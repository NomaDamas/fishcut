// #2222, #1506: a render that fails in the real export page (Electron) says which step failed and why, and the parts
// survive every hop: page -> main process -> render.ts -> worker -> job record.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demuxMp4 } from "@fishcut/core/compositor";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { failureOf } from "@fishcut/core/protocol/failure";
import { RenderError, renderFrames } from "../src/export/render.ts";

const temp = mkdtempSync(join(tmpdir(), "export-failure-cause-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const [W, H] = [128, 96];

const good = join(temp, "good.mp4");
const made = Bun.spawnSync([
	FFMPEG,
	"-v",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	"testsrc=duration=2:size=128x96:rate=30",
	"-pix_fmt",
	"yuv420p",
	"-c:v",
	"libx264",
	"-bf",
	"0",
	"-g",
	"60",
	"-movflags",
	"+faststart",
	good,
]);
if (made.exitCode !== 0) throw new Error(`ffmpeg: ${made.stderr}`);

async function failRender(file: string, o: { out?: string } = {}) {
	const kinds = createDefaultKinds();
	const doc = {
		...createDocument({
			name: "t",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "asset_a",
				kind: "video",
				props: {
					width: W,
					height: H,
					duration_us: 2_000_000,
					has_audio: false,
				},
			}),
		],
		tracks: [
			createTrack({
				id: "t",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "s",
						kind: "video",
						asset_id: "asset_a",
						at_us: 0,
						duration_us: 2_000_000,
					}),
				],
			}),
		],
	};
	const error = await renderFrames({
		doc: doc as never,
		sources: { asset_a: { file, kind: "video", alpha: false } },
		fontDirs: [],
		mode: "export",
		kind: "lossless",
		out: o.out ?? join(temp, "out.mkv"),
		workDir: mkdtempSync(join(temp, "work-")),
	}).then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(RenderError);
	return failureOf(error);
}

describe("a failed render says its cause", () => {
	test("a damaged sample: the decoder's error, the file, the codec and the frame", async () => {
		const bytes = new Uint8Array(readFileSync(good));
		const track = demuxMp4(bytes);
		const broken = track.samples[20];
		if (!broken) throw new Error("the fixture has no sample 20");
		bytes.fill(0xff, broken.offset, broken.offset + broken.size);
		const file = join(temp, "damaged clip.mp4");
		writeFileSync(file, bytes);
		const failure = await failRender(file);
		expect(failure.code).toBe("frame_not_decoded");
		expect(failure.details).toMatchObject({
			step: "decode",
			reason: "decoder_error",
			file: "damaged clip.mp4",
			asset_id: "asset_a",
			codec: track.codec,
			width: W,
			height: H,
		});
		const details = failure.details as {
			error: { name: string; message: string };
		};
		expect(details.error.name).not.toBe("");
		expect(failure.message).toContain(details.error.name);
		expect(JSON.stringify(failure)).not.toContain(temp);
	}, 60_000);

	test("a file neither WebCodecs nor <video> takes: both reasons", async () => {
		const file = join(temp, "not-a-video.mp4");
		writeFileSync(file, "this is text");
		const failure = await failRender(file);
		expect(failure.code).toBe("source_unreadable");
		expect(failure.message).toContain("not-a-video.mp4");
		expect(failure.details).toMatchObject({
			step: "decode",
			file: "not-a-video.mp4",
			media_error: { code: expect.any(Number) },
			webcodecs: expect.any(String),
		});
	}, 60_000);

	test("the encoder stops: its exit code and words, not the closed pipe", async () => {
		const failure = await failRender(good, {
			out: join(temp, "no", "such", "folder", "out.mkv"),
		});
		expect(failure.code).toBe("render_failed");
		expect(failure.details).toMatchObject({ step: "encode" });
		expect(failure.message).toContain("ffmpeg exited");
		expect(failure.message).toContain("No such file or directory");
	}, 60_000);
});
