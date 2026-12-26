// 마스크, 크로마 키, 배경 채우기, 모션 블러 and the video edit jobs (CapCut식, #1169), driven through the screen: a real
// daemon serves the built app and a real headless Chromium works a blank project with a 2 s clip (a red square on
// green). The 동영상 tab's 기본/배경 제거/마스크/인물 보정 sub-tabs; a mask card applies at once (one entry), its
// sliders are one entry a drag, 반전 flips it; the 크로마 키 colour turns it on and its 세기 slider is one entry; 배경
// 채우기 색/흐림 are one entry a pick; the 모션 블러 slider is one entry; 영상 처리 (노이즈 감소) runs its job and swaps
// in the made asset as one entry; 자동 배경 제거 does the same with macOS Vision (or is off with its reason where
// there is none); the AI 영상 편집 rows and 인물 보정 are off with their reason while no provider serves them. Each
// look step also checks the preview's plan changed (the plan export draws too). Judgements read the daemon's
// document; picture-look.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { until as untilWithin } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	importAndInsert,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

/**
 * Bound for a wait on app state (a job finished, the document or the screen updated) under load. The wait returns as
 * soon as the state holds; the test's own timeout still ends the run.
 */
const LOAD_BOUND_MS = 120_000;

/** `until` with the load bound as its default, so no wait on app state in this scenario ends at 5 s. */
const until: typeof untilWithin = (read, what, ms = LOAD_BOUND_MS) =>
	untilWithin(read, what, ms);

export interface PictureLookScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
	/** macOS Vision is there (macOS 14+): 자동 배경 제거 runs; otherwise its button must be off with the reason. */
	vision: boolean;
}

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const CANVAS = "[data-testid=preview-canvas]";

async function dragSlider(
	page: Page,
	testId: string,
	from: number,
	to: number,
): Promise<void> {
	await page.getByTestId(testId).scrollIntoViewIfNeeded();
	const box = await page.getByTestId(testId).boundingBox();
	if (!box) throw new Error(`${testId} has no box`);
	const x = (f: number) => box.x + 8 + f * (box.width - 16);
	const y = box.y + box.height / 2;
	await page.mouse.move(x(from), y);
	await page.mouse.down();
	await page.mouse.move(x(to), y, { steps: 12 });
	await page.mouse.up();
}

/** Picks a colour in a ColorPicker (`color-<name>`) by its Hex field and Enter (one pick, the panel closes). */
async function pickColor(page: Page, name: string, hex: string) {
	await page.getByTestId(`color-${name}`).click();
	const field = page.getByTestId(`color-hex-${name}`);
	await field.fill(hex);
	await field.press("Enter");
}

