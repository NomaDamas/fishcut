// The flows recapture.ts drives (AC-14): for each flow stage, one or more flows of Fishcut actions that bring the desktop window
// to the state each step's verdict shows, in observation order, with `shot(step)` where that step's capture is
// taken. Only Fishcut actions and test ids live here; what a step observed elsewhere stays in the git-ignored
// research folder. Each flow starts from a new blank video (the import flow from the start window) and works with
// the research samples: one video file and one sound file.
// The common moves come from the editing scenarios' helpers (apps/web/test/edit-helpers.ts: import and insert,
// px per second, the bin's cards); the timeline geometry below reads the same data attributes the scenarios read.
import type { FileChooser, Page } from "playwright";
import {
	binCards,
	importAndInsert,
	openBin,
	pxPerSecond,
} from "../../../apps/web/test/edit-helpers.ts";
import { until } from "../e2e/browser.ts";

export interface FlowContext {
	page: Page;
	/** Takes the evidenced capture of `step` (skipped when the step has no ref or shares one already made). */
	shot(step: string): Promise<void>;
	/** The research samples: one video file and one sound file. */
	media: { video: string; audio: string };
	/** File choosers the page opened (Playwright intercepts them: no native dialog shows the person's files). */
	choosers: FileChooser[];
}

export interface Flow {
	/** Unique: a run names the flow that threw; a stage can have several flows so one feature's throw stays its own. */
	name: string;
	stage: string;
	/** The steps this flow captures, in order (recapture-plan.ts attributes a throw to the first one not made). */
	steps: readonly string[];
	run(c: FlowContext): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Back to the start window, then a new blank video in the editor. */
async function home(page: Page): Promise<void> {
	await page.evaluate(() => {
		location.hash = "#/";
	});
	await page.getByTestId("start-blank").waitFor({ timeout: 30_000 });
	await sleep(800);
}

async function newVideo(page: Page): Promise<void> {
	await home(page);
	await page.getByTestId("start-blank").click();
	await page.getByTestId("editor").waitFor({ timeout: 30_000 });
	await sleep(1500);
}

/** A blank video with the samples imported and put on the timeline (video on the main track, sound below). */
async function videoWithSamples(
	c: FlowContext,
	files: string[] = [c.media.video, c.media.audio],
): Promise<void> {
	await newVideo(c.page);
	await importAndInsert(c.page, files);
	await until(
		async () =>
			(await c.page.locator(".tl-seg").count()) >= files.length || undefined,
		"the samples on the timeline",
		30_000,
	);
	await sleep(1500);
	await c.page.getByTestId("zoom-fit").click();
	await sleep(600);
	await c.page.keyboard.press("Escape");
	await c.page.mouse.move(5, 5);
	await sleep(500);
}

interface SegBox {
	id: string;
	x: number;
	y: number;
	w: number;
	h: number;
	start: number;
	dur: number;
	kind: string;
	selected: boolean;
}

/** The timeline's segments as drawn (seconds, page pixels), ordered by row then time. */
async function segs(page: Page, kind?: "video" | "audio" | "text") {
	const all = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>(".tl-seg")].map((e) => {
			const b = e.getBoundingClientRect();
			return {
				id: e.dataset.segmentId ?? "",
				x: b.x,
				y: b.y,
				w: b.width,
				h: b.height,
				start: Number(e.dataset.startUs) / 1e6,
				dur: Number(e.dataset.durationUs) / 1e6,
				kind:
					[...e.classList]
						.find((k) => k.startsWith("kind-"))
						?.slice("kind-".length) ?? "",
				selected: e.classList.contains("is-selected"),
			};
		}),
	);
	return (kind ? all.filter((s) => s.kind === kind) : all).sort(
		(a, b) => a.y - b.y || a.start - b.start,
	) as SegBox[];
}

async function seg(page: Page, kind: "video" | "audio" | "text", i = 0) {
	const s = (await segs(page, kind))[i];
	if (!s) throw new Error(`no ${kind} segment ${i} on the timeline`);
	return s;
}

/** The page x of `sec` on the timeline (the ruler's left plus the scroll). */
async function xAt(page: Page, sec: number): Promise<number> {
	const left = await page.evaluate(() => {
		const r = document
			.querySelector('[data-testid="timeline-ruler"]')
			?.getBoundingClientRect();
		const s = document.querySelector('[data-testid="timeline-scroll"]');
		return (r?.x ?? 0) - (s?.scrollLeft ?? 0);
	});
	return left + sec * (await pxPerSecond(page));
}

