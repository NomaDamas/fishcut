// `frames` end to end through the real daemon and CLI (#1653): the AC-3 fixture project is built with the CLI only, its
// frames are drawn by the `frames.render` job (the export's renderer in a worker process), and a real export of the
// same document is the reference: a frame from `frames` must match the same time in the exported mp4 within the
// preview = export tolerance (PSNR floor of Proof AC-2/AC-3), and a frame of another time must not (so the match
// cannot be a flat picture). Needs the Electron binary; without it the tests warn and skip, unless
// FISHCUT_E2E_REQUIRE=1.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFPROBE } from "@fishcut/core/ffmpeg";
import { frameDiff } from "../../../scripts/proof/lib/frame-diff.ts";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	CLI_MAIN,
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

/** The preview = export floor AC-2 measured (scripts/proof/lib/export-check.ts MIN_PSNR_FLOOR_DB). */
const MIN_PSNR_DB = 30;

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`frames e2e skipped: ${(e as Error).message}`);
}

let root: string;
let daemon: RunningDaemon;
let project: string;

async function build(dir: string, seconds: number): Promise<void> {
	const proc = Bun.spawn(
		[
			"bash",
			join(REPO, "scripts/proof/fixtures/ac-3/build-project.sh"),
			dir,
			String(seconds),
		],
		{
			cwd: REPO,
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, FISHCUT_DATA_DIR: daemon.dataDir },
		},
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) throw new Error(`build-project failed: ${err.slice(-800)}`);
}

const run = (dir: string, args: string[]) =>
	cli(daemon.dataDir, ["--project", dir, ...args, "--json"]);

function size(file: string): { width: number; height: number } {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_streams",
		file,
	]);
	const s = (
		JSON.parse(r.stdout.toString()) as {
			streams: { width: number; height: number }[];
		}
	).streams[0];
	return { width: s?.width ?? 0, height: s?.height ?? 0 };
}

const sha256 = (file: string) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");

beforeAll(async () => {
	if (!electron) return;
	root = tempDir("fc-frames.");
	daemon = await startDaemon(root);
	project = join(root, "short");
	await build(project, 2);
}, 120_000);

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

