// 같이 보기 in a real browser (#2543, #2991): 「같이 재생」 puts the chosen reference beside the preview, 「나란히」 puts more
// of them there, and one run moves all. What is measured is each reference's own `<video>` against the playhead, and the
// picture it shows (each second of the fixtures is one colour). Unit tests of the rules: reference-view.test.ts,
// playback-companion.test.ts, and of the sizes arrangement.test.ts.
import { afterAll, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Locator, Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

type Color = "red" | "lime" | "blue" | "yellow" | "white";

/** The references of the tests by their file's name, one colour a second: all longer than the fixture project's 2 s. */
const REFERENCES = {
	"tall.webm": {
		size: "180x320",
		colors: ["red", "lime", "blue", "yellow", "white"],
	},
	"wide.webm": {
		size: "320x180",
		colors: ["red", "lime", "blue", "yellow", "white"],
	},
	"short.webm": { size: "180x320", colors: ["blue", "white", "red"] },
	"long.webm": {
		size: "180x320",
		colors: ["yellow", "red", "lime", "blue", "white", "red", "lime"],
	},
} satisfies Record<string, { size: string; colors: Color[] }>;
type ReferenceName = keyof typeof REFERENCES;

async function writeReference(
	path: string,
	{ size, colors }: { size: string; colors: Color[] },
): Promise<void> {
	const parts = colors.flatMap((c) => [
		"-f",
		"lavfi",
		"-i",
		`color=c=${c}:s=${size}:r=30:d=1`,
	]);
	const n = colors.length;
	const run = Bun.spawn(
		[
			FFMPEG,
			"-y",
			"-v",
			"error",
			...parts,
			"-f",
			"lavfi",
			"-i",
			`sine=frequency=440:duration=${n}`,
			"-filter_complex",
			`${colors.map((_, i) => `[${i}:v]`).join("")}concat=n=${n}:v=1[v]`,
			"-map",
			"[v]",
			"-map",
			`${n}:a`,
			"-c:v",
			"libvpx",
			"-g",
			"15",
			"-c:a",
			"libopus",
			path,
		],
		{ stderr: "pipe" },
	);
	if ((await run.exited) !== 0)
		throw new Error(await new Response(run.stderr).text());
}

interface Seen {
	/** The playhead, µs. */
	playhead: number;
	/** The reference's own time, µs, and the time 같이 보기 says it is at. */
	video: number;
	said: number;
	paused: boolean;
	muted: boolean;
	playing: boolean;
	/** The colour in the middle of the reference's picture. */
	color: string;
}

/** What the editor shows of the reference with this name, or of the only one. */
const seen = (page: Page, name?: ReferenceName): Promise<Seen> =>
	page.evaluate((label) => {
		const el = <T extends Element>(id: string) => {
			const pane = label ? `section[aria-label="${label}"] ` : "";
			const found = document.querySelector<T>(
				`${id.startsWith("beside-") ? pane : ""}[data-testid="${id}"]`,
			);
			if (!found) throw new Error(`no ${id}`);
			return found;
		};
		const video = el<HTMLVideoElement>("beside-video");
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 1;
		const ctx = canvas.getContext("2d");
		ctx?.drawImage(video, 0, 0, 1, 1);
		const [r = 0, g = 0, b = 0] = ctx?.getImageData(0, 0, 1, 1).data ?? [];
		const on = [r, g, b].map((v) => (v > 128 ? 1 : 0)).join("");
		const names: Record<string, string> = {
			"100": "red",
			"010": "lime",
			"001": "blue",
			"110": "yellow",
			"111": "white",
		};
		return {
			playhead: Number(el<HTMLElement>("timecode").dataset.timeUs),
			video: Math.round(video.currentTime * 1e6),
			said: Number(el<HTMLElement>("beside-bar").dataset.timeUs),
			paused: video.paused || video.ended,
			muted: video.muted,
			playing: el<HTMLElement>("play-toggle").dataset.playing === "1",
			color: names[on] ?? on,
		};
	}, name && `레퍼런스 ${name}`);

interface Editor {
	page: Page;
	errors: string[];
	id(name: string): Locator;
	shot(name: string): Promise<unknown>;
	/** Commands, as the CLI sends them. */
	apply(...commands: { type: string; params: unknown }[]): Promise<unknown>;
	revision(): Promise<number>;
	/** The reference (the only one when unnamed) shows this second's colour. */
	settled(color: Color, name?: ReferenceName): Promise<unknown>;
	/** Puts a reference in through the panel, as a person does; its id. */
	addReference(name?: ReferenceName): Promise<string>;
	/** What stands beside the preview of this reference. */
	pane(name: ReferenceName): Locator;
	/** The 「나란히」 or 「빼기」 of a row, and the row's name. */
	place(name: ReferenceName): Locator;
	row(name: ReferenceName): Locator;
	/** The names beside the preview, in order. */
	beside(): Promise<string[]>;
}

/** The web app and the references are made once for all the tests of this file. */
let made: Promise<{ web: string; references: string }> | undefined;
const shared = mkdtempSync(join(tmpdir(), "fishcut-reference-view-made-"));
afterAll(() => rmSync(shared, { recursive: true, force: true }));
const makeOnce = () => {
	made ??= (async () => {
		const [web] = await Promise.all([
			buildWeb(join(shared, "dist")),
			...Object.entries(REFERENCES).map(([name, what]) =>
				writeReference(join(shared, name), what),
			),
		]);
		return { web, references: shared };
	})();
	return made;
};

/** The fixture project open in a real editor on a daemon of its own. */
async function inEditor(run: (editor: Editor) => Promise<void>): Promise<void> {
	const tmp = mkdtempSync(join(tmpdir(), "fishcut-reference-view-"));
	const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
	mkdirSync(out, { recursive: true });
	try {
		const dir = join(tmp, "fixture");
		writeFixtureProject(dir);
		const { web, references } = await makeOnce();
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const post = (path: string, body: unknown) =>
				daemon.json(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			const { project } = (await post("/api/projects/open", {
				path: dir,
			})) as { project: { id: string } };
			// an ordinary browser's rule: sound only after the person touched the page
			const browser = await openBrowser({
				outDir: out,
				args: ["--autoplay-policy=document-user-activation-required"],
			});
			try {
				const { page } = browser;
				const id = (name: string) => page.getByTestId(name);
				const list = page.getByRole("list", { name: "레퍼런스 목록" });
				const row = (name: ReferenceName) =>
					list.getByRole("button", { name }).first();
				await page.setViewportSize({ width: 1440, height: 900 });
				await page.goto(await daemon.launchUrl());
				await id("projects-page").waitFor();
				await page.goto(`${new URL(page.url()).origin}/#/p/${project.id}`);
				await id("preview-canvas").waitFor();
				await run({
					page,
					errors: browser.errors,
					id,
					shot: (name) => page.screenshot({ path: join(out, `${name}.png`) }),
					apply: (...commands) =>
						post(`/api/projects/${project.id}/apply`, {
							commands,
							actor: "human",
							label: "시험",
						}),
					revision: async () =>
						(
							(await daemon.json(`/api/projects/${project.id}`)) as {
								project: { revision: number };
							}
						).project.revision,
					settled: (color, name) =>
						until(
							async () => (await seen(page, name)).color === color,
							`${name ?? "the reference"} to show ${color}`,
						),
					addReference: async (name = "tall.webm") => {
						await id("rail-reference").click();
						await id("reference-file").setInputFiles(join(references, name));
						await row(name).waitFor();
						const hook = await row(name).getAttribute("data-testid");
						return hook?.replace("reference-", "") ?? "";
					},
					pane: (name) =>
						page.getByRole("region", { name: `레퍼런스 ${name}` }),
					place: (name) =>
						list.getByRole("button", {
							name: new RegExp(`^${name} (나란히 놓기|빼기)$`),
						}),
					row,
					beside: () =>
						id("beside-reference").evaluateAll((panes) =>
							panes.map((p) =>
								(p.getAttribute("aria-label") ?? "").replace("레퍼런스 ", ""),
							),
						),
				});
			} finally {
				await browser.close();
			}
		} finally {
			await daemon.stop();
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

browserTest(
	"같이 재생 runs the reference beside the preview with the timeline, past its end, and leaves the document alone",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, revision, settled, addReference } =
				editor;
			await addReference();
			// over the card, whose picture would push it out of the panel's sight under a long list
			const play = await id("reference-play-together").boundingBox();
			const card = await id("reference-card").boundingBox();
			expect((play?.y ?? 0) + (play?.height ?? 0)).toBeLessThanOrEqual(
				card?.y ?? 0,
			);
			const alone = await id("preview-area").boundingBox();
			const before = await revision();

			// one press: beside the preview, and both run
			await id("reference-play-together").click();
			await until(
				async () =>
					(await id("beside-video").count()) === 1 &&
					(await seen(page)).playing,
				"both to play",
			);
			// The whole run, past the 2 s timeline to the reference's own end, where both stop. A `<video>` starts late (about
			// 80 ms, 170 ms on a busy machine) and then catches up 6% at a time; past 300 ms it is sent to its place
			// (reference-view.ts JUMP_US). A very busy machine takes a second for that, so what holds on any is where it is in
			// the end.
			const drifts: number[] = [];
			let past = 0;
			for (;;) {
				const at = await seen(page);
				if (!at.playing) break;
				drifts.push(at.video - at.said);
				if (at.playhead === 2_000_000 && !at.paused) past++;
				if (drifts.length === 8) await shot("playing");
				await page.waitForTimeout(100);
			}
			expect(past, "samples past the timeline's end").toBeGreaterThan(3);
			const late = drifts.slice(-12, -2).map(Math.abs);
			const middle =
				late.toSorted((a, b) => a - b)[Math.floor(late.length / 2)] ?? Infinity;
			expect(middle, `drifts in order ${drifts}`).toBeLessThan(300_000);
			const last = await seen(page);
			expect(last).toMatchObject({ playhead: 2_000_000, paused: true });
			expect(last.color).toBe("white");

			// the timeline takes the reference along; the reference's bar moves the reference alone
			await id("to-start").click();
			await settled("red");
			await id("beside-seek").focus();
			await id("beside-seek").fill("105");
			await settled("yellow");
			const moved = await seen(page);
			expect(moved.playhead).toBe(0);
			expect(await id("beside-offset").textContent()).toBe("3.5초 앞");
			await page.getByLabel("한 프레임 앞으로").click();
			await until(
				async () => (await seen(page)).said > moved.said,
				"the reference to follow the playhead's step",
			);
			await id("beside-align").click();
			await settled("red");
			expect(await id("beside-align").count()).toBe(0);

			// Space is the same run
			await page.keyboard.press("Escape");
			await id("preview-area").focus();
			await page.keyboard.press("Space");
			await until(async () => !(await seen(page)).paused, "Space to play");
			await page.keyboard.press("Space");
			await until(async () => (await seen(page)).paused, "Space to stop");

			// one of the two is heard, and a reference with its sound on does play
			expect((await seen(page)).muted).toBe(true);
			await id("beside-sound").click();
			expect((await seen(page)).muted).toBe(false);
			await id("play-toggle").click();
			await until(async () => {
				const at = await seen(page);
				return at.playing && !at.paused && !at.muted;
			}, "the reference to play with its sound");
			await id("play-toggle").click();
			expect(await id("beside-problem").count()).toBe(0);

			// another tool's panel leaves it where it is
			await id("rail-media").click();
			expect(await id("beside-video").isVisible()).toBe(true);
			await shot("another-tab");

			// the column's width is this time's: closing gives the preview its own back
			const wide = await id("beside-reference").boundingBox();
			expect(wide?.width ?? 0).toBeGreaterThan(150);
			await id("beside-close").click();
			await id("beside-reference").waitFor({ state: "detached" });
			const back = await id("preview-area").boundingBox();
			expect(back?.width).toBeCloseTo(alone?.width ?? -1, 0);
			expect(
				await page.evaluate(() =>
					localStorage.getItem("fishcut.tall-preview-width"),
				),
			).toBeNull();
			expect(await revision(), "nothing of it is an edit").toBe(before);

			// a reference that leaves the document leaves the preview
			await id("rail-reference").click();
			await id("reference-play-together").click();
			await id("beside-reference").waitFor();
			await page.keyboard.press("ControlOrMeta+z");
			await id("beside-reference").waitFor({ state: "detached" });
			// closed, not only out of sight: a redo brings the reference back to the panel alone
			await page.keyboard.press("ControlOrMeta+Shift+z");
			await id("reference-play-together").waitFor();
			expect(await id("beside-reference").count()).toBe(0);
			expect(errors).toEqual([]);
		}),
	90_000,
);

/** The picture of the video and of each reference against its own part of the preview, and what does not fit. */
const layout = (page: Page) =>
	page.evaluate(async () => {
		// the panels follow the window's size within a frame or two
		for (let i = 0; i < 3; i++)
			await new Promise((done) => requestAnimationFrame(done));
		const el = (id: string) => {
			const found = document.querySelector<HTMLElement>(
				`[data-testid="${id}"]`,
			);
			if (!found) throw new Error(`no ${id}`);
			return found;
		};
		const boxOf = (e: Element) => {
			const { left, right, top, bottom, width, height } =
				e.getBoundingClientRect();
			return { left, right, top, bottom, width, height };
		};
		const part = (pane: Element, id: string) => {
			const found = pane.querySelector(`[data-testid="${id}"]`);
			if (!found) throw new Error(`no ${id}`);
			return boxOf(found);
		};
		const panes = [
			...document.querySelectorAll<HTMLElement>(
				'[data-testid="beside-reference"]',
			),
		];
		return {
			references: panes.map((pane) => ({
				room: boxOf(pane),
				picture: part(pane, "beside-video"),
				bar: part(pane, "beside-bar"),
			})),
			mine: {
				room: boxOf(el("preview-area")),
				picture: boxOf(el("preview-canvas")),
			},
			play: boxOf(el("play-toggle")),
			// a long name gives way with an ellipsis; nothing else may need more than it has
			spills: panes
				.flatMap((pane) => [pane, ...pane.querySelectorAll<HTMLElement>("*")])
				.filter(
					(e) =>
						e.scrollWidth > e.clientWidth + 1 &&
						e.clientWidth > 0 &&
						getComputedStyle(e).textOverflow !== "ellipsis",
				)
				.map((e) => e.dataset.testid ?? e.className),
		};
	});

/** Every picture whole in its own part, each bar right under its picture, and all of it over the play button. */
function keepsToItsRoom(now: Awaited<ReturnType<typeof layout>>, at: string) {
	for (const { room, picture } of [...now.references, now.mine]) {
		expect(picture.width, at).toBeGreaterThan(60);
		expect(picture.left, at).toBeGreaterThanOrEqual(room.left - 1);
		expect(picture.right, at).toBeLessThanOrEqual(room.right + 1);
		expect(picture.bottom, at).toBeLessThanOrEqual(room.bottom + 1);
	}
	for (const { room, picture, bar } of now.references) {
		expect(room.right, at).toBeLessThanOrEqual(now.mine.room.left + 1);
		expect(bar.top - picture.bottom, at).toBeCloseTo(0, 0);
		expect(bar.bottom, at).toBeLessThanOrEqual(room.bottom + 1);
		expect(bar.bottom, at).toBeLessThanOrEqual(now.play.top + 1);
	}
	expect(now.spills, at).toEqual([]);
}

browserTest(
	"같이 보기 keeps to its room, rests in full screen, plays on an empty timeline and says when the file does not open",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, apply, addReference } = editor;
			await addReference();
			await id("reference-play-together").click();
			await until(async () => (await seen(page)).playing, "both to play");

			// full screen is the video alone: the reference stands still, and goes on when it ends
			await id("preview-fullscreen").click();
			await until(
				async () =>
					(await id("preview-area").getAttribute("data-fullscreen")) === "1",
				"full screen",
			);
			await until(async () => (await seen(page)).paused, "it to rest");
			await page.keyboard.press("Escape");
			await until(
				async () =>
					(await id("preview-area").getAttribute("data-fullscreen")) === "0",
				"full screen to end",
			);
			await until(async () => {
				const at = await seen(page);
				return at.playing && !at.paused;
			}, "it to go on by itself");
			expect(await id("beside-problem").count()).toBe(0);
			await id("play-toggle").click();
			await until(async () => !(await seen(page)).playing, "both to stop");

			// both pictures whole in their halves, whatever the window and the video's own ratio
			for (const [width, height] of [
				[540, 960],
				[960, 540],
			] as const) {
				await apply({ type: "canvas.set", params: { width, height } });
				await until(
					async () =>
						(await id("preview-canvas").getAttribute("width")) ===
						String(width),
					`the preview to take ${width}x${height}`,
				);
				for (const [w, h] of [
					[1440, 900],
					[1280, 720],
					[960, 700],
				] as const) {
					await page.setViewportSize({ width: w, height: h });
					const at = `${width}x${height} in a ${w}x${h} window`;
					const now = await layout(page);
					await shot(`room-${width}-${w}`);
					keepsToItsRoom(now, at);
					expect(now.play.bottom, at).toBeLessThanOrEqual(h);
				}
			}
			await page.setViewportSize({ width: 1440, height: 900 });

			// nothing on the timeline yet: the reference plays, and is the one that is heard
			await id("beside-close").click();
			await apply(
				{ type: "segment.delete", params: { segment_id: "seg-caption" } },
				{ type: "segment.delete", params: { segment_id: "seg-clip" } },
			);
			await until(
				async () => await id("play-toggle").isDisabled(),
				"nothing to play",
			);
			await id("reference-play-together").click();
			await until(async () => {
				const at = await seen(page);
				return at.playing && !at.paused && !at.muted && at.color === "lime";
			}, "the reference to play over an empty timeline");
			await until(async () => !(await seen(page)).playing, "it to end");
			expect((await seen(page)).color).toBe("white");
			await shot("empty-timeline");
			expect(errors).toEqual([]);

			// a file that does not open says so and holds nothing up
			await id("beside-close").click();
			await page.route("**/media/**", (route) => route.abort());
			await id("reference-play-together").click();
			await id("beside-problem").waitFor();
			await shot("not-opening");
		}),
	90_000,
);