/** Clicks the ruler at `sec` and waits for the playhead. */
async function seek(page: Page, sec: number): Promise<void> {
	const ruler = await page.getByTestId("timeline-ruler").boundingBox();
	if (!ruler) throw new Error("the ruler has no box");
	await page.mouse.click(await xAt(page, sec), ruler.y + ruler.height / 2);
	await until(async () => {
		const t = Number(
			await page.getByTestId("playhead").getAttribute("data-time-us"),
		);
		return Math.abs(t / 1e6 - sec) < 0.1 || undefined;
	}, `the playhead at ${sec} s`);
	await sleep(300);
}

async function clickSeg(page: Page, s: SegBox, dx = s.w / 2): Promise<void> {
	await page.mouse.click(s.x + dx, s.y + s.h / 2);
	await sleep(400);
}

/** Press, move in steps, and (unless `hold`) release: one drag the way a person makes it. */
async function drag(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
	{ steps = 15, hold = false } = {},
): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps });
	await sleep(700);
	if (!hold) {
		await page.mouse.up();
		await sleep(900);
	}
}

const away = async (page: Page) => {
	await page.mouse.move(5, 5);
	await sleep(400);
};

/**
 * Scrolls the element of `testId` to the middle of its panel, vertically only: Playwright's scrollIntoViewIfNeeded
 * also scrolls sideways, which moves the tool tabs.
 */
async function show(page: Page, testId: string): Promise<void> {
	await page.evaluate(
		(t) =>
			document
				.querySelector(`[data-testid="${t}"]`)
				?.scrollIntoView({ block: "center", inline: "nearest" }),
		testId,
	);
}

/** Fills a number field and presses Enter. */
async function enter(page: Page, testId: string, value: string) {
	const f = page.getByTestId(testId);
	await show(page, testId);
	await f.fill(value);
	await f.press("Enter");
	await sleep(1000);
}

const importFlow: Flow = {
	name: "import",
	stage: "import",
	steps: [
		"import-01",
		"import-02",
		"import-03",
		"import-04",
		"import-05",
		"import-06",
		"import-12",
		"import-07",
		"import-08",
		"import-09",
		"import-13",
		"import-14",
	],
	async run(c) {
		const { page } = c;
		await home(page);
		await sleep(700);
		await c.shot("import-01");
		await page.getByTestId("start-blank").click();
		await page.getByTestId("editor").waitFor({ timeout: 30_000 });
		await sleep(2500);
		await c.shot("import-02");
		await c.shot("import-03");
		await page.getByTestId("project-settings-open").click();
		await page.getByTestId("project-settings").waitFor();
		await sleep(600);
		await c.shot("import-04");
		await page.getByTestId("project-settings-ratio").click();
		await page.getByTestId("project-settings-ratio-list").waitFor();
		await sleep(500);
		await c.shot("import-05");
		await page.getByTestId("project-ratio-9:16").click();
		await page.getByTestId("project-settings-save").click();
		await page.getByTestId("project-settings").waitFor({ state: "hidden" });
		await sleep(800);
		await c.shot("import-06");
		await openBin(page);
		await page.getByTestId("import-media").click();
		await page.locator(".bin-import-menu").waitFor();
		await sleep(400);
		await c.shot("import-12");
		c.choosers.length = 0;
		await page.getByTestId("bin-import-device").click();
		const chooser = await until(
			async () => c.choosers.at(-1),
			"the file chooser",
		);
		await sleep(500);
		await c.shot("import-07");
		await chooser.setFiles([c.media.video, c.media.audio]);
		await until(
			async () => (await binCards(page)).length === 2 || undefined,
			"two media bin cards",
			30_000,
		);
		await sleep(2500);
		await c.shot("import-08");
		const [first, second] = await binCards(page);
		await page.mouse.click(5, 700);
		await page
			.getByTestId(`bin-card-${first}`)
			.locator(".bin-card-main")
			.click();
		await sleep(300);
		await page.getByTestId(`bin-add-${first}`).hover();
		await sleep(600);
		await c.shot("import-09");
		await page
			.getByTestId(`bin-card-${second}`)
			.locator(".bin-card-main")
			.click({ modifiers: ["Shift"] });
		await page.mouse.move(5, 700);
		await sleep(400);
		await c.shot("import-13");
		const card = await page.getByTestId(`bin-card-${first}`).boundingBox();
		const tl = await page.getByTestId("timeline").boundingBox();
		if (!card || !tl) throw new Error("no media card or timeline box");
		await drag(
			page,
			{ x: card.x + card.width / 2, y: card.y + card.height / 2 },
			{ x: tl.x + 300, y: tl.y + tl.height - 90 },
			{ steps: 20 },
		);
		await sleep(1500);
		await c.shot("import-14");
	},
};

