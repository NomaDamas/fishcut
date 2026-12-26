// Colour adjustments and the mask of a picture 조각 (look.ts): read from the draft's own entries, written back into
// them, and the lossless case (an edit that does not touch them leaves their bytes alone). Plainly fake drafts.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultCommands } from "../commands/builtin.ts";
import { CommandRunner } from "../commands/index.ts";
import type { Segment, VideoDocument } from "../document/index.ts";
import { validateDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { Planner } from "../planner/planner.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder, writeDraftFolder } from "./draft/draft-folder.ts";
import {
	lookProps,
	lutRelPath,
	maskConfig,
	newAdjustEntry,
	newBlendEntry,
	newCurveEntry,
	newWheelEntry,
} from "./look.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const temp = mkdtempSync(join(tmpdir(), "capcut-look-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));

const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const SEG_A = "5EED0010-0000-4000-8000-000000000001";
const MASK_ID = "5EEDAA00-0000-4000-8000-000000000001";
const BRIGHT_ID = "5EEDAA00-0000-4000-8000-000000000002";
const CHROMA_ID = "5EEDAA00-0000-4000-8000-000000000004";
const BLEND_ID = "5EEDAA00-0000-4000-8000-000000000005";
const CURVE_ID = "5EEDAA00-0000-4000-8000-000000000006";
const PRIMARY_WHEELS_ID = "5EEDAA00-0000-4000-8000-000000000007";
const LOG_WHEELS_ID = "5EEDAA00-0000-4000-8000-000000000008";

const MASK_ENTRY = {
	id: MASK_ID,
	type: "mask",
	name: "직사각형",
	resource_type: "rectangle",
	resource_id: "fake-mask",
	path: "",
	position_info: "",
	config: {
		width: 0.5,
		height: 0.28,
		centerX: 0.25,
		centerY: -0.1,
		rotation: 10.0,
		feather: 0.2,
		expansion: 0.0,
		roundCorner: 0.0,
		invert: false,
		aspectRatio: 1.0,
	},
};
const BRIGHT_ENTRY = {
	...newAdjustEntry("brightness", 0.3),
	id: BRIGHT_ID,
};
const CHROMA_ENTRY = {
	id: CHROMA_ID,
	color: "#00FF00FF",
	edge_smooth_value: 0.2,
	intensity_value: 0.7,
	shadow_value: 0.15,
	should_transfer_color: true,
	spill_value: 0.1,
	type: "chroma",
	version: "v2",
};
const BLEND_ENTRY = {
	...newBlendEntry("screen"),
	id: BLEND_ID,
};
const CURVE_ENTRY = {
	...newCurveEntry({
		curve_y: "0,0 0.2,0.1 0.4,0.8 1,1",
		curve_r: "0,0 0.3,0.2 0.7,0.9 1,1",
	}),
	id: CURVE_ID,
};
const PRIMARY_WHEELS_ENTRY = {
	...newWheelEntry(
		{ wheel_lift_r: 0.2, wheel_gain_s: -0.3, wheel_offset_b: 0.1 },
		"primary",
	),
	id: PRIMARY_WHEELS_ID,
};
const LOG_WHEELS_ENTRY = {
	...newWheelEntry(
		{ log_shadow_g: -0.2, log_range_down: 0.25, log_range_up: 0.7 },
		"log",
	),
	id: LOG_WHEELS_ID,
};

