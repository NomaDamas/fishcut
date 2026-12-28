// An exported video names Fishcut in its container (a constant tag, no time in it), so the CapCut Proof can refuse a
// Fishcut render that was put where a CapCut golden belongs: scripts/capcut-proof/testset/golden-manifest.py reads
// the container tags and its `provenance` flags the file. Needs Electron and the pinned ffmpeg; skipped without them
// unless FISHCUT_E2E_REQUIRE=1, like the other export tests.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { findElectron } from "../src/export/electron.ts";
import { remux } from "../src/export/export.ts";
import { renderFrames, type VideoEncode } from "../src/export/render.ts";

const REPO = join(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "export-tag-test-"));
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

function run(args: string[]): string {
	const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) throw new Error(r.stderr.toString());
	return r.stdout.toString();
}

/** The file's container tags, from ffprobe's `TAG:<name>=<value>` lines. */
function containerTags(file: string): Record<string, string> {
	const out = run([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"format_tags",
		"-of",
		"default=noprint_wrappers=1",
		file,
	]);
	const tags: Record<string, string> = {};
	for (const line of out.split("\n")) {
		if (!line.startsWith("TAG:")) continue;
		const at = line.indexOf("=");
		if (at < 0) continue;
		tags[line.slice(4, at)] = line.slice(at + 1);
	}
	return tags;
}

test.skipIf(!electron || !existsSync(FFMPEG))(
	"an mp4 and a mov export carry the same Fishcut container tag, and the golden manifest's provenance flags them",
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
			"color=c=0x646464:s=64x64:d=1",
			"-frames:v",
			"1",
			png,
		]);
		const base = createDocument({
			name: "tag",
			id: "5d1c7a40-3b2e-4f6a-9c8d-1e2f3a4b5c6d",
		});
		const doc = {
			...base,
			canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
			assets: [
				createAsset(kinds, {
					id: "asset_img",
					kind: "image",
					source: { root: "project", path: "grey.png", sha256: "a".repeat(64) },
					props: { width: 64, height: 64 },
				}),
			],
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
							duration_us: 200_000,
						}),
					],
				}),
			],
		};
		const exportAs = async (name: string, video?: VideoEncode) => {
			const out = join(temp, name);
			await renderFrames({
				doc,
				sources: { asset_img: { file: png, kind: "image", alpha: false } },
				fontDirs: [],
				mode: "export",
				kind: "encoded",
				out,
				...(video ? { video } : {}),
				workDir: join(temp, `work-${name}`),
			});
			return { out, tags: containerTags(out) };
		};
		const mp4 = await exportAs("a.mp4");
		const mov = await exportAs("b.mov", {
			encoder: "libx264",
			args: ["-pix_fmt", "yuv420p"],
			width: 64,
			height: 64,
			container: "mov",
			crf: 23,
		});
		// an export with sound puts the sound in afterwards (remux); the tag must survive that step
		const tone = join(temp, "tone.m4a");
		run([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=0.2",
			"-c:a",
			"aac",
			tone,
		]);
		const withSound = join(temp, "c.mp4");
		await remux(mp4.out, tone, withSound);
		const soundTags = containerTags(withSound);
		const named = (tags: Record<string, string>) =>
			Object.values(tags).filter((v) => v.toLowerCase().includes("fishcut"));
		expect(named(mp4.tags).length).toBeGreaterThan(0);
		// a constant: the same words in both files, no export time in them
		expect(named(mov.tags)).toEqual(named(mp4.tags));
		expect(named(soundTags)).toEqual(named(mp4.tags));
		// 2c5a489a3 (#1418): every allowed destination container retains the encoder's provenance after remuxing.
		for (const [i, input] of [mp4, mov].entries()) {
			for (const extension of ["mov", "mp4"]) {
				const result = join(temp, `remux-${i}.${extension}`);
				await remux(input.out, tone, result);
				expect(named(containerTags(result))).toEqual(named(input.tags));
			}
		}

		// the manifest tool's own probe and provenance (read, not copied)
		const manifest = join(
			REPO,
			"scripts/capcut-proof/testset/golden-manifest.py",
		);
		const check = [
			"import importlib.util, json, sys",
			"spec = importlib.util.spec_from_file_location('gm', sys.argv[1])",
			"gm = importlib.util.module_from_spec(spec); spec.loader.exec_module(gm)",
			"print(json.dumps([gm.provenance(gm.probe(sys.argv[2], p))['made_by_fishcut'] for p in sys.argv[3:]]))",
		].join("\n");
		const flagged = JSON.parse(
			run([
				"python3",
				"-I",
				"-c",
				check,
				manifest,
				FFPROBE,
				mp4.out,
				mov.out,
				withSound,
			]),
		) as boolean[];
		expect(flagged).toEqual([true, true, true]);
		expect(readFileSync(mp4.out).length).toBeGreaterThan(0);
	},
	120_000,
);
