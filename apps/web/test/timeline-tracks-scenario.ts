// The CapCut식 timeline rows (#947 R7, docs/editor-structure.md 9): a real daemon serves the built app and a real
// headless Chromium works a letterbox frame project with many tracks. Rows take their height by kind from one table
// (main tall, audio medium, frame decoration thin) and follow the ruler and drop strip; the 트랙 설정
// panel picks 낮게, 기본 or 높게 for all of them, which is a view preference on this device (it survives a reload and
// never touches the document or the history). With more rows than fit, the track area scrolls vertically and opens
// at the bottom, where the main track is. Track heads are icons first: lock, hide (picture tracks), mute (tracks with
// sound) and a ... menu with layer order and the track settings; the names can be turned off. Judgements read the
// daemon's document; timeline-tracks.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Track, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	HEAD_WIDTH,
	HEAD_WIDTH_ICONS,
} from "../src/widgets/timeline/lib/scale.ts";
import {
	TRACK_HEIGHTS,
	type TrackHeightStep,
	trackClass,
} from "../src/widgets/timeline/lib/track-height.ts";
import {
	addTextButton,
	createProject,
	importAndInsert,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface TimelineTracksScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const trackOf = (doc: VideoDocument, id: string): Track | undefined =>
	doc.tracks.find((t) => t.id === id);

export async function runTimelineTracksScenario(
	o: TimelineTracksScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const picture = ffmpeg(join(o.workDir, "screen.png"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x3366cc:s=320x240",
		"-frames:v",
		"1",
	]);
	const tone = ffmpeg(join(o.workDir, "tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=2",
	]);
	let id = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what);
	const timeline = (ctx: StepContext) => ctx.page.getByTestId("timeline");
	/** Each track row's id, height class and drawn height, top to bottom. */
	const rows = (ctx: StepContext) =>
		ctx.page.locator(".tl-row[data-track-id]").evaluateAll((els) =>
			els.map((e) => ({
				id: (e as HTMLElement).dataset.trackId ?? "",
				cls: (e as HTMLElement).dataset.heightClass ?? "",
				height: Math.round(e.getBoundingClientRect().height),
			})),
		);
	/** Every row is as tall as the table says for its kind at `step`, and its kind matches the track's. */
	const heightsAre = async (ctx: StepContext, step: TrackHeightStep) => {
		const doc = (await snap(ctx)).doc;
		const shown = await rows(ctx);
		assert.equal(shown.length, doc.tracks.length, "one row per track");
		for (const r of shown) {
			const track = trackOf(doc, r.id);
			assert.ok(track, `row ${r.id} has a track`);
			const cls = trackClass(track);
			assert.equal(r.cls, cls, `${r.id} is ${cls}`);
			assert.equal(r.height, TRACK_HEIGHTS[step][cls], `${r.id} at ${step}`);
		}
		return shown;
	};
	const scrollOf = (ctx: StepContext) =>
		ctx.page.locator(".tl-scroll").evaluate((el) => ({
			content: el.scrollHeight,
			view: el.clientHeight,
			top: el.scrollTop,
		}));
	const pickStep = async (ctx: StepContext, step: TrackHeightStep) => {
		const settings = ctx.page.getByTestId("track-settings");
		await settings.click();
		// The scroll that a pick causes can close this panel at once, so neither its radio (`.check()` waits for it) nor
		// the panel is there to rely on: wait for the timeline to take the step (#2675).
		await ctx.page.getByTestId(`track-height-${step}`).click();
		await ctx.page
			.locator(`[data-testid="timeline"][data-track-height="${step}"]`)
			.waitFor();
		// that scroll event is a frame away; an Escape with no panel left would clear the selection instead
		await ctx.page.evaluate(
			() =>
				new Promise((done) =>
					requestAnimationFrame(() => requestAnimationFrame(done)),
				),
		);
		if ((await settings.getAttribute("aria-expanded")) === "true")
			await ctx.page.keyboard.press("Escape");
		assert.equal(await timeline(ctx).getAttribute("data-track-height"), step);
	};
	/**
	 * The head column is `width` wide (scale.ts headWidth): every head, the ruler's start and every head button sit
	 * inside it, and the lanes start right after it.
	 */
	const headColumnIs = async (ctx: StepContext, width: number) => {
		assert.equal(
			await timeline(ctx).getAttribute("data-head-width"),
			String(width),
		);
		await ctx.page.locator(".tl-scroll").evaluate((el) => {
			el.scrollLeft = 0;
		});
		const scroll = await ctx.page.locator(".tl-scroll").boundingBox();
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(scroll && ruler);
		assert.ok(
			Math.abs(ruler.x - scroll.x - width) <= 1,
			`the lanes start at ${ruler.x - scroll.x}, not ${width}`,
		);
		const heads = await ctx.page
			.locator(".tl-row[data-track-id] .tl-head")
			.evaluateAll((els) =>
				els.map((h) => {
					const box = h.getBoundingClientRect();
					const right = Math.max(
						...[...h.querySelectorAll("button")].map(
							(b) => b.getBoundingClientRect().right,
						),
					);
					return { width: box.width, room: box.right - right };
				}),
			);
		for (const h of heads) {
			assert.ok(Math.abs(h.width - width) <= 1, `a head is ${h.width}px`);
			assert.ok(h.room >= 0, `a head button sticks out by ${-h.room}px`);
		}
	};
	const timelineShot = async (ctx: StepContext, name: string) => {
		await ctx.page
			.locator(".workspace-timeline")
			.screenshot({ path: join(o.outDir, name) });
	};

	return runScenario({
		name: "timeline-tracks",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "track-heights",
				async run(ctx) {
					const made = await createProject(ctx, "letterbox");
					id = made.id;
					await importAndInsert(ctx.page, [picture]);
					await importAndInsert(ctx.page, [tone]);
					await addTextButton(ctx.page);
					const s = await wait(
						ctx,
						(x) =>
							x.doc.tracks.some(
								(t) => t.type === "audio" && t.segments.length > 0,
							) && x.doc.tracks.some((t) => t.main && t.segments.length > 0),
						"the picture, the tone and the text",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"default",
					);
					assert.equal(
						await ctx.page.locator('[data-testid^="frame-group"]').count(),
						0,
						"no folded group of the frame's tracks",
					);
					const shown = await heightsAre(ctx, "default");
					const kinds = new Set(shown.map((r) => r.cls));
					assert.deepEqual(
						[...kinds].sort(),
						["audio", "main", "thin"],
						"all three height classes show",
					);
					const main = shown.find((r) => r.cls === "main");
					const thin = shown.find((r) => r.cls === "thin");
					const audio = shown.find((r) => r.cls === "audio");
					assert.ok(main && thin && audio);
					assert.ok(main.height > audio.height && audio.height > thin.height);
					// CapCut식 (#1144, replaces #1012's "every row fits without scrolling"): rows taller than the timeline
					// scroll vertically; it opens at the bottom with the main track in view, and the ruler stays put
					const sc = await scrollOf(ctx);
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
					if (sc.content > sc.view + 1) {
						const ruler0 = await ctx.page
							.getByTestId("timeline-ruler")
							.boundingBox();
						await ctx.page.locator(".tl-scroll").evaluate((el) => {
							el.scrollTop = 0;
						});
						const ruler1 = await ctx.page
							.getByTestId("timeline-ruler")
							.boundingBox();
						assert.ok(
							ruler0 && ruler1 && Math.abs(ruler0.y - ruler1.y) <= 1,
							"the ruler stays put while the rows scroll",
						);
						await ctx.page.locator(".tl-scroll").evaluate((el) => {
							el.scrollTop = el.scrollHeight;
						});
					}
					// Frame projects may keep the insertion strip between decorative tracks and the first editable picture.
					// The first drop region still precedes the top timeline track.
					const room = await ctx.page
						.locator(
							'[data-testid="timeline-room"], [data-testid="new-overlay-drop"]',
						)
						.first()
						.boundingBox();
					const top = await ctx.page
						.locator(".tl-row[data-track-id]")
						.first()
						.boundingBox();
					assert.ok(room && top && room.y + room.height <= top.y + 1);
					return `${s.doc.tracks.length} tracks: main ${main.height}px, audio ${audio.height}px, thin ${thin.height}px; ${sc.content} in ${sc.view}px, room ${Math.round(room.height)}px above`;
				},
			},
			{
				id: "track-height-setting",
				async run(ctx) {
					// more rows: four empty picture tracks (thin), as a person adds them
					for (let i = 0; i < 4; i++) {
						const before = (await snap(ctx)).doc.tracks.length;
						await ctx.page.getByTestId("add-track-visual").click();
						await wait(
							ctx,
							(x) => x.doc.tracks.length === before + 1,
							"a new track",
						);
					}
					await settledScreen(ctx.page, ctx.daemon, id);
					await heightsAre(ctx, "default");
					await timelineShot(ctx, "01-timeline-default.png");
					const s0 = await snap(ctx);
					// 높게: every class grows, the area scrolls and opens at the bottom (the main track shows)
					await pickStep(ctx, "high");
					await heightsAre(ctx, "high");
					const high = await scrollOf(ctx);
					assert.ok(high.content > high.view + 1, "more rows than fit scroll");
					assert.ok(
						Math.abs(high.top + high.view - high.content) <= 1,
						`opens at the bottom (${high.top} + ${high.view} of ${high.content})`,
					);
					const mainId = s0.doc.tracks.find((t) => t.main)?.id ?? "";
					const mainBox = await ctx.page
						.locator(`.tl-row[data-track-id="${mainId}"]`)
						.boundingBox();
					const area = await ctx.page.locator(".tl-scroll").boundingBox();
					assert.ok(mainBox && area);
					assert.ok(
						mainBox.y >= area.y &&
							mainBox.y + mainBox.height <= area.y + area.height + 1,
						"the main track is in view",
					);
					await timelineShot(ctx, "02-timeline-high.png");
					// the top rows are a scroll up
					await ctx.page.locator(".tl-scroll").evaluate((el) => {
						el.scrollTop = 0;
					});
					const firstRow = await ctx.page
						.locator(".tl-row[data-track-id]")
						.first()
						.boundingBox();
					assert.ok(
						firstRow && firstRow.y >= area.y,
						"scrolled up, the top row shows",
					);
					// a view preference: no document change, no history entry
					const s1 = await snap(ctx);
					assert.equal(s1.hash, s0.hash);
					assert.equal(s1.project.undo.length, s0.project.undo.length);
					// it stays on this device: a reload opens at 높게
					await ctx.page.reload();
					await ctx.page.getByTestId("timeline").waitFor();
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"high",
					);
					await heightsAre(ctx, "high");
					// 낮게
					await pickStep(ctx, "low");
					await heightsAre(ctx, "low");
					await timelineShot(ctx, "03-timeline-low.png");
					await pickStep(ctx, "default");
					await heightsAre(ctx, "default");
					await ctx.shot("04-editor-default.png");
					return `${s1.doc.tracks.length} tracks; 높게 scrolls (${high.content} in ${high.view}px, at the bottom, main in view), kept over a reload; 낮게 and 기본; document ${s1.hash.slice(0, 12)} and history unchanged`;
				},
			},
			{
				id: "track-head-icons",
				async run(ctx) {
					const s0 = await snap(ctx);
					const audio = s0.doc.tracks.find(
						(t) => t.type === "audio" && t.segments.length > 0,
					);
					const overlay = s0.doc.tracks.find(
						(t) => t.type === "visual" && !t.main,
					);
					const main = s0.doc.tracks.find((t) => t.main);
					assert.ok(audio && overlay && main);
					const head = (t: Track) =>
						ctx.page.locator(`.tl-row[data-track-id="${t.id}"] .tl-head`);
					// icons only: lock and a ... menu everywhere, hide on picture tracks, mute where there is sound
					assert.equal(
						await head(audio).getByRole("button", { name: "잠그기" }).count(),
						1,
					);
					assert.equal(
						await head(audio)
							.getByRole("button", { name: "소리 끄기" })
							.count(),
						1,
					);
					assert.equal(
						await head(audio).getByRole("button", { name: "숨기기" }).count(),
						0,
					);
					assert.equal(
						await head(overlay).getByRole("button", { name: "숨기기" }).count(),
						1,
					);
					assert.equal(
						await head(overlay)
							.getByRole("button", { name: "소리 끄기" })
							.count(),
						0,
					);
					assert.equal(
						await head(main).getByRole("button", { name: "더 보기" }).count(),
						1,
					);
					// mute: one entry each way, the same track.set the CLI sends
					await ctx.page.getByTestId(`track-mute-${audio.id}`).click();
					const s1 = await wait(
						ctx,
						(x) => trackOf(x.doc, audio.id)?.muted === true,
						"muted",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					assert.equal(s1.project.undo.at(-1)?.label, "트랙 소리 끄기");
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId(`track-mute-${audio.id}`).click();
					await wait(
						ctx,
						(x) => trackOf(x.doc, audio.id)?.muted === false,
						"sound back",
					);
					// hide and lock on a thin picture track
					await ctx.page.getByTestId(`track-hide-${overlay.id}`).click();
					await wait(
						ctx,
						(x) => trackOf(x.doc, overlay.id)?.hidden === true,
						"hidden",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId(`track-hide-${overlay.id}`).click();
					await wait(
						ctx,
						(x) => trackOf(x.doc, overlay.id)?.hidden === false,
						"shown",
					);
					await ctx.page.getByTestId(`track-lock-${overlay.id}`).click();
					await wait(
						ctx,
						(x) => trackOf(x.doc, overlay.id)?.locked === true,
						"locked",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId(`track-lock-${overlay.id}`).click();
					const s2 = await wait(
						ctx,
						(x) => trackOf(x.doc, overlay.id)?.locked === false,
						"unlocked",
					);
					assert.equal(s2.project.undo.length, s0.project.undo.length + 6);
					await settledScreen(ctx.page, ctx.daemon, id);
					// the ... menu by keyboard (#766): Enter opens it with layer order and the settings, Escape closes
					// it and gives the focus back
					const more = ctx.page.getByTestId(`track-menu-${main.id}`);
					await more.focus();
					await ctx.page.keyboard.press("Enter");
					await ctx.page.getByTestId(`layer-up-${main.id}`).waitFor();
					assert.equal(
						await ctx.page.getByTestId("track-settings-panel").count(),
						1,
					);
					await ctx.shot("06-track-menu.png");
					await ctx.page.keyboard.press("Escape");
					// The closing transition may finish after keyup. Wait for removal before checking focus.
					await ctx.page
						.getByTestId(`layer-up-${main.id}`)
						.waitFor({ state: "detached", timeout: 2000 });
					assert.equal(
						await more.evaluate((el) => el === document.activeElement),
						true,
						"the focus is back on the ... button",
					);
					// names off: icons only, the names still in the page for a screen reader; kept over a reload
					const names = await ctx.page
						.locator('[data-testid^="track-label-"]')
						.allTextContents();
					await ctx.page.getByTestId("track-settings").click();
					await ctx.page.getByTestId("track-names").uncheck();
					await ctx.page.keyboard.press("Escape");
					assert.equal(
						await timeline(ctx).getAttribute("data-track-names"),
						"off",
					);
					assert.equal(
						await ctx.page.locator(".tl-head-name b.is-name-off").count(),
						names.length,
					);
					const nameBox = await ctx.page
						.locator('[data-testid^="track-label-"]')
						.first()
						.boundingBox();
					assert.ok(nameBox && nameBox.width <= 1, "the name takes no room");
					// CapCut식: the head column narrows to the icons
					await headColumnIs(ctx, HEAD_WIDTH_ICONS);
					await timelineShot(ctx, "05-timeline-names-off.png");
					await ctx.page.reload();
					await ctx.page.getByTestId("timeline").waitFor();
					assert.equal(
						await timeline(ctx).getAttribute("data-track-names"),
						"off",
					);
					assert.deepEqual(
						await ctx.page
							.locator('[data-testid^="track-label-"]')
							.allTextContents(),
						names,
					);
					await ctx.page.getByTestId("track-settings").click();
					await ctx.page.getByTestId("track-names").check();
					await ctx.page.keyboard.press("Escape");
					assert.equal(
						await timeline(ctx).getAttribute("data-track-names"),
						"on",
					);
					await headColumnIs(ctx, HEAD_WIDTH);
					const s3 = await snap(ctx);
					assert.equal(
						s3.hash,
						s2.hash,
						"the names toggle leaves the document alone",
					);
					return `audio: lock, mute, ...; picture: lock, hide, ...; mute, hide, lock each one entry and back (6 entries); ... menu by keyboard; names off for ${names.length} rows (head ${HEAD_WIDTH} -> ${HEAD_WIDTH_ICONS}px, lanes follow), kept over a reload`;
				},
			},
			{
				id: "track-row-drag",
				async run(ctx) {
					// CapCut식: dragging a row's bottom edge in its head changes 트랙 높이, snapped to the nearest step of
					// the row's kind; the same setting, kept the same way, no document change
					const s0 = await snap(ctx);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"default",
					);
					const thin = s0.doc.tracks.find(
						(t) => t.type === "visual" && !t.main,
					);
					const main = s0.doc.tracks.find((t) => t.main);
					assert.ok(thin && main);
					const dragEdge = async (t: Track, dy: number) => {
						const grip = ctx.page.getByTestId(`track-resize-${t.id}`);
						await grip.scrollIntoViewIfNeeded();
						const box = await grip.boundingBox();
						assert.ok(box, `the bottom edge of ${t.id}`);
						const x = box.x + 20;
						const y = box.y + box.height / 2;
						await ctx.page.mouse.move(x, y);
						await ctx.page.mouse.down();
						await ctx.page.mouse.move(x, y + dy, { steps: 6 });
						await ctx.page.mouse.up();
					};
					// a thin row 22px dragged 6px down: nearest is 높게's 30px
					await dragEdge(thin, 6);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"high",
					);
					await heightsAre(ctx, "high");
					await timelineShot(ctx, "07-timeline-dragged-high.png");
					// the main row 72px dragged 24px up: nearest is 기본's 52px
					await dragEdge(main, -24);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"default",
					);
					await heightsAre(ctx, "default");
					// a thin row dragged 4px up: 18px is 낮게, kept over a reload
					await dragEdge(thin, -4);
					assert.equal(
						await timeline(ctx).getAttribute("data-track-height"),
						"low",
					);
					await ctx.page.reload();
					await ctx.page.getByTestId("timeline").waitFor();
					await settledScreen(ctx.page, ctx.daemon, id);
					await heightsAre(ctx, "low");
					const s1 = await snap(ctx);
					assert.equal(s1.hash, s0.hash, "the document stays the same");
					assert.equal(s1.project.undo.length, s0.project.undo.length);
					await pickStep(ctx, "default");
					return "thin edge +6px -> 높게, main edge -24px -> 기본, thin edge -4px -> 낮게 (kept over a reload); document and history unchanged";
				},
			},
		],
	});
}