type Info = {
	tracks: { segments: { id: string; extra_material_refs: string[] }[] }[];
	materials: { [list: string]: { id: string; [k: string]: unknown }[] };
};
let n = 0;
/** The synthetic basic draft with a brightness entry and a mask entry on 조각 a (both timeline files). */
function withLook(extra: { [k: string]: unknown }[] = []): string {
	const dir = join(temp, `look-${n++}`);
	const src = join(temp, "src/synthetic-basic");
	const copy = (rel: string) => {
		const text = readFileSync(join(src, rel), "utf8");
		const j = JSON.parse(text) as Info;
		for (const t of j.tracks)
			for (const s of t.segments)
				if (s.id === SEG_A)
					s.extra_material_refs.push(
						BRIGHT_ID,
						MASK_ID,
						...extra.map((e) => String(e.id)),
					);
		j.materials.effects = [
			...(j.materials.effects ?? []),
			BRIGHT_ENTRY,
			...(extra.filter(
				(e) =>
					e.type !== "chroma" &&
					e.type !== "color_curves" &&
					e.type !== "primary_color_wheels" &&
					e.type !== "log_color_wheels",
			) as Info["materials"][string]),
		];
		j.materials.common_mask = [MASK_ENTRY];
		j.materials.chromas = extra.filter(
			(e) => e.type === "chroma",
		) as Info["materials"][string];
		j.materials.color_curves = extra.filter(
			(e) => e.type === "color_curves",
		) as Info["materials"][string];
		j.materials.primary_color_wheels = extra.filter(
			(e) => e.type === "primary_color_wheels",
		) as Info["materials"][string];
		j.materials.log_color_wheels = extra.filter(
			(e) => e.type === "log_color_wheels",
		) as Info["materials"][string];
		mkdirSync(join(dir, rel, ".."), { recursive: true });
		writeFileSync(join(dir, rel), JSON.stringify(j));
	};
	for (const rel of [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
	])
		copy(rel);
	for (const rel of [
		"draft_meta_info.json",
		"draft_virtual_store.json",
		"key_value.json",
		"timeline_layout.json",
		"Timelines/project.json",
	]) {
		mkdirSync(join(dir, rel, ".."), { recursive: true });
		writeFileSync(join(dir, rel), readFileSync(join(src, rel)));
	}
	return dir;
}
const LUT_ID = "5EEDAA00-0000-4000-8000-000000000003";
const withLookAndLut = () =>
	withLook([
		{
			id: LUT_ID,
			type: "lut",
			name: "fake.cube",
			value: 0.75,
			path: "/fake/User Data/Resources/Lut/fake/fake.cube;/fake/App/Resources/DefaultAdjustBundle/merge_all_adjust_color",
		},
	]);
const seg = (doc: VideoDocument): Segment =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === SEG_A) as Segment;
function load(dir: string) {
	const draft = readDraftFolder(dir);
	const { doc, report } = draftToDocument(draft, { media });
	return {
		draft,
		doc: JSON.parse(JSON.stringify(doc)) as VideoDocument,
		report,
	};
}
function edit(
	doc: VideoDocument,
	type: string,
	props: { [k: string]: number | boolean | string | null },
): VideoDocument {
	const r = runner.apply(
		doc,
		{ type, params: { segment_id: SEG_A, props } },
		{ actor: "human" },
	);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}
let w = 0;
function write(doc: VideoDocument, dir: string) {
	const out = documentToDraft(doc, readDraftFolder(dir));
	const to = join(temp, `out-${w++}`);
	writeDraftFolder(out, to);
	return to;
}
const infoOf = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")) as Info;

