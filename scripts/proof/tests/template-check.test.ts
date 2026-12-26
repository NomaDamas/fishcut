// AC-9 (templates): catalog and manifest rules on small synthetic inputs, word times, and the frame comparison
// against a reference on the deterministic sample (fixtures/make-sample.sh): a sample that matches passes, a
// reference one frame off (the broken control) fails, and the measurement gives the same numbers twice.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	createDocument,
	type Segment,
	type Track,
} from "../../../packages/core/document/index.ts";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import {
	type Frame,
	findFrame,
} from "../../../packages/core/templates/index.ts";
import { frameDiff } from "../lib/frame-diff.ts";
import {
	type Catalog,
	catalogPairs,
	catalogProblems,
	checkCurrentNoise,
	checkReferenceParity,
	currentComposition,
	defaultTitle,
	documentChanges,
	type ExpectedCatalog,
	frameIndex,
	frameSet,
	libraryFile,
	libraryFileOf,
	loadLimits,
	loadManifest,
	MANIFEST_FILE,
	type Manifest,
	type ManifestPair,
	manifestProblems,
	otherStyleFrames,
	parseCatalog,
	pool,
	type ReferenceFrame,
	referenceChanges,
	referenceCueAnchor,
	referenceScreens,
	screenId,
	stableFrames,
	strip,
	stripTimes,
	summarize,
	wordTimes,
} from "../lib/template-check.ts";
import { cleanTemps, MAKE_SAMPLE, sh, tempDir } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanTemps);

const FIXTURES = dirname(MANIFEST_FILE);
const manifest = loadManifest(MANIFEST_FILE);
const LIMITS = loadLimits();

const WANT: ExpectedCatalog = {
	frames: ["letterbox", "canvas"],
	styles: ["dev-demo", "explainer"],
};

describe("AC-9 catalog", () => {
	test("the answer of `templates list`: frames and styles, each style with its frames; other shapes fail", () => {
		const c = parseCatalog({
			ok: true,
			frames: [{ id: "letterbox" }, { id: "canvas" }],
			styles: [
				{ id: "dev-demo", frames: ["letterbox"] },
				{ id: "explainer", frames: ["canvas", "fullscreen"] },
			],
		});
		expect(c.frames).toEqual(["letterbox", "canvas"]);
		expect(catalogPairs(c)).toEqual([
			"dev-demo--letterbox",
			"explainer--canvas",
			"explainer--fullscreen",
		]);
		expect(() => parseCatalog({ ok: true, frames: [] })).toThrow(
			"the lists frames and styles",
		);
		// a script style list under another key is not read (no old names, #1020)
		expect(() =>
			parseCatalog({
				ok: true,
				frames: [{ id: "letterbox" }],
				scripts: [{ id: "dev-demo", frames: ["letterbox"] }],
			}),
		).toThrow("found ok, frames, scripts");
	});

	test("sample: a full catalog has no problems; control: a missing frame and style are named", () => {
		const full: Catalog = {
			frames: ["letterbox", "canvas"],
			styles: [
				{ id: "dev-demo", frames: ["letterbox"] },
				{ id: "explainer", frames: ["canvas"] },
			],
		};
		expect(catalogProblems(full, WANT)).toEqual([]);
		const short: Catalog = {
			...full,
			frames: ["letterbox"],
			styles: [{ id: "dev-demo", frames: ["letterbox"] }],
		};
		expect(catalogProblems(short, WANT)).toEqual([
			"the current catalog lacks 1/2 frames (canvas)",
			"the current catalog lacks 1/2 script styles (explainer)",
		]);
	});
});

function pair(
	style: string,
	frame: string,
	over: Partial<ManifestPair> = {},
): ManifestPair {
	return {
		id: `${style}--${frame}`,
		style,
		frame,
		engine: "ffmpeg",
		project: `${style}--${frame}/project`,
		status: "ok",
		error: null,
		narration: `${style}--${frame}/narration.flac`,
		lines: [{ text: "한 줄", start_s: 0, end_s: 1 }],
		reference: {
			width: 1080,
			height: 1920,
			fps: 30,
			duration_s: 1,
			has_audio: true,
			true_peak_dbtp: -2,
			mp4_sha256: "x",
			scale: 0.5,
			frames: [{ t: 0.5, png: "a.png", sha256: "x", why: "even" }],
		},
		...over,
	};
}

