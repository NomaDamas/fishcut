// The HyperFrames frame group (row 13): canvas, fullscreen (+ 16:9) and product-stage with the explainer
// and motion-graphics styles. frame.apply takes the frame's canvas, subtitles.build lays out two-line subtitles at the
// frame's place (and the aspect's), the style check leaves out what these styles do not judge, and the starter
// compositions copy into a project with fonts and GSAP.
import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { compositionOutline } from "../providers/visual/composition.ts";
import {
	STARTER_FONTS,
	startComposition,
	starterDir,
} from "./composition-start.ts";
import {
	aspectName,
	checkStyle,
	FRAMES,
	findFrame,
	findPreset,
	findStyle,
	frameAspects,
	frameForCanvas,
	startsComposition,
	toUnitY,
} from "./index.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

function refuse(doc: VideoDocument, commands: Command | Command[]): string {
	const r = runner.apply(doc, commands, { actor: "ai" });
	expect(r.ok).toBe(false);
	return JSON.stringify(r.errors);
}

const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("missing");
	return v;
};

// eleven words, measured times 0.4 s apart
const LINES = [
	{ id: "l1", text: "설명 쇼츠는 한 장면에 메시지 하나를 담습니다" },
	{ id: "l2", text: "숫자가 먼저 보이고 자막은 두 줄까지 올라갑니다" },
];
function timed(doc: VideoDocument): VideoDocument {
	let t = 0;
	const times: { word_id: string; start_us: number; end_us: number }[] = [];
	for (const l of doc.script.lines)
		for (const w of l.words) {
			times.push({ word_id: w.id, start_us: t, end_us: t + 350_000 });
			t += 400_000;
		}
	return apply(doc, { type: "script.set_word_times", params: { times } });
}

function started(frame: string, aspect?: string): VideoDocument {
	return timed(
		apply(createDocument({ name: frame }), [
			{
				type: "frame.apply",
				params: { frame, ...(aspect ? { aspect } : {}) },
			},
			{ type: "script.set", params: { lines: LINES } },
		]),
	);
}

const subtitles = (doc: VideoDocument) =>
	doc.tracks.find((t) => t.id === "trk_subtitle")?.segments ?? [];

