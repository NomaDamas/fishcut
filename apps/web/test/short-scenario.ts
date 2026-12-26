// AC-7: one letterbox + dev-demo short made from nothing with only the screen (mouse and keyboard in a real
// browser against the daemon-served app). The same path a person takes: new project from the letterbox frame,
// script, title + card, screen pictures per line (file picker), narration (synthesize + align words), subtitles,
// background music (file picker), style check, preview play, export. Each step checks the daemon's document
// and leaves a screenshot. The only files given to the page are the ones a person would pick (pictures, music).
//   tts "fake": the daemon must load packages/core/providers/test/fake-speech.ts; the step picks the fake models
//   from the narration settings' lists. tts "real": the defaults (Qwen3-TTS + whisper through mlx-audio).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	narrationOutcome,
	openStep,
	REPO_ROOT,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

/** The script a person types (the same text the CLI recipe uses, scripts/proof/fixtures/dev-demo/build.sh). */
export const SHORT_SCRIPT = [
	"터미널 한 줄로 쇼츠 만들기",
	"영상 편집기를 한 번도 열지 않고 터미널 명령 몇 개만으로 세로 쇼츠 한 편을 처음부터 끝까지 다 만들 수 있다는 얘기임",
	"대본을 넣으면 내 컴퓨터에 깔린 음성 모델이 나레이션을 읽고, 단어마다 시각을 재서 자막이 그 말에 딱 맞춰서 자동으로 붙음",
	"위에 고정되는 제목 두 줄이랑 흰 제목 카드, 배경 음악까지 같은 명령으로 깔리고 내보내기 한 번이면 세로 영상 파일이 바로 나옴",
	"대신 처음 한 번은 음성 모델을 내려받아야 해서 시간이 좀 걸리고, 지금은 맥에서 돌리는 걸 기준으로 맞춰져 있다는 점은 알아 두셈",
	"그리고 편집기 화면에서 고친 것도 같은 기록에 남으니까, 사람이랑 인공지능이 번갈아 손봐도 실행 취소 한 번으로 깔끔하게 되돌릴 수 있음",
];

export interface ShortScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
	tts: "fake" | "real";
	/** Narration time limit, ms (real TTS loads models). */
	narrationMs?: number;
	/** Copy the exported mp4 here when it is done. */
	copyMp4To?: string;
}

