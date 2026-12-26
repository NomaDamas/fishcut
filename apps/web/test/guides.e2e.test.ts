// proof: heavy browser
// 안내선, 격자 and 눈금자 (#2595) on a real screen with a real daemon: what the pointer and the keyboard do to the lines
// and what reaches the document, in one history entry each. The pure rules are in preview-view.test.ts and core's
// commands/guides.test.ts; the 보기 menu's 격자 is in preview-view.e2e.test.ts. Skips (with a warning) when Chromium is
// missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import type { VideoDocument } from "@fishcut/core/document";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { settledScreen } from "./edit-helpers.ts";
import {
	box,
	expectSameBox,
	hit,
	openEditor,
	stillBox,
	stopHost,
	takesNothing,
} from "./preview-editor.ts";

setDefaultTimeout(180_000);
afterAll(stopHost);

const W = 540;
const H = 960;
const RULER = { "fishcut.guide-view": JSON.stringify({ ruler: true }) };

type Lines = Pick<VideoDocument, "guides" | "grid">;

/** The editor with these lines, and what a test does with them. */
async function open(
	name: string,
	lines: Lines = {},
	saved: { [key: string]: string } = {},
) {
	const e = await openEditor(name, { width: W, height: H }, saved, lines);
	const { page } = e;
	const picture = () => box(e.canvas);
	/** A place on the screen from canvas pixels. */
	const at = async (x: number, y: number) => {
		const p = await picture();
		return { x: p.x + (x * p.width) / W, y: p.y + (y * p.height) / H };
	};
	type Place = { x: number; y: number };
	const drag = async (from: Place, to: Place, key?: "Meta" | "Alt") => {
		await page.mouse.move(from.x, from.y);
		if (key) await page.keyboard.down(key);
		await page.mouse.down();
		await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {
			steps: 3,
		});
		await page.mouse.move(to.x, to.y, { steps: 3 });
		await page.mouse.up();
		if (key) await page.keyboard.up(key);
	};
	/** Runs one edit and waits for it: exactly `entries` history entries. */
	const edits = async (run: () => Promise<unknown>, entries = 1) => {
		const was = await e.revision();
		await run();
		await until(
			async () => (await e.revision()) >= was + entries,
			"the edit is in the document",
		);
		await settledScreen(page, e.daemon, e.id);
		expect(await e.revision()).toBe(was + entries);
	};
	const guides = async () => (await e.doc()).guides ?? [];
	const line = (id: string) => page.locator(`[data-guide="${id}"]`);
	return { ...e, picture, at, drag, edits, guides, line };
}

const near = (a: number, b: number, by: number) =>
	expect(Math.abs(a - b), `${a} near ${b}`).toBeLessThanOrEqual(by);

