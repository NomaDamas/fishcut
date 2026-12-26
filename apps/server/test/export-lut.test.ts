// A colour lookup (필터, LUT) in a real export: the Electron page reads the table file the daemon resolves under the
// CapCut "User Data" folder and the frame comes out filtered. The table is a made-up inverting .cube in a temp tree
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
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { findElectron } from "../src/export/electron.ts";
import { renderFrames } from "../src/export/render.ts";
import { importLookup } from "../src/project-lut.ts";

const temp = mkdtempSync(join(tmpdir(), "export-lut-test-"));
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
	"an export draws the picture through the .cube found under User Data, and a table that is not there is reported",
	async () => {
		const userData = join(temp, "User Data");
		mkdirSync(join(userData, "Resources/Lut/inv"), { recursive: true });
		const n = 2;
		const lines = ["LUT_3D_SIZE 2"];
		for (let b = 0; b < n; b++)
			for (let g = 0; g < n; g++)
				for (let r = 0; r < n; r++) lines.push(`${1 - r} ${1 - g} ${1 - b}`);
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
		const asset = createAsset(kinds, {
			id: "asset_img",
			kind: "image",
			source: { root: "project", path: "grey.png", sha256: "a".repeat(64) },
			props: { width: 64, height: 64 },
		});
		const doc = (lut: string) => {
			const base = createDocument({
				name: "lut",
				id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			});
			return {
				...base,
				canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
				assets: [asset],
				tracks: [
					createTrack({
						id: "trk",
						type: "visual",
						name: "v",
						layer: 0,
						segments: [
							createSegment(kinds, {
								id: "seg",
								kind: "image",
								asset_id: "asset_img",
								at_us: 0,
								duration_us: 1_000_000,
								props: { lut, lut_intensity: 1 },
							}),
						],
					}),
				],
			};
		};
		const draw = async (lut: string, name: string) => {
			const out = join(temp, `${name}.png`);
			const mkv = join(temp, `${name}.mkv`);
			const result = await renderFrames({
				projectDir: temp,
				doc: doc(lut),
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
		const filtered = await draw("Resources/Lut/inv/inv.cube", "filtered");
		expect(filtered.result.missing_luts).toEqual([]);
		// 0x64 = 100 inverts to 155 (a 2-point table is exact for a straight line)
		expect(Math.abs((filtered.px[0] as number) - 155)).toBeLessThanOrEqual(2);
		const imported = await draw(
			importLookup(temp, lines.join("\n")),
			"imported",
		);
		expect(imported.result.missing_luts).toEqual([]);
		expect(imported.px.equals(filtered.px)).toBe(true);
		const plain = await draw("Resources/Lut/none/gone.cube", "plain");
		expect(plain.result.missing_luts).toEqual(["Resources/Lut/none/gone.cube"]);
		expect(Math.abs((plain.px[0] as number) - 100)).toBeLessThanOrEqual(2);
		// 158cc8ce2 (#1307): changing a missing lookup's name cannot change pixels or conceal which table is absent.
		for (const id of ["warm", "cold", "neutral"]) {
			const ref = `Resources/Lut/${id}/${id}.cube`;
			const again = await draw(ref, `missing-${id}`);
			expect(again.result.missing_luts).toEqual([ref]);
			expect(again.px.equals(plain.px)).toBe(true);
		}
	},
	120_000,
);

test.skipIf(!electron || !existsSync(FFMPEG))(
	"a table that cannot be decoded is drawn without the filter and reported, the render still succeeds (one policy with the preview)",
	async () => {
		const userData = join(temp, "User Data broken");
		mkdirSync(join(userData, "Resources/Lut/bad"), { recursive: true });
		writeFileSync(
			join(userData, "Resources/Lut/bad/bad.cube"),
			"LUT_3D_SIZE 2\n1 1\n",
		);
		process.env.FISHCUT_CAPCUT_CACHE_ROOTS = userData;
		const png = join(temp, "grey-broken.png");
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
		const asset = createAsset(kinds, {
			id: "asset_img",
			kind: "image",
			source: {
				root: "project",
				path: "grey-broken.png",
				sha256: "a".repeat(64),
			},
			props: { width: 64, height: 64 },
		});
		const base = createDocument({
			name: "lut",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		});
		const doc = {
			...base,
			canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
			assets: [asset],
			tracks: [
				createTrack({
					id: "trk",
					type: "visual",
					name: "v",
					layer: 0,
					segments: [
						createSegment(kinds, {
							id: "seg",
							kind: "image",
							asset_id: "asset_img",
							at_us: 0,
							duration_us: 1_000_000,
							props: { lut: "Resources/Lut/bad/bad.cube", lut_intensity: 1 },
						}),
					],
				}),
			],
		};
		const mkv = join(temp, "broken.mkv");
		const result = await renderFrames({
			doc,
			sources: { asset_img: { file: png, kind: "image", alpha: false } },
			fontDirs: [],
			mode: "export",
			kind: "lossless",
			out: mkv,
			frames: [0],
			workDir: join(temp, "work-broken"),
		});
		expect(result.missing_luts).toEqual(["Resources/Lut/bad/bad.cube"]);
		expect(existsSync(mkv)).toBe(true);
	},
	120_000,
);
