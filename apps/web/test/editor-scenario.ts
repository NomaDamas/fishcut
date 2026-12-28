// The editor shell scenario on the H2 harness (scripts/proof/e2e): a real daemon serves the built web app,
// a real headless Chromium opens a fixture project through the projects page, plays the preview for about a
// second, seeks on the ruler twice and selects a segment. Each step checks the screen against the daemon and the
// core planner:
//   - the frame on the canvas is the frame at the playhead, and its plan hash equals core Planner.frame(k) with
//     the HarfBuzz layouter (so the page planned the same frame export plans)
//   - the canvas pixels equal the clip's decoded frame (ffmpeg) within the preview tolerance, and the frames one
//     before and one after fall outside it (the control that shows the check can fail)
//   - the playhead sits at the ruler position of its time
//   - the inspector shows the selected segment's values from the document
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { frameAtUs, hashPlan, Planner } from "@fishcut/core/planner";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { pixelMetrics } from "../../../scripts/proof/lib/frame-diff.ts";
import { fontDirs, scanFonts } from "../../server/src/export/fonts.ts";
import { fontLayouter } from "../../server/src/export/render.ts";
import { fillOpenExisting, openEditorPage } from "./edit-helpers.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

/**
 * Preview vs decoded source frame, PSNR dB. F1 set 30 dB as the preview = export tolerance (Chromium's YUV->RGB
 * differs from ffmpeg's by 1-2 levels, ~31 dB on its scene; scripts/proof/bench/compositor/RESULTS.md). On
 * this fixture the right frame measured 34.5 dB and the neighbouring frames 19.7-20.1 dB (2026-11-08).
 */
export const PREVIEW_MIN_PSNR = 30;

const CANVAS = "[data-testid=preview-canvas]";

interface CanvasState {
	frame: number;
	time_us: number;
	plan_hash: string;
	drawn: number;
}

async function canvasState(page: Page): Promise<CanvasState | undefined> {
	const d = await page.locator(CANVAS).evaluate((el) => ({
		...(el as HTMLCanvasElement).dataset,
	}));
	if (d.frame === undefined) return undefined;
	return {
		frame: Number(d.frame),
		time_us: Number(d.timeUs),
		plan_hash: d.planHash ?? "",
		drawn: Number(d.drawn),
	};
}

async function playheadUs(page: Page): Promise<number> {
	return Number(
		await page.getByTestId("playhead").getAttribute("data-time-us"),
	);
}

/** The canvas pixels as RGB (the page reads its own canvas; the daemon never sees them). */
async function canvasRgb(page: Page): Promise<Uint8Array> {
	const b64 = await page.locator(CANVAS).evaluate((el) => {
		const c = el as HTMLCanvasElement;
		const ctx = c.getContext("2d");
		if (!ctx) throw new Error("no 2d context");
		const d = ctx.getImageData(0, 0, c.width, c.height).data;
		const rgb = new Uint8Array(c.width * c.height * 3);
		for (let i = 0, j = 0; i < d.length; i += 4) {
			rgb[j++] = d[i] ?? 0;
			rgb[j++] = d[i + 1] ?? 0;
			rgb[j++] = d[i + 2] ?? 0;
		}
		let s = "";
		for (let i = 0; i < rgb.length; i += 0x8000)
			s += String.fromCharCode(...rgb.subarray(i, i + 0x8000));
		return btoa(s);
	});
	return new Uint8Array(Buffer.from(b64, "base64"));
}

