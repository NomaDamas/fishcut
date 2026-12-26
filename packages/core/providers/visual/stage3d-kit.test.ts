// The 3D kit as data and the 3D clip cache key (#837). The key is what decides a cut's pixels: the model, the 3D stage,
// the cut, the files of the kit modules the cut uses and the kit code. The same input gives the same key (the clip is
// used again), and a change to any of those gives another key; a module the cut does not use changes nothing.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectiveStage3dCut } from "../../commands/stage3d.ts";
import type { ModelEntry } from "../catalog.ts";
import {
	isKitModel,
	kitCutsProblem,
	loadStage3dKit,
	STAGE3D_KIT_CODE,
	STAGE3D_TOOLS_DIR,
	stage3dCutKey,
} from "./stage3d-kit.ts";

const MODEL = {
	id: "blocks-kit",
	capability: "visual_stage3d",
	served_by: "blender-unity",
	label: "kit",
	languages: ["ko"],
	default_for: [],
	params: { stage3d_file: "kit-cuts" },
} as unknown as ModelEntry;
const FRAME = { w: 64, h: 96, fps: 30 };
const CUT = {
	id: "c1",
	frames: 9,
	prop: "mug",
	motion: "present",
	stage: "void",
	camera: "orbit",
	params: { camera: { radius: 6 } },
	seed: 0,
};

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

/** A copy of the 3D tools folder to change files in (the kit and the code files the key reads). */
function toolsCopy(): string {
	const dir = mkdtempSync(join(tmpdir(), "fc-kit."));
	temps.push(dir);
	cpSync(join(STAGE3D_TOOLS_DIR, "kit"), join(dir, "kit"), { recursive: true });
	for (const rel of STAGE3D_KIT_CODE)
		if (!rel.startsWith("kit/"))
			cpSync(join(STAGE3D_TOOLS_DIR, rel), join(dir, rel), { recursive: true });
	return dir;
}

describe("the 3D kit as data (#837)", () => {
	test("every module folder is in the catalog with its names in ko and en; the defaults come from kit/defaults.json", () => {
		const kit = loadStage3dKit();
		expect(kit.defaults).toEqual({ look: "block", camera: "static" });
		const ids = (kind: string) =>
			kit.modules.filter((m) => m.kind === kind).map((m) => m.id);
		expect(ids("camera")).toContain("orbit");
		expect(ids("stage")).toEqual(["desk", "room", "turntable", "void"]);
		expect(ids("look")).toContain("block");
		for (const m of kit.modules) {
			expect(m.name.ko.length).toBeGreaterThan(0);
			expect(m.name.en.length).toBeGreaterThan(0);
		}
		const orbit = kit.modules.find((m) => m.id === "orbit");
		expect(orbit?.params?.radius).toMatchObject({ min: 2, max: 14 });
		expect(isKitModel(MODEL)).toBe(true);
		expect(isKitModel({ ...MODEL, params: {} })).toBe(false);
	});

	test("the kit itself says whether a cut renders (a value out of range, a combination it cannot do)", () => {
		expect(kitCutsProblem({ ...FRAME, cuts: [CUT] })).toBeUndefined();
		expect(
			kitCutsProblem({
				...FRAME,
				cuts: [{ ...CUT, params: { camera: { radius: 20 } } }],
			}),
		).toContain("above the maximum 14");
		expect(
			kitCutsProblem({
				...FRAME,
				cuts: [{ ...CUT, camera: "pass-through", params: {} }],
			}),
		).toContain("pass-through");
	});
});

