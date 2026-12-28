// #2222, #1506: `capcut render` says why a clip could not be decoded, in `--json` as parts and in the human output as
// lines, and never exits 0. The clip is made here and one of its samples is overwritten.
import { afterAll, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { demuxMp4 } from "@fishcut/core/compositor";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import { cleanup, REPO, startDaemon, tempDir } from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`capcut render failure e2e skipped: ${(e as Error).message}`);
}

const root = tempDir("fc-capcut-render-failure.");
afterAll(() => cleanup(root));

test.skipIf(!electron)(
	"a clip that cannot be decoded: exit 1 with the step, the reason, the file, the codec and the decoder's error",
	async () => {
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
					],
					{ cwd: root, stdout: "pipe", stderr: "pipe" },
				);
				const [stdout, stderr, code] = await Promise.all([
					new Response(proc.stdout).text(),
					new Response(proc.stderr).text(),
					proc.exited,
				]);
				return { stdout, stderr, code };
			};
			const clip = join(root, "damaged.mp4");
			const made = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=160x96:rate=30:duration=1",
				"-c:v",
				"libx264",
				"-bf",
				"0",
				"-pix_fmt",
				"yuv420p",
				clip,
			]);
			expect(made.exitCode).toBe(0);
			const bytes = new Uint8Array(readFileSync(clip));
			const sample = demuxMp4(bytes).samples[10];
			if (!sample) throw new Error("the fixture has no sample 10");
			bytes.fill(0xff, sample.offset, sample.offset + sample.size);
			writeFileSync(clip, bytes);

			const seed = join(root, "seed");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				seed,
				{ recursive: true },
			);
			const draft = join(root, "fishcut-test-damaged");
			const inserted = await cli(
				"insert",
				seed,
				"--clip",
				clip,
				"--at",
				"0s",
				"--out",
				draft,
				"--json",
			);
			expect(inserted.code, inserted.stdout + inserted.stderr).toBe(0);

			const out = join(root, "out.mp4");
			const asJson = await cli("render", draft, "--out", out, "--json");
			expect(asJson.code).toBe(1);
			const { ok, error } = JSON.parse(asJson.stdout);
			const codec = String(error.details.codec);
			expect(ok).toBe(false);
			expect(error.code).toBe("render_failed");
			expect(error.message).toContain("was not decoded");
			expect(error.details).toMatchObject({
				job_type: "export.render",
				job_status: "failed",
				failure_code: "frame_not_decoded",
				step: "decode",
				reason: "decoder_error",
				file: expect.stringContaining("damaged"),
				codec: expect.stringMatching(/^avc1/),
				width: 160,
				height: 96,
				frame: expect.any(Number),
				frame_time_us: expect.any(Number),
				decoder_state: expect.any(String),
				error: { name: expect.any(String), message: expect.any(String) },
			});
			expect(typeof error.retryable).toBe("boolean");

			const human = await cli("render", draft, "--out", out);
			expect(human.code).toBe(1);
			expect(human.stderr).toContain("error render_failed: frame ");
			expect(human.stderr).toContain("  reason: decoder_error");
			expect(human.stderr).toContain(`  codec: ${codec}`);
			expect(existsSync(out)).toBe(false);
		} finally {
			await daemon.stop();
		}
	},
	180_000,
);
