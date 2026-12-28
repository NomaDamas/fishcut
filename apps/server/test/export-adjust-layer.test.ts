// An adjustment layer (CapCut's filter track, feature `adjustment-layer`) in a real export, on the Electron page's real
// Chromium canvas: the layer's colour lookup changes what is drawn under it and nothing drawn over it. The table is
// read from the CapCut "User Data" folder the daemon resolves. The table is a made-up inverting .cube in a temp tree
// (FISHCUT_CAPCUT_CACHE_ROOTS); no CapCut file is read. Skipped without the Electron binary unless FISHCUT_E2E_REQUIRE=1, like the other export tests.
import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Props,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { findElectron } from "../src/export/electron.ts";
import { renderFrames } from "../src/export/render.ts";

const temp = mkdtempSync(join(tmpdir(), "export-adjust-layer-test-"));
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

test.skipIf(!electron || !existsSync(FFMPEG))(
	"an adjustment layer in an export filters what is under it and leaves what is over it [feature: adjustment-layer]",
	async () => {
		const userData = join(temp, "User Data");
		mkdirSync(join(userData, "Resources/Lut/inv"), { recursive: true });
		const lines = ["LUT_3D_SIZE 2"];
		for (let b = 0; b < 2; b++)
			for (let g = 0; g < 2; g++)
				for (let r = 0; r < 2; r++) lines.push(`${1 - r} ${1 - g} ${1 - b}`);
		writeFileSync(
			join(userData, "Resources/Lut/inv/inv.cube"),
			lines.join("\n"),
		);
		process.env.FISHCUT_CAPCUT_CACHE_ROOTS = userData;
		const png = join(temp, "grey.png");
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"color=c=0x646464:s=64x64:d=1",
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
		const layerAsset = createAsset(kinds, {
			id: "asset_layer",
			kind: "adjustment",
			props: {},
		});
		// a strip in the middle, drawn over the layer: 32x64 of the same grey
		const strip = createAsset(kinds, {
			id: "asset_strip",
			kind: "solid",
			props: { color: "#646464", width: 32, height: 64 },
		});
		const track = (
			id: string,
			layer: number,
			segment: ReturnType<typeof createSegment>,
		) =>
			createTrack({ id, type: "visual", name: id, layer, segments: [segment] });
		const seg = (
			id: string,
			kind: string,
			asset_id: string,
			props: Props = {},
		) =>
			createSegment(kinds, {
				id,
				kind,
				asset_id,
				at_us: 0,
				duration_us: 1_000_000,
				props,
			});
		const doc = (withLayer: boolean) => {
			const base = createDocument({
				name: "adjust-layer",
				id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			});
			return {
				...base,
				canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
				assets: [image, layerAsset, strip],
				tracks: [
					track("below", 0, seg("s-img", "image", "asset_img")),
					...(withLayer
						? [
								track(
									"layer",
									1,
									seg("s-layer", "adjustment", "asset_layer", {
										lut: "Resources/Lut/inv/inv.cube",
										lut_intensity: 1,
									}),
								),
							]
						: []),
					track("above", 2, seg("s-strip", "solid", "asset_strip")),
				],
			};
		};
		const draw = async (withLayer: boolean, name: string) => {
			const out = join(temp, `${name}.raw`);
			const mkv = join(temp, `${name}.mkv`);
			const result = await renderFrames({
				doc: doc(withLayer),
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
			return { result, px: readFileSync(out) };
		};
		const at = (px: Buffer, x: number) => px[(32 * 64 + x) * 3] as number;
		const plain = await draw(false, "plain");
		expect(Math.abs(at(plain.px, 4) - 100)).toBeLessThanOrEqual(2);
		const layered = await draw(true, "layered");
		expect(layered.result.missing_luts).toEqual([]);
		// under the layer (left strip): 0x64 = 100 inverts to 155; over it (middle strip): still 100
		expect(Math.abs(at(layered.px, 4) - 155)).toBeLessThanOrEqual(2);
		expect(Math.abs(at(layered.px, 60) - 155)).toBeLessThanOrEqual(2);
		expect(Math.abs(at(layered.px, 32) - 100)).toBeLessThanOrEqual(2);
	},
	120_000,
);
