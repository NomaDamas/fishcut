// The Mac editor on a small synthetic project of its own, for the tests of what lies over the preview's picture
// (preview-view.e2e.test.ts, guides.e2e.test.ts): the daemon of the test file, a project at any canvas with any lines,
// the 보기 menu, and boxes measured on the screen.
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serializeDocument, type VideoDocument } from "@fishcut/core/document";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { frameStartUs } from "@fishcut/core/planner";
import type { Locator, Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { buildWeb } from "../build.ts";
import { snapshot } from "./edit-helpers.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

export const tmp = mkdtempSync("/tmp/fc-view.");
export const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
mkdirSync(out, { recursive: true });
export const SAVED = "fishcut.preview-view";
export const chord = (key: string) =>
	process.platform === "darwin" ? `⌘${key}` : `Ctrl+${key}`;

let running: Promise<DaemonSession> | undefined;
export function host(): Promise<DaemonSession> {
	mkdirSync(out, { recursive: true });
	running ??= (async () =>
		startDaemon({
			attach: false,
			env: {
				HOME: tmp,
				PI_CODING_AGENT_DIR: join(tmp, "pi"),
				PI_OFFLINE: "1",
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_FFMPEG_CACHE: ffmpegCache(),
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
			},
		}))();
	return running;
}
/** Call it after the last test of the file. */
export async function stopHost(): Promise<void> {
	const last = running;
	// another test file of the same run starts its own
	running = undefined;
	await (await last)?.stop();
	rmSync(tmp, { recursive: true, force: true });
}

/** The fixture's two seconds of picture five times over (still playing after a change), at any canvas. */
export function writeProject(
	name: string,
	canvas: { width: number; height: number; fps?: { num: number; den: number } },
	lines: Pick<VideoDocument, "guides" | "grid"> = {},
): { folder: string; doc: VideoDocument } {
	const folder = join(tmp, "projects", name);
	const base = writeFixtureProject(folder);
	const fps = canvas.fps ?? base.canvas.fps;
	const length = frameStartUs(FIXTURE.frames, fps);
	const doc: VideoDocument = {
		...base,
		id: crypto.randomUUID(),
		name,
		canvas: { ...base.canvas, ...canvas, fps },
		...lines,
		tracks: base.tracks.map((track) =>
			track.id === "trk-video"
				? {
						...track,
						segments: track.segments.flatMap((segment) =>
							[0, 1, 2, 3, 4].map((i) => ({
								...segment,
								id: `${segment.id}-${i}`,
								at_us: i * length,
								duration_us: length,
								source: { in_us: 0, out_us: length },
							})),
						),
					}
				: {
						...track,
						segments: track.segments.map((segment) => ({
							...segment,
							at_us: frameStartUs(FIXTURE.captionFrom, fps),
							duration_us: length - frameStartUs(FIXTURE.captionFrom, fps),
						})),
					},
		),
	};
	writeFileSync(join(folder, "document.json"), serializeDocument(doc));
	return { folder, doc };
}

/** The editor on a new project in its own browser; `saved` is what this device already kept. */
export async function openEditor(
	name: string,
	canvas: Parameters<typeof writeProject>[1],
	saved: { [key: string]: string } = {},
	drawnLines: Parameters<typeof writeProject>[2] = {},
) {
	const daemon = await host();
	const project = writeProject(name, canvas, drawnLines);
	await daemon.socketJson("/api/projects/open", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ path: project.folder }),
	});
	const browser: BrowserSession = await openBrowser({
		outDir: out,
		viewport: { width: 1440, height: 900 },
	});
	const page = browser.page;
	await page.goto(await daemon.launchUrl());
	await page.evaluate((values) => {
		for (const [key, value] of Object.entries(values))
			localStorage.setItem(key, value);
	}, saved);
	const id = project.doc.id;
	await page.goto(`${daemon.url}/#/p/${id}`);
	// the page reads what the device kept when it loads
	await page.reload();
	const canvasEl = page.getByTestId("preview-canvas");
	const drawn = async () => Number(await canvasEl.getAttribute("data-drawn"));
	await until(async () => (await drawn()) > 0, "the first frame");
	const button = page.getByTestId("preview-view");
	const menu = page.getByTestId("preview-view-menu");
	// the 격자's kinds are in a submenu, which is drawn beside the menu
	const item = (id_: string) => page.getByTestId(`menu-item-${id_}`);
	const pick = async (id_: string) => {
		await button.click();
		if (/^view-grid-(none|thirds|center|square)$/.test(id_))
			await item("view-grid-kind").click();
		await item(id_).click();
		await menu.waitFor({ state: "detached" });
	};
	return {
		daemon,
		browser,
		page,
		id,
		canvas: canvasEl,
		drawn,
		button,
		menu,
		item,
		pick,
		revision: async () => (await snapshot(daemon, id)).project.revision,
		doc: async () => (await snapshot(daemon, id)).doc,
	};
}

