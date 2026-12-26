// The timeline menu made CapCut식 (#1168), driven through the screen: a real daemon serves the built app and a real
// headless Chromium works a blank project with a three-cut clip (black, white, blue, with a tone), a tone on an audio
// track and a text. The menus of a video, an audio and a text segment and of the empty area (groups, separators,
// submenus, switched-off items with their reason, shortcuts), opened by the right button or Shift+F10, kept inside the
// window and worked by keys; then every item that changes the document, each one history entry read from the daemon.
// timeline-menu.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	addTextButton,
	createProject,
	importAndInsert,
	keepWideArrangement,
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { ffmpeg } from "./music-stage-scenario.ts";

export interface TimelineMenuScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

/** The observed CapCut menus in Fishcut's words: item ids in order, `|` for a separator. */
export const VIDEO_MENU =
	"editpilot | copy cut copy-attributes paste-attributes delete | edit generate-video ai-edit ai-expand split-cuts transcript voice extract-audio sync | compound multicam save-preset group ungroup | export-segment disable trim replace relink reveal | speed-effect value-graph range render";
export const AUDIO_MENU =
	"generate-video editpilot | copy cut copy-attributes paste-attributes delete | transcript voice sync | compound multicam save-preset group ungroup | disable relink reveal | range";
export const TEXT_MENU =
	"editpilot | copy cut copy-attributes paste-attributes delete | sync | compound multicam save-preset group ungroup | disable | value-graph range";
export const EMPTY_MENU = "close-gap close-gaps | select | paste range render";

/** A clip of three cuts (black, white, blue, 1 s each, 9:16) with a tone. */
function threeCuts(out: string, colours = ["black", "white", "blue"]): string {
	const inputs = colours.flatMap((c) => [
		"-f",
		"lavfi",
		"-i",
		`color=c=${c}:s=360x640:r=30:d=1`,
	]);
	return ffmpeg(out, [
		...inputs,
		"-f",
		"lavfi",
		"-i",
		`sine=frequency=440:duration=${colours.length}`,
		"-filter_complex",
		`${colours.map((_, i) => `[${i}:v]`).join("")}concat=n=${colours.length}:v=1:a=0[v]`,
		"-map",
		"[v]",
		"-map",
		`${colours.length}:a`,
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
	]);
}

const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const ofKind = (doc: VideoDocument, kind: string) =>
	doc.tracks
		.flatMap((t) => t.segments)
		.filter(
			(s) =>
				(doc.assets.find((a) => a.id === s.asset_id)?.kind ?? s.kind) === kind,
		)
		.sort((a, b) => a.at_us - b.at_us);
const trackOf = (doc: VideoDocument, id: string) =>
	doc.tracks.find((t) => t.segments.some((s) => s.id === id));
const entries = (s: Snapshot) => s.project.undo.length;

