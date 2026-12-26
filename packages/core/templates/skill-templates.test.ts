import { afterEach, expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	parseDocument,
	serializeDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import {
	apply,
	kinds,
	runner,
	SCRIPT,
} from "../test/fixtures/letterbox-document.ts";
import { loudnessTarget } from "./audio-mix.ts";
import {
	BUNDLED_TEMPLATES,
	FRAMES,
	findCompositionFrame,
	findFrame,
	findPreset,
	findStyle,
	frameOfDocument,
	frameTrackRoles,
	isBundledStyle,
	STYLES,
	setSkillTemplates,
	spokenLanguageOf,
	styleFrames,
	styleOfDocument,
	subtitleLook,
	TEXT_EFFECT_PRESETS,
	TEXT_STYLE_PRESETS,
} from "./index.ts";

const empty = { frames: [], styles: [], textStyles: [] };
afterEach(() => setSkillTemplates(empty));
const base = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
const demo = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
const preset = BUNDLED_TEMPLATES.textStyles.find(
	(s) => s.id === "letterbox.subtitle",
);
if (!base || !demo || !preset) throw new Error("missing letterbox fixture");
const frame = {
	...base,
	id: "my-show",
	subtitle: { preset: "my-show.subtitle" },
	audio: { bgm: { library_id: "bgm_009", under_db: 8 } },
};
const style = {
	...demo,
	frame: frame.id,
	language: "en",
	audio: { ...demo.audio, mix_profile: "music" },
};
const text = {
	...preset,
	id: frame.subtitle.preset,
	frame: frame.id,
	props: { ...preset.props, font_size: 71 },
};
const skill = { frames: [frame], styles: [style], textStyles: [text] };
const params = { frame: frame.id, style: style.id };
function start() {
	return apply(createDocument({ name: "custom" }), [
		{ type: "frame.apply", params },
		{ type: "script.set", params: { lines: SCRIPT } },
	]);
}

test("frame-local styles and partial override of a shared style", () => {
	const shared = findStyle("explainer");
	if (!shared) throw new Error("missing shared style");
	const { frames: _more, ...single } = shared;
	const custom = { ...single, frame: "fullscreen", label: "custom" };
	setSkillTemplates({ ...skill, styles: [custom, style] });
	expect(findStyle(style.id)).toBeUndefined();
	expect(findStyle(style.id, base.id)).toEqual(demo);
	expect(findStyle(style.id, frame.id)).toEqual(style);
	expect(findStyle("explainer")).toBeUndefined();
	expect(findStyle("explainer", "fullscreen")).toEqual(custom);
	expect(findStyle("explainer", "canvas")?.label).toBe(shared.label);
	expect(() => setSkillTemplates({ ...skill, styles: [style, style] })).toThrow(
		"duplicate template pair",
	);
	expect(findStyle("explainer", "fullscreen")).toEqual(custom);
	setSkillTemplates(empty);
	expect(findStyle("explainer")).toBe(shared);
});

test("a composition of a removed bundled template is still found by name", () => {
	setSkillTemplates({
		...empty,
		bundled: { frames: ["letterbox"], styles: [], textStyles: [] },
	});
	expect(findFrame("canvas")).toBeUndefined();
	expect(findCompositionFrame("canvas")?.composition?.starter).toContain(
		"compositions/canvas",
	);
	// only a composition belongs to the program: the layout of a removed template stays removed
	expect(findFrame("fullscreen")).toBeUndefined();
	expect(findCompositionFrame("fullscreen")).toBeUndefined();
	expect(findCompositionFrame("no-such-frame")).toBeUndefined();
});

test("rebuilds after a skill update and removal use the captured template and voice, mix and text settings", () => {
	setSkillTemplates(skill);
	const doc = start();
	const build = { type: "subtitles.build", params };
	const saved = serializeDocument(doc);
	const before = apply(doc, build);
	expect(subtitleLook(doc).fontSize).toBe(71);
	expect(doc.template_snapshot?.mix.target_lufs).toBe(-14);
	for (const data of [
		{
			frames: [{ ...frame, label: "new" }],
			styles: [{ ...style, language: "ko" }],
			textStyles: [{ ...text, props: { font_size: 90 } }],
		},
		empty,
	]) {
		setSkillTemplates(data);
		const read = parseDocument(saved, { kinds });
		if (!read.ok) throw new Error(JSON.stringify(read.errors));
		expect(serializeDocument(read.doc)).toBe(saved);
		expect(frameOfDocument(read.doc)).toEqual(frame);
		expect(styleOfDocument(read.doc)).toEqual(style);
		expect(spokenLanguageOf(read.doc)).toBe("en");
		expect(frameTrackRoles(read.doc).get("trk_bgm")).toBe("bgm");
		expect(loudnessTarget(read.doc)).toBe(-14);
		expect(subtitleLook(read.doc)).toEqual(subtitleLook(doc));
		expect(apply(read.doc, build)).toEqual(before);
		expect(apply(read.doc, { type: "frame.apply", params })).toEqual(read.doc);
	}
});

test("the original document keeps the bundled definitions when user skills override them", () => {
	const command = {
		type: "frame.apply",
		params: { frame: base.id, style: demo.id },
	};
	const doc = apply(createDocument({ name: "old" }), command);
	expect(doc.template_snapshot).toBeUndefined();
	setSkillTemplates({
		frames: [{ ...base, label: "new" }],
		styles: [{ ...demo, language: "en" }],
		textStyles: [{ ...preset, props: { font_size: 70 } }],
	});
	expect(frameOfDocument(doc)).toBe(base);
	expect(styleOfDocument(doc)).toBe(demo);
	expect(subtitleLook(doc).fontSize).toBe(58);
	expect(findFrame(base.id)?.label).toBe("new");
	const next = apply(createDocument({ name: "new" }), command);
	expect(subtitleLook(next).fontSize).toBe(70);
	expect(spokenLanguageOf(next)).toBe("en");
});

test("all shipped combinations can be captured without trusting executable bindings", () => {
	for (const s of BUNDLED_TEMPLATES.styles) {
		for (const id of styleFrames(s)) {
			const f = BUNDLED_TEMPLATES.frames.find((x) => x.id === id);
			if (!f) throw new Error("missing frame");
			setSkillTemplates({ ...empty, frames: [{ ...f }] });
			const doc = apply(createDocument({ name: id }), {
				type: "frame.apply",
				params: { frame: id, style: s.id },
			});
			expect(doc.template_snapshot).toBeDefined();
			expect(doc.template_snapshot?.frame).not.toHaveProperty("composition");
			expect(doc.template_snapshot?.frame).not.toHaveProperty("manim");
			expect(frameOfDocument(doc)).toEqual(f);
		}
	}
});

test("invalid snapshots fail at document validation, before commands see them", () => {
	setSkillTemplates(skill);
	const doc = start();
	const snapshot = doc.template_snapshot;
	if (!snapshot) throw new Error("missing snapshot");
	for (const extra of [
		{ frame: { ...frame, composition: { tool: "elsewhere" } } },
		{ frame: { ...frame, manim: { dir: "elsewhere" } } },
		{ frame: { ...frame, id: "other" } },
		{ style: { ...style, id: "other" } },
		{ mix: {} },
		{ frame: { ...frame, card: { ...frame.card, pop_scale: 0 } } },
		{ frame: { ...frame, card: { ...frame.card, open_ease: [0, 1] } } },
		{ style: { ...style, checklist: [{ item: "Check", check: {} }] } },
		{
			style: {
				...style,
				numeric: {
					...style.numeric,
					subtitle: { ...style.numeric.subtitle, max_words: 0 },
				},
			},
		},
		{ style: { ...style, api_key: "example" } },
		{ frame: { ...frame, tool: "elsewhere" } },
		{ frame: { ...frame, tracks: [...frame.tracks, ...frame.tracks] } },
		{ textStyles: [] },
		{ textStyles: [{ ...text, props: { font_file: "elsewhere" } }] },
	]) {
		const changed = { ...doc, template_snapshot: { ...snapshot, ...extra } };
		expect(validateDocument(changed, kinds)[0]?.path).toBe("template_snapshot");
	}
});

test("a frame-only start captures the skill default, and a later style edit does not reload an updated frame or preset", () => {
	setSkillTemplates(skill);
	const doc = apply(createDocument({ name: "default" }), {
		type: "frame.apply",
		params: { frame: frame.id },
	});
	expect(styleOfDocument(doc)).toEqual(style);
	const other = { ...style, id: "second", language: "ko" };
	setSkillTemplates({
		...skill,
		frames: [{ ...frame, label: "updated" }],
		textStyles: [{ ...text, props: { font_size: 90 } }],
		styles: [style, other],
	});
	const changed = apply(doc, {
		type: "frame.apply",
		params: { frame: frame.id, style: other.id },
	});
	setSkillTemplates(empty);
	expect(styleOfDocument(changed)).toEqual(other);
	expect(frameOfDocument(changed)).toEqual(frame);
	expect(subtitleLook(changed).fontSize).toBe(71);
});

test("a late job result updates history without replacing captured skill data", () => {
	setSkillTemplates(skill);
	const doc = start();
	const history = new History(runner, doc);
	const meta = { actor: "ai", label: "pending media" } as const;
	expect(
		history.apply(
			{
				type: "segment.add",
				params: {
					id: "pending",
					track_id: "trk_screen",
					at_us: 0,
					duration_us: 2000000,
					asset: {
						id: "job",
						kind: "placeholder",
						props: { for_kind: "video" },
						provenance: {
							provider: "fake",
							recipe_hash: "e".repeat(64),
							job_id: "job_1",
						},
					},
				},
			},
			meta,
		).ok,
	).toBe(true);
	expect(
		history.apply(
			{ type: "document.set_name", params: { name: "changed" } },
			meta,
		).ok,
	).toBe(true);
	setSkillTemplates(empty);
	const result = history.writeBack(
		"job",
		createAsset(kinds, {
			id: "done",
			kind: "video",
			source: {
				root: "project",
				path: "media/cut.mp4",
				sha256: "a".repeat(64),
			},
			props: {
				duration_us: 2000000,
				width: 1080,
				height: 1920,
				has_alpha: true,
			},
		}),
	);
	expect(result).toEqual({ updated: 2, skipped: 0 });
	history.undo();
	expect(history.doc.template_snapshot).toEqual(doc.template_snapshot);
	history.redo();
	expect(history.doc.template_snapshot).toEqual(doc.template_snapshot);
	expect(history.doc.assets.some((a) => a.id === "done")).toBe(true);
});

test("portable posters reject non-text banner children and unbounded title allocation", () => {
	const f = findFrame("post-app");
	if (!f?.banner || !f.regions.title)
		throw new Error("missing post-app poster");
	setSkillTemplates({ ...empty, frames: [{ ...f }] });
	const doc = apply(createDocument({ name: f.id }), {
		type: "frame.apply",
		params: { frame: f.id, style: f.default_style },
	});
	const snapshot = doc.template_snapshot;
	if (!snapshot) throw new Error("missing poster snapshot");
	const banner = f.banner;
	const invalid = (change: Record<string, unknown>) => {
		const candidate = {
			...doc,
			template_snapshot: { ...snapshot, frame: { ...f, ...change } },
		};
		expect(validateDocument(candidate, kinds)[0]?.path).toBe(
			"template_snapshot",
		);
	};
	for (const text of [{ ko: "Demo" }, 42, null, ["Demo"]])
		invalid({ banner: banner.map((b) => (b.preset ? { ...b, text } : b)) });
	invalid({
		banner: banner.map((b) => (b.preset ? { ...b, center_y: {} } : b)),
	});
	invalid({
		banner: banner.map((b) =>
			b.preset ? b : { ...b, region: { ...b.region, w: -1 } },
		),
	});
	invalid({
		banner: banner.map((b) => (b.preset ? { ...b, track: "trk_screen" } : b)),
	});
	for (const lines of [0, 2, 1.5, "1", 2 ** 40])
		invalid({
			regions: { ...f.regions, title: { ...f.regions.title, lines } },
		});
	invalid({ title: { ...f.title, presets: [] } });
	invalid({ tracks: f.tracks.filter((t) => t.role !== "title") });
	invalid({ background: {} });
	invalid({ canvas: { ...f.canvas, width: 2 ** 40 } });
	invalid({ canvas: { ...f.canvas, fps: { num: 241, den: 1 } } });
	invalid({
		regions: {
			...f.regions,
			subtitle: { ...f.regions.subtitle, lines: 2 ** 40 },
		},
	});
	invalid({ regions: { ...f.regions, screen: { ...f.regions.screen, w: 0 } } });
	invalid({
		aspects: {
			"16:9": {
				canvas: { width: 1920, height: 1080 },
				regions: {
					...f.regions,
					title: { ...f.regions.title, lines: 2 ** 40 },
				},
			},
		},
	});
});

test("bundled selection filters active frames, styles and frame-scoped presets while keeping shared editor presets", () => {
	const sharedPresets = BUNDLED_TEMPLATES.textStyles.filter(
		(p) => p.frame === undefined,
	);
	const sharedEffects = sharedPresets.filter((p) => p.group === "effect");
	expect(sharedPresets.length).toBeGreaterThan(0);
	expect(sharedEffects.length).toBeGreaterThan(0);

	// 0-template state: no frames, no styles, only shared built-in text styles/effects
	setSkillTemplates({
		frames: [],
		styles: [],
		textStyles: [],
		bundled: { frames: [], styles: [], textStyles: [] },
	});
	expect(FRAMES).toEqual([]);
	expect(STYLES).toEqual([]);
	expect(TEXT_STYLE_PRESETS).toEqual(sharedPresets);
	expect(TEXT_EFFECT_PRESETS).toEqual(sharedEffects);
	expect(findFrame("letterbox")).toBeUndefined();
	expect(findStyle("dev-demo")).toBeUndefined();
	expect(findPreset("letterbox.subtitle")).toBeUndefined();

	// Narrowing a shared bundled style (explainer) when one of its frames is removed keeps isBundledStyle true
	setSkillTemplates({
		frames: [],
		styles: [],
		textStyles: [],
		bundled: {
			frames: ["canvas"],
			styles: [["canvas", "explainer"]],
			textStyles: ["canvas.subtitle"],
		},
	});
	expect(FRAMES.map((f) => f.id)).toEqual(["canvas"]);
	const explainer = findStyle("explainer", "canvas");
	expect(explainer).toBeDefined();
	expect(explainer ? styleFrames(explainer) : []).toEqual(["canvas"]);
	expect(explainer ? isBundledStyle(explainer) : false).toBe(true);
	expect(findStyle("explainer", "fullscreen")).toBeUndefined();
	expect(findPreset("canvas.subtitle")).toBeDefined();
	expect(findPreset("letterbox.subtitle")).toBeUndefined();

	// Existing documents (both snapshot and legacy bundled) still resolve in a 0-template state
	setSkillTemplates(skill);
	const customDoc = start();
	setSkillTemplates(empty);
	const legacyDoc = apply(createDocument({ name: "legacy" }), {
		type: "frame.apply",
		params: { frame: base.id, style: demo.id },
	});
	setSkillTemplates({
		frames: [],
		styles: [],
		textStyles: [],
		bundled: { frames: [], styles: [], textStyles: [] },
	});
	expect(frameOfDocument(customDoc)).toEqual(frame);
	expect(styleOfDocument(customDoc)).toEqual(style);
	expect(subtitleLook(customDoc).fontSize).toBe(71);
	expect(frameTrackRoles(customDoc).get("trk_screen")).toBe("screen");
	expect(frameOfDocument(legacyDoc)).toBe(base);
	expect(styleOfDocument(legacyDoc)).toBe(demo);
	expect(subtitleLook(legacyDoc).fontSize).toBe(58);
});