export const box = async (locator: Locator) => {
	const rect = await locator.boundingBox();
	if (!rect) throw new Error("not on the screen");
	return rect;
};
type Box = Awaited<ReturnType<typeof box>>;

/**
 * An element's place once it stands still. A message above the preview moves the picture, and the layers on it follow a
 * frame later, so a press at a place read in between lands beside a handle.
 */
export async function stillBox(locator: Locator): Promise<Box> {
	await locator.evaluate(async (el) => {
		let last = "";
		for (let same = 0; same < 5; ) {
			await new Promise((done) => requestAnimationFrame(done));
			const { x, y, width, height } = el.getBoundingClientRect();
			const now = [x, y, width, height].join();
			same = now === last ? same + 1 : 0;
			last = now;
		}
	});
	return box(locator);
}

export function expectSameBox(a: Box, b: Box) {
	for (const side of ["x", "y", "width", "height"] as const)
		expect(Math.abs(a[side] - b[side]), side).toBeLessThanOrEqual(1);
}

/** The test id of what a press at this point reaches. */
export const hit = (page: Page, x: number, y: number) =>
	page.evaluate(
		([px, py]) =>
			document
				.elementFromPoint(px as number, py as number)
				?.closest("[data-testid]")
				?.getAttribute("data-testid") ?? null,
		[x, y],
	);

/** The middle of every grid line, in px from the picture's left (upright lines) and top (level lines). */
export async function lines(page: Page) {
	const picture = await box(page.getByTestId("preview-canvas"));
	const read = async (axis: "x" | "y") => {
		const all = page.locator(
			`[data-testid="preview-grid"] i[data-axis="${axis}"]`,
		);
		const at: number[] = [];
		for (let i = 0; i < (await all.count()); i++) {
			const line = await box(all.nth(i));
			// each line runs the whole of the picture the other way
			expect(
				Math.abs(
					(axis === "x" ? line.height : line.width) -
						(axis === "x" ? picture.height : picture.width),
				),
			).toBeLessThanOrEqual(1);
			at.push(
				axis === "x"
					? line.x + line.width / 2 - picture.x
					: line.y + line.height / 2 - picture.y,
			);
		}
		return at;
	};
	return { x: await read("x"), y: await read("y"), picture };
}

/** Where the lines belong on a picture of this size: the short side is twelve square cells, laid from the middle. */
function expected(kind: "thirds" | "center" | "square", w: number, h: number) {
	if (kind === "thirds")
		return { x: [w / 3, (2 * w) / 3], y: [h / 3, (2 * h) / 3] };
	if (kind === "center") return { x: [w / 2], y: [h / 2] };
	const cell = Math.min(w, h) / 12;
	const side = (size: number) =>
		Array.from({ length: 41 }, (_, i) => size / 2 + (i - 20) * cell).filter(
			(at) => at > 1 && at < size - 1,
		);
	return { x: side(w), y: side(h) };
}

export async function expectGrid(
	page: Page,
	kind: "thirds" | "center" | "square",
) {
	const found = await lines(page);
	const want = expected(kind, found.picture.width, found.picture.height);
	for (const axis of ["x", "y"] as const) {
		expect(found[axis].length, `${kind} ${axis}`).toBe(want[axis].length);
		found[axis].forEach((at, i) => {
			expect(
				Math.abs(at - (want[axis][i] ?? 0)),
				`${kind} ${axis} line ${i}`,
			).toBeLessThanOrEqual(1);
		});
	}
}

/** Nothing drawn over the picture takes a pointer or the focus. */
export const takesNothing = (page: Page) =>
	page.evaluate(() => {
		const layers = document.querySelectorAll(
			'[data-testid="preview-screen"], [data-testid="preview-grid"]',
		);
		return Array.from(layers)
			.flatMap((layer) => [layer, ...layer.querySelectorAll("*")])
			.filter(
				(el) =>
					getComputedStyle(el).pointerEvents !== "none" ||
					el.matches("button, a[href], input, [tabindex]"),
			)
			.map((el) => el.outerHTML.slice(0, 80));
	});
