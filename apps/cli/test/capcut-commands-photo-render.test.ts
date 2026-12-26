import { afterAll, expect, test } from "bun:test";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import { cleanup, REPO, startDaemon, tempDir } from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (error) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw error;
	console.warn(`CapCut photo render e2e skipped: ${(error as Error).message}`);
}

const root = tempDir("fc-capcut-photo.");
afterAll(() => cleanup(root));

test.skipIf(!electron)(
	"[feature: media-photo] CapCut's opaque Rec.709 PNG and an untagged photo with the same RGB codes render identically",
	async () => {
		const scratch = root;
		const daemon = await startDaemon(scratch);
		try {
			function capcut(...args: string[]) {
				const run = Bun.spawnSync(
					[
						join(REPO, "fishcut"),
						"--data-dir",
						daemon.dataDir,
						"--socket",
						daemon.socket,
						"--no-start",
						"capcut",
						...args,
						"--json",
					],
					{ cwd: scratch, env: { ...process.env, TMPDIR: scratch } },
				);
				expect({
					code: run.exitCode,
					output: run.stdout.toString(),
					error: run.stderr.toString(),
				}).toMatchObject({ code: 0 });
			}
			const fixture = join(scratch, "seed");
			const sized = join(scratch, "sized");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				fixture,
				{ recursive: true },
			);
			capcut("canvas", "set", fixture, "--size", "32x32", "--out", sized);
			// Both 32x32 images encode solid RGB [67, 35, 79]; only the second has cICP 1/1/0/1.
			const photos = {
				untagged:
					"iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGNwVvanKWIYtWDUglELRi0YtWDUglELRi0YtWDUglELhooFAB1a1B9S5X7wAAAAAElFTkSuQmCC",
				rec709:
					"iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAABGNJQ1ABAQABlXPCVgAAACpJREFUeJxjcFb2pyliGLVg1IJRC0YtGLVg1IJRC0YtGLVg1IJRC4aKBQAdWtQfUuV+8AAAAABJRU5ErkJggg==",
			};
			function pixels(label: string, png: string) {
				const photo = join(scratch, `${label}.png`);
				const draft = join(scratch, label);
				const video = join(scratch, `${label}.mp4`);
				writeFileSync(photo, Buffer.from(png, "base64"));
				capcut(
					"asset",
					"add",
					sized,
					"--photo",
					photo,
					"--at",
					"0s",
					"--duration",
					"0.1s",
					"--out",
					draft,
				);
				capcut("render", draft, "--out", video);
				const ffmpeg = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-i",
					video,
					"-map",
					"0:v:0",
					"-frames:v",
					"1",
					"-pix_fmt",
					"rgb24",
					"-f",
					"rawvideo",
					"-",
				]);
				expect(ffmpeg.exitCode).toBe(0);
				expect(ffmpeg.stdout.length).toBe(32 * 32 * 3);
				return Array.from(ffmpeg.stdout.subarray(0, 3));
			}
			const reference = pixels("untagged", photos.untagged);
			expect(reference[0]).toBeGreaterThan(62);
			expect(reference[1]).toBeGreaterThan(31);
			expect(reference[2]).toBeGreaterThan(74);
			expect(pixels("rec709", photos.rec709)).toEqual(reference);
		} finally {
			await daemon.stop();
		}
	},
	30_000,
);
