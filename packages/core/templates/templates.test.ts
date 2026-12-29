// Templates as data (frame letterbox, script style dev-demo, text styles), the style check and the planner's
// drawing of the letterbox pieces. The commands that templates drive (frame.apply, frame.set_title,
// subtitles.build) and the title rule are tested next to their code in ../commands/template-commands.test.ts
// and ../commands/title-span.test.ts; the commands here only build a document as a fixture.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	createDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { Planner } from "../planner/index.ts";
import {
	apply,
	kinds,
	letterboxDoc,
	runner,
	seg,
} from "../test/fixtures/letterbox-document.ts";
import {
	checkStyle,
	chunkWords,
	FRAMES,
	findFrame,
	findStyle,
	frameOfDocument,
	languageOfDocument,
	regionTransform,
	STYLES,
	scriptLanguageOf,
	styleFrames,
	styleOfDocument,
	TEXT_STYLE_PRESETS,
} from "./index.ts";

const frame = findFrame("letterbox");
const style = findStyle("dev-demo");
if (!frame || !style) throw new Error("templates missing");

describe("template data", () => {
	// f4028567f (#1247): the shipped Korean opening steps retain their editorial term and the first-picture criterion.
	test("the opening-step labels and picture-change checklists use the template vocabulary", () => {
		for (const id of [
			"diagram",
			"fact-narration",
			"post-story",
			"tips",
			"top-list",
			"twist-tale",
		]) {
			const style = findStyle(id);
			expect(style?.structure[0]?.label, id).toStartWith("도입");
		}
		for (const style of STYLES) {
			for (const item of style.checklist)
				expect(item.item, style.id).not.toContain("첫 화면 변화");
		}
	});
	test("frames, script styles and text style presets load and point at each other", () => {
		const frameIds = FRAMES.map((f) => f.id);
		for (const id of [
			"letterbox",
			"post-app",
			"canvas",
			"fullscreen",
			"product-stage",
			"manim-dark",
			"list-card",
		])
			expect(frameIds).toContain(id);
		const styles = Object.fromEntries(STYLES.map((s) => [s.id, s.frame]));
		expect(styles).toMatchObject({
			"dev-demo": "letterbox",
			"fact-narration": "letterbox",
			"post-story": "letterbox",
			"twist-tale": "letterbox",
			tips: "post-app",
			explainer: "canvas",
			"motion-graphics": "product-stage",
			diagram: "manim-dark",
			"top-list": "list-card",
		});
		for (const s of STYLES) expect(frameIds).toContain(s.frame);
		const ids = new Set(TEXT_STYLE_PRESETS.map((p) => p.id));
		for (const f of FRAMES) {
			for (const id of [
				...f.title.presets,
				f.subtitle?.preset ?? "",
				f.card?.title_preset ?? "",
				...(f.banner ?? []).flatMap((b) => (b.preset ? [b.preset] : [])),
				...Object.values(f.aspects ?? {}).map((a) => a.subtitle?.preset ?? ""),
			].filter(Boolean))
				expect(ids.has(id)).toBe(true);
			// every visual track has a unique layer; every banner piece names a banner track of the frame
			const layers = f.tracks
				.filter((t) => t.type === "visual")
				.map((t) => t.layer);
			expect(new Set(layers).size).toBe(layers.length);
			for (const b of f.banner ?? [])
				expect(f.tracks.find((t) => t.id === b.track)?.role).toBe("banner");
			// one title preset and one title line per title track (manim-dark and the HyperFrames frames have none)
			const titleTracks = f.tracks.filter((t) => t.role === "title").length;
			expect(f.title.presets.length).toBe(titleTracks);
			expect(f.regions.title?.lines ?? 0).toBe(titleTracks);
			// a subtitle track goes with a subtitle place and preset
			expect(f.tracks.some((t) => t.role === "subtitle")).toBe(
				f.subtitle !== undefined && f.regions.subtitle !== undefined,
			);
		}
		for (const s of STYLES)
			for (const f of styleFrames(s))
				expect(FRAMES.some((x) => x.id === f)).toBe(true);
	});

	test("frame.apply records the frame on the document; frameOfDocument reads it, not the tracks", () => {
		for (const f of FRAMES) {
			let doc = createDocument({ name: f.id });
			expect(frameOfDocument(doc)).toBeUndefined();
			doc = apply(doc, { type: "frame.apply", params: { frame: f.id } });
			expect(doc.frame).toBe(f.id);
			expect(frameOfDocument(doc)?.id).toBe(f.id);
			expect(validateDocument(doc, kinds)).toEqual([]);
		}
		// canvas and fullscreen share their tracks: only the field tells them apart
		const full = apply(createDocument({ name: "d" }), {
			type: "frame.apply",
			params: { frame: "fullscreen" },
		});
		expect(frameOfDocument(full)?.id).toBe("fullscreen");
		expect(
			validateDocument({ ...full, frame: "has space" }, kinds).map(
				(e) => e.code,
			),
		).toEqual(["bad_id"]);
	});

	test("every preset is valid text asset props", () => {
		let doc = createDocument({ name: "presets" });
		doc = apply(doc, {
			type: "track.add",
			params: { id: "trk_t", type: "visual", layer: 0 },
		});
		TEXT_STYLE_PRESETS.forEach((p, i) => {
			doc = apply(doc, [
				{
					type: "segment.add",
					params: {
						track_id: "trk_t",
						id: `seg_${i}`,
						at_us: i * 1_000_000,
						duration_us: 1_000_000,
						asset: {
							id: `asset_${i}`,
							kind: "text",
							props: { text: "가나다" },
						},
					},
				},
				{
					type: "text.apply_style",
					params: { segment_id: `seg_${i}`, preset_id: p.id, props: p.props },
				},
			]);
		});
		expect(validateDocument(doc, kinds)).toEqual([]);
	});
});

