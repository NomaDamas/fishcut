// The editor's resizable panes (#1663, the timeline's height #1012): the left panel's right edge and the inspector's left
// edge are dragged, arrowed and double-clicked like the timeline's top edge, keep their size for the next time the
// window opens, and never take the canvas below its minimum. A real daemon serves the built app and a real headless
// Chromium works a project with one video. panes.e2e.test.ts maps the steps to the claims; the screen's rules are in
// apps/web/README.md ("패널 크기").
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { PANES, PLAYER_MIN } from "../src/pages/editor/lib/panes.ts";
import {
	createProject,
	importAndInsert,
	keepWideArrangement,
	seg,
	settledScreen,
	snapshot,
	untilBoxesCurrent,
} from "./edit-helpers.ts";

export interface PanesScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const VIEWPORT = { width: 1600, height: 1000 };

type Side = "left" | "right";
const EDGE = {
	left: {
		testId: "left-resizer",
		pane: "왼쪽 패널",
		key: PANES.left.storageKey,
	},
	right: {
		testId: "right-resizer",
		pane: "속성",
		key: PANES.right.storageKey,
	},
} as const;

interface Widths {
	/** the editor's work area: the window's width */
	main: number;
	/** the room the row's columns share: the row less the gaps between the islands (#1728) */
	row: number;
	left: number;
	right: number;
	player: number;
}

/** The widths of the work area, the room of the row of panels and its three columns now (a folded panel is 0). */
async function widths(page: Page): Promise<Widths> {
	return page.evaluate(() => {
		const w = (selector: string) =>
			document.querySelector(selector)?.getBoundingClientRect().width ?? 0;
		const row = document.querySelector(".editor-panels");
		let room = 0;
		if (row) {
			const style = getComputedStyle(row);
			const columns = style.gridTemplateColumns.split(" ").length;
			const gap = Number.parseFloat(style.columnGap) || 0;
			room = row.getBoundingClientRect().width - gap * Math.max(0, columns - 1);
		}
		return {
			main: w(".editor-main"),
			row: room,
			left: w(".workspace-left"),
			right: w(".workspace-right"),
			player: w(".workspace-canvas"),
		};
	});
}

/**
 * The widths the panels have until a person drags them, at the window's size now: what styles.css says, resolved by
 * the page (both defaults follow the row's room, #2498), not repeated here. A box laid out of the row's flow
 * takes each default as its width. With nothing kept the row has no inline width, so the stylesheet's value is read.
 */
async function defaultsNow(
	page: Page,
): Promise<{ left: number; right: number }> {
	return page.evaluate(() => {
		const row = document.querySelector(".editor-panels") as HTMLElement;
		const probe = document.createElement("div");
		probe.style.cssText = "position: absolute; visibility: hidden; height: 0";
		row.append(probe);
		const width = (name: string) => {
			probe.style.width = `var(${name})`;
			return probe.getBoundingClientRect().width;
		};
		const out = { left: width("--left-width"), right: width("--right-width") };
		probe.remove();
		return out;
	});
}

/** A hidden panel has no box (display none), so its width reads 0 here too. */
const near = (got: number, want: number, by = 1) => Math.abs(got - want) <= by;

