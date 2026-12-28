// stage3d.set_cut and the effective 3D cut (#837): a person's kit choices are stored on the segment, one entry per
// change, checked against the kit's module data; the asset (what was rendered) does not change.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	parseDocument,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import {
	type Stage3dKit,
	stage3dModuleOf,
} from "../providers/visual/stage3d-kit-schema.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
	effectiveStage3dCut,
	stage3dBaseCut,
	stage3dCutChanged,
} from "./index.ts";

const KIT: Stage3dKit = {
	defaults: { look: "block", camera: "static" },
	modules: [
		{
			id: "static",
			kind: "camera",
			name: { ko: "고정", en: "Static" },
			params: {
				distance: {
					type: "number",
					default: 1,
					label: { ko: "거리", en: "Distance" },
					min: 0.5,
					max: 3,
				},
			},
		},
		{
			id: "orbit",
			kind: "camera",
			name: { ko: "궤도 회전", en: "Orbit" },
			params: {
				radius: {
					type: "number",
					default: 6.4,
					label: { ko: "반지름", en: "Radius" },
					min: 2,
					max: 14,
				},
			},
		},
		{
			id: "present",
			kind: "motion",
			name: { ko: "소개", en: "Present" },
			default_stage: "void",
			params: {
				hero: {
					type: "boolean",
					default: true,
					label: { ko: "주인공", en: "Hero" },
				},
			},
		},
		{
			id: "domino",
			kind: "motion",
			name: { ko: "도미노", en: "Domino" },
			default_stage: "desk",
		},
		{ id: "void", kind: "stage", name: { ko: "빈 곳", en: "Void" } },
		{ id: "desk", kind: "stage", name: { ko: "큰 책상", en: "Big desk" } },
		{ id: "block", kind: "look", name: { ko: "블록", en: "Block" } },
		{ id: "neon", kind: "look", name: { ko: "네온", en: "Neon" } },
		{
			id: "mug",
			kind: "prop",
			name: { ko: "머그", en: "Mug" },
			params: {
				band: {
					type: "color",
					default: "ff0000",
					label: { ko: "띠", en: "Band" },
				},
				grid: {
					type: "cells",
					default: [[0, 0, 1]],
					label: { ko: "칸", en: "Cells" },
				},
			},
		},
	],
};

const CUT = {
	id: "c1",
	frames: 9,
	prop: "mug",
	motion: "present",
	camera: "orbit",
	params: { camera: { radius: 6 } },
	seed: 0,
};

const runner = new CommandRunner(
	kinds,
	createDefaultCommands({ stage3dKit: () => KIT }),
);