describe("AC-9 manifest", () => {
	const catalog: Catalog = {
		frames: ["letterbox", "canvas"],
		styles: [
			{ id: "dev-demo", frames: ["letterbox"] },
			{ id: "explainer", frames: ["canvas"] },
		],
	};
	const manifest = (pairs: ManifestPair[]): Manifest => ({
		schema: 1,
		captured_with: { git: "x", ffmpeg: "9", date: "2026-11-09" },
		pairs,
	});

	test("sample: every pair ok, every frame and style covered, pairs = catalog pairs", () => {
		expect(
			manifestProblems(
				manifest([pair("dev-demo", "letterbox"), pair("explainer", "canvas")]),
				WANT,
				catalog,
			),
		).toEqual([]);
	});

	test("control: a failed reference render is named; coverage and catalog disagreements are named", () => {
		const m = manifest([
			pair("dev-demo", "letterbox", {
				status: "reference-render-failed",
				error: "renderer crashed",
			}),
			pair("explainer", "fullscreen"),
		]);
		expect(manifestProblems(m, WANT, catalog)).toEqual([
			"pair dev-demo--letterbox: the reference render failed (reference-render-failed: renderer crashed)",
			"no manifest pair uses frames canvas",
			"catalog pairs without a reference: explainer--canvas",
			"manifest pairs the catalog does not declare: explainer--fullscreen",
		]);
	});

	test("control: a narrated pair with no script lines is named; a pair with no narration needs none", () => {
		expect(
			manifestProblems(
				manifest([
					pair("dev-demo", "letterbox", { lines: [] }),
					pair("explainer", "canvas", { narration: null, lines: [] }),
				]),
				WANT,
				catalog,
			),
		).toEqual(["pair dev-demo--letterbox: no script lines"]);
	});

	test("a sample pair (a style with no reference render) needs its sample and no reference; the catalog must still declare it", () => {
		const withSample = catalog.styles.concat({
			id: "tap-skit",
			frames: ["fullscreen-top-text"],
		});
		const wide: Catalog = {
			frames: [...catalog.frames, "fullscreen-top-text"],
			styles: withSample,
		};
		const sample = pair("tap-skit", "fullscreen-top-text", {
			status: "sample",
			narration: null,
			lines: [],
			reference: undefined,
			sample: {
				duration_s: 9.6,
				screen: { ffmpeg: ["-f", "lavfi", "-i", "color=c=black:s=1080x1920"] },
				top_text: "위 고정 글",
				why: "no reference render",
			},
		});
		const pairs = [
			pair("dev-demo", "letterbox"),
			pair("explainer", "canvas"),
			sample,
		];
		expect(manifestProblems(manifest(pairs), WANT, wide)).toEqual([]);
		// without the sample the pair cannot be built; the missing reference is not the problem
		const bare = { ...sample, sample: undefined };
		expect(
			manifestProblems(
				manifest([pairs[0] as ManifestPair, pairs[1] as ManifestPair, bare]),
				WANT,
				wide,
			),
		).toEqual([
			"pair tap-skit--fullscreen-top-text: a sample pair needs its sample (the screen picture and its length)",
		]);
		// the catalog still has to declare it, like every other pair
		expect(manifestProblems(manifest(pairs), WANT, catalog)).toEqual([
			"manifest pairs the catalog does not declare: tap-skit--fullscreen-top-text",
		]);
	});

	test("summary: all ok, or the first failure with catalog problems first", () => {
		const ok = { id: "a", ok: true, problems: [], line: "", seconds: 1 };
		const bad = {
			id: "b",
			ok: false,
			problems: ["export failed"],
			line: "",
			seconds: 1,
		};
		expect(summarize([], [], [ok], 1).ok).toBe(true);
		expect(summarize([], [], [ok, bad], 2).line).toBe(
			"1/2 pairs ok; first failure: b: export failed",
		);
		expect(
			summarize(["the current catalog lacks 6/7 frames (x)"], [], [ok, bad], 2)
				.line,
		).toBe(
			"1/2 pairs ok; first failure: the current catalog lacks 6/7 frames (x)",
		);
		expect(summarize(["no reference manifest at m"], [], [], 0)).toEqual({
			ok: false,
			line: "no pairs checked; first failure: no reference manifest at m",
		});
	});
});