export async function runTimelineMenuScenario(
	o: TimelineMenuScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const clip = threeCuts(join(o.workDir, "three.mp4"));
	const other = threeCuts(join(o.workDir, "red.mp4"), ["red", "red"]);
	const tone = ffmpeg(join(o.workDir, "tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:duration=4",
	]);
	let id = "";
	let videoId = "";
	let toneId = "";
	let textId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms = 8000,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const segOf = (s: Snapshot, sid: string) =>
		segments(s.doc).find((x) => x.id === sid);
	const playheadUs = async (ctx: StepContext) =>
		Number(await ctx.page.getByTestId("playhead").getAttribute("data-time-us"));
	const seek = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		await ctx.page.mouse.click(
			ruler.x + (us / 1e6) * (await pxPerSecond(ctx.page)) + 1,
			ruler.y + ruler.height / 2,
		);
		await until(
			async () => Math.abs((await playheadUs(ctx)) - us) < 70_000,
			`the playhead at ${us} µs`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const timelineRight = (ctx: StepContext) =>
		ctx.page
			.getByTestId("timeline")
			.evaluate((el) => el.getBoundingClientRect().right - 4);
	const menu = (ctx: StepContext) => ctx.page.getByTestId("context-menu");
	/** Right-click a segment (at a share of its width) and wait for its menu. */
	const openOn = async (ctx: StepContext, segmentId: string, at = 0.5) => {
		await settledScreen(ctx.page, ctx.daemon, id);
		const right = await timelineRight(ctx);
		let box = await seg(ctx.page, segmentId).boundingBox();
		assert.ok(box, `${segmentId} has a box`);
		if (box.x + box.width * at > right) {
			// the whole timeline on screen
			await ctx.page.getByTestId("zoom-fit").click();
			box = await seg(ctx.page, segmentId).boundingBox();
			assert.ok(
				box && box.x + box.width * at < right,
				`${segmentId} on screen`,
			);
		}
		await ctx.page.mouse.click(box.x + box.width * at, box.y + box.height - 6, {
			button: "right",
		});
		await menu(ctx).waitFor();
	};
	/** Right-click the empty area of a track row at a timeline time (zoomed out until that time is on screen). */
	const openEmpty = async (ctx: StepContext, trackId: string, us: number) => {
		await settledScreen(ctx.page, ctx.daemon, id);
		const lane = ctx.page.locator(`.tl-lane[data-track-id="${trackId}"]`);
		const right = await timelineRight(ctx);
		let x = 0;
		for (let i = 0; i < 8; i++) {
			const box = await lane.boundingBox();
			assert.ok(box, `lane ${trackId}`);
			x = box.x + (us / 1e6) * (await pxPerSecond(ctx.page));
			if (x < right) break;
			await ctx.page.getByTestId("zoom-out").click();
		}
		const box = await lane.boundingBox();
		assert.ok(box && x < right, `${us} µs on screen`);
		await ctx.page.mouse.click(x, box.y + box.height / 2, { button: "right" });
		await menu(ctx).waitFor();
	};
	/** The item ids of an open menu in order, `|` for each separator. */
	const ids = (ctx: StepContext, testId = "context-menu") =>
		ctx.page.getByTestId(testId).evaluate((el) =>
			Array.from(el.children)
				.map((c) =>
					c.tagName === "HR"
						? "|"
						: (c.getAttribute("data-testid") ?? "").replace("menu-item-", ""),
				)
				.join(" "),
		);
	/** Escape until the menu is gone (each Escape closes the list that has the focus, a submenu first). */
	const closeMenu = async (ctx: StepContext) => {
		for (let i = 0; i < 3 && (await menu(ctx).count()); i++)
			await ctx.page.keyboard.press("Escape");
		await menu(ctx).waitFor({ state: "detached" });
	};
	const item = (ctx: StepContext, itemId: string) =>
		ctx.page.getByTestId(`menu-item-${itemId}`);
	const isOff = async (ctx: StepContext, itemId: string) =>
		(await item(ctx, itemId).getAttribute("aria-disabled")) === "true";
	/** Pick an item, through its parent's submenu when given. */
	const pick = async (ctx: StepContext, itemId: string, parent?: string) => {
		if (parent) {
			await item(ctx, parent).hover();
			await ctx.page.getByTestId(`context-menu-${parent}`).waitFor();
		}
		await item(ctx, itemId).click();
		await menu(ctx).waitFor({ state: "detached" });
	};
	const oneMore = async (
		ctx: StepContext,
		before: number,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms = 8000,
	) => {
		const s = await wait(
			ctx,
			(x) => entries(x) === before + 1 && ok(x),
			what,
			ms,
		);
		return s;
	};

	return runScenario({
		name: "timeline-menu",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await keepWideArrangement(ctx.page);
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [clip, tone]);
					await wait(
						ctx,
						(x) =>
							ofKind(x.doc, "video").length === 1 &&
							ofKind(x.doc, "audio").length === 1,
						"the clip on the main track and the tone on an audio track",
					);
					await addTextButton(ctx.page);
					const s = await wait(
						ctx,
						(x) => ofKind(x.doc, "text").length === 1,
						"a text",
					);
					videoId = ofKind(s.doc, "video")[0]?.id ?? "";
					toneId = ofKind(s.doc, "audio")[0]?.id ?? "";
					textId = ofKind(s.doc, "text")[0]?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					return `video ${videoId}, tone ${toneId}, text ${textId}`;
				},
			},
			{
				id: "timeline-menu",
				async run(ctx) {
					// the video segment's menu: CapCut's groups and order, its submenus, the switched-off items
					await openOn(ctx, videoId);
					assert.equal(await ids(ctx), VIDEO_MENU);
					assert.ok(await isOff(ctx, "editpilot"));
					const agentHint =
						(await item(ctx, "editpilot").getAttribute("title")) ?? "";
					assert.match(agentHint, /AI 작업실/);
					assert.match(agentHint, /Claude Code/);
					assert.ok(
						await isOff(ctx, "paste-attributes"),
						"특성 붙여넣기 is off before 특성 복사",
					);
					assert.ok(!(await isOff(ctx, "copy")));
					assert.match(
						await item(ctx, "copy").innerText(),
						/복사\s*⌘C|복사\s*Ctrl\+C/,
					);
					await item(ctx, "edit").hover();
					assert.equal(
						await ids(ctx, "context-menu-edit"),
						"freeze reverse mirror rotate crop",
					);
					await item(ctx, "voice").hover();
					assert.equal(
						await ids(ctx, "context-menu-voice"),
						"voice-none voice-remove voice-keep",
					);
					assert.ok(await isOff(ctx, "voice-remove"));
					await item(ctx, "range").hover();
					assert.equal(
						await ids(ctx, "context-menu-range"),
						"range-segment range-clear",
					);
					await item(ctx, "render").hover();
					assert.equal(
						await ids(ctx, "context-menu-render"),
						"render-all render-in render-out render-cache",
					);
					for (const r of [
						"render-all",
						"render-in",
						"render-out",
						"render-cache",
					])
						assert.ok(await isOff(ctx, r), `${r} is off (no render cache)`);
					// keys: the first item has the focus, arrows skip what is off, Right opens a submenu, Left closes it
					await closeMenu(ctx);
					await openOn(ctx, videoId);
					const focused = () =>
						ctx.page.evaluate(() =>
							document.activeElement?.getAttribute("data-testid"),
						);
					assert.equal(await focused(), "menu-item-copy");
					await ctx.page.keyboard.press("ArrowDown");
					assert.equal(await focused(), "menu-item-cut");
					await ctx.page.keyboard.press("ArrowDown");
					await ctx.page.keyboard.press("ArrowDown");
					assert.equal(
						await focused(),
						"menu-item-delete",
						"특성 붙여넣기 (off) is skipped",
					);
					await ctx.page.keyboard.press("ArrowDown");
					assert.equal(await focused(), "menu-item-edit");
					await ctx.page.keyboard.press("ArrowRight");
					await ctx.page.getByTestId("context-menu-edit").waitFor();
					assert.equal(await focused(), "menu-item-freeze");
					await ctx.page.keyboard.press("ArrowLeft");
					await ctx.page
						.getByTestId("context-menu-edit")
						.waitFor({ state: "detached" });
					assert.equal(await focused(), "menu-item-edit");
					await ctx.page.keyboard.press("Escape");
					await menu(ctx).waitFor({ state: "detached" });
					// Shift+F10 on a focused segment opens its menu at the segment
					await seg(ctx.page, toneId).focus();
					await ctx.page.keyboard.press("Shift+F10");
					await menu(ctx).waitFor();
					assert.equal(await ids(ctx), AUDIO_MENU);
					await closeMenu(ctx);
					await openOn(ctx, textId);
					assert.equal(await ids(ctx), TEXT_MENU);
					await closeMenu(ctx);
					// the empty area, at the timeline's right edge (the window's, less the island margin, #1728): the menu and
					// its submenu stay inside the window
					const s = await snap(ctx);
					const audioTrack = trackOf(s.doc, toneId)?.id ?? "";
					const lane = await ctx.page
						.locator(`.tl-lane[data-track-id="${audioTrack}"]`)
						.boundingBox();
					const panel = await ctx.page.getByTestId("timeline").boundingBox();
					assert.ok(lane && panel);
					await ctx.page.mouse.click(
						panel.x + panel.width - 3,
						lane.y + lane.height / 2,
						{ button: "right" },
					);
					await menu(ctx).waitFor();
					assert.equal(await ids(ctx), EMPTY_MENU);
					assert.ok(await isOff(ctx, "paste"), "붙여넣기 is off before 복사");
					assert.ok(
						await isOff(ctx, "close-gap"),
						"no gap after the last segment",
					);
					const box = await menu(ctx).boundingBox();
					assert.ok(
						box &&
							box.x >= 0 &&
							box.x + box.width <= 1440 &&
							box.y + box.height <= 900,
					);
					await item(ctx, "range").hover();
					const sub = ctx.page.getByTestId("context-menu-range");
					await sub.waitFor();
					assert.equal(await sub.getAttribute("data-side"), "left");
					const subBox = await sub.boundingBox();
					assert.ok(subBox && subBox.x >= 0 && subBox.x + subBox.width <= 1440);
					await closeMenu(ctx);
					// 범위: 조각으로 범위 정하기 from the menu and Shift+X, 범위 지우기 from the empty area
					await openOn(ctx, videoId);
					await pick(ctx, "range-segment", "range");
					const band = ctx.page.getByTestId("timeline-range");
					await band.waitFor();
					const v = segOf(s, videoId) as Segment;
					assert.equal(Number(await band.getAttribute("data-in-us")), v.at_us);
					assert.equal(
						Number(await band.getAttribute("data-out-us")),
						v.at_us + v.duration_us,
					);
					await seg(ctx.page, textId).click();
					await ctx.page.mouse.move(5, 5);
					await ctx.page.keyboard.press("Shift+X");
					const t = segOf(s, textId) as Segment;
					await until(
						async () =>
							Number(await band.getAttribute("data-out-us")) ===
							t.at_us + t.duration_us,
						"Shift+X sets the range to the text",
					);
					await openEmpty(ctx, trackOf(s.doc, videoId)?.id ?? "", 3_500_000);
					await item(ctx, "range").hover();
					await ctx.page.getByTestId("context-menu-range").waitFor();
					assert.ok(
						!(await isOff(ctx, "range-segment")),
						"the empty area's 조각으로 범위 정하기 takes the selected text",
					);
					await pick(ctx, "range-clear", "range");
					await band.waitFor({ state: "detached" });
					assert.equal(
						entries(await snap(ctx)),
						entries(s),
						"the menus and 범위 change no document",
					);
					return "video, audio, text and empty menus in CapCut's order; keys, Shift+F10, kept in the window; 범위";
				},
			},
			{
				id: "timeline-menu-transform",
				async run(ctx) {
					const before = entries(await snap(ctx));
					await openOn(ctx, videoId);
					await pick(ctx, "mirror", "edit");
					await oneMore(
						ctx,
						before,
						(x) => segOf(x, videoId)?.props.flip_x === true,
						"좌우 반전",
					);
					await openOn(ctx, videoId);
					await pick(ctx, "rotate", "edit");
					await oneMore(
						ctx,
						before + 1,
						(x) => segOf(x, videoId)?.props.rotation === 90,
						"회전 90°",
					);
					await openOn(ctx, videoId);
					await item(ctx, "edit").hover();
					assert.equal(
						await item(ctx, "mirror").getAttribute("aria-checked"),
						"true",
					);
					await closeMenu(ctx);
					return "좌우 반전 (checked after) and 회전 90°, one entry each";
				},
			},
			{
				id: "timeline-menu-attributes",
				async run(ctx) {
					const before = await snap(ctx);
					const content = before.doc.assets.find(
						(a) => a.id === segOf(before, textId)?.asset_id,
					)?.props.text;
					await openOn(ctx, videoId);
					await pick(ctx, "copy-attributes");
					await openOn(ctx, textId);
					assert.ok(!(await isOff(ctx, "paste-attributes")));
					await pick(ctx, "paste-attributes");
					const s = await oneMore(
						ctx,
						entries(before),
						(x) =>
							segOf(x, textId)?.props.rotation === 90 &&
							segOf(x, textId)?.props.flip_x === true,
						"the video's looks on the text",
					);
					const text = s.doc.assets.find(
						(a) => a.id === segOf(s, textId)?.asset_id,
					)?.props.text;
					assert.equal(text, content, "the text content stays");
					return "특성 복사 on the video, 특성 붙여넣기 on the text: rotation and mirror, content kept, one entry";
				},
			},
			{
				id: "timeline-menu-clipboard",
				async run(ctx) {
					const s0 = await snap(ctx);
					const textTrack = trackOf(s0.doc, textId)?.id ?? "";
					// Cmd+C on the selected text, then Ctrl+V at the playhead (4 s): the menu draws ⌘ as Ctrl off a Mac, so
					// the clipboard keys take either (menuKeyOf); one entry, the copy selected
					await seg(ctx.page, textId).click();
					await ctx.page.mouse.move(5, 5);
					await ctx.page.keyboard.press("Meta+C");
					await seek(ctx, 4_000_000);
					await ctx.page.keyboard.press("Control+V");
					const s1 = await oneMore(
						ctx,
						entries(s0),
						(x) => ofKind(x.doc, "text").length === 2,
						"Ctrl+V",
					);
					const copy = ofKind(s1.doc, "text").find(
						(x) => x.id !== textId,
					) as Segment;
					assert.ok(
						Math.abs(copy.at_us - 4_000_000) < 70_000,
						`the copy at ${copy.at_us}`,
					);
					assert.equal(trackOf(s1.doc, copy.id)?.id, textTrack);
					assert.equal(copy.props.rotation, 90, "the copy keeps the looks");
					// 잘라내기 from the menu, then 붙여넣기 in the empty area of the text row at 6 s
					await openOn(ctx, copy.id);
					await pick(ctx, "cut");
					await oneMore(
						ctx,
						entries(s1),
						(x) => ofKind(x.doc, "text").length === 1,
						"잘라내기",
					);
					await openEmpty(ctx, textTrack, 6_000_000);
					assert.ok(!(await isOff(ctx, "paste")));
					await pick(ctx, "paste");
					const s3 = await oneMore(
						ctx,
						entries(s1) + 1,
						(x) => ofKind(x.doc, "text").length === 2,
						"붙여넣기 in the empty area",
					);
					const pasted = ofKind(s3.doc, "text")[1] as Segment;
					assert.ok(
						Math.abs(pasted.at_us - 6_000_000) < 70_000,
						`pasted at ${pasted.at_us}`,
					);
					return "Cmd+C / Ctrl+V at the playhead, 잘라내기, 붙여넣기 at the pointer in the empty area, one entry each";
				},
			},
			{
				id: "timeline-menu-gaps",
				async run(ctx) {
					const s0 = await snap(ctx);
					const textTrack = trackOf(s0.doc, textId)?.id ?? "";
					const [first, second] = ofKind(s0.doc, "text") as [Segment, Segment];
					const gapMid = (first.at_us + first.duration_us + second.at_us) / 2;
					await openEmpty(ctx, textTrack, gapMid);
					assert.ok(!(await isOff(ctx, "close-gap")));
					await pick(ctx, "close-gap");
					const s1 = await oneMore(
						ctx,
						entries(s0),
						(x) =>
							segOf(x, second.id)?.at_us === first.at_us + first.duration_us,
						"틈 닫기",
					);
					// two new gaps: the copy pasted twice further right, then 모든 틈 닫기 from after the last segment
					const end = first.at_us + first.duration_us + second.duration_us;
					await openEmpty(ctx, textTrack, end + 2_000_000);
					await pick(ctx, "paste");
					await openEmpty(
						ctx,
						textTrack,
						end + 2_000_000 + second.duration_us + 2_000_000,
					);
					await pick(ctx, "paste");
					const s2 = await wait(
						ctx,
						(x) =>
							entries(x) === entries(s1) + 2 &&
							ofKind(x.doc, "text").length === 4,
						"two more texts with gaps",
					);
					const last = ofKind(s2.doc, "text").at(-1) as Segment;
					await openEmpty(
						ctx,
						textTrack,
						last.at_us + last.duration_us + 500_000,
					);
					assert.ok(
						await isOff(ctx, "close-gap"),
						"no gap after the last segment",
					);
					await pick(ctx, "close-gaps");
					await oneMore(
						ctx,
						entries(s2),
						(x) => {
							const t = ofKind(x.doc, "text");
							return t.every(
								(s, i) =>
									i === 0 ||
									s.at_us ===
										(t[i - 1] as Segment).at_us +
											(t[i - 1] as Segment).duration_us,
							);
						},
						"모든 틈 닫기",
					);
					await ctx.page.getByTestId("zoom-fit").click();
					return "틈 닫기 at the pointer and 모든 틈 닫기 on the text row, one entry each";
				},
			},
			{
				id: "timeline-menu-disable",
				async run(ctx) {
					const s0 = await snap(ctx);
					await seg(ctx.page, toneId).click();
					await ctx.page.mouse.move(5, 5);
					await ctx.page.keyboard.press("v");
					await oneMore(
						ctx,
						entries(s0),
						(x) => segOf(x, toneId)?.disabled === true,
						"V turns the tone off",
					);
					await until(
						async () =>
							(await seg(ctx.page, toneId).getAttribute("data-disabled")) ===
							"true",
						"the tone dimmed",
					);
					await openOn(ctx, toneId);
					assert.match(await item(ctx, "disable").innerText(), /조각 켜기/);
					await pick(ctx, "disable");
					await oneMore(
						ctx,
						entries(s0) + 1,
						(x) => segOf(x, toneId)?.disabled === undefined,
						"조각 켜기",
					);
					return "V and the menu turn the tone off (dimmed) and on, one entry each";
				},
			},
			{
				id: "timeline-menu-extract-audio",
				async run(ctx) {
					const s0 = await snap(ctx);
					await openOn(ctx, videoId);
					await pick(ctx, "extract-audio");
					const s = await oneMore(
						ctx,
						entries(s0),
						(x) => ofKind(x.doc, "audio").length === 2,
						"오디오 추출",
					);
					const v = segOf(s, videoId) as Segment;
					const sound = ofKind(s.doc, "audio").find(
						(x) => x.id !== toneId,
					) as Segment;
					assert.deepEqual(
						[sound.at_us, sound.duration_us, sound.source],
						[v.at_us, v.duration_us, v.source],
					);
					assert.equal(v.props.volume, 0);
					return "오디오 추출: the clip's sound on an audio track at the same time and range, the clip at volume 0";
				},
			},
			{
				id: "timeline-menu-crop",
				async run(ctx) {
					const s0 = await snap(ctx);
					await openOn(ctx, videoId);
					await pick(ctx, "crop", "edit");
					await ctx.page.getByTestId("crop-dialog").waitFor();
					await ctx.page.getByTestId("crop-left").focus();
					for (let i = 0; i < 10; i++)
						await ctx.page.keyboard.press("ArrowRight");
					await ctx.page.getByTestId("crop-ok").click();
					await ctx.page
						.getByTestId("crop-dialog")
						.waitFor({ state: "detached" });
					await oneMore(
						ctx,
						entries(s0),
						(x) => segOf(x, videoId)?.props.crop_left === 0.1,
						"화면 자르기 10%",
					);
					return "화면 자르기 window: the left edge to 10%, 확인 is one entry";
				},
			},
			{
				id: "timeline-menu-split-cuts",
				async run(ctx) {
					const s0 = await snap(ctx);
					await openOn(ctx, videoId);
					await pick(ctx, "split-cuts");
					const s = await oneMore(
						ctx,
						entries(s0),
						(x) => ofKind(x.doc, "video").length === 3,
						"편집점으로 나누기",
						30_000,
					);
					const starts = ofKind(s.doc, "video").map((x) =>
						Math.round(x.at_us / 100_000),
					);
					assert.deepEqual(starts, [0, 10, 20]);
					return "편집점으로 나누기: the clip in three at its two cut changes, one entry";
				},
			},
			{
				id: "timeline-menu-freeze",
				async run(ctx) {
					const s0 = await snap(ctx);
					const first = ofKind(s0.doc, "video")[0] as Segment;
					await seek(ctx, 500_000);
					await openOn(ctx, first.id, 0.2);
					await pick(ctx, "freeze", "edit");
					const s = await oneMore(
						ctx,
						entries(s0),
						(x) => ofKind(x.doc, "image").length === 1,
						"정지 화면",
						30_000,
					);
					const still = ofKind(s.doc, "image")[0] as Segment;
					assert.ok(
						Math.abs(still.at_us - 500_000) < 70_000,
						`the picture at ${still.at_us}`,
					);
					assert.equal(still.duration_us, 3_000_000);
					assert.equal(
						trackOf(s.doc, still.id)?.id,
						trackOf(s.doc, first.id)?.id,
					);
					return "정지 화면 at the playhead: a 3 s picture on the main track, the rest pushed, one entry";
				},
			},
			{
				id: "timeline-menu-reverse",
				async run(ctx) {
					const s0 = await snap(ctx);
					const last = ofKind(s0.doc, "video").at(-1) as Segment;
					await openOn(ctx, last.id);
					await pick(ctx, "reverse", "edit");
					const s1 = await oneMore(
						ctx,
						entries(s0),
						(x) =>
							x.doc.assets.find((a) => a.id === segOf(x, last.id)?.asset_id)
								?.provenance?.provider === "fishcut.reverse",
						"거꾸로 재생",
						60_000,
					);
					await openOn(ctx, last.id);
					await item(ctx, "edit").hover();
					assert.equal(
						await item(ctx, "reverse").getAttribute("aria-checked"),
						"true",
					);
					await pick(ctx, "reverse");
					await oneMore(
						ctx,
						entries(s1),
						(x) => segOf(x, last.id)?.asset_id === last.asset_id,
						"back to the original",
						30_000,
					);
					return "거꾸로 재생 plays the reversed file (checked after), again goes back; one entry each";
				},
			},
			{
				id: "timeline-menu-trim-replace",
				async run(ctx) {
					const s0 = await snap(ctx);
					const last = ofKind(s0.doc, "video").at(-1) as Segment;
					await openOn(ctx, last.id);
					await pick(ctx, "trim");
					await ctx.page.getByTestId("trim-dialog").waitFor();
					await ctx.page.getByTestId("trim-from").fill("2.2");
					await ctx.page.getByTestId("trim-to").fill("2.8");
					await ctx.page.getByTestId("trim-ok").click();
					const s1 = await oneMore(
						ctx,
						entries(s0),
						(x) =>
							segOf(x, last.id)?.source?.in_us === 2_200_000 &&
							segOf(x, last.id)?.source?.out_us === 2_800_000,
						"조각 다듬기",
					);
					await openOn(ctx, last.id);
					const chooser = ctx.page.waitForEvent("filechooser");
					await pick(ctx, "replace");
					await (await chooser).setFiles(other);
					await oneMore(
						ctx,
						entries(s1),
						(x) =>
							x.doc.assets.find((a) => a.id === segOf(x, last.id)?.asset_id)
								?.name === "red.mp4" && segOf(x, last.id)?.source?.in_us === 0,
						"조각 교체",
					);
					return "조각 다듬기 sets the file range; 조각 교체 plays red.mp4 from its start; one entry each";
				},
			},
			{
				id: "timeline-menu-export-segment",
				async run(ctx) {
					const s0 = await snap(ctx);
					const first = ofKind(s0.doc, "video")[0] as Segment;
					await openOn(ctx, first.id);
					await pick(ctx, "export-segment");
					await ctx.page.getByTestId("export-dialog").waitFor();
					await ctx.page.getByTestId("export-only").waitFor();
					const request = ctx.page.waitForRequest(
						(r) => r.url().endsWith("/jobs") && r.method() === "POST",
					);
					await ctx.page.getByTestId("export-start").click();
					const body = (await request).postDataJSON() as {
						type: string;
						params: { segment_id?: string; cover_us?: number };
					};
					assert.equal(body.type, "export.render");
					assert.equal(body.params.segment_id, first.id);
					assert.equal(typeof body.params.cover_us, "number");
					assert.ok(
						(body.params.cover_us ?? -1) >= 0 &&
							(body.params.cover_us ?? Infinity) < first.duration_us,
					);
					await ctx.page
						.getByTestId("export-stop")
						.click()
						.catch(() => {});
					return "고른 조각 내보내기 opens the export window marked 고른 조각만 and sends segment_id";
				},
			},
		],
	});
}
