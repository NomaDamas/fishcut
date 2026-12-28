// mp4 export end to end through the real daemon and CLI: the AC-3 fixture project is built with the CLI only
// (scripts/proof/fixtures/ac-3/build-project.sh), exported in a worker process (Electron renderer + ffmpeg), and
// the file, the export record and the untouched document are checked. Cancel stops the worker, Electron and ffmpeg
// and leaves no file. Needs the Electron binary (apps/server/src/export/electron.ts); without it the tests warn
// and skip, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG, FFPROBE, ffmpegCache } from "@fishcut/core/ffmpeg";
import { loadHistory, SAVED_HISTORY_FILE } from "@fishcut/core/history/saved";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Planner } from "@fishcut/core/planner";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	cli,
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
	console.warn(`export e2e skipped: ${(e as Error).message}`);
}

let root: string;
let daemon: RunningDaemon;

async function build(
	project: string,
	seconds: number,
	target = daemon,
): Promise<void> {
	const proc = Bun.spawn(
		[
			"bash",
			join(REPO, "scripts/proof/fixtures/ac-3/build-project.sh"),
			project,
			String(seconds),
		],
		{
			cwd: REPO,
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, FISHCUT_DATA_DIR: target.dataDir },
		},
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) throw new Error(`build-project failed: ${err.slice(-800)}`);
}

/** A project with one sparse-keyframe clip (keyframes at 0 and 2 s) put in twice at once: the overlay reads it
 *  from 0 s and the main track from 2.5 s, so every frame needs two source times of one file on either side of a
 *  keyframe. One shared decoder jumped to the later keyframe and closed the picture it had just handed out for the
 *  other segment: the export failed (row 3 of #1118 saw frame 125/410) with "[object Object]" (#1145). */
async function buildTwoReads(project: string): Promise<void> {
	mkdirSync(join(project, "media"), { recursive: true });
	const clip = join(project, "media", "clip.mp4");
	const make = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=540x960:rate=30",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:sample_rate=48000",
		"-t",
		"4",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-g",
		"60",
		"-keyint_min",
		"60",
		"-sc_threshold",
		"0",
		"-bf",
		"2",
		"-c:a",
		"aac",
		"-shortest",
		clip,
	]);
	if (make.exitCode !== 0) throw new Error(make.stderr.toString());
	const run = async (args: string[]) => {
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			...args,
			"--json",
		]);
		if (r.code !== 0) throw new Error(`${args[0]}: ${r.stdout}${r.stderr}`);
		return r.json;
	};
	expect(
		(
			await cli(daemon.dataDir, [
				"create",
				project,
				"--name",
				"two-reads",
				"--json",
			])
		).code,
	).toBe(0);
	await run([
		"apply",
		JSON.stringify({
			type: "asset.add",
			params: {
				id: "asset_clip",
				kind: "placeholder",
				props: { for_kind: "video", label: "clip.mp4" },
				provenance: { provider: "import", recipe_hash: "a".repeat(64) },
			},
		}),
	]);
	await run([
		"job",
		"media.probe",
		"--wait",
		"--params",
		JSON.stringify({ placeholder_id: "asset_clip", path: "media/clip.mp4" }),
	]);
	const shown = await run(["show", "--doc"]);
	const asset = (shown.doc.assets as { id: string; kind: string }[]).find(
		(a) => a.kind === "video",
	)?.id;
	await run([
		"apply",
		JSON.stringify([
			{
				type: "track.add",
				params: { id: "trk_main", type: "visual", layer: 0 },
			},
			{
				type: "track.add",
				params: { id: "trk_over", type: "visual", layer: 1 },
			},
			{
				type: "segment.add",
				params: {
					track_id: "trk_main",
					id: "seg_main",
					asset_id: asset,
					at_us: 0,
					duration_us: 1_500_000,
					source: { in_us: 2_500_000, out_us: 4_000_000 },
				},
			},
			{
				type: "segment.add",
				params: {
					track_id: "trk_over",
					id: "seg_over",
					asset_id: asset,
					at_us: 0,
					duration_us: 1_500_000,
					source: { in_us: 0, out_us: 1_500_000 },
					props: { scale_x: 0.5, scale_y: 0.5 },
				},
			},
		]),
	]);
}

function ffprobe(file: string) {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_format",
		"-show_streams",
		file,
	]);
	return JSON.parse(r.stdout.toString()) as {
		format: { duration: string };
		streams: {
			codec_type: string;
			codec_name: string;
			profile?: string;
			width?: number;
			height?: number;
			r_frame_rate?: string;
			color_primaries?: string;
			codec_tag_string?: string;
			level?: number;
			/** Non-empty for a second layer (HEVC 알파's alpha layer). */
			view_ids_available?: string;
			duration: string;
		}[];
	};
}

function processesMatching(text: string): string[] {
	const r = Bun.spawnSync(["pgrep", "-fl", text]);
	return r.stdout
		.toString()
		.split("\n")
		.filter((l) => l.trim() && !l.includes("pgrep"));
}