const cutFlow: Flow = {
	name: "cut",
	stage: "cut",
	steps: [
		"cut-01",
		"cut-02",
		"cut-03",
		"cut-04",
		"cut-05",
		"cut-06",
		"cut-07",
		"cut-08",
		"cut-09",
		"cut-10",
		"cut-11",
		"cut-12",
		"cut-13",
		"cut-14",
	],
	async run(c) {
		const { page } = c;
		await videoWithSamples(c);
		// select the clip
		let v = await seg(page, "video");
		await clickSeg(page, v, v.w * 0.6);
		await away(page);
		await c.shot("cut-01");
		// the playhead at 4 s, the pointer resting at 7.5 s (훑기)
		await seek(page, 4.03);
		v = await seg(page, "video");
		await page.mouse.move(await xAt(page, 7.5), v.y + v.h / 2, { steps: 5 });
		await sleep(1200);
		await c.shot("cut-02");
		// playing
		await page.mouse.move(800, 300);
		await page.keyboard.press("Space");
		await sleep(1100);
		await c.shot("cut-03");
		await page.keyboard.press("Space");
		await sleep(500);
		// split at 6 s
		await seek(page, 6);
		v = await seg(page, "video");
		await clickSeg(page, v, 30);
		await away(page);
		await page.getByTestId("split").click();
		await sleep(1500);
		await c.shot("cut-04");
		// 왼쪽 지우기 at 8 s by the button, 오른쪽 지우기 at 9 s by W
		await seek(page, 8);
		await page.getByTestId("delete-left").click();
		await sleep(1500);
		await c.shot("cut-05");
		await seek(page, 9);
		await page.mouse.move(800, 300);
		await page.keyboard.press("KeyW");
		await sleep(1500);
		await c.shot("cut-06");
		// delete the first clip
		const first = (await segs(page, "video")).find((s) => s.start === 0);
		if (!first) throw new Error("no video segment at 0 s");
		await clickSeg(page, first);
		await page.mouse.move(800, 300);
		await page.keyboard.press("Delete");
		await sleep(1500);
		await c.shot("cut-07");
		// the video once more, then the second clip's start dragged right (held: the drag guide shows)
		// the imported cards stay picked together: pick the video card alone so + (and the drag below) take only it
		const [card] = await binCards(page);
		await openBin(page);
		await page
			.getByTestId(`bin-card-${card}`)
			.locator(".bin-card-main")
			.click();
		await sleep(300);
		await page.getByTestId(`bin-add-${card}`).click();
		await sleep(2000);
		await page.getByTestId("zoom-fit").click();
		await sleep(800);
		const second = async () => {
			const s = (await segs(page, "video")).sort(
				(a, b) => a.start - b.start,
			)[1];
			if (!s) throw new Error("no second video segment");
			return s;
		};
		let s2 = await second();
		await clickSeg(page, s2);
		await away(page);
		s2 = await second();
		const y = s2.y + s2.h / 2;
		await drag(
			page,
			{ x: s2.x + 3, y },
			{ x: s2.x + 3 + 0.067 * (await pxPerSecond(page)), y },
			{ steps: 8, hold: true },
		);
		await c.shot("cut-08");
		await page.mouse.up();
		await sleep(1500);
		// the second clip's end to 8 s long
		s2 = await second();
		await drag(
			page,
			{ x: s2.x + s2.w - 3, y },
			{ x: await xAt(page, s2.start + 8), y },
			{ steps: 12 },
		);
		await c.shot("cut-09");
		// the first clip after the second
		const vs = (await segs(page, "video")).sort((a, b) => a.start - b.start);
		const [a, b] = vs;
		if (!a || !b) throw new Error("two video segments expected");
		await drag(
			page,
			{ x: a.x + a.w / 2, y },
			{ x: b.x + b.w - 10, y },
			{ steps: 18 },
		);
		await away(page);
		await c.shot("cut-10");
		// the media card onto the new overlay row at 5 s
		await page.keyboard.press("Escape");
		const cardBox = await page.getByTestId(`bin-card-${card}`).boundingBox();
		const strip = await page.getByTestId("new-overlay-drop").boundingBox();
		if (!cardBox || !strip)
			throw new Error("no media card or overlay strip box");
		const x5 = await xAt(page, 5);
		const sy = strip.y + strip.height / 2;
		await page.mouse.move(cardBox.x + 60, cardBox.y + cardBox.height / 2);
		await page.mouse.down();
		await page.mouse.move(cardBox.x + 90, cardBox.y + cardBox.height / 2, {
			steps: 4,
		});
		await page.mouse.move(x5 - 40, sy, { steps: 12 });
		await page.mouse.move(x5, sy, { steps: 6 });
		await sleep(700);
		await page.mouse.up();
		await sleep(2500);
		await away(page);
		await c.shot("cut-11");
		// magnet off, split the main track's first clip at 4 s and delete the front part
		await page.getByTestId("magnet-toggle").click();
		await sleep(1000);
		await seek(page, 4);
		const videos = await segs(page, "video");
		const mainY = Math.max(...videos.map((s) => s.y));
		const front = videos.filter((s) => s.y === mainY)[0];
		if (!front) throw new Error("no main track clip");
		await clickSeg(page, front, 20);
		await away(page);
		await page.getByTestId("split").click();
		await sleep(1500);
		const left = (await segs(page, "video")).find(
			(s) => s.y === mainY && s.start === 0,
		);
		if (!left) throw new Error("no main track clip at 0 s after the split");
		await clickSeg(page, left, 20);
		await page.mouse.move(800, 300);
		await page.keyboard.press("Delete");
		await sleep(1500);
		await c.shot("cut-12");
		// zoom in three times about the playhead
		await page.getByTestId("zoom-fit").click();
		await sleep(600);
		await seek(page, 4);
		for (let i = 0; i < 3; i++) {
			await page.getByTestId("zoom-in").click();
			await sleep(500);
		}
		await c.shot("cut-13");
		await page.getByTestId("zoom-fit").click();
		await sleep(800);
		// undo brings the deleted clip back selected
		await page.mouse.move(800, 300);
		await page.keyboard.press("Meta+z");
		await sleep(1800);
		await c.shot("cut-14");
	},
};