describe("look.ts reading", () => {
	test("adjustment entries become 조정 props; types the core does not draw are named", () => {
		const r = lookProps({
			effects: [
				{ type: "brightness", value: 0.3 },
				{ type: "highlight", value: -0.5 },
				{ type: "clear", value: 0.2 },
				{ type: "sharpen", value: -1 },
				{ type: "contrast", value: 0 },
				{ type: "vignette", value: 0.4 },
			],
			mask: undefined,
		});
		expect(r.props).toEqual({
			brightness: 0.3,
			highlights: -0.5,
			clarity: 0.2,
		});
		expect(r.notes).toEqual(["effect type vignette is not drawn"]);
		// a draft that switched adjustment off draws none
		expect(
			lookProps({
				effects: [{ type: "brightness", value: 0.3 }],
				mask: undefined,
				enableAdjust: false,
			}).props,
		).toEqual({});
	});

	test("a mask entry becomes the core mask: size and centre in the picture's own box, y flipped", () => {
		const r = lookProps({ effects: [], mask: MASK_ENTRY });
		expect(r.props).toEqual({
			mask: "rectangle",
			mask_x: 0.5,
			mask_y: 0.2,
			mask_width: 0.5,
			mask_height: 0.28,
			mask_rotation: 10,
			mask_feather: 0.2,
			mask_round: 0,
			mask_invert: false,
		});
		// writing the props back over the entry's config gives its numbers again, and keeps the fields it does not map
		expect(maskConfig(r.props, MASK_ENTRY.config)).toEqual(MASK_ENTRY.config);
		expect(
			lookProps({
				effects: [],
				mask: { ...MASK_ENTRY, resource_type: "brush" },
			}).notes,
		).toEqual(["mask shape brush is not drawn"]);
	});

	test("a chroma entry becomes core key props and preserves CapCut-only controls", () => {
		const r = lookProps({ effects: [], mask: undefined, chroma: CHROMA_ENTRY });
		expect(r.props).toEqual({
			chroma_color: "#00FF00",
			chroma_strength: 0.7,
			chroma_edge: 0.2,
		});
		expect(r.notes).toEqual([]);
	});

	test("a CapCut mix mode entry becomes a core blend and unknown resources are named", () => {
		expect(
			lookProps({ effects: [BLEND_ENTRY], mask: undefined }).props,
		).toEqual({ blend: "screen" });
		expect(
			lookProps({
				effects: [{ type: "mix_mode", resource_id: "future" }],
				mask: undefined,
			}).notes,
		).toEqual(["mix mode resource future is not drawn"]);
	});

	test("a color curve entry becomes core Bezier-chain props", () => {
		expect(
			lookProps({
				effects: [],
				curves: CURVE_ENTRY,
				mask: undefined,
			}).props,
		).toMatchObject({
			curve_y: "0,0 0.2,0.1 0.4,0.8 1,1",
			curve_r: "0,0 0.3,0.2 0.7,0.9 1,1",
		});
		expect(
			lookProps({
				effects: [],
				curves: { type: "color_curves", luma: [{ anchor: { x: 0, y: 0 } }] },
				mask: undefined,
			}).notes,
		).toEqual(["color curve channel luma has an invalid point list"]);
	});

	test("primary and log wheel entries become core slider props", () => {
		expect(
			lookProps({
				effects: [],
				primaryWheels: PRIMARY_WHEELS_ENTRY,
				logWheels: LOG_WHEELS_ENTRY,
				mask: undefined,
			}).props,
		).toMatchObject({
			wheel_lift_r: 0.2,
			wheel_gain_s: -0.3,
			wheel_offset_b: 0.1,
			log_shadow_g: -0.2,
			log_range_down: 0.25,
			log_range_up: 0.7,
		});
	});
});