export async function runPanesScenario(
	o: PanesScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const clip = join(o.workDir, "clip.mp4");
	const made = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=s=320x240:r=30:d=4",
		"-c:v",
		"libx264",
		"-bf",
		"0",
		"-pix_fmt",
		"yuv420p",
		clip,
	]);
	if (made.exitCode !== 0) throw new Error(`ffmpeg: ${made.stderr}`);

	let projectId = "";
	let segmentId = "";
	/** The widths the panels have until a person drags them, in the scenario's window (defaultsNow). */
	const defaults = { left: 0, right: 0 };

	const edge = (page: Page, side: Side) => page.getByTestId(EDGE[side].testId);
	const stored = (page: Page, key: string) =>
		page.evaluate((k) => localStorage.getItem(k), key);
	const dragCursor = (page: Page) =>
		page.evaluate(() => document.documentElement.dataset.dragCursor ?? null);
	/** What the separator tells assistive technology, once it has caught up with the layout. */
	const reading = async (page: Page, testId: string) => {
		const grip = page.getByTestId(testId);
		const read = async () => ({
			now: Number(await grip.getAttribute("aria-valuenow")),
			min: Number(await grip.getAttribute("aria-valuemin")),
			max: Number(await grip.getAttribute("aria-valuemax")),
		});
		return read();
	};
	/** Drags a panel's edge by `dx` from where it is now, the way a person does: press, move in steps, let go. */
	const dragEdge = async (
		page: Page,
		testId: string,
		by: { dx?: number; dy?: number },
		onTheWay?: () => Promise<void>,
	) => {
		const box = await page.getByTestId(testId).boundingBox();
		assert.ok(box, `${testId} has a box`);
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + (by.dx ?? 0) / 2, y + (by.dy ?? 0) / 2, {
			steps: 4,
		});
		await page.mouse.move(x + (by.dx ?? 0), y + (by.dy ?? 0), { steps: 4 });
		await onTheWay?.();
		await page.mouse.up();
	};
	/** Waits for the separator's value to follow the pane's real size, then gives the reading. */
	const settledReading = async (page: Page, side: Side) => {
		const testId = EDGE[side].testId;
		await until(async () => {
			const w = await widths(page);
			const r = await reading(page, testId);
			return near(r.now, w[side], 0.6);
		}, `${testId} to report the ${side} width`);
		return reading(page, testId);
	};

	return runScenario({
		name: "panes",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: VIEWPORT,
		steps: [
			{
				id: "setup",
				async run(ctx: StepContext) {
					await keepWideArrangement(ctx.page);
					const p = await createProject(ctx, "");
					projectId = p.id;
					await importAndInsert(ctx.page, [clip]);
					await settledScreen(ctx.page, ctx.daemon, projectId);
					const s = await snapshot(ctx.daemon, projectId);
					const found = s.doc.tracks
						.flatMap((t) => t.segments)
						.find((x) => x.id);
					assert.ok(found, "a clip on the timeline");
					segmentId = found.id;
					const css = await defaultsNow(ctx.page);
					assert.ok(
						css.left > 0 && css.right > 0,
						"the default widths are in the CSS",
					);
					defaults.left = css.left;
					defaults.right = css.right;
					return `project ${projectId} with clip ${segmentId}; CSS defaults ${css.left} / ${css.right}`;
				},
			},
			{
				id: "defaults-and-names",
				async run(ctx) {
					const p = ctx.page;
					// nothing kept: the sizes are the CSS defaults, as before the panes could be dragged
					for (const side of ["left", "right"] as const)
						assert.equal(await stored(p, EDGE[side].key), null);
					const w = await widths(p);
					assert.ok(near(w.left, defaults.left), `left ${w.left}`);
					assert.ok(near(w.right, defaults.right), `right ${w.right}`);
					assert.ok(
						near(w.player, w.row - defaults.left - defaults.right),
						`the canvas takes the rest: ${w.player} of ${w.row}`,
					);
					const lines: string[] = [];
					for (const side of ["left", "right"] as const) {
						const grip = edge(p, side);
						assert.equal(await grip.getAttribute("role"), "separator");
						assert.equal(
							await grip.getAttribute("aria-orientation"),
							"vertical",
						);
						assert.equal(await grip.getAttribute("tabindex"), "0");
						const name = await grip.getAttribute("aria-label");
						assert.ok(name?.includes("너비"), `${side} has a name: ${name}`);
						const r = await settledReading(p, side);
						assert.ok(
							r.min <= r.now && r.now <= r.max,
							`${side}: ${r.min} <= ${r.now} <= ${r.max}`,
						);
						assert.equal(r.min, PANES[side].min);
						// the default lies inside the range, so a double click never lands outside it
						lines.push(`${side} ${r.min}..${r.max}, now ${r.now}`);
						// the pointer over it asks for col-resize, and it is the thing under the pointer
						const box = await grip.boundingBox();
						assert.ok(box);
						const under = await grip.evaluate(
							(el, [x, y]) => {
								const at = document.elementFromPoint(x ?? 0, y ?? 0);
								return {
									onTarget: at === el,
									cursor: at ? getComputedStyle(at).cursor : "none",
								};
							},
							[box.x + box.width / 2, box.y + box.height / 2] as const,
						);
						assert.deepEqual(under, { onTarget: true, cursor: "col-resize" });
						// it sits on the line between its panel and the canvas
						const panel = await p
							.locator(`section[aria-label="${EDGE[side].pane}"]`)
							.boundingBox();
						assert.ok(panel);
						const line = side === "left" ? panel.x + panel.width : panel.x;
						assert.ok(
							box.x <= line && line <= box.x + box.width,
							`${side} edge ${box.x}..${box.x + box.width} holds the line at ${line}`,
						);
					}
					// the timeline's own edge still says it is a height
					const top = p.getByTestId("timeline-resizer");
					assert.equal(
						await top.getAttribute("aria-orientation"),
						"horizontal",
					);
					return `${lines.join("; ")}; row ${w.row}, canvas ${w.player}`;
				},
			},
			{
				id: "drag-both-edges",
				async run(ctx) {
					const p = ctx.page;
					const before = await widths(p);
					// the left panel: its right edge dragged right makes it wider, the canvas gives the room
					let held: string | null = null;
					await dragEdge(p, "left-resizer", { dx: 100 }, async () => {
						held = await dragCursor(p);
					});
					assert.equal(held, "col-resize", "the drag holds col-resize");
					assert.equal(await dragCursor(p), null, "let go: the page's own");
					const w = await widths(p);
					assert.ok(near(w.left, before.left + 100), `left ${w.left}`);
					assert.ok(near(w.right, before.right), `right ${w.right}`);
					assert.ok(
						near(w.player, w.row - w.left - w.right),
						"the canvas takes the rest",
					);
					assert.equal(
						await stored(p, EDGE.left.key),
						String(Math.round(w.left)),
					);
					const l = await settledReading(p, "left");
					assert.ok(near(l.now, w.left, 0.6));
					// the inspector: its left edge dragged left makes it wider
					await dragEdge(p, "right-resizer", { dx: -60 });
					const w2 = await widths(p);
					assert.ok(near(w2.right, w.right + 60), `right ${w2.right}`);
					assert.ok(near(w2.left, w.left), "the left panel did not move");
					assert.ok(near(w2.player, w2.row - w2.left - w2.right));
					assert.equal(
						await stored(p, EDGE.right.key),
						String(Math.round(w2.right)),
					);
					const r = await settledReading(p, "right");
					assert.ok(near(r.now, w2.right, 0.6));
					// and back: dragging the other way makes them narrower
					await dragEdge(p, "left-resizer", { dx: -100 });
					await dragEdge(p, "right-resizer", { dx: 60 });
					const w3 = await widths(p);
					assert.ok(near(w3.left, before.left), `left ${w3.left}`);
					assert.ok(near(w3.right, before.right), `right ${w3.right}`);
					return `left ${before.left} -> ${w.left} -> ${w3.left}, right ${before.right} -> ${w2.right} -> ${w3.right}; col-resize held while dragging`;
				},
			},
			{
				id: "limits",
				async run(ctx) {
					const p = ctx.page;
					const lines: string[] = [];
					// as narrow as it goes
					await dragEdge(p, "left-resizer", { dx: -1500 });
					let w = await widths(p);
					assert.ok(near(w.left, PANES.left.min), `left ${w.left}`);
					let r = await settledReading(p, "left");
					assert.equal(r.now, r.min);
					await dragEdge(p, "right-resizer", { dx: 1500 });
					w = await widths(p);
					assert.ok(near(w.right, PANES.right.min), `right ${w.right}`);
					lines.push(`min ${w.left} / ${w.right}`);
					// as wide as it goes: a share of the row, and the canvas keeps its minimum
					await dragEdge(p, "left-resizer", { dx: 1500 });
					w = await widths(p);
					r = await settledReading(p, "left");
					assert.ok(near(w.left, r.max), `left ${w.left} is its max ${r.max}`);
					assert.ok(near(w.left, w.row * PANES.left.maxShare), "left is half");
					assert.ok(w.player >= PLAYER_MIN - 1, `canvas ${w.player}`);
					lines.push(`left max ${w.left}`);
					await dragEdge(p, "right-resizer", { dx: -1500 });
					w = await widths(p);
					r = await settledReading(p, "right");
					assert.ok(
						near(w.right, r.max),
						`right ${w.right} is its max ${r.max}`,
					);
					assert.ok(
						w.player >= PLAYER_MIN - 1,
						`the canvas keeps its minimum: ${w.player}`,
					);
					lines.push(`right max ${w.right}, canvas ${w.player}`);
					// the room both leave for the canvas is shared: with the left panel at its largest, the
					// inspector gets less than its own share
					assert.ok(w.right <= w.row * PANES.right.maxShare + 1);
					// narrowing one panel gives the other more room
					await dragEdge(p, "left-resizer", { dx: -300 });
					const more = await settledReading(p, "right");
					assert.ok(more.max >= r.max, `${more.max} >= ${r.max}`);
					lines.push(`right max ${r.max} -> ${more.max} once the left narrows`);
					return lines.join("; ");
				},
			},
			{
				id: "double-click-resets",
				async run(ctx) {
					const p = ctx.page;
					await edge(p, "left").dblclick();
					await edge(p, "right").dblclick();
					const w = await widths(p);
					assert.ok(near(w.left, defaults.left), `left ${w.left}`);
					assert.ok(near(w.right, defaults.right), `right ${w.right}`);
					for (const side of ["left", "right"] as const)
						assert.equal(
							await stored(p, EDGE[side].key),
							null,
							`${side}: nothing kept after the reset`,
						);
					return `back to ${w.left} / ${w.right}, nothing kept`;
				},
			},
			{
				id: "kept-after-reload",
				async run(ctx) {
					const p = ctx.page;
					await dragEdge(p, "left-resizer", { dx: 90 });
					await dragEdge(p, "right-resizer", { dx: -40 });
					const w = await widths(p);
					await p.reload();
					await p.getByTestId("editor").waitFor();
					await edge(p, "left").waitFor();
					const after = await widths(p);
					assert.ok(
						near(after.left, w.left),
						`left ${after.left} vs ${w.left}`,
					);
					assert.ok(
						near(after.right, w.right),
						`right ${after.right} vs ${w.right}`,
					);
					const r = await settledReading(p, "left");
					assert.ok(near(r.now, w.left, 0.6));
					return `left ${w.left} and right ${w.right} came back after a reload`;
				},
			},
			{
				id: "keyboard",
				async run(ctx) {
					const p = ctx.page;
					await edge(p, "left").dblclick();
					await edge(p, "right").dblclick();
					// the control: arrow keys step the playhead when nothing owns them (a clip is not selected)
					await p.keyboard.press("Escape");
					await p.evaluate(() =>
						(document.activeElement as HTMLElement)?.blur(),
					);
					const at = () =>
						p.getByTestId("playhead").getAttribute("data-time-us");
					const t0 = await at();
					await p.keyboard.press("ArrowRight");
					await until(async () => (await at()) !== t0, "a frame step");
					await p.keyboard.press("ArrowLeft");
					await until(async () => (await at()) === t0, "the step back");
					// a clip selected: the arrows would nudge it on the canvas
					await seg(p, segmentId).click();
					await until(
						async () =>
							(await p
								.getByTestId("inspector")
								.getAttribute("data-segment-id")) === segmentId,
						"the clip to be selected",
					);
					await settledScreen(p, ctx.daemon, projectId);
					await untilBoxesCurrent(p);
					const hash = (await snapshot(ctx.daemon, projectId)).hash;
					const time = await at();
					const lines: string[] = [];
					for (const side of ["left", "right"] as const) {
						const grip = edge(p, side);
						await grip.focus();
						const w0 = (await widths(p))[side];
						// the key that moves the edge toward the canvas grows the panel for the one beside it
						const grows = side === "left" ? "ArrowRight" : "ArrowLeft";
						const shrinks = side === "left" ? "ArrowLeft" : "ArrowRight";
						await p.keyboard.press(grows);
						let w = (await widths(p))[side];
						assert.ok(near(w, w0 + 24), `${side} ${grows}: ${w0} -> ${w}`);
						await p.keyboard.press(grows);
						w = (await widths(p))[side];
						assert.ok(near(w, w0 + 48), `${side} ${grows} twice: ${w}`);
						await p.keyboard.press(shrinks);
						w = (await widths(p))[side];
						assert.ok(near(w, w0 + 24), `${side} ${shrinks}: ${w}`);
						const r = await settledReading(p, side);
						assert.ok(near(r.now, w, 0.6));
						// up and down are not its keys
						await p.keyboard.press("ArrowUp");
						assert.ok(near((await widths(p))[side], w), "ArrowUp does nothing");
						// held at the end, it stops at the minimum
						for (let i = 0; i < 20; i++) await p.keyboard.press(shrinks);
						const min = (await widths(p))[side];
						assert.ok(near(min, PANES[side].min), `${side} stops at ${min}`);
						lines.push(`${side} ${w0} -> ${w0 + 24} -> ${min} (min)`);
					}
					assert.equal(
						(await snapshot(ctx.daemon, projectId)).hash,
						hash,
						"the clip was not nudged",
					);
					assert.equal(await at(), time, "the playhead did not step");
					assert.equal(
						await p.getByTestId("inspector").getAttribute("data-segment-id"),
						segmentId,
						"the clip is still selected",
					);
					// the timeline's top edge, with its own keys
					const pane = p.locator(".workspace-timeline");
					const h0 = (await pane.boundingBox())?.height ?? 0;
					await p.getByTestId("timeline-resizer").focus();
					await p.keyboard.press("ArrowUp");
					const h1 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h1, h0 + 24), `timeline ${h0} -> ${h1}`);
					await p.keyboard.press("ArrowDown");
					await p.keyboard.press("ArrowDown");
					const h2 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h2, h0 - 24), `timeline ${h2}`);
					await p.getByTestId("timeline-resizer").dblclick();
					await edge(p, "left").dblclick();
					await edge(p, "right").dblclick();
					return `${lines.join("; ")}; no nudge, no frame step; timeline ${h0} -> ${h1} -> ${h2}`;
				},
			},
			{
				id: "fold-and-unfold",
				async run(ctx) {
					const p = ctx.page;
					await dragEdge(p, "left-resizer", { dx: 120 });
					await dragEdge(p, "right-resizer", { dx: -70 });
					const picked = await widths(p);
					const lines: string[] = [];
					for (const side of ["left", "right"] as const) {
						const name = EDGE[side].pane;
						const label = side === "left" ? "왼쪽 패널" : "속성 패널";
						await p.getByRole("button", { name: label, exact: true }).click();
						await until(
							async () => (await widths(p))[side] === 0,
							`${name} to fold away`,
						);
						assert.equal(
							await edge(p, side).count(),
							0,
							"its edge is gone too",
						);
						const folded = await widths(p);
						assert.ok(
							near(
								folded.player,
								folded.row - folded[side === "left" ? "right" : "left"],
							),
							"the canvas takes the room",
						);
						// the 프로젝트 설정 window belongs to the toolbar's canvas size button, not to the panel: it opens
						// over the editor with 속성 folded away (a modal window inside a folded panel is never drawn,
						// and its modal state would leave the page inert)
						if (side === "right") {
							await p.getByTestId("canvas-size").click();
							const window = p.getByTestId("project-settings");
							await until(
								async () => window.isVisible(),
								"the project settings window to show with 속성 folded",
							);
							await p.getByTestId("project-settings-cancel").click();
							await until(
								async () => !(await window.isVisible()),
								"the project settings window to close",
							);
						}
						// the panel on the other side may now take what the folded one had
						const other: Side = side === "left" ? "right" : "left";
						const r = await settledReading(p, other);
						assert.ok(r.max >= PANES[other].min);
						await p.getByRole("button", { name: label, exact: true }).click();
						await edge(p, side).waitFor();
						const back = await widths(p);
						assert.ok(
							near(back[side], picked[side]),
							`${name} came back at ${back[side]}, not ${picked[side]}`,
						);
						lines.push(`${name} ${picked[side]} -> folded -> ${back[side]}`);
					}
					// the timeline too
					const pane = p.locator(".workspace-timeline");
					const h0 = (await pane.boundingBox())?.height ?? 0;
					await dragEdge(p, "timeline-resizer", { dy: -60 });
					const h1 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h1, h0 + 60), `timeline ${h0} -> ${h1}`);
					await p
						.getByRole("button", { name: "타임라인", exact: true })
						.click();
					await until(
						async () => !(await pane.isVisible()),
						"the timeline to fold",
					);
					await p
						.getByRole("button", { name: "타임라인", exact: true })
						.click();
					await until(async () => pane.isVisible(), "the timeline to unfold");
					const h2 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h2, h1), `timeline came back at ${h2}, not ${h1}`);
					lines.push(`timeline ${h1} -> folded -> ${h2}`);
					await edge(p, "left").dblclick();
					await edge(p, "right").dblclick();
					await p.getByTestId("timeline-resizer").dblclick();
					return lines.join("; ");
				},
			},
			{
				id: "window-shrinks",
				async run(ctx) {
					const p = ctx.page;
					// This scenario opens both side panes to their full three-column extent;
					// timeline-workspace exercises resize, folding and manual zoom with AI open.
					const aiToggle = p.getByTestId("ai-dock-toggle");
					await aiToggle.click();
					await p.getByTestId("ai-dock").waitFor({ state: "hidden" });
					await dragEdge(p, "left-resizer", { dx: 400 });
					await dragEdge(p, "right-resizer", { dx: -200 });
					const wide = await widths(p);
					assert.ok(wide.left > 700, `left ${wide.left}`);
					const lines: string[] = [
						`1600: ${Math.round(wide.left)} / ${Math.round(wide.right)}`,
					];
					for (const width of [1200, 1000, 960]) {
						await p.setViewportSize({ width, height: VIEWPORT.height });
						await until(async () => {
							const w = await widths(p);
							return near(w.main, width, 1);
						}, `the work area to be ${width} wide`);
						const w = await widths(p);
						assert.ok(
							w.player >= PLAYER_MIN - 1,
							`${width}: the canvas keeps ${PLAYER_MIN}, has ${w.player}`,
						);
						assert.ok(
							w.left >= PANES.left.min - 1 && w.right >= PANES.right.min - 1,
							`${width}: ${w.left} / ${w.right} stay above their minimums`,
						);
						assert.ok(w.left <= w.row * PANES.left.maxShare + 1);
						assert.ok(w.right <= w.row * PANES.right.maxShare + 1);
						assert.ok(near(w.left + w.player + w.right, w.row, 1.5));
						// what the separators report follows the window, and the value is in range
						for (const side of ["left", "right"] as const) {
							const r = await settledReading(p, side);
							assert.ok(
								r.now >= r.min - 1 && r.now <= r.max + 1,
								`${width} ${side}: ${r.min} <= ${r.now} <= ${r.max}`,
							);
						}
						lines.push(
							`${width}: ${Math.round(w.left)} / ${Math.round(w.player)} / ${Math.round(w.right)}`,
						);
					}
					// the picked widths are kept as they were picked, not as the narrow window squeezed them
					assert.equal(
						await stored(p, EDGE.left.key),
						String(Math.round(wide.left)),
					);
					await p.setViewportSize(VIEWPORT);
					await until(
						async () => near((await widths(p)).main, VIEWPORT.width, 1),
						"the window to widen",
					);
					const again = await widths(p);
					assert.ok(
						near(again.left, wide.left) && near(again.right, wide.right),
						`wide again: ${again.left} / ${again.right} vs ${wide.left} / ${wide.right}`,
					);
					// the defaults at the smallest desktop window: the islands' margins and gaps (#1728) leave the columns 932, so
					// the inspector keeps its default for this window (narrower than in a wide one, #1729), the canvas its
					// minimum, and the left panel gives way inside its range
					await edge(p, "left").dblclick();
					await edge(p, "right").dblclick();
					// both defaults follow the row, so the AI 작업실 open beside it (the setup) makes them narrower (#2498)
					const alone = await defaultsNow(p);
					for (const side of ["left", "right"] as const)
						assert.ok(
							defaults[side] < alone[side],
							`${side} at ${VIEWPORT.width}: ${defaults[side]} beside the AI 작업실, ${alone[side]} without it`,
						);
					await p.setViewportSize({ width: 960, height: VIEWPORT.height });
					await until(
						async () => near((await widths(p)).main, 960, 1),
						"960 wide",
					);
					const small = await widths(p);
					const at960 = await defaultsNow(p);
					assert.ok(
						at960.right < alone.right,
						`the inspector's default follows the window: ${at960.right} at 960, ${alone.right} at ${VIEWPORT.width}`,
					);
					assert.ok(
						near(small.right, at960.right),
						`960: right ${small.right}, want ${at960.right}`,
					);
					const leftAt960 = Math.min(
						at960.left,
						small.row - at960.right - PLAYER_MIN,
					);
					assert.ok(
						near(small.left, leftAt960),
						`960: left ${small.left}, want ${leftAt960}`,
					);
					assert.ok(
						small.left >= PANES.left.min - 1,
						`960: left ${small.left}`,
					);
					assert.ok(small.player >= PLAYER_MIN - 1);
					await p.setViewportSize(VIEWPORT);
					await aiToggle.click();
					await p.getByTestId("ai-dock").waitFor();
					lines.push(
						`960 with the defaults: ${small.left} / ${small.player} / ${small.right}`,
					);
					return lines.join("; ");
				},
			},
			{
				id: "timeline-edge-still-works",
				async run(ctx) {
					const p = ctx.page;
					const pane = p.locator(".workspace-timeline");
					const grip = p.getByTestId("timeline-resizer");
					const h0 = (await pane.boundingBox())?.height ?? 0;
					let held: string | null = null;
					await dragEdge(p, "timeline-resizer", { dy: -80 }, async () => {
						held = await dragCursor(p);
					});
					assert.equal(held, "row-resize");
					const h1 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h1, h0 + 80, 2), `${h0} -> ${h1}`);
					assert.equal(
						await stored(p, PANES.timeline.storageKey),
						String(Math.round(h1)),
					);
					const r = await reading(p, "timeline-resizer");
					assert.ok(r.min === PANES.timeline.min && r.now > 0 && r.max > r.now);
					// as tall as it goes: the share of the window
					await dragEdge(p, "timeline-resizer", { dy: -2000 });
					const top = (await pane.boundingBox())?.height ?? 0;
					assert.ok(
						near(top, VIEWPORT.height * PANES.timeline.maxShare, 2),
						`tallest ${top}`,
					);
					await grip.dblclick();
					const h2 = (await pane.boundingBox())?.height ?? 0;
					assert.ok(near(h2, h0, 1), `back to ${h2}`);
					const box = await grip.boundingBox();
					assert.ok(box);
					const cursor = await grip.evaluate(
						(el) => getComputedStyle(el).cursor,
					);
					assert.equal(cursor, "row-resize");
					return `timeline ${h0} -> ${h1} -> ${top} (max) -> ${h2}; row-resize held`;
				},
			},

			{
				id: "saved-timeline-height",
				async run(ctx) {
					// #79 (c9fe7b7fa), #1977: the saved preference outlives the window that set it.
					const page = ctx.page;
					const panel = page.locator(".workspace-timeline");
					const grip = page.getByTestId("timeline-resizer");
					await dragEdge(page, "timeline-resizer", { dy: -2000 });
					const saved = Number(await stored(page, PANES.timeline.storageKey));
					assert.ok(near(saved, VIEWPORT.height * PANES.timeline.maxShare, 1));
					try {
						for (const height of [
							600,
							700,
							VIEWPORT.height,
							760,
							VIEWPORT.height,
						]) {
							await page.setViewportSize({ ...VIEWPORT, height });
							const box = await panel.boundingBox();
							const expected = Math.min(
								saved,
								height * PANES.timeline.maxShare,
							);
							assert.ok(
								box && near(box.height, expected, 1),
								`window ${height}px, saved ${saved}px, timeline ${box?.height}px; expected ${expected}px`,
							);
							assert.equal(
								await stored(page, PANES.timeline.storageKey),
								String(saved),
							);
						}
					} finally {
						await page.setViewportSize(VIEWPORT);
						await grip.dblclick();
					}
					return "the timeline fits each smaller viewport and recovers its saved height when the window grows";
				},
			},
		],
	});
}
