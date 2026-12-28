// The 만들기 polish (#1000) as a person meets it, in one browser run against a daemon with the fake speech providers
// and a fixture audio library (FISHCUT_LIBRARY_AUDIO_DIR). Each step checks the daemon's document and leaves a
// screenshot:
//   home          a plain browser has no folder picker, the typed path works
//   card-sfx      the frame's library sound is not here: the step offers 기본 효과음 from the internet (#2812,
//                 default-sounds-scenario.ts presses it); a picked file is bound to the title
//   card-library  the library file appears (reload): "기본 효과음" replaces the picked one, same anchor
//   screen-lines  the line list shows every line in full (no 24-character cut)
//   voice         model and voice are lists from the catalog; narration with the picked fake models
//   music         the music is picked and ends with the short
//   stale         the script changes after narration: notice, one-click re-narration, provenance has the new text
//   music-fit     the longer narration leaves the music short: one click (one history entry) fits it again
//   line-added    (#1010, #1012) a line added after title and subtitles: the title already runs to the new end (no
//                 notice); the subtitle step says so and one click follows the script
//   folded        finished steps fold to one line; the style check stays in view at the panel's foot, its rows
//                 named by the style's checklist with the measured value
//   export-copy   the export band offers "경로 복사" (the clipboard holds the path), no Finder button in a browser;
//                 the exported first frame shows the title (#1012)
//   timeline-poster (#1012, #1094, #1144) one row per track, the main track in view (rows taller than the
//                 timeline scroll); the title and card rows are thin; the timeline's top edge drags its height; the project's poster shows its frame and
//                 title
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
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
	pickVoice,
	REPO_ROOT,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { SHORT_SCRIPT } from "./short-scenario.ts";

export interface StepsScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
	/** The folder FISHCUT_LIBRARY_AUDIO_DIR points the daemon at (made here, sound file added mid-run). */
	libraryAudioDir: string;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