const captionsFlow: Flow = {
	name: "captions",
	stage: "captions",
	steps: [
		"captions-01",
		"captions-02",
		"captions-03",
		"captions-04",
		"captions-05",
		"captions-06",
		"captions-07",
		"captions-08",
		"captions-09",
		"captions-10",
	],
	async run(c) {
		const { page } = c;
		await videoWithSamples(c);
		await seek(page, 4);
		await page.getByTestId("rail-text").click();
		await sleep(800);
		await c.shot("captions-01");
		// the 기본 글자 card dragged onto the timeline at 4 s
		const scroll = page.getByTestId("timeline-scroll");
		const box = await scroll.boundingBox();
		if (!box) throw new Error("no timeline scroll box");
		await page.getByTestId("add-text").dragTo(scroll, {
			targetPosition: { x: (await xAt(page, 4)) - box.x + 2, y: 40 },
		});
		await sleep(1500);
		await c.shot("captions-02");
		await page.getByTestId("text-content").click();
		await page.keyboard.press("Meta+A");
		await page.keyboard.type("hello shorts", { delay: 40 });
		await page.keyboard.press("Meta+Enter");
		await sleep(800);
		await c.shot("captions-03");
		await enter(page, "field-font_size", "140");
		await page
			.getByTestId("text-content")
			.evaluate((e) => e.scrollIntoView({ block: "start" }));
		await sleep(400);
		await c.shot("captions-04");
		await page.getByTestId("color-text").click();
		await page.getByTestId("color-panel-text").waitFor();
		await page.getByTestId("color-swatch-text-FFD60A").click();
		await sleep(900);
		await c.shot("captions-05");
		await page.keyboard.press("Escape");
		await sleep(400);
		await page
			.getByTestId("text-presets")
			.evaluate((e) => e.scrollIntoView({ block: "center" }));
		await sleep(500);
		await c.shot("captions-06");
		await page.getByTestId("text-preset-fullscreen.subtitle").click();
		await sleep(900);
		await c.shot("captions-07");
		await enter(page, "field-y", "-400");
		await page
			.getByTestId("field-y")
			.evaluate((e) => e.scrollIntoView({ block: "center" }));
		await sleep(400);
		await c.shot("captions-08");
		// the text's end dragged 2.6 s to the right
		await page.getByTestId("zoom-fit").click();
		await sleep(600);
		await seek(page, 4);
		const text = await seg(page, "text");
		const handle = await page.getByTestId(`trim-end-${text.id}`).boundingBox();
		if (!handle) throw new Error("no trim handle on the text");
		const hy = handle.y + handle.height / 2;
		const hx = handle.x + handle.width / 2;
		await drag(
			page,
			{ x: hx, y: hy },
			{ x: hx + 2.6 * (await pxPerSecond(page)), y: hy },
			{ steps: 20 },
		);
		await c.shot("captions-09");
		await seek(page, 2);
		await page.getByTestId("category-text-auto").click();
		await sleep(1200);
		await c.shot("captions-10");
	},
};