// covers(ui): guide-lines
describe("눈금자 and 안내선", () => {
	browserTest(
		"⇧R brings the 눈금자: its marks stand on the picture's pixels, the canvas is the same one, and a 플랫폼 화면 stays on the video",
		async () => {
			const e = await open("ruler");
			const { page } = e;
			try {
				const before = await e.revision();
				await e.canvas.evaluate((el) => {
					(el as HTMLElement).dataset.sameElement = "1";
				});
				expect(await page.getByTestId("ruler-x").count()).toBe(0);
				await page.keyboard.press("Shift+R");
				const top = page.getByTestId("ruler-x");
				const left = page.getByTestId("ruler-y");
				await top.waitFor();
				await until(
					async () => (await e.picture()).y >= (await box(top)).y + 20 + 12,
					"the picture is clear of the ruler",
				);
				const p = await e.picture();
				const marks = async (along: "x" | "y") => {
					const numbered = page.locator(
						`[data-testid="ruler-${along}"] > i[data-numbered]`,
					);
					const all: { px: number; at: number }[] = [];
					for (let i = 0; i < (await numbered.count()); i++) {
						const b = await box(numbered.nth(i));
						all.push({
							px: Number(await numbered.nth(i).textContent()),
							at: along === "x" ? b.x : b.y,
						});
					}
					return all;
				};
				for (const [along, start, length, side] of [
					["x", p.x, p.width, W],
					["y", p.y, p.height, H],
				] as const) {
					const all = await marks(along);
					expect(all.length).toBeGreaterThan(2);
					for (const m of all) near(m.at, start + (m.px * length) / side, 1);
				}
				expect(await e.canvas.getAttribute("data-same-element")).toBe("1");
				await e.browser.shot("guides-ruler.png");

				// the 9:16 screen of a 플랫폼 화면 and the video share their middle, with the strips on two sides only
				await page.keyboard.press("Meta+Semicolon");
				await page.getByTestId("preview-screen").waitFor();
				await until(async () => {
					const s = await box(page.getByTestId("preview-screen"));
					const c = await e.picture();
					return Math.abs(s.x - c.x) <= 1 && Math.abs(s.y - c.y) <= 1;
				}, "the screen is on the video");
				expectSameBox(
					await box(page.getByTestId("preview-screen")),
					await e.picture(),
				);
				expect((await box(left)).width).toBe(20);

				// not from a field, and not an edit
				await page.keyboard.press("Shift+R");
				await top.waitFor({ state: "detached" });
				const prompt = page
					.getByTestId("ai-dock")
					.getByRole("textbox", { name: "프롬프트" });
				await prompt.focus();
				await page.keyboard.press("Shift+R");
				expect(await top.count()).toBe(0);
				expect(await e.revision()).toBe(before);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);

	browserTest(
		"a line comes out of a 눈금자, moves by the pointer and the arrows, is copied with Option, and goes away outside the picture; each is one history entry",
		async () => {
			const e = await open("lines", {}, RULER);
			const { page } = e;
			try {
				const top = await box(page.getByTestId("ruler-x"));
				const left = await box(page.getByTestId("ruler-y"));
				// a level line out of the top one; Cmd keeps it off the picture's own middle and the 조각
				await e.edits(async () =>
					e.drag(
						{ x: top.x + 200, y: top.y + 8 },
						await e.at(300, 200),
						"Meta",
					),
				);
				const [level] = await e.guides();
				expect(level?.axis).toBe("y");
				near(level?.at ?? 0, 200, 2);
				// an upright one out of the left one
				await e.edits(async () =>
					e.drag(
						{ x: left.x + 8, y: left.y + 300 },
						await e.at(100, 500),
						"Meta",
					),
				);
				const upright = (await e.guides())[1];
				expect(upright?.axis).toBe("x");
				near(upright?.at ?? 0, 100, 2);
				if (!level || !upright) throw new Error("no lines");
				await e.browser.shot("guides-two-lines.png");

				// a press alone on a ruler, a drag back to it, and Escape in the middle leave nothing
				const still = await e.revision();
				await page.mouse.click(top.x + 200, top.y + 8);
				await e.drag(
					{ x: top.x + 200, y: top.y + 8 },
					{ x: top.x + 260, y: top.y + 6 },
				);
				await page.mouse.move(top.x + 200, top.y + 8);
				await page.mouse.down();
				const middle = await e.at(300, 600);
				await page.mouse.move(middle.x, middle.y, { steps: 4 });
				expect(await page.getByTestId("guide").count()).toBe(3);
				await page.keyboard.press("Escape");
				await page.mouse.up();
				expect(await page.getByTestId("guide").count()).toBe(2);
				expect(await e.revision()).toBe(still);

				// the pointer moves it, and lands it on the picture's middle when it comes near
				await e.edits(async () =>
					e.drag(await e.at(400, level.at), await e.at(400, H / 2 + 5)),
				);
				expect((await e.guides())[0]?.at).toBe(H / 2);
				// a press picks it (its value shows); the arrows along it move it, a run of presses is one entry
				const where = await e.at(400, H / 2);
				await page.mouse.click(where.x, where.y);
				const line = e.line(level.id);
				expect(await line.getAttribute("data-picked")).toBe("");
				expect(await line.getAttribute("aria-valuetext")).toBe(`${H / 2}px`);
				const stands = (at: number, what: string) =>
					until(async () => (await e.guides())[0]?.at === at, what);
				await page.keyboard.press("ArrowDown");
				await page.keyboard.press("Shift+ArrowDown");
				await page.keyboard.press("ArrowUp");
				await stands(H / 2 + 10, "+1 +10 -1");
				await page.keyboard.press("ControlOrMeta+z");
				await stands(H / 2, "one undo takes the run back");
				await page.keyboard.press("ControlOrMeta+Shift+z");
				await stands(H / 2 + 10, "redone");

				// Option leaves the line and drags a copy
				await e.edits(async () =>
					e.drag(await e.at(upright.at, 700), await e.at(150, 700), "Alt"),
				);
				const three = await e.guides();
				expect(three).toHaveLength(3);
				expect(three.find((g) => g.id === upright.id)?.at).toBe(upright.at);

				// outside the picture it says so, and letting go takes it away; undo brings it back
				const from = await e.at(400, H / 2 + 10);
				await page.mouse.move(from.x, from.y);
				await page.mouse.down();
				await page.mouse.move(from.x, top.y + 6, { steps: 4 });
				expect(await line.getAttribute("data-out")).toBe("");
				expect(await line.textContent()).toBe("놓으면 지워집니다");
				await e.edits(() => page.mouse.up());
				expect((await e.guides()).map((g) => g.id)).not.toContain(level.id);
				await page.keyboard.press("ControlOrMeta+z");
				await line.waitFor();

				// locked: a press goes through to the picture, and the ruler gives no line but the reason
				await e.pick("view-guides-lock");
				const on = await e.at(400, H / 2 + 10);
				expect(await hit(page, on.x, on.y)).toBe("canvas-overlay");
				const locked = await e.revision();
				await e.drag({ x: top.x + 200, y: top.y + 8 }, await e.at(300, 300));
				await page.getByText("안내선이 잠겨 있습니다.").waitFor();
				expect(await e.revision()).toBe(locked);
				await e.pick("view-guides-lock");
				await e.pick("view-guides");
				expect(await page.getByTestId("guide").count()).toBe(0);
				expect(await e.guides()).toHaveLength(3);
				await e.pick("view-guides");

				// full screen shows them as pictures
				await page.getByTestId("preview-fullscreen").click();
				await page.getByTestId("preview-guides").waitFor();
				expect(
					await page.locator('[data-testid="preview-guides"] > i').count(),
				).toBe(3);
				expect(await page.getByTestId("ruler-x").count()).toBe(0);
				expect(await page.getByTestId("guide").count()).toBe(0);
				expect(await takesNothing(page)).toEqual([]);
				await page.getByTestId("fullscreen-exit").click();
				await page.getByTestId("ruler-x").waitFor();
				await e.edits(() => e.pick("view-guides-clear"));
				expect(await e.guides()).toEqual([]);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);

	browserTest(
		"with a 조각 picked and the keyboard on a line, the keys are the line's: Delete takes only the line away and the arrows neither step the frame nor move the 조각",
		async () => {
			const e = await open("keys-on-line", {
				guides: [
					{ id: "a", axis: "x", at: 100, name: "왼쪽 끝" },
					{ id: "b", axis: "y", at: 300 },
				],
			});
			const { page } = e;
			try {
				const spot = await e.at(400, 700);
				await page.mouse.click(spot.x, spot.y);
				const overlay = page.getByTestId("canvas-overlay");
				expect(await overlay.getAttribute("data-selected")).toBe("seg-clip-0");
				const segments = async () =>
					JSON.stringify((await e.doc()).tracks.map((t) => t.segments));
				const was = await segments();
				const frame = await e.canvas.getAttribute("data-frame");
				const line = e.line("a");
				expect(await line.getAttribute("aria-label")).toBe(
					"세로 안내선 왼쪽 끝",
				);
				await line.focus();
				// the 조각 stays picked: walking the page with Tab does not change what is chosen
				expect(await overlay.getAttribute("data-selected")).toBe("seg-clip-0");
				await e.edits(() => page.keyboard.press("ArrowRight"));
				expect((await e.guides())[0]?.at).toBe(101);
				const still = await e.revision();
				await page.keyboard.press("ArrowDown");
				await e.line("b").focus();
				await page.keyboard.press("ArrowRight");
				expect(await e.revision()).toBe(still);
				await line.focus();
				await e.edits(() => page.keyboard.press("Delete"));
				expect((await e.guides()).map((g) => g.id)).toEqual(["b"]);
				expect(await segments()).toBe(was);
				expect(await e.canvas.getAttribute("data-frame")).toBe(frame);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);

	browserTest(
		"a dragged 조각 stands on a line its edge or its middle comes near, not with Cmd held and not with 붙기 off",
		async () => {
			const e = await open("snap", {
				guides: [
					{ id: "a", axis: "x", at: 60 },
					{ id: "b", axis: "y", at: 100 },
				],
			});
			const { page } = e;
			try {
				// a smaller clip in the middle, so its edges can come near the lines
				const id = "seg-clip-0";
				await e.edits(() =>
					e.daemon.socketJson(`/api/projects/${e.id}/apply`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							commands: [
								{
									type: "segment.set_transform",
									params: {
										segment_id: id,
										props: { scale_x: 0.5, scale_y: 0.5 },
									},
								},
							],
							label: "작게",
						}),
					}),
				);
				const bounds = async () => {
					const p = await e.picture();
					const b = await box(page.locator(`#preview-object-${id}`));
					return {
						left: ((b.x - p.x) * W) / p.width,
						top: ((b.y - p.y) * H) / p.height,
						w: (b.width * W) / p.width,
						h: (b.height * H) / p.height,
					};
				};
				const start = await bounds();
				near(start.left + start.w / 2, W / 2, 1);
				const middle = { x: W / 2, y: H / 2 };
				/** Drags the clip so its left and top would stand `off` px past the two lines. */
				const toLines = async (off: number, key?: "Meta") => {
					const now = await bounds();
					const from = {
						x: now.left + now.w / 2,
						y: now.top + now.h / 2,
					};
					await e.drag(
						await e.at(from.x, from.y),
						await e.at(
							from.x + 60 + off - now.left,
							from.y + 100 + off - now.top,
						),
						key,
					);
				};
				await e.edits(() => toLines(6));
				const on = await bounds();
				near(on.left, 60, 1);
				near(on.top, 100, 1);
				const exact = ((await e.doc()).tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === id)?.props ?? {}) as { x?: number };
				near(((exact.x ?? 0) + 1) * (W / 2) - start.w / 2, 60, 0.6);

				// Cmd: where the pointer leaves it
				await e.edits(() => toLines(6, "Meta"));
				near((await bounds()).left, 66, 1.5);
				// back near the middle: both middles meet, and the lines show while the drag is on
				const now = await bounds();
				const grip = await e.at(now.left + now.w / 2, now.top + now.h / 2);
				const goal = await e.at(middle.x + 5, middle.y - 5);
				await page.mouse.move(grip.x, grip.y);
				await page.mouse.down();
				await page.mouse.move(goal.x, goal.y, { steps: 6 });
				await page.getByTestId("snap-x").waitFor();
				await page.getByTestId("snap-y").waitFor();
				await e.browser.shot("guides-snap.png");
				await e.edits(() => page.mouse.up());
				expect(await page.getByTestId("snap-x").count()).toBe(0);
				const back = await bounds();
				near(back.left + back.w / 2, middle.x, 1);
				near(back.top + back.h / 2, middle.y, 1);

				await e.pick("view-snap");
				await e.edits(() => toLines(6));
				near((await bounds()).left, 66, 1.5);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);
});

// covers(ui): guide-lines, preview-grid
describe("안내선 and 격자 by numbers", () => {
	browserTest(
		"the 속성 panel names a line and sets the 격자's numbers, a double click goes to a line's place, and the 여백 손잡이 change the same numbers",
		async () => {
			const e = await open("fields", {
				guides: [{ id: "a", axis: "x", at: 100 }],
			});
			const { page } = e;
			try {
				const fields = page.getByTestId("guide-fields");
				await fields.waitFor();
				// a double click on the line: the panel opens on its place, all of it chosen
				const spot = await e.at(100, 500);
				await page.mouse.dblclick(spot.x, spot.y);
				const place = page.getByTestId("field-guide-a");
				await until(
					() => place.evaluate((el) => el === document.activeElement),
					"on the line's place",
				);
				await e.edits(async () => {
					await page.keyboard.type("120");
					await page.keyboard.press("Enter");
				});
				expect((await e.guides())[0]?.at).toBe(120);
				await e.edits(async () => {
					await page.getByTestId("guide-name-a").fill("  앱 단추 왼쪽 ");
					await page.keyboard.press("Enter");
				});
				expect((await e.guides())[0]?.name).toBe("앱 단추 왼쪽");
				// past the edge: the edge
				await e.edits(async () => {
					await place.fill("9999");
					await page.keyboard.press("Enter");
				});
				expect((await e.guides())[0]?.at).toBe(W);

				// 직접: columns and rows inside a margin, drawn as cells
				await e.edits(() =>
					page.getByTestId("grid-own").evaluate((el) => {
						el.closest("details")?.setAttribute("open", "");
						(el as HTMLElement).click();
					}),
				);
				const grid = async () => {
					const g = (await e.doc()).grid;
					if (g?.kind !== "cells") throw new Error("no cells grid");
					return g;
				};
				const own = await grid();
				expect([own.columns, own.rows]).toEqual([4, 6]);
				const cells = page.locator('[data-testid="preview-grid"] > b');
				expect(await cells.count()).toBe(24);
				const p = await e.picture();
				const first = await box(cells.first());
				near(first.x - p.x, (own.margin.left * p.width) / W, 1);
				near(first.y - p.y, (own.margin.top * p.height) / H, 1);
				await e.browser.shot("guides-own-grid.png");
				await e.edits(async () => {
					await page.getByTestId("field-grid-columns").fill("3");
					await page.keyboard.press("Enter");
				});
				expect(await cells.count()).toBe(18);

				// a value with no room is refused in words, and nothing changes
				const still = await e.revision();
				await page.getByTestId("field-grid-gap").fill("500");
				await page.keyboard.press("Enter");
				await page.getByText("들어갈 자리가 없습니다").waitFor();
				expect(await e.revision()).toBe(still);

				// the handle on the picture, which the message above has just moved
				const handle = await stillBox(page.getByTestId("grid-margin-top"));
				await e.edits(async () =>
					e.drag(
						{ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 },
						{
							x: handle.x + handle.width / 2,
							y: (await e.at(0, 200)).y,
						},
					),
				);
				near((await grid()).margin.top, 200, 2);
				expect(await page.getByTestId("field-grid-top").inputValue()).toBe(
					String((await grid()).margin.top),
				);
				// they go when a 조각 is picked, so they never lie on its own handles
				const clip = await e.at(270, 20);
				await page.mouse.click(clip.x, clip.y);
				expect(await page.getByTestId("grid-margin-top").count()).toBe(0);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);
});