describe("regionTransform: centred inside the region, never distorted (#1001)", () => {
	const frame = findFrame("letterbox");
	if (!frame) throw new Error("no letterbox");
	const screen = frame.regions.screen; // 1080 x 900 at y 600 of 1080 x 1920
	const centre = { x: 0, y: 0.09375 };

	// f3c836327 (#1001): both axes scale together and one of the fitted picture's edges meets the region.
	test("all picture aspect ratios fit the screen region without stretching or cropping", () => {
		for (const width of [64, 137, 321, 1080, 4096]) {
			for (const height of [42, 176, 900, 1920, 3000]) {
				const t = regionTransform(frame, screen, { width, height });
				const fit = Math.min(
					frame.canvas.width / width,
					frame.canvas.height / height,
				);
				const w = width * fit * t.scale_x;
				const h = height * fit * t.scale_y;
				expect(t).toMatchObject(centre);
				expect(t.scale_x).toBe(t.scale_y);
				expect(w).toBeLessThanOrEqual(screen.w + 0.002);
				expect(h).toBeLessThanOrEqual(screen.h + 0.002);
				expect(
					Math.min(Math.abs(w - screen.w), Math.abs(h - screen.h)),
				).toBeLessThan(0.002);
			}
		}
	});

	test("a picture with the region's shape fills it exactly, as before", () => {
		expect(
			regionTransform(frame, screen, { width: 1080, height: 900 }),
		).toEqual({ ...centre, scale_x: 1, scale_y: 1 });
		expect(
			regionTransform(frame, screen, { width: 2160, height: 1800 }),
		).toEqual({ ...centre, scale_x: 1, scale_y: 1 });
	});

	test("400 x 300 keeps its 4:3 (one scale for both axes), centred, bars above and below", () => {
		const t = regionTransform(frame, screen, { width: 400, height: 300 });
		expect(t).toEqual({ ...centre, scale_x: 1, scale_y: 1 });
		// drawn 1080 x 810 (canvas fit 2.7), inside the 900 px high region
		expect(400 * 2.7 * t.scale_x).toBeCloseTo(1080, 6);
		expect(300 * 2.7 * t.scale_y).toBeLessThanOrEqual(screen.h);
	});

	test("a tall picture is held by the region's height, centred sideways", () => {
		const t = regionTransform(frame, screen, { width: 300, height: 600 });
		expect(t.scale_x).toBe(t.scale_y);
		expect(t).toEqual({ ...centre, scale_x: 0.46875, scale_y: 0.46875 });
		// canvas fit 3.2: 960 x 1920 at scale 1, so 450 x 900 here
		expect(300 * 3.2 * t.scale_x).toBeCloseTo(450, 6);
		expect(600 * 3.2 * t.scale_y).toBeCloseTo(screen.h, 6);
	});
});