describe("AC-9 building blocks", () => {
	test("word times spread each line over its words by length, or take the given words", () => {
		expect(
			wordTimes([
				{ text: "가 나다", start_s: 1, end_s: 1.3 },
				{
					text: "라 마",
					start_s: 2,
					end_s: 3,
					words: [
						{ text: "라", start_s: 2, end_s: 2.2 },
						{ text: "마", start_s: 2.5, end_s: 3 },
					],
				},
			]),
		).toEqual([
			{ word_id: "l1.w1", start_us: 1_000_000, end_us: 1_100_000 },
			{ word_id: "l1.w2", start_us: 1_100_000, end_us: 1_300_000 },
			{ word_id: "l2.w1", start_us: 2_000_000, end_us: 2_200_000 },
			{ word_id: "l2.w2", start_us: 2_500_000, end_us: 3_000_000 },
		]);
	});

	test("library: a library-relative path or id is found in the first folder that has the file", () => {
		const dir = tempDir();
		const worktree = join(dir, "worktree/library");
		const main = join(dir, "main/library");
		// the worktree has the index but not the git-ignored sound; the main checkout has both
		for (const lib of [worktree, main]) {
			mkdirSync(join(lib, "audio/bgm"), { recursive: true });
			writeFileSync(
				join(lib, "audio/index.jsonl"),
				`${JSON.stringify({ id: "bgm_009", path: "audio/bgm/009.mp3" })}\n${JSON.stringify({ id: "bgm_0099", path: "audio/bgm/0099.mp3" })}\n`,
			);
		}
		writeFileSync(join(main, "audio/bgm/009.mp3"), "x");
		expect(libraryFile("audio/bgm/009.mp3", [worktree, main])).toBe(
			join(main, "audio/bgm/009.mp3"),
		);
		expect(libraryFileOf("bgm_009", [worktree, main])).toBe(
			join(main, "audio/bgm/009.mp3"),
		);
		// control: an id that only prefixes another, and a file nobody has
		expect(libraryFileOf("bgm_00", [worktree, main])).toBeNull();
		expect(libraryFileOf("bgm_0099", [worktree, main])).toBeNull();
		expect(libraryFile("audio/bgm/none.mp3", [worktree, main])).toBeNull();
	});

	test("reference screens: the image events of scenes.json at seg:<line>, in line order", () => {
		const dev = manifest.pairs.find(
			(x) => x.id === "dev-demo--letterbox",
		) as ManifestPair;
		const screens = referenceScreens(dev, FIXTURES);
		expect(screens.map((s) => s.line)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
		]);
		expect(screens[0]?.file).toBe(
			join(FIXTURES, "dev-demo--letterbox/project/assets/visual/s1.png"),
		);
		// a pair without scenes.json has none
		expect(referenceScreens(pair("x", "y"), FIXTURES)).toEqual([]);
	});

	test("reference screens: a second picture at seg:<line>+<s> starts at the line's word nearest that time (#1040)", () => {
		const dir = tempDir("fc-ac9-split.");
		const project = join(dir, "x--y/project");
		mkdirSync(join(project, "assets/visual"), { recursive: true });
		for (const f of ["s1.png", "s1b.png"])
			writeFileSync(join(project, "assets/visual", f), "");
		writeFileSync(
			join(project, "scenes.json"),
			JSON.stringify({
				events: [
					{ at: "seg:1", kind: "image", src: "assets/visual/s1.png" },
					{ at: "seg:1+1.2", kind: "image", src: "assets/visual/s1b.png" },
				],
			}),
		);
		const p = pair("x", "y", {
			lines: [
				{ text: "제목", start_s: 0, end_s: 1 },
				{
					text: "가 나 다",
					start_s: 1,
					end_s: 3,
					words: [
						{ text: "가", start_s: 1.03, end_s: 1.5 },
						{ text: "나", start_s: 1.6, end_s: 2.1 },
						{ text: "다", start_s: 2.21, end_s: 2.9 },
					],
				},
			],
		});
		const screens = referenceScreens(p, dir);
		expect(screens.map((s) => [s.line, s.word])).toEqual([
			[1, 1],
			[1, 3],
		]);
		expect(screens.map(screenId)).toEqual(["screen_l2", "screen_l2_w3"]);
	});

	test("reference HyperFrames composition for current: captions emptied, mix audio dropped, the frame's fps on the root", () => {
		const canvas = findFrame("canvas") as Frame;
		const stage = findFrame("product-stage") as Frame;
		for (const [id, frame] of [
			["explainer--canvas", canvas],
			["motion-graphics--product-stage", stage],
		] as const) {
			const dir = tempDir(`fc-ac9-hf-${id}-`);
			cpSync(join(FIXTURES, id, "project/hf"), dir, { recursive: true });
			const before = readFileSync(join(dir, "index.html"), "utf8");
			expect(before).toContain('<audio id="mix"');
			currentComposition(dir, frame);
			const html = readFileSync(join(dir, "index.html"), "utf8");
			expect(html).not.toContain("<audio");
			// only the audio element goes: the scenes stay byte for byte
			expect(html.replace(/\s+/g, "")).toBe(
				before
					.replace(/<audio\b[^>]*id="mix"[^>]*>\s*<\/audio>/g, "")
					.replace(
						frame === stage ? 'data-composition-id="main"' : "\u0000",
						frame === stage
							? 'data-composition-id="main" data-fps="60"'
							: "\u0000",
					)
					.replace(/\s+/g, ""),
			);
			if (frame === canvas) {
				const tl = readFileSync(join(dir, "data/timeline.js"), "utf8");
				const parsed = JSON.parse(
					tl.slice(tl.indexOf("{"), tl.lastIndexOf("}") + 1),
				);
				expect(parsed.captions.lines).toEqual([]);
				expect(parsed.scenes.map((x: { id: string }) => x.id)).toEqual([
					"hook",
					"steps",
					"cmd",
					"end",
				]);
			}
			// running it again changes nothing
			currentComposition(dir, frame);
			expect(readFileSync(join(dir, "index.html"), "utf8")).toBe(html);
		}
	});

	test("default title: the first line split near its middle", () => {
		expect(defaultTitle("터미널 한 줄로 쇼츠 만들기")).toEqual([
			"터미널 한 줄로",
			"쇼츠 만들기",
		]);
		expect(defaultTitle("하나")).toEqual(["하나"]);
	});

	test("reference cues become word anchors: the diagram pair's cues land on its manifest word times", () => {
		const diagram = manifest.pairs.find((p) => p.id === "diagram--manim-dark");
		if (!diagram) throw new Error("no diagram--manim-dark pair");
		const ids = diagram.lines.map((_, i) => `L${i + 1}`);
		// script/cues.json of the pair: rate L1:99%, grow L1:hundred, result L2:37%. reference build/cues.json has 0.32, 1.375,
		// 2.643; the manifest words put "hundred" at 1.38, 5 ms later and in the same frame (41 at 30 fps)
		const at = (expr: string) => {
			const a = referenceCueAnchor(expr, ids, diagram.lines);
			const [line, word] = a.word_id.slice(1).split(".w").map(Number);
			const w =
				diagram.lines[(line as number) - 1]?.words?.[(word as number) - 1];
			return (
				Math.round(
					((a.edge === "start" ? w?.start_s : w?.end_s) ?? Number.NaN) * 1e6,
				) + a.offset_us
			);
		};
		expect(at("L1:99%")).toBe(320_000);
		expect(at("L1:hundred")).toBe(1_380_000);
		expect(at("L2:37%")).toBe(2_643_000);
		expect(referenceCueAnchor("L2:37% - 0.2", ids, diagram.lines)).toEqual({
			word_id: "l2.w2",
			edge: "start",
			offset_us: -200_000,
		});
		expect(referenceCueAnchor("L1:of|end", ids, diagram.lines)).toEqual({
			word_id: "l1.w3",
			edge: "end",
			offset_us: 0,
		});
		for (const bad of ["12.5", "@hook", "L99:x", "L1:nope"])
			expect(() => referenceCueAnchor(bad, ids, diagram.lines)).toThrow();
	});

	test("frame index of a rounded manifest time is the frame row 0 picked", () => {
		for (let k = 0; k < 300; k++)
			expect(frameIndex(Math.round((k / 30) * 1e4) / 1e4, 30)).toBe(k);
	});

	test("pool keeps the order and never runs more than `jobs` at once", async () => {
		let running = 0;
		let most = 0;
		const out = await pool([5, 1, 4, 2, 3], 2, async (n) => {
			running++;
			most = Math.max(most, running);
			await Bun.sleep(n * 5);
			running--;
			return n * 10;
		});
		expect(out).toEqual([50, 10, 40, 20, 30]);
		expect(most).toBe(2);
	});
});