describe("frames.render through the daemon", () => {
	test.skipIf(!electron)(
		"draws the asked times into files, a sheet and a report, changes nothing in the project, and never writes into an earlier folder",
		async () => {
			const before = await run(project, ["show"]);
			const first = await run(project, [
				"frames",
				"--at",
				"0.9,0.9,1.5",
				"--wait",
			]);
			expect(first.json.job.error).toBeNull();
			expect(first.json.job.status).toBe("done");
			const result = first.json.job.result;
			expect(result.path).toMatch(/^review\/frames-r\d+-[0-9a-f]{8}$/);
			expect(result.frames).toBe(2);
			expect(result.document_hash).toMatch(/^[0-9a-f]{64}$/);
			const folder = join(project, result.path);
			expect(readdirSync(folder).sort()).toEqual([
				"001-0.900s.png",
				"002-1.500s.png",
				"frames.json",
				"sheet.png",
			]);
			expect(result.files).toEqual([
				`${result.path}/001-0.900s.png`,
				`${result.path}/002-1.500s.png`,
			]);
			expect(result.evidence).toEqual([
				`${result.path}/frames.json`,
				`${result.path}/sheet.png`,
			]);
			for (const f of ["001-0.900s.png", "002-1.500s.png"])
				expect(size(join(folder, f))).toEqual({ width: 1080, height: 1920 });
			// 2 pictures of 270x480 in one row, 6 px padding and margin
			expect(size(join(folder, "sheet.png"))).toEqual({
				width: 2 * 270 + 3 * 6,
				height: 480 + 2 * 6,
			});
			const report = JSON.parse(
				readFileSync(join(folder, "frames.json"), "utf8"),
			);
			expect(report).toMatchObject({
				schema: "fishcut.frames",
				version: 1,
				name: "ac-3-fixture",
				width: 1080,
				height: 1920,
				document_hash: result.document_hash,
			});
			expect(report.frames).toHaveLength(2);
			expect(report.frames[0]).toMatchObject({
				file: "001-0.900s.png",
				frame: 27,
				time_us: 900_000,
				picks: [
					{ kind: "at", time_us: 900_000 },
					{ kind: "at", time_us: 900_000 },
				],
			});
			for (const f of report.frames)
				expect(f.sha256).toBe(sha256(join(folder, f.file)));
			expect(report.sheet.sha256).toBe(sha256(join(folder, "sheet.png")));

			// not an edit and not an export
			const after = await run(project, ["show"]);
			expect(after.json.project.revision).toBe(before.json.project.revision);
			expect(after.json.project.undo).toEqual(before.json.project.undo);
			expect(existsSync(join(project, ".fishcut/exports.jsonl"))).toBe(false);
			expect(existsSync(join(project, "exports"))).toBe(false);
			expect(
				existsSync(join(daemon.dataDir, "tmp", `frames-${first.json.job.id}`)),
			).toBe(false);

			// the same request again gets its own folder; the first stays as it was
			const bytes = readFileSync(join(folder, "001-0.900s.png"));
			const second = await run(project, [
				"frames",
				"--at",
				"0.9",
				"--wait",
				"--no-sheet",
			]);
			expect(second.json.job.error).toBeNull();
			expect(second.json.job.result.path).toBe(`${result.path}-2`);
			expect(second.json.job.result.sheet).toBeNull();
			expect(
				readdirSync(join(project, second.json.job.result.path)).sort(),
			).toEqual(["001-0.900s.png", "frames.json"]);
			expect(readFileSync(join(folder, "001-0.900s.png")).equals(bytes)).toBe(
				true,
			);
			// the same frame drawn twice is the same picture (the renderer is deterministic)
			expect(
				sha256(join(project, second.json.job.result.path, "001-0.900s.png")),
			).toBe(sha256(join(folder, "001-0.900s.png")));

			// a named folder is made once and never written into
			const named = await run(project, [
				"frames",
				"--at",
				"0",
				"--out",
				"review/mine",
				"--wait",
			]);
			expect(named.json.job.result.path).toBe("review/mine");
			const again = await run(project, [
				"frames",
				"--at",
				"0",
				"--out",
				"review/mine",
			]);
			expect(again.json.error.code).toBe("exists");
		},
		180_000,
	);

	test.skipIf(!electron)(
		"a frame from frames matches the same time of a real export, and not another time",
		async () => {
			const dir = join(root, "parity");
			await build(dir, 2);
			// 0.9 s is inside the badge's turn and the caption's rise: the picture moves between frames
			const frames = await run(dir, ["frames", "--at", "0.9,1.4", "--wait"]);
			expect(frames.json.job.error).toBeNull();
			const exported = await run(dir, [
				"export",
				"--skip-stage-check",
				"--wait",
			]);
			expect(exported.json.job.error).toBeNull();
			expect(exported.json.job.result.document_hash).toBe(
				frames.json.job.result.document_hash,
			);
			const mp4 = join(dir, exported.json.job.result.path);
			// ffmpeg's -ss lands on the first frame at or after the time: just before a frame's start is that frame
			const at = (t: number) => Math.max(0, t - 0.005);
			for (const [name, t] of [
				["001-0.900s.png", 0.9],
				["002-1.400s.png", 1.4],
			] as const) {
				const png = join(dir, frames.json.job.result.path, name);
				const same = await frameDiff(png, mp4, [at(t)]);
				expect(same.summary.minPsnr).toBeGreaterThanOrEqual(MIN_PSNR_DB);
				// a picture of another time is far below the floor, so the floor does tell frames apart
				const other = await frameDiff(png, mp4, [at(t + 0.3)]);
				expect(other.summary.minPsnr).toBeLessThan(MIN_PSNR_DB);
			}
		},
		240_000,
	);

	test.skipIf(!electron)(
		"segments is the default: the first frame, the middle of each screen 조각 and the last frame; the report goes to stage done as evidence",
		async () => {
			const dir = join(root, "segments");
			await build(dir, 2);
			const r = await run(dir, ["frames", "--wait"]);
			expect(r.json.job.error).toBeNull();
			const report = JSON.parse(
				readFileSync(join(dir, r.json.job.result.path, "frames.json"), "utf8"),
			);
			// one 2 s clip on the lowest visual track (the fixture has no frame and no main track)
			expect(report.frames.map((f: { frame: number }) => f.frame)).toEqual([
				0, 30, 59,
			]);
			expect(
				report.frames.map((f: { picks: { kind: string }[] }) =>
					f.picks.map((p) => p.kind),
				),
			).toEqual([["first"], ["segment"], ["last"]]);
			const human = await cli(daemon.dataDir, [
				"--project",
				dir,
				"frames",
				"--at",
				"0.5",
				"--wait",
			]);
			expect(human.code).toBe(0);
			expect(human.stdout).toMatch(/frames-r\d+-[0-9a-f]{8}-2\n/);
			expect(human.stdout).toContain(
				"1 frames. evidence: stage done visual_check --evidence review/",
			);
			// the evidence the job names is what `stage done visual_check` takes, with no gate in front of it
			// `stage` never starts a daemon and takes no --data-dir
			const stage = (args: string[]) => {
				const r = Bun.spawnSync(
					["bun", CLI_MAIN, "stage", ...args, "--project", dir, "--json"],
					{
						cwd: REPO,
					},
				);
				return { code: r.exitCode, json: JSON.parse(r.stdout.toString()) };
			};
			const done = stage([
				"done",
				"visual_check",
				...r.json.job.result.evidence.flatMap((f: string) => ["--evidence", f]),
			]);
			expect(done.code).toBe(0);
			expect(
				done.json.record.evidence.map((e: { path: string }) => e.path),
			).toEqual(r.json.job.result.evidence);
			const status = stage(["status"]);
			const visual = status.json.stages.find(
				(s: { id: string }) => s.id === "visual_check",
			);
			expect(visual.status).toBe("done");
		},
		180_000,
	);

	test.skipIf(!electron)(
		"bad requests fail before a worker starts",
		async () => {
			for (const [args, code] of [
				[["--at", "9"], "bad_params"],
				[["--out", "../x"], "bad_params"],
				[["--out", "/tmp/x"], "bad_params"],
				[["--params", '{"nope":1}'], "bad_params"],
				[["--params", '{"at_us":[]}'], "bad_params"],
				[["--params", '{"segments":false}'], "bad_params"],
			] as const) {
				const r = await run(project, ["frames", ...args]);
				expect(r.json.error.code).toBe(code);
			}
			const usage = await run(project, ["frames", "--at", "x"]);
			expect(usage.json.error.code).toBe("usage");
			const empty = join(root, "empty");
			expect(
				(await cli(daemon.dataDir, ["create", empty, "--json"])).code,
			).toBe(0);
			expect((await run(empty, ["frames"])).json.error.code).toBe(
				"empty_document",
			);
		},
		60_000,
	);

	test.skipIf(!electron)(
		"the frame limit counts distinct frames on a dense grid",
		async () => {
			const dense = await run(project, ["frames", "--every", "0.01"]);
			expect(dense.code).toBe(0);
			const canceled = await cli(daemon.dataDir, [
				"job-cancel",
				dense.json.job.id,
				"--json",
			]);
			expect(canceled.code).toBe(0);

			const longer = join(root, "five-seconds");
			await build(longer, 5);
			const overflow = await run(longer, ["frames", "--every", "0.01"]);
			expect(overflow.json.error.code).toBe("too_many_frames");
		},
		120_000,
	);

	test.skipIf(!electron)(
		"cancel stops the worker and leaves no folder, no partial and no scratch folder",
		async () => {
			const dir = join(root, "long");
			await build(dir, 12);
			const started = await run(dir, ["frames", "--every", "0.2"]);
			expect(started.code).toBe(0);
			const id = started.json.job.id as string;
			const deadline = Date.now() + 60_000;
			for (;;) {
				const s = await cli(daemon.dataDir, ["job-status", id, "--json"]);
				if (String(s.json.job.message ?? "").startsWith("프레임 ")) break;
				expect(s.json.job.status).toBe("running");
				if (Date.now() > deadline)
					throw new Error("frames never started drawing");
				await Bun.sleep(50);
			}
			const c = await cli(daemon.dataDir, ["job-cancel", id, "--json"]);
			expect(c.json.job.status).toBe("canceled");
			const review = join(dir, "review");
			expect(existsSync(review) ? readdirSync(review) : []).toEqual([]);
			expect(existsSync(join(daemon.dataDir, "tmp", `frames-${id}`))).toBe(
				false,
			);
		},
		120_000,
	);
});