/** Source frame n of a video as RGB, decoded by ffmpeg. */
function ffmpegFrame(file: string, n: number): Uint8Array {
	const r = Bun.spawnSync(
		[
			FFMPEG,
			"-v",
			"error",
			"-i",
			file,
			"-vf",
			`select=eq(n\\,${n})`,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	if (r.exitCode !== 0)
		throw new Error(`ffmpeg frame ${n}: ${r.stderr.toString().trim()}`);
	return new Uint8Array(r.stdout);
}

export interface EditorScenarioOptions {
	daemon: DaemonSession;
	/** Folder for the fixture project (created). */
	workDir: string;
	outDir: string;
}

export async function runEditorScenario(
	o: EditorScenarioOptions,
): Promise<ScenarioReport> {
	const projectDir = join(o.workDir, "project");
	mkdirSync(o.workDir, { recursive: true });
	writeFixtureProject(projectDir);
	const clipFile = join(projectDir, FIXTURE.clip);
	let doc: VideoDocument | undefined;
	let planner: Planner | undefined;
	const fps = FIXTURE.fps;

	const expectHash = (k: number) => {
		if (!planner) throw new Error("no document loaded yet");
		return hashPlan(planner.frame(k));
	};

	/** Waits until the canvas shows the frame at the playhead, then checks plan hash and playhead place. */
	async function settled(
		ctx: StepContext,
	): Promise<{ t: number; k: number; s: CanvasState }> {
		const t = await playheadUs(ctx.page);
		const k = Math.min(frameAtUs(t, fps), FIXTURE.frames - 1);
		const s = await until(async () => {
			const c = await canvasState(ctx.page);
			return c && c.frame === k ? c : undefined;
		}, `the canvas to show frame ${k} (playhead ${t} µs)`);
		assert.equal(s.plan_hash, expectHash(k), `plan hash of frame ${k}`);
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		const head = await ctx.page.getByTestId("playhead").boundingBox();
		const pps = Number(
			await ctx.page.getByTestId("timeline").getAttribute("data-px-per-second"),
		);
		if (!ruler || !head)
			throw new Error("the ruler or the playhead has no box");
		const want = ruler.x + (t / 1e6) * pps;
		assert.ok(
			Math.abs(head.x - want) <= 1,
			`playhead at x=${head.x.toFixed(1)}, ruler time ${t} µs is x=${want.toFixed(1)}`,
		);
		return { t, k, s };
	}

	/** Clicks the ruler in the middle of frame k (so rounding cannot land on its neighbour). */
	async function seekByRuler(ctx: StepContext, k: number): Promise<void> {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		const pps = Number(
			await ctx.page.getByTestId("timeline").getAttribute("data-px-per-second"),
		);
		if (!ruler) throw new Error("the ruler has no box");
		const sec = ((k + 0.5) * fps.den) / fps.num;
		await ctx.page.mouse.click(ruler.x + sec * pps, ruler.y + ruler.height / 2);
	}

	return runScenario({
		name: "editor-shell",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1280, height: 800 },
		steps: [
			{
				id: "open-project",
				async run(ctx) {
					// an existing project opens through the secondary 기존 폴더 열기 (#1017)
					await fillOpenExisting(ctx, projectDir);
					ctx.page = await openEditorPage(ctx.page, () =>
						ctx.page.getByTestId("project-open").click(),
					);
					await ctx.page.getByTestId("editor").waitFor();
					const id = await ctx.page
						.getByTestId("editor")
						.getAttribute("data-project-id");
					const got = (await ctx.daemon.json(`/api/projects/${id}`)) as {
						doc: VideoDocument;
					};
					doc = got.doc;
					planner = new Planner(doc, {
						text: fontLayouter(scanFonts(fontDirs(projectDir))).layouter,
					});
					const segments = doc.tracks.flatMap((t) => t.segments);
					for (const s of segments) {
						const el = ctx.page.locator(`.tl-seg[data-segment-id="${s.id}"]`);
						assert.equal(
							await el.getAttribute("data-start-us"),
							String(s.at_us),
							`${s.id} start`,
						);
						assert.equal(
							await el.getAttribute("data-duration-us"),
							String(s.duration_us),
							`${s.id} length`,
						);
					}
					// the tool tabs (#1146, order #1094 R6): 미디어, 오디오, 글자, 자막 first; 만들기 only for a frame
					const tabs = await ctx.page
						.locator('[data-testid="tool-tabs"] [role="tab"]')
						.evaluateAll((els) =>
							els.map((e) => (e as HTMLElement).dataset.testid ?? ""),
						);
					assert.deepEqual(tabs, [
						"rail-media",
						"rail-audio",
						"rail-text",
						"rail-subtitle",
						"rail-shape",
						"rail-reference",
						"rail-cuts",
						"rail-publish",
						"rail-review",
					]);
					assert.equal(
						await ctx.page.getByTestId("media-bin").isVisible(),
						true,
						"a project without a frame opens on 미디어",
					);
					const { k } = await settled(ctx);
					assert.equal(k, 0, "a freshly opened project shows frame 0");
					return `project ${id} open: tool tabs ${tabs.join(",")}; ${segments.length} segments on ${doc.tracks.length} tracks match the daemon, frame 0 drawn with the core plan hash`;
				},
			},
			{
				id: "tool-tabs",
				async run(ctx) {
					// CapCut-style tool tabs (#1146): one row across the left area's top, the picked one is the only tab stop
					const { page } = ctx;
					const selected = () =>
						page
							.locator(
								'[data-testid="tool-tabs"] [role="tab"][aria-selected="true"]',
							)
							.evaluateAll((els) =>
								els.map((e) => (e as HTMLElement).dataset.testid ?? ""),
							);
					const focused = () =>
						page.evaluate(
							() =>
								(document.activeElement as HTMLElement | null)?.dataset.testid,
						);
					assert.deepEqual(await selected(), ["rail-media"]);
					const media = await page.getByTestId("rail-media").boundingBox();
					const text = await page.getByTestId("rail-text").boundingBox();
					const left = await page
						.locator('section[aria-label="왼쪽 패널"]')
						.boundingBox();
					assert.ok(media && text && left, "the tabs and the left area");
					assert.ok(
						Math.abs(media.y - left.y) < 12,
						`the tabs sit at the left area's top (${media.y} vs ${left.y})`,
					);
					assert.ok(
						Math.abs(text.y - media.y) < 1 && text.x > media.x,
						"the tabs are one horizontal row",
					);
					// 미디어 has a category list on the left of its panel, the bin on its right
					const cat = page.getByTestId("category-media-import");
					assert.equal(await cat.getAttribute("aria-selected"), "true");
					const bin = await page.getByTestId("media-bin").boundingBox();
					const catBox = await cat.boundingBox();
					assert.ok(
						bin && catBox && catBox.x + catBox.width <= bin.x + 1,
						"the category list is left of the panel content",
					);
					// more tools than fit: the row scrolls and a chevron at its end scrolls it
					const after = page.getByTestId("tool-tabs-after");
					assert.equal(await after.isVisible(), true, "a chevron at the end");
					await after.click();
					await page.getByTestId("tool-tabs-before").waitFor();
					// keys: the arrows move and pick, Home and End jump; Tab leaves to the panel
					await page.getByTestId("rail-media").focus();
					await page.keyboard.press("ArrowRight");
					await until(
						async () => (await selected())[0] === "rail-audio",
						"ArrowRight picks 오디오",
					);
					await until(
						async () => (await focused()) === "rail-audio",
						"the focus follows the pick",
					);
					// 오디오 opens on its 음악 category (#1144)
					await page.getByTestId("library-music").waitFor();
					await page.keyboard.press("End");
					await until(
						async () => (await focused()) === "rail-review",
						"End moves to 검토",
					);
					assert.deepEqual(await selected(), ["rail-review"]);
					assert.equal(
						await page.locator("[data-testid=tool-categories]:visible").count(),
						0,
						"검토 has no category list",
					);
					await page.keyboard.press("ArrowRight");
					await until(
						async () => (await focused()) === "rail-media",
						"ArrowRight from the last wraps to 미디어",
					);
					// a click on the picked tab keeps its panel open (no collapse)
					await page.getByTestId("rail-media").click();
					assert.equal(await page.getByTestId("media-bin").isVisible(), true);
					await page.keyboard.press("Tab");
					assert.equal(
						await focused(),
						"category-media-import",
						"Tab from the tab enters the category list",
					);
					// the vertical category list: Down moves and picks, End jumps to the last, Down from it wraps
					const catPicked = () =>
						page
							.locator(
								'[data-testid="tool-categories"]:visible [role="tab"][aria-selected="true"]',
							)
							.getAttribute("data-testid");
					for (const [k, want, what] of [
						[
							"ArrowDown",
							"category-media-image-generation",
							"ArrowDown picks AI 이미지",
						],
						["End", "category-media-search", "End picks the last category"],
						[
							"ArrowDown",
							"category-media-import",
							"ArrowDown from the last wraps to 가져오기",
						],
					] as const) {
						await page.keyboard.press(k);
						await until(
							async () =>
								(await catPicked()) === want && (await focused()) === want,
							what,
						);
					}
					return "tabs in one row at the top of the left area; 미디어 opens with 가져오기 picked left of the bin; the row scrolls with its chevrons; ArrowRight, End and wrap move and pick; Tab enters the category list, where ArrowDown, End and wrap move and pick";
				},
			},
			{
				id: "play-1s",
				async run(ctx) {
					const before = await canvasState(ctx.page);
					const toggle = ctx.page.getByTestId("play-toggle");
					await toggle.click();
					await until(
						async () => (await toggle.getAttribute("data-playing")) === "1",
						"playback to start",
					);
					const started = Date.now();
					await Bun.sleep(1000);
					await toggle.click();
					const wall = Date.now() - started;
					await until(
						async () => (await toggle.getAttribute("data-playing")) === "0",
						"playback to pause",
					);
					const { t, k, s } = await settled(ctx);
					assert.ok(
						t >= 850_000 && t <= 1_700_000,
						`played ${t} µs in about ${wall} ms of wall time`,
					);
					const frames = s.drawn - (before?.drawn ?? 0);
					assert.ok(
						frames >= 15,
						`only ${frames} frames were drawn while playing`,
					);
					return `played to ${t} µs (${wall} ms wall), ${frames} frames drawn, paused on frame ${k} with the core plan hash and the playhead on its ruler time`;
				},
			},
			{
				id: "seek-pixels",
				async run(ctx) {
					const target = 15;
					await seekByRuler(ctx, target);
					const { t, k } = await settled(ctx);
					assert.equal(k, target, `ruler click lands on frame ${target}`);
					const got = await canvasRgb(ctx.page);
					const same = pixelMetrics(got, ffmpegFrame(clipFile, k));
					const prev = pixelMetrics(got, ffmpegFrame(clipFile, k - 1));
					const next = pixelMetrics(got, ffmpegFrame(clipFile, k + 1));
					assert.ok(
						same.psnr >= PREVIEW_MIN_PSNR,
						`frame ${k} vs ffmpeg ${same.psnr.toFixed(2)} dB < ${PREVIEW_MIN_PSNR} dB`,
					);
					assert.ok(
						prev.psnr < PREVIEW_MIN_PSNR && next.psnr < PREVIEW_MIN_PSNR,
						`the neighbouring frames are inside the tolerance (${prev.psnr.toFixed(2)}, ${next.psnr.toFixed(2)} dB): the check cannot tell frames apart`,
					);
					return `seeked to ${t} µs = frame ${k}: canvas vs ffmpeg frame ${k} ${same.psnr.toFixed(2)} dB (>= ${PREVIEW_MIN_PSNR}), frames ${k - 1}/${k + 1} ${prev.psnr.toFixed(2)}/${next.psnr.toFixed(2)} dB rejected`;
				},
			},
			{
				id: "seek-text",
				async run(ctx) {
					// V1 1994bb9c8: a held ruler press tracks pointer movement in either direction.
					const ruler = await ctx.page
						.getByTestId("timeline-ruler")
						.boundingBox();
					const pps = Number(
						await ctx.page
							.getByTestId("timeline")
							.getAttribute("data-px-per-second"),
					);
					if (!ruler) throw new Error("missing ruler");
					const x = (frame: number) =>
						ruler.x + ((frame + 0.5) * fps.den * pps) / fps.num;
					const y = ruler.y + ruler.height / 2;
					await ctx.page.mouse.move(x(1), y);
					await ctx.page.mouse.down();
					try {
						for (const frame of [4, 18, 8, 23, 3]) {
							await ctx.page.mouse.move(x(frame), y);
							await until(
								async () =>
									frameAtUs(await playheadUs(ctx.page), fps) === frame,
								`dragged ruler to frame ${frame}`,
							);
						}
					} finally {
						await ctx.page.mouse.up();
					}
					const target = 48;
					await seekByRuler(ctx, target);
					const { t, k } = await settled(ctx);
					assert.equal(k, target, `ruler click lands on frame ${target}`);
					const plan = planner?.frame(k);
					const text = plan?.ops.filter((op) => op.kind === "text").length ?? 0;
					assert.ok(text > 0, `frame ${k} plans no text op`);
					return `seeked to ${t} µs = frame ${k}: ${plan?.ops.length} ops incl. ${text} text op, page plan hash equals the core planner with HarfBuzz`;
				},
			},
			{
				id: "select-segment",
				async run(ctx) {
					const s = doc?.tracks
						.flatMap((t) => t.segments)
						.find((x) => x.id === "seg-caption");
					if (!s) throw new Error("the fixture has no seg-caption");
					const before = await playheadUs(ctx.page);
					await ctx.page
						.locator('.tl-seg[data-segment-id="seg-caption"]')
						.click();
					const inspector = ctx.page.getByTestId("inspector");
					await until(
						async () =>
							(await inspector.getAttribute("data-segment-id")) === s.id,
						"the inspector to show seg-caption",
					);
					const value = (field: string) =>
						inspector
							.locator(`[data-field="${field}"] dd`)
							.getAttribute("data-value");
					assert.equal(await value("at_us"), `${s.at_us / 1e6}s`);
					assert.equal(await value("duration_us"), `${s.duration_us / 1e6}s`);
					assert.equal(await value("props.y"), String(s.props.y));
					assert.equal(await value("props.opacity"), "1");
					assert.equal(
						await ctx.page
							.locator('.tl-seg[data-segment-id="seg-caption"]')
							.getAttribute("aria-selected"),
						"true",
					);
					assert.equal(
						await playheadUs(ctx.page),
						before,
						"selecting a segment does not move the playhead",
					);
					return `seg-caption selected: inspector shows start ${s.at_us / 1e6}s, length ${s.duration_us / 1e6}s, y ${s.props.y}, opacity default 1`;
				},
			},
		],
	});
}