const musicFlow: Flow = {
	name: "music",
	stage: "music",
	steps: [
		"music-01",
		"music-02",
		"music-03",
		"music-04",
		"music-05",
		"music-06",
		"music-07",
		"music-08",
		"music-09",
	],
	async run(c) {
		const { page } = c;
		await videoWithSamples(c);
		await seek(page, 4);
		await page.keyboard.press("Escape");
		await page.getByTestId("rail-audio").click();
		await sleep(1500);
		await away(page);
		await c.shot("music-01");
		let a = await seg(page, "audio");
		await clickSeg(page, a, a.w * 0.65);
		await page.mouse.move(a.x + a.w * 0.65, a.y + a.h / 2);
		await sleep(800);
		await c.shot("music-02");
		await away(page);
		await enter(page, "field-volume", "-6");
		await c.shot("music-03");
		await enter(page, "field-fade_in_us", "2");
		await c.shot("music-04");
		await enter(page, "field-fade_out_us", "2");
		await c.shot("music-05");
		const p = await pxPerSecond(page);
		a = await seg(page, "audio");
		const y = a.y + a.h / 2;
		await drag(page, { x: a.x + a.w - 5, y }, { x: a.x + a.w - 5 - 8 * p, y });
		await away(page);
		await c.shot("music-06");
		await seek(page, 8);
		a = await seg(page, "audio");
		await clickSeg(page, a, a.w * 0.3);
		await away(page);
		await page.getByTestId("split").click();
		await sleep(1200);
		await c.shot("music-07");
		await page.getByTestId("delete").click();
		await sleep(1200);
		await c.shot("music-08");
		a = await seg(page, "audio");
		await drag(page, { x: a.x + a.w * 0.6, y }, { x: a.x + a.w * 0.6 + p, y });
		await away(page);
		await c.shot("music-09");
	},
};

/** The main track's 오디오 파형 크기 (a view setting of this device, not the document): 30, 60 or 100. */
async function waveSize(page: Page, track: string, size: 30 | 60 | 100) {
	await page.getByTestId(`track-menu-${track}`).click();
	await page.getByTestId(`wave-size-${size}`).check();
	await page.keyboard.press("Escape");
	await sleep(900);
}

const waveFlow: Flow = {
	name: "music: waveform",
	stage: "music",
	steps: ["music-12", "music-13", "music-10", "music-11"],
	async run(c) {
		const { page } = c;
		await videoWithSamples(c);
		await seek(page, 4);
		// the video selected by its top, clear of its sound band
		const v = await seg(page, "video");
		await page.mouse.click(v.x + v.w / 2, v.y + 6);
		await away(page);
		await page.getByTestId(`sound-${v.id}`).waitFor();
		await c.shot("music-12");
		// the volume line on the video's band, held lower: the dB shows; Esc puts it back
		const line = await page.getByTestId(`volume-line-${v.id}`).boundingBox();
		if (!line) throw new Error("the video has no volume line");
		const at = { x: line.x + line.width * 0.6, y: line.y + line.height / 2 };
		await drag(page, at, { x: at.x, y: at.y + 10 }, { steps: 8, hold: true });
		await page.getByTestId("volume-db").waitFor();
		await c.shot("music-13");
		await page.keyboard.press("Escape");
		await page.mouse.up();
		await away(page);
		const track = await page.evaluate(
			(id) =>
				document
					.querySelector<HTMLElement>(`.tl-seg[data-segment-id="${id}"]`)
					?.closest<HTMLElement>(".tl-lane")?.dataset.trackId ?? "",
			v.id,
		);
		if (!track) throw new Error("the video has no track");
		await page.getByTestId(`track-menu-${track}`).click();
		await page.getByTestId("wave-size-30").waitFor();
		await sleep(600);
		await c.shot("music-10");
		await page.keyboard.press("Escape");
		await sleep(400);
		await waveSize(page, track, 100);
		await c.shot("music-11");
		// back to the default so the later flows see 30%
		await waveSize(page, track, 30);
	},
};