/** Share of bright pixels in the exported file's first frame, over the letterbox title band (y 254..514). */
function titleRowsLit(file: string): number {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-i",
		file,
		"-frames:v",
		"1",
		"-vf",
		"crop=1080:260:0:254,format=gray",
		"-f",
		"rawvideo",
		"-",
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg frame 0: ${r.stderr}`);
	const px = r.stdout;
	let lit = 0;
	for (const v of px) if (v > 128) lit++;
	return px.length > 0 ? lit / px.length : 0;
}

const tone = (out: string, hz: number, seconds: number) =>
	ffmpeg(out, [
		"-f",
		"lavfi",
		"-i",
		`sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`,
		"-ac",
		"2",
	]);

/** A fixture library: the index names sfx_026 as the frame does; the file is written later. */
export function fixtureLibrary(dir: string): { sfxFile: string } {
	mkdirSync(join(dir, "sfx"), { recursive: true });
	writeFileSync(
		join(dir, "index.jsonl"),
		`${JSON.stringify({ id: "sfx_026", kind: "sfx", name: "띠딩2", path: "audio/sfx/026_띠딩2.wav" })}\n`,
	);
	const sfxFile = join(dir, "sfx/026_띠딩2.wav");
	rmSync(sfxFile, { force: true });
	return { sfxFile };
}

const segs = (doc: VideoDocument, track: string) =>
	doc.tracks.find((t) => t.id === track)?.segments ?? [];

/** What the music should run to: everything but the music and the whole-video title lines (#1012). */
const contentEnd = (doc: VideoDocument) =>
	Math.max(
		0,
		...doc.tracks
			.filter((t) => t.id !== "trk_bgm" && !t.id.startsWith("trk_title"))
			.flatMap((t) => t.segments.map((s) => s.at_us + s.duration_us)),
	);

/** The end of everything but the whole-video title lines (they follow it, #1012). */
const videoEnd = (doc: VideoDocument) =>
	Math.max(
		0,
		...doc.tracks
			.filter((t) => !t.id.startsWith("trk_title"))
			.flatMap((t) => t.segments.map((s) => s.at_us + s.duration_us)),
	);

export async function runStepsScenario(
	o: StepsScenarioOptions,
): Promise<ScenarioReport> {
	/** The folder the daemon picked for the new project (#1017). */
	let projectDir = "";
	let dashboard: StepContext["page"];
	const downloads = join(o.workDir, "downloads");
	mkdirSync(downloads, { recursive: true });
	const { sfxFile } = fixtureLibrary(o.libraryAudioDir);
	const picked = tone(join(downloads, "chime.wav"), 880, 0.8);
	const music = tone(join(downloads, "music.wav"), 220, 90);
	const make = Bun.spawnSync(
		[
			"bun",
			join(REPO_ROOT, "scripts/proof/fixtures/dev-demo/make-screens.ts"),
			downloads,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	if (make.exitCode !== 0) throw new Error(`make-screens: ${make.stderr}`);
	let id = "";
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const step = (ctx: StepContext, name: string) =>
		ctx.page.getByTestId(`step-${name}`);
	const openedStep = (ctx: StepContext, name: string) =>
		openStep(ctx.page, name);
	/** The control is inside the scrolling steps' visible part, with no scrolling done (#1736). */
	const inView = async (ctx: StepContext, testId: string) => {
		const box = await ctx.page.getByTestId(testId).boundingBox();
		const body = await ctx.page.locator(".short-steps-body").boundingBox();
		assert.ok(box && body, testId);
		assert.ok(
			box.y >= body.y && box.y + box.height <= body.y + body.height,
			`${testId} is in view: ${JSON.stringify(box)} in ${JSON.stringify(body)}`,
		);
	};
	const narrate = async (ctx: StepContext, button: string) => {
		await ctx.page.getByTestId(button).click();
		// the finished narration step folds by itself, so its status line goes with it (#1736)
		const outcome = await narrationOutcome(ctx.page, 60_000);
		assert.equal(outcome.state, "aligned", outcome.text);
		return settledScreen(ctx.page, ctx.daemon, id);
	};

	return runScenario({
		name: "steps-polish",
		url: `${await o.daemon.launchUrl()}#/library`,
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "home",
				async run(ctx) {
					dashboard = ctx.page;
					await dashboard.getByTestId("new-project").waitFor();
					// #1017: a new video asks for no folder; opening an existing one is the secondary link, and a
					// browser tab (no native picker) types the path there
					assert.equal(await ctx.page.getByTestId("project-path").count(), 0);
					assert.equal(
						await ctx.page
							.getByTestId("open-existing")
							.getAttribute("data-picker"),
						"path",
					);
					assert.equal(await ctx.page.getByTestId("project-pick").count(), 0);
					return "browser: no folder field in the main flow, 기존 폴더 열기 types a path";
				},
			},
			{
				id: "card-sfx",
				async run(ctx) {
					const made = await createProject(ctx, "letterbox");
					id = made.id;
					projectDir = made.path;
					await ctx.page.getByTestId("short-steps").waitFor();
					// a frame project's tool tabs put 만들기 after 미디어, 오디오, 글자, 자막 and open on it (#1094 R6, #1146)
					assert.deepEqual(
						await ctx.page
							.locator('[data-testid="tool-tabs"] [role="tab"]')
							.evaluateAll((els) =>
								els.map((e) => (e as HTMLElement).dataset.testid ?? ""),
							),
						[
							"rail-media",
							"rail-audio",
							"rail-text",
							"rail-subtitle",
							"rail-shape",
							"rail-make",
							"rail-reference",
							"rail-cuts",
							"rail-publish",
							"rail-review",
						],
					);
					// #1736: only the script step (the one to do now) is open; the others are one line with their state
					const heads = await ctx.page
						.locator('[data-testid="short-steps"] section.step')
						.evaluateAll((els) =>
							els.map((e) => [
								(e as HTMLElement).dataset.testid,
								(e as HTMLElement).dataset.open,
								e.querySelector(".step-summary")?.textContent ?? "",
							]),
						);
					assert.deepEqual(heads, [
						["step-script", "1", ""],
						["step-title", "0", "대본 뒤"],
						["step-screen", "0", "대본 뒤"],
						["step-narration", "0", "대본 뒤"],
						["step-subtitles", "0", "대본 뒤"],
						["step-bgm", "0", "대본 뒤"],
					]);
					await inView(ctx, "script-text");
					await ctx.page
						.getByTestId("script-text")
						.fill(SHORT_SCRIPT.join("\n"));
					await ctx.page.getByTestId("script-save").click();
					await wait(
						ctx,
						(x) => x.doc.script.lines.length === SHORT_SCRIPT.length,
						"the script",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the script is saved: the title step opens by itself, the script folds to its line count
					assert.equal(await step(ctx, "title").getAttribute("data-open"), "1");
					assert.equal(
						await step(ctx, "script").getAttribute("data-open"),
						"0",
					);
					assert.equal(
						await ctx.page.getByTestId("step-script-summary").innerText(),
						`${SHORT_SCRIPT.length}줄`,
					);
					assert.equal(
						await ctx.page.getByTestId("step-narration-summary").innerText(),
						"아직 없음",
					);
					await inView(ctx, "title-1");
					await ctx.page.getByTestId("title-save").click();
					await wait(
						ctx,
						(x) => segs(x.doc, "trk_title_1").length > 0,
						"the title",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the finished title step folded and the screen step is the current one: the card sound is one head away (its body stays mounted)
					assert.equal(await step(ctx, "title").getAttribute("data-open"), "0");
					assert.equal(
						await step(ctx, "screen").getAttribute("data-open"),
						"1",
					);
					await openedStep(ctx, "title");
					const card = ctx.page.getByTestId("card-sfx");
					await until(
						async () => (await card.getAttribute("data-library")) === "missing",
						"the missing library sound",
					);
					assert.ok(
						await ctx.page.getByTestId("card-sfx-library").isEnabled(),
						"the default sound can be fetched without the file",
					);
					assert.match(
						await ctx.page.getByTestId("card-sfx-hint").innerText(),
						/처음 한 번 인터넷에서 받습니다/,
					);
					const before = (await snapshot(ctx.daemon, id)).project.undo.length;
					await ctx.page.getByTestId("card-sfx-input").setInputFiles(picked);
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_sfx").length === 1,
						"the card sound",
						20_000,
					);
					const sfx = segs(s.doc, "trk_sfx")[0];
					const first = s.doc.script.lines[0]?.words[0];
					assert.equal(sfx?.anchors?.start?.word_id, first?.id);
					assert.equal(sfx?.anchors?.start?.offset_us, 600_000);
					assert.equal(sfx?.at_us, (first?.start_us ?? 0) + 600_000);
					assert.equal(s.project.undo.length, before + 1, "one history entry");
					assert.equal(s.project.undo.at(-1)?.label, "카드 효과음");
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await card.getAttribute("data-state"), "other");
					return `library sound not here: the default one is offered; picked chime bound to ${first?.id} + 0.6s (at ${(sfx?.at_us ?? 0) / 1e6}s), one entry`;
				},
			},
			{
				id: "card-library",
				async run(ctx) {
					tone(sfxFile, 1320, 0.5);
					assert.ok(existsSync(sfxFile));
					await ctx.page.reload();
					await ctx.page.getByTestId("short-steps").waitFor();
					await openedStep(ctx, "title");
					const card = ctx.page.getByTestId("card-sfx");
					await until(
						async () =>
							(await card.getAttribute("data-library")) === "available",
						"the library sound",
					);
					const lay = ctx.page.getByTestId("card-sfx-library");
					assert.equal(await lay.innerText(), "기본 효과음으로 바꾸기");
					await lay.click();
					const s = await wait(
						ctx,
						(x) =>
							segs(x.doc, "trk_sfx").length === 1 &&
							(x.doc.assets
								.find((m) => m.id === segs(x.doc, "trk_sfx")[0]?.asset_id)
								?.name?.startsWith("sfx_026") ??
								false),
						"the library card sound",
						20_000,
					);
					const sfx = segs(s.doc, "trk_sfx")[0];
					assert.equal(sfx?.anchors?.start?.offset_us, 600_000);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the default is in: no button to put it in again (QA2 L8)
					await until(
						async () => (await card.getAttribute("data-state")) === "default",
						"the default sound state",
					);
					assert.equal(
						await ctx.page.getByTestId("card-sfx-library").count(),
						0,
					);
					return `sfx_026 from the library replaced the picked chime (${sfx?.id}); its button is gone`;
				},
			},
			{
				id: "screen-lines",
				async run(ctx) {
					// only the current step (the screen step, after the title) is open by itself
					await openedStep(ctx, "screen");
					const s = await snapshot(ctx.daemon, id);
					const list = ctx.page.getByTestId("screen-line");
					for (const line of s.doc.script.lines.slice(1)) {
						const row = list.locator(`[data-line="${line.id}"]`);
						const text = row.locator(".line-text");
						assert.equal(await text.innerText(), line.text);
						assert.ok(line.text.length > 24);
						// wrapped, not clipped
						const clipped = await text.evaluate(
							(el) => el.scrollWidth > el.clientWidth + 1,
						);
						assert.equal(clipped, false, `line ${line.id} is clipped`);
					}
					const shots = join(downloads, "s2.png");
					for (const [i, line] of s.doc.script.lines.slice(1, 3).entries()) {
						await list.locator(`[data-line="${line.id}"]`).click();
						await ctx.page.getByTestId("screen-input").setInputFiles(shots);
						await wait(
							ctx,
							(x) => segs(x.doc, "trk_screen").length === i + 1,
							`screen ${i + 1}`,
							20_000,
						);
						await settledScreen(ctx.page, ctx.daemon, id);
					}
					assert.equal(
						await list.locator('[data-line="l2"]').getAttribute("data-screens"),
						"1",
					);
					// a picture bound to a line is placed on its planned word time, not left at the playhead (#1043)
					const placed = segs(
						(await snapshot(ctx.daemon, id)).doc,
						"trk_screen",
					);
					assert.equal(placed.length, 2);
					assert.ok(placed.every((x) => x.at_us > 0));
					assert.ok((placed[0]?.at_us ?? 0) < (placed[1]?.at_us ?? 0));
					return `${s.doc.script.lines.length - 1} lines shown in full; 2 pictures placed by clicking lines`;
				},
			},
			{
				id: "voice",
				async run(ctx) {
					await openedStep(ctx, "narration");
					await ctx.page
						.locator("[data-testid=voice-settings] > summary")
						.click();
					const model = ctx.page.getByTestId("tts-model");
					await until(
						async () => (await model.locator("option").count()) > 1,
						"the model list",
					);
					const models = await model.locator("option").allInnerTexts();
					assert.ok(models[0]?.startsWith("기본: "), models.join(" | "));
					// the default model's preset voices are offered, its default first (Korean: Supertonic 3 M1, #866)
					const voices = await ctx.page
						.getByTestId("tts-voice")
						.locator("option")
						.allInnerTexts();
					assert.ok(
						voices.some((v) => v.includes("M1")),
						voices.join(" | "),
					);
					assert.ok(voices.some((v) => v.startsWith("F1")));
					await model.selectOption("fake-tts-model");
					const voice = ctx.page.getByTestId("tts-voice");
					assert.deepEqual(
						await voice
							.locator("option")
							.evaluateAll((os) =>
								os.map((x) => (x as HTMLOptionElement).value),
							),
						["", "x", "y"],
					);
					await voice.selectOption("y");
					// 목소리 프리셋 (#1675): this language's shared presets are in the list of 목소리 (not the English one), the
					// settings save as one of mine with one click, and picking a preset sets the model and the voice
					const preset = ctx.page.getByTestId("narration-voice-pick");
					await preset.click();
					const presetNames = await ctx.page
						.getByRole("listbox", { name: "목소리", exact: true })
						.getByRole("option")
						.allInnerTexts();
					await ctx.page.keyboard.press("Escape");
					assert.ok(
						presetNames.some((t) => t.includes("Supertonic 3 M1")),
						presetNames.join(" | "),
					);
					assert.ok(!presetNames.some((t) => t.includes("ryan")));
					await ctx.page.getByTestId("voice-preset-save").click();
					const mine = await until(async () => {
						const v = await preset.getAttribute("data-voice-preset");
						return v?.startsWith("my.") ? v : undefined;
					}, "the saved preset picked");
					const listed = (await ctx.daemon.json("/api/voice-presets")) as {
						mine: { id: string; model: string; voice: string }[];
					};
					assert.deepEqual(
						listed.mine.map((x) => [x.id, x.model, x.voice]),
						[[mine, "fake-tts-model", "y"]],
					);
					await pickVoice(ctx.page, "ko-supertonic-m1");
					await until(
						async () => (await voice.inputValue()) === "M1",
						"the shared preset voice",
					);
					assert.equal(await model.inputValue(), "", "the default model");
					await pickVoice(ctx.page, mine);
					await until(
						async () =>
							(await voice.inputValue()) === "y" &&
							(await model.inputValue()) === "fake-tts-model",
						"the saved preset model and voice",
					);
					// the run reads the preset from the daemon's disk: changed there (as the CLI does), its speed is the run's
					await ctx.daemon.json("/api/voice-presets", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							id: mine,
							label: "fake y, 9.5",
							language: "ko",
							model: "fake-tts-model",
							voice: "y",
							rate: 9.5,
						}),
					});
					await ctx.page
						.getByTestId("align-model")
						.selectOption("fake-align-model");
					const s = await narrate(ctx, "narration-run");
					const narration = segs(s.doc, "trk_narration")[0];
					const m = s.doc.assets.find((x) => x.id === narration?.asset_id);
					const made = m?.provenance?.params as {
						model?: string;
						voice?: { name?: string };
						rate?: number;
						line_texts?: string[];
					};
					assert.equal(made.model, "fake-tts-model");
					assert.equal(made.voice?.name, "y");
					assert.equal(made.rate, 9.5, "the preset speed, not the style's");
					assert.deepEqual(made.line_texts, SHORT_SCRIPT);
					// the finished narration step folded and kept its body: the voice settings are still open
					await openedStep(ctx, "narration");
					assert.equal(
						await ctx.page
							.getByTestId("voice-settings")
							.evaluate((el) => (el as HTMLDetailsElement).open),
						true,
					);
					// removing one of mine takes it off the list and the daemon's disk; its voice stays picked for this video
					await ctx.page.getByTestId("voice-preset-remove").click();
					await until(
						async () =>
							(await preset.getAttribute("data-voice-preset")) === "@settings",
						"the removed preset unpicked",
					);
					assert.equal(await voice.inputValue(), "y");
					const left = (await ctx.daemon.json("/api/voice-presets")) as {
						mine: unknown[];
					};
					assert.deepEqual(left.mine, []);
					// narration measured the words: binding a picture to a line now puts it on that word's measured time (#1043)
					const third = s.doc.script.lines[3];
					assert.ok(third, "a fourth line");
					await openedStep(ctx, "screen");
					await ctx.page
						.getByTestId("screen-line")
						.locator(`[data-line="${third.id}"]`)
						.click();
					await ctx.page
						.getByTestId("screen-input")
						.setInputFiles(join(downloads, "s2.png"));
					const bound = await wait(
						ctx,
						(x) => segs(x.doc, "trk_screen").length === 3,
						"third screen",
						20_000,
					);
					const word = bound.doc.script.lines.find((l) => l.id === third.id)
						?.words[0];
					const pic = segs(bound.doc, "trk_screen").find(
						(x) => x.anchors?.start?.word_id === word?.id,
					);
					assert.ok(word?.start_us !== undefined, "the word is measured");
					assert.equal(pic?.at_us, word?.start_us, "the picture at its word");
					await settledScreen(ctx.page, ctx.daemon, id);
					return `lists from the catalog (${models.length} models, ${voices.length} voices); narrated with fake-tts-model / y`;
				},
			},
			{
				id: "music",
				async run(ctx) {
					await openedStep(ctx, "bgm");
					await ctx.page.getByTestId("bgm-input").setInputFiles(music);
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_bgm").length === 1,
						"the music",
						20_000,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const bgm = segs(s.doc, "trk_bgm")[0];
					assert.equal(
						(bgm?.at_us ?? 0) + (bgm?.duration_us ?? 0),
						contentEnd(s.doc),
					);
					assert.equal(await ctx.page.getByTestId("bgm-fit-notice").count(), 0);
					return `music 0..${contentEnd(s.doc) / 1e6}s`;
				},
			},
			{
				id: "stale",
				async run(ctx) {
					await openedStep(ctx, "script");
					const lines = [...SHORT_SCRIPT];
					lines[2] = `${lines[2]} 그리고 이 문장은 나레이션을 만든 뒤에 더 붙인 말이라 소리가 길어짐`;
					// a saved script shows as the read view; 대본 고치기 opens the box (#2168)
					await ctx.page.getByTestId("script-edit").click();
					await ctx.page.getByTestId("script-text").fill(lines.join("\n"));
					await ctx.page.getByTestId("script-save").click();
					await wait(
						ctx,
						(x) => x.doc.script.lines[2]?.text === lines[2],
						"the changed line",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					const notice = ctx.page.getByTestId("narration-stale");
					await notice.waitFor();
					assert.equal(await notice.getAttribute("data-lines"), "1");
					assert.ok(Number(await notice.getAttribute("data-words")) > 0);
					assert.equal(
						await step(ctx, "narration").getAttribute("data-done"),
						"0",
					);
					await ctx.page.screenshot({
						path: join(o.outDir, "07a-stale-notice.png"),
					});
					// the script step folded when the narration step became the current one; its own notice shows when
					// opened, and the narration step opens again from its head
					await openedStep(ctx, "script");
					await ctx.page.getByTestId("script-stale").waitFor();
					await openedStep(ctx, "narration");
					const before = await snapshot(ctx.daemon, id);
					const s = await narrate(ctx, "narration-stale-run");
					assert.equal(await notice.count(), 0, "the notice goes away");
					const narration = segs(s.doc, "trk_narration")[0];
					const m = s.doc.assets.find((x) => x.id === narration?.asset_id);
					assert.deepEqual(
						(m?.provenance?.params as { line_texts?: string[] } | undefined)
							?.line_texts,
						lines,
					);
					assert.ok(
						(narration?.duration_us ?? 0) >
							(segs(before.doc, "trk_narration")[0]?.duration_us ?? 0),
						"the longer line reads longer",
					);
					return `notice (1 line changed) -> 나레이션 다시 만들기 -> ${(narration?.duration_us ?? 0) / 1e6}s, provenance has the new text`;
				},
			},
			{
				id: "music-fit",
				async run(ctx) {
					await openedStep(ctx, "bgm");
					const notice = ctx.page.getByTestId("bgm-fit-notice");
					await notice.waitFor();
					assert.equal(await notice.getAttribute("data-state"), "short");
					await ctx.page.screenshot({
						path: join(o.outDir, "08a-music-short.png"),
					});
					const before = await snapshot(ctx.daemon, id);
					await ctx.page.getByTestId("bgm-fit").click();
					const s = await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the fit",
					);
					const bgm = segs(s.doc, "trk_bgm")[0];
					assert.equal(
						(bgm?.at_us ?? 0) + (bgm?.duration_us ?? 0),
						contentEnd(s.doc),
					);
					assert.equal(s.project.undo.at(-1)?.label, "음악 길이 맞추기");
					assert.equal(
						Number(bgm?.props.fade_out_us ?? 0),
						0,
						"no fade-out at the end of the music (#2476)",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await notice.count(), 0);
					// one undo puts the old length back
					await ctx.page.getByTestId("undo").click();
					const u = await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length,
						"the undo",
					);
					assert.equal(
						segs(u.doc, "trk_bgm")[0]?.duration_us,
						segs(before.doc, "trk_bgm")[0]?.duration_us,
					);
					await ctx.page.getByTestId("redo").click();
					await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the redo",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `music ${(segs(before.doc, "trk_bgm")[0]?.duration_us ?? 0) / 1e6}s -> ${(bgm?.duration_us ?? 0) / 1e6}s (end ${contentEnd(s.doc) / 1e6}s), one entry, undo/redo`;
				},
			},
			{
				id: "line-added",
				async run(ctx) {
					// subtitles first, as a person finishing the short would have them
					await openedStep(ctx, "subtitles");
					await ctx.page.getByTestId("subtitles-build").click();
					await wait(
						ctx,
						(x) => segs(x.doc, "trk_subtitle").length > 0,
						"the subtitles",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await ctx.page.getByTestId("subtitles-stale").count(),
						0,
					);
					assert.equal(await ctx.page.getByTestId("title-stale").count(), 0);
					// one more line at the end, then the narration again
					await openedStep(ctx, "script");
					const added =
						"마지막으로 이 줄은 제목과 자막을 만든 뒤에 더 붙인 줄임";
					const now = (await snapshot(ctx.daemon, id)).doc.script.lines.map(
						(l) => l.text,
					);
					await ctx.page.getByTestId("script-edit").click();
					await ctx.page
						.getByTestId("script-text")
						.fill([...now, added].join("\n"));
					await ctx.page.getByTestId("script-save").click();
					await wait(
						ctx,
						(x) => x.doc.script.lines.at(-1)?.text === added,
						"the added line",
					);
					// the narration step opens by itself once it no longer matches the script
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("narration-stale").waitFor();
					await narrate(ctx, "narration-stale-run");
					// #1012: the title runs the whole video by itself (no notice, no click); the new line has no subtitle
					const titleNotice = ctx.page.getByTestId("title-stale");
					const subNotice = ctx.page.getByTestId("subtitles-stale");
					await subNotice.waitFor();
					assert.equal(await subNotice.getAttribute("data-lines"), "1");
					assert.equal(
						await step(ctx, "subtitles").getAttribute("data-done"),
						"0",
					);
					await ctx.page.screenshot({
						path: join(o.outDir, "08b-line-added.png"),
					});
					assert.equal(await titleNotice.count(), 0, "no title notice");
					assert.equal(await step(ctx, "title").getAttribute("data-done"), "1");
					const before = await snapshot(ctx.daemon, id);
					const last = before.doc.script.lines.at(-1)?.words.at(-1)?.id;
					for (const track of ["trk_title_1", "trk_title_2"]) {
						const title = segs(before.doc, track)[0];
						assert.equal(title?.at_us, 0, `${track} starts at 0`);
						assert.equal(
							(title?.at_us ?? 0) + (title?.duration_us ?? 0),
							videoEnd(before.doc),
							`${track} ends with the video`,
						);
					}
					await ctx.page.getByTestId("subtitles-build").click();
					const u = await wait(
						ctx,
						(x) => x.project.undo.length === before.project.undo.length + 1,
						"the subtitles again",
					);
					const tail = segs(u.doc, "trk_subtitle").at(-1);
					assert.equal(tail?.anchors?.end?.word_id, last);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await subNotice.count(),
						0,
						"the subtitle notice goes away",
					);
					// the short now runs longer: fit the music once more
					await openedStep(ctx, "bgm");
					if (await ctx.page.getByTestId("bgm-fit").count()) {
						await ctx.page.getByTestId("bgm-fit").click();
						await until(
							async () => (await ctx.page.getByTestId("bgm-fit").count()) === 0,
							"the music fit",
						);
					}
					await settledScreen(ctx.page, ctx.daemon, id);
					return `line ${before.doc.script.lines.length} added: the title already runs 0..${videoEnd(before.doc) / 1e6}s (no notice); subtitle notice, 자막 다시 만들기 covers the line (one entry)`;
				},
			},
			{
				id: "folded",
				async run(ctx) {
					// only the step to do now is open (none: every step is done); the rest are one line each. Fold what
					// the person opened last, then every finished step is one line (#1736)
					const bgmHead = ctx.page.getByTestId("step-bgm-toggle");
					if ((await step(ctx, "bgm").getAttribute("data-open")) === "1")
						await bgmHead.click();
					for (const name of [
						"script",
						"title",
						"screen",
						"narration",
						"bgm",
					]) {
						assert.equal(
							await step(ctx, name).getAttribute("data-done"),
							"1",
							name,
						);
						assert.equal(
							await step(ctx, name).getAttribute("data-open"),
							"0",
							name,
						);
						await ctx.page.getByTestId(`step-${name}-summary`).waitFor();
					}
					// 7fa7de848, a18ea3607: every completed step can be reopened. Its body stays mounted while hidden,
					// including when another input still holds focus at the instant it folds.
					const sections = ctx.page.locator(".short-steps-body section.step");
					assert.ok(
						(await sections.count()) >= 5,
						"all five completed production sections exist",
					);
					for (const section of await sections.all()) {
						const head = section.locator(".step-head");
						const body = section.locator(".step-body");
						if ((await head.getAttribute("aria-expanded")) === "false")
							await head.click();
						assert.equal(await body.isVisible(), true);
						const before = await body.elementHandle();
						assert.ok(before);
						const control = body
							.locator(
								"button:enabled:visible,input:enabled:visible,select:enabled:visible,textarea:enabled:visible",
							)
							.first();
						const hasControl = (await control.count()) > 0;
						if (hasControl) await control.focus();
						// Keep the focus where the work happened: a programmatic activation has no pointer focus change.
						await head.evaluate((el) => (el as HTMLButtonElement).click());
						await body.waitFor({ state: "hidden" });
						assert.equal(await before.evaluate((el) => el.isConnected), true);
						if (hasControl)
							assert.equal(
								await head.evaluate((el) => el === document.activeElement),
								true,
								await head.innerText(),
							);
						await head.click();
						assert.equal(
							await body.evaluate((el, old) => el === old, before),
							true,
						);
						await head.click();
						await before.dispose();
					}
					await ctx.page.getByTestId("style-check").click();
					const report = ctx.page.getByTestId("style-report");
					// the check row is one line (name, result count, button); the list opens when the row is pressed
					const row = ctx.page.getByTestId("step-check");
					await until(
						async () =>
							/통과|고칠 것/.test(
								await ctx.page.getByTestId("style-summary").innerText(),
							),
						"the check result",
					);
					assert.equal(await report.count(), 0, "the list is closed");
					const rowBox = await row.boundingBox();
					assert.ok(
						rowBox && rowBox.height <= 44,
						`one line, ${rowBox?.height}px`,
					);
					await ctx.page.getByTestId("style-toggle").click();
					await report.waitFor();
					// the result is in view without scrolling: inside the window, at the panel's foot
					const summary = await ctx.page
						.getByTestId("style-summary")
						.boundingBox();
					const panel = await ctx.page.getByTestId("short-steps").boundingBox();
					assert.ok(summary && panel);
					assert.ok(
						summary.y >= panel.y &&
							summary.y + summary.height <= panel.y + panel.height,
						"the check summary is inside the panel",
					);
					assert.ok(await report.isVisible());
					// #1010: rows carry the style's own checklist line, and a failing row what was measured
					const duration = report.locator('[data-check="duration"]');
					assert.match((await duration.textContent()) ?? "", /길이 30초 이상/);
					for (const row of await report
						.locator('li[data-check][data-ok="0"]')
						.all()) {
						const v = row.getByTestId("check-value");
						if (await v.count()) assert.match(await v.innerText(), /기준/);
					}
					// scrolling the steps does not move it
					await ctx.page.locator(".short-steps-body").evaluate((el) => {
						el.scrollTop = el.scrollHeight;
					});
					const again = await ctx.page
						.getByTestId("style-summary")
						.boundingBox();
					assert.equal(again?.y, summary.y);
					// a later edit marks the result old
					await openedStep(ctx, "subtitles");
					await ctx.page.getByTestId("subtitles-build").click();
					await ctx.page.getByTestId("style-outdated").waitFor();
					return `5 finished steps folded to one line; check row "${await ctx.page.getByTestId("style-summary").innerText()}" (${rowBox.height}px) stays at the foot, its list opens when pressed`;
				},
			},
			{
				id: "voice-change",
				async run(ctx) {
					type Made = {
						voice?: { name?: string };
						voice_history?: { voice?: { name?: string } }[];
						line_spans?: { cached?: boolean }[];
					};
					const made = async () => {
						const s = await snapshot(ctx.daemon, id);
						const seg = segs(s.doc, "trk_narration")[0];
						const asset = s.doc.assets.find((x) => x.id === seg?.asset_id);
						return {
							s,
							seg,
							params: (asset?.provenance?.params ?? {}) as Made,
							times: s.doc.script.lines.flatMap((l) =>
								l.words.map((w) => w.start_us),
							),
						};
					};
					const done = async () =>
						assert.equal(
							await until(
								async () => {
									const v = await ctx.page
										.getByTestId("narration-status")
										.getAttribute("data-state");
									return v === "aligned" || v === "failed" ? v : undefined;
								},
								"the narration and the word times",
								60_000,
							),
							"aligned",
						);
					const first = await made();
					assert.equal(first.params.voice?.name, "y");
					// a new page knows nothing: the voice in use and the settings come from the narration's 출처 기록
					await ctx.page.reload();
					await ctx.page.getByTestId("short-steps").waitFor();
					await openedStep(ctx, "narration");
					const now = ctx.page.getByTestId("narration-voice");
					await now.waitFor();
					assert.equal(await now.getAttribute("data-model"), "fake-tts-model");
					assert.equal(await now.getAttribute("data-voice"), "y");
					// the model list arrives after the first paint: the name shows as the id until then
					await until(
						async () => /Fake TTS model, y 목소리/.test(await now.innerText()),
						"the voice in use named by its model label",
					);
					await ctx.page
						.locator("[data-testid=voice-settings] > summary")
						.click();
					const model = ctx.page.getByTestId("tts-model");
					const voice = ctx.page.getByTestId("tts-voice");
					await until(
						async () => (await model.inputValue()) === "fake-tts-model",
						"the settings start from the voice in use (model)",
					);
					await until(
						async () => (await voice.inputValue()) === "y",
						"the settings start from the voice in use (voice)",
					);
					assert.equal(
						await ctx.page.getByTestId("narration-voices").count(),
						0,
						"nothing was made before the first voice",
					);
					// the word-time model is not part of the narration's record: a new page offers its default again
					const align = ctx.page.getByTestId("align-model");
					await until(
						async () => (await align.locator("option").count()) > 1,
						"the word-time models",
					);
					await align.selectOption("fake-align-model");

					// 시험 듣기 of another voice: a sample, no change to the document
					await voice.selectOption("x");
					const before = await made();
					const sample = ctx.page.getByTestId("voice-sample");
					await sample.click();
					const file = await until(
						async () => (await sample.getAttribute("data-sample")) || undefined,
						"the sample",
						30_000,
					);
					assert.match(file, /^[0-9a-f]{16}\.wav$/);
					const served = await ctx.page.evaluate(async (path) => {
						const r = await fetch(path, { credentials: "same-origin" });
						return {
							status: r.status,
							bytes: (await r.arrayBuffer()).byteLength,
						};
					}, `/api/projects/${id}/speech-samples/${file}`);
					assert.equal(served.status, 200);
					assert.ok(served.bytes > 1000, `${served.bytes} bytes of audio`);
					await until(
						async () => (await sample.getAttribute("data-state")) === "idle",
						"the sample to finish",
						30_000,
					);
					assert.equal(
						await ctx.page
							.locator('[data-testid="step-narration"] [role=alert]')
							.count(),
						0,
						"the sample played without an error",
					);
					const after = await made();
					assert.deepEqual(
						after.s.doc,
						before.s.doc,
						"the document is as it was",
					);
					assert.equal(
						after.s.project.undo.length,
						before.s.project.undo.length,
					);
					assert.equal(after.s.project.revision, before.s.project.revision);
					assert.equal(
						await ctx.page.getByTestId("narration-voices").count(),
						0,
						"a sample is not a made voice",
					);

					// the voice picked in the settings makes the narration: its first line is the sample's clip
					await ctx.page.getByTestId("narration-run").click();
					await done();
					const toX = await made();
					assert.equal(toX.params.voice?.name, "x");
					assert.deepEqual(
						toX.params.voice_history?.map((v) => v.voice?.name),
						["y"],
						"the voice before it is remembered",
					);
					assert.equal(
						toX.params.line_spans?.[0]?.cached,
						true,
						"the sample's clip is the first line",
					);
					assert.equal(
						toX.s.doc.assets.filter(
							(a) => a.provenance?.params?.line_ids !== undefined,
						).length,
						1,
						"the old narration left the pool; its voice stays on the new one",
					);
					// one switch is one undo step: both entries share a group
					const tail = toX.s.project.undo.slice(-2);
					assert.equal(tail.length, 2);
					assert.ok(tail[0]?.group && tail[0].group === tail[1]?.group);
					assert.equal(
						toX.s.project.undo.length,
						before.s.project.undo.length + 2,
					);

					// the voice used before is listed: listen, then one click
					const row = ctx.page.getByTestId("narration-voice-0");
					await row.waitFor();
					assert.equal(await row.getAttribute("data-voice"), "y");
					assert.equal(
						await ctx.page
							.getByTestId("narration-voice")
							.getAttribute("data-voice"),
						"x",
					);
					const rowSample = ctx.page.getByTestId("narration-voice-sample-0");
					await rowSample.click();
					await until(
						async () =>
							(await rowSample.getAttribute("data-sample")) || undefined,
						"the sample of the earlier voice",
						30_000,
					);
					await until(
						async () => (await rowSample.getAttribute("data-state")) === "idle",
						"the earlier voice to finish",
						30_000,
					);
					await ctx.page.screenshot({
						path: join(o.outDir, "10a-voice-change.png"),
					});
					// the whole voice block needs a taller window than the timeline leaves it
					const size = ctx.page.viewportSize();
					if (size) {
						await ctx.page.setViewportSize({
							width: size.width,
							height: size.height + 520,
						});
						await ctx.page.screenshot({
							path: join(o.outDir, "10a-voice-change-tall.png"),
						});
						await ctx.page.setViewportSize(size);
					}
					const beforeBack = await made();
					assert.deepEqual(
						beforeBack.s.doc,
						toX.s.doc,
						"listening changed nothing",
					);
					await ctx.page.getByTestId("narration-voice-use-0").click();
					await done();
					const backToY = await made();
					assert.equal(backToY.params.voice?.name, "y");
					assert.deepEqual(
						backToY.params.voice_history?.map((v) => v.voice?.name),
						["x"],
					);
					assert.ok(
						backToY.params.line_spans?.every((l) => l.cached === true),
						"both voices were made before: every line is read from the cache",
					);
					assert.equal(
						backToY.s.project.undo.length,
						toX.s.project.undo.length + 2,
					);
					// the settings follow the voice in use
					await until(
						async () => (await voice.inputValue()) === "y",
						"the settings to follow the narration",
					);
					await ctx.page.screenshot({
						path: join(o.outDir, "10b-voice-back.png"),
					});

					// one undo takes the switch back, words included; redo brings it forward
					await ctx.page.getByTestId("undo").click();
					const undone = await wait(
						ctx,
						(x) => x.project.undo.length === toX.s.project.undo.length,
						"the undo of the switch",
					);
					const atX = await made();
					assert.equal(atX.params.voice?.name, "x");
					assert.deepEqual(
						atX.times,
						toX.times,
						"the word times are x's again",
					);
					assert.equal(undone.project.redo.length, 2);
					await ctx.page.getByTestId("redo").click();
					await wait(
						ctx,
						(x) => x.project.undo.length === backToY.s.project.undo.length,
						"the redo of the switch",
					);
					assert.equal((await made()).params.voice?.name, "y");
					await settledScreen(ctx.page, ctx.daemon, id);
					return `the settings and "지금 목소리" start from fake-tts-model / y; 시험 듣기 of x made ${file} and left the document and ${before.s.project.undo.length} history entries alone; the narration with x took the sample's clip and remembered y; the listed y came back in one click from the cache (2 entries, one group), one undo/redo moves the switch`;
				},
			},
			{
				id: "export-copy",
				async run(ctx) {
					await ctx.context.grantPermissions([
						"clipboard-read",
						"clipboard-write",
					]);
					await ctx.page.getByTestId("export").click();
					await ctx.page.getByTestId("export-start").click();
					const band = ctx.page.getByTestId("export-status");
					const status = await until(
						async () => {
							const v = await band.getAttribute("data-status");
							return v === "done" || v === "failed" ? v : undefined;
						},
						"the export",
						300_000,
					);
					assert.equal(status, "done", await band.innerText());
					const file = (await band.getAttribute("data-file")) ?? "";
					assert.ok(existsSync(file));
					assert.equal(await ctx.page.getByTestId("export-reveal").count(), 0);
					await ctx.page.getByTestId("export-copy").click();
					await until(
						async () =>
							(await ctx.page
								.getByTestId("export-copy")
								.getAttribute("data-copied")) === "1",
						"the copy",
					);
					const clip = await ctx.page.evaluate(() =>
						navigator.clipboard.readText(),
					);
					assert.equal(clip, file);
					// #1012: the first frame already shows the title (it was black while the title waited for a word)
					const lit = titleRowsLit(file);
					assert.ok(lit > 0.01, `frame 0 title band lit ${lit}`);
					ffmpeg(join(o.outDir, "11-export-frame0.png"), [
						"-i",
						file,
						"-frames:v",
						"1",
					]);
					return `exported ${file}; 경로 복사 put it on the clipboard; frame 0 title band ${(lit * 100).toFixed(1)}% lit`;
				},
			},
			{
				id: "timeline-poster",
				async run(ctx) {
					// the CapCut식 rows (#947 R7): no folded group; every track is its own row and the frame's picture
					// tracks other than the main track are thin. Rows taller than the timeline scroll (CapCut식, #1144
					// replaces #1012's "all rows fit"): it opens at the bottom with the main track in view
					assert.equal(
						await ctx.page.locator('[data-testid^="frame-group"]').count(),
						0,
						"no folded group",
					);
					const doc = (await snapshot(ctx.daemon, id)).doc;
					assert.equal(
						await ctx.page.locator(".tl-row[data-track-id]").count(),
						doc.tracks.length,
						"one row per track",
					);
					assert.equal(
						await ctx.page
							.getByTestId("timeline")
							.getAttribute("data-track-height"),
						"default",
					);
					const area = await ctx.page.locator(".tl-scroll").boundingBox();
					const mainRow = await ctx.page
						.locator('.tl-row[data-track-id][data-height-class="main"]')
						.boundingBox();
					assert.ok(area && mainRow);
					assert.ok(
						mainRow.y >= area.y - 1 &&
							mainRow.y + mainRow.height <= area.y + area.height + 1,
						"the main track is in view",
					);
					const thin = await ctx.page
						.locator('.tl-row[data-height-class="thin"]')
						.count();
					assert.equal(
						thin,
						doc.tracks.filter((t) => t.type === "visual" && !t.main).length,
					);
					// the top edge drags the height; a double click puts the default back
					const pane = ctx.page.locator(".workspace-timeline");
					const h0 = (await pane.boundingBox())?.height ?? 0;
					const grip = await ctx.page
						.getByTestId("timeline-resizer")
						.boundingBox();
					assert.ok(grip);
					const x = grip.x + 300;
					const y = grip.y + grip.height / 2;
					await ctx.page.mouse.move(x, y);
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(x, y - 80, { steps: 5 });
					await ctx.page.mouse.up();
					const h1 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(Math.abs(h1 - h0 - 80) <= 2, `${h0} -> ${h1}`);
					await ctx.page.screenshot({
						path: join(o.outDir, "12-timeline-taller.png"),
					});
					await ctx.page.getByTestId("timeline-resizer").dblclick();
					const h2 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(Math.abs(h2 - h0) <= 1, `back to ${h2}`);
					// QA2 L5: the project's poster shows its frame poster and its own title, not the blueprint; once the
					// daemon has drawn the 프로젝트 포스터 (#1957) the card shows that real frame; the 틀 이름 is under it (#2021, #2047)
					// the editor has no way to another video (#2166): the dashboard is its own window
					await dashboard.evaluate(() => {
						location.hash = "#/videos";
					});
					await dashboard.waitForURL((url) => url.hash === "#/videos");
					ctx.page = dashboard;
					const item = ctx.page.locator(`[data-project-id="${id}"]`);
					await item.waitFor();
					assert.equal(
						await item.locator(".frame-poster, .rendered-poster").count(),
						1,
					);
					assert.equal(await item.locator(".blueprint-poster").count(), 0);
					// #2021: the 틀 이름 is in the line under the poster, not over the picture
					assert.equal(
						await item
							.locator(".mac-poster .poster-badge, .mac-poster .frame-name")
							.count(),
						0,
					);
					assert.equal(
						await item.locator(".frame-name").innerText(),
						"레터박스",
					);
					// #1733: the line under the card is when it was last opened; the folder is the card's tooltip
					assert.equal(
						await item.getAttribute("title"),
						projectDir,
						"the card's tooltip is the folder",
					);
					assert.match(
						await item.getByTestId("project-opened").innerText(),
						/^오늘 \d\d:\d\d$/,
					);
					await ctx.page.screenshot({
						path: join(o.outDir, "13-videos-poster.png"),
					});
					return `${thin} thin rows of ${doc.tracks.length}, the main track in view; resizer ${h0} -> ${h1} -> ${h2}px; poster: frame + 틀 이름, folder ${await item.getAttribute("title")}`;
				},
			},
		],
	});
}
