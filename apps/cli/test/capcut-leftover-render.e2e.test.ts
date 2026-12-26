// `capcut render` with a swap folder a stopped write left beside the draft (#1478): the path is named in plain output
// and in --json `warnings`, the render itself is as before; without one nothing is printed. Needs Electron (the
// compositor) like capcut-render.e2e.test.ts. All values plainly fake.
import { afterAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import { cleanup, REPO, startDaemon, tempDir } from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`capcut render leftover e2e skipped: ${(e as Error).message}`);
}

const root = tempDir("fc-capcut-leftover-render.");
afterAll(() => cleanup(root));

test.skipIf(!electron)(
	"capcut render names a leftover swap folder (plain and --json) and is silent without one (#1478)",
	async () => {
		const daemon = await startDaemon(root);
		try {
			const render = async (...args: string[]) => {
				const proc = Bun.spawn(
					[
						join(REPO, "fishcut"),
						"--data-dir",
						daemon.dataDir,
						"--socket",
						daemon.socket,
						"capcut",
						"render",
						...args,
					],
					{ cwd: root, stdout: "pipe", stderr: "pipe" },
				);
				const [out, code] = await Promise.all([
					new Response(proc.stdout).text(),
					proc.exited,
				]);
				return { out, code };
			};
			// a short real clip on a small canvas, made as capcut-render.e2e.test.ts makes it
			const capcut = async (...args: string[]) =>
				await Bun.spawn(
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
				).exited;
			const seed = join(root, "seed");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				seed,
				{
					recursive: true,
				},
			);
			const clip = join(root, "fixture.mp4");
			expect(
				Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-f",
					"lavfi",
					"-i",
					"testsrc2=size=160x96:rate=30",
					"-t",
					"0.5",
					"-c:v",
					"libx264",
					"-pix_fmt",
					"yuv420p",
					clip,
				]).exitCode,
			).toBe(0);
			const sized = join(root, "sized");
			expect(
				await capcut("canvas", "set", seed, "--size", "160x96", "--out", sized),
			).toBe(0);
			mkdirSync(join(root, "d"));
			const draft = join(root, "d", "fishcut-test-clip");
			expect(
				await capcut(
					"insert",
					sized,
					"--clip",
					clip,
					"--at",
					"0s",
					"--out",
					draft,
				),
			).toBe(0);
			const clean = await render(draft, "--out", join(root, "a.mp4"), "--json");
			expect(clean.code).toBe(0);
			expect(JSON.parse(clean.out).warnings).toEqual([]);
			// #1478 (f790af2e8): adding more leftover folders affects only the diagnostics, including on a real export.
			const folders: string[] = [];
			for (let i = 1; i <= 3; i++) {
				const left = join(
					root,
					"d",
					`.fishcut-test-clip.fishcut-old-99999-${i.toString(16).padStart(8, "0")}`,
				);
				mkdirSync(left);
				folders.push(left);
				const json = await render(
					draft,
					"--out",
					join(root, `set-${i}.mp4`),
					"--json",
				);
				expect(json.code).toBe(0);
				const body = JSON.parse(json.out);
				expect(body.ok).toBe(true);
				expect(body.warnings).toHaveLength(i);
				for (const folder of folders) {
					expect(
						body.warnings.filter((w: string) => w.includes(folder)),
					).toHaveLength(1);
					expect(existsSync(folder)).toBe(true);
				}
			}
			const plain = await render(draft, "--out", join(root, "plain.mp4"));
			expect(plain.code).toBe(0);
			for (const folder of folders)
				expect(plain.out).toContain(`warning: ${folder}`);
		} finally {
			await daemon.stop();
		}
	},
	180_000,
);