const exportFlow: Flow = {
	name: "export",
	stage: "export",
	steps: [
		"export-01",
		"export-02",
		"export-03",
		"export-04",
		"export-05",
		"export-06",
		"export-07",
	],
	async run(c) {
		const { page } = c;
		await videoWithSamples(c);
		await seek(page, 4);
		await page.getByTestId("export").click();
		await page.getByTestId("export-dialog").waitFor();
		await sleep(1500);
		await c.shot("export-01");
		const lists = [
			["export-02", "resolution"],
			["export-03", "bitrate"],
			["export-04", "codec"],
			["export-05", "container"],
			["export-06", "fps"],
		] as const;
		for (const [step, field] of lists) {
			await page.getByTestId(`export-${field}`).click();
			await page.getByTestId(`export-${field}-list`).waitFor();
			await sleep(500);
			await c.shot(step);
			await page.keyboard.press("Escape");
			await sleep(300);
		}
		await page.getByTestId("export-audio-fold").click();
		await sleep(500);
		await c.shot("export-07");
		await page.getByTestId("export-cancel").click();
		await sleep(500);
	},
};

const clipFlow: Flow = {
	name: "advanced: clip",
	stage: "advanced",
	steps: [
		"advanced-01",
		"advanced-02",
		"advanced-07",
		"advanced-08",
		"advanced-09",
		"advanced-10",
		"advanced-14",
		"advanced-15",
		"advanced-16",
		"advanced-17",
		"advanced-18",
		"advanced-19",
		"advanced-20",
		"advanced-21",
		"advanced-22",
	],
	async run(c) {
		const { page } = c;
		const tid = (id: string) => page.getByTestId(id);
		const tab = async (t: string) => {
			await tid(`inspector-tab-${t}`).click();
			await sleep(700);
		};
		await videoWithSamples(c, [c.media.video]);
		await clickSeg(page, await seg(page, "video"));
		await away(page);
		// 동영상 > 기본, then 혼합 스크린
		await tab("main");
		await seek(page, 2);
		await c.shot("advanced-01");
		await tid("field-blend").selectOption("screen");
		await sleep(800);
		await tid("inspector-blend").scrollIntoViewIfNeeded();
		await sleep(500);
		await c.shot("advanced-02");
		await tid("field-blend").selectOption("normal");
		await sleep(600);
		// 속도: 표준, 곡선 cards, 사용자 지정 with the middle point dragged up, 속도 효과 플래시
		await tab("speed");
		await tid("speed-mode-normal").click();
		await sleep(400);
		await c.shot("advanced-07");
		await tid("speed-mode-curve").click();
		await sleep(600);
		await c.shot("advanced-08");
		await tid("speed-curve-preset-custom").click();
		await sleep(1200);
		await seek(page, 3);
		const p1 = await tid("speed-point-1").boundingBox();
		if (!p1) throw new Error("the custom curve has no middle point");
		const mid = { x: p1.x + p1.width / 2, y: p1.y + p1.height / 2 };
		await drag(page, mid, { x: mid.x, y: mid.y - 25 });
		await c.shot("advanced-09");
		await tid("speed-curve-preset-none").click();
		await sleep(800);
		await tid("speed-mode-effect").click();
		await sleep(500);
		await tid("speed-effect-flash").click();
		await sleep(1200);
		await seek(page, 3.75);
		await sleep(700);
		await c.shot("advanced-10");
		await tid("speed-effect-reset").click();
		await sleep(800);
		await tid("speed-mode-normal").click();
		await sleep(300);
		await enter(page, "field-speed", "1");
		// 조정: the sections, then four sliders set
		await tab("adjust");
		await seek(page, 2);
		await c.shot("advanced-14");
		for (const [field, value] of [
			["saturation", "25"],
			["temperature", "20"],
			["grain", "40"],
			["vignette", "30"],
		] as const)
			await enter(page, `field-${field}`, value);
		await page.evaluate(() =>
			document
				.querySelector('[data-group="detail"]')
				?.scrollIntoView({ block: "center" }),
		);
		await sleep(1200);
		await c.shot("advanced-15");
		await tid("adjust-reset").click();
		await sleep(800);
		// AI 화풍 with no provider
		await tab("restyle");
		await sleep(800);
		await c.shot("advanced-16");
		// keyframes on 확대: one at 1 s, a second by changing the value at 4 s, the diamond's menu, the value graph,
		// the curve presets, 사인 아웃 applied
		await tab("main");
		await seek(page, 1);
		await tid("kf-scale").click();
		await sleep(1000);
		await c.shot("advanced-17");
		await seek(page, 4);
		await enter(page, "field-scale", "150");
		await c.shot("advanced-18");
		// the mouse at the diamond's box: a locator's right-click can scroll the timeline first, which closes the menu
		const rightClickMark = async () => {
			const box = await page
				.locator('[data-testid^="kf-mark-"]')
				.first()
				.boundingBox();
			if (!box) throw new Error("no keyframe diamond on the clip");
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
				button: "right",
			});
			await tid("kf-menu").waitFor();
		};
		await rightClickMark();
		await sleep(700);
		await c.shot("advanced-19");
		await tid("menu-item-kf-graph-toggle").click();
		await sleep(1200);
		await c.shot("advanced-20");
		await rightClickMark();
		await sleep(600);
		await tid("menu-item-kf-presets-open").click();
		await sleep(900);
		await c.shot("advanced-21");
		await tid("kf-preset-sine_out").click();
		await sleep(1200);
		await tid("kf-presets-close").click();
		await sleep(1100);
		await c.shot("advanced-22");
	},
};

