// Helpers the editing scenarios share (editing-scenario.ts, scripts/proof/e2e/ac-4.ts): open a fixture project
// through the projects page, read the daemon's document and hash it, wait for the screen to show a revision, drag
// with real mouse events, seek on the ruler, and run the real CLI against the same daemon (the AI's path).
import "../../../scripts/test-preload.ts"; // daemons the CLI starts from here exit with this run
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import { hashDocument } from "../../../scripts/proof/e2e/document-hash.ts";
import type { StepContext } from "../../../scripts/proof/e2e/scenario.ts";
import { ARRANGEMENT_KEY } from "../src/pages/editor/lib/arrangement.ts";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");

/**
 * Keeps this browser's editor on 가로 (#2471). A video taller than it is wide opens 세로, so a test that is about the
 * 가로 layout (the preview above the full-width timeline, the 속성 panel's own splitter) picks it first. Call it on a
 * page of the daemon before the editor opens: the choice is read as the editor mounts.
 */
export async function keepWideArrangement(page: Page): Promise<void> {
	await page.evaluate(
		(key) => localStorage.setItem(key, "wide"),
		ARRANGEMENT_KEY,
	);
}
export const CLI_MAIN = join(REPO_ROOT, "apps/cli/main.ts");

export interface HistorySummary {
	output_path: string;
	revision: number;
	can_undo: boolean;
	can_redo: boolean;
	undo: { id: string; actor: string; label: string; group: string | null }[];
	redo: { id: string; actor: string; label: string; group: string | null }[];
}

export interface Snapshot {
	doc: VideoDocument;
	project: HistorySummary;
	hash: string;
}

/** The document and history as the daemon has them (never the page's copy). */
export async function snapshot(
	daemon: DaemonSession,
	projectId: string,
): Promise<Snapshot> {
	const r = (await daemon.json(`/api/projects/${projectId}`)) as {
		doc: VideoDocument;
		project: HistorySummary;
	};
	return { ...r, hash: hashDocument(r.doc) };
}

/** Polls the daemon until `ok` holds for its state; returns that state. */
export function untilDaemon(
	daemon: DaemonSession,
	projectId: string,
	ok: (s: Snapshot) => boolean,
	what: string,
	ms = 8000,
): Promise<Snapshot> {
	return until(
		async () => {
			const s = await snapshot(daemon, projectId);
			return ok(s) ? s : undefined;
		},
		what,
		ms,
	);
}

/** Waits until the screen shows the daemon's current revision and has no edit request in flight. */
export async function settledScreen(
	page: Page,
	daemon: DaemonSession,
	projectId: string,
	ms = 5000,
): Promise<Snapshot> {
	const s = await snapshot(daemon, projectId);
	const editor = page.getByTestId("editor");
	await until(
		async () =>
			(await editor.getAttribute("data-revision")) ===
				String(s.project.revision) &&
			(await editor.getAttribute("data-pending")) === "0",
		`the screen to show revision ${s.project.revision}`,
		ms,
	);
	return s;
}

/**
 * Waits until the preview has drawn a frame that shows `segmentId`, so a click on the canvas can pick it. The editor
 * takes a revision (settledScreen) before the preview draws it; a click in between finds no box and clears the
 * selection.
 */
export async function untilPreviewShows(
	page: Page,
	segmentId: string,
): Promise<void> {
	await until(
		async () =>
			(
				(await page.getByTestId("canvas-overlay").getAttribute("data-boxes")) ??
				""
			)
				.split(" ")
				.includes(segmentId),
		`the preview to draw ${segmentId}`,
	);
}

/**
 * Waits until the preview's pointer-surface boxes (selection box, handles, what a click picks) come from the frame
 * drawn last, and that frame is of the document the screen shows. Call it after settledScreen: the screen takes a
 * revision before the preview draws it, and the boxes follow the drawn frame one render later.
 */
export async function untilBoxesCurrent(page: Page): Promise<void> {
	const canvas = page.getByTestId("preview-canvas");
	await until(async () => {
		const boxesPlan = await canvas.getAttribute("data-boxes-plan");
		return (
			!!boxesPlan && boxesPlan === (await canvas.getAttribute("data-plan-hash"))
		);
	}, "the preview's boxes to come from the current document's drawn frame");
}

