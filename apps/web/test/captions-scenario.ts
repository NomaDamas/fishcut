// The CapCut식 글자 and 자막 stage (#1143) on a real daemon (with the fake transcription provider) and a real headless
// Chromium. A blank 30 fps project with a 12 s voice take on an audio track.
//   setup: the project and the voice take
//   text-track: the 글자 tool's categories (글자 더하기, 자동 자막, 자막 파일); the 기본 글자 card dragged onto the
//     timeline puts a text at the drop time on the 글자 track (TT head, no sound button); a click adds one at the
//     playhead on the same track
//   text-live-typing: typing in the 글자 box changes the segment name on the timeline before the box is left; leaving
//     keeps it as one history entry
//   text-style-fields: 글꼴 크기, B, I, U, TT, 색상 (a swatch in the picker), 문자 간격, 줄 간격, 정렬 are one
//     text.set_style entry each and land on the text asset
//   text-look-preset: a 글자 서식 프리셋 cell changes the look only (size and position stay) and is outlined; 없음
//     clears the look
//   transform-align: position reads in canvas pixels with Y upward (Y -400 puts the text lower), the 정렬 button 왼쪽
//     맞춤 puts the drawn box on the left edge, 불투명도 is in the 혼합 section
//   trim-follow: while a text's end is dragged the playhead follows it and a guide line shows; it goes on release
//   auto-captions: 자동 자막 with the fake model puts the heard words on a 자막 track as one entry
//   subtitle-file: 자막 파일 with an .srt file puts its cues on a 자막 track as one entry
// Judgements read the daemon's document. captions.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	pxPerSecond,
	type Snapshot,
	seekToFrame,
	settledScreen,
	snapshot,
	untilBoxesCurrent,
	untilDaemon,
} from "./edit-helpers.ts";

export interface CaptionsScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const FPS = { num: 30, den: 1 };
const frame = (k: number) => Math.ceil((k * 1e6) / 30);

const texts = (doc: VideoDocument, trackName: string): Segment[] =>
	doc.tracks
		.filter((t) => t.name === trackName)
		.flatMap((t) => t.segments)
		.sort((a, b) => a.at_us - b.at_us);
const assetOf = (doc: VideoDocument, s: Segment | undefined) =>
	doc.assets.find((a) => a.id === s?.asset_id);

const SRT = `1
00:00:01,000 --> 00:00:02,000
첫 자막

2
00:00:02,500 --> 00:00:04,000
둘째 자막
`;