const lookFlow: Flow = {
	name: "advanced: picture look",
	stage: "advanced",
	steps: ["advanced-03", "advanced-04", "advanced-05", "advanced-06"],
	async run(c) {
		const { page } = c;
		const tid = (id: string) => page.getByTestId(id);
		const subtab = async (id: string) => {
			await tid(`inspector-subtab-${id}`).click();
			await sleep(700);
		};
		await videoWithSamples(c, [c.media.video]);
		await clickSeg(page, await seg(page, "video"));
		await away(page);
		await tid("inspector-tab-main").click();
		await subtab("basic");
		// 기본's lower sections: the clip at 70% over a blurred 배경 채우기, 모션 블러 50%
		await enter(page, "field-scale", "70");
		await show(page, "backdrop-blur");
		await tid("backdrop-blur").click();
		await sleep(800);
		await enter(page, "field-motion_blur", "50");
		await show(page, "look-backdrop");
		await sleep(900);
		await c.shot("advanced-03");
		// 배경 제거: 크로마 키 on a picked colour, 세기 40%
		await subtab("background");
		await tid("color-chroma").click();
		await tid("color-hex-chroma").fill("#FF33FF");
		await tid("color-hex-chroma").press("Enter");
		await sleep(600);
		if (await tid("color-panel-chroma").isVisible()) {
			await page.keyboard.press("Escape");
			await sleep(400);
		}
		await enter(page, "field-chroma_strength", "40");
		await show(page, "look-chroma");
		await sleep(900);
		await c.shot("advanced-04");
		// 마스크: the circle card makes a centred half-size mask at once
		await subtab("mask");
		await tid("mask-circle").click();
		await sleep(1200);
		await c.shot("advanced-05");
		await subtab("retouch");
		await tid("retouch-note").waitFor();
		await sleep(600);
		await c.shot("advanced-06");
	},
};

const animationFlow: Flow = {
	name: "advanced: animation",
	stage: "advanced",
	steps: ["advanced-11", "advanced-12", "advanced-13"],
	async run(c) {
		const { page } = c;
		// 조각 애니메이션 on the video
		await videoWithSamples(c, [c.media.video]);
		const v = await seg(page, "video");
		await clickSeg(page, v);
		await away(page);
		await page.getByTestId("inspector-tab-animation").click();
		await sleep(600);
		await c.shot("advanced-11");
		await page.getByTestId("animation-tab-in").click();
		await page.getByTestId("animation-preset-in-rise").click();
		await sleep(1200);
		await seek(page, 0.2);
		await page.getByTestId("field-animation_in_us").scrollIntoViewIfNeeded();
		await sleep(600);
		await c.shot("advanced-12");
		await page.getByTestId("animation-tab-out").click();
		await page.getByTestId("animation-preset-out-shrink").click();
		await sleep(1200);
		await seek(page, v.start + v.dur - 0.2);
		await page.getByTestId("field-animation_out_us").scrollIntoViewIfNeeded();
		await sleep(600);
		await c.shot("advanced-13");
	},
};