describe("AC-9 stable frames", () => {
	const seg = (
		id: string,
		at: number,
		dur: number,
		extra: Partial<Segment> = {},
	): Segment => ({
		id,
		kind: "text",
		asset_id: "m",
		at_us: at,
		duration_us: dur,
		timing: "measured",
		props: {},
		...extra,
	});
	const track = (id: string, segments: Segment[], hidden = false): Track => ({
		id,
		type: "visual",
		name: id,
		layer: 0,
		muted: false,
		hidden,
		locked: false,
		segments,
	});

	test("document changes: visible visual segment edges, and the spans of segments with keyframes", () => {
		const doc = {
			...createDocument({ name: "t" }),
			tracks: [
				track("trk_card", [
					seg("card", 0, 2_000_000, {
						keyframes: {
							scale: [
								{ at_us: 0, value: 0.35, interp: "linear" },
								{ at_us: 250_000, value: 1, interp: "linear" },
							],
						},
					}),
				]),
				track("trk_sub", [
					seg("a", 2_000_000, 1_000_000),
					seg("b", 3_000_000, 500_000),
				]),
				track("trk_hidden", [seg("h", 1_234_000, 100_000)], true),
			],
		};
		expect(documentChanges(doc)).toEqual({
			times: [0, 2, 3, 3.5],
			moving: [[0, 2]],
		});
	});

	test("reference changes: line edges, first word start, last word end, the reference title card's end", () => {
		const p = pair("dev-demo", "letterbox", {
			lines: [
				{
					text: "가 나",
					start_s: 0,
					end_s: 1.2,
					words: [
						{ text: "가", start_s: 0.1, end_s: 0.5 },
						{ text: "나", start_s: 0.6, end_s: 1.1 },
					],
				},
				{ text: "다", start_s: 1.3, end_s: 2 },
			],
		});
		expect(referenceChanges(p)).toEqual([0, 0.1, 1.1, 1.2, 1.3, 2]);
		// the committed dev-demo fixture has a reference title card of 1.748 s
		const dev = manifest.pairs.find((x) => x.id === "dev-demo--letterbox");
		expect(referenceChanges(dev as ManifestPair, FIXTURES)).toContain(1.748);
	});

	test("sample: frames >= 3 frames from every change stay; control: frames 2 frames off a change or inside a moving span go", () => {
		const f = (t: number): ReferenceFrame => ({
			t,
			png: `${t}.png`,
			sha256: "x",
			why: "even",
		});
		const frames = [0.5, 1.9333, 2.1, 2.0667, 3.2, 4.5].map(f);
		const kept = stableFrames(
			frames,
			{ times: [2, 3.3], moving: [[4, 5]] },
			30,
			3,
		);
		// 1.9333 and 2.0667 are 2 frames from 2.0; 2.1 is exactly 3 frames; 3.2 is 3 frames from 3.3; 4.5 moves
		expect(kept.map((x) => x.t)).toEqual([0.5, 2.1, 3.2]);
		// 0.5 is 3 frames after the end of a moving span at 0.4, so it stays; at 0.45 it would not
		expect(
			stableFrames(frames, { times: [], moving: [[0, 0.4]] }, 30, 3)[0]?.t,
		).toBe(0.5);
		expect(
			stableFrames([f(0.45)], { times: [], moving: [[0, 0.4]] }, 30, 3),
		).toEqual([]);
	});

	test("the other-style control: a pair of the same frame and another style, its reference frame nearest each time", () => {
		const dev = manifest.pairs.find((x) => x.id === "dev-demo--letterbox");
		const o = otherStyleFrames(
			dev as ManifestPair,
			manifest.pairs,
			[0, 6.4],
			FIXTURES,
		);
		expect(o?.id).toBe("fact-narration--letterbox");
		const other = manifest.pairs.find((x) => x.id === o?.id) as ManifestPair;
		const nearest = (t: number) =>
			(other.reference as NonNullable<ManifestPair["reference"]>).frames.reduce(
				(a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a),
			).png;
		expect(o?.pngs).toEqual([0, 6.4].map((t) => join(FIXTURES, nearest(t))));
	});

	test("the limits come from the data file", () => {
		expect(LIMITS).toMatchObject({
			guard_frames: 3,
			min_stable_frames: 3,
			reference: { max_mean_abs: 13, min_ssim: 0.85 },
		});
	});
});

