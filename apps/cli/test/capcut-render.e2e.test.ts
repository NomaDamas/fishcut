import { afterAll, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { withLookupEntry } from "@fishcut/core/capcut/draft-sample";
import {
	withKind,
	withTrackingOverlay,
} from "@fishcut/core/capcut/proof-drafts";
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
	console.warn(`capcut render e2e skipped: ${(e as Error).message}`);
}

const root = tempDir("fc-capcut-render-test.");
afterAll(() => cleanup(root));

function commands(daemon: RunningDaemon, scratch: string) {
	return async (...args: string[]) => {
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
			{
				cwd: root,
				env: { ...process.env, TMPDIR: scratch },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { code, stderr, result: JSON.parse(stdout) };
	};
}

test.skipIf(!electron)(
	"capcut render writes probeable media with source and output safety, warnings and optional proof artifacts",
	async () => {
		const scratch = join(root, "scratch");
		mkdirSync(scratch);
		const daemon = await startDaemon(root);
		try {
			const cli = commands(daemon, scratch);
			const seed = join(root, "seed");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				seed,
				{ recursive: true },
			);
			const clip = join(root, "fixture.mp4");
			const make = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=160x96:rate=30",
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:sample_rate=48000",
				"-t",
				"0.5",
				"-c:v",
				"libx264",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"aac",
				clip,
			]);
			expect(make.exitCode).toBe(0);
			const sized = join(root, "sized");
			expect(
				(await cli("canvas", "set", seed, "--size", "160x96", "--out", sized))
					.code,
			).toBe(0);
			const draft = join(root, "fishcut-test-render");
			expect(
				(
					await cli(
						"insert",
						sized,
						"--clip",
						clip,
						"--at",
						"0s",
						"--out",
						draft,
					)
				).code,
			).toBe(0);
			const timeline = join(draft, readDraftFolder(draft).timelinePath);
			const info = JSON.parse(readFileSync(timeline, "utf8"));
			const source = JSON.stringify(
				withKind(info, "future_render_resource", [
					{ id: "unknown-resource", type: "future" },
				]),
			);
			writeFileSync(timeline, source);
			const alias = join(root, "draft-alias");
			symlinkSync(draft, alias);
			const refuse = await cli(
				"render",
				draft,
				"--out",
				join(alias, "unsafe.mp4"),
			);
			expect(refuse.code).toBe(1);
			expect(refuse.result.error.message).toContain(
				"may not be written into a CapCut draft",
			);
			expect(existsSync(join(draft, "unsafe.mp4"))).toBe(false);

			const out = join(root, "out.mp4");
			const rendered = await cli(
				"render",
				join(draft, "draft_info.json"),
				"--out",
				out,
				"--no-start",
			);
			expect(rendered.result).toMatchObject({
				ok: true,
				has_limitations: true,
				width: 160,
				height: 96,
				frames: 15,
				duration_us: 500000,
				unclassified: 1,
				not_supported: [
					expect.objectContaining({ kind: "future_render_resource" }),
				],
			});
			expect(rendered.code).toBe(0);
			expect(existsSync(out)).toBe(true);
			const probe = Bun.spawnSync([
				FFPROBE,
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,width,height,nb_frames",
				"-of",
				"json",
				out,
			]);
			expect(probe.exitCode).toBe(0);
			expect(JSON.parse(probe.stdout.toString()).streams).toEqual([
				{ codec_name: "h264", width: 160, height: 96, nb_frames: "15" },
				expect.objectContaining({ codec_name: "aac" }),
			]);

			const before = readFileSync(out);
			const conflict = await cli("render", draft, "--out", out);
			expect(conflict.result.error.code).toBe("conflict");
			expect(readFileSync(out)).toEqual(before);

			const project = join(root, "saved");
			const savedOut = join(project, "exports", "render.mp4");
			const retained = await cli(
				"render",
				draft,
				"--project-out",
				project,
				"--out",
				savedOut,
				"--fps",
				"30",
				"--bitrate",
				"higher",
			);
			expect(retained.result).toMatchObject({ ok: true, frames: 15 });
			expect(retained.code).toBe(0);
			expect(existsSync(savedOut)).toBe(true);
			expect(existsSync(join(project, "document.json"))).toBe(true);
			expect(readFileSync(timeline, "utf8")).toBe(source);
			expect(
				readdirSync(scratch).filter((name) =>
					name.startsWith("fc-capcut-render-"),
				),
			).toEqual([]);
		} finally {
			await daemon.stop();
		}
	},
	60_000,
);