const textFlow: Flow = {
	name: "advanced: text",
	stage: "advanced",
	steps: [
		"advanced-28",
		"advanced-29",
		"advanced-30",
		"advanced-31",
		"advanced-27",
		"advanced-32",
		"advanced-34",
		"advanced-33",
		"advanced-35",
	],
	async run(c) {
		const { page } = c;
		// the 글자 tool's advanced features on a blank video
		await newVideo(page);
		await page.getByTestId("rail-text").click();
		await page.getByTestId("add-text").click();
		await page.getByTestId("inspector").waitFor();
		await sleep(900);
		await page.getByTestId("category-text-effects").click();
		await page.getByTestId("text-effect-effect.blue-glow").click();
		await page.getByTestId("card-preview-head").waitFor();
		await sleep(1500);
		await c.shot("advanced-28");
		const before = await page.locator(".tl-seg").count();
		await page.getByTestId("text-effect-effect.blue-glow-add").click();
		await until(
			async () =>
				(await page.locator(".tl-seg").count()) === before + 1 || undefined,
			"the new text",
		);
		await sleep(900);
		await page.locator('[data-field="props.align"]').scrollIntoViewIfNeeded();
		await sleep(900);
		await c.shot("advanced-29");
		await c.shot("advanced-30");
		await page.getByTestId("my-preset-save").scrollIntoViewIfNeeded();
		await page.getByTestId("my-preset-save").click();
		await page.getByTestId("my-preset-status").waitFor();
		await sleep(900);
		await c.shot("advanced-31");
		await page.getByTestId("category-text-mine").click();
		await page.locator('[data-testid^="my-preset-my."]').first().waitFor();
		await sleep(900);
		await c.shot("advanced-27");
		await page.getByTestId("category-text-combos").click();
		await page.getByTestId("text-combos").waitFor();
		await sleep(900);
		await c.shot("advanced-32");
		await c.shot("advanced-34");
		await page.getByTestId("text-combo-combo.headline").click();
		await page.getByTestId("card-preview-head").waitFor();
		await sleep(800);
		await page.getByTestId("text-combo-combo.headline-add").click();
		await page.getByTestId("inspector-subtab-combo").click();
		await page.getByTestId("combo-fields").waitFor();
		await sleep(900);
		await c.shot("advanced-33");
		await page.getByTestId("category-text-auto").click();
		await page.getByTestId("bilingual-language-en").check();
		await page.getByTestId("bilingual-no-model").waitFor();
		await sleep(900);
		await c.shot("advanced-35");
	},
};

/** Right-clicks the page point and waits for the timeline menu. */
async function openMenu(page: Page, x: number, y: number): Promise<void> {
	await page.mouse.click(x, y, { button: "right" });
	await page.getByTestId("context-menu").waitFor();
	await sleep(700);
}

async function closeMenu(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await page.getByTestId("context-menu").waitFor({ state: "hidden" });
	await sleep(400);
}

const menuFlow: Flow = {
	name: "advanced: timeline menu",
	stage: "advanced",
	steps: ["advanced-23", "advanced-24", "advanced-25", "advanced-26"],
	async run(c) {
		const { page } = c;
		// the samples and a 기본 글자 at 0 s, the playhead at 4 s
		await videoWithSamples(c);
		await page.getByTestId("rail-text").click();
		await page.getByTestId("add-text").click();
		await until(
			async () => (await segs(page, "text")).length === 1 || undefined,
			"the text on the timeline",
		);
		await sleep(900);
		await seek(page, 4);
		await away(page);
		const v = await seg(page, "video");
		await openMenu(page, await xAt(page, 4.5), v.y + v.h - 6);
		await c.shot("advanced-23");
		await closeMenu(page);
		// the sound near the window's right edge: the menu is pushed inside
		const a = await seg(page, "audio");
		await openMenu(page, a.x + a.w - 12, a.y + a.h / 2);
		await c.shot("advanced-24");
		await closeMenu(page);
		const t = await seg(page, "text");
		await openMenu(page, t.x + t.w / 2, t.y + t.h / 2);
		await c.shot("advanced-25");
		await closeMenu(page);
		// the text row's empty area at 16 s
		const row = await page.evaluate((id) => {
			const lane = document
				.querySelector(`.tl-seg[data-segment-id="${id}"]`)
				?.closest(".tl-lane")
				?.getBoundingClientRect();
			return lane ? { y: lane.y + lane.height / 2 } : null;
		}, t.id);
		if (!row) throw new Error("the text row has no box");
		await openMenu(page, await xAt(page, 16), row.y);
		await page.getByTestId("menu-item-select").hover();
		await sleep(400);
		await c.shot("advanced-26");
		await closeMenu(page);
	},
};

/** The flows in flow order (verdicts.ts STAGES); a stage's flows in observation order. */
export const FLOWS: readonly Flow[] = [
	importFlow,
	cutFlow,
	captionsFlow,
	musicFlow,
	waveFlow,
	exportFlow,
	clipFlow,
	lookFlow,
	animationFlow,
	menuFlow,
	textFlow,
];
