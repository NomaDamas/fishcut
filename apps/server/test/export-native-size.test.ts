// An export larger than the document is drawn at its own size (#2207): the page scales the plan to the output size, so a
// picture bigger than the document keeps its own pixels and nothing is enlarged by ffmpeg. The drawing size rule is pure;
// the pixel check runs the real Chromium page. Skipped without the Electron binary unless FISHCUT_E2E_REQUIRE=1, like the
// other export tests.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	COMPOUND_MEDIA,
	flatDocument,
} from "../../../packages/core/test/fixtures/compound-document.ts";
import { findElectron } from "../src/export/electron.ts";
import { LIBRARY_FONTS } from "../src/export/fonts.ts";
import { drawSize, renderFrames } from "../src/export/render.ts";
import { exportSources, projectFile } from "../src/export/sources.ts";

const kinds = createDefaultKinds();

function document(width: number, height: number): VideoDocument {
	return {
		...createDocument({
			name: "native-size",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		canvas: { width, height, fps: { num: 30, den: 1 } },
	};
}

describe("drawSize", () => {
	const doc = document(1080, 1920);
	const out = (width: number, height: number) => ({ width, height });
	test("an encoded export larger than the document draws at the output size", () => {
		expect(drawSize(doc, "encoded", out(2160, 3840))).toEqual(out(2160, 3840));
		expect(drawSize(doc, "encoded", out(1440, 2560))).toEqual(out(1440, 2560));
		expect(drawSize(doc, "encoded", out(4320, 7680))).toEqual(out(4320, 7680));
	});
	test("the document's own size or a smaller one draws at the document size (ffmpeg scales down)", () => {
		expect(drawSize(doc, "encoded", out(1080, 1920))).toEqual(out(1080, 1920));
		expect(drawSize(doc, "encoded", out(720, 1280))).toEqual(out(1080, 1920));
		expect(drawSize(doc, "encoded", out(480, 854))).toEqual(out(1080, 1920));
	});
	test("an odd canvas exported at its default size does not take the larger path", () => {
		// the default export size of 1081x1921 is 1082x1922 (even), one pixel more than the document
		expect(drawSize(document(1081, 1921), "encoded", out(1082, 1922))).toEqual(
			out(1081, 1921),
		);
	});
	test("lossless captures and a missing encode keep the document size by default", () => {
		expect(drawSize(doc, "lossless", out(2160, 3840))).toEqual(out(1080, 1920));
		expect(drawSize(doc, "encoded", undefined)).toEqual(out(1080, 1920));
	});
	test("an explicit thumbnail size overrides the lossless default", () => {
		expect(drawSize(doc, "lossless", undefined, out(360, 640))).toEqual(
			out(360, 640),
		);
	});
	test("a landscape document", () => {
		expect(drawSize(document(1920, 1080), "encoded", out(3840, 2160))).toEqual(
			out(3840, 2160),
		);
	});
});

const temp = mkdtempSync(join(tmpdir(), "export-native-size-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

let electron: string | undefined;
try {
	electron = findElectron();
} catch (e) {
	// FISHCUT_E2E_REQUIRE=1 (the Proof): a missing program fails the run instead of skipping it
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	electron = undefined;
}
if (process.env.FISHCUT_E2E_REQUIRE === "1" && !existsSync(FFMPEG))
	throw new Error(`the pinned ffmpeg is missing: ${FFMPEG}`);

function run(args: string[]): void {
	const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
}

test.skipIf(!electron || !existsSync(FFMPEG))(
	"a picture of the output's size keeps its own pixels in an export larger than the document, and is not scaled at the document's size",
	async () => {
		// a 1-pixel checkerboard: everything a document-sized drawing loses
		const w = 128;
		const h = 224;
		const png = join(temp, "checker.png");
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`color=c=black:s=${w}x${h},format=gray,geq=lum='255*mod(X+Y\\,2)'`,
			"-frames:v",
			"1",
			png,
		]);
		const image = createAsset(kinds, {
			id: "asset_img",
			kind: "image",
			source: { root: "project", path: "checker.png", sha256: "a".repeat(64) },
			props: { width: w, height: h },
		});
		const base = document(w / 2, h / 2);
		const doc: VideoDocument = {
			...base,
			assets: [image],
			tracks: [
				createTrack({
					id: "t",
					type: "visual",
					name: "t",
					layer: 0,
					segments: [
						createSegment(kinds, {
							id: "s",
							kind: "image",
							asset_id: "asset_img",
							at_us: 0,
							duration_us: 1_000_000,
							props: {},
						}),
					],
				}),
			],
		};
		const draw = async (name: string, width: number, height: number) => {
			const out = join(temp, `${name}.mp4`);
			await renderFrames({
				doc,
				sources: { asset_img: { file: png, kind: "image", alpha: false } },
				fontDirs: [],
				mode: "export",
				kind: "encoded",
				out,
				video: {
					encoder: "libx264",
					args: ["-pix_fmt", "yuv444p"],
					width,
					height,
					container: "mp4",
					crf: 0,
				},
				frames: [0],
				workDir: join(temp, `work-${name}`),
			});
			const raw = join(temp, `${name}.gray`);
			run([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-i",
				out,
				"-frames:v",
				"1",
				"-pix_fmt",
				"gray",
				"-f",
				"rawvideo",
				raw,
			]);
			return readFileSync(raw);
		};
		// the mean absolute difference from the checkerboard (video range 16..235 is allowed for)
		const spread = (px: Buffer) => {
			let lo = 255;
			let hi = 0;
			for (const v of px) {
				if (v < lo) lo = v;
				if (v > hi) hi = v;
			}
			// the checker's neighbours: how far apart two pixels side by side are, on average
			let diff = 0;
			for (let y = 0; y < h; y++)
				for (let x = 1; x < w; x++)
					diff += Math.abs(
						(px[y * w + x] as number) - (px[y * w + x - 1] as number),
					);
			return { lo, hi, edge: diff / (h * (w - 1)) };
		};
		// output of 2x the document: drawn at 128x224, the checker survives to the pixel
		const native = spread(await draw("native", w, h));
		expect(native.edge).toBeGreaterThan(180);
		expect(native.hi - native.lo).toBeGreaterThan(200);
		// the same picture at the document's size and then scaled up (the earlier path) is a grey blur
		const scaledUp = spread(
			await (async () => {
				await renderFrames({
					doc,
					sources: { asset_img: { file: png, kind: "image", alpha: false } },
					fontDirs: [],
					mode: "export",
					kind: "lossless",
					out: join(temp, "doc-size.mkv"),
					frames: [0],
					workDir: join(temp, "work-doc-size"),
				});
				const raw = join(temp, "doc-size.gray");
				run([
					FFMPEG,
					"-v",
					"error",
					"-y",
					"-i",
					join(temp, "doc-size.mkv"),
					"-frames:v",
					"1",
					"-vf",
					`scale=${w}:${h}:flags=lanczos`,
					"-pix_fmt",
					"gray",
					"-f",
					"rawvideo",
					raw,
				]);
				return readFileSync(raw);
			})(),
		);
		expect(scaledUp.edge).toBeLessThan(native.edge / 4);
	},
	120_000,
);

type Seg = VideoDocument["tracks"][number]["segments"][number];

test.skipIf(!electron || !existsSync(FFMPEG))(
	"a mask, motion blur, text effects and an adjustment layer drawn at 2x equal the 1x export once averaged down: every length of the plan follows the grid",
	async () => {
		const W = 640;
		const H = 360;
		const project = join(temp, "project");
		mkdirSync(join(project, "media"), { recursive: true });
		const clip = (id: keyof typeof COMPOUND_MEDIA, src: string, vf?: string) =>
			run([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				`${src}=s=${W}x${H}:r=30:d=6`,
				...(vf ? ["-vf", vf] : []),
				"-pix_fmt",
				"yuv420p",
				join(project, "media", COMPOUND_MEDIA[id]),
			]);
		clip("asset-inner-a", "testsrc2");
		clip("asset-inner-b", "testsrc", "hue=h=120");
		// the fixture names a sound file too; the export opens every file the document names
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=f=440:d=6",
			join(project, "media", COMPOUND_MEDIA["asset-inner-sound"]),
		]);
		const withSeg = (
			doc: VideoDocument,
			id: string,
			f: (s: Seg) => Seg,
		): VideoDocument => ({
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => (s.id === id ? f(s) : s)),
			})),
		});
		const props =
			(extra: Record<string, unknown>) =>
			(s: Seg): Seg => ({
				...s,
				props: { ...s.props, ...extra } as Seg["props"],
			});
		// the flat compound fixture, centred and larger so a mask and a move show
		const base = () => {
			let d = flatDocument();
			for (const id of ["flat-a", "flat-b"])
				d = withSeg(
					d,
					id,
					props({ x: 0, scale_x: 0.8, scale_y: 0.8, opacity: 1 }),
				);
			return d;
		};
		const variants: Record<string, VideoDocument> = {
			mask: withSeg(
				withSeg(
					base(),
					"flat-a",
					props({
						mask: "circle",
						mask_feather: 0.3,
						mask_width: 0.7,
						mask_height: 0.7,
					}),
				),
				"flat-b",
				props({
					mask: "rectangle",
					mask_round: 0.4,
					mask_rotation: 20,
					mask_feather: 0.05,
				}),
			),
			motion_blur: withSeg(
				base(),
				"flat-a",
				(s) =>
					({
						...props({ motion_blur: 1 })(s),
						keyframes: {
							x: [
								{ at_us: 0, value: -0.4, interp: "linear" },
								{ at_us: 700_000, value: 0.4, interp: "linear" },
							],
						},
					}) as Seg,
			),
			text_effects: withSeg(
				{
					...base(),
					assets: base().assets.map((a) =>
						a.id === "asset-inner-text"
							? {
									...a,
									props: {
										...a.props,
										font_size: 64,
										stroke_width: 5,
										stroke_color: "#ff0000",
										shadow_color: "#000000",
										shadow_blur: 8,
										shadow_distance: 10,
										glow_color: "#00ffff",
										glow_size: 20,
									},
								}
							: a,
					),
				},
				"flat-t",
				props({ x: 0, scale_x: 1, scale_y: 1, opacity: 1 }),
			),
			adjustment_layer: (() => {
				const d = base();
				const layer = createAsset(kinds, {
					id: "asset-layer",
					kind: "adjustment",
					props: {},
				});
				const seg = createSegment(kinds, {
					id: "s-layer",
					kind: "adjustment",
					asset_id: "asset-layer",
					at_us: 0,
					duration_us: 1_500_000,
					props: { contrast: 0.4, saturation: -0.5, vignette: 0.5 },
				});
				return {
					...d,
					assets: [...d.assets, layer],
					tracks: [
						...d.tracks,
						createTrack({
							id: "layer",
							type: "visual",
							name: "layer",
							layer: 9,
							segments: [seg],
						}),
					],
				};
			})(),
		};
		const frames = [5, 12, 20, 35];
		/** The frames at `width`x`height`, area-averaged down to the document size, as rgb24. */
		const draw = async (
			doc: VideoDocument,
			name: string,
			width: number,
			height: number,
		) => {
			const sources = exportSources(doc, (m) => projectFile(project, m), {});
			const out = join(temp, `${name}.mp4`);
			await renderFrames({
				doc,
				sources: sources.visual,
				fontDirs: [LIBRARY_FONTS],
				mode: "export",
				kind: "encoded",
				out,
				video: {
					encoder: "libx264",
					args: ["-pix_fmt", "yuv444p"],
					width,
					height,
					container: "mp4",
					crf: 0,
				},
				frames,
				workDir: join(temp, `work-${name}`),
			});
			const raw = join(temp, `${name}.rgb`);
			run([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-i",
				out,
				"-vf",
				`scale=${W}:${H}:flags=area`,
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				raw,
			]);
			return readFileSync(raw);
		};
		const psnr = (a: Buffer, b: Buffer) => {
			let se = 0;
			for (let i = 0; i < a.length; i++) {
				const d = (a[i] as number) - (b[i] as number);
				se += d * d;
			}
			return se === 0
				? Number.POSITIVE_INFINITY
				: 10 * Math.log10((255 * 255) / (se / a.length));
		};
		const frame = (all: Buffer, i: number) =>
			all.subarray(i * W * H * 3, (i + 1) * W * H * 3);
		const plain = await draw(base(), "plain-1x", W, H);
		for (const [name, doc] of Object.entries(variants)) {
			const one = await draw(doc, `${name}-1x`, W, H);
			const two = await draw(doc, `${name}-2x`, W * 2, H * 2);
			for (const [i, k] of frames.entries()) {
				// the effect shows (a variant that changed nothing would pass for nothing)
				const effect = psnr(frame(one, i), frame(plain, i));
				// the 2x drawing, averaged down, is the 1x drawing: a length left unscaled moves an edge or a blur by a
				// whole pixel and drops this under 25 dB; the effects themselves differ by their antialiasing only (>= 33 dB)
				const same = psnr(frame(one, i), frame(two, i));
				expect({ name, k, same: same >= 30 }).toEqual({
					name,
					k,
					same: true,
				});
				if (k === 20)
					expect({ name, effect: effect < 25 }).toEqual({
						name,
						effect: true,
					});
			}
		}
	},
	300_000,
);
