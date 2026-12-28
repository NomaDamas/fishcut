// The media bin through the screen (#1094 R5, docs/editor-structure.md 8): a real daemon serves the built app and a
// real headless Chromium starts an empty project and brings files in the way a person does. The picker puts files
// in the bin only (asset.add, one history entry, the timeline stays empty); a card's + puts the asset on the main
// track (the same asset twice is fine); several picked cards go in together in the order picked, as one entry;
// dragging a card onto the timeline puts it where it was dropped; the delete button is off while a segment uses
// the asset, and once nothing does it takes the asset out of the document (the file stays in the project folder)
// and one undo brings it back. The 오디오 tool tab (#1146) shows the same bin with the sound cards only and its + puts
// the sound on an audio track. Judgements read the daemon's document. media-bin.e2e.test.ts maps the steps to
// feature ids.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	binCards,
	createProject,
	openBin,
	openProject,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface MediaBinScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const allSegments = (doc: VideoDocument) =>
	doc.tracks.flatMap((t) => t.segments);

export async function runMediaBinScenario(
	o: MediaBinScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const picture = ffmpeg(join(o.workDir, "bin-still.tiff"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x3366cc:s=320x240",
		"-frames:v",
		"1",
	]);
	const clip = ffmpeg(join(o.workDir, "bin-clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0xcc6633:s=320x240:d=2:r=30",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
	]);
	const tone = ffmpeg(join(o.workDir, "bin-tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=f=330:d=1.5",
		"-ac",
		"2",
		"-ar",
		"48000",
	]);
	let id = "";
	let projectPath = "";
	let dashboard: StepContext["page"];
	let pictureId = "";
	let clipId = "";
	let toneId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms?: number,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const card = (ctx: StepContext, assetId: string) =>
		ctx.page.getByTestId(`bin-card-${assetId}`);
	/** How many segments use the card's asset, checked against its "추가됨" badge (CapCut-style, #1141). */
	const uses = async (ctx: StepContext, assetId: string, hook = "bin") => {
		const n = Number(
			await ctx.page
				.getByTestId(`${hook}-card-${assetId}`)
				.getAttribute("data-uses"),
		);
		const badge = ctx.page.getByTestId(`${hook}-uses-${assetId}`);
		assert.equal(await badge.count(), n > 0 ? 1 : 0, "추가됨 shows once used");
		if (n > 0) assert.equal(await badge.textContent(), "추가됨");
		return n;
	};
	/** The card menu (right-click): 트랙에 추가, 지우기. */
	const openMenu = async (ctx: StepContext, assetId: string) => {
		await card(ctx, assetId)
			.locator(".bin-card-main")
			.click({ button: "right" });
		await ctx.page.getByTestId("bin-menu").waitFor();
	};
	const assetIdByName = (s: Snapshot, name: string) =>
		s.doc.assets.find((a) => a.name === name)?.id ?? "";

	return runScenario({
		name: "media-bin",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "bin-import",
				async run(ctx) {
					dashboard = ctx.page;
					const made = await createProject(ctx, "");
					id = made.id;
					projectPath = made.path;
					await openBin(ctx.page);
					// the empty bin is one big import area (CapCut-style, #1141): pressing it opens the file picker
					const area = ctx.page.getByTestId("bin-empty");
					const box = await area.boundingBox();
					assert.ok(
						box && box.height > 150,
						`a big import area (${box?.height}px)`,
					);
					assert.match(
						(await area.textContent()) ?? "",
						/가져오기.*동영상, 사진, 오디오 파일을 끌어 놓으세요\.$/,
					);
					// no sentences that explain how to use the screen (#1156): no bin foot without picked cards, no
					// status-bar hint, no frame/ms counter over the preview (its draw time stays as data-draw-ms)
					assert.equal(await ctx.page.getByTestId("bin-foot").count(), 0);
					assert.equal(
						(
							(await ctx.page.locator(".tl-context > span").textContent()) ?? ""
						).trim(),
						"",
					);
					assert.doesNotMatch(
						(await ctx.page.locator(".preview-head").textContent()) ?? "",
						/\d+f,|ms/,
					);
					await ctx.page.waitForFunction(
						() =>
							Number(
								(
									document.querySelector(
										"canvas[data-draw-ms]",
									) as HTMLElement | null
								)?.dataset.drawMs,
							) >= 0,
					);
					const before = await snap(ctx);
					const chooser = ctx.page.waitForEvent("filechooser");
					await area.click();
					const picker = await chooser;
					const accept = (await picker.element().getAttribute("accept"))?.split(
						",",
					);
					assert.ok(accept?.includes(".tiff") && accept.includes(".bmp"));
					await picker.setFiles([picture, clip, tone]);
					const after = await wait(
						ctx,
						(s) => s.doc.assets.filter((a) => a.name).length >= 3,
						"three assets in the document",
						30_000,
					);
					pictureId = assetIdByName(after, "bin-still.tiff");
					clipId = assetIdByName(after, "bin-clip.mp4");
					toneId = assetIdByName(after, "bin-tone.wav");
					assert.ok(pictureId && clipId && toneId, "the three assets");
					assert.equal(
						allSegments(after.doc).length,
						0,
						"importing placed nothing on the timeline",
					);
					assert.equal(
						after.project.undo.length,
						before.project.undo.length + 1,
						"three files are one history entry",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.deepEqual(
						(await binCards(ctx.page)).sort(),
						[pictureId, clipId, toneId].sort(),
					);
					assert.equal(await uses(ctx, pictureId), 0);
					// CapCut-style (#1141): square thumbnails in a grid, the length on the clip and the sound, a waveform
					// for the sound, the new cards come in picked and the foot counts them
					const list = ctx.page.getByTestId("bin-list");
					assert.equal(await list.getAttribute("data-view"), "grid");
					const thumb = await card(ctx, clipId)
						.locator(".bin-thumb")
						.boundingBox();
					assert.ok(
						thumb && Math.abs(thumb.width - thumb.height) < 2,
						`a square thumbnail (${thumb?.width}x${thumb?.height})`,
					);
					assert.equal(
						await ctx.page.getByTestId(`bin-duration-${clipId}`).textContent(),
						"00:02",
					);
					assert.equal(
						await ctx.page.getByTestId(`bin-duration-${pictureId}`).count(),
						0,
						"a picture has no length",
					);
					assert.equal(
						await card(ctx, toneId).locator("canvas").count(),
						1,
						"the sound's waveform",
					);
					for (const a of [pictureId, clipId, toneId])
						assert.equal(
							await card(ctx, a).evaluate((el) =>
								el.classList.contains("is-picked"),
							),
							true,
							`${a} comes in picked`,
						);
					assert.equal(
						await ctx.page.getByTestId("bin-foot").textContent(),
						"3개 항목 선택됨",
					);
					// the + shows on hover only ("트랙에 추가")
					const add = ctx.page.getByTestId(`bin-add-${clipId}`);
					assert.equal(await add.getAttribute("aria-label"), "트랙에 추가");
					await ctx.page.mouse.move(0, 0);
					assert.equal(
						await add.evaluate((el) => getComputedStyle(el).opacity),
						"0",
					);
					await card(ctx, clipId).hover();
					assert.equal(
						await add.evaluate((el) => getComputedStyle(el).opacity),
						"1",
					);
					// on the + itself a tip names what it does (three picked: all three go)
					await add.hover();
					assert.deepEqual(
						await add.evaluate((el) => {
							const tip = getComputedStyle(el, "::after");
							return [tip.content, tip.opacity];
						}),
						['"고른 3개를 트랙에 추가"', "1"],
					);
					await ctx.page.mouse.move(0, 0);
					// V1 4629a4a0f: asset choices show the user-facing file name, independent of opaque asset id or view.
					for (const mode of ["list", "grid"]) {
						await ctx.page.getByTestId("bin-view").click();
						await ctx.page
							.locator(`[data-testid="bin-list"][data-view="${mode}"]`)
							.waitFor();
						for (const [id, name] of [
							[pictureId, "bin-still.tiff"],
							[clipId, "bin-clip.mp4"],
							[toneId, "bin-tone.wav"],
						] as const) {
							assert.equal(
								(
									await card(ctx, id).locator(".bin-card-text b").innerText()
								).trim(),
								name,
							);
						}
					}
					// the bar: list view, order by name, kind filter
					await ctx.page.getByTestId("bin-view").click();
					assert.equal(await list.getAttribute("data-view"), "list");
					// #1742: in the list the length is the second line under the name, so the 56px thumbnail
					// keeps only the order number of the picked cards (they used to cover each other by 8.1px)
					const clipCard = card(ctx, clipId);
					const clipLength = clipCard.getByTestId(`bin-duration-${clipId}`);
					assert.equal(await clipLength.textContent(), "00:02");
					assert.equal(
						await clipCard
							.locator(".bin-thumb")
							.getByTestId(`bin-duration-${clipId}`)
							.count(),
						0,
						"in the list the length is not on the thumbnail",
					);
					assert.equal(
						await clipCard
							.locator(".bin-card-text")
							.getByTestId(`bin-duration-${clipId}`)
							.count(),
						1,
						"the length is in the text next to the thumbnail",
					);
					assert.equal(
						await clipCard.locator(".bin-thumb .bin-order").count(),
						1,
						"three cards are picked: the thumbnail carries the order number",
					);
					const [thumbBox, nameBox, lengthBox] = await Promise.all([
						clipCard.locator(".bin-thumb").boundingBox(),
						clipCard.locator(".bin-card-text b").boundingBox(),
						clipLength.boundingBox(),
					]);
					assert.ok(thumbBox && nameBox && lengthBox, "the three boxes");
					assert.ok(
						lengthBox.y >= nameBox.y + nameBox.height - 1,
						`the length is under the name (${lengthBox.y} vs ${nameBox.y + nameBox.height})`,
					);
					assert.ok(
						Math.abs(lengthBox.x - nameBox.x) <= 1,
						"the length starts where the name starts",
					);
					assert.ok(
						lengthBox.x >= thumbBox.x + thumbBox.width,
						"the length is beside the thumbnail, not over it",
					);
					assert.equal(
						await card(ctx, pictureId)
							.getByTestId(`bin-duration-${pictureId}`)
							.count(),
						0,
						"a picture has no length in the list either",
					);
					await ctx.page.getByTestId("bin-view").click();
					assert.equal(await list.getAttribute("data-view"), "grid");
					assert.equal(
						await card(ctx, clipId)
							.locator(".bin-thumb")
							.getByTestId(`bin-duration-${clipId}`)
							.count(),
						1,
						"the grid keeps the length on the thumbnail",
					);
					assert.equal(
						await card(ctx, clipId)
							.locator(".bin-card-text")
							.getByTestId(`bin-duration-${clipId}`)
							.count(),
						0,
						"the grid has no second line",
					);
					const chooseBinOption = async (
						testId: string,
						label: string,
						ariaLabel: string,
					) => {
						await ctx.page.getByTestId(testId).click();
						const list = ctx.page.getByRole("listbox", { name: ariaLabel });
						await list
							.getByRole("option", { name: label, exact: true })
							.click();
					};
					await ctx.page.getByTestId("bin-order").click();
					await ctx.shot("01-bin-order-popover.png");
					await ctx.page
						.getByRole("listbox", { name: "정렬" })
						.getByRole("option", { name: "이름순", exact: true })
						.click();
					assert.deepEqual(await binCards(ctx.page), [
						clipId,
						pictureId,
						toneId,
					]);
					await chooseBinOption("bin-filter", "소리", "종류 거르기");
					assert.deepEqual(await binCards(ctx.page), [toneId]);
					await chooseBinOption("bin-filter", "모두", "종류 거르기");
					await chooseBinOption("bin-order", "가져온 순", "정렬");
					await ctx.shot("01-bin-after-import.png");
					return `three files: three picked square cards (lengths, a waveform), the timeline empty, one history entry (${after.project.undo.at(-1)?.label}); view, order and filter work`;
				},
			},
			{
				id: "bin-add-button",
				async run(ctx) {
					const s0 = await snap(ctx);
					// pick the picture alone (the import left all three picked), then its +
					await card(ctx, pictureId).locator(".bin-card-main").click();
					await ctx.page.getByTestId(`bin-add-${pictureId}`).click();
					const s1 = await wait(
						ctx,
						(s) => allSegments(s.doc).length === 1,
						"the picture on the timeline",
					);
					const main = s1.doc.tracks.find((t) => t.main);
					assert.ok(main, "the picture made the main track");
					assert.equal(allSegments(s1.doc)[0]?.asset_id, pictureId);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await uses(ctx, pictureId), 1);
					// the first media on the empty timeline fits the zoom: the whole segment is in view
					const seg = allSegments(s1.doc)[0];
					const fitted = await ctx.page.evaluate(() => {
						const el = document
							.querySelector(".tl-seg")
							?.getBoundingClientRect();
						const sc = document
							.querySelector('[data-testid="timeline-scroll"]')
							?.getBoundingClientRect();
						return (
							!!el && !!sc && el.right <= sc.right && el.width > sc.width / 3
						);
					});
					assert.ok(seg && fitted, "the zoom fits the first segment");
					// the same asset again: another segment after the first, the card counts both
					await ctx.page.getByTestId(`bin-add-${pictureId}`).click();
					const s2 = await wait(
						ctx,
						(s) => allSegments(s.doc).length === 2,
						"the picture twice",
					);
					const [a, b] = s2.doc.tracks.find((t) => t.main)?.segments ?? [];
					assert.ok(a && b && b.at_us === a.at_us + a.duration_us);
					assert.equal(
						s2.doc.assets.filter((x) => x.id === pictureId).length,
						1,
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await uses(ctx, pictureId), 2);
					return "+ on the picture card put it on a new main track; again, after the first; one asset, 사용 중 2, one entry each";
				},
			},
			{
				id: "bin-multi-insert",
				async run(ctx) {
					const s0 = await snap(ctx);
					// picked in this order: the clip, then the picture
					await card(ctx, clipId).locator(".bin-card-main").click();
					await card(ctx, pictureId)
						.locator(".bin-card-main")
						.click({ modifiers: ["Shift"] });
					await ctx.page.getByTestId(`bin-add-${clipId}`).click();
					const s1 = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).length ===
							s0.doc.tracks.flatMap((t) => t.segments).length + 2,
						"the two picked cards on the timeline",
					);
					assert.equal(
						s1.project.undo.length,
						s0.project.undo.length + 1,
						"one entry",
					);
					const main = s1.doc.tracks.find((t) => t.main)?.segments ?? [];
					// the playhead is at 0: the nearest edge is the start, so the two go in first and the earlier segments move right
					const tail = main.slice(0, 2).map((x) => x.asset_id);
					assert.deepEqual(tail, [clipId, pictureId], "in the order picked");
					const [c, p] = main.slice(0, 2);
					assert.ok(
						c && p && p.at_us === c.at_us + c.duration_us,
						"back to back",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `the clip then the picture, picked with Shift, went in one after the other as one entry (${s1.project.undo.at(-1)?.label})`;
				},
			},
			{
				id: "bin-drag",
				async run(ctx) {
					const s0 = await snap(ctx);
					// the sound card onto the timeline: with no audio track, core makes one
					const target = ctx.page.getByTestId("timeline-scroll");
					await card(ctx, toneId).dragTo(target, {
						targetPosition: { x: 300, y: 20 },
					});
					const s1 = await wait(
						ctx,
						(s) =>
							s.doc.tracks.some(
								(t) =>
									t.type === "audio" &&
									t.segments.some((x) => x.asset_id === toneId),
							),
						"the sound dropped on the timeline",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await uses(ctx, toneId), 1);
					// Dropping on the strip above the main track creates a separate overlay.
					const tracksBefore = s1.doc.tracks.length;
					const room = ctx.page.getByTestId("new-overlay-drop");
					const box = await room.boundingBox();
					if (!box || box.height < 8)
						throw new Error(
							`the timeline has no room above the tracks (${box?.height})`,
						);
					assert.equal(await room.getAttribute("data-drop"), "new-overlay");
					await card(ctx, clipId).dragTo(room, {
						targetPosition: { x: 320, y: box.height / 2 },
					});
					const s2 = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).filter((x) => x.asset_id === clipId).length ===
							2,
						"the clip dropped above the tracks",
					);
					const dropped = s2.doc.tracks.find(
						(t) => !t.main && t.segments.some((x) => x.asset_id === clipId),
					);
					assert.ok(
						dropped,
						"the clip is on a track that is not the main track",
					);
					assert.ok(s2.doc.tracks.length >= tracksBefore);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `a card dragged onto the timeline went in as one entry: the sound on an audio track, the clip on an overlay track (${dropped?.id})`;
				},
			},
			{
				id: "audio-tab",
				async run(ctx) {
					// the 오디오 tool tab (#1146): the same bin with its sound cards only, under the 가져오기 category (the tool
					// opens on 음악, #1144)
					await ctx.page.getByTestId("rail-audio").click();
					await ctx.page.getByTestId("category-audio-import").click();
					await ctx.page.getByTestId("audio-bin").waitFor();
					assert.equal(
						await ctx.page
							.getByTestId("category-audio-import")
							.getAttribute("aria-selected"),
						"true",
					);
					const sounds = await ctx.page
						.locator('[data-testid^="audio-card-"]')
						.evaluateAll((els) =>
							els.map((e) => (e as HTMLElement).dataset.assetId ?? ""),
						);
					assert.deepEqual(sounds, [toneId], "only the sound card");
					assert.equal(
						await ctx.page
							.getByTestId("import-audio-input")
							.getAttribute("accept"),
						"audio/*",
					);
					const s0 = await snap(ctx);
					await ctx.page.getByTestId(`audio-add-${toneId}`).click();
					const s1 = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).filter((x) => x.asset_id === toneId).length ===
							2,
						"the sound put on the timeline from 오디오",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					const onAudio = s1.doc.tracks
						.filter((t) => t.type === "audio")
						.flatMap((t) => t.segments)
						.filter((x) => x.asset_id === toneId).length;
					assert.equal(onAudio, 2, "both sound segments on audio tracks");
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await uses(ctx, toneId, "audio"), 2);
					await ctx.shot("02-audio-tab.png");
					// back to 미디어 for the next step; take the second sound off again so the next step starts as before
					const second = s1.doc.tracks
						.flatMap((t) => t.segments)
						.filter((x) => x.asset_id === toneId)
						.find(
							(x) =>
								!s0.doc.tracks.some((t) =>
									t.segments.some((y) => y.id === x.id),
								),
						);
					assert.ok(second, "the new sound segment");
					await ctx.page.getByTestId("undo").click();
					await wait(
						ctx,
						(s) =>
							allSegments(s.doc).filter((x) => x.asset_id === toneId).length ===
							1,
						"undo takes the second sound off",
					);
					await openBin(ctx.page);
					return `오디오 lists only the sound, its picker takes sound files, + put the sound on an audio track as one entry (${s1.project.undo.at(-1)?.label}); undo took it off`;
				},
			},
			{
				id: "bin-import-menu",
				async run(ctx) {
					// "+ 가져오기" is a small menu (CapCut식, #1141): 장치에서 opens the file picker, 라이브러리에서 the shared
					// library in the 오디오 tool (#1144)
					// the bar's controls fit the panel: none runs past its right edge
					const overflow = await ctx.page
						.locator(".bin-toolbar")
						.first()
						.evaluate((bar) => {
							const right = bar.getBoundingClientRect().right;
							return Array.from(bar.children)
								.filter((c) => c.getBoundingClientRect().right > right + 0.5)
								.map((c) => c.className);
						});
					assert.deepEqual(overflow, [], "the bin bar fits");
					// and the lists show their whole words (not cut to fit): the shown option's text fits inside the list
					const cut = await ctx.page
						.locator(".bin-toolbar select")
						.evaluateAll((els) =>
							els
								.filter((e) => {
									const sel = e as HTMLSelectElement;
									const probe = document.createElement("span");
									probe.textContent = sel.selectedOptions[0]?.textContent ?? "";
									probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${getComputedStyle(sel).font}`;
									document.body.append(probe);
									const text = probe.getBoundingClientRect().width;
									probe.remove();
									return text > sel.clientWidth - 8;
								})
								.map((e) => (e as HTMLElement).dataset.testid),
						);
					assert.deepEqual(cut, [], "lists keep their words");
					// the button keeps its words on one line next to the menu arrow
					const button = await ctx.page
						.getByTestId("import-media")
						.boundingBox();
					assert.ok(
						button && button.height < 36,
						`one line (${button?.height}px)`,
					);
					await ctx.page.getByTestId("import-media").click();
					const menu = ctx.page.locator(".bin-import-menu");
					await menu.waitFor();
					assert.deepEqual(
						(await menu.locator('[role="menuitem"]').allTextContents()).map(
							(t) => t.trim(),
						),
						["장치에서", "라이브러리에서"],
					);
					const chooser = ctx.page.waitForEvent("filechooser");
					await ctx.page.getByTestId("bin-import-device").click();
					assert.equal((await chooser).isMultiple(), true);
					assert.equal(await menu.count(), 0, "the menu closed");
					const s0 = await snap(ctx);
					await ctx.page.getByTestId("import-media").click();
					await ctx.page.getByTestId("bin-import-library").click();
					await ctx.page.getByTestId("library-music").waitFor();
					assert.equal(
						await ctx.page
							.getByTestId("rail-audio")
							.getAttribute("aria-selected"),
						"true",
					);
					assert.equal(
						await ctx.page
							.getByTestId("category-audio-music")
							.getAttribute("aria-selected"),
						"true",
					);
					assert.equal(
						(await snap(ctx)).hash,
						s0.hash,
						"opening changed nothing",
					);
					await ctx.shot("03-import-menu.png");
					await openBin(ctx.page);
					return "+ 가져오기 opened 장치에서 (the file picker, several files) and 라이브러리에서 (오디오 > 음악, the shared library); the document stayed";
				},
			},
			{
				id: "bin-delete",
				async run(ctx) {
					// an asset a segment uses cannot be deleted from the bin (its card menu's 지우기 is off)
					await openMenu(ctx, pictureId);
					assert.equal(
						await ctx.page.getByTestId(`bin-delete-${pictureId}`).isDisabled(),
						true,
						"a used asset's delete is off",
					);
					await ctx.page.keyboard.press("Escape");
					// the command refuses too: through the daemon, not the button
					const refused = await ctx.daemon
						.json(`/api/projects/${id}/apply`, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({
								commands: [
									{ type: "asset.delete", params: { asset_id: pictureId } },
								],
								actor: "ai",
								label: "refused",
							}),
						})
						.then(
							(r) => JSON.stringify(r),
							(e: unknown) => String(e),
						);
					assert.match(refused, /422.*batch_rejected/);
					// take the sound off the timeline, then its card can go
					const s0 = await snap(ctx);
					const toneSeg = allSegments(s0.doc).find(
						(x) => x.asset_id === toneId,
					);
					assert.ok(toneSeg);
					const rec = s0.doc.assets.find((a) => a.id === toneId);
					await ctx.page.getByTestId("timeline").waitFor();
					await ctx.page
						.locator(`[data-segment-id="${toneSeg.id}"]`)
						.first()
						.click();
					await ctx.page.getByTestId("delete").click();
					await wait(
						ctx,
						(s) => !allSegments(s.doc).some((x) => x.asset_id === toneId),
						"the sound segment deleted",
					);
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(
						await card(ctx, toneId).count(),
						1,
						"the card stays when its last segment goes",
					);
					assert.equal(await uses(ctx, toneId), 0);
					const s1 = await snap(ctx);
					await openMenu(ctx, toneId);
					await ctx.page.getByTestId(`bin-delete-${toneId}`).click();
					const s2 = await wait(
						ctx,
						(s) => !s.doc.assets.some((a) => a.id === toneId),
						"the asset removed from the document",
					);
					assert.equal(s2.project.undo.length, s1.project.undo.length + 1);
					assert.equal(s2.project.undo.at(-1)?.label, "보관함에서 지우기");
					await settledScreen(ctx.page, ctx.daemon, id);
					assert.equal(await card(ctx, toneId).count(), 0, "the card is gone");
					const file = rec?.source?.path;
					assert.ok(
						file && existsSync(join(projectPath, file)),
						"the file stays in the project folder",
					);
					await ctx.page.getByTestId("undo").click();
					const s3 = await wait(
						ctx,
						(s) => s.doc.assets.some((a) => a.id === toneId),
						"the undo",
					);
					assert.equal(s3.hash, s1.hash, "one undo brings the asset back");
					await settledScreen(ctx.page, ctx.daemon, id);
					return "a used asset's delete is off and asset.delete refuses it; once the segment went the card stayed, delete took the asset out in one entry (the file stayed in the project folder), one undo brought it back";
				},
			},
			{
				id: "bin-keyboard",
				async run(ctx) {
					const page = ctx.page;
					const list = page.getByTestId("bin-list");
					const ids = await binCards(page);
					assert.ok(ids.length >= 3, `cards to walk (${ids.length})`);
					/** Where the focus is, in words: the list, a card's body or +, an option, or another control. */
					const where = () =>
						page.evaluate(() => {
							const el = document.activeElement as HTMLElement | null;
							if (!el || el === document.body) return "body";
							const id = el
								.closest("[data-asset-id]")
								?.getAttribute("data-asset-id");
							if (el.getAttribute("role") === "option") return `${id}:option`;
							if (id)
								return `${id}:${el.matches(".bin-card-main") ? "main" : el.matches(".bin-add") ? "add" : el.tagName}`;
							return el.getAttribute("data-testid") ?? el.tagName;
						});
					// Tab (#1741): one stop on the list, then each card's body once and its + once; a card is never a stop of
					// its own (it used to stop on the card, again on its body and a third time on its +)
					await page.keyboard.press("Shift");
					await page.getByTestId("bin-filter").focus();
					const stops: string[] = [];
					for (let i = 0; i < 1 + ids.length * 2; i++) {
						await page.keyboard.press("Tab");
						stops.push(await where());
					}
					assert.deepEqual(stops, [
						"bin-list",
						...ids.flatMap((a) => [`${a}:main`, `${a}:add`]),
					]);
					// the list names its active card; the focus stays on the list and that card carries the ring
					await list.focus();
					await page.keyboard.press("Home");
					await page
						.locator(
							`[data-testid="bin-list"][aria-activedescendant="bin-option-${ids[0]}"]`,
						)
						.waitFor();
					await page.keyboard.press("ArrowDown");
					await ctx.page
						.locator(
							`[data-testid="bin-list"][aria-activedescendant="bin-option-${ids[1]}"]`,
						)
						.waitFor();
					await page.waitForTimeout(300);
					assert.equal(
						await where(),
						"bin-list",
						"the focus stays on the list",
					);
					const ring = await card(ctx, ids[1] ?? "").evaluate((el) => {
						const cs = getComputedStyle(el);
						return {
							active: el.classList.contains("is-active"),
							outline: cs.outlineStyle,
							shadow: cs.boxShadow,
						};
					});
					assert.equal(ring.active, true, "the active card is marked");
					assert.equal(ring.outline, "solid", "and carries the ring");
					assert.notEqual(ring.shadow, "none", "with its white band");
					// the focus on a card's body follows the arrows to the next card's body
					await card(ctx, ids[0] ?? "")
						.locator(".bin-card-main")
						.focus();
					await page.keyboard.press("ArrowDown");
					await page.waitForTimeout(300);
					assert.equal(await where(), `${ids[1]}:main`);
					await page.keyboard.press("ArrowUp");
					await page.waitForTimeout(300);
					assert.equal(await where(), `${ids[0]}:main`);
					// a press that left the list keeps its focus: End used to pull it back to the last card a frame later (#1708)
					await list.focus();
					await page.keyboard.press("End");
					await page.getByTestId("bin-filter").focus();
					await page.waitForTimeout(400);
					assert.equal(
						await where(),
						"bin-filter",
						"the focus stays where it went",
					);
					// Enter on a card's body picks it; Enter on a card's + puts it on the timeline
					await card(ctx, ids[0] ?? "")
						.locator(".bin-card-main")
						.focus();
					await page.keyboard.press("Enter");
					assert.equal(
						await card(ctx, ids[0] ?? "").getAttribute("aria-selected"),
						"true",
						"Enter on the body picks the card",
					);
					const s0 = await snap(ctx);
					await page.getByTestId(`bin-add-${toneId}`).focus();
					await page.keyboard.press("Enter");
					const s1 = await wait(
						ctx,
						(s) =>
							allSegments(s.doc).filter((x) => x.asset_id === toneId).length ===
							allSegments(s0.doc).filter((x) => x.asset_id === toneId).length +
								1,
						"the sound put on the timeline with Enter on its +",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					await settledScreen(ctx.page, ctx.daemon, id);
					return `Tab: the list, then each of ${ids.length} cards' body and + once, never a card; arrows move the active card (list: aria-activedescendant and a ring on the card; on a body: the focus follows); End then a focus elsewhere keeps it there; Enter picks on the body and inserts on the +`;
				},
			},
			{
				id: "bin-nested-uses",
				async run(ctx) {
					const original = (await snap(ctx)).doc;
					const kinds = createDefaultKinds();
					const dir = join(o.workDir, "compound-bin");
					const assets = original.assets.filter(
						(a) => a.id === pictureId || a.id === clipId,
					);
					for (const a of assets) {
						assert.ok(a.source);
						const target = join(dir, a.source.path);
						mkdirSync(dirname(target), { recursive: true });
						copyFileSync(join(projectPath, a.source.path), target);
					}
					const inner = createSegment(kinds, {
						id: "nested-video",
						kind: "video",
						asset_id: clipId,
						at_us: 0,
						duration_us: 1_000_000,
						props: { backdrop: "image", backdrop_asset: pictureId },
					});
					const compound = {
						...createAsset(kinds, {
							id: "compound",
							kind: "compound",
							props: { width: 320, height: 240, duration_us: 1_000_000 },
						}),
						timeline: {
							tracks: [
								createTrack({
									id: "inner",
									type: "visual",
									layer: 0,
									segments: [inner],
								}),
							],
						},
					};
					const placed = createSegment(kinds, {
						kind: "compound",
						asset_id: compound.id,
						at_us: 0,
						duration_us: 1_000_000,
					});
					writeFileSync(
						join(dir, "document.json"),
						serializeDocument({
							...createDocument({ name: "Nested assets" }),
							assets: [...assets, compound],
							tracks: [
								createTrack({
									id: "outer",
									type: "visual",
									layer: 0,
									segments: [placed],
								}),
							],
						}),
					);
					// the editor has no way back to the dashboard (#2166): it is its own window
					await dashboard.bringToFront();
					ctx.page = dashboard;
					await openProject(ctx, dir);
					await openBin(ctx.page);
					for (const asset of [clipId, pictureId]) {
						assert.equal(await uses(ctx, asset), 1);
						await openMenu(ctx, asset);
						assert.equal(
							await ctx.page.getByTestId(`bin-delete-${asset}`).isDisabled(),
							true,
						);
						await ctx.page.keyboard.press("Escape");
					}
					return "the nested clip and its backdrop-only picture each show one use and have Delete disabled";
				},
			},
		],
	});
}