describe("AC-9 reference parity at stable frames (committed references)", () => {
	// dev-demo--letterbox's committed reference frames are the reference side; a lossy copy of them stands in for a current
	// export of the same layout; fact-narration--letterbox (same frame, other style) is the broken control
	const dev = () =>
		manifest.pairs.find((x) => x.id === "dev-demo--letterbox") as ManifestPair;
	let dir = "";
	let times: number[] = [];
	let reference: string[] = [];
	let lossy: string[] = [];
	beforeAll(async () => {
		dir = tempDir();
		const stable = stableFrames(
			(dev().reference as NonNullable<ManifestPair["reference"]>).frames,
			{ times: referenceChanges(dev(), FIXTURES), moving: [] },
			30,
			LIMITS.guard_frames,
		);
		times = stable.map((f) => f.t);
		reference = stable.map((f) => join(FIXTURES, f.png));
		lossy = [];
		for (const [k, png] of reference.entries()) {
			const out = join(dir, `lossy-${k}.jpg`);
			expect(
				(await sh([FFMPEG, "-v", "error", "-y", "-i", png, "-q:v", "8", out]))
					.code,
			).toBe(0);
			lossy.push(out);
		}
	});

	test("sample: a current export of the same layout is inside, the other style's reference is outside", async () => {
		expect(times.length).toBeGreaterThanOrEqual(LIMITS.min_stable_frames);
		const r = await checkReferenceParity({
			times,
			reference,
			exports: [lossy, lossy],
			otherStyle: otherStyleFrames(dev(), manifest.pairs, times, FIXTURES),
			limits: LIMITS,
			work: join(dir, "a"),
		});
		expect(r.problems).toEqual([]);
		expect(r.ok).toBe(true);
		const ctl = r.pairs.find((p) => p.role === "control");
		expect(ctl?.within).toBe(false);
		console.error(`AC-9 reference parity sample: ${r.line}`);
	});

	test("control: an export that looks like another style fails, and so do too few stable frames", async () => {
		const other = otherStyleFrames(dev(), manifest.pairs, times, FIXTURES) as {
			id: string;
			pngs: string[];
		};
		const r = await checkReferenceParity({
			times,
			reference,
			exports: [other.pngs],
			otherStyle: other,
			limits: LIMITS,
			work: join(dir, "b"),
		});
		expect(r.ok).toBe(false);
		expect(r.problems[0]).toStartWith(
			"frames differ from the reference at stable frames (current-export-1)",
		);
		const few = await checkReferenceParity({
			times: times.slice(0, 2),
			reference: reference.slice(0, 2),
			exports: [lossy.slice(0, 2)],
			otherStyle: null,
			limits: LIMITS,
			work: join(dir, "c"),
		});
		expect(few.problems).toEqual([
			"only 2 stable reference frames (>= 3 frames from every change), need 3",
			"no other style's reference to use as the broken control",
		]);
	});
});

