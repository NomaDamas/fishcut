// A 복합 조각 (feature `compound`, #1368) in a real render on the Electron page's real Chromium canvas: the preview and
// the export draw the same frames, and those frames are the frames of the flat document that places the same inner 조각
// by hand (packages/core/test/fixtures/compound-document.ts: trim 0.5 s, speed 2, half size, moved right, 0.8 opacity).
// The two videos are made-up test patterns made with the pinned ffmpeg. Skipped without the Electron binary unless
// FISHCUT_E2E_REQUIRE=1, like the other export tests.
import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameAtUs, sourceTime } from "@fishcut/core/planner";
import {
	COMPOUND_MEDIA,
	compoundDocument,
	flatDocument,
} from "../../../packages/core/test/fixtures/compound-document.ts";
import { findElectron } from "../src/export/electron.ts";
import { missingFonts } from "../src/export/export-job.ts";
import { LIBRARY_FONTS } from "../src/export/fonts.ts";
import { renderFrames } from "../src/export/render.ts";
import { exportSources, projectFile } from "../src/export/sources.ts";

const temp = mkdtempSync(join(tmpdir(), "export-compound-test-"));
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

/** Frames 0, 7, 15, 22, 30, 37, 44: the first video, the cut to the second at 0.75 s, the text from 0.25 s to 1.25 s. */
const FRAMES = [0, 7, 15, 22, 30, 37, 44];
const W = 640;
const H = 360;

/** PSNR (dB) of two rgb24 frames; Infinity when they are equal. */
function psnr(a: Buffer, b: Buffer): number {
	let se = 0;
	for (let i = 0; i < a.length; i++) {
		const d = (a[i] as number) - (b[i] as number);
		se += d * d;
	}
	const mse = se / a.length;
	return mse === 0
		? Number.POSITIVE_INFINITY
		: 10 * Math.log10((255 * 255) / mse);
}

test.skipIf(!electron || !existsSync(FFMPEG))(
	"a compound 조각 renders like its flat document, and the preview equals the export [feature: compound]",
	async () => {
		const project = join(temp, "project");
		mkdirSync(join(project, "media"), { recursive: true });
		// two moving patterns that differ, so a wrong file or a wrong source time shows
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`testsrc2=s=${W}x${H}:r=30:d=6`,
			"-pix_fmt",
			"yuv420p",
			join(project, "media", COMPOUND_MEDIA["asset-inner-a"]),
		]);
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			`testsrc=s=${W}x${H}:r=30:d=6`,
			"-vf",
			"hue=h=120",
			"-pix_fmt",
			"yuv420p",
			join(project, "media", COMPOUND_MEDIA["asset-inner-b"]),
		]);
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
		const draw = async (
			doc: VideoDocument,
			mode: "preview" | "export",
			name: string,
			frames = FRAMES,
		) => {
			const sources = exportSources(doc, (m) => projectFile(project, m), {});
			const mkv = join(temp, `${name}.mkv`);
			await renderFrames({
				doc,
				sources: sources.visual,
				fontDirs: [LIBRARY_FONTS],
				mode,
				kind: "lossless",
				out: mkv,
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
				mkv,
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				raw,
			]);
			const all = readFileSync(raw);
			const size = W * H * 3;
			expect(all.length).toBe(size * frames.length);
			return frames.map((_, i) => all.subarray(i * size, (i + 1) * size));
		};
		const compound = compoundDocument();
		// the export opens the inner files: the compound 조각's own asset has none
		const files = exportSources(compound, (m) => projectFile(project, m));
		expect(Object.keys(files.visual).sort()).toEqual([
			"asset-inner-a",
			"asset-inner-b",
		]);
		expect(Object.keys(files.audio).sort()).toEqual([
			"asset-inner-a",
			"asset-inner-b",
			"asset-inner-sound",
		]);
		const preview = await draw(compound, "preview", "compound-preview");
		const exported = await draw(compound, "export", "compound-export");
		const flat = await draw(flatDocument(), "export", "flat-export");
		for (const [i, k] of FRAMES.entries()) {
			const p = preview[i] as Buffer;
			const e = exported[i] as Buffer;
			const f = flat[i] as Buffer;
			// preview = export (design rule 3, the same tolerance as the other render tests: PSNR 30 dB)
			expect({ k, psnr: psnr(p, e) >= 30 }).toEqual({ k, psnr: true });
			expect({ k, psnr: psnr(e, f) >= 30 }).toEqual({ k, psnr: true });
		}
		// The old rounded split sent frame 15 to source frame 44 (1,499,999 µs). The unsplit compound reads frame 45.
		const fractional = compoundDocument({
			source: { in_us: 500_000, out_us: 3_499_999 },
		});
		const runner = new CommandRunner(
			createDefaultKinds(),
			createDefaultCommands(),
		);
		const split = runner.apply(
			fractional,
			{
				type: "segment.split",
				params: { segment_id: "outer", at_us: 900_001, new_id: "outer-right" },
			},
			{ actor: "human" },
		);
		if (!split.ok) throw Error(JSON.stringify(split.errors));
		const outer = fractional.tracks[0]?.segments[0];
		if (!outer) throw Error("missing compound");
		const sourceUs = sourceTime(outer, 500_000);
		expect(sourceUs).toBe(1_500_000);
		expect(frameAtUs(sourceUs, fractional.canvas.fps)).toBe(45);
		const samples = [14, 15, 16, 27, 28];
		const baseline = await draw(
			fractional,
			"export",
			"before-fractional-split",
			samples,
		);
		const splitExport = await draw(
			split.doc,
			"export",
			"after-fractional-split",
			samples,
		);
		const splitPreview = await draw(
			split.doc,
			"preview",
			"preview-fractional-split",
			samples,
		);
		for (const [i, k] of samples.entries()) {
			expect(
				splitExport[i]?.equals(baseline[i] as Buffer),
				`split export frame ${k}`,
			).toBe(true);
			expect(
				psnr(splitPreview[i] as Buffer, splitExport[i] as Buffer),
				`preview frame ${k}`,
			).toBeGreaterThanOrEqual(30);
		}
		// the picture is really there and really half size: the left half of the canvas is the black background
		const first = exported[0] as Buffer;
		const at = (x: number, y: number) => first[(y * W + x) * 3] as number;
		expect(at(100, 180)).toBeLessThanOrEqual(2);
		expect(
			first
				.subarray((180 * W + 330) * 3, (180 * W + 630) * 3)
				.some((v) => v > 30),
		).toBe(true);
		// a wrong mapping does not pass: the flat frame 0 against the compound's frame 37 (other file, other time)
		expect(psnr(exported[5] as Buffer, flat[0] as Buffer)).toBeLessThan(30);
	},
	180_000,
);

test("the font check reads the texts of a 복합 조각's inner timeline [feature: compound]", () => {
	const doc = compoundDocument();
	const withFont: VideoDocument = {
		...doc,
		assets: doc.assets.map((a) =>
			a.id === "asset-inner-text"
				? { ...a, props: { ...a.props, font_family: "AbsentCompoundFont" } }
				: a,
		),
	};
	expect(missingFonts(withFont, [])).toEqual(["AbsentCompoundFont"]);
});