describe("the 3D clip cache key (#837)", () => {
	const kit = loadStage3dKit();
	const key = (cut: object, more: object = {}) =>
		stage3dCutKey({
			model: MODEL,
			frame: FRAME,
			cut: cut as never,
			kit,
			...more,
		});

	test("the same input is the same key; a camera, a value, the seed, the size or the model is another", () => {
		const k = key(CUT);
		expect(k).toMatch(/^[0-9a-f]{64}$/);
		expect(key({ ...CUT })).toBe(k);
		// the editor's choices land in the cut the key reads
		const moved = effectiveStage3dCut(
			CUT,
			{ camera: "static", params: { camera: { distance: 1.5 } } },
			kit,
		);
		const others = [
			key(CUT, { model: { ...MODEL, served_by: "other-provider" } }),
			key(CUT, { model: { ...MODEL, weights: ["v2"] } }),
			...[
				{ renderer_version: "1" },
				{ renderer_version: "2" },
				{ renderer_version: "2", quality: "high" },
			].map((params) =>
				key(CUT, {
					model: { ...MODEL, params: { ...MODEL.params, ...params } },
				}),
			),
			key(moved),
			key({ ...CUT, params: { camera: { radius: 7 } } }),
			key({ ...CUT, seed: 1 }),
			key({ ...CUT, look: "neon" }),
			stage3dCutKey({
				model: MODEL,
				frame: { ...FRAME, w: 65 },
				cut: CUT,
				kit,
			}),
			stage3dCutKey({
				model: { ...MODEL, id: "other-kit" },
				frame: FRAME,
				cut: CUT,
				kit,
			}),
		];
		expect(new Set([k, ...others]).size).toBe(others.length + 1);
	});

	test("a default named or left out is the same cut, so the same key", () => {
		const { camera: _orbit, params: _radius, ...plain } = CUT;
		const k = key(plain);
		expect(key({ ...plain, camera: "static", look: "block" })).toBe(k);
		expect(key({ ...plain, params: { camera: { distance: 1 } } })).toBe(
			key({
				...plain,
				params: {
					camera: {
						distance: kit.modules.find((m) => m.id === "static")?.params
							?.distance?.default as number,
					},
				},
			}),
		);
		expect(key({ ...plain, seed: 0, cues: {} })).toBe(k);
		expect(key({ ...plain, look: "neon" })).not.toBe(k);
	});

	test("a module the cut uses or the kit code changing changes the key; another module does not", () => {
		const dir = toolsCopy();
		const at = () => key(CUT, { dir });
		const first = at();
		expect(at()).toBe(first);
		// a camera the cut does not use
		writeFileSync(join(dir, "kit/cameras/drone/module.py"), "# changed\n");
		expect(at()).toBe(first);
		// the camera it uses (orbit), the look it gets by default (block), the kit code
		writeFileSync(join(dir, "kit/cameras/orbit/module.py"), "# changed\n");
		const orbit = at();
		expect(orbit).not.toBe(first);
		writeFileSync(join(dir, "kit/looks/block/module.py"), "# changed\n");
		const block = at();
		expect(block).not.toBe(orbit);
		writeFileSync(join(dir, "unity/ShotsUnity.cs"), "// changed\n");
		expect(at()).not.toBe(block);
	});

	test("EEVEE and Unity do not reuse each other's pixels or depend on the other renderer's files", () => {
		const dir = toolsCopy();
		const unity = () => key(CUT, { dir });
		const eevee = () =>
			key(CUT, {
				dir,
				model: { ...MODEL, id: "blocks-eevee", served_by: "blender-eevee" },
			});
		const first = eevee();
		const old = unity();
		expect(first).not.toBe(old);
		writeFileSync(join(dir, "unity/ShotsUnity.cs"), "// changed\n");
		expect(eevee()).toBe(first);
		const changed = unity();
		expect(changed).not.toBe(old);
		writeFileSync(join(dir, "kit/eevee.py"), "# changed\n");
		expect(eevee()).not.toBe(first);
		expect(unity()).toBe(changed);
	});

	test("a model that is not a kit model keys on the model, the 3D stage and the cut only", () => {
		const plain = { ...MODEL, params: {} } as ModelEntry;
		const dir = toolsCopy();
		const k = stage3dCutKey({ model: plain, frame: FRAME, cut: CUT, dir });
		writeFileSync(join(dir, "kit/cameras/orbit/module.py"), "# changed\n");
		expect(stage3dCutKey({ model: plain, frame: FRAME, cut: CUT, dir })).toBe(
			k,
		);
	});
});