describe("HyperFrames frames", () => {
	test("frame.apply takes the frame's canvas: product-stage is 60 fps, the others keep 1080x1920 at 30", () => {
		const ps = apply(createDocument({ name: "ps" }), {
			type: "frame.apply",
			params: { frame: "product-stage" },
		});
		expect(ps.canvas).toEqual({
			width: 1080,
			height: 1920,
			fps: { num: 60, den: 1 },
		});
		expect(validateDocument(ps, kinds)).toEqual([]);
		const blank = createDocument({ name: "c" });
		const canvas = apply(blank, {
			type: "frame.apply",
			params: { frame: "canvas" },
		});
		// the same canvas stays the same object (no document-level change in the history entry)
		expect(canvas.canvas).toBe(blank.canvas);
		expect(canvas.tracks.map((t) => t.id)).toEqual([
			"trk_screen",
			"trk_subtitle",
			"trk_narration",
			"trk_bgm",
			"trk_sfx",
		]);
	});

	test("fullscreen --aspect 16:9 makes a 1920x1080 document; other frames and shapes are refused", () => {
		const fs = must(findFrame("fullscreen"));
		expect(frameAspects(fs)).toEqual(["9:16", "16:9"]);
		const wide = apply(createDocument({ name: "w" }), {
			type: "frame.apply",
			params: { frame: "fullscreen", aspect: "16:9" },
		});
		expect(wide.canvas).toEqual({
			width: 1920,
			height: 1080,
			fps: { num: 30, den: 1 },
		});
		expect(aspectName(wide.canvas)).toBe("16:9");
		expect(validateDocument(wide, kinds)).toEqual([]);
		// asking for the frame's own shape is the same as not asking
		const tall = apply(createDocument({ name: "t" }), {
			type: "frame.apply",
			params: { frame: "fullscreen", aspect: "9:16" },
		});
		expect(tall.canvas.width).toBe(1080);
		expect(
			refuse(createDocument({ name: "x" }), {
				type: "frame.apply",
				params: { frame: "canvas", aspect: "16:9" },
			}),
		).toContain('frame \\"canvas\\" takes 9:16');
		expect(
			refuse(createDocument({ name: "x" }), {
				type: "frame.apply",
				params: { frame: "fullscreen", aspect: "4:3" },
			}),
		).toContain("9:16, 16:9");
	});

	test("subtitles.build: two-line chunks of at most 6 words at the frame's place, and the 16:9 place and preset", () => {
		const explainer = must(findStyle("explainer"));
		for (const id of ["canvas", "fullscreen"]) {
			const frame = must(findFrame(id));
			const doc = apply(started(id), {
				type: "subtitles.build",
				params: { frame: id, style: "explainer" },
			});
			const subs = subtitles(doc);
			expect(subs.length).toBeGreaterThan(1);
			for (const s of subs) {
				const asset = must(doc.assets.find((a) => a.id === s.asset_id));
				expect(String(asset.props.text).split(" ").length).toBeLessThanOrEqual(
					must(explainer.numeric.subtitle).max_words,
				);
				expect(asset.props.style_preset).toBe(must(frame.subtitle).preset);
				expect(s.props.y).toBeCloseTo(
					toUnitY(frame, must(frame.regions.subtitle).center_y),
					5,
				);
			}
		}
		const wide = apply(started("fullscreen", "16:9"), {
			type: "subtitles.build",
			params: { frame: "fullscreen", style: "explainer" },
		});
		const fs = frameForCanvas(must(findFrame("fullscreen")), wide.canvas);
		expect(fs.canvas.width).toBe(1920);
		for (const s of subtitles(wide)) {
			const asset = must(wide.assets.find((a) => a.id === s.asset_id));
			expect(asset.props.style_preset).toBe("fullscreen.subtitle.wide");
			expect(asset.props.font_size).toBe(64);
			// y 790~990 of 1080 -> centre 890
			expect(s.props.y).toBeCloseTo((890 / 1080) * 2 - 1, 5);
		}
		expect(validateDocument(wide, kinds)).toEqual([]);
		// product-stage has no subtitles; the frames have no title lines
		expect(
			refuse(started("product-stage"), {
				type: "subtitles.build",
				params: { frame: "product-stage" },
			}),
		).toContain("has no subtitles");
		expect(
			refuse(started("canvas"), {
				type: "frame.set_title",
				params: { frame: "canvas", lines: ["제목"] },
			}),
		).toContain("has no title lines");
	});

	test("explainer fits canvas and fullscreen, what-if and hey-claude (row 15); motion-graphics only product-stage", () => {
		const ok = (frame: string, style: string) =>
			runner.apply(
				started(frame),
				{ type: "subtitles.build", params: { frame, style } },
				{ actor: "ai" },
			).ok;
		expect(ok("fullscreen", "explainer")).toBe(true);
		expect(ok("fullscreen", "what-if")).toBe(true);
		expect(ok("fullscreen", "hey-claude")).toBe(true);
		expect(ok("canvas", "what-if")).toBe(false);
		expect(ok("canvas", "motion-graphics")).toBe(false);
		expect(ok("letterbox", "explainer")).toBe(false);
	});

	test("style check: no title, card or screen-state items on these frames (the screen gap is judged); motion-graphics needs no narration or subtitles", () => {
		const explainer = must(findStyle("explainer"));
		const canvas = must(findFrame("canvas"));
		let doc = apply(started("canvas"), {
			type: "subtitles.build",
			params: { frame: "canvas", style: "explainer" },
		});
		const ids = checkStyle(doc, explainer, canvas).checks.map((c) => c.id);
		expect(ids).toEqual([
			"duration",
			"screen_gap",
			"subtitle_words",
			"subtitle_chars",
			"subtitle_avg",
			"narration",
			"sfx",
			"bgm",
			"timing_measured",
		]);
		const mg = must(findStyle("motion-graphics"));
		const ps = must(findFrame("product-stage"));
		doc = started("product-stage");
		const report = checkStyle(doc, mg, ps);
		expect(report.checks.map((c) => c.id)).toEqual([
			"duration",
			"screen_gap",
			"sfx",
			"bgm",
			"timing_measured",
		]);
		// two-line subtitles: a chunk wider than one line but within two passes the width the check reads
		const box = must(canvas.regions.subtitle);
		expect(box.lines).toBe(2);
	});

	test("every starter composition declares the frame's size and frame rate, and starts into a project", () => {
		const work = mkdtempSync(join(tmpdir(), "fc-start-"));
		try {
			const fonts = join(work, "fonts");
			mkdirSync(fonts);
			for (const f of STARTER_FONTS) writeFileSync(join(fonts, f), f);
			const gsap = join(work, "gsap.min.js");
			writeFileSync(gsap, "/* gsap */");
			const withComposition = FRAMES.filter((f) => startsComposition(f));
			expect(withComposition.map((f) => f.id).sort()).toEqual([
				"canvas",
				"product-stage",
			]);
			for (const frame of withComposition) {
				const entry = must(frame.composition).entry;
				const outline = compositionOutline(
					readFileSync(join(starterDir(frame), entry), "utf8"),
				);
				expect([outline.w, outline.h]).toEqual([
					frame.canvas.width,
					frame.canvas.height,
				]);
				expect(outline.fps).toBe(frame.canvas.fps.num / frame.canvas.fps.den);
				// the document owns the sound: no mix in the starter
				expect(
					readFileSync(join(starterDir(frame), entry), "utf8"),
				).not.toContain("<audio");
				const dest = join(work, frame.id, "hf");
				const done = startComposition({
					frame,
					dest,
					title: 'A <b>"제목"</b>',
					id: "260101-새-영상",
					fontsDir: fonts,
					gsapFile: gsap,
				});
				expect(done.files).toContain("assets/vendor/gsap.min.js");
				expect(done.files).toContain("assets/fonts/Pretendard-ExtraBold.otf");
				const html = readFileSync(join(dest, entry), "utf8");
				expect(html).not.toContain("{{");
				expect(html).toContain("A &lt;b&gt;&quot;제목&quot;&lt;/b&gt;");
				const meta = JSON.parse(readFileSync(join(dest, "meta.json"), "utf8"));
				expect(meta.id).toBe("260101-새-영상");
				expect(() =>
					startComposition({
						frame,
						dest,
						title: "again",
						id: "x",
						fontsDir: fonts,
						gsapFile: gsap,
					}),
				).toThrow("already exists");
			}
			expect(() =>
				startComposition({
					frame: must(findFrame("canvas")),
					dest: join(work, "nofonts"),
					title: "t",
					id: "t",
					fontsDir: join(work, "none"),
					gsapFile: gsap,
				}),
			).toThrow("fonts missing");
			expect(existsSync(join(work, "nofonts"))).toBe(false);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});

	test("the subtitle presets are real text styles", () => {
		for (const id of [
			"canvas.subtitle",
			"fullscreen.subtitle",
			"fullscreen.subtitle.wide",
		])
			expect(findPreset(id)?.props.font_family).toBe("Pretendard");
	});
});
