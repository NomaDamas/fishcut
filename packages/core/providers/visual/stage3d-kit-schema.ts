// The 3D kit's module.json shape and the pure helpers over it (#837, #1873; glossary 키트 모듈): what one kit module says
// (`Stage3dKitModule`, `Stage3dParamSpec`), the kit as a whole (`Stage3dKit`), the module a cut uses for a kind, the cut
// with what the kit fills in (`normalizeStage3dCut`) and whether a value fits a module value. Pure data and functions, no
// `node:`, so the editor's inspector (apps/web) reads them with the daemon (the kit is read from the folders by
// providers/visual/stage3d-kit.ts, the `stage3d.set_cut` command and the effective cut are in commands/stage3d.ts).
// The kit's registry.py owns the shape and checks it with `./fishcut 3d check`.
import {
	type Json,
	STAGE3D_MODULE_KINDS,
	type Stage3dModuleKind,
} from "../../kernel/index.ts";

type Obj = { readonly [key: string]: Json };
type Words = { readonly ko: string; readonly en: string };

const isObj = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** One value a module takes (module.json `params.<name>`). */
export interface Stage3dParamSpec {
	readonly type: string;
	readonly default: Json;
	readonly label: Words;
	readonly min?: number;
	readonly max?: number;
	readonly enum?: readonly Json[];
	readonly optional?: boolean;
}

/** One kit module as its module.json says (the fields the editor reads). */
export interface Stage3dKitModule {
	readonly id: string;
	readonly kind: Stage3dModuleKind;
	readonly name: Words;
	readonly description?: Words;
	readonly params?: { readonly [name: string]: Stage3dParamSpec };
	/** Motions: the stage a cut gets when it names none. */
	readonly default_stage?: string;
}

/** The modules one kit offers and what a cut gets when it names no look or camera (kit/defaults.json). */
export interface Stage3dKit {
	readonly defaults: { readonly look: string; readonly camera: string };
	readonly modules: readonly Stage3dKitModule[];
}

/** Value types the editor and `stage3d.set_cut` can set; the others (cells, image, points, records) stay in the 3D stage file. */
export const STAGE3D_EDITABLE_TYPES = [
	"number",
	"integer",
	"boolean",
	"string",
	"strings",
	"enum",
	"color",
] as const;

export function stage3dKitModule(
	kit: Stage3dKit | undefined,
	kind: Stage3dModuleKind,
	id: string | undefined,
): Stage3dKitModule | undefined {
	if (!kit || !id) return undefined;
	return kit.modules.find((m) => m.kind === kind && m.id === id);
}

/** The module a cut uses for `kind`: the one it names, else the kit default (stage: its motion's default stage). */
export function stage3dModuleOf(
	cut: Obj,
	kind: Stage3dModuleKind,
	kit?: Stage3dKit,
): string | undefined {
	const named = cut[kind];
	if (typeof named === "string" && named !== "") return named;
	if (kind === "look" || kind === "camera") return kit?.defaults[kind];
	if (kind === "stage") {
		const motion = typeof cut.motion === "string" ? cut.motion : undefined;
		return stage3dKitModule(kit, "motion", motion)?.default_stage;
	}
	return undefined;
}

/**
 * A cut with what the kit fills in written out (module data, as the kit's resolve_cut does): every module kind's id
 * (kit defaults, the motion's default stage), every module value (module defaults under the cut's own), seed 0 and no
 * cues. Two cuts that normalize the same render the same; without a kit the cut is returned as it is.
 */
export function normalizeStage3dCut(cut: Obj, kit?: Stage3dKit): Obj {
	if (!kit) return cut;
	const out: { [key: string]: Json } = { ...cut };
	const given = isObj(cut.params) ? cut.params : {};
	const params: { [kind: string]: Json } = {};
	for (const kind of STAGE3D_MODULE_KINDS) {
		const id = stage3dModuleOf(cut, kind, kit);
		if (!id) continue;
		out[kind] = id;
		const values: { [name: string]: Json } = {};
		for (const [name, spec] of Object.entries(
			stage3dKitModule(kit, kind, id)?.params ?? {},
		))
			values[name] = spec.default;
		Object.assign(values, isObj(given[kind]) ? given[kind] : {});
		params[kind] = values;
	}
	out.params = params;
	out.seed = cut.seed ?? 0;
	out.cues = cut.cues ?? {};
	return out;
}

/** Why `value` does not fit a module value, or undefined (the editable types; mirrors the kit's own check). */
export function stage3dValueProblem(
	spec: Stage3dParamSpec,
	value: Json,
): string | undefined {
	switch (spec.type) {
		case "number":
		case "integer":
			if (typeof value !== "number" || !Number.isFinite(value))
				return `${JSON.stringify(value)} is not a number`;
			if (spec.type === "integer" && !Number.isInteger(value))
				return `${value} is not an integer`;
			if (spec.min !== undefined && value < spec.min)
				return `${value} is below the minimum ${spec.min}`;
			if (spec.max !== undefined && value > spec.max)
				return `${value} is above the maximum ${spec.max}`;
			return undefined;
		case "boolean":
			return typeof value === "boolean"
				? undefined
				: `${JSON.stringify(value)} is not true or false`;
		case "string":
			return typeof value === "string" ? undefined : "is not text";
		case "strings":
			return Array.isArray(value) &&
				value.length > 0 &&
				value.every((x) => typeof x === "string" && x !== "")
				? undefined
				: "must be a non-empty list of non-empty text";
		case "enum":
			return (spec.enum ?? []).includes(value)
				? undefined
				: `${JSON.stringify(value)} is not one of ${JSON.stringify(spec.enum ?? [])}`;
		case "color":
			return typeof value === "string" &&
				(/^[0-9a-fA-F]{6}$/.test(value) || (value === "" && spec.optional))
				? undefined
				: `${JSON.stringify(value)} is not a six-digit hex colour`;
		default:
			return `a ${spec.type} value is not set here; edit the 3D stage file`;
	}
}