browserTest(
	"같이 보기 shows a 16:9 reference whole beside a 9:16 video",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, addReference } = editor;
			await addReference("wide.webm");
			await id("reference-play-together").click();
			await until(async () => (await seen(page)).playing, "both to play");
			await id("play-toggle").click();
			for (const [w, h] of [
				[1440, 900],
				[960, 700],
			] as const) {
				await page.setViewportSize({ width: w, height: h });
				const now = await layout(page);
				const at = `in a ${w}x${h} window`;
				await shot(`wide-${w}`);
				keepsToItsRoom(now, at);
				const { width = 0, height = 1 } = now.references[0]?.picture ?? {};
				expect(width / height, at).toBeCloseTo(16 / 9, 1);
				expect(width, at).toBeGreaterThan(120);
			}
			expect(errors).toEqual([]);
		}),
	90_000,
);

browserTest(
	"several references: put beside the preview, changed for another, moved, heard and taken away one at a time",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, revision, settled, addReference } =
				editor;
			const { pane, place, row, beside } = editor;
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await addReference(name);
			await addReference("wide.webm");
			const before = await revision();
			const chosen = () =>
				page
					.locator('[data-testid="beside-reference"][data-chosen]')
					.evaluateAll((p) => p.map((e) => e.getAttribute("aria-label")));
			const offset = (name: ReferenceName) =>
				pane(name).getByTestId("beside-offset").textContent();

			// nothing stands there: a name is only chosen, and 같이 재생 takes that one
			await row("tall.webm").click();
			expect(await row("tall.webm").getAttribute("aria-pressed")).toBe("true");
			expect(await beside()).toEqual([]);
			await id("reference-play-together").click();
			await until(async () => (await seen(page)).playing, "it to play");
			expect(await beside()).toEqual(["tall.webm"]);

			// more join while it plays, in the order they are put there
			await place("long.webm").click();
			await place("short.webm").click();
			expect(await beside()).toEqual(["tall.webm", "long.webm", "short.webm"]);
			await until(
				async () =>
					(await seen(page, "long.webm")).playing &&
					!(await seen(page, "long.webm")).paused,
				"the one that joined to play",
			);

			// three is what fits: the fourth is refused, and why is said
			expect(await place("wide.webm").isDisabled()).toBe(true);
			expect(await id("reference-full").textContent()).toContain("3개까지");
			await shot("three");

			// the run goes on to the end of the longest; the others rest on their last pictures
			await until(
				async () => {
					const at = await seen(page, "long.webm");
					return at.playing && !at.paused && at.video > 5_200_000;
				},
				"the longest to go on alone",
				10_000,
			);
			expect(await seen(page, "short.webm")).toMatchObject({
				paused: true,
				color: "red",
			});
			expect(await seen(page, "tall.webm")).toMatchObject({
				paused: true,
				color: "white",
			});
			await until(async () => !(await seen(page, "long.webm")).playing, "end");
			expect((await seen(page, "long.webm")).color).toBe("lime");

			// one bar moves one reference
			await id("to-start").click();
			await settled("red", "tall.webm");
			await settled("yellow", "long.webm");
			await settled("blue", "short.webm");
			await pane("long.webm").getByTestId("beside-seek").fill("75");
			await settled("lime", "long.webm");
			expect(await offset("long.webm")).toBe("2.5초 앞");
			expect((await seen(page, "tall.webm")).color).toBe("red");
			expect((await seen(page, "short.webm")).color).toBe("blue");
			expect((await seen(page, "long.webm")).playhead).toBe(0);
			expect(await offset("tall.webm")).toBe("");

			// one is heard at a time, picked over its picture
			const heard = () =>
				page
					.getByRole("button", { name: /소리가 들리는 중$/ })
					.evaluateAll((b) => b.map((e) => e.getAttribute("aria-label")));
			const audible = () =>
				id("beside-video").evaluateAll(
					(v) => v.filter((e) => !(e as HTMLVideoElement).muted).length,
				);
			expect(await heard()).toEqual(["내 영상 소리가 들리는 중"]);
			expect(await audible()).toBe(0);
			await pane("tall.webm").getByTestId("beside-sound").click();
			await pane("long.webm").getByTestId("beside-sound").click();
			expect(await heard()).toEqual(["long.webm 소리가 들리는 중"]);
			expect(await audible()).toBe(1);
			expect((await seen(page, "long.webm")).muted).toBe(false);

			// a press on a picture chooses it, and a press on another name gives its place away
			await pane("long.webm").getByTestId("beside-choose").click();
			expect(await chosen()).toEqual(["레퍼런스 long.webm"]);
			expect(await row("long.webm").getAttribute("aria-pressed")).toBe("true");
			await row("tall.webm").click();
			expect(await chosen()).toEqual(["레퍼런스 tall.webm"]);
			expect(await beside()).toEqual(["tall.webm", "long.webm", "short.webm"]);
			await row("long.webm").click();
			await row("wide.webm").click();
			expect(await beside()).toEqual(["tall.webm", "wide.webm", "short.webm"]);
			expect(await chosen()).toEqual(["레퍼런스 wide.webm"]);
			expect(await heard()).toEqual(["wide.webm 소리가 들리는 중"]);
			expect(await offset("wide.webm")).toBe("");

			// taken away, the video is heard again; back again, it stands where it was put
			await pane("wide.webm").getByTestId("beside-close").click();
			expect(await beside()).toEqual(["tall.webm", "short.webm"]);
			expect(await heard()).toEqual(["내 영상 소리가 들리는 중"]);
			expect(await id("reference-full").count()).toBe(0);
			await place("long.webm").click();
			expect(await beside()).toEqual(["tall.webm", "short.webm", "long.webm"]);
			expect(await offset("long.webm")).toBe("2.5초 앞");
			await settled("lime", "long.webm");
			await pane("long.webm").getByTestId("beside-align").click();
			await settled("yellow", "long.webm");

			// another tool's panel leaves them all where they are
			await id("rail-media").click();
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				expect(await pane(name).isVisible()).toBe(true);
			expect(await revision(), "nothing of it is an edit").toBe(before);
			expect(errors).toEqual([]);
			await id("rail-reference").click();
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await place(name).click();
			expect(await beside()).toEqual([]);
		}),
	90_000,
);