describe("dev-demo has no upper length bound (2026-11-26)", () => {
	const docOf = (seconds: number) =>
		apply(letterboxDoc(), {
			type: "segment.add",
			params: {
				track_id: "trk_narration",
				id: "seg_voice",
				at_us: 0,
				duration_us: Math.round(seconds * 1_000_000),
				asset: {
					id: "asset_seg_voice",
					kind: "placeholder",
					props: { for_kind: "audio" },
					provenance: { provider: "import", recipe_hash: "b".repeat(64) },
				},
			},
		});
	const durationCheck = (seconds: number) =>
		checkStyle(docOf(seconds), style, frame).checks.find(
			(c) => c.id === "duration",
		);

	// ac01ace5e (#1832): only the lower bound applies, including across the old 60-second cap.
	test("dev-demo duration accepts every sampled length above the minimum", () => {
		for (const pivot of [30, 60, 90, 600, 3600]) {
			for (const delta of [-0.000001, 0, 0.000001]) {
				const seconds = pivot + delta;
				expect(durationCheck(seconds)?.ok, String(seconds)).toBe(seconds >= 30);
			}
		}
	});
	test("the style has a minimum and no maximum", () => {
		expect(style.numeric.duration_us.min).toBe(30_000_000);
		expect(style.numeric.duration_us.max).toBeUndefined();
	});

	test("a 61 s document passes the duration check, a 29 s one fails", () => {
		expect(durationCheck(61)?.ok).toBe(true);
		expect(durationCheck(120)?.ok).toBe(true);
		const short = durationCheck(29);
		expect(short?.ok).toBe(false);
		expect(short?.limit).toBe("30.00초 이상");
	});
});

test("chunkWords joins or rebalances a lone last word when the words still fit", () => {
	const w = (id: string, text: string, s: number) => ({
		id,
		text,
		start_us: s,
		end_us: s + 200_000,
	});
	const chunks = chunkWords(
		[
			w("a", "하나", 0),
			w("b", "둘", 300_000),
			w("c", "셋", 600_000),
			w("d", "넷", 900_000),
			w("e", "다섯", 1_200_000),
			w("f", "여섯", 1_500_000),
		],
		{
			max_words: 5,
			target_us: 1_500_000,
			max_width_px: 800,
			font_size: 58,
		},
	);
	expect(chunks.map((c) => c.length)).toEqual([4, 2]);
});

test("the last two subtitle words share a cue only when the pair fits", () => {
	const words = ["A", "accessibility", "internationalization"].map(
		(text, i) => ({
			id: String(i),
			text,
			start_us: i * 100000,
			end_us: (i + 1) * 100000,
		}),
	);
	const chunks = chunkWords(words, {
		font_size: 58,
		max_width_px: 800,
		max_words: 5,
		target_us: 1500000,
	});
	expect(chunks.map((c) => c.map((w) => w.text))).toEqual([
		["A", "accessibility"],
		["internationalization"],
	]);
});

describe("#690 planned timing", () => {
	test("inserting a script line before narration moves the later bound segments by its estimated length", () => {
		let doc = letterboxDoc();
		doc = apply(doc, [
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로 끝내는", "영상 편집"],
				},
			},
			{
				type: "subtitles.build",
				params: { frame: "letterbox", style: "dev-demo" },
			},
		]);
		const l3 = seg(doc, "seg_sub_l3_1");
		const r = runner.apply(
			doc,
			{
				type: "script.insert_line",
				params: {
					after: "l2",
					id: "l2b",
					text: "비슷한 도구로는 몇 가지가 더 있는데",
					rate: 8.5,
				},
			},
			{ actor: "ai" },
		);
		expect(r.ok).toBe(true);
		const moved = seg(r.doc, "seg_sub_l3_1");
		expect(r.doc.script.lines.map((l) => l.id)).toEqual([
			"l1",
			"l2",
			"l2b",
			"l3",
		]);
		expect(moved.at_us).toBeGreaterThan(l3.at_us + 1_500_000);
		expect(moved.timing).toBe("estimated");
		expect(r.changed_ids).toContain("seg_sub_l3_1");
		expect(validateDocument(r.doc, kinds)).toEqual([]);
	});

	test("script.estimate refuses once words are measured; insert_line then leaves times alone", () => {
		let doc = letterboxDoc();
		doc = apply(doc, {
			type: "script.set_word_times",
			params: { times: [{ word_id: "l1.w1", start_us: 0, end_us: 100_000 }] },
		});
		expect(
			runner.apply(doc, { type: "script.estimate", params: {} }).errors[0]
				?.code,
		).toBe("conflict");
		const r = runner.apply(doc, {
			type: "script.insert_line",
			params: { text: "끝에 한 줄" },
		});
		expect(r.ok).toBe(true);
		expect(r.doc.script.lines.at(-1)?.text).toBe("끝에 한 줄");
	});
});

