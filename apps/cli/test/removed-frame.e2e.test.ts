// A project whose document records a frame that no longer exists (`"frame": "canvas-dark"`, removed in #2178) through
// the real daemon and CLI. Nothing migrates the file: it opens, shows and style-checks like a document without a
// frame, `subtitles.build` is refused for the missing frame with a message that names it (and works for fullscreen,
// which has the same tracks), the document on disk keeps its frame id, and the mp4 export finishes. The export part
// needs the Electron binary like export.e2e.test.ts (it warns and skips without it, unless FISHCUT_E2E_REQUIRE=1).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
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
	console.warn(`removed-frame export skipped: ${(e as Error).message}`);
}

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-removed-frame.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

/** The document of a canvas-dark project as it sits on disk: fullscreen's tracks (canvas-dark shared them) and the
 *  frame id of the frame that is gone. `style` is what the project was made with, or absent. */
function writeOldProject(folder: string, style: string | undefined): void {
	mkdirSync(folder, { recursive: true });
	const made = runner.apply(
		createDocument({ name: "old explainer" }),
		[
			{ type: "frame.apply", params: { frame: "fullscreen" } },
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "설명 쇼츠는 한 장면에 메시지 하나를 담습니다" },
					],
				},
			},
			// its subtitles were built on canvas-dark
			{
				type: "subtitles.build",
				params: { frame: "fullscreen", style: "explainer" },
			},
		],
		{ actor: "ai" },
	);
	if (!made.ok) throw new Error(JSON.stringify(made.errors));
	const doc: VideoDocument = {
		...made.doc,
		// their text assets name the preset that is gone too
		assets: made.doc.assets.map((m) =>
			m.props.style_preset === "fullscreen.subtitle"
				? { ...m, props: { ...m.props, style_preset: "canvas-dark.subtitle" } }
				: m,
		),
		frame: "canvas-dark",
		...(style ? { style } : {}),
	};
	writeFileSync(join(folder, "document.json"), serializeDocument(doc));
}

const readDoc = (folder: string): VideoDocument =>
	JSON.parse(readFileSync(join(folder, "document.json"), "utf8"));

describe("a project whose frame was removed (canvas-dark, #2178)", () => {
	test("it opens as it is: no frame in the answer, the frame id stays on disk, subtitles.build is refused by name", async () => {
		const folder = join(root, "old-with-style");
		writeOldProject(folder, "explainer");
		const before = readFileSync(join(folder, "document.json"), "utf8");
		const shown = await cli(daemon.dataDir, [
			"--project",
			folder,
			"show",
			"--json",
		]);
		expect(shown.code).toBe(0);
		expect(shown.json.project.revision).toBe(0);
		// the same answer a document without a frame gets
		expect(shown.json.project.frame ?? null).toBeNull();
		expect(readFileSync(join(folder, "document.json"), "utf8")).toBe(before);

		const refused = await cli(daemon.dataDir, [
			"--project",
			folder,
			"apply",
			JSON.stringify({
				type: "subtitles.build",
				params: { frame: "canvas-dark", style: "explainer" },
			}),
			"--json",
		]);
		expect(refused.code).not.toBe(0);
		expect(refused.json.error.details[0]).toMatchObject({
			code: "not_found",
			message: 'frame "canvas-dark" does not exist',
		});
		expect(readFileSync(join(folder, "document.json"), "utf8")).toBe(before);

		// fullscreen has the same tracks: the project's subtitles build on it, and the recorded frame id stays
		const built = await cli(daemon.dataDir, [
			"--project",
			folder,
			"apply",
			JSON.stringify({
				type: "subtitles.build",
				params: { frame: "fullscreen", style: "explainer" },
			}),
			"--json",
		]);
		expect(built.code).toBe(0);
		expect(readDoc(folder).frame).toBe("canvas-dark");
	}, 60_000);

	test("style check keeps the project's own style and, with none recorded, says the frame is gone instead of listing styles that fit", async () => {
		const withStyle = join(root, "old-checked");
		writeOldProject(withStyle, "explainer");
		const named = await cli(daemon.dataDir, [
			"--project",
			withStyle,
			"style",
			"check",
			"--json",
		]);
		// the report itself fails (the document is empty), the check ran: with the style's own frame
		expect(named.json.ok).toBe(true);
		expect(named.json.report).toMatchObject({
			style: "explainer",
			frame: "canvas",
		});

		const bare = join(root, "old-bare");
		writeOldProject(bare, undefined);
		const asked = await cli(daemon.dataDir, [
			"--project",
			bare,
			"style",
			"check",
			"--json",
		]);
		expect(asked.json.error.code).toBe("style_not_found");
		expect(asked.json.error.message).toContain(
			'frame "canvas-dark" no longer exists',
		);
		const given = await cli(daemon.dataDir, [
			"--project",
			bare,
			"style",
			"check",
			"--style",
			"explainer",
			"--json",
		]);
		expect(given.json.report.style).toBe("explainer");
	}, 60_000);

	test.skipIf(!electron)(
		"export finishes an mp4 of the right size and leaves the document's frame id alone",
		async () => {
			const folder = join(root, "old-export");
			writeOldProject(folder, "explainer");
			mkdirSync(join(folder, "media"), { recursive: true });
			const made = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=540x960:rate=30",
				"-t",
				"1",
				"-c:v",
				"libx264",
				"-pix_fmt",
				"yuv420p",
				join(folder, "media", "clip.mp4"),
			]);
			expect(made.exitCode).toBe(0);
			const run = async (args: string[]) => {
				const r = await cli(daemon.dataDir, [
					"--project",
					folder,
					...args,
					"--json",
				]);
				if (r.code !== 0) throw new Error(`${args[0]}: ${r.stdout}${r.stderr}`);
				return r.json;
			};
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
				JSON.stringify({
					placeholder_id: "asset_clip",
					path: "media/clip.mp4",
				}),
			]);
			const shown = await run(["show", "--doc"]);
			const asset = (shown.doc.assets as { id: string; kind: string }[]).find(
				(a) => a.kind === "video",
			)?.id;
			await run([
				"apply",
				JSON.stringify({
					type: "segment.add",
					params: {
						track_id: "trk_screen",
						id: "seg_clip",
						asset_id: asset,
						at_us: 0,
						duration_us: 1_000_000,
						source: { in_us: 0, out_us: 1_000_000 },
					},
				}),
			]);
			const exported = await run(["export", "--skip-stage-check", "--wait"]);
			expect(exported.job.status).toBe("done");
			const file = join(folder, exported.job.result.path as string);
			const probe = JSON.parse(
				Bun.spawnSync([
					FFPROBE,
					"-v",
					"error",
					"-print_format",
					"json",
					"-show_streams",
					file,
				]).stdout.toString(),
			) as {
				streams: { codec_type: string; width?: number; height?: number }[];
			};
			const video = probe.streams.find((s) => s.codec_type === "video");
			expect([video?.width, video?.height]).toEqual([1080, 1920]);
			expect(readDoc(folder).frame).toBe("canvas-dark");
		},
		180_000,
	);
});
