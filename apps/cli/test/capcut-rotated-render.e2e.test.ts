// A phone clip is stored sideways (320x180 here, 3840x2160 on a phone) with a display matrix that turns it upright
// (#1882). `capcut asset add` must record the SHOWN size in the draft, as CapCut does, and `capcut render` must draw
// the clip upright and full frame. The oracle is the pinned ffmpeg's own upright first frame of the same file
// (ffmpeg applies the display matrix itself). The renders run in a daemon of their own (a temporary data folder and
// socket): never the person's running daemon, which may be another build. Needs the Electron binary like
// capcut-render.e2e.test.ts; FISHCUT_E2E_REQUIRE=1 makes a missing one fail instead of skip.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addedEntries } from "@fishcut/core/capcut/draft-sample";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	REPO,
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
	console.warn(`capcut rotated render e2e skipped: ${(e as Error).message}`);
}

const root = tempDir("fc-capcut-rotated.");
afterAll(() => cleanup(root));

const STORED = { w: 320, h: 180 };
/** The picture's top-left box (white on red) as stored: where it lands tells which way the picture was turned. */
const BOX = "drawbox=x=0:y=0:w=80:h=60:color=white:t=fill";

function sh(args: string[]): void {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0)
		throw new Error(`${args[0]} failed: ${r.stderr.toString().slice(-400)}`);
}

/** A 320x180 clip with a white box at its stored top-left and a display matrix of `ccw` degrees (ffmpeg's sign). */
function makeClip(file: string, codec: "h264" | "hevc", ccw: number): void {
	const plain = `${file}.plain.mov`;
	const encode =
		codec === "h264"
			? ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
			: ["-c:v", "libx265", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"];
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`color=c=red:s=${STORED.w}x${STORED.h}:d=1:r=30,${BOX}`,
		...encode,
		plain,
	]);
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-display_rotation",
		String(ccw),
		"-i",
		plain,
		"-c",
		"copy",
		file,
	]);
}

/** The first frame of `file` as raw rgb24 at `w`x`h`, as the pinned ffmpeg shows it (display matrix applied). */
function firstFrame(file: string, w: number, h: number): Uint8Array {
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
	if (r.stdout.length !== w * h * 3)
		throw new Error(
			`frame is ${r.stdout.length} bytes, not ${w}x${h}: ${r.stderr.toString().slice(-200)}`,
		);
	return r.stdout;
}

/** Whether a pixel is the box's white (not the red field); the render and the oracle differ in rounding only. */
const isWhite = (raw: Uint8Array, w: number, x: number, y: number): boolean =>
	Math.min(...raw.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)) > 160;

async function capcut(
	daemon: RunningDaemon,
	...args: string[]
): Promise<{ code: number; result: Record<string, unknown> }> {
	const proc = Bun.spawn(
		[
			join(REPO, "fishcut"),
			"--data-dir",
			daemon.dataDir,
			"--socket",
			daemon.socket,
			"capcut",
			...args,
			"--json",
		],
		{ cwd: root, stdout: "pipe", stderr: "pipe" },
	);
	const [stdout, code] = await Promise.all([
		new Response(proc.stdout).text(),
		proc.exited,
	]);
	return { code, result: JSON.parse(stdout) };
}

// ccw 90 is the sign of the iPhone sample in #1882 (ffprobe `rotation=90`); -90 is the other quarter turn
const CASES = [
	{ codec: "h264", ccw: 90, box: "bottom-left" },
	{ codec: "h264", ccw: -90, box: "top-right" },
	{ codec: "hevc", ccw: 90, box: "bottom-left" },
] as const;

describe("a rotated phone clip added to a draft", () => {
	for (const { codec, ccw, box } of CASES) {
		test.skipIf(!electron)(
			`${codec}, display_rotation ${ccw}: the draft records 180x320 and the render is upright and full frame`,
			async () => {
				const work = join(root, `${codec}${ccw}`);
				mkdirSync(work);
				const daemon = await startDaemon(work);
				try {
					const clip = join(work, "phone.mov");
					makeClip(clip, codec, ccw);

					const seed = join(work, "seed");
					cpSync(
						join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
						seed,
						{ recursive: true },
					);
					const sized = join(work, "sized");
					expect(
						(
							await capcut(
								daemon,
								"canvas",
								"set",
								seed,
								"--size",
								"180x320",
								"--out",
								sized,
							)
						).code,
					).toBe(0);
					const draft = join(work, "fishcut-test-rotated");
					const added = await capcut(
						daemon,
						"asset",
						"add",
						sized,
						"--video",
						clip,
						"--at",
						"0s",
						"--out",
						draft,
					);
					expect(added.code).toBe(0);

					// what CapCut records for the same file: the shown size, no turn in the 조각
					const video = addedEntries(
						readFileSync(join(draft, "draft_info.json"), "utf8"),
					).videos.find((v) => v.name === "phone.mov");
					expect(video).toMatchObject({ width: 180, height: 320 });

					const out = join(work, "out.mp4");
					const rendered = await capcut(
						daemon,
						"render",
						draft,
						"--out",
						out,
						"--no-start",
					);
					expect(rendered.code).toBe(0);
					expect(rendered.result).toMatchObject({
						ok: true,
						width: 180,
						height: 320,
					});
					const dims = Bun.spawnSync([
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
					])
						.stdout.toString()
						.trim();
					expect(dims).toBe("180,320");

					// the oracle: the clip as ffmpeg shows it upright, 180x320. The clip fills the canvas, so the render
					// must put the white box on the same side, and nothing else white anywhere.
					const upright = firstFrame(clip, 180, 320);
					const shown = firstFrame(out, 180, 320);
					const [boxX, boxY] = box === "bottom-left" ? [20, 300] : [160, 20];
					expect(isWhite(upright, 180, boxX as number, boxY as number)).toBe(
						true,
					);
					let wrong = 0;
					for (let y = 0; y < 320; y++)
						for (let x = 0; x < 180; x++)
							if (isWhite(upright, 180, x, y) !== isWhite(shown, 180, x, y))
								wrong++;
					// 60x80 box = 4800 pixels; edge rounding may flip a few, a landscape or turned render flips thousands
					expect(wrong).toBeLessThan(150);
				} finally {
					await daemon.stop();
				}
			},
			120_000,
		);
	}
});
