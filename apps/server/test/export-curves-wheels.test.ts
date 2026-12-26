// Colour curves and colour wheels (features `color-curves`, `color-wheels`) in a real export, on the Electron page's real
// Chromium canvas: the exported pixel is the one the compositor's own pixel functions give for the same look, and it is
// not the plain picture. Skipped without the Electron binary unless FISHCUT_E2E_REQUIRE=1, like the other export tests.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adjustPixels } from "@fishcut/core/compositor";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds, parseCurvePoints } from "@fishcut/core/kinds";
import { findElectron } from "../src/export/electron.ts";
import { renderFrames } from "../src/export/render.ts";

const temp = mkdtempSync(join(tmpdir(), "export-curves-wheels-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const kinds = createDefaultKinds();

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

const INVERT = "0,1 0.33,0.67 0.67,0.33 1,0";

test.skipIf(!electron || !existsSync(FFMPEG))(
	"an export draws a picture's curves and wheels like the compositor's pixel functions [feature: color-curves]",
	async () => {
		const png = join(temp, "grey.png");
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"color=c=0x6c6c6c:s=64x64:d=1",
			"-frames:v",
			"1",
			png,
		]);
		const image = createAsset(kinds, {
			id: "asset_img",
			kind: "image",
			source: { root: "project", path: "grey.png", sha256: "a".repeat(64) },
			props: { width: 64, height: 64 },
		});
		const look = {
			curve_r: INVERT,
			wheel_gain_b: 0.5,
			log_shadow_g: 0.5,
			log_range_down: 0.5,
		};
		const doc = (props: { [k: string]: string | number }) => {
			const base = createDocument({
				name: "curves-wheels",
				id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			});
			return {
				...base,
				canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
				assets: [image],
				tracks: [
					createTrack({
						id: "t",
						type: "visual",
						name: "t",
						layer: 0,
						segments: [
							createSegment(kinds, {
								id: "s-img",
								kind: "image",
								asset_id: "asset_img",
								at_us: 0,
								duration_us: 1_000_000,
								props,
							}),
						],
					}),
				],
			};
		};
		const draw = async (
			props: { [k: string]: string | number },
			name: string,
		) => {
			const out = join(temp, `${name}.raw`);
			const mkv = join(temp, `${name}.mkv`);
			await renderFrames({
				doc: doc(props),
				sources: { asset_img: { file: png, kind: "image", alpha: false } },
				fontDirs: [],
				mode: "export",
				kind: "lossless",
				out: mkv,
				frames: [0],
				workDir: join(temp, `work-${name}`),
			});
			run([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-i",
				mkv,
				"-frames:v",
				"1",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				out,
			]);
			const px = readFileSync(out);
			const at = 32 * 64 * 3 + 32 * 3;
			return [px[at], px[at + 1], px[at + 2]] as number[];
		};
		const plain = await draw({}, "plain");
		expect(plain.every((v) => Math.abs(v - 108) <= 2)).toBe(true);
		const looked = await draw(look, "looked");
		const expected = {
			data: Uint8ClampedArray.from([108, 108, 108, 255]),
			width: 1,
			height: 1,
		};
		adjustPixels(expected, {
			curves: { r: parseCurvePoints(INVERT) as number[] },
			wheels: {
				wheel_gain_b: 0.5,
				log_shadow_g: 0.5,
				log_range_down: 0.5,
			},
		});
		for (let c = 0; c < 3; c++)
			expect(
				Math.abs((looked[c] as number) - (expected.data[c] as number)),
			).toBeLessThanOrEqual(3);
		// and it is a visible change from the plain picture
		expect(looked.some((v, c) => Math.abs(v - (plain[c] as number)) > 10)).toBe(
			true,
		);
	},
	120_000,
);