describe("style check", () => {
	test("reports the numeric rules on a planned letterbox document", () => {
		let doc = letterboxDoc();
		doc = apply(doc, [
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로 끝내는", "영상 편집"],
				},
			},
			{
				type: "subtitles.build",
				params: { frame: "letterbox", style: "dev-demo" },
			},
		]);
		const report = checkStyle(doc, style, frame);
		const by = Object.fromEntries(report.checks.map((c) => [c.id, c]));
		expect(by.title_first?.ok).toBe(true);
		expect(by.card?.ok).toBe(true);
		expect(by.card_next_line).toMatchObject({ level: "warn", ok: true });
		expect(by.card_no_subtitle?.ok).toBe(true);
		expect(by.subtitle_words?.ok).toBe(true);
		expect(by.first_change?.ok).toBe(true);
		// three short lines are not a 30-60 s short, there is no narration, BGM or screen visual yet
		expect(by.duration?.ok).toBe(false);
		expect(by.narration?.ok).toBe(false);
		expect(by.bgm?.ok).toBe(false);
		expect(by.screen_state?.ok).toBe(false);
		expect(by.timing_measured?.ok).toBe(false);
		expect(report.ok).toBe(false);
		expect(report.checklist.length).toBe(style.checklist.length);
	});

	test("a wrong title fails title_first", () => {
		let doc = letterboxDoc();
		doc = apply(doc, {
			type: "frame.set_title",
			params: { frame: "letterbox", lines: ["다른", "제목"] },
		});
		expect(
			checkStyle(doc, style, frame).checks.find((c) => c.id === "title_first")
				?.ok,
		).toBe(false);
	});

	test("manim-dark + diagram: no title, card or screen-state checks; subtitles in the band under the diagram", () => {
		const manim = findFrame("manim-dark");
		const diagram = findStyle("diagram");
		if (!manim || !diagram) throw new Error("manim-dark or diagram missing");
		let doc = createDocument({ name: "diagram-test" });
		doc = apply(doc, [
			{ type: "frame.apply", params: { frame: "manim-dark" } },
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "Keep 99% of it, a hundred times over." },
						{ id: "l2", text: "Only 37% is left." },
					],
				},
			},
		]);
		expect(doc.tracks.map((t) => t.id)).toEqual([
			"trk_screen",
			"trk_subtitle",
			"trk_narration",
			"trk_bgm",
			"trk_sfx",
		]);
		doc = apply(doc, {
			type: "subtitles.build",
			params: { frame: "manim-dark", style: "diagram" },
		});
		const subs = doc.tracks.find((t) => t.id === "trk_subtitle")?.segments;
		expect(subs?.length).toBeGreaterThanOrEqual(3);
		const first = doc.assets.find((a) => a.id === subs?.[0]?.asset_id);
		expect(first?.props).toMatchObject({
			style_preset: "manim-dark.subtitle",
			font_weight: 800,
			font_size: 64,
		});
		// the band under the diagram: the .cap is y 1270~1450, its middle 1360
		expect(subs?.[0]?.props.y).toBeCloseTo((1360 / 1920) * 2 - 1, 6);
		const report = checkStyle(doc, diagram, manim);
		const ids = report.checks.map((c) => c.id);
		for (const absent of [
			"title_first",
			"card",
			"first_change",
			"screen_state",
			"bgm",
		])
			expect(ids).not.toContain(absent);
		const by = Object.fromEntries(report.checks.map((c) => [c.id, c]));
		expect(by.subtitle_words?.ok).toBe(true);
		expect(by.subtitle_one_line?.ok).toBe(true);
		expect(by.narration?.ok).toBe(false);
		// no title lines to place
		const titled = runner.apply(
			doc,
			{
				type: "frame.set_title",
				params: { frame: "manim-dark", lines: ["a", "b"] },
			},
			{ actor: "ai" },
		);
		expect(titled.ok).toBe(false);
		expect(JSON.stringify(titled.errors)).toContain("has no title lines");
	});
});