/** Reveals the home screen's secondary "기존 폴더 열기" part (#1017) and types `dir` into its path field. */
export async function fillOpenExisting(
	ctx: StepContext,
	dir: string,
): Promise<void> {
	await ctx.page.getByTestId("new-project").waitFor();
	const toggle = ctx.page.getByTestId("open-existing");
	if (await toggle.count()) await toggle.click();
	await ctx.page.getByTestId("open-project").waitFor();
	await ctx.page.getByTestId("project-path").fill(dir);
}

/** Follow the real editor opened by a desktop dashboard action. */
export async function openEditorPage(
	dashboard: Page,
	action: () => Promise<unknown>,
): Promise<Page> {
	const [editor] = await Promise.all([
		dashboard.waitForEvent("popup"),
		action(),
	]);
	return editor;
}

/**
 * A new project the way a person makes one (#1017): the frame's template card (one step), with no folder typed. The daemon
 * picks `<projects-dir>/<yymmdd>-<hhmm>` (a temp folder under the Proof's daemon, never the real ~/Movies).
 * Returns the project id and the folder the daemon chose.
 */
export async function createProject(
	ctx: StepContext,
	frame: string,
	/** A style of the frame's template tile, picked inside it; default: the frame's default style card. */
	style?: string,
): Promise<{ id: string; path: string }> {
	await ctx.page.getByTestId("new-project").waitFor();
	// the main flow asks for no folder: no path field until 기존 폴더 열기 is asked for
	if (await ctx.page.getByTestId("project-path").count())
		throw new Error("the start screen shows a folder path field");
	// #2327: a frame is one skill template tile and its other styles are buttons inside it; pick the style first
	if (style)
		await ctx.page
			.getByTestId("skill-template-card")
			.filter({
				has: ctx.page.locator(`.mac-start-card[data-frame="${frame}"]`),
			})
			.locator(
				`[data-testid="skill-style-choice"][data-style-choice="${style}"]`,
			)
			.click();
	// #774: one template card is one step; the frame's default style card, no 만들기 button
	ctx.page = await openEditorPage(ctx.page, () =>
		ctx.page
			.locator(
				style
					? `.mac-start-card[data-frame="${frame}"][data-style="${style}"]`
					: `.mac-start-card[data-frame="${frame}"][data-default="true"]`,
			)
			.click(),
	);
	await ctx.page.getByTestId("editor").waitFor();
	const id = await ctx.page
		.getByTestId("editor")
		.getAttribute("data-project-id");
	if (!id) throw new Error("the editor shows no project id");
	// the toolbar says where the project lives (its hover title is the absolute path)
	const shown = ctx.page.getByTestId("editor-path");
	await shown.waitFor();
	const path = await shown.getAttribute("title");
	const summary = (await ctx.daemon.json(
		`/api/projects/${encodeURIComponent(id)}`,
	)) as { project: { path: string } };
	if (!/\/\d{6}-\d{4}(-\d+)?$/.test(summary.project.path))
		throw new Error(`the daemon chose ${summary.project.path}`);
	if (summary.project.path.startsWith(join(homedir(), "Movies/")))
		throw new Error(`a test project landed in ${summary.project.path}`);
	if (path !== summary.project.path)
		throw new Error(`the toolbar shows ${path}, not ${summary.project.path}`);
	return { id, path: summary.project.path };
}

/** Opens `dir` through the projects page's 기존 폴더 열기 and returns the project id. */
export async function openProject(
	ctx: StepContext,
	dir: string,
): Promise<string> {
	await fillOpenExisting(ctx, dir);
	ctx.page = await openEditorPage(ctx.page, () =>
		ctx.page.getByTestId("project-open").click(),
	);
	await ctx.page.getByTestId("editor").waitFor();
	const id = await ctx.page
		.getByTestId("editor")
		.getAttribute("data-project-id");
	if (!id) throw new Error("the editor shows no project id");
	await ctx.page.locator(".tl-seg").first().waitFor();
	return id;
}