test.skipIf(!electron)(
	"capcut render reports a colour lookup the export could not find as a limitation",
	async () => {
		const work = join(root, "lut");
		mkdirSync(work);
		const daemon = await startDaemon(work);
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
					{ cwd: work, stdout: "pipe", stderr: "pipe" },
				);
				const [stdout, code] = await Promise.all([
					new Response(proc.stdout).text(),
					proc.exited,
				]);
				return { code, result: JSON.parse(stdout) };
			};
			const seed = join(work, "seed");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				seed,
				{ recursive: true },
			);
			const clip = join(work, "fixture.mp4");
			const make = Bun.spawnSync([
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
			]);
			expect(make.exitCode).toBe(0);
			const sized = join(work, "sized");
			expect(
				(await cli("canvas", "set", seed, "--size", "160x96", "--out", sized))
					.code,
			).toBe(0);
			const draft = join(work, "fishcut-test-lut");
			expect(
				(
					await cli(
						"insert",
						sized,
						"--clip",
						clip,
						"--at",
						"0s",
						"--out",
						draft,
					)
				).code,
			).toBe(0);
			// the clip gets a colour lookup whose table is in no CapCut cache of this machine (draft-sample.ts, all values
			// plainly fake)
			const lut = "Resources/Lut/fake/fake.cube";
			const folder = readDraftFolder(draft);
			for (const rel of new Set([folder.timelinePath, "draft_info.json"])) {
				const file = join(draft, rel);
				const info = JSON.parse(readFileSync(file, "utf8"));
				const clipId = info.tracks[0].segments[0].id;
				writeFileSync(
					file,
					JSON.stringify(withLookupEntry(info, clipId, "lut", 1.0)),
				);
			}
			const rendered = await cli(
				"render",
				draft,
				"--out",
				join(work, "out.mp4"),
				"--no-start",
			);
			expect(rendered.code).toBe(0);
			expect(rendered.result).toMatchObject({
				ok: true,
				has_limitations: true,
				missing_luts: [lut],
			});
			// 381edd7b5 (#1417): every uninstalled table is named by the CLI, regardless of the table's identifier.
			for (const name of ["warm", "cool"]) {
				const nextLut = `Resources/Lut/${name}/${name}.cube`;
				for (const rel of new Set([folder.timelinePath, "draft_info.json"])) {
					const file = join(draft, rel);
					const data = readFileSync(file, "utf8").replace(
						/Resources\/Lut\/(?:fake|warm)\/(?:fake|warm)\.cube/g,
						nextLut,
					);
					writeFileSync(file, data);
				}
				const next = await cli(
					"render",
					draft,
					"--out",
					join(work, `missing-${name}.mp4`),
					"--no-start",
				);
				expect(next.code).toBe(0);
				expect(next.result).toMatchObject({
					ok: true,
					has_limitations: true,
					missing_luts: [nextLut],
				});
			}
		} finally {
			await daemon.stop();
		}
	},
	60_000,
);

test.skipIf(!electron)(
	"capcut resources and render agree about tracking boxes and the rendered follower moves",
	async () => {
		const folder = join(root, "tracking-case");
		mkdirSync(folder);
		const daemon = await startDaemon(folder);
		try {
			const run = commands(daemon, folder);
			const cli = async (...args: string[]) => {
				const result = await run(...args);
				if (result.code !== 0) throw new Error(JSON.stringify(result));
				return result.result;
			};
			const seed = join(folder, "seed");
			cpSync(
				join(REPO, "packages/core/capcut/fixtures/synthetic-empty"),
				seed,
				{ recursive: true },
			);
			const sized = join(folder, "sized");
			await cli("canvas", "set", seed, "--size", "160x96", "--out", sized);
			const base = join(folder, "black-draft");
			const draft = join(folder, "red-draft");
			for (const [color, before, after] of [
				["black", sized, base],
				["red", base, draft],
			] as const) {
				const clip = join(folder, `${color}.mp4`);
				const made = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-f",
					"lavfi",
					"-i",
					`color=${color}:size=160x96:rate=30`,
					"-t",
					"0.5",
					"-c:v",
					"libx264",
					"-pix_fmt",
					"yuv420p",
					clip,
				]);
				if (made.exitCode !== 0) throw new Error(made.stderr.toString());
				await cli(
					"insert",
					before,
					"--clip",
					clip,
					"--at",
					"0s",
					"--track",
					"new",
					"--out",
					after,
				);
			}

			const timeline = join(draft, readDraftFolder(draft).timelinePath);
			const fixture = withTrackingOverlay(
				JSON.parse(readFileSync(timeline, "utf8")),
			);
			const timelineText = JSON.stringify(fixture.draft);
			writeFileSync(timeline, timelineText);
			const tracking = { id: fixture.id, feature: "motion-tracking" };
			const boxFolder = join(draft, fixture.folder);
			const missingOut = join(folder, "missing.mp4");
			expect((await cli("resources", draft)).records).toContainEqual(
				expect.objectContaining({ ...tracking, class: "not-supported" }),
			);
			expect(
				await cli("render", draft, "--out", missingOut, "--no-start"),
			).toMatchObject({
				frames: 15,
				has_limitations: true,
				not_supported: [expect.objectContaining(tracking)],
				not_drawn: [expect.objectContaining({ id: fixture.id })],
			});

			mkdirSync(boxFolder, { recursive: true });
			const boxesFile = join(boxFolder, "data.json");
			const savedBoxes = JSON.stringify(fixture.boxes);
			writeFileSync(boxesFile, savedBoxes);
			expect((await cli("resources", draft)).records).toContainEqual(
				expect.objectContaining({ ...tracking, class: "rendered" }),
			);
			const validOut = join(folder, "tracked.mp4");
			expect(
				await cli("render", draft, "--out", validOut, "--no-start"),
			).toMatchObject({
				frames: 15,
				not_supported: [],
				not_drawn: [],
			});
			const frame = (file: string, seconds: string) => {
				const decoded = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-ss",
					seconds,
					"-i",
					file,
					"-frames:v",
					"1",
					"-f",
					"rawvideo",
					"-pix_fmt",
					"rgb24",
					"pipe:1",
				]);
				if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
				expect(decoded.stdout.length).toBe(160 * 96 * 3);
				return decoded.stdout;
			};
			const first = frame(validOut, "0");
			const moved = frame(validOut, "0.4");
			const unchanged = frame(missingOut, "0.4");
			const red = (pixels: Buffer, x: number) =>
				pixels[(48 * 160 + x) * 3] as number;
			expect(red(first, 80)).toBeGreaterThan(200);
			expect(red(unchanged, 80)).toBeGreaterThan(200);
			expect(red(moved, 80)).toBeLessThan(30);
			expect(red(moved, 124)).toBeGreaterThan(200);
			expect(readFileSync(timeline, "utf8")).toBe(timelineText);
			expect(readFileSync(boxesFile, "utf8")).toBe(savedBoxes);
		} finally {
			await daemon.stop();
		}
	},
	60_000,
);
