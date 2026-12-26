// #1347: a video with alpha is derived to one stacked H.264 stream, decoded by WebCodecs in the real export page
// (Electron), and drawn with its alpha kept: over a blue bottom track the transparent third shows blue, the half
// transparent third a blend, the opaque third red.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { playable } from "../src/derived-media.ts";
import { renderFrames } from "../src/export/render.ts";

const temp = mkdtempSync(join(tmpdir(), "export-alpha-stacked-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const W = 96;
const H = 32;
function sh(args: string[]): Uint8Array {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
}

describe("alpha through the export page", () => {
	test("ProRes 4444 -> stacked H.264 -> WebCodecs keeps the alpha", async () => {
		const mov = join(temp, "alpha.mov");
		sh([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`color=c=red:s=${W}x${H}:d=1:r=10,format=rgba,geq=r='255':g='0':b='0':a='if(lt(X,32),0,if(lt(X,64),128,255))'`,
			"-c:v",
			"prores_ks",
			"-profile:v",
			"4444",
			"-pix_fmt",
			"yuva444p10le",
			mov,
		]);
		const got = await playable(mov, join(temp, "derived"));
		expect(got.stacked).toBe(true);
		const kinds = createDefaultKinds();
		const solid = createAsset(kinds, {
			id: "b",
			kind: "video",
			props: { width: W, height: H, duration_us: 1_000_000, has_audio: false },
		});
		const blue = join(temp, "blue.mp4");
		sh([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`color=c=0x0000ff:s=${W}x${H}:d=1:r=10`,
			"-pix_fmt",
			"yuv420p",
			"-c:v",
			"libx264",
			blue,
		]);
		const clip = createAsset(kinds, {
			id: "a",
			kind: "video",
			props: { width: W, height: H, duration_us: 1_000_000, has_audio: false },
		});
		const seg = (id: string, asset: string) =>
			createSegment(kinds, {
				id,
				kind: "video",
				asset_id: asset,
				at_us: 0,
				duration_us: 1_000_000,
			});
		const doc = {
			...createDocument({
				name: "t",
				canvas: { width: W, height: H, fps: { num: 10, den: 1 } },
			}),
			assets: [solid, clip],
			tracks: [
				createTrack({
					id: "lo",
					type: "visual",
					layer: 0,
					segments: [seg("s0", "b")],
				}),
				createTrack({
					id: "hi",
					type: "visual",
					layer: 1,
					segments: [seg("s1", "a")],
				}),
			],
		};
		const out = join(temp, "out.mkv");
		const res = await renderFrames({
			doc: doc as never,
			sources: {
				b: { file: blue, kind: "video", alpha: false },
				a: {
					file: got.file,
					kind: "video",
					alpha: true,
					stacked: true,
				},
			},
			fontDirs: [],
			mode: "export",
			kind: "lossless",
			out,
			workDir: join(temp, "work"),
			frames: [0, 5],
		});
		expect(res.decoders.a).toBe("webcodecs");
		const raw = sh([
			FFMPEG,
			"-v",
			"error",
			"-i",
			out,
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		const px = (f: number, x: number) => {
			const i = (f * W * H + (H / 2) * W + x) * 3;
			return [raw[i], raw[i + 1], raw[i + 2]] as number[];
		};
		for (const f of [0, 1]) {
			const [r0, g0, b0] = px(f, 16);
			expect(r0).toBeLessThan(25);
			expect(g0).toBeLessThan(25);
			expect(b0).toBeGreaterThan(230);
			const [r1, , b1] = px(f, 48);
			expect(Math.abs((r1 as number) - 128)).toBeLessThan(25);
			expect(Math.abs((b1 as number) - 127)).toBeLessThan(25);
			const [r2, g2, b2] = px(f, 80);
			expect(r2).toBeGreaterThan(230);
			expect(g2).toBeLessThan(25);
			expect(b2).toBeLessThan(25);
		}
	}, 120_000);

	test("an RGBA Animation clip keeps its pure green through the derived copy and the export page (#1305)", async () => {
		const mov = join(temp, "green.mov");
		sh([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`color=c=0x00ff00:s=${W}x${H}:d=1:r=10,format=rgba`,
			"-c:v",
			"qtrle",
			mov,
		]);
		const got = await playable(mov, join(temp, "derived-green"));
		const kinds = createDefaultKinds();
		const clip = createAsset(kinds, {
			id: "a",
			kind: "video",
			props: { width: W, height: H, duration_us: 1_000_000, has_audio: false },
		});
		const doc = {
			...createDocument({
				name: "t",
				canvas: { width: W, height: H, fps: { num: 10, den: 1 } },
			}),
			assets: [clip],
			tracks: [
				createTrack({
					id: "hi",
					type: "visual",
					layer: 0,
					segments: [
						createSegment(kinds, {
							id: "s1",
							kind: "video",
							asset_id: "a",
							at_us: 0,
							duration_us: 1_000_000,
						}),
					],
				}),
			],
		};
		const out = join(temp, "green.mkv");
		await renderFrames({
			doc: doc as never,
			sources: {
				a: { file: got.file, kind: "video", alpha: true, stacked: true },
			},
			fontDirs: [],
			mode: "export",
			kind: "lossless",
			out,
			workDir: join(temp, "work-green"),
			frames: [0],
		});
		const raw = sh([
			FFMPEG,
			"-v",
			"error",
			"-i",
			out,
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		const i = ((H / 2) * W + W / 2) * 3;
		expect(raw[i]).toBeLessThan(12);
		expect(raw[i + 1]).toBeGreaterThan(248);
		expect(raw[i + 2]).toBeLessThan(12);
	}, 120_000);
});