beforeAll(async () => {
	if (!electron) return;
	root = tempDir("fc-export.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

describe("export.render through the daemon", () => {
	test.skipIf(!electron)(
		"frames renders the source frame a speed curve reaches",
		async () => {
			const media = join(root, "curve-colors.mp4");
			// Source frame 6 alone is red, frame 7 alone is green. All other frames are blue.
			const encoded = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=blue:s=64x64:r=30:d=15,drawbox=color=red:t=fill:enable='eq(n,6)',drawbox=color=lime:t=fill:enable='eq(n,7)'",
				"-c:v",
				"libx264",
				"-g",
				"1",
				"-bf",
				"0",
				"-pix_fmt",
				"yuv420p",
				media,
			]);
			expect(encoded.exitCode, encoded.stderr.toString()).toBe(0);
			const kinds = createDefaultKinds();
			const duration = 15_000_000;
			const asset = createAsset(kinds, {
				id: "video",
				kind: "video",
				source: {
					root: "project",
					path: "colors.mp4",
					sha256: createHash("sha256")
						.update(readFileSync(media))
						.digest("hex"),
				},
				props: {
					duration_us: duration,
					width: 64,
					height: 64,
					has_audio: false,
				},
			});
			const track = createTrack({
				id: "picture",
				type: "visual",
				layer: 0,
				segments: [
					{
						...createSegment(kinds, {
							id: "clip",
							kind: "video",
							asset_id: asset.id,
							at_us: 0,
							duration_us: duration,
						}),
						keyframes: {
							speed: [
								{ at_us: 0, value: 0.1, interp: "hold" },
								{ at_us: 4_755_000, value: 8, interp: "linear" },
								{ at_us: 10_995_000, value: 0.25, interp: "linear" },
								{ at_us: duration, value: 4, interp: "linear" },
							],
						},
					},
				],
			});
			const dir = join(root, "projects", "curve");
			mkdirSync(dir, { recursive: true });
			copyFileSync(media, join(dir, "colors.mp4"));
			writeFileSync(
				join(dir, "document.json"),
				serializeDocument({
					...createDocument({
						name: "curve",
						canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
					}),
					assets: [asset],
					tracks: [track],
				}),
			);
			const r = await cli(daemon.dataDir, [
				"--no-start",
				"--project",
				dir,
				"frames",
				"--at",
				"4.766667",
				"--no-sheet",
				"--wait",
				"--json",
			]);
			expect(r.code, r.stdout + r.stderr).toBe(0);
			expect(r.json.job.status).toBe("done");
			const out = join(dir, r.json.job.result.path);
			const report = JSON.parse(
				readFileSync(join(out, "frames.json"), "utf8"),
			) as { frames: { frame: number; file: string }[] };
			expect(report.frames.map((p) => p.frame)).toEqual([143]);
			const frame = report.frames[0];
			if (!frame) throw Error("missing selected frame");
			const pixel = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-i",
				join(out, frame.file),
				"-vf",
				"crop=2:2:32:32",
				"-frames:v",
				"1",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"pipe:1",
			]);
			expect(pixel.exitCode, pixel.stderr.toString()).toBe(0);
			expect(pixel.stdout.length).toBe(12);
			// Use color-channel thresholds to allow H.264/color-space rounding in the generated video.
			expect(
				Array.from(pixel.stdout.subarray(0, 3), (value) => value > 128),
			).toEqual([false, true, false]);
		},
		60_000,
	);

	test.skipIf(!electron)(
		"repeated curved splits preserve every sampled and rendered frame across reopen and undo",
		async () => {
			const path = join(root, "projects", "split-clock");
			const run = async (args: string[], project = path) => {
				const r = await cli(daemon.dataDir, [
					"--no-start",
					"--project",
					project,
					...args,
					"--json",
				]);
				expect(r.code, r.stdout + r.stderr).toBe(0);
				return r.json;
			};
			const apply = (commands: unknown) =>
				run(["apply", JSON.stringify(commands)]);
			const read = async (project = path): Promise<VideoDocument> =>
				(await run(["show", "--doc"], project)).doc;
			const samples = (doc: VideoDocument) => {
				const planner = new Planner(doc);
				return Array.from({ length: planner.frames }, (_, k) => {
					const op = planner.frame(k).ops.find((op) => op.kind === "video");
					if (!op) throw new Error(`frame ${k} has no video`);
					return [op.source_us, op.frame];
				});
			};
			const pictures = async (out: string, project = path) => {
				const response = await run(
					[
						"frames",
						"--every",
						"0.033333",
						"--no-sheet",
						"--out",
						out,
						"--wait",
					],
					project,
				);
				const report = JSON.parse(
					readFileSync(
						join(project, response.job.result.path, "frames.json"),
						"utf8",
					),
				) as { frames: { file: string; sha256: string }[] };
				return report.frames;
			};
			const created = await cli(daemon.dataDir, [
				"--no-start",
				"create",
				path,
				"--json",
			]);
			expect(created.code, created.stdout + created.stderr).toBe(0);
			const assetFile = join(path, "colors.mp4");
			// WebCodecs allows 1 ms of timestamp slop. Put a white sample just after the source-frame
			// boundary at 1.034334 s, so the two source times 1033333 and 1033334 select different colors.
			const make = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"nullsrc=s=64x64:r=30:d=6,geq=lum='if(mod(N,2),224,32)':cb=128:cr=128",
				"-vf",
				"settb=1/1000000,setpts='if(eq(N,31),1034334,PTS)'",
				"-fps_mode",
				"vfr",
				"-enc_time_base",
				"1:1000000",
				"-video_track_timescale",
				"1000000",
				"-c:v",
				"libx264",
				"-bf",
				"0",
				"-g",
				"1",
				"-pix_fmt",
				"yuv420p",
				assetFile,
			]);
			expect(make.exitCode, make.stderr.toString()).toBe(0);
			await apply([
				{
					type: "canvas.set",
					params: { width: 64, height: 64, fps_num: 30, fps_den: 1 },
				},
				{
					type: "track.add",
					params: { id: "picture", type: "visual", layer: 0 },
				},
				{
					type: "segment.add",
					params: {
						id: "clip",
						track_id: "picture",
						at_us: 0,
						duration_us: 5000000,
						source: { in_us: 1000000, out_us: 6000000 },
						asset: {
							id: "video",
							kind: "video",
							source: {
								root: "project",
								path: "colors.mp4",
								sha256: createHash("sha256")
									.update(readFileSync(assetFile))
									.digest("hex"),
							},
							props: {
								duration_us: 6000000,
								width: 64,
								height: 64,
								has_audio: false,
							},
						},
					},
				},
				{
					type: "segment.set_speed_curve",
					params: {
						segment_id: "clip",
						points: [
							{ x: 0, speed: 0.1, easing: "hold" },
							{ x: 0.317, speed: 8, easing: "ease_in" },
							{ x: 0.733, speed: 0.25, easing: "ease_out" },
							{ x: 1, speed: 4 },
						],
					},
				},
			]);
			const original = await read();
			const expected = samples(original);
			expect(expected[10]).toEqual([1033333, 30]);
			const before = await pictures("before-split");
			const luma = (folder: string, pictures: typeof before, index: number) => {
				const png = pictures[index];
				if (!png) throw new Error(`missing rendered frame ${index}`);
				const decoded = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-i",
					join(folder, png.file),
					"-vf",
					"scale=1:1",
					"-frames:v",
					"1",
					"-pix_fmt",
					"gray",
					"-f",
					"rawvideo",
					"pipe:1",
				]);
				expect(decoded.exitCode, decoded.stderr.toString()).toBe(0);
				return decoded.stdout[0] as number;
			};
			expect(before.length).toBe(expected.length);
			expect(luma(join(path, "before-split"), before, 10)).toBeLessThan(80);
			expect(luma(join(path, "before-split"), before, 11)).toBeGreaterThan(180);

			const split = (segment_id: string, at_us: number, new_id: string) =>
				apply({ type: "segment.split", params: { segment_id, at_us, new_id } });
			await split("clip", 240566, "right");
			const once = await read();
			await split("right", 700001, "tail");
			const twice = await read();
			expect(twice.tracks[0]?.segments).toHaveLength(3);
			const saved = JSON.parse(
				readFileSync(join(path, "document.json"), "utf8"),
			);
			expect(saved).toEqual(twice);
			const history = loadHistory(
				readFileSync(join(path, SAVED_HISTORY_FILE), "utf8"),
			);
			expect(history?.undo.slice(-2).map((e) => e.after)).toEqual([
				once,
				twice,
			]);
			const closed = await fetch(
				`http://localhost/api/projects/${twice.id}/close`,
				{ unix: daemon.socket, method: "POST" },
			);
			expect(closed.status).toBe(200);
			const reopenedState = await run(["show", "--doc"]);
			expect(reopenedState.project.history_warning).toBeNull();
			expect(
				reopenedState.project.undo.map((e: { id: string }) => e.id),
			).toEqual(history?.undo.map((e) => e.id));
			const reopened: VideoDocument = reopenedState.doc;
			expect(reopened).toEqual(twice);
			const after = await pictures("after-split");
			expect(after.map((f) => f.sha256)).toEqual(before.map((f) => f.sha256));
			for (const step of [once, twice, reopened])
				expect(samples(step)).toEqual(expected);
			expect((await run(["undo"])).undone).toHaveLength(1);
			expect(await read()).toEqual(once);
			expect((await run(["undo"])).undone).toHaveLength(1);
			expect(await read()).toEqual(original);
			const health = await fetch("http://localhost/health", {
				unix: daemon.socket,
			}).then(async (r) => (await r.json()) as { pid: number });
			expect(health.pid).toBe(daemon.pid);

			// Control for the exact integral: a file with only the rounded native ranges (as v15 saved it)
			// uses that same evaluator but has lost the parent clock. This changes the decoded color.
			const roundedPath = join(root, "projects", "rounded-split");
			mkdirSync(roundedPath);
			copyFileSync(assetFile, join(roundedPath, "colors.mp4"));
			const rounded = {
				...twice,
				id: crypto.randomUUID(),
				tracks: twice.tracks.map((track) => ({
					...track,
					segments: track.segments.map(
						({ source_clock: _clock, ...rest }) => rest,
					),
				})),
			};
			writeFileSync(
				join(roundedPath, "document.json"),
				JSON.stringify(rounded),
			);
			const opened = await read(roundedPath);
			expect(opened.version).toBe(original.version);
			expect(samples(opened)[10]).toEqual([1033334, 31]);
			const negative = await pictures("rounded-frames", roundedPath);
			expect(negative[10]?.sha256).not.toBe(before[10]?.sha256);
			expect(
				luma(join(roundedPath, "rounded-frames"), negative, 10),
			).toBeGreaterThan(180);
		},
		60_000,
	);

	test.skipIf(!electron)(
		"a legacy frame rate can be exported at a supported override",
		async () => {
			const path = join(root, "legacy-fps");
			mkdirSync(path);
			const kinds = createDefaultKinds();
			const doc = createDocument({
				name: "legacy fps",
				canvas: { width: 64, height: 64, fps: { num: 1000001, den: 1 } },
			});
			const asset = createAsset(kinds, {
				kind: "solid",
				props: { width: 64, height: 64, color: "#ABCDEF" },
			});
			const clip = createSegment(kinds, {
				kind: "solid",
				asset_id: asset.id,
				at_us: 0,
				duration_us: 200_000,
			});
			const before = serializeDocument({
				...doc,
				assets: [asset],
				tracks: [createTrack({ type: "visual", layer: 0, segments: [clip] })],
			});
			writeFileSync(join(path, "document.json"), before);
			const empty = join(root, "legacy-empty");
			mkdirSync(empty);
			writeFileSync(
				join(empty, "document.json"),
				serializeDocument(
					createDocument({ name: "empty legacy", canvas: doc.canvas }),
				),
			);
			const run = (args: string[], project = path) =>
				cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
			for (const [command, options, remedy] of [
				["export", ["--skip-stage-check"], "--fps 30"],
				["frames", ["--at", "0"], "canvas.set"],
			] as const) {
				expect((await run([command, ...options], empty)).json.error.code).toBe(
					"empty_document",
				);
				const refused = await run([command, ...options]);
				expect(refused.code).toBe(1);
				expect(refused.json.error.code).toBe("unsupported_frame_rate");
				expect(refused.json.error.message).toContain(remedy);
			}
			const rendered = await run([
				"export",
				"--skip-stage-check",
				"--fps",
				"30",
				"--out",
				"override.mp4",
				"--wait",
			]);
			expect(rendered.code, rendered.stdout + rendered.stderr).toBe(0);
			expect(rendered.json.job.result).toMatchObject({
				fps: { num: 30, den: 1 },
				frames: 6,
			});
			expect(
				ffprobe(join(path, "override.mp4")).streams.find(
					(s) => s.codec_type === "video",
				)?.r_frame_rate,
			).toBe("30/1");
			expect(readFileSync(join(path, "document.json"), "utf8")).toBe(before);
		},
		60_000,
	);

	test.skipIf(!electron)(
		"the normal workspace writes a playable MP4 and its cover to their result folders",
		async () => {
			const temp = realpathSync(tempDir("fc-results."));
			const home = join(temp, "home");
			const workspace = join(home, ".fishcut");
			const results = join(home, "Movies", "Fishcut");
			const env = {
				HOME: home,
				FISHCUT_FFMPEG_CACHE: ffmpegCache(),
				FISHCUT_PROJECTS_DIR: "",
				FISHCUT_OUTPUT_DIR: results,
			};
			const d = await startDaemon(temp, env, workspace);
			try {
				const project = join(workspace, "projects", "demo");
				await build(project, 1, d);
				const r = await cli(
					d.dataDir,
					[
						"--project",
						project,
						"export",
						"--skip-stage-check",
						"--name",
						"final",
						"--cover-at",
						"0",
						"--wait",
						"--json",
					],
					{ env },
				);
				expect(r.code, r.stdout + r.stderr).toBe(0);
				const result = r.json.job.result;
				expect(result.file).toBe(join(results, "demo", "renders", "final.mp4"));
				expect(result.cover_file).toBe(
					join(results, "demo", "covers", "final.cover.jpg"),
				);
				expect(ffprobe(result.file).streams.map((s) => s.codec_name)).toEqual(
					expect.arrayContaining(["h264", "aac"]),
				);
				expect(ffprobe(result.cover_file).streams[0]?.codec_name).toBe("mjpeg");
				const catalog = await fetch("http://localhost/api/projects", {
					unix: d.socket,
				}).then(
					async (res) =>
						(await res.json()) as { projects: { output_path: string }[] },
				);
				expect(catalog.projects[0]?.output_path).toBe(
					join(results, "demo", "renders"),
				);
				const rec = JSON.parse(
					readFileSync(
						join(project, ".fishcut", "exports.jsonl"),
						"utf8",
					).trim(),
				);
				expect([rec.path, rec.cover_path]).toEqual([
					result.file,
					result.cover_file,
				]);
			} finally {
				await d.stop();
				cleanup(temp);
			}
		},
		60_000,
	);

	// #1974: an existing render is ours, but its potential audio sibling belongs to someone else.
	// A foreign cover and primary output at the next two candidates must survive as well.
	test.skipIf(!electron)(
		"video, audio and cover choose one available basename after occupied fallbacks",
		async () => {
			const project = join(root, "output-collision");
			await build(project, 1);
			const run = (args: string[]) =>
				cli(daemon.dataDir, [
					"--project",
					project,
					"export",
					"--skip-stage-check",
					"--resolution",
					"480p",
					...args,
					"--wait",
					"--json",
				]);
			const initial = await run([]);
			expect(initial.code, initial.stdout + initial.stderr).toBe(0);
			const first = initial.json.job.result;
			const plain = first.file.slice(0, -4);
			const hashName = `${plain}-${first.document_hash.slice(0, 8)}`;
			const foreign = [
				`${plain}.wav`,
				`${hashName}.cover.jpg`,
				`${hashName}-2.mp4`,
			];
			for (const path of foreign) writeFileSync(path, "foreign fixture");
			const all = await run(["--audio", "wav", "--cover-at", "0"]);
			expect(all.json.job.error).toBeNull();
			const result = all.json.job.result;
			const chosen = `${hashName}-3`;
			expect(result.file).toBe(`${chosen}.mp4`);
			expect(result.audio_file).toBe(`${chosen}.wav`);
			expect(result.cover_file).toBe(`${chosen}.cover.jpg`);
			expect(
				ffprobe(result.file).streams.some((s) => s.codec_type === "video"),
			).toBe(true);
			expect(ffprobe(result.audio_file).streams[0]?.codec_type).toBe("audio");
			expect(ffprobe(result.cover_file).streams[0]?.codec_name).toBe("mjpeg");
			const record = JSON.parse(
				readFileSync(join(project, ".fishcut", "exports.jsonl"), "utf8")
					.trim()
					.split("\n")
					.at(-1) ?? "{}",
			);
			expect([record.path, record.audio_path, record.cover_path]).toEqual([
				result.path,
				result.audio_path,
				result.cover_path,
			]);
			for (const path of foreign)
				expect(readFileSync(path, "utf8")).toBe("foreign fixture");
		},
		120_000,
	);

	// #2009: an explicit path may replace files. A directory at a requested name blocks the whole set.
	test.skipIf(!electron)(
		"explicit export preserves every existing file when a requested output is a directory",
		async () => {
			const project = join(root, "explicit-output-directories");
			await build(project, 1);
			const outputs = [
				{ name: "film.mp4", codec: "h264" },
				{ name: "film.wav", codec: "pcm_s16le" },
				{ name: "film.cover.jpg", codec: "mjpeg" },
			];
			const journal = join(project, ".fishcut", "exports.jsonl");
			for (let mask = 0; mask < 1 << outputs.length; mask++) {
				const folder = join(project, String(mask));
				mkdirSync(folder);
				const targets = outputs.map(({ name, codec }, index) => ({
					name,
					codec,
					path: join(folder, name),
					directory: Boolean(mask & (1 << index)),
				}));
				for (const target of targets) {
					if (target.directory) {
						mkdirSync(target.path);
						writeFileSync(join(target.path, "keep.txt"), target.name);
					} else writeFileSync(target.path, `previous ${target.name}`);
				}
				const before = existsSync(journal) ? readFileSync(journal, "utf8") : "";
				const run = await cli(daemon.dataDir, [
					"--project",
					project,
					"export",
					"--skip-stage-check",
					"--out",
					`${mask}/film.mp4`,
					"--resolution",
					"480p",
					"--audio",
					"wav",
					"--cover-at",
					"0",
					"--wait",
					"--json",
				]);
				if (mask === 0) {
					expect(run.code, run.stdout + run.stderr).toBe(0);
					for (const target of targets)
						expect(
							ffprobe(target.path).streams.map((s) => s.codec_name),
						).toContain(target.codec);
					const record = JSON.parse(readFileSync(journal, "utf8").trim());
					expect([record.path, record.audio_path, record.cover_path]).toEqual(
						targets.map((t) => `${mask}/${t.name}`),
					);
				} else {
					expect(run.code).toBe(1);
					expect(run.json.job.status).toBe("failed");
					for (const target of targets) {
						if (target.directory) {
							expect(readdirSync(target.path)).toEqual(["keep.txt"]);
							expect(readFileSync(join(target.path, "keep.txt"), "utf8")).toBe(
								target.name,
							);
						} else
							expect(
								readFileSync(target.path).equals(
									Buffer.from(`previous ${target.name}`),
								),
								`preserve ${target.name} for directory mask ${mask}`,
							).toBe(true);
					}
					const blocked = targets.filter((target) => target.directory);
					expect(
						blocked.map(
							({ path }) =>
								`export destination is a directory: ${realpathSync(path)}`,
						),
					).toContain(run.json.job.error);
					expect(readFileSync(journal, "utf8")).toBe(before);
				}
				expect(readdirSync(folder).sort()).toEqual(
					outputs.map((o) => o.name).sort(),
				);
			}
		},
		120_000,
	);

	// covers(command): export-mp4
	test.skipIf(!electron)(
		"the CLI exports a 1080x1920 H.264 + AAC mp4, records it, and leaves the document alone",
		async () => {
			const project = join(root, "short");
			await build(project, 1);
			const before = await cli(daemon.dataDir, [
				"--project",
				project,
				"show",
				"--json",
			]);
			const r = await cli(daemon.dataDir, [
				"--project",
				project,
				"export",
				"--skip-stage-check",
				"--wait",
				"--json",
			]);
			expect(r.code).toBe(0);
			const job = r.json.job;
			expect(job.status).toBe("done");
			expect(job.result.path).toBe("exports/ac-3-fixture-r6.mp4");
			expect(job.result.frames).toBe(30);
			expect(job.result.true_peak_dbtp).toBeLessThanOrEqual(-1);
			expect(job.result.decoders).toMatchObject({
				[Object.keys(job.result.decoders)[0] as string]: expect.any(String),
			});
			const file = join(project, job.result.path);
			const info = ffprobe(file);
			const video = info.streams.find((s) => s.codec_type === "video");
			const audio = info.streams.find((s) => s.codec_type === "audio");
			expect(video).toMatchObject({
				codec_name: "h264",
				width: 1080,
				height: 1920,
				color_primaries: "bt709",
			});
			expect(audio?.codec_name).toBe("aac");
			for (const d of [info.format.duration, video?.duration, audio?.duration])
				expect(Math.abs(Number(d) - 1)).toBeLessThanOrEqual(1 / 30);
			// the record, one line per export
			const records = readFileSync(
				join(project, ".fishcut/exports.jsonl"),
				"utf8",
			)
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l));
			expect(records).toHaveLength(1);
			expect(records[0]).toMatchObject({
				job_id: job.id,
				path: "exports/ac-3-fixture-r6.mp4",
				revision: 6,
			});
			// not an edit: same revision, same undo stack
			const after = await cli(daemon.dataDir, [
				"--project",
				project,
				"show",
				"--json",
			]);
			expect(after.json.project.revision).toBe(before.json.project.revision);
			expect(after.json.project.undo).toEqual(before.json.project.undo);
			// the worker's scratch folder is gone
			expect(existsSync(join(daemon.dataDir, "tmp", `export-${job.id}`))).toBe(
				false,
			);
		},
		120_000,
	);

	// covers(command): export-mp4
	test.skipIf(!electron)(
		"after a daemon restart the revision counts from 0 again, and a default export name never replaces another document's file (#947)",
		async () => {
			const root2 = tempDir("fc-export-restart.");
			let d2 = await startDaemon(root2);
			try {
				const project = join(root2, "short");
				const buildHere = async () => {
					const saved = daemon;
					daemon = d2;
					try {
						await build(project, 1);
					} finally {
						daemon = saved;
					}
				};
				await buildHere();
				const run = (args: string[]) =>
					cli(d2.dataDir, ["--project", project, ...args, "--json"]);
				const first = await run(["export", "--skip-stage-check", "--wait"]);
				expect(first.json.job.status).toBe("done");
				const firstPath = first.json.job.result.path as string;
				const firstRevision = first.json.job.result.revision as number;
				expect(firstPath).toBe(`exports/ac-3-fixture-r${firstRevision}.mp4`);
				const bytes = readFileSync(join(project, firstPath));

				await d2.stop();
				d2 = await startDaemon(root2);
				const reopened = await run(["show"]);
				expect(reopened.json.project.revision).toBe(0);
				// edit until the counter is back at the same number, with another document
				for (let i = 0; i < firstRevision; i++)
					expect(
						(
							await run([
								"apply",
								JSON.stringify([
									{
										type: "track.add",
										params: { id: `trk_restart_${i}`, type: "visual" },
									},
								]),
							])
						).code,
					).toBe(0);
				expect((await run(["show"])).json.project.revision).toBe(firstRevision);
				const second = await run(["export", "--skip-stage-check", "--wait"]);
				expect(second.json.job.status).toBe("done");
				const secondPath = second.json.job.result.path as string;
				expect(secondPath).not.toBe(firstPath);
				expect(secondPath).toMatch(
					new RegExp(
						`^exports/ac-3-fixture-r${firstRevision}-[0-9a-f]{8}\\.mp4$`,
					),
				);
				expect(second.json.job.result.document_hash).not.toBe(
					first.json.job.result.document_hash,
				);
				expect(readFileSync(join(project, firstPath)).equals(bytes)).toBe(true);
				expect(existsSync(join(project, secondPath))).toBe(true);
				// the same state again keeps its name
				const third = await run(["export", "--skip-stage-check", "--wait"]);
				expect(third.json.job.result.path).toBe(secondPath);
			} finally {
				await d2.stop();
				cleanup(root2);
			}
		},
		300_000,
	);

	// covers(command): export-mp4
	test.skipIf(!electron)(
		"bad requests fail before a worker starts",
		async () => {
			const project = join(root, "empty");
			expect(
				(await cli(daemon.dataDir, ["create", project, "--json"])).code,
			).toBe(0);
			const empty = await cli(daemon.dataDir, [
				"--project",
				project,
				"export",
				"--skip-stage-check",
				"--json",
			]);
			expect(empty.json.error.code).toBe("empty_document");
			const out = await cli(daemon.dataDir, [
				"--project",
				join(root, "short"),
				"export",
				"--skip-stage-check",
				"--out",
				"../x.mp4",
				"--json",
			]);
			expect(out.json.error.code).toBe("bad_params");
		},
		60_000,
	);

	// covers(command): export-mp4
	test.skipIf(!electron)(
		"cancel stops the worker, Electron and ffmpeg and leaves no file",
		async () => {
			const project = join(root, "long");
			await build(project, 12);
			// the output name carries this run's own temp folder name: pgrep sees every process of the machine, so a fixed
			// name would meet the exports of other test runs and other sessions
			const outName = `cancel-${basename(root)}.mp4`;
			const started = await cli(daemon.dataDir, [
				"--project",
				project,
				"export",
				"--skip-stage-check",
				"--out",
				`exports/${outName}`,
				"--json",
			]);
			expect(started.code).toBe(0);
			const id = started.json.job.id as string;
			// wait until frames are being drawn (the renderer and ffmpeg are up)
			const deadline = Date.now() + 60_000;
			for (;;) {
				const s = await cli(daemon.dataDir, ["job-status", id, "--json"]);
				if (String(s.json.job.message ?? "").startsWith("프레임 ")) break;
				expect(s.json.job.status).toBe("running");
				if (Date.now() > deadline)
					throw new Error("export never started drawing");
				await Bun.sleep(100);
			}
			expect(processesMatching(`export-${id}`).length).toBeGreaterThan(0);
			const c = await cli(daemon.dataDir, ["job-cancel", id, "--json"]);
			expect(c.code).toBe(0);
			expect(c.json.job.status).toBe("canceled");
			expect(c.json.job.result).toBeNull();
			// no file, no partial, no record, no scratch folder, no process left
			const exports = join(project, "exports");
			expect(existsSync(exports) ? readdirSync(exports) : []).toEqual([]);
			expect(existsSync(join(project, ".fishcut/exports.jsonl"))).toBe(false);
			expect(existsSync(join(daemon.dataDir, "tmp", `export-${id}`))).toBe(
				false,
			);
			expect(processesMatching(`export-${id}`)).toEqual([]);
			expect(processesMatching(outName)).toEqual([]);
			// cancelling a finished job changes nothing
			const again = await cli(daemon.dataDir, ["job-cancel", id, "--json"]);
			expect(again.json.job.status).toBe("canceled");
		},
		120_000,
	);

	// covers(command): export-mp4
	test.skipIf(!electron)(
		"two segments that read one file at different source times export (one stream per segment, #1145)",
		async () => {
			const project = join(root, "two-reads");
			await buildTwoReads(project);
			const r = await cli(daemon.dataDir, [
				"--project",
				project,
				"export",
				"--skip-stage-check",
				"--wait",
				"--json",
			]);
			expect(r.json.job.error).toBeNull();
			expect(r.json.job.status).toBe("done");
			expect(r.json.job.result.frames).toBe(45);
		},
		120_000,
	);

	// covers(command): export-dialog
	test.skipIf(!electron)(
		"export settings: a named 720P HEVC mov at 25 fps with a wav next to it, ProRes, sound only, and refusals",
		async () => {
			const project = join(root, "settings");
			await build(project, 1);
			const run = (args: string[]) =>
				cli(daemon.dataDir, [
					"--project",
					project,
					"export",
					"--skip-stage-check",
					...args,
					"--json",
				]);
			const hevc = await run([
				"--name",
				"내 쇼츠",
				"--resolution",
				"720p",
				"--codec",
				"hevc",
				"--bitrate",
				"lower",
				"--container",
				"mov",
				"--fps",
				"25",
				"--audio",
				"wav",
				"--wait",
			]);
			expect(hevc.json.job.error).toBeNull();
			const res = hevc.json.job.result;
			expect(res.path).toBe("exports/내 쇼츠.mov");
			expect(res.audio_path).toBe("exports/내 쇼츠.wav");
			expect(res.frames).toBe(25);
			expect(res.settings).toMatchObject({
				codec: "hevc",
				resolution: "720p",
				container: "mov",
				fps: "25",
				audio: "wav",
			});
			const v = ffprobe(join(project, res.path)).streams;
			expect(v.find((x) => x.codec_type === "video")).toMatchObject({
				codec_name: "hevc",
				width: 720,
				height: 1280,
				r_frame_rate: "25/1",
				color_primaries: "bt709",
			});
			expect(v.find((x) => x.codec_type === "audio")?.codec_name).toBe("aac");
			const wav = ffprobe(join(project, res.audio_path)).streams;
			expect(wav).toHaveLength(1);
			expect(wav[0]?.codec_name).toBe("pcm_s16le");
			expect(res.audio_file_true_peak_dbtp).toBeLessThanOrEqual(-1);

			const prores = await run([
				"--codec",
				"prores_422_lt",
				"--resolution",
				"480p",
				"--wait",
			]);
			expect(prores.json.job.result.path).toMatch(/\.mov$/);
			const p = ffprobe(join(project, prores.json.job.result.path)).streams;
			expect(p.find((x) => x.codec_type === "video")).toMatchObject({
				codec_name: "prores",
				profile: "LT",
				width: 480,
				height: 854,
			});

			const sound = await run([
				"--no-video",
				"--audio",
				"m4a",
				"--name",
				"sound",
				"--wait",
			]);
			expect(sound.json.job.result.path).toBe("exports/sound.m4a");
			const a = ffprobe(join(project, "exports/sound.m4a")).streams;
			expect(a.map((x) => x.codec_type)).toEqual(["audio"]);

			// the same name for the same document state is the same file; refusals start nothing
			const again = await run([
				"--no-video",
				"--audio",
				"m4a",
				"--name",
				"sound",
				"--wait",
			]);
			expect(again.json.job.result.path).toBe("exports/sound.m4a");
			for (const bad of [
				["--codec", "prores_422", "--container", "mp4"],
				["--bitrate", "custom"],
				["--no-video"],
				["--name", "../x"],
				["--name", "a", "--out", "exports/a.mp4"],
			]) {
				const r = await run(bad);
				expect(r.json.error.code).toBe("bad_params");
			}
		},
		300_000,
	);
	// covers(command): export-dialog, export-cover
	test.skipIf(!electron)(
		"export extras (#1164): a frame cover and an image cover next to the video, a picked folder, 8K, HEVC 알파, and refusals",
		async () => {
			const project = join(root, "extras");
			await build(project, 1);
			const run = (args: string[]) =>
				cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
			// an image asset for the cover (a blue still, never on the timeline)
			const still = join(project, "media", "still.png");
			mkdirSync(join(project, "media"), { recursive: true });
			expect(
				Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-y",
					"-f",
					"lavfi",
					"-i",
					"color=c=0x2050d0:s=400x300",
					"-frames:v",
					"1",
					still,
				]).exitCode,
			).toBe(0);
			expect(
				(
					await run([
						"apply",
						JSON.stringify({
							type: "asset.add",
							params: {
								id: "asset_still_ph",
								kind: "placeholder",
								props: { for_kind: "image", label: "still" },
								provenance: { provider: "import", recipe_hash: "b".repeat(64) },
							},
						}),
					])
				).code,
			).toBe(0);
			const probed = await run([
				"job",
				"media.probe",
				"--wait",
				"--params",
				JSON.stringify({
					placeholder_id: "asset_still_ph",
					path: "media/still.png",
				}),
			]);
			const still_id = probed.json.job.result.asset_id as string;

			const frame = await run([
				"export",
				"--skip-stage-check",
				"--name",
				"frame",
				"--cover-at",
				"0.5",
				"--wait",
			]);
			expect(frame.json.job.error).toBeNull();
			expect(frame.json.job.result.cover_path).toBe("exports/frame.cover.jpg");
			const fc = ffprobe(join(project, "exports/frame.cover.jpg")).streams[0];
			const doc = ffprobe(join(project, "exports/frame.mp4")).streams.find(
				(x) => x.codec_type === "video",
			);
			expect(fc).toMatchObject({
				codec_name: "mjpeg",
				width: doc?.width,
				height: doc?.height,
			});

			const image = await run([
				"export",
				"--skip-stage-check",
				"--name",
				"image",
				"--resolution",
				"480p",
				"--cover-image",
				still_id,
				"--wait",
			]);
			expect(image.json.job.error).toBeNull();
			const ic = join(project, "exports/image.cover.jpg");
			expect(ffprobe(ic).streams[0]).toMatchObject({ width: 480, height: 854 });
			// the centre pixel is the still's blue, not the video
			const px = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-i",
				ic,
				"-vf",
				"crop=1:1:240:427",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgb24",
				"-",
			]).stdout;
			expect(Math.abs((px[0] ?? 0) - 0x20)).toBeLessThan(16);
			expect(Math.abs((px[2] ?? 0) - 0xd0)).toBeLessThan(16);

			// 저장 위치: a folder outside the project; the record keeps the absolute path
			const picked = tempDir("fc-export-folder.");
			const folder = await run([
				"export",
				"--skip-stage-check",
				"--name",
				"picked",
				"--folder",
				picked,
				"--cover-at",
				"0",
				"--wait",
			]);
			expect(folder.json.job.error).toBeNull();
			expect(folder.json.job.result.path).toBe(
				join(realpathSync(picked), "picked.mp4"),
			);
			expect(readdirSync(picked).sort()).toEqual([
				"picked.cover.jpg",
				"picked.mp4",
			]);
			const records = readFileSync(
				join(project, ".fishcut/exports.jsonl"),
				"utf8",
			)
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l) as { path: string; cover_path?: string });
			expect(records.at(-1)).toMatchObject({
				path: join(realpathSync(picked), "picked.mp4"),
				cover_path: join(realpathSync(picked), "picked.cover.jpg"),
			});
			cleanup(picked);

			// 8K: 4320 px on the short side, inside H.264 level 6.x
			const eight = await run([
				"export",
				"--skip-stage-check",
				"--name",
				"eight",
				"--resolution",
				"8k",
				"--wait",
			]);
			expect(eight.json.job.error).toBeNull();
			const e = ffprobe(join(project, "exports/eight.mp4")).streams.find(
				(x) => x.codec_type === "video",
			);
			expect(e).toMatchObject({
				codec_name: "h264",
				width: 4320,
				height: 7680,
			});
			expect(e?.level ?? 0).toBeGreaterThanOrEqual(60);

			// HEVC 알파 where this ffmpeg has VideoToolbox's HEVC (macOS); elsewhere the daemon refuses it
			const vt = Bun.spawnSync([FFMPEG, "-hide_banner", "-encoders"])
				.stdout.toString()
				.includes("hevc_videotoolbox");
			const alpha = await run([
				"export",
				"--skip-stage-check",
				"--name",
				"alpha",
				"--codec",
				"hevc_alpha",
				"--wait",
			]);
			if (vt) {
				expect(alpha.json.job.error).toBeNull();
				expect(alpha.json.job.result.path).toBe("exports/alpha.mov");
				const a = ffprobe(join(project, "exports/alpha.mov")).streams.find(
					(x) => x.codec_type === "video",
				);
				expect(a).toMatchObject({
					codec_name: "hevc",
					codec_tag_string: "hvc1",
				});
				expect(a?.view_ids_available ?? "").not.toBe("");
			} else expect(alpha.json.error.code).toBe("codec_unavailable");

			for (const bad of [
				["--cover-image", "asset_nope"],
				["--cover-at", "1", "--cover-image", still_id],
				["--no-video", "--audio", "m4a", "--cover-at", "0"],
				["--codec", "hevc_alpha", "--crf", "20"],
			]) {
				const r = await run(["export", "--skip-stage-check", ...bad]);
				expect(r.json.error.code).toBe("bad_params");
			}
			// a folder that is gone and a file get one answer that does not say which
			const unusable = [];
			for (const folder of [
				join(picked, "gone"),
				join(project, "media", "still.png"),
			]) {
				const r = await run([
					"export",
					"--skip-stage-check",
					"--folder",
					folder,
				]);
				expect(r.json.error.code).toBe("folder_unusable");
				unusable.push(r.json.error.message);
			}
			expect(unusable[0]).toBe(unusable[1]);
		},
		300_000,
	);
	// covers(command): export-cover
	test.skipIf(!electron)(
		"저장 위치 is privileged (#1164): the port names no folder, a socket grant works once, a reused or forged one is refused",
		async () => {
			const project = join(root, "grants");
			await build(project, 1);
			const shown = await cli(daemon.dataDir, [
				"--project",
				project,
				"show",
				"--json",
			]);
			const id = shown.json.project.id as string;
			const base = daemon.url.replace(/\/$/, "");
			const port = (path: string, body: unknown) =>
				fetch(`${base}${path}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: `Bearer ${daemon.token}`,
					},
					body: JSON.stringify(body),
				});
			const job = (params: { [key: string]: unknown }) =>
				port(`/api/projects/${id}/jobs`, {
					type: "export.render",
					params: { video: false, audio: "m4a", ...params },
				});
			const outside = tempDir("fc-export-grant.");
			const missing = join(outside, "nope");
			// the port naming a folder: refused the same way whether it exists or not, and the path stays untouched
			const answers = [];
			for (const folder of [outside, missing]) {
				const r = await job({ name: "x", folder });
				expect(r.status).toBe(403);
				answers.push(await r.json());
			}
			expect(answers[0]).toEqual(answers[1]);
			expect((answers[0] as { error: { code: string } }).error.code).toBe(
				"folder_not_granted",
			);
			expect(existsSync(missing)).toBe(false);
			expect(readdirSync(outside)).toEqual([]);
			// the port cannot mint a grant
			const mint = await port("/api/export/folder-grants", { folder: outside });
			expect(mint.status).toBe(403);
			expect(
				((await mint.json()) as { error: { code: string } }).error.code,
			).toBe("socket_only");
			// the socket grants (the desktop app runs this after its folder picker); the port's export uses it once
			const granted = await cli(daemon.dataDir, [
				"export-folder-grant",
				outside,
				"--json",
			]);
			expect(granted.code).toBe(0);
			const token = granted.json.token as string;
			const first = await job({ name: "granted", folder_grant: token });
			expect(first.status).toBe(200);
			const started = ((await first.json()) as { job: { id: string } }).job.id;
			const done = await cli(daemon.dataDir, [
				"job-status",
				started,
				"--wait",
				"--json",
			]);
			expect(done.json.job.error).toBeNull();
			expect(done.json.job.result.path).toBe(
				join(realpathSync(outside), "granted.m4a"),
			);
			expect(readdirSync(outside)).toEqual(["granted.m4a"]);
			for (const reused of [token, "0".repeat(64), "forged"]) {
				const r = await job({ name: "again", folder_grant: reused });
				expect(r.status).toBe(403);
				expect(
					((await r.json()) as { error: { code: string } }).error.code,
				).toBe("folder_not_granted");
			}
			expect(readdirSync(outside)).toEqual(["granted.m4a"]);
			cleanup(outside);
		},
		300_000,
	);
});
