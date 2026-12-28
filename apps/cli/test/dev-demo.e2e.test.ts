// The letterbox + dev-demo short built with the CLI only (scripts/proof/fixtures/dev-demo/build.sh) against a
// real daemon with the fake speech providers: create --frame, script, title + card, screens, planned timing,
// synthesize, align, subtitles, BGM, then `style check` passes. Also the routes the CLI uses (templates,
// style-check) and undo of the subtitle step. The real-TTS run and the export are Proof AC-3.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePcm } from "@fishcut/core/ffmpeg/audio";
import { integratedLoudness } from "@fishcut/core/planner";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-speech.ts");
const BUILD = join(REPO, "scripts/proof/fixtures/dev-demo/build.sh");
let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-devdemo.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

describe("dev-demo short with the CLI only", () => {
	test("templates lists letterbox and dev-demo", async () => {
		const r = await cli(daemon.dataDir, ["templates", "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.frames.map((f: { id: string }) => f.id)).toContain(
			"letterbox",
		);
		expect(
			r.json.styles.find((s: { id: string }) => s.id === "dev-demo"),
		).toMatchObject({ id: "dev-demo", frame: "letterbox" });
	});

	test("templates list: frames and script styles in glossary terms, each style with its frames; a bad argument is a usage error", async () => {
		const r = await cli(daemon.dataDir, ["templates", "list", "--json"]);
		expect(r.code).toBe(0);
		expect(Object.keys(r.json).sort()).toEqual(["frames", "ok", "styles"]);
		expect(r.json.frames.map((f: { id: string }) => f.id)).toContain(
			"letterbox",
		);
		expect(
			r.json.styles.find((s: { id: string }) => s.id === "dev-demo"),
		).toMatchObject({ id: "dev-demo", frames: ["letterbox"] });
		expect(
			r.json.styles.find((s: { id: string }) => s.id === "explainer"),
		).toMatchObject({ frames: ["canvas", "fullscreen"] });
		const human = await cli(daemon.dataDir, ["templates", "list"]);
		expect(human.stdout).toContain("style dev-demo");
		const bad = await cli(daemon.dataDir, ["templates", "nope", "--json"]);
		expect(bad.code).toBe(1);
		expect(bad.json.error.code).toBe("usage");
	});

	async function build(project: string, on: RunningDaemon = daemon) {
		const proc = Bun.spawn(["bash", BUILD, project], {
			cwd: REPO,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				DEV_DEMO_TTS: "fake",
				FISHCUT_DATA_DIR: on.dataDir,
				FISHCUT_SOCKET: on.socket,
			},
		});
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code !== 0) console.error(err.slice(-3000), out);
		return { out, code };
	}

	test("build.sh (fake TTS) passes style check; undo takes the subtitles out as one entry", async () => {
		const project = join(root, "short");
		const { out, code } = await build(project);
		expect(code).toBe(0);
		expect(out).toContain("style dev-demo (frame letterbox)");
		expect(out).toContain(": PASS");

		const check = await cli(daemon.dataDir, [
			"--project",
			project,
			"style",
			"check",
			"--style",
			"dev-demo",
			"--json",
		]);
		expect(check.code).toBe(0);
		const by = Object.fromEntries(
			check.json.report.checks.map((c: { id: string; ok: boolean }) => [
				c.id,
				c.ok,
			]),
		);
		expect(by).toMatchObject({
			duration: true,
			title_first: true,
			first_change: true,
			screen_state: true,
			subtitle_words: true,
			card_no_subtitle: true,
			narration: true,
			bgm: true,
			timing_measured: true,
		});

		// the document was only written by the daemon: card and chime are bound to words (#830)
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const segs = doc.tracks.flatMap((t: { segments: unknown[] }) => t.segments);
		const find = (id: string) => segs.find((s: { id: string }) => s.id === id);
		expect(find("seg_card_panel").anchors.end.offset_us).toBe(0);
		// the opening is the last 0.4 s, from the next line's first word to the card end
		expect(find("seg_card_panel_open").anchors.end.offset_us).toBe(400_000);
		if (find("seg_card_sfx"))
			expect(find("seg_card_sfx").anchors.start).toMatchObject({
				word_id: "l1.w1",
				offset_us: 600_000,
			});

		// undo twice: BGM fit, then the subtitles as one entry
		await cli(daemon.dataDir, ["--project", project, "undo"]);
		const undone = await cli(daemon.dataDir, [
			"--project",
			project,
			"undo",
			"--json",
		]);
		expect(undone.json.undone[0].label).toBe("자막");
		const after = await cli(daemon.dataDir, [
			"--project",
			project,
			"style",
			"check",
			"--style",
			"dev-demo",
			"--json",
		]);
		expect(after.code).toBe(1);
		expect(
			after.json.report.checks.find(
				(c: { id: string }) => c.id === "subtitle_words",
			).ok,
		).toBe(false);
	}, 120_000);

	test("a quiet voice (about -21 LUFS) is brought to the profile's target: the export lands within 1 LU, a voice change and a hand-set target behave (#1391)", async () => {
		const quietRoot = tempDir("fc-quiet.");
		const quiet = await startDaemon(quietRoot, {
			FISHCUT_PROVIDER_MODULES: FAKE,
			FAKE_TTS_AMPLITUDE: "0.15",
		});
		try {
			const project = join(quietRoot, "loud");
			expect((await build(project, quiet)).code).toBe(0);
			const at = (args: string[]) =>
				cli(quiet.dataDir, ["--project", project, ...args]);
			const doc = () =>
				JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
			const voice = () =>
				doc()
					.tracks.flatMap((t: { segments: unknown[] }) => t.segments)
					// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
					.find((s: any) => typeof s.props.loudness_source_lufs === "number");
			const profile = JSON.parse(
				readFileSync(
					join(REPO, "packages/core/templates/audio-mix.json"),
					"utf8",
				),
			).profiles.spoken.target_lufs as number;

			// the file itself is quiet; the segment carries the profile target next to that measurement
			const first = voice();
			expect(first.props.loudness_target_lufs).toBe(profile);
			expect(first.props.loudness_source_lufs).toBeLessThan(-19.5);
			expect(first.props.loudness_source_lufs).toBeGreaterThan(-23);

			const exported = async () => {
				const r = await at([
					"export",
					"--skip-stage-check",
					"--no-video",
					"--audio",
					"wav",
					"--wait",
					"--json",
				]);
				expect(r.json.job?.error ?? null).toBe(null);
				return r.json.job.result as {
					file: string;
					integrated_loudness_lufs: number;
					loudness_target_lufs: number;
					loudness_delta_lu: number;
					loudness_warning?: string;
				};
			};
			const done = await exported();
			expect(done.loudness_target_lufs).toBe(profile);
			expect(Math.abs(done.loudness_delta_lu)).toBeLessThanOrEqual(1);
			expect(done.loudness_warning).toBeUndefined();
			// the same file read by the planner's own meter, not by ffmpeg
			const pcm = await decodePcm(done.file);
			const own = integratedLoudness(pcm.channels, pcm.sample_rate) as number;
			expect(Math.abs(own - profile)).toBeLessThanOrEqual(1);

			// a voice change makes the target again (the stale measurement of the old file is replaced)
			const stale = await at([
				"apply",
				JSON.stringify({
					type: "segment.set_audio",
					params: {
						segment_id: first.id,
						props: { loudness_source_lufs: -50 },
					},
				}),
			]);
			expect(stale.code).toBe(0);
			const changed = await at([
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify({
					segment_id: first.id,
					model: "fake-tts-model",
					voice: "y",
				}),
				"--wait",
				"--json",
			]);
			expect(changed.json.job?.error ?? null).toBe(null);
			expect(voice().props.loudness_target_lufs).toBe(profile);
			expect(voice().props.loudness_source_lufs).toBeGreaterThan(-23);

			// a target set by hand stays through a voice change, and the export then warns about the gap to the profile
			const own20 = await at([
				"apply",
				JSON.stringify({
					type: "segment.set_audio",
					params: {
						segment_id: first.id,
						props: { loudness_target_lufs: -26 },
					},
				}),
			]);
			expect(own20.code).toBe(0);
			const again = await at([
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify({
					segment_id: first.id,
					model: "fake-tts-model",
					voice: "x",
				}),
				"--wait",
				"--json",
			]);
			expect(again.json.job?.error ?? null).toBe(null);
			expect(voice().props.loudness_target_lufs).toBe(-26);
			const off = await exported();
			expect(off.loudness_delta_lu).toBeLessThan(-5);
			expect(off.loudness_warning).toContain("below");
		} finally {
			await quiet.stop();
			cleanup(quietRoot);
		}
	}, 300_000);

	test("style check with an unknown style, or none of several, is a clear error", async () => {
		const project = join(root, "short");
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"style",
			"check",
			"--style",
			"nope",
			"--json",
		]);
		expect(r.code).toBe(1);
		expect(r.json.error.code).toBe("style_not_found");
		// several script styles (#1040): no default to fall back on (a document made without --style records none)
		const unstyled = join(root, "unstyled");
		await cli(daemon.dataDir, ["create", unstyled, "--frame", "letterbox"]);
		const none = await cli(daemon.dataDir, [
			"--project",
			unstyled,
			"style",
			"check",
			"--json",
		]);
		expect(none.code).toBe(1);
		expect(none.json.error.code).toBe("style_not_found");
		expect(none.json.error.message).toContain("no style given");
	});
});
