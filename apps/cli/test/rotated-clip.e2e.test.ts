// A phone clip stores its pixels sideways (3840x2160) and carries a display matrix that turns them upright. The
// import probe records the shown size (2160x3840), and the export draws the clip upright: a 1080x1920 file whose
// picture has the clip's marker where a person would see it. Needs the Electron binary like export.e2e.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`rotated clip e2e skipped: ${(e as Error).message}`);
}

let root: string;
let daemon: RunningDaemon;

function sh(args: string[]): string {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0)
		throw new Error(`${args[0]} failed: ${r.stderr.toString().slice(-400)}`);
	return r.stdout.toString();
}

/** A 320x180 clip, red with a white box at its top-left, stored sideways: the matrix turns it 90 degrees clockwise. */
function makeClip(file: string): void {
	const plain = `${file}.plain.mp4`;
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=320x180:d=1:r=30,drawbox=x=0:y=0:w=80:h=60:color=white:t=fill",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		plain,
	]);
	// ffmpeg's display_rotation counts counterclockwise: -90 shows the clip turned 90 degrees clockwise
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-display_rotation",
		"-90",
		"-i",
		plain,
		"-c",
		"copy",
		file,
	]);
}

/** The first frame of a 1080x1920 `file` as raw rgb24, and a reader for one pixel of it. */
function firstFrame(file: string): (x: number, y: number) => number[] {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-i",
		file,
		"-frames:v",
		"1",
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	const raw = r.stdout;
	if (raw.length !== 1080 * 1920 * 3)
		throw new Error(
			`frame is ${raw.length} bytes: ${r.stderr.toString().slice(-200)}`,
		);
	return (x, y) => [
		...raw.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3),
	];
}

beforeAll(async () => {
	if (!electron) return;
	root = tempDir("fc-rot.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

describe("a clip with a display matrix", () => {
	test.skipIf(!electron)(
		"is imported at its shown size and exported upright",
		async () => {
			const project = join(root, "rot");
			const run = (args: string[]) =>
				cli(daemon.dataDir, ["--project", project, ...args]);
			const made = await cli(daemon.dataDir, [
				"create",
				project,
				"--name",
				"rotated",
			]);
			expect(made.code).toBe(0);
			mkdirSync(join(project, "media"), { recursive: true });
			makeClip(join(project, "media/phone.mp4"));
			const apply = await run([
				"apply",
				"--label",
				"rotated clip",
				JSON.stringify([
					{
						type: "track.add",
						params: { id: "trk_clip", type: "visual", layer: 0 },
					},
					{
						type: "segment.add",
						params: {
							track_id: "trk_clip",
							id: "seg_clip",
							at_us: 0,
							duration_us: 1_000_000,
							asset: {
								id: "asset_clip",
								kind: "placeholder",
								props: { for_kind: "video", label: "phone.mp4" },
								provenance: { provider: "import", recipe_hash: "0".repeat(64) },
							},
						},
					},
				]),
			]);
			expect(apply.code).toBe(0);
			const probe = await run([
				"job",
				"media.probe",
				"--wait",
				"--json",
				"--params",
				JSON.stringify({
					placeholder_id: "asset_clip",
					path: "media/phone.mp4",
				}),
			]);
			expect(probe.code).toBe(0);
			const shown = await run(["show", "--json"]);
			const asset = shown.json.doc.assets.find(
				(a: { kind: string }) => a.kind === "video",
			);
			// stored 320x180, turned: shown 180x320
			expect(asset.props).toMatchObject({ width: 180, height: 320 });

			const exported = await run([
				"export",
				"--skip-stage-check",
				"--wait",
				"--json",
			]);
			expect(exported.code).toBe(0);
			const out = join(project, exported.json.job.result.path);
			const dims = sh([
				FFPROBE,
				"-v",
				"error",
				"-select_streams",
				"v",
				"-show_entries",
				"stream=width,height",
				"-of",
				"csv=p=0",
				out,
			]).trim();
			expect(dims).toBe("1080,1920");
			// 180x320 fills 1080x1920 (scale 6); the 80x60 box at the stored top-left turns to the top-right, 60x80
			const at = firstFrame(out);
			const box = at(900, 240);
			const field = at(180, 240);
			const below = at(900, 1500);
			expect(Math.min(...box)).toBeGreaterThan(200); // white
			expect(field[0]).toBeGreaterThan(200); // red
			expect(field[1]).toBeLessThan(80);
			expect(below[0]).toBeGreaterThan(200);
			expect(below[1]).toBeLessThan(80);
		},
		180_000,
	);
});