export interface ShortResult {
	report: ScenarioReport;
	mp4: string | null;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

/** What a person has in their Downloads: five screen pictures and a music file. */
function personFiles(dir: string): { screens: string[]; music: string } {
	mkdirSync(dir, { recursive: true });
	const make = Bun.spawnSync(
		[
			"bun",
			join(REPO_ROOT, "scripts/proof/fixtures/dev-demo/make-screens.ts"),
			dir,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	if (make.exitCode !== 0) throw new Error(`make-screens: ${make.stderr}`);
	const screens = [2, 3, 4, 5, 6].map((n) => join(dir, `s${n}.png`));
	for (const s of screens) if (!existsSync(s)) throw new Error(`no ${s}`);
	const music = ffmpeg(join(dir, "music.wav"), [
		"-f",
		"lavfi",
		"-i",
		"aevalsrc=0.05*sin(2*PI*220*t)+0.04*sin(2*PI*277.18*t)+0.04*sin(2*PI*329.63*t):s=48000:d=90:c=stereo",
		"-af",
		"tremolo=f=0.5:d=0.4",
	]);
	return { screens, music };
}

/** Seeks with the ruler to `us` and waits until the canvas shows that frame (so the screenshot shows it). */
async function showAt(ctx: StepContext, us: number): Promise<void> {
	const pps = Number(
		await ctx.page.getByTestId("timeline").getAttribute("data-px-per-second"),
	);
	await ctx.page
		.getByTestId("timeline-ruler")
		.click({ position: { x: Math.max(1, (us / 1e6) * pps), y: 8 } });
	const head = ctx.page.getByTestId("playhead");
	const canvas = ctx.page.getByTestId("preview-canvas");
	await until(async () => {
		const t = Number(await head.getAttribute("data-time-us"));
		const drawn = Number(await canvas.getAttribute("data-time-us"));
		return Math.abs(drawn - t) < 40_000;
	}, "the preview to draw the playhead frame");
}

const segs = (doc: VideoDocument, track: string) =>
	doc.tracks.find((t) => t.id === track)?.segments ?? [];

export async function runShortScenario(
	o: ShortScenarioOptions,
): Promise<ShortResult> {
	/** The folder the daemon picked for the new project (#1017). */
	let projectDir = "";
	const files = personFiles(join(o.workDir, "downloads"));
	let id = "";
	let mp4: string | null = null;
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);

	const report = await runScenario({
		name: "ui-only-short",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "new-project",
				async run(ctx) {
					// #1017, #774: the frame's template card; no folder is typed, the daemon picks one
					const made = await createProject(ctx, "letterbox");
					id = made.id;
					projectDir = made.path;
					const s = await wait(
						ctx,
						(x) => x.doc.tracks.some((t) => t.id === "trk_screen"),
						"the letterbox tracks",
					);
					await ctx.page.getByTestId("short-steps").waitFor();
					assert.equal(
						await ctx.page
							.getByTestId("short-steps")
							.getAttribute("data-frame"),
						"letterbox",
					);
					assert.equal(s.project.undo.at(-1)?.label, "레터박스 화면 틀로 시작");
					return `new project ${projectDir} from the letterbox frame: ${s.doc.tracks.length} tracks, the 만들기 steps show`;
				},
			},
			{
				id: "script",
				async run(ctx) {
					const area = ctx.page.getByTestId("script-text");
					await area.click();
					await area.fill(SHORT_SCRIPT.join("\n"));
					await ctx.page.getByTestId("script-save").click();
					const s = await wait(
						ctx,
						(x) => x.doc.script.lines.length === SHORT_SCRIPT.length,
						"the script",
					);
					assert.equal(s.doc.script.lines[0]?.text, SHORT_SCRIPT[0]);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `${s.doc.script.lines.length} script lines, ${s.doc.script.lines.reduce((n, l) => n + l.words.length, 0)} words`;
				},
			},
			{
				id: "title",
				async run(ctx) {
					// the two title lines start as the first script line split in two; the person keeps them
					assert.equal(
						await ctx.page.getByTestId("title-1").inputValue(),
						"터미널 한 줄로",
					);
					assert.equal(
						await ctx.page.getByTestId("title-2").inputValue(),
						"쇼츠 만들기",
					);
					await ctx.page.getByTestId("title-save").click();
					const s = await wait(
						ctx,
						(x) =>
							segs(x.doc, "trk_title_1").length > 0 &&
							segs(x.doc, "trk_card").length > 0,
						"the title and the card",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// show the card on the preview
					await ctx.page
						.getByTestId("timeline-ruler")
						.click({ position: { x: 100, y: 8 } });
					return `title 2 lines + card (${segs(s.doc, "trk_card")[0]?.duration_us} µs, estimated times)`;
				},
			},
			{
				id: "screens",
				async run(ctx) {
					const lines = (await snapshot(ctx.daemon, id)).doc.script.lines.slice(
						1,
					);
					for (const [i, line] of lines.entries()) {
						// the line list shows each script line in full; the person clicks the line
						await ctx.page
							.locator(`[data-testid=screen-line] [data-line="${line.id}"]`)
							.click();
						await ctx.page
							.getByTestId("screen-input")
							.setInputFiles(files.screens[i] ?? "");
						await wait(
							ctx,
							(x) => segs(x.doc, "trk_screen").length === i + 1,
							`screen ${i + 1}`,
							20_000,
						);
						await settledScreen(ctx.page, ctx.daemon, id);
					}
					const s = await snapshot(ctx.daemon, id);
					const screens = segs(s.doc, "trk_screen");
					assert.deepEqual(
						screens.map((x) => x.anchors?.start?.word_id.split(".w")[0]),
						lines.map((l) => l.id),
						"one picture per line, bound to its first word",
					);
					for (const x of screens) assert.equal(x.kind, "image");
					await showAt(ctx, (screens[1]?.at_us ?? 0) + 200_000); // a picture in the screen region
					return `${screens.length} pictures on the screen track, each bound to its line (${screens.map((x) => `${x.at_us / 1e6}s`).join(", ")})`;
				},
			},
			{
				id: "narration",
				async run(ctx) {
					// the screen step is the current one: the narration step opens from its head (#1736)
					await openStep(ctx.page, "narration");
					// the settings are lists from the daemon's model catalog (GET /api/models)
					await ctx.page
						.locator("[data-testid=voice-settings] > summary")
						.click();
					const model = ctx.page.getByTestId("tts-model");
					await until(
						async () => (await model.locator("option").count()) > 1,
						"the model list",
					);
					if (o.tts === "fake") {
						await model.selectOption("fake-tts-model");
						// the fake model has no default voice: its first voice is picked
						assert.equal(
							await ctx.page.getByTestId("tts-voice").inputValue(),
							"x",
						);
						await ctx.page
							.getByTestId("align-model")
							.selectOption("fake-align-model");
					} else {
						// the default model; the voice list is named, so it shows the model's default voice
						// (M1 for ko) while the stored choice stays empty and the job gets no voice override
						assert.equal(await model.inputValue(), "");
						assert.equal(
							await ctx.page.getByTestId("tts-voice").inputValue(),
							"M1",
						);
					}
					const started = Date.now();
					await ctx.page.getByTestId("narration-run").click();
					const outcome = await narrationOutcome(
						ctx.page,
						o.narrationMs ?? 120_000,
					);
					assert.equal(outcome.state, "aligned", outcome.text);
					const s = await settledScreen(ctx.page, ctx.daemon, id);
					const narration = segs(s.doc, "trk_narration")[0];
					const m = s.doc.assets.find((x) => x.id === narration?.asset_id);
					assert.equal(m?.kind, "audio");
					assert.equal(narration?.timing, "measured");
					const title = segs(s.doc, "trk_title_1")[0];
					assert.equal(
						title?.timing,
						"measured",
						"the title follows the measured words",
					);
					await showAt(
						ctx,
						(segs(s.doc, "trk_screen")[2]?.at_us ?? 0) + 200_000,
					);
					return `narration ${(narration?.duration_us ?? 0) / 1e6}s (${o.tts}) in ${Math.round((Date.now() - started) / 1000)}s; words measured, title/card/screens moved to them`;
				},
			},
			{
				id: "subtitles",
				async run(ctx) {
					await ctx.page.getByTestId("subtitles-build").click();
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_subtitle").length > 0,
						"subtitles",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const n = segs(s.doc, "trk_subtitle").length;
					const first =
						segs(s.doc, "trk_subtitle")[1] ?? segs(s.doc, "trk_subtitle")[0];
					await showAt(ctx, (first?.at_us ?? 0) + 100_000); // a subtitle over a screen picture
					return `${n} subtitle chunks from the measured words`;
				},
			},
			{
				id: "bgm",
				async run(ctx) {
					await ctx.page.getByTestId("bgm-input").setInputFiles(files.music);
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_bgm").length === 1,
						"the music",
						20_000,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const bgm = segs(s.doc, "trk_bgm")[0];
					const end = Math.max(
						...s.doc.tracks.flatMap((t) =>
							t.segments.map((x) => x.at_us + x.duration_us),
						),
					);
					assert.equal(bgm?.at_us, 0);
					assert.equal(
						(bgm?.at_us ?? 0) + (bgm?.duration_us ?? 0),
						end,
						"the music runs to the end",
					);
					assert.equal(
						Number(bgm?.props.fade_out_us ?? 0),
						0,
						"no fade-out at the end of the music (#2476)",
					);
					return `music under the whole short (0..${end / 1e6}s), volume ${bgm?.props.volume}, fade out ${bgm?.props.fade_out_us} µs`;
				},
			},
			{
				id: "style-check",
				async run(ctx) {
					await ctx.page.getByTestId("style-check").click();
					// the result list opens when the check row is pressed (#1736)
					await ctx.page.getByTestId("style-toggle").click();
					const list = ctx.page.getByTestId("style-report");
					await list.waitFor();
					const failed = await list.locator('li[data-ok="0"]').allInnerTexts();
					assert.equal(
						await list.getAttribute("data-ok"),
						"1",
						`style check: ${failed.join(" | ")}`,
					);
					const n = await list.locator("li[data-check]").count();
					return `dev-demo style check passes on screen (${n} checks${failed.length ? `, warnings: ${failed.join("; ")}` : ""})`;
				},
			},
			{
				id: "preview-play",
				async run(ctx) {
					await ctx.page
						.getByTestId("timeline-ruler")
						.click({ position: { x: 2, y: 8 } });
					const canvas = ctx.page.getByTestId("preview-canvas");
					const before = Number((await canvas.getAttribute("data-drawn")) ?? 0);
					const toggle = ctx.page.getByTestId("play-toggle");
					await toggle.click();
					await Bun.sleep(1500);
					await toggle.click();
					const drawn =
						Number((await canvas.getAttribute("data-drawn")) ?? 0) - before;
					const sound = Number(
						(await canvas.getAttribute("data-audio-peak")) ?? 0,
					);
					assert.ok(drawn >= 20, `only ${drawn} frames drawn in 1.5s`);
					assert.ok(sound > 0, "the preview mix is silent");
					return `played 1.5s: ${drawn} frames drawn, sound peak ${sound}`;
				},
			},
			{
				id: "export",
				async run(ctx) {
					await ctx.page.getByTestId("export").click();
					await ctx.page.getByTestId("export-start").click();
					const band = ctx.page.getByTestId("export-status");
					await band.waitFor();
					const status = await until(
						async () => {
							const v = await band.getAttribute("data-status");
							return v === "done" || v === "failed" ? v : undefined;
						},
						"the export",
						600_000,
					);
					assert.equal(status, "done", await band.innerText());
					const file = (await band.getAttribute("data-file")) ?? "";
					assert.ok(existsSync(file), `${file} exists`);
					const probe = Bun.spawnSync([
						FFPROBE,
						"-v",
						"error",
						"-show_entries",
						"stream=codec_type,width,height:format=duration",
						"-of",
						"json",
						file,
					]);
					const info = JSON.parse(probe.stdout.toString()) as {
						streams: { codec_type: string; width?: number; height?: number }[];
						format: { duration: string };
					};
					const video = info.streams.find((x) => x.codec_type === "video");
					assert.equal(`${video?.width}x${video?.height}`, "1080x1920");
					assert.ok(
						info.streams.some((x) => x.codec_type === "audio"),
						"the mp4 has sound",
					);
					mp4 = file;
					if (o.copyMp4To) copyFileSync(file, o.copyMp4To);
					return `export button -> ${file}: 1080x1920 + audio, ${Number(info.format.duration).toFixed(2)}s`;
				},
			},
		],
	});
	return { report, mp4 };
}