browserTest(
	"같이 재생 waits for a reference whose file comes late, so that the two start together",
	() =>
		inEditor(async (editor) => {
			const { page, id, addReference } = editor;
			const late = await addReference("long.webm");
			const file = Promise.withResolvers<void>();
			await page.route(`**/media/${late}`, async (route) => {
				await file.promise;
				await route.continue();
			});
			await id("reference-play-together").click();
			await page.getByText("재생 준비 중").waitFor();
			await page.waitForTimeout(500);
			expect(await seen(page)).toMatchObject({ playing: false, playhead: 0 });
			file.resolve();
			const first = await until(async () => {
				const at = await seen(page);
				return at.playing && at.said > 0 && at;
			}, "both to play");
			// it is where the video is from the start: not 6% a time from behind, nor put there by a jump
			expect(Math.abs(first.video - first.said)).toBeLessThan(300_000);
		}),
	90_000,
);

browserTest(
	"one reference that does not open says so in its own place, and the others play",
	() =>
		inEditor(async (editor) => {
			const { page, id, shot, addReference, pane, place } = editor;
			await addReference("tall.webm");
			const broken = await addReference("short.webm");
			await addReference("long.webm");
			await page.route(`**/media/${broken}`, (route) => route.abort());
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await place(name).click();
			await pane("short.webm").getByTestId("beside-problem").waitFor();
			await id("reference-play-together").click();
			await until(async () => {
				const [a, b] = [
					await seen(page, "tall.webm"),
					await seen(page, "long.webm"),
				];
				return a.playing && !a.paused && !b.paused;
			}, "the two others to play");
			expect(await id("beside-problem").count()).toBe(1);
			await shot("one-not-opening");
		}),
	90_000,
);