export async function runCaptionsScenario(
	o: CaptionsScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const wav = join(o.outDir, "take.wav");
	let textId = "";
	const props = (s: Snapshot) =>
		assetOf(
			s.doc,
			s.doc.tracks.flatMap((t) => t.segments).find((x) => x.id === textId),
		)?.props ?? {};
	const seg = (s: Snapshot) =>
		s.doc.tracks.flatMap((t) => t.segments).find((x) => x.id === textId);

	return runScenario({
		name: "captions",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					const made = Bun.spawnSync([
						FFMPEG,
						"-nostdin",
						"-y",
						"-v",
						"error",
						"-f",
						"lavfi",
						"-i",
						"sine=frequency=300:duration=12",
						"-ar",
						"24000",
						wav,
					]);
					assert.equal(made.exitCode, 0);
					({ id } = await createProject(ctx, ""));
					const imported = (await o.daemon.json(
						`/api/projects/${id}/import?name=take.wav`,
						{
							method: "POST",
							body: Bun.file(wav),
							headers: { "content-type": "application/octet-stream" },
						},
					)) as { asset: Record<string, unknown> };
					await o.daemon.json(`/api/projects/${id}/apply`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							commands: [
								{
									type: "track.add",
									params: { id: "trk_voice", type: "audio" },
								},
								{
									type: "segment.add",
									params: {
										track_id: "trk_voice",
										id: "seg_take",
										at_us: 0,
										duration_us: 12_000_000,
										asset: imported.asset,
									},
								},
							],
							actor: "ai",
							label: "녹음 넣기",
						}),
					});
					const s = await settledScreen(ctx.page, o.daemon, id);
					return `blank project with a 12 s voice take, revision ${s.project.revision}`;
				},
			},
			{
				id: "text-track",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("rail-text").click();
					for (const c of ["add", "auto", "file"])
						await page.getByTestId(`category-text-${c}`).waitFor();
					const s0 = await snap();
					const scroll = page.getByTestId("timeline-scroll");
					const pps = await pxPerSecond(page);
					const ruler = await page.getByTestId("timeline-ruler").boundingBox();
					const box = await scroll.boundingBox();
					if (!ruler || !box) throw new Error("no timeline box");
					// the card dropped at 2 s on the timeline
					await page.getByTestId("add-text").dragTo(scroll, {
						targetPosition: { x: ruler.x - box.x + 2 * pps, y: 20 },
					});
					const s1 = await wait(
						(s) => texts(s.doc, "글자").length === 1,
						"the dropped text on the 글자 track",
					);
					const dropped = texts(s1.doc, "글자")[0];
					assert.ok(
						Math.abs((dropped?.at_us ?? 0) - 2_000_000) < 100_000,
						`dropped at ${dropped?.at_us}`,
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					const track = s1.doc.tracks.find((t) => t.name === "글자");
					await settledScreen(page, o.daemon, id);
					assert.equal(
						await page.getByTestId(`track-mute-${track?.id}`).count(),
						0,
						"a text track has no sound button",
					);
					// a click on the card: at the playhead (6 s, free on the same 글자 track)
					await seekToFrame(page, 180, FPS);
					await page.getByTestId("add-text").click();
					const s2 = await wait(
						(s) => texts(s.doc, "글자").length === 2,
						"the clicked text",
					);
					const clicked = texts(s2.doc, "글자")[1];
					assert.equal(clicked?.at_us, frame(180));
					assert.equal(
						s2.doc.tracks.filter((t) => t.name === "글자").length,
						1,
						"both texts share the 글자 track",
					);
					textId = clicked?.id ?? "";
					await settledScreen(page, o.daemon, id);
					return `card dropped at ${dropped?.at_us} µs and clicked at ${clicked?.at_us} µs, both on the 글자 track (no sound button)`;
				},
			},
			{
				id: "text-live-typing",
				async run(ctx) {
					const { page } = ctx;
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					const s0 = await snap();
					const box = page.getByTestId("text-content");
					await box.click();
					await page.keyboard.press("ControlOrMeta+A");
					await page.keyboard.type("hello", { delay: 40 });
					// before the box is left, the timeline already shows the words
					await wait(
						(s) => props(s).text === "hello",
						"the words while typing",
					);
					const label = page.locator(`.tl-seg[data-segment-id="${textId}"]`);
					await label.filter({ hasText: "hello" }).waitFor();
					await page.keyboard.type(" shorts", { delay: 40 });
					await page.keyboard.press("ControlOrMeta+Enter");
					const s1 = await wait(
						(s) =>
							props(s).text === "hello shorts" &&
							s.project.undo.length === s0.project.undo.length + 1,
						"one entry for the typing",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "글자 고치기");
					await settledScreen(page, o.daemon, id);
					return "the timeline showed the words while typing; leaving kept them as one 글자 고치기 entry";
				},
			},
			{
				id: "text-style-fields",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					const n0 = s0.project.undo.length;
					const size = page.getByTestId("field-font_size");
					await size.fill("30");
					await size.press("Enter");
					await wait((s) => props(s).font_size === 30, "font size 30");
					for (const b of [
						"text-bold",
						"text-italic",
						"text-underline",
						"text-case-upper",
						"text-align-left",
					]) {
						const before = (await snap()).project.undo.length;
						await page.getByTestId(b).click();
						await wait(
							(s) => s.project.undo.length === before + 1,
							`one entry for ${b}`,
						);
						await settledScreen(page, o.daemon, id);
					}
					await page.getByTestId("color-text").click();
					await page.getByTestId("color-swatch-text-FFD60A").click();
					await wait((s) => props(s).color === "#FFD60A", "yellow");
					await page.keyboard.press("Escape");
					const ls = page.getByTestId("field-letter_spacing");
					await ls.fill("10");
					await ls.press("Enter");
					const lh = page.getByTestId("field-line_height");
					await lh.fill("1.5");
					await lh.press("Enter");
					const s1 = await wait(
						(s) => props(s).line_height === 1.5,
						"line height",
					);
					assert.deepEqual(
						[
							props(s1).font_size,
							props(s1).font_weight,
							props(s1).italic,
							props(s1).underline,
							props(s1).text_case,
							props(s1).align,
							props(s1).color,
							props(s1).letter_spacing,
							props(s1).line_height,
						],
						[30, 400, true, true, "upper", "left", "#FFD60A", 0.1, 1.5],
					);
					assert.equal(s1.project.undo.length, n0 + 9, "one entry per field");
					await settledScreen(page, o.daemon, id);
					return "size 30, regular, italic, underline, upper case, left, #FFD60A, spacing 10%, line 1.5: nine entries";
				},
			},
			{
				id: "text-look-preset",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					const y0 = seg(s0)?.props.y;
					await page.getByTestId("text-preset-sample.title").click();
					const s1 = await wait(
						(s) => props(s).style_preset === "sample.title",
						"the preset's look",
					);
					assert.deepEqual(
						[
							props(s1).color,
							props(s1).stroke_color,
							props(s1).stroke_width,
							props(s1).font_size,
						],
						["#FFFFFF", "#000000", 6, 30],
						"colour and outline change, size stays",
					);
					assert.equal(seg(s1)?.props.y, y0, "position stays");
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(page, o.daemon, id);
					assert.equal(
						await page
							.getByTestId("text-preset-sample.title")
							.getAttribute("aria-pressed"),
						"true",
					);
					await page.getByTestId("text-preset-none").click();
					const s2 = await wait(
						(s) => props(s).style_preset === undefined,
						"없음",
					);
					assert.equal(props(s2).stroke_width, 0);
					assert.equal(props(s2).font_size, 30);
					await settledScreen(page, o.daemon, id);
					return "sample.title: white with a 6 px black outline, size 30 and position kept, one entry, outlined; 없음 cleared the look";
				},
			},
			{
				id: "transform-align",
				async run(ctx) {
					const { page } = ctx;
					const y = page.getByTestId("field-y");
					await y.fill("-400");
					await y.press("Enter");
					const s1 = await wait(
						(s) => Math.abs(Number(seg(s)?.props.y) - 400 / 960) < 1e-6,
						"Y -400 px (lower)",
					);
					await settledScreen(page, o.daemon, id);
					// the position fields read `X 0`, `Y 0` with up and down buttons (CapCut식, #1731): the letter is in the
					// field, the field keeps its full name, a button press is one entry and sends the value one step away
					assert.equal(
						await page
							.locator('[data-field="props.y"] .insp-prefix')
							.innerText(),
						"Y",
					);
					assert.equal(
						await page.getByRole("spinbutton", { name: "위치 Y" }).count(),
						1,
						"the field is named 위치 Y",
					);
					const entries = s1.project.undo.length;
					await page.getByTestId("field-y-up").click();
					const up = await wait(
						(s) => Math.abs(Number(seg(s)?.props.y) - 399 / 960) < 1e-6,
						"Y -399 px (the up button)",
					);
					assert.equal(
						up.project.undo.length,
						entries + 1,
						"one press, one entry",
					);
					// a press sends the value one step from the one on screen, so the screen must show -399 first
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("field-y-down").click();
					await wait(
						(s) => Math.abs(Number(seg(s)?.props.y) - 400 / 960) < 1e-6,
						"Y -400 px again (the down button)",
					);
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("align-left").click();
					const s2 = await wait(
						(s) => Number(seg(s)?.props.x) < 0,
						"왼쪽 맞춤",
					);
					assert.equal(s2.project.undo.at(-1)?.label, "정렬");
					await settledScreen(page, o.daemon, id);
					await untilBoxesCurrent(page);
					// the drawn box now starts at the canvas's left edge
					const canvas = await page.getByTestId("preview-canvas").boundingBox();
					const sel = await page.getByTestId("canvas-selection").boundingBox();
					if (!canvas || !sel) throw new Error("no canvas or selection box");
					assert.ok(
						Math.abs(sel.x - canvas.x) < 4,
						`box left ${sel.x} vs canvas ${canvas.x}`,
					);
					const blend = page.locator("details.insp-section", {
						hasText: "혼합",
					});
					assert.equal(
						await blend.getByTestId("field-opacity").count(),
						1,
						"opacity is in 혼합",
					);
					return `y ${seg(s1)?.props.y} for -400 px, the up and down buttons one entry each; 왼쪽 맞춤 x ${seg(s2)?.props.x}; 불투명도 in 혼합`;
				},
			},
			{
				id: "trim-follow",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					const before = seg(s0);
					const edge = page.getByTestId(`trim-end-${textId}`);
					const b = await edge.boundingBox();
					if (!b || !before) throw new Error("no edge");
					const pps = await pxPerSecond(page);
					const x = b.x + b.width / 2;
					const yy = b.y + b.height / 2;
					await page.mouse.move(x, yy);
					await page.mouse.down();
					await page.mouse.move(x + pps, yy, { steps: 10 });
					const guide = Number(
						await page.getByTestId("drag-guide").getAttribute("data-time-us"),
					);
					const head = Number(
						await page.getByTestId("playhead").getAttribute("data-time-us"),
					);
					assert.ok(
						guide > before.at_us + before.duration_us,
						`guide ${guide} past the old end`,
					);
					await page.mouse.up();
					const s1 = await wait(
						(s) => (seg(s)?.duration_us ?? 0) > before.duration_us,
						"the longer text",
					);
					assert.equal(await page.getByTestId("drag-guide").count(), 0);
					// the guide stands at the pointer; the edge lands on a frame start, the playhead on its last frame
					const end = (seg(s1)?.at_us ?? 0) + (seg(s1)?.duration_us ?? 0);
					assert.ok(
						Math.abs(end - guide) <= frame(1),
						`edge ${end} at the guide ${guide}`,
					);
					assert.equal(
						head,
						end - frame(1),
						"the playhead shows the last frame",
					);
					return `end dragged to ${end} µs; the playhead followed (${head} µs) and the guide line (${guide} µs) went on release`;
				},
			},
			{
				id: "auto-captions",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page.getByTestId("category-text-auto").click();
					await page.getByTestId("auto-captions").waitFor();
					await page
						.getByTestId("captions-model")
						.selectOption("fake-transcribe-model");
					await page.getByTestId("captions-generate").click();
					const s1 = await wait(
						(s) => texts(s.doc, "자막").length > 0,
						"the subtitles",
						30_000,
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					assert.equal(s1.project.undo.at(-1)?.label, "자동 자막");
					const shown = texts(s1.doc, "자막").map((x) => [
						assetOf(s1.doc, x)?.props.text,
						x.at_us,
					]);
					assert.deepEqual(shown[0], ["안녕하세요.", frame(48)]);
					await page
						.getByTestId("captions-status")
						.filter({ hasText: "자막" })
						.waitFor();
					await settledScreen(page, o.daemon, id);
					return `${shown.length} subtitles from the heard words, one 자동 자막 entry: ${shown.map((x) => x[0]).join(" / ")}`;
				},
			},
			{
				id: "subtitle-file",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page.getByTestId("category-text-file").click();
					await page.getByTestId("subtitle-file").waitFor();
					await page.getByTestId("subtitle-file-replace").check();
					await page.getByTestId("subtitle-file-input").setInputFiles({
						name: "cues.srt",
						mimeType: "application/x-subrip",
						buffer: Buffer.from(SRT),
					});
					const s1 = await wait(
						(s) => s.project.undo.length === s0.project.undo.length + 1,
						"one entry for the file",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "자막 파일 가져오기");
					assert.deepEqual(
						texts(s1.doc, "자막").map((x) => [
							assetOf(s1.doc, x)?.props.text,
							x.at_us,
							x.duration_us,
						]),
						[
							["첫 자막", 1_000_000, 1_000_000],
							["둘째 자막", 2_500_000, 1_500_000],
						],
						"the file's cues took the auto subtitles' place",
					);
					await settledScreen(page, o.daemon, id);
					return "cues.srt: 2 subtitles replaced the auto ones, one entry";
				},
			},
			{
				id: "bilingual-source-language",
				async run(ctx) {
					const { page } = ctx;
					// hold the answer to "which translation models are connected": 만들기 stays disabled with a bilingual language
					// chosen until it comes (clicking earlier would skip the translate job)
					let release = () => {};
					const held = new Promise<void>((resolve) => {
						release = resolve;
					});
					await page.route(
						"**/api/models?capability=translation",
						async (route) => {
							await held;
							await route.continue();
						},
					);
					await page.getByTestId("category-text-auto").click();
					await page.getByTestId("captions-language").selectOption("en");
					await page
						.getByTestId("captions-model")
						.selectOption("fake-transcribe-model");
					const generateButton = page.getByTestId("captions-generate");
					assert.equal(await generateButton.isDisabled(), false);
					// a2146142a: every available target language must await model discovery. None can proceed immediately.
					const languages = page.locator(
						'[data-testid^="bilingual-language-"]',
					);
					assert.ok((await languages.count()) > 2);
					for (const option of await languages.all()) {
						await option.check();
						const none =
							(await option.getAttribute("data-testid")) ===
							"bilingual-language-none";
						assert.equal(
							await page.getByTestId("captions-generate").isEnabled(),
							none,
							(await option.getAttribute("data-testid")) ?? "language",
						);
					}
					await page.getByTestId("bilingual-language-ko").check();
					assert.equal(
						await generateButton.isDisabled(),
						true,
						"만들기 waits for the translation models",
					);
					release();
					await until(
						async () => !(await generateButton.isDisabled()),
						"만들기 to enable once the translation models are known",
						120_000,
					);
					await page.getByTestId("captions-replace").check();
					// the translate job is posted only after the transcription job finishes, which takes longer under load than
					// the page's 10 s default: this raises the bound of a wait that already waited for the app, to 120 s
					const sent = page.waitForRequest(
						(r) =>
							r.method() === "POST" &&
							r.url().endsWith(`/api/projects/${id}/jobs`) &&
							r.postDataJSON()?.type === "captions.translate",
						{ timeout: 120_000 },
					);
					await page.getByTestId("captions-generate").click();
					const payload = (await sent).postDataJSON();
					assert.equal(
						payload.params.from,
						"en",
						"translation keeps the chosen source language",
					);
					assert.equal(payload.params.language, "ko");
					const result = await wait(
						(s) => texts(s.doc, "자막 ko").length > 0,
						"translated Korean subtitles",
						30_000,
					);
					assert.ok(
						texts(result.doc, "자막 ko").every((s) =>
							String(assetOf(result.doc, s)?.props.text).startsWith("[ko]"),
						),
					);
					return "English source language passed to the fake translation provider; Korean subtitle track created";
				},
			},
		],
	});
}
