import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import { cleanup, REPO, startDaemon, tempDir } from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	electron = false;
}

test.skipIf(!electron)(
	"capcut render applies the saved fade law to video audio [feature: audio-fade]",
	async () => {
		const root = tempDir("fc-fade-law.");
		try {
			const daemon = await startDaemon(root);
			try {
				const cli = async (...args: string[]) => {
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
					const [stdout, stderr, code] = await Promise.all([
						new Response(proc.stdout).text(),
						new Response(proc.stderr).text(),
						proc.exited,
					]);
					if (code !== 0) throw new Error(stdout || stderr);
					return JSON.parse(stdout);
				};
				const seed = join(root, "seed");
				cpSync(
					join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
					seed,
					{ recursive: true },
				);
				const clip = join(root, "clip.mp4");
				const made = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-f",
					"lavfi",
					"-i",
					"color=green:size=96x64:rate=30",
					"-f",
					"lavfi",
					"-i",
					"sine=frequency=1000:sample_rate=48000",
					"-t",
					"4",
					"-c:v",
					"libx264",
					"-pix_fmt",
					"yuv420p",
					"-c:a",
					"aac",
					clip,
				]);
				if (made.exitCode !== 0) throw new Error(made.stderr.toString());
				const sized = join(root, "sized");
				await cli("canvas", "set", seed, "--size", "96x64", "--out", sized);
				const original = join(root, "original");
				await cli(
					"insert",
					sized,
					"--clip",
					clip,
					"--at",
					"0s",
					"--out",
					original,
				);
				const shown = await cli("show", original);
				const segment = shown.tracks?.[0]?.segments?.[0]?.id;
				expect(typeof segment).toBe("string");
				let draft = original;
				for (const [name, fadeIn, fadeOut] of [
					["faded", "1s", "2s"],
					["cleared", "0s", "0s"],
					["restored", "1s", "2s"],
				] as const) {
					const next = join(root, name);
					expect(
						await cli(
							"audio",
							"fade",
							draft,
							"--segment",
							segment,
							"--fade-in",
							fadeIn,
							"--fade-out",
							fadeOut,
							"--out",
							next,
						),
					).toMatchObject({ verified: true });
					draft = next;
				}
				const out = join(root, "faded.mp4");
				expect(
					await cli("render", draft, "--out", out, "--no-start"),
				).toMatchObject({ ok: true, frames: 120 });
				const decoded = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-i",
					out,
					"-vn",
					"-ac",
					"1",
					"-ar",
					"48000",
					"-f",
					"f32le",
					"pipe:1",
				]);
				if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
				const samples = new Float32Array(
					decoded.stdout.buffer,
					decoded.stdout.byteOffset,
					decoded.stdout.byteLength / 4,
				);
				const rms = (time: number): number => {
					const sample = Math.round(time * 48_000);
					const window = samples.subarray(sample - 960, sample + 960);
					return Math.sqrt(
						window.reduce((sum, value) => sum + value * value, 0) /
							window.length,
					);
				};
				const full = rms(1.5);
				expect(full).toBeGreaterThan(0.05);
				expect(rms(0.5) / full).toBeCloseTo(Math.SQRT1_2, 1);
				expect(rms(3) / full).toBeCloseTo(Math.SQRT1_2, 1);
			} finally {
				await daemon.stop();
			}
		} finally {
			cleanup(root);
		}
	},
	30_000,
);
