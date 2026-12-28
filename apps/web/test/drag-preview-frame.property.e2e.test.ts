import { expect } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import {
	openEditorPage,
	seekToFrame,
	seg,
	segmentOf,
	settledScreen,
	untilDaemon,
} from "./edit-helpers.ts";
import {
	FIXTURE,
	fixtureDocument,
	writeFixtureProject,
} from "./fixture-project.ts";

async function withProject(
	make: (dir: string) => VideoDocument,
	check: (
		page: Page,
		daemon: DaemonSession,
		doc: VideoDocument,
	) => Promise<void>,
) {
	const temp = mkdtempSync(join(tmpdir(), "fishcut-editor-view-"));
	try {
		const dir = join(temp, "project");
		mkdirSync(dir);
		const doc = make(dir);
		writeFileSync(join(dir, "document.json"), serializeDocument(doc));
		const web = await buildWeb(join(temp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const browser = await openBrowser({
				outDir: join(temp, "out"),
				viewport: { width: 1440, height: 1000 },
			});
			try {
				let page = browser.page;
				await page.goto(await daemon.launchUrl());
				await page.getByTestId("open-existing").click();
				await page.getByTestId("project-path").fill(dir);
				page = await openEditorPage(page, () =>
					page.getByTestId("project-open").click(),
				);
				await seg(page, "seg-clip").waitFor();
				await check(page, daemon, doc);
			} finally {
				await browser.close();
			}
		} finally {
			await daemon.stop();
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

function twoClips(dir: string): VideoDocument {
	const base = writeFixtureProject(dir);
	const main = base.tracks[0];
	const segment = main?.segments[0];
	if (!main || !segment) throw Error("fixture has no main video segment");
	return {
		...base,
		tracks: [
			{
				...main,
				main: { magnet: false },
				segments: [
					segment,
					{ ...segment, id: "neighbor", at_us: segment.duration_us },
				],
			},
		],
	};
}

// #1094, a8ac61e4f. The dragged clip must follow the lanes measured before the preview changes their layout.
browserTest(
	"a drag keeps its original drop zone after the live preview moves the track rows",
	async () => {
		await withProject(twoClips, async (page, daemon, doc) => {
			for (const height of [800, 1000]) {
				await page.setViewportSize({ width: 1440, height });
				for (const fraction of [0.25, 0.75]) {
					const initial = await settledScreen(page, daemon, doc.id);
					const clip = await seg(page, "seg-clip").boundingBox();
					const strip = await page
						.getByTestId("new-overlay-drop")
						.boundingBox();
					if (!clip || !strip)
						throw Error("missing source clip or initial overlay strip");
					const x = clip.x + Math.min(45, clip.width / 2);
					const y = strip.y + strip.height * fraction;
					const mainY = clip.y + clip.height / 2;
					const clipTrack = () =>
						seg(page, "seg-clip").evaluate(
							(el) => el.closest<HTMLElement>(".tl-row")?.dataset.trackId,
						);
					await page.mouse.move(x, mainY);
					await page.mouse.down();
					let previewTrack: string;
					try {
						await page.mouse.move(x, y);
						previewTrack = await until(async () => {
							const owner = await clipTrack();
							return owner && owner !== doc.tracks[0]?.id ? owner : undefined;
						}, "the newly drawn overlay to contain the original clip");
						const liveLane = await page.evaluate(
							({ x, y }) =>
								document
									.elementFromPoint(x, y)
									?.closest<HTMLElement>(".tl-lane[data-track-id]")?.dataset
									.trackId,
							{ x, y: mainY },
						);
						expect(liveLane).toBe(previewTrack);
						// The new overlay is painted over the former main lane. Moving there must still target main.
						await page.mouse.move(x, mainY);
						await until(
							async () => (await clipTrack()) === doc.tracks[0]?.id,
							"the original main lane to receive the clip under the painted overlay",
						);
						await page.mouse.move(x, y);
						await until(
							async () => (await clipTrack()) === previewTrack,
							"the original drop strip to restore the same overlay",
						);
						// #1633, 7076be2d2. All elements under the pointer keep the drag cursor until release.
						for (const dx of [3, -2, 4]) {
							await page.mouse.move(x + dx, y);
							expect(
								await page.evaluate(
									({ x, y }) => {
										const painted = document.elementFromPoint(x, y);
										return painted && getComputedStyle(painted).cursor;
									},
									{ x: x + dx, y },
								),
							).toBe("grabbing");
						}
					} finally {
						await page.mouse.up();
					}
					expect(
						await page.locator("html").getAttribute("data-drag-cursor"),
					).toBeNull();
					const after = await untilDaemon(
						daemon,
						doc.id,
						(s) => s.project.undo.length > initial.project.undo.length,
						"the drag to commit once",
					);
					expect(after.project.undo).toHaveLength(
						initial.project.undo.length + 1,
					);
					expect(segmentOf(after.doc, "seg-clip")?.track.id).toBe(previewTrack);
					expect(segmentOf(after.doc, "neighbor")?.track.id).toBe(
						doc.tracks[0]?.id,
					);
					expect(after.doc.tracks).toHaveLength(2);
					await page.getByTestId("undo").click();
					await untilDaemon(
						daemon,
						doc.id,
						(s) => s.hash === initial.hash,
						"one undo to restore the original layout",
					);
				}
			}
		});
	},
	120_000,
);

// #1730, 33c3d9e41. Replacing the button text with icons preserved the spoken names and room for the focus outline.
browserTest(
	"every timeline icon keeps its action name and the toolbar fits its keyboard outline",
	async () => {
		await withProject(twoClips, async (page) => {
			const actions = {
				split: "현재 위치 분할",
				"delete-left": "왼쪽 지우기",
				"delete-right": "오른쪽 지우기",
				delete: "지우기",
				"add-track-visual": "화면 트랙",
				"add-track-audio": "오디오 트랙",
				"magnet-toggle": "자석",
				"track-settings": "트랙 설정",
				"mode-select": "선택 모드",
				"mode-split": "분할 모드",
				"snap-toggle": "자동 스냅",
			};
			const bar = page.getByRole("toolbar", { name: "타임라인 편집 도구" });
			for (const width of [960, 1440]) {
				await page.setViewportSize({ width, height: 800 });
				await seg(page, "seg-clip").click();
				await page.getByTestId("snap-toggle").click();
				// Keyboard input enables Chromium's focus-visible modality before moving among the icon buttons.
				await page.keyboard.press("Tab");
				for (const [id, name] of Object.entries(actions)) {
					const button = bar.getByRole("button", { name, exact: true });
					expect(await button.getAttribute("data-testid")).toBe(id);
					expect((await button.getAttribute("title"))?.startsWith(name)).toBe(
						true,
					);
					if (await button.isDisabled()) continue;
					await button.focus();
					const measured = await button.evaluate((el) => {
						const toolbar = el.closest('[role="toolbar"]');
						if (!toolbar) throw Error("button outside the timeline toolbar");
						const style = getComputedStyle(el),
							rect = el.getBoundingClientRect(),
							container = toolbar.getBoundingClientRect();
						const outline =
							parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
						return {
							keyboard: el.matches(":focus-visible"),
							outline,
							top: rect.top - container.top,
							bottom: container.top + toolbar.clientHeight - rect.bottom,
						};
					});
					expect(measured.keyboard).toBe(true);
					expect(measured.outline).toBeGreaterThan(0);
					expect(measured.top + 0.5).toBeGreaterThanOrEqual(measured.outline);
					expect(measured.bottom + 0.5).toBeGreaterThanOrEqual(
						measured.outline,
					);
				}
			}
		});
	},
	120_000,
);

// Classify bright channels after YUV decoding so color-range conversion cannot masquerade as a wrong frame.
const COLORS = [
	{ name: "white", bright: [true, true, true] },
	{ name: "red", bright: [true, false, false] },
	{ name: "blue", bright: [false, false, true] },
	{ name: "lime", bright: [false, true, false] },
];

function colorVideo(dir: string): VideoDocument {
	const width = 96,
		height = 144;
	mkdirSync(join(dir, "media"));
	const file = join(dir, FIXTURE.clip);
	const input = COLORS.flatMap(({ name }) => [
		"-f",
		"lavfi",
		"-i",
		`color=c=${name}:s=${width}x${height}:r=30:d=0.5`,
	]);
	const rendered = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		...input,
		"-filter_complex",
		"[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-pix_fmt",
		"yuv420p",
		file,
	]);
	if (rendered.exitCode !== 0) throw Error(rendered.stderr.toString());
	const bytes = readFileSync(file);
	const base = fixtureDocument(
		new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
		bytes.length,
	);
	const clip = base.assets[0];
	const track = base.tracks[0];
	if (!clip || !track) throw Error("fixture has no video asset or track");
	return {
		...base,
		canvas: { ...base.canvas, width, height },
		assets: [{ ...clip, props: { ...clip.props, width, height } }],
		tracks: [track],
	};
}

// #556, 864c5c62c. Freezing the first blank frame made valid video appear empty at later editor times.
browserTest(
	"the preview paints the source frame at the playhead and stays inside its panel through resizes",
	async () => {
		await withProject(colorVideo, async (page, _daemon, doc) => {
			const canvas = page.getByTestId("preview-canvas");
			for (const width of [960, 1280]) {
				await page.setViewportSize({ width, height: 800 });
				await page.getByTestId("zoom-fit").click();
				for (const frame of [5, 24, 38, 53, 23]) {
					await seekToFrame(page, frame, doc.canvas.fps);
					await until(async () => {
						const drawn = await canvas.getAttribute("data-frame");
						return drawn !== null && Math.abs(Number(drawn) - frame) <= 1;
					}, `the picture at frame ${frame}`);
					const rendered = await canvas.evaluate((node) => {
						const el = node as HTMLCanvasElement;
						const ctx = el.getContext("2d");
						if (!ctx) throw Error("no preview paint context");
						const bounds = el.getBoundingClientRect();
						const area = el.parentElement?.getBoundingClientRect();
						if (!area) throw Error("canvas has no preview area");
						return {
							inPanel:
								bounds.width > 0 &&
								bounds.height > 0 &&
								bounds.left >= area.left - 1 &&
								bounds.right <= area.right + 1 &&
								bounds.top >= area.top - 1 &&
								bounds.bottom <= area.bottom + 1,
							pixels: [0.25, 0.5, 0.75].map((t) =>
								Array.from(
									ctx.getImageData(el.width * t, el.height * t, 1, 1).data,
								),
							),
						};
					});
					expect(rendered.inPanel).toBe(true);
					const wanted = COLORS[Math.floor(frame / 15)];
					if (!wanted) throw Error(`frame ${frame} outside the color strip`);
					for (const pixel of rendered.pixels) {
						expect(pixel[3]).toBe(255);
						expect(
							pixel.slice(0, 3).map((v) => v >= 128),
							`frame ${frame}, pixel ${pixel}`,
						).toEqual(wanted.bright);
					}
				}
			}
		});
	},
	120_000,
);