function cutDoc(): VideoDocument {
	const r = runner.apply(
		createDocument({ name: "3d" }),
		[
			{ type: "track.add", params: { id: "trk", type: "visual", name: "3D" } },
			{
				type: "segment.add",
				params: {
					track_id: "trk",
					id: "seg",
					asset: {
						id: "clip",
						kind: "placeholder",
						name: "c1",
						provenance: {
							provider: "fake-stage3d",
							recipe_hash: "0".repeat(64),
							params: {
								model: "fake-stage3d-model",
								stage3d: { w: 64, h: 96, fps: 30 },
								cut: CUT,
							},
						},
						props: { for_kind: "video", label: "c1" },
					},
					at_us: 0,
					duration_us: 300_000,
				},
			},
		],
		{ actor: "system" },
	);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const set = (
	doc: VideoDocument,
	params: { [key: string]: Json },
): ReturnType<typeof runner.apply> =>
	runner.apply(
		doc,
		{
			type: "stage3d.set_cut",
			params: { segment_id: "seg", ...params },
		} as Command,
		{ actor: "human" },
	);

const segOf = (doc: VideoDocument) => doc.tracks[0]?.segments[0];

describe("stage3d.set_cut (#837)", () => {
	test("skill clips do not expose the kit inspector or accept Blender module edits", () => {
		const base = cutDoc();
		const assets = base.assets.map((asset) => ({
			...asset,
			provenance: {
				provider: "skill-renderer",
				recipe_hash: "0".repeat(64),
				params: {
					cut: CUT,
					stage3d: {
						w: 64,
						h: 96,
						fps: 30,
						skill_renderer: { name: "my-show", sha256: "0".repeat(64) },
					},
				},
			},
		}));
		expect(stage3dBaseCut(assets[0])).toBeUndefined();
		expect(set({ ...base, assets }, { set: { camera: "static" } }).ok).toBe(
			false,
		);
	});

	// #837, 7944ffa67. A cut that already uses a kit value compares equal when that value is specified again.
	test("the regenerate decision depends on the effective camera radius and look", () => {
		for (let radius = 2; radius <= 14; radius++) {
			const base = { ...CUT, params: { ...CUT.params, camera: { radius } } };
			for (const look of [undefined, "block", "neon"] as const) {
				for (const requested of [radius, radius === 14 ? 13 : radius + 1]) {
					const edits = {
						...(look === undefined ? {} : { look }),
						params: { camera: { radius: requested } },
					};
					expect(stage3dCutChanged(base, edits, KIT)).toBe(
						requested !== radius || look === "neon",
					);
				}
			}
		}
	});

	test("a camera pick goes on the segment; the asset and its cut stay as rendered", () => {
		const doc = cutDoc();
		const r = set(doc, { set: { camera: "static" } });
		expect(r.ok).toBe(true);
		expect(segOf(r.doc)?.stage3d_cut).toEqual({ camera: "static" });
		expect(r.doc.assets).toBe(doc.assets);
		expect(validateDocument(r.doc, kinds)).toEqual([]);
		const base = stage3dBaseCut(r.doc.assets[0]);
		expect(base).toEqual(CUT);
		// the orbit's radius does not fit the static camera: the effective cut drops it
		const { params: _radius, ...rest } = CUT;
		expect(effectiveStage3dCut(CUT, segOf(r.doc)?.stage3d_cut, KIT)).toEqual({
			...rest,
			camera: "static",
		});
		expect(stage3dCutChanged(CUT, segOf(r.doc)?.stage3d_cut, KIT)).toBe(true);
		expect(stage3dCutChanged(CUT, undefined, KIT)).toBe(false);
		// naming what the cut already gets (the default look, the radius it has) changes nothing
		expect(
			stage3dCutChanged(
				CUT,
				{ look: "block", params: { camera: { radius: 6 } } },
				KIT,
			),
		).toBe(false);
	});

	test("values check against the module data; a module change drops that kind's values; null takes a choice back", () => {
		let doc = cutDoc();
		let r = set(doc, { params: { camera: { radius: 5 } } });
		expect(r.ok).toBe(true);
		doc = r.doc;
		expect(segOf(doc)?.stage3d_cut).toEqual({
			params: { camera: { radius: 5 } },
		});
		expect(effectiveStage3dCut(CUT, segOf(doc)?.stage3d_cut, KIT)).toEqual({
			...CUT,
			params: { camera: { radius: 5 } },
		});
		for (const [params, message] of [
			[{ params: { camera: { radius: 20 } } }, "above the maximum 14"],
			[{ params: { camera: { zoom: 1 } } }, 'has no value "zoom"'],
			[{ set: { camera: "crane" } }, 'has no camera "crane"'],
			[{ set: { tilt: "x" } }, "set takes"],
			[{ params: { prop: { grid: [[1, 1, 1]] } } }, "edit the 3D stage file"],
			[{ params: { prop: { band: "#00ff00" } } }, "six-digit hex"],
			[{ set: { seed: -1 } }, "non-negative integer"],
		] as const) {
			const bad = set(doc, params as unknown as { [key: string]: Json });
			expect(bad.ok).toBe(false);
			expect(bad.errors[0]?.message).toContain(message);
			expect(bad.doc).toBe(doc);
		}
		r = set(doc, { set: { camera: "static" } });
		expect(segOf(r.doc)?.stage3d_cut).toEqual({ camera: "static" });
		r = set(r.doc, { set: { camera: null } });
		expect(segOf(r.doc)?.stage3d_cut).toBeUndefined();
		expect(r.ok).toBe(true);
	});

	test("defaults come from the kit: look block, the motion's default stage", () => {
		expect(stage3dModuleOf(CUT, "look", KIT)).toBe("block");
		expect(stage3dModuleOf(CUT, "stage", KIT)).toBe("void");
		const r = set(cutDoc(), { set: { motion: "domino" } });
		expect(r.ok).toBe(true);
		const eff = effectiveStage3dCut(CUT, segOf(r.doc)?.stage3d_cut, KIT);
		expect(stage3dModuleOf(eff, "stage", KIT)).toBe("desk");
	});

	test("a segment that no 3D stage job made is refused", () => {
		const r = runner.apply(
			createDocument({ name: "x" }),
			{
				type: "stage3d.set_cut",
				params: { segment_id: "nope", set: { camera: "orbit" } },
			},
			{ actor: "human" },
		);
		expect(r.ok).toBe(false);
		expect(r.errors[0]?.code).toBe("not_found");
	});

	test("the field survives a save and the document check refuses a bad one", () => {
		const r = set(cutDoc(), { set: { look: "neon", seed: 2 } });
		const parsed = parseDocument(serializeDocument(r.doc), { kinds });
		expect(parsed.ok).toBe(true);
		const s = segOf(r.doc);
		if (!s) throw new Error("no segment");
		const bad = {
			...r.doc,
			tracks: [
				{
					...r.doc.tracks[0],
					segments: [{ ...s, stage3d_cut: { look: "Neon!", hue: 1 } }],
				},
			],
		} as unknown as VideoDocument;
		expect(
			validateDocument(bad, kinds).map((e) => `${e.code} ${e.path}`),
		).toEqual([
			"unknown_field tracks[0].segments[0].stage3d_cut.hue",
			"bad_id tracks[0].segments[0].stage3d_cut.look",
		]);
	});
});