describe("look.ts in the draft", () => {
	test("import maps the entries onto the 조각, and an untouched look writes back to the same bytes", () => {
		const dir = withLook();
		const { doc, draft } = load(dir);
		expect(seg(doc).props).toMatchObject({
			brightness: 0.3,
			mask: "rectangle",
			mask_x: 0.5,
			mask_invert: false,
		});
		// an edit that is not about the look keeps the entries as they were
		const moved = edit(doc, "segment.set_transform", { opacity: 0.5 });
		const out = write(moved, dir);
		expect(infoOf(out).materials.effects).toEqual(
			infoOf(dir).materials.effects,
		);
		expect(infoOf(out).materials.common_mask).toEqual(
			infoOf(dir).materials.common_mask,
		);
		void draft;
	});

	test("changing a 조정 patches its entry's value; a new one makes an entry and a zero keeps the entry at 0", () => {
		const dir = withLook();
		const { doc } = load(dir);
		const next = edit(doc, "segment.set_adjust", {
			brightness: -0.4,
			contrast: 0.25,
		});
		const out = infoOf(write(next, dir));
		const effects = out.materials.effects ?? [];
		expect(effects.find((e) => e.id === BRIGHT_ID)?.value).toBe(-0.4);
		const made = effects.find((e) => e.type === "contrast");
		expect(made).toMatchObject({
			value: 0.25,
			effect_id: "7501974767453474064",
		});
		const refs = out.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === SEG_A)?.extra_material_refs;
		expect(refs).toContain(made?.id as string);
		// and it reads back
		const back = load(write(next, dir)).doc;
		expect(seg(back).props).toMatchObject({ brightness: -0.4, contrast: 0.25 });
		const zero = edit(doc, "segment.set_adjust", { brightness: null });
		expect(
			infoOf(write(zero, dir)).materials.effects?.find(
				(e) => e.id === BRIGHT_ID,
			)?.value,
		).toBe(0);
	});

	test("changing an existing chroma key patches only mapped fields and can create a new entry", () => {
		const existing = withLook([CHROMA_ENTRY]);
		const existingDoc = load(existing).doc;
		const changed = edit(existingDoc, "segment.set_chroma_key", {
			chroma_color: "#112233",
			chroma_strength: 0.45,
			chroma_edge: 0.3,
		});
		const written = infoOf(write(changed, existing));
		expect(written.materials.chromas?.find((e) => e.id === CHROMA_ID)).toEqual({
			...CHROMA_ENTRY,
			color: "#112233FF",
			intensity_value: 0.45,
			edge_smooth_value: 0.3,
		});

		const fresh = withLook();
		const freshDoc = load(fresh).doc;
		const added = edit(freshDoc, "segment.set_chroma_key", {
			chroma_color: "#AABBCC",
		});
		const addedInfo = infoOf(write(added, fresh));
		const made = addedInfo.materials.chromas?.find((e) => e.type === "chroma");
		expect(made).toMatchObject({
			color: "#AABBCCFF",
			intensity_value: 0.4,
			edge_smooth_value: 0.1,
			shadow_value: 0,
			spill_value: 0,
		});
		const missingColor = edit(freshDoc, "segment.set_chroma_key", {
			chroma_strength: 0.5,
		});
		expect(() => write(missingColor, fresh)).toThrow("needs a colour");
	});

	test("changing a blend patches the CapCut resource, can create one, and off drops it", () => {
		const existing = withLook([BLEND_ENTRY]);
		const existingDoc = load(existing).doc;
		const changed = edit(existingDoc, "segment.set_blend", {
			blend: "multiply",
		});
		const written = infoOf(write(changed, existing));
		expect(
			written.materials.effects?.find((e) => e.id === BLEND_ID),
		).toMatchObject({
			type: "mix_mode",
			name: "multiply_blend_mode",
			effect_id: "871333",
			resource_id: "6758325895519277582",
		});

		const fresh = withLook();
		const added = edit(load(fresh).doc, "segment.set_blend", {
			blend: "overlay",
		});
		const addedInfo = infoOf(write(added, fresh));
		const made = addedInfo.materials.effects?.find(
			(e) => e.type === "mix_mode",
		);
		expect(made).toMatchObject({
			name: "over_lay",
			effect_id: "871340",
			resource_id: "6758324989931295240",
		});
		expect(seg(load(write(added, fresh)).doc).props.blend).toBe("overlay");

		const off = infoOf(
			write(edit(existingDoc, "segment.set_blend", { blend: null }), existing),
		);
		expect(off.materials.effects?.some((e) => e.id === BLEND_ID)).toBe(false);
	});

	test("changing color curves patches an entry, creates one, and off drops it", () => {
		const existing = withLook([CURVE_ENTRY]);
		const existingDoc = load(existing).doc;
		const changed = edit(existingDoc, "segment.set_curves", {
			curve_y: "0,0 0.2,0.2 0.8,0.9 1,1",
		});
		const written = infoOf(write(changed, existing));
		expect(
			written.materials.color_curves?.find((e) => e.id === CURVE_ID),
		).toMatchObject({
			luma: [{ anchor: { x: 0, y: 0 } }, { anchor: { x: 1, y: 1 } }],
		});

		const fresh = withLook();
		const added = edit(load(fresh).doc, "segment.set_curves", {
			curve_b: "0,0 0.1,0.1 0.9,0.8 1,1",
		});
		const addedInfo = infoOf(write(added, fresh));
		expect(
			addedInfo.materials.color_curves?.find((e) => e.type === "color_curves"),
		).toBeDefined();
		expect(seg(load(write(added, fresh)).doc).props.curve_b).toBe(
			"0,0 0.1,0.1 0.9,0.8 1,1",
		);

		const off = infoOf(
			write(
				edit(existingDoc, "segment.set_curves", {
					curve_y: null,
					curve_r: null,
				}),
				existing,
			),
		);
		expect(off.materials.color_curves?.some((e) => e.id === CURVE_ID)).toBe(
			false,
		);
	});

	test("changing color wheels patches entries, creates them, and off drops them", () => {
		const existing = withLook([PRIMARY_WHEELS_ENTRY, LOG_WHEELS_ENTRY]);
		const existingDoc = load(existing).doc;
		const changed = edit(existingDoc, "segment.set_wheels", {
			wheel_lift_r: -0.4,
			log_range_up: 0.8,
		});
		const written = infoOf(write(changed, existing));
		expect(
			written.materials.primary_color_wheels?.find(
				(e) => e.id === PRIMARY_WHEELS_ID,
			),
		).toMatchObject({ lift: { red: -0.4 } });
		expect(
			written.materials.log_color_wheels?.find((e) => e.id === LOG_WHEELS_ID),
		).toMatchObject({ log_range_up: 0.8 });

		const fresh = withLook();
		const added = edit(load(fresh).doc, "segment.set_wheels", {
			wheel_gain_g: 0.25,
			log_shadow_b: -0.1,
		});
		const addedInfo = infoOf(write(added, fresh));
		expect(addedInfo.materials.primary_color_wheels?.[0]).toMatchObject({
			gain: { green: 0.25 },
		});
		expect(addedInfo.materials.log_color_wheels?.[0]).toMatchObject({
			shadow: { blue: -0.1 },
		});

		const off = infoOf(
			write(
				edit(existingDoc, "segment.set_wheels", {
					wheel_lift_r: null,
					wheel_gain_s: null,
					wheel_offset_b: null,
					log_shadow_g: null,
					log_range_up: null,
					log_range_down: null,
				}),
				existing,
			),
		);
		expect(
			off.materials.primary_color_wheels?.some(
				(e) => e.id === PRIMARY_WHEELS_ID,
			),
		).toBe(false);
		expect(
			off.materials.log_color_wheels?.some((e) => e.id === LOG_WHEELS_ID),
		).toBe(false);
	});

	test("mask edits go into the entry's config; a shape change and a mask made from nothing are refused; off drops the entry", () => {
		const dir = withLook();
		const { doc } = load(dir);
		const next = edit(doc, "segment.set_mask", {
			mask_x: -0.5,
			mask_width: 0.8,
			mask_invert: true,
		});
		const out = infoOf(write(next, dir));
		expect(out.materials.common_mask?.[0]).toMatchObject({
			id: MASK_ID,
			resource_type: "rectangle",
			config: { centerX: -0.25, width: 0.8, invert: true, height: 0.28 },
		});
		expect(() =>
			write(edit(doc, "segment.set_mask", { mask: "circle" }), dir),
		).toThrow(/mask shape changed/);
		const off = infoOf(
			write(edit(doc, "segment.set_mask", { mask: null }), dir),
		);
		const refs = off.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === SEG_A)?.extra_material_refs;
		expect(refs).not.toContain(MASK_ID);
		// a draft with no mask cannot get one from the codec
		const plain = load(join(temp, "src/synthetic-basic")).doc;
		expect(() =>
			documentToDraft(
				edit(plain, "segment.set_mask", { mask: "circle" }),
				readDraftFolder(join(temp, "src/synthetic-basic")),
			),
		).toThrow(/new mask needs a shape resource/);
	});
});