describe("planner draws the letterbox pieces", () => {
	test("solid fills its rect; the subtitle box is 76 px tall as in the existing frame", () => {
		let doc = letterboxDoc();
		doc = apply(doc, [
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					lines: ["터미널 하나로 끝내는", "영상 편집"],
				},
			},
			{
				type: "subtitles.build",
				params: { frame: "letterbox", style: "dev-demo" },
			},
		]);
		const planner = new Planner(doc, {
			text: (r) => ({
				lines: [r.text],
				glyphs: [...r.text].map((ch, k) => ({
					index: k,
					text: ch,
					x: k * r.size,
					y: r.size * 0.8,
					line: 0,
				})),
				widths: [r.text.length * r.size],
				baseline: r.size * 0.8,
				height: r.lineHeight,
			}),
		});
		const card = seg(doc, "seg_card_panel");
		const atCard = planner.frame(
			Math.round(((card.at_us + 100_000) * 30) / 1e6),
		);
		const panel = atCard.ops.find((o) => o.segment_id === "seg_card_panel");
		expect(panel?.kind).toBe("fill");
		const sub = seg(doc, "seg_sub_l2_1");
		const atSub = planner.frame(Math.ceil(((sub.at_us + 50_000) * 30) / 1e6));
		const box = atSub.ops.find(
			(o) => o.segment_id === sub.id && o.kind === "fill",
		);
		expect(box && "dst" in box ? Math.round(box.dst.h) : 0).toBe(76);
		expect(
			box && "dst" in box ? Math.round(box.dst.y + box.dst.h / 2) : 0,
		).toBe(1335);
	});
});

