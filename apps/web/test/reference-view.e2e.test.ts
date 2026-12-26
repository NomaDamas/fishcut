// 같이 보기 in a real browser (#2543): 「같이 재생」 puts the reference beside the preview and one run moves both. What is
// measured is the reference's own `<video>` against the playhead, and the picture it shows (each second of the fixture
// is one colour). Unit tests of the rules: reference-view.test.ts, playback-companion.test.ts.
import { expect } from "bun:test";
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

/** One colour a second, 5 s: longer than the fixture project's 2 s. */
const COLORS = ["red", "lime", "blue", "yellow", "white"] as const;

async function writeReference(path: string, size = "180x320"): Promise<void> {
	const parts = COLORS.flatMap((c) => [
		"-f",
		"lavfi",
		"-i",
		`color=c=${c}:s=${size}:r=30:d=1`,
	]);
	const n = COLORS.length;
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
			`${COLORS.map((_, i) => `[${i}:v]`).join("")}concat=n=${n}:v=1[v]`,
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

const seen = (page: Page): Promise<Seen> =>
	page.evaluate(() => {
		const el = <T extends Element>(id: string) => {
			const found = document.querySelector<T>(`[data-testid="${id}"]`);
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
	});

interface Editor {
	page: Page;
	errors: string[];
	id(name: string): Locator;
	shot(name: string): Promise<unknown>;
	/** Commands, as the CLI sends them. */
	apply(...commands: { type: string; params: unknown }[]): Promise<unknown>;
	revision(): Promise<number>;
	/** The reference shows this second's colour. */
	settled(color: string): Promise<unknown>;
	/** Puts the reference in through the panel, as a person does. */
	addReference(shape?: "tall" | "wide"): Promise<void>;
}

/** The fixture project open in a real editor on a daemon of its own. */
async function inEditor(run: (editor: Editor) => Promise<void>): Promise<void> {
	const tmp = mkdtempSync(join(tmpdir(), "fishcut-reference-view-"));
	const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
	mkdirSync(out, { recursive: true });
	try {
		const dir = join(tmp, "fixture");
		writeFixtureProject(dir);
		const files = {
			tall: join(tmp, "reference.webm"),
			wide: join(tmp, "wide.webm"),
		};
		const [web] = await Promise.all([
			buildWeb(join(tmp, "dist")),
			writeReference(files.tall),
			writeReference(files.wide, "320x180"),
		]);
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
					settled: (color) =>
						until(
							async () => (await seen(page)).color === color,
							`the reference to show ${color}`,
						),
					addReference: async (shape = "tall") => {
						await id("rail-reference").click();
						await id("reference-file").setInputFiles(files[shape]);
						await id("reference-play-together").waitFor();
					},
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
			const drifts: number[] = [];
			for (let i = 0; i < 12; i++) {
				await page.waitForTimeout(100);
				const at = await seen(page);
				if (at.playing) drifts.push(Math.abs(at.video - at.said));
			}
			const middle =
				drifts.toSorted((a, b) => a - b)[Math.floor(drifts.length / 2)] ??
				Infinity;
			expect(drifts.length, "samples while playing").toBeGreaterThan(6);
			// A `<video>` starts late (about 80 ms, 170 ms on a busy machine) and then catches up 6% at a time; past 300 ms
			// it is put back at once (reference-view.ts JUMP_US), so that is what holds on any machine.
			expect(middle, `drifts in order ${drifts}`).toBeLessThan(300_000);
			await shot("playing");

			// past the 2 s timeline the reference goes on to its own end, and there both stop
			await until(async () => {
				const at = await seen(page);
				return at.playhead === 2_000_000 && at.playing && !at.paused;
			}, "the reference to go on past the timeline's end");
			await until(async () => !(await seen(page)).playing, "both to stop");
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
			expect(await id("beside-offset").textContent()).toBe(
				"레퍼런스가 3.5초 앞서 감",
			);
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
			await id("beside-sound-reference").click();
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

/** Each picture against its own half, and what the row under them needs against what it has. */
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
		const box = (id: string) => {
			const { left, right, top, bottom, width, height } =
				el(id).getBoundingClientRect();
			return { left, right, top, bottom, width, height };
		};
		const bar = el("beside-bar");
		return {
			reference: {
				half: box("beside-reference"),
				picture: box("beside-video"),
			},
			mine: { half: box("preview-area"), picture: box("preview-canvas") },
			bar: box("beside-bar"),
			play: box("play-toggle"),
			spills: [bar, ...bar.querySelectorAll<HTMLElement>("*")]
				.filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
				.map((e) => e.dataset.testid ?? e.className),
		};
	});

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
					for (const side of [now.reference, now.mine]) {
						expect(side.picture.width, at).toBeGreaterThan(60);
						expect(side.picture.left, at).toBeGreaterThanOrEqual(
							side.half.left - 1,
						);
						expect(side.picture.right, at).toBeLessThanOrEqual(
							side.half.right + 1,
						);
						expect(side.picture.bottom, at).toBeLessThanOrEqual(
							side.half.bottom + 1,
						);
					}
					expect(now.reference.half.right, at).toBeLessThanOrEqual(
						now.mine.half.left + 1,
					);
					expect(now.play.bottom, at).toBeLessThanOrEqual(h);
					expect(now.bar.bottom, at).toBeLessThanOrEqual(now.play.top + 1);
					expect(now.spills, at).toEqual([]);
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
	"같이 보기 and 구간 비교 do not run at once: starting one ends the other",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, apply, addReference } = editor;
			await addReference();
			const reference =
				await id("reference-video").getAttribute("data-reference-id");
			// 1 to 3 s of the reference against the timeline from its start (2 s long)
			await apply({
				type: "note.add",
				params: {
					id: "note_span",
					text: "훅",
					at_us: 1_000_000,
					end_us: 3_000_000,
					reference_id: reference,
				},
			});
			const playhead = async () =>
				Number(await id("timecode").getAttribute("data-time-us"));
			const comparing = async () =>
				(await id("span-compare").getAttribute("data-playing")) === "1";

			// 구간 비교 runs, then 같이 재생: the compare stops and the timeline is free of its clock
			await id("reference-note-compare-note_span").click();
			await id("span-compare-play").click();
			await until(comparing, "the compare to run");
			await id("reference-play-together").click();
			await until(
				async () => (await playhead()) === 2_000_000,
				"the run to reach the timeline's end",
			);
			expect(await comparing()).toBe(false);
			await id("beside-sound-reference").click();

			// the other way round: the pair closes, and the compare ends on its own range with the video's sound back
			await id("span-compare-play").click();
			await until(comparing, "the compare to run again");
			expect(await id("beside-reference").count()).toBe(0);
			await until(async () => !(await comparing()), "the compare to end");
			expect(await playhead()).toBe(2_000_000);
			expect(
				await page.evaluate(
					() =>
						document.querySelector<HTMLVideoElement>(
							'[data-testid="reference-video"]',
						)?.currentTime,
				),
			).toBeCloseTo(3, 1);

			// a compare that is over has no say in the run: its card may close while the pair plays
			await id("to-start").click();
			await id("reference-play-together").click();
			await until(async () => (await seen(page)).playing, "both to play");
			await id("span-compare-close").click();
			await page.waitForTimeout(300);
			expect(await seen(page)).toMatchObject({ playing: true, paused: false });
			expect(errors).toEqual([]);
		}),
	90_000,
);

browserTest(
	"같이 보기 shows a 16:9 reference whole beside a 9:16 video",
	() =>
		inEditor(async (editor) => {
			const { page, errors, id, shot, addReference } = editor;
			await addReference("wide");
			await id("reference-play-together").click();
			await until(async () => (await seen(page)).playing, "both to play");
			await id("play-toggle").click();
			for (const [w, h] of [
				[1440, 900],
				[960, 700],
			] as const) {
				await page.setViewportSize({ width: w, height: h });
				const { reference, spills } = await layout(page);
				const at = `in a ${w}x${h} window`;
				await shot(`wide-${w}`);
				const { width, height, right } = reference.picture;
				expect(width / height, at).toBeCloseTo(16 / 9, 1);
				expect(width, at).toBeGreaterThan(120);
				expect(right, at).toBeLessThanOrEqual(reference.half.right + 1);
				expect(spills, at).toEqual([]);
			}
			expect(errors).toEqual([]);
		}),
	90_000,
);