export function segmentOf(
	doc: VideoDocument,
	id: string,
): { track: Track; segment: Segment } | undefined {
	for (const track of doc.tracks) {
		const segment = track.segments.find((s) => s.id === id);
		if (segment) return { track, segment };
	}
	return undefined;
}

export const seg = (page: Page, id: string) =>
	page.locator(`.tl-seg[data-segment-id="${id}"]`);

export async function pxPerSecond(page: Page): Promise<number> {
	return Number(
		await page.getByTestId("timeline").getAttribute("data-px-per-second"),
	);
}

/**
 * Presses at the point of `from` (a locator, its centre or `at` inside it), moves in `steps` real mouse moves by
 * (dx, dy), and releases: one drag the way a person makes it.
 */
export async function mouseDrag(
	page: Page,
	from: ReturnType<Page["locator"]>,
	by: { dx: number; dy?: number },
	options: { steps?: number; at?: "centre" | "left" | "right" } = {},
): Promise<void> {
	const box = await from.boundingBox();
	if (!box) throw new Error("drag: the element has no box");
	const x =
		options.at === "left"
			? box.x + 2
			: options.at === "right"
				? box.x + box.width - 2
				: box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + by.dx, y + (by.dy ?? 0), {
		steps: options.steps ?? 12,
	});
	await page.mouse.up();
}

/** Clicks the ruler in the middle of frame k of a document at `fps`. */
export async function seekToFrame(
	page: Page,
	k: number,
	fps: { num: number; den: number },
): Promise<number> {
	const pps = await pxPerSecond(page);
	const sec = ((k + 0.5) * fps.den) / fps.num;
	const point = await page
		.getByTestId("timeline-ruler")
		.evaluate((ruler, offset) => {
			const scroller = ruler.closest<HTMLElement>(
				'[data-testid="timeline-scroll"]',
			);
			const corner = scroller?.querySelector(
				'[data-testid="timeline-timecode"]',
			);
			if (!scroller || !corner)
				throw new Error("the ruler has no scroll area or track header");
			const left = corner.getBoundingClientRect().right;
			const right =
				scroller.getBoundingClientRect().left + scroller.clientWidth;
			const target = ruler.getBoundingClientRect().left + offset;
			// Reveal the requested frame before clicking: the ruler itself spans the full timeline,
			// including positions beyond the viewport or hidden behind the sticky track headers.
			if (target < left || target >= right)
				scroller.scrollLeft += target - (left + right) / 2;
			const box = ruler.getBoundingClientRect();
			return { x: box.left + offset, y: box.top + box.height / 2 };
		}, sec * pps);
	await page.mouse.click(point.x, point.y);
	return until(async () => {
		const t = Number(
			await page.getByTestId("playhead").getAttribute("data-time-us"),
		);
		return Math.abs(t - sec * 1e6) < 2e6 / fps.num ? t : undefined;
	}, `the playhead to reach frame ${k}`);
}

export interface CliRun {
	code: number;
	stdout: string;
	stderr: string;
	// biome-ignore lint/suspicious/noExplicitAny: the CLI prints JSON the caller reads
	json: any;
}