export async function runPictureLookScenario(
	o: PictureLookScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const clip = ffmpeg(join(o.workDir, "square.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=0x00FF00:s=540x540:r=30:d=2",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:sample_rate=48000:duration=2",
		"-vf",
		"drawbox=x=170:y=170:w=200:h=200:color=0xFF0000:t=fill",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
	]);
	let id = "";
	let clipId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what, LOAD_BOUND_MS);
	const segOf = (s: Snapshot) =>
		segments(s.doc).find((x) => x.id === clipId) as Segment;
	const props = (s: Snapshot) => segOf(s)?.props ?? {};
	const committed = (ctx: StepContext, n: number, what: string) =>
		wait(
			ctx,
			(x) =>
				x.project.undo.length === n &&
				(x.project as unknown as { gesture: unknown }).gesture === null,
			what,
		);
	const select = async (ctx: StepContext) => {
		if (
			(await ctx.page
				.getByTestId("inspector")
				.getAttribute("data-segment-id")) === clipId
		)
			return;
		const box = await seg(ctx.page, clipId).boundingBox();
		assert.ok(box, `${clipId} has a box`);
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await until(
			async () =>
				(await ctx.page
					.getByTestId("inspector")
					.getAttribute("data-segment-id")) === clipId,
			`${clipId} selected`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const subtab = async (ctx: StepContext, sub: string, panel: string) => {
		await select(ctx);
		await ctx.page.getByTestId("inspector-tab-main").click();
		await ctx.page.getByTestId(`inspector-subtab-${sub}`).click();
		await ctx.page.getByTestId(panel).waitFor();
	};
	const planHash = async (ctx: StepContext) =>
		(await ctx.page
			.locator(CANVAS)
			.evaluate((el) => (el as HTMLCanvasElement).dataset.planHash)) ?? "";
	const planChanged = (ctx: StepContext, from: string, what: string) =>
		until(async () => (await planHash(ctx)) !== from, what);
	/** Undo once from the screen's history and wait for the daemon to follow. */
	const undo = async (ctx: StepContext, n: number) => {
		await ctx.page.getByTestId("undo").click();
		await committed(ctx, n, "undo");
	};

	return runScenario({
		name: "picture-look",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [clip]);
					const s1 = await wait(
						ctx,
						(s) => segments(s.doc).some((x) => x.kind === "video"),
						"the clip",
					);
					clipId = segments(s1.doc).find((x) => x.kind === "video")?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					await select(ctx);
					const subtabs = await ctx.page
						.locator("[data-testid=inspector-subtabs] [role=tab]")
						.allInnerTexts();
					assert.deepEqual(
						subtabs.map((t) => t.trim()),
						["기본", "배경 제거", "마스크", "인물 보정"],
					);
					return `blank project, a 2 s clip ${clipId}; sub-tabs ${subtabs.join(", ")}`;
				},
			},
			{
				id: "look-mask",
				async run(ctx) {
					await subtab(ctx, "mask", "look-mask");
					const n0 = (await snap(ctx)).project.undo.length;
					const h0 = await planHash(ctx);
					// 브러시 and 펜 are cards that say why they are off
					assert.equal(
						await ctx.page.getByTestId("mask-brush").isDisabled(),
						true,
					);
					assert.equal(
						await ctx.page.getByTestId("mask-pen").isDisabled(),
						true,
					);
					await ctx.page.getByTestId("mask-circle").click();
					const s1 = await wait(
						ctx,
						(s) => props(s).mask === "circle",
						"mask = circle",
					);
					assert.equal(s1.project.undo.length, n0 + 1, "one entry");
					await planChanged(ctx, h0, "the preview draws the mask");
					await dragSlider(ctx.page, "slider-mask_feather", 0, 0.4);
					const s2 = await committed(
						ctx,
						n0 + 2,
						"a feather drag is one entry",
					);
					const feather = Number(props(s2).mask_feather);
					assert.ok(feather > 0.2 && feather <= 1, `feather ${feather}`);
					await ctx.page.getByTestId("mask-invert").click();
					await wait(ctx, (s) => props(s).mask_invert === true, "inverted");
					await ctx.page.getByTestId("mask-heart").click();
					const s3 = await wait(
						ctx,
						(s) => props(s).mask === "heart",
						"the shape changes, the rest kept",
					);
					assert.equal(props(s3).mask_invert, true);
					assert.equal(Number(props(s3).mask_feather), feather);
					await ctx.page.getByTestId("reset-mask").click();
					const s4 = await wait(
						ctx,
						(s) => props(s).mask === undefined,
						"초기화 takes the mask off",
					);
					assert.equal(s4.project.undo.length, n0 + 5);
					await undo(ctx, n0 + 4);
					assert.equal(props(await snap(ctx)).mask, "heart");
					return `circle, feather ${feather}, 반전, heart, 초기화 and undo: ${s4.project.undo.length - n0} entries`;
				},
			},
			{
				id: "look-chroma",
				async run(ctx) {
					await subtab(ctx, "background", "look-chroma");
					await ctx.page
						.getByTestId("reset-mask")
						.waitFor({ state: "detached" });
					const n0 = (await snap(ctx)).project.undo.length;
					const h0 = await planHash(ctx);
					await pickColor(ctx.page, "chroma", "00FF00");
					const s1 = await wait(
						ctx,
						(s) => props(s).chroma_color === "#00FF00",
						"chroma key colour",
					);
					assert.equal(s1.project.undo.length, n0 + 1, "one entry");
					await planChanged(ctx, h0, "the preview keys the colour");
					await dragSlider(ctx.page, "slider-chroma_strength", 0.4, 0.8);
					const s2 = await committed(ctx, n0 + 2, "a 세기 drag is one entry");
					const strength = Number(props(s2).chroma_strength);
					assert.ok(strength > 0.5, `strength ${strength}`);
					assert.equal(
						await ctx.page.getByTestId("custom-remove-note").count(),
						1,
						"사용자 지정 삭제 says why it is not built",
					);
					return `colour #00FF00, 세기 ${strength}, ${s2.project.undo.length - n0} entries`;
				},
			},
			{
				id: "look-backdrop",
				async run(ctx) {
					await subtab(ctx, "basic", "look-backdrop");
					await ctx.page
						.getByTestId("reset-chroma")
						.waitFor({ state: "detached" });
					const n0 = (await snap(ctx)).project.undo.length;
					const h0 = await planHash(ctx);
					// no picture in 미디어 yet: 사진 is off
					assert.equal(
						await ctx.page.getByTestId("backdrop-image").isDisabled(),
						true,
					);
					await ctx.page.getByTestId("backdrop-color").click();
					await wait(
						ctx,
						(s) => props(s).backdrop === "color",
						"backdrop color",
					);
					await pickColor(ctx.page, "backdrop", "2040FF");
					const s1 = await wait(
						ctx,
						(s) => props(s).backdrop_color === "#2040FF",
						"backdrop colour",
					);
					assert.equal(s1.project.undo.length, n0 + 2, "one entry a pick");
					await planChanged(ctx, h0, "the preview fills the canvas");
					await ctx.page.getByTestId("backdrop-blur").click();
					const s2 = await wait(
						ctx,
						(s) => props(s).backdrop === "blur",
						"backdrop blur",
					);
					assert.equal(s2.project.undo.length, n0 + 3);
					await ctx.page.getByTestId("slider-backdrop_blur").waitFor();
					return `색 #2040FF then 흐림: ${s2.project.undo.length - n0} entries`;
				},
			},
			{
				id: "look-motion",
				async run(ctx) {
					await subtab(ctx, "basic", "look-motion-blur");
					const n0 = (await snap(ctx)).project.undo.length;
					await dragSlider(ctx.page, "slider-motion_blur", 0, 0.7);
					const s1 = await committed(
						ctx,
						n0 + 1,
						"a 모션 블러 drag is one entry",
					);
					const v = Number(props(s1).motion_blur);
					assert.ok(v > 0.4 && v <= 1, `motion blur ${v}`);
					await ctx.page.getByTestId("kf-motion_blur").click();
					const s2 = await wait(
						ctx,
						(s) => (segOf(s).keyframes?.motion_blur?.length ?? 0) === 1,
						"a 모션 블러 keyframe",
					);
					assert.equal(s2.project.undo.length, n0 + 2);
					return `모션 블러 ${v}, one keyframe`;
				},
			},
			{
				id: "look-process",
				async run(ctx) {
					await subtab(ctx, "basic", "look-process-denoise");
					const s0 = await snap(ctx);
					const n0 = s0.project.undo.length;
					const old = segOf(s0).asset_id;
					await ctx.page
						.locator("[data-testid=look-process-denoise] > summary")
						.click();
					// 광학 흐름 is off on a 1x segment and says why
					await ctx.page
						.locator("[data-testid=look-process-optical_flow] > summary")
						.click();
					assert.equal(
						await ctx.page.getByTestId("process-optical_flow").isDisabled(),
						true,
					);
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await ctx.page.getByTestId("process-denoise").click();
					const s1 = await wait(
						ctx,
						(s) => segOf(s).asset_id !== old,
						"노이즈 감소 swaps in the made asset",
					);
					assert.equal(s1.project.undo.length, n0 + 1, "one entry");
					const made = s1.doc.assets.find((a) => a.id === segOf(s1).asset_id);
					assert.equal(made?.provenance?.provider, "ffmpeg");
					await until(
						async () =>
							(await ctx.page
								.getByTestId("process-denoise-note")
								.innerText()) === "적용됨",
						"the button says 적용됨",
						LOAD_BOUND_MS,
					);
					await undo(ctx, n0);
					assert.equal(segOf(await snap(ctx)).asset_id, old);
					return `노이즈 감소 -> ${made?.id}, undo brings ${old} back`;
				},
			},
			{
				id: "look-remove",
				async run(ctx) {
					await subtab(ctx, "background", "look-auto-remove");
					const button = ctx.page.getByTestId("auto-remove");
					if (!o.vision) {
						await until(async () => await button.isDisabled(), "off");
						return `off: ${await ctx.page.getByTestId("auto-remove-note").innerText()}`;
					}
					await until(
						async () => !(await button.isDisabled()),
						"on",
						LOAD_BOUND_MS,
					);
					const s0 = await snap(ctx);
					const n0 = s0.project.undo.length;
					const old = segOf(s0).asset_id;
					await settledScreen(ctx.page, ctx.daemon, id, LOAD_BOUND_MS);
					await button.click();
					const s1 = await wait(
						ctx,
						(s) => segOf(s).asset_id !== old,
						"자동 배경 제거 swaps in the made asset",
					);
					assert.equal(s1.project.undo.length, n0 + 1, "one entry");
					const made = s1.doc.assets.find((a) => a.id === segOf(s1).asset_id);
					assert.equal(made?.props.has_alpha, true);
					assert.equal(made?.provenance?.provider, "apple-vision");
					return `macOS Vision -> ${made?.source?.path}`;
				},
			},
			{
				id: "look-ai",
				async run(ctx) {
					await subtab(ctx, "basic", "look-ai-enhance");
					await ctx.page
						.locator("[data-testid=look-ai-enhance] > summary")
						.click();
					assert.equal(
						await ctx.page.getByTestId("ai-enhance").isDisabled(),
						true,
					);
					const note = await ctx.page
						.getByTestId("ai-enhance-note")
						.innerText();
					assert.match(note, /등록된 공급자가 없습니다/);
					assert.doesNotMatch(note, /video_ai_edit/);
					await subtab(ctx, "retouch", "look-retouch");
					assert.equal(
						await ctx.page.getByTestId("ai-retouch").isDisabled(),
						true,
					);
					return `off with the reason: ${note}`;
				},
			},
		],
	});
}