browserTest(
	"세로 keeps the video large with two or more references stacked beside it, 가로 has them all in a row of one size",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, apply, addReference, place, row } =
				editor;
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await addReference(name);
			await addReference("wide.webm");
			/** Two sizes that are one but for a rounded pixel. */
			const alike = (a: number | undefined, b: number, what: string) =>
				expect(Math.abs((a ?? Infinity) - b), what).toBeLessThanOrEqual(1);
			const edge = async (by: number) => {
				const box = await id("preview-resizer").boundingBox();
				if (!box) throw new Error("no edge");
				const [x, y] = [box.x + box.width / 2, box.y + 200];
				await page.mouse.move(x, y);
				await page.mouse.down();
				await page.mouse.move(x + by, y, { steps: 4 });
				await page.mouse.up();
			};
			const columnWidth = async () =>
				(await page.locator(".workspace-canvas").boundingBox())?.width ?? 0;

			// one: the two pictures are one size
			await place("tall.webm").click();
			await until(
				async () => (await seen(page)).color === "red",
				"the reference",
			);
			const one = await layout(page);
			keepsToItsRoom(one, "one");
			alike(one.references[0]?.picture.width, one.mine.picture.width, "one");
			alike(one.references[0]?.picture.top, one.mine.picture.top, "one");

			// two: one column of two, the video larger than with one
			await place("short.webm").click();
			const two = await layout(page);
			keepsToItsRoom(two, "two");
			await shot("tall-two");
			const [a, b] = two.references;
			alike(a?.picture.left, b?.picture.left ?? 0, "one column");
			expect(b?.room.top).toBeGreaterThan(a?.room.bottom ?? Infinity);
			expect(two.mine.picture.width).toBeGreaterThan(one.mine.picture.width);
			expect(two.mine.picture.width).toBeGreaterThan(
				1.75 * (a?.picture.width ?? Infinity),
			);

			// three: two columns, the third under the first
			await place("long.webm").click();
			const three = await layout(page);
			keepsToItsRoom(three, "three");
			await shot("tall-three");
			const [c, d, e] = three.references;
			alike(c?.picture.top, d?.picture.top ?? 0, "one row");
			expect(d?.room.left).toBeGreaterThan(c?.room.right ?? Infinity);
			alike(e?.picture.left, c?.picture.left ?? 0, "the third column");
			expect(three.mine.picture.width).toBeGreaterThan(
				1.75 * (c?.picture.width ?? Infinity),
			);

			// in a low window the height is what limits them: the column is just wide enough for pictures that fill it
			const fitting = await columnWidth();
			await page.setViewportSize({ width: 1440, height: 640 });
			await until(async () => {
				const { references, mine } = await layout(page);
				return (
					references.every((r) => r.room.bottom - r.bar.bottom < 3) &&
					mine.room.bottom - mine.picture.bottom < 3
				);
			}, "the pictures to fill the low window");
			keepsToItsRoom(await layout(page), "three in a low window");
			await page.setViewportSize({ width: 1440, height: 900 });
			await until(
				async () => Math.abs((await columnWidth()) - fitting) < 1,
				"the column to be as wide as before",
			);

			// a width dragged for three holds for three, whichever they are, and not for two
			await edge(90);
			const dragged = await columnWidth();
			expect(fitting - dragged).toBeGreaterThan(60);
			keepsToItsRoom(await layout(page), "three, narrower");
			await row("wide.webm").click();
			await until(
				async () => (await seen(page, "wide.webm")).color === "red",
				"the wide one",
			);
			alike(await columnWidth(), dragged, "another in one's place");
			keepsToItsRoom(await layout(page), "a wide one among them");
			await place("wide.webm").click();
			const again = await layout(page);
			alike(again.mine.picture.width, two.mine.picture.width, "two again");
			// and is forgotten once none is left
			for (const name of ["tall.webm", "short.webm"] as const)
				await place(name).click();
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await place(name).click();
			await until(
				async () => Math.abs((await columnWidth()) - fitting) < 1,
				"three to be laid out anew",
			);

			// 가로: all four in a row, one size, their tops on one line
			await place("long.webm").click();
			await page.evaluate(() =>
				localStorage.setItem("fishcut.editor-arrangement", "wide"),
			);
			await page.reload();
			await id("rail-reference").click();
			for (const name of ["tall.webm", "short.webm", "long.webm"] as const)
				await place(name).click();
			for (const [w, h] of [
				[1440, 900],
				[960, 700],
			] as const) {
				await page.setViewportSize({ width: w, height: h });
				const now = await layout(page);
				const at = `가로 in a ${w}x${h} window`;
				keepsToItsRoom(now, at);
				await shot(`wide-three-${w}`);
				for (const { picture } of now.references) {
					alike(picture.width, now.mine.picture.width, at);
					alike(picture.top, now.mine.picture.top, at);
				}
			}

			// a 플랫폼 화면 lies on the video, not on the room the video leaves
			await page.setViewportSize({ width: 1440, height: 900 });
			for (const arrangement of ["wide", "tall"]) {
				await page.evaluate((a) => {
					localStorage.setItem("fishcut.editor-arrangement", a);
					localStorage.setItem(
						"fishcut.preview-view",
						JSON.stringify({ app: "tiktok" }),
					);
				}, arrangement);
				await page.reload();
				await id("rail-reference").click();
				for (const name of ["tall.webm", "short.webm"] as const)
					await place(name).click();
				const { mine } = await layout(page);
				const screen = await id("preview-screen").boundingBox();
				alike(screen?.y, mine.picture.top, arrangement);
				alike(screen?.height, mine.picture.height, arrangement);
			}

			// 세로 with a wide video: the references stay large enough to see where the width is short, and leave the video
			// what they do not fill where it is not
			await apply({
				type: "canvas.set",
				params: { width: 1920, height: 1080 },
			});
			await page.evaluate(() =>
				localStorage.removeItem("fishcut.preview-view"),
			);
			await page.reload();
			await id("rail-reference").click();
			for (const name of ["tall.webm", "short.webm"] as const)
				await place(name).click();
			await until(
				async () =>
					(await layout(page)).mine.picture.width >
					(await layout(page)).mine.picture.height,
				"the wide canvas",
			);
			for (const [w, h] of [
				[1440, 900],
				[1920, 1080],
				[2200, 800],
			] as const) {
				await page.setViewportSize({ width: w, height: h });
				const at = `a wide video in a ${w}x${h} window`;
				const widths = async () => {
					const { references, mine } = await layout(page);
					return [
						...references.map((r) => [r.room.width, r.picture.width]),
						[mine.room.width, mine.picture.width],
					];
				};
				// no room beside a picture is left empty
				await until(
					async () =>
						(await widths()).every(
							([room = 0, picture = 0]) => room - picture < 3,
						),
					at,
				);
				const now = await layout(page);
				keepsToItsRoom(now, at);
				await shot(`tall-wide-video-${w}`);
				if (w === 1440)
					expect(now.mine.picture.width).toBeLessThan(
						3.1 * (now.references[0]?.picture.width ?? 0),
					);
			}
			expect(errors).toEqual([]);
		}),
	120_000,
);