describe("AC-9 current noise (deterministic sample)", () => {
	// testsrc2 180x320, 30 fps, 1 s: h264 stands in for the current export
	const times = [0.1, 0.3667, 0.5, 0.9];
	let dir = "";
	const v: Record<string, string> = {};
	beforeAll(async () => {
		dir = tempDir();
		for (const variant of ["lossless", "h264", "shift-time", "shift-px"]) {
			v[variant] = join(dir, `${variant}.mkv`);
			expect(
				(await sh(["bash", MAKE_SAMPLE, variant, v[variant] as string])).code,
			).toBe(0);
		}
	});
	// the reference was captured at scale 0.5, like row 0's
	const set = (name: string, video: string) =>
		frameSet(video, times, 30, 90, 160, join(dir, `set-${name}`));

	test("frame sets pick frame k by index and strips read back frame k at k seconds", async () => {
		const a = await set("lossless", v.lossless as string);
		expect(a).toHaveLength(4);
		const s = await strip(a, join(dir, "strip.mkv"));
		for (const [k, png] of a.entries()) {
			const d = await frameDiff(png, s, [stripTimes(4)[k] as number]);
			expect(d.summary.minPsnr).toBe(100);
		}
		// the time 0.3667 (frame 11 rounded up) reads frame 11, not 12
		const at11 = await frameSet(
			v.lossless as string,
			[11 / 30],
			30,
			90,
			160,
			join(dir, "k11"),
		);
		expect(
			(await frameDiff(a[1] as string, at11[0] as string, [0])).summary.minPsnr,
		).toBe(100);
	});

	async function measure(second: string, tag: string) {
		return checkCurrentNoise({
			exports: [
				await set(`e1-${tag}`, v.h264 as string),
				await set(`e2-${tag}`, second),
			],
			controls: {
				late: await set(`late-${tag}`, v["shift-time"] as string),
				shift: await set(`shift-${tag}`, v["shift-px"] as string),
			},
			work: join(dir, `cmp-${tag}`),
		});
	}

	test("sample: the export twice sets the tolerance, the one-frame-late and 2 px exports fall outside, twice the same", async () => {
		const first = await measure(v.h264 as string, "a");
		expect(first.problems).toEqual([]);
		expect(first.ok).toBe(true);
		expect(first.report.acceptedControls).toEqual([]);
		expect(
			first.report.pairs
				.filter((p) => p.role === "control")
				.map((p) => [p.name, p.withinTolerance]),
		).toEqual([
			["export#1 vs late#1", false],
			["export#1 vs shift#1", false],
		]);
		expect(first.report.tolerance.minPsnr).toBeGreaterThanOrEqual(30);
		// measured twice: the same numbers
		const second = await measure(v.h264 as string, "b");
		expect(second.report.tolerance).toEqual(first.report.tolerance);
		expect(second.report.pairs.map((p) => p.summary)).toEqual(
			first.report.pairs.map((p) => p.summary),
		);
		console.error(`AC-9 current noise sample: ${first.line}`);
	});

	test("control: an export that is not the same twice (second one frame late) is looser than the floor, so the pair fails", async () => {
		const r = await measure(v["shift-time"] as string, "c");
		expect(r.ok).toBe(false);
		expect(r.problems[0]).toStartWith(
			"the current export is not the same twice: min PSNR",
		);
		expect(r.problems[0]).toContain("looser than the 30 dB floor");
	});
});