describe("look.ts reaches the draw op", () => {
	test("the imported 조정 and mask are on the planner's op, in pixels of the frame", () => {
		const { doc } = load(withLook());
		const op = new Planner(doc)
			.frame(0)
			.ops.find((o) => "mask" in o || "adjust" in o) as unknown as {
			adjust?: { brightness?: number };
			dst: { w: number; h: number };
			mask?: { shape: string; w: number; h: number; invert: boolean };
		};
		expect(op.adjust?.brightness).toBe(0.3);
		expect(op.mask?.shape).toBe("rectangle");
		expect(op.mask?.invert).toBe(false);
		// CapCut config.width / height are shares of the picture
		expect((op.mask?.w ?? 0) / op.dst.w).toBeCloseTo(0.5, 6);
		expect((op.mask?.h ?? 0) / op.dst.h).toBeCloseTo(0.28, 6);
	});
});

describe("look.ts colour lookups (필터, LUT)", () => {
	const USER = "/fake/User Data";
	const cube = {
		type: "lut",
		name: "fake.cube",
		value: 0.75,
		path: `${USER}/Resources/Lut/fake/fake.cube;/fake/App/Resources/DefaultAdjustBundle/merge_all_adjust_color`,
	};
	const filter = {
		type: "filter",
		name: "fake filter",
		value: 1,
		path: `${USER}/Cache/effect/123/abc`,
	};

	test("a LUT entry's first path part and a filter's folder become the lookup path under User Data; value is the intensity", () => {
		expect(lookProps({ effects: [cube], mask: undefined }).props).toEqual({
			lut: "Resources/Lut/fake/fake.cube",
			lut_intensity: 0.75,
		});
		expect(lookProps({ effects: [filter], mask: undefined }).props).toEqual({
			lut: "Cache/effect/123/abc",
		});
		expect(lutRelPath({ path: "/Applications/CapCut.app/x" })).toBeUndefined();
		expect(lutRelPath({ path: `${USER}/../x` })).toBeUndefined();
	});

	test("a lookup outside User Data and a second lookup are named, not drawn", () => {
		const r = lookProps({
			effects: [{ ...cube, path: "/Applications/CapCut.app/x.cube" }],
			mask: undefined,
		});
		expect(r.props).toEqual({});
		expect(r.notes[0]).toMatch(/outside CapCut's User Data/);
		expect(
			lookProps({ effects: [cube, filter], mask: undefined }).notes,
		).toEqual(["1 more colour lookup entries are not drawn"]);
	});

	test("in the draft: the intensity is patched in the entry, off drops it, another table or a new lookup is refused", () => {
		const dir = withLookAndLut();
		const { doc } = load(dir);
		expect(seg(doc).props).toMatchObject({
			lut: "Resources/Lut/fake/fake.cube",
			lut_intensity: 0.75,
		});
		const patched = infoOf(
			write(edit(doc, "segment.set_lut", { lut_intensity: 0.4 }), dir),
		);
		expect(patched.materials.effects?.find((e) => e.id === LUT_ID)?.value).toBe(
			0.4,
		);
		const off = infoOf(write(edit(doc, "segment.set_lut", { lut: null }), dir));
		expect(
			off.tracks.flatMap((t) => t.segments).find((x) => x.id === SEG_A)
				?.extra_material_refs,
		).not.toContain(LUT_ID);
		expect(() =>
			write(
				edit(doc, "segment.set_lut", { lut: "Resources/Lut/other/o.cube" }),
				dir,
			),
		).toThrow(/cannot swap/);
		const plain = load(join(temp, "src/synthetic-basic")).doc;
		expect(() =>
			documentToDraft(
				edit(plain, "segment.set_lut", { lut: "Resources/Lut/x/x.cube" }),
				readDraftFolder(join(temp, "src/synthetic-basic")),
			),
		).toThrow(/new colour lookup needs a table/);
	});

	test("an untouched lookup writes back to the same bytes", () => {
		const dir = withLookAndLut();
		const { doc } = load(dir);
		const out = write(
			edit(doc, "segment.set_transform", { opacity: 0.5 }),
			dir,
		);
		expect(infoOf(out).materials.effects).toEqual(
			infoOf(dir).materials.effects,
		);
	});
});