// covers(command): frame-list-card
describe("frame list-card (#998)", () => {
	const listCard = findFrame("list-card");
	const topList = findStyle("top-list");

	test("the frame names the files that own the layout numbers and carries none of its own", () => {
		const c = listCard?.composition;
		if (!listCard || !c?.tool || !c.layout || !c.safe_zones || !c.inputs)
			throw new Error("list-card or its composition tool is missing");
		expect(c.layout).toEqual({
			source: "packages/core/providers/visual/hyperframes/python/list_card.py",
			name: "LAYOUT",
		});
		const root = join(import.meta.dir, "../../..");
		expect(readFileSync(join(root, c.layout.source), "utf8")).toContain(
			`${c.layout.name} = {`,
		);
		expect(
			JSON.stringify(
				JSON.parse(readFileSync(join(root, c.safe_zones.source), "utf8")),
			),
		).toContain(c.safe_zones.platform);
		for (const rel of Object.values(c.inputs)) expect(rel).not.toContain("..");
		expect(existsSync(join(root, c.starter))).toBe(true);
		expect(existsSync(join(root, c.tool))).toBe(true);
		expect(listCard.default_style).toBe("top-list");
		// the frame JSON has none of the layout's px numbers (the one source is list_card.py LAYOUT)
		const raw = readFileSync(
			join(import.meta.dir, "frames/list-card.json"),
			"utf8",
		);
		for (const n of ["455", "590", "505", "840", "385", "1450", "290"])
			expect(raw).not.toMatch(new RegExp(`\\b${n}\\b`));
	});

	test("frame.apply adds the frame's tracks and the document remembers the frame", () => {
		if (!listCard) throw new Error("list-card missing");
		const doc = apply(createDocument({ name: "list" }), [
			{ type: "frame.apply", params: { frame: "list-card" } },
		]);
		expect(doc.tracks.map((t) => t.id)).toEqual(
			listCard.tracks.map((t) => t.id),
		);
		expect(frameOfDocument(doc)?.id).toBe("list-card");
		// no title lines or subtitle track: frame.set_title has no title to put
		const refused = runner.apply(
			doc,
			{
				type: "frame.set_title",
				params: { frame: "list-card", lines: ["a", "b"] },
			},
			{ actor: "ai" },
		);
		expect(refused.ok).toBe(false);
	});

	test("style check: length, composition clip, narration and music", () => {
		if (!listCard || !topList) throw new Error("list-card or top-list missing");
		const bare = apply(createDocument({ name: "list" }), [
			{ type: "frame.apply", params: { frame: "list-card" } },
		]);
		const report = checkStyle(bare, topList, listCard);
		expect(report.frame).toBe("list-card");
		expect(report.ok).toBe(false);
		expect(report.checks.map((c) => c.id)).toEqual([
			"duration",
			"composition",
			"narration",
			"sfx",
			"bgm",
			"timing_measured",
		]);
		expect(report.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual([
			"duration",
			"composition",
			"narration",
			"sfx",
			"bgm",
		]);
	});

	test("frame.apply records the style (#774): it must fit the frame, a re-apply keeps a fitting one, a frame change drops a misfit", () => {
		let doc = apply(createDocument({ name: "style" }), {
			type: "frame.apply",
			params: { frame: "letterbox", style: "post-story" },
		});
		expect(doc.style).toBe("post-story");
		expect(styleOfDocument(doc)?.id).toBe("post-story");
		// no style given: the recorded one stays while it fits the frame
		doc = apply(doc, { type: "frame.apply", params: { frame: "letterbox" } });
		expect(doc.style).toBe("post-story");
		// another frame the style does not fit: the style is dropped, not kept wrong
		doc = apply(doc, { type: "frame.apply", params: { frame: "post-app" } });
		expect(doc.style).toBeUndefined();
		expect(styleOfDocument(doc)).toBeUndefined();
		// a style of another frame, and an unknown one, are refused
		const reject = (style: string) =>
			expect(() =>
				apply(createDocument({ name: "x" }), {
					type: "frame.apply",
					params: { frame: "letterbox", style },
				}),
			).toThrow();
		reject("tips");
		reject("nope");
		// a document without the field has no style (nothing is inferred)
		expect(
			styleOfDocument(
				apply(createDocument({ name: "n" }), {
					type: "frame.apply",
					params: { frame: "letterbox" },
				}),
			),
		).toBeUndefined();
	});
});

test("languageOfDocument (#1726): the document's own language, else its script style's, else Korean", () => {
	const started = (frame: string, style: string, language?: string) =>
		apply(
			{
				...createDocument({ name: "lang" }),
				...(language ? { language } : {}),
			},
			{ type: "frame.apply", params: { frame, style } },
		);
	// 2929cf57c (#1726): all supported frame/style pairs preserve the language override precedence.
	for (const style of STYLES) {
		for (const frame of styleFrames(style)) {
			for (const override of [undefined, "en", "ko", "es-mx"]) {
				const doc = started(frame, style.id, override);
				expect(languageOfDocument(doc), `${frame}/${style.id}`).toBe(
					override ?? style.language ?? "ko",
				);
			}
		}
	}
	// the English styles of the catalog name their language; a Korean one names ko
	expect(languageOfDocument(started("fullscreen", "hey-claude"))).toBe("en");
	expect(languageOfDocument(started("manim-dark", "diagram"))).toBe("en");
	expect(languageOfDocument(started("letterbox", "dev-demo"))).toBe("ko");
	// the document's own language wins over its style's, either way
	expect(languageOfDocument(started("fullscreen", "hey-claude", "ko"))).toBe(
		"ko",
	);
	expect(languageOfDocument(started("letterbox", "dev-demo", "en-us"))).toBe(
		"en-us",
	);
	// neither a language nor a style (nothing is inferred): Korean
	expect(languageOfDocument(createDocument({ name: "plain" }))).toBe("ko");
	// a style the document no longer fits is unknown, so Korean too
	const misfit = {
		...started("fullscreen", "hey-claude"),
		frame: "letterbox",
	};
	expect(styleOfDocument(misfit)).toBeUndefined();
	expect(languageOfDocument(misfit)).toBe("ko");
});

test("scriptLanguageOf (#2944): the language the 만들기 steps read the script in, and nothing when the document does not say", () => {
	const blank = createDocument({ name: "blank" });
	for (const frame of FRAMES) {
		const started = (style?: string) =>
			apply(blank, {
				type: "frame.apply",
				params: { frame: frame.id, ...(style ? { style } : {}) },
			});
		// without a style the steps use the frame's own default
		const byDefault = findStyle(frame.default_style, frame.id)?.language;
		expect(byDefault, frame.id).toBeDefined();
		expect(scriptLanguageOf(started()), frame.id).toBe(byDefault);
		for (const style of STYLES.filter((s) =>
			styleFrames(s).includes(frame.id),
		)) {
			const doc = started(style.id);
			const where = `${frame.id}/${style.id}`;
			expect(scriptLanguageOf(doc), where).toBe(style.language);
			expect(scriptLanguageOf({ ...doc, language: "es-mx" }), where).toBe(
				"es-mx",
			);
		}
	}
	// a video made outside the steps can be in any language: not taken for a Korean one
	expect(scriptLanguageOf(blank)).toBeUndefined();
	expect(scriptLanguageOf({ ...blank, language: "en" })).toBe("en");
});

describe("letterbox title card: opening from the centre (카드 열림)", () => {
	const text = (q: { text: string; size: number; lineHeight: number }) => ({
		lines: [q.text],
		glyphs: [...q.text].map((ch, k) => ({
			index: k,
			text: ch,
			x: k * q.size,
			y: q.size * 0.8,
			line: 0,
		})),
		widths: [q.text.length * q.size],
		baseline: q.size * 0.8,
		height: q.lineHeight,
	});
	/** Title line 1 starts at 0.3 s, line 2 at 2.8 s: the opening is 2.8 s..3.2 s. */
	function measured(doc: VideoDocument): VideoDocument {
		const times = doc.script.lines.flatMap((l, li) =>
			l.words.map((w, k) => ({
				word_id: w.id,
				start_us: 300_000 + li * 2_500_000 + k * 300_000,
				end_us: 300_000 + li * 2_500_000 + k * 300_000 + 250_000,
			})),
		);
		return apply(doc, { type: "script.set_word_times", params: { times } });
	}
	const setTitle = (doc: VideoDocument) =>
		apply(doc, {
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				lines: ["터미널 하나로 끝내는", "영상 편집"],
			},
		});
	const H = 1920;
	const region = frame.regions.screen;
	const card = frame.card;
	if (!card) throw new Error("letterbox has a card");
	const PIECES = ["panel", "line_top", "line_bottom", "title", "back"];

	test("every piece has an intro and an opening; the opening is the last end_offset_us from the next line's first word", () => {
		const doc = measured(setTitle(letterboxDoc()));
		for (const piece of PIECES) {
			const intro = seg(doc, `seg_card_${piece}`);
			const open = seg(doc, `seg_card_${piece}_open`);
			expect(intro.at_us).toBe(300_000);
			expect(open.at_us).toBe(2_800_000);
			expect(intro.at_us + intro.duration_us).toBe(open.at_us);
			expect(open.duration_us).toBe(card.end_offset_us);
			// the card ends at the next line's first word + 0.4 s, as before
			expect(open.at_us + open.duration_us).toBe(3_200_000);
		}
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("the gap: smoothstep from the centre line to the whole screen region, one value on every opening piece", () => {
		const doc = measured(setTitle(letterboxDoc()));
		const centre = region.y + (card.band_after[0] + card.band_after[1]) / 2;
		const half = Math.max(centre - region.y, region.y + region.h - centre);
		const full = (2 * half) / H;
		expect(full * H).toBeGreaterThanOrEqual(region.h);
		for (const piece of PIECES) {
			const open = seg(doc, `seg_card_${piece}_open`);
			expect(open.props.mask).toBe("band");
			expect(open.props.mask_invert).toBe(true);
			expect(open.props.mask_y).toBeCloseTo((centre / H) * 2 - 1, 5);
			const kf = open.keyframes?.mask_height ?? [];
			expect(kf.map((k) => k.at_us)).toEqual([0, card.end_offset_us]);
			expect(kf[0]?.value).toBeLessThan(0.001);
			expect(kf[1]?.value).toBeCloseTo(full, 5);
			expect(kf[0]?.bezier).toEqual([...card.open_ease]);
		}
		// the planner at the window start, the middle and almost the end
		const planner = new Planner(doc, { text });
		const gap = (us: number) => {
			const plan = planner.frame(Math.round((us * 30) / 1e6));
			const op = plan.ops.find((o) => o.segment_id === "seg_card_panel_open");
			return op && "mask" in op ? op.mask : undefined;
		};
		const start = gap(2_800_000);
		// 9af332a8b (#1618): each rendered frame exposes a wider centred opening with smoothstep timing.
		const openingFrames = Math.round((card.end_offset_us * 30) / 1e6);
		for (let i = 0; i < openingFrames; i++) {
			const progress = i / openingFrames;
			const mask = gap(2_800_000 + (i * 1e6) / 30);
			expect(mask?.cy, `opening frame ${i}`).toBeCloseTo(centre, 3);
			expect(mask?.h, `opening frame ${i}`).toBeCloseTo(
				full * H * progress ** 2 * (3 - 2 * progress),
				0,
			);
		}
		expect(start?.h).toBeLessThan(2);
		expect(start?.cy).toBeCloseTo(centre, 3);
		expect(start?.in_frame).toBe(true);
		// smoothstep at 0.5 is 0.5 (frame 90 is exactly 0.2 s into the opening)
		expect(gap(3_000_000)?.h).toBeCloseTo(full * H * 0.5, 0);
		expect(gap(3_166_667)?.h).toBeGreaterThan(full * H * 0.95);
		// the easing itself: smoothstep(0.25) = 0.15625, smoothstep(0.75) = 0.84375
		const ease = card.open_ease;
		const bez = (t: number, a: number, b: number) =>
			3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
		const at = (x: number) => {
			let lo = 0;
			let hi = 1;
			for (let i = 0; i < 50; i++) {
				const t = (lo + hi) / 2;
				if (bez(t, ease[0], ease[2]) < x) lo = t;
				else hi = t;
			}
			return bez((lo + hi) / 2, ease[1], ease[3]);
		};
		expect(at(0.25)).toBeCloseTo(0.15625, 4);
		expect(at(0.75)).toBeCloseTo(0.84375, 4);
	});

	test("before the opening the screen region is covered, so the first scene shows only in the gap", () => {
		const doc = measured(setTitle(letterboxDoc()));
		const planner = new Planner(doc, { text });
		const before = planner.frame(Math.round((1_500_000 * 30) / 1e6));
		const back = before.ops.find((o) => o.segment_id === "seg_card_back");
		expect(back?.kind).toBe("fill");
		if (back?.kind === "fill") {
			expect(back.color).toBe(frame.background);
			expect(back.mask).toBeUndefined();
			expect(back.dst.y).toBeCloseTo(region.y, 3);
			expect(back.dst.h).toBeCloseTo(region.h, 3);
		}
		// the backing lies over the screen track and under the card pieces
		const order = before.ops.map((o) => o.segment_id);
		expect(order.indexOf("seg_card_back")).toBeLessThan(
			order.indexOf("seg_card_panel"),
		);
		expect(order).not.toContain("seg_card_back_open");
	});

	test("a document made before the backing track still gets the new card from frame.set_title, and moving word times keep the opening at the next line", () => {
		let doc = letterboxDoc();
		doc = {
			...doc,
			tracks: doc.tracks.filter((t) => t.id !== "trk_card_back"),
		};
		doc = setTitle(doc);
		expect(doc.tracks.some((t) => t.id === "trk_card_back")).toBe(true);
		expect(seg(doc, "seg_card_back_open").anchors?.start).toEqual({
			word_id: "l2.w1",
			edge: "start",
			offset_us: 0,
		});
		const a = measured(doc);
		expect(seg(a, "seg_card_back_open").at_us).toBe(2_800_000);
		// later times: the opening follows the word, its length and keyframes stay
		const moved = apply(a, {
			type: "script.set_word_times",
			params: {
				times: a.script.lines.flatMap((l, li) =>
					l.words.map((w, k) => ({
						word_id: w.id,
						start_us: 500_000 + li * 3_100_000 + k * 300_000,
						end_us: 500_000 + li * 3_100_000 + k * 300_000 + 250_000,
					})),
				),
			},
		});
		const open = seg(moved, "seg_card_panel_open");
		expect(open.at_us).toBe(3_600_000);
		expect(open.duration_us).toBe(card.end_offset_us);
		expect(open.keyframes?.mask_height?.map((k) => k.at_us)).toEqual([
			0,
			card.end_offset_us,
		]);
		// running it again replaces the card (no duplicates)
		const again = setTitle(moved);
		expect(
			again.tracks
				.flatMap((t) => t.segments)
				.filter((s) => s.id === "seg_card_panel_open").length,
		).toBe(1);
	});
});