/** The real CLI (apps/cli) on the daemon's Unix socket, the way an agent edits. */
export async function cli(
	daemon: DaemonSession,
	args: string[],
): Promise<CliRun> {
	const proc = Bun.spawn(
		["bun", CLI_MAIN, "--socket", daemon.socket, "--no-start", ...args],
		{ cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	let json: unknown;
	try {
		json = JSON.parse(stdout);
	} catch {
		json = undefined;
	}
	return { code, stdout, stderr, json };
}

export const short = (hash: string) => hash.slice(0, 12);

/** Asset ids of the media bin's cards, in the order shown. */
export async function binCards(page: Page): Promise<string[]> {
	return page
		.locator('[data-testid^="bin-card-"]')
		.evaluateAll((els) =>
			els.map((e) => (e as HTMLElement).dataset.assetId ?? ""),
		);
}

/** Presses 글자 더하기 (or 자막 더하기) in its tool panel, opening the tool first when it is not showing (#1094 R6). */
export async function addTextButton(
	page: Page,
	subtitle = false,
): Promise<void> {
	const panel = page.getByTestId(subtitle ? "subtitle-panel" : "text-panel");
	if (!(await panel.isVisible()))
		await page.getByTestId(subtitle ? "rail-subtitle" : "rail-text").click();
	await page.getByTestId(subtitle ? "add-subtitle" : "add-text").click();
}

/** Opens the 미디어 panel when it is not showing. */
export async function openBin(page: Page): Promise<void> {
	if (!(await page.getByTestId("media-bin").isVisible()))
		await page.getByTestId("rail-media").click();
}

/**
 * What a person does to put files on the timeline (#1094): import them into the media bin (the bin only; the
 * timeline does not change), then press + on the new cards. Several files: the cards are picked in order and
 * one + puts them all in (one history entry). Returns the asset ids of the new cards.
 */
export async function importAndInsert(
	page: Page,
	files: string | string[],
): Promise<string[]> {
	await openBin(page);
	const before = await binCards(page);
	const list = Array.isArray(files) ? files : [files];
	await page.getByTestId("import-input").setInputFiles(list);
	let fresh: string[] = [];
	await until(async () => {
		fresh = (await binCards(page)).filter((id) => !before.includes(id));
		return fresh.length === list.length;
	}, `${list.length} new media bin card(s)`);
	const [first] = fresh;
	if (!first) return fresh;
	// the imported cards come in picked (#1141): the first card's + puts them all in, in the order picked
	await page.getByTestId(`bin-add-${first}`).click();
	return fresh;
}

/**
 * A layer button of a track (#947 R7: CapCut식 track heads keep layer order in the track's ... menu). Opens the
 * menu when it is not open and returns the button; pressing it closes the menu.
 */
export async function layerButton(
	page: Page,
	trackId: string,
	direction: "up" | "down",
) {
	const button = page.getByTestId(`layer-${direction}-${trackId}`);
	if (!(await button.isVisible()))
		await page.getByTestId(`track-menu-${trackId}`).click();
	await button.waitFor();
	return button;
}

/** Open a 만들기 step from its head unless it is open: only the current step is open by itself (#1736). */
export async function openStep(page: Page, name: string): Promise<void> {
	const step = page.getByTestId(`step-${name}`);
	if ((await step.getAttribute("data-open")) !== "1")
		await page.getByTestId(`step-${name}-toggle`).click();
	await until(
		async () => (await step.getAttribute("data-open")) === "1",
		`step ${name} to open`,
	);
}

/** Pick a line of an OptionPicker by its value, which its button and its lines carry in `attribute`. */
async function pickLine(
	page: Page,
	testId: string,
	attribute: string,
	value: string,
): Promise<void> {
	const button = page.getByTestId(testId);
	await button.click();
	await page.locator(`[role="option"][${attribute}="${value}"]`).click();
	await until(
		async () => (await button.getAttribute(attribute)) === value,
		`${testId} to show ${value}`,
	);
}
/** 올릴 채널 of the 게시 panel. */
export const pickChannel = (page: Page, id: string): Promise<void> =>
	pickLine(page, "publish-channel", "data-channel", id);
/** 목소리 of the 나레이션 step: a voice preset for this video, or "" for the voice the rule gives. */
export const pickVoice = (page: Page, preset: string): Promise<void> =>
	pickLine(page, "narration-voice-pick", "data-voice-preset", preset);

/**
 * Wait for the narration run a click started: "aligned" once the step is finished (it folds, so its status line is
 * gone), or "failed" with the status text while the step is still open (#1736).
 */
export async function narrationOutcome(
	page: Page,
	ms = 120_000,
): Promise<{ state: "aligned" | "failed"; text: string }> {
	const step = page.getByTestId("step-narration");
	const status = page.getByTestId("narration-status");
	return until(
		async () => {
			if ((await step.getAttribute("data-done")) === "1")
				return { state: "aligned" as const, text: "" };
			if ((await status.count()) === 0) return undefined;
			if ((await status.getAttribute("data-state")) === "failed")
				return { state: "failed" as const, text: await status.innerText() };
			return undefined;
		},
		"the narration and the word times",
		ms,
	);
}
