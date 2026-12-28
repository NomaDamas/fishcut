// A person's choices for one 3D cut (#837; glossary 키트 모듈, 다시 만들기). A 3D cut segment's asset was made from a kit
// cut (`provenance.params.cut`, apps/server/src/stage3d-jobs.ts); `stage3d.set_cut` writes the person's module picks and
// values to `segment.stage3d_cut`, one history entry per change, and renders nothing. 다시 만들기 (the job
// visual3d.regenerate_cut) renders the effective cut: the asset's cut with the segment's choices laid over it.
//
// The module catalog (packages/core/providers/visual/stage3d/kit, read by packages/core/providers/visual/stage3d-kit.ts,
// its shape in providers/visual/stage3d-kit-schema.ts) is plain data handed in by whoever builds the command list; without it the command still checks the shape and the kit checks the rest when
// the cut is made again (`./fishcut 3d render --dry-run`, the one full check of combinations).
import type {
	Asset,
	Stage3dCutEdits,
	VideoDocument,
} from "../document/index.ts";
import {
	canonicalJson,
	type Json,
	STAGE3D_MODULE_KINDS,
	type Stage3dModuleKind,
} from "../kernel/index.ts";
import {
	normalizeStage3dCut,
	type Stage3dKit,
	stage3dKitModule,
	stage3dModuleOf,
	stage3dValueProblem,
} from "../providers/visual/stage3d-kit-schema.ts";
import { CommandHandler } from "./command.ts";
import { locateSegment, updateSegment, without } from "./edit.ts";
import { isObject, type JsonObject, type Params } from "./params.ts";
import { fail } from "./types.ts";

/** The editable kit cut, excluding browser skills whose parameters belong to the skill. */
export function stage3dBaseCut(
	asset: Asset | undefined,
): JsonObject | undefined {
	const made = asset?.provenance?.params;
	if (!isObject(made?.cut) || !isObject(made?.stage3d)) return undefined;
	if ("skill_renderer" in made.stage3d) return undefined;
	return made.cut;
}

/**
 * The cut 다시 만들기 renders: `base` with the person's choices laid over it. A kind whose module changed starts its values
 * from the person's only (the old module's values do not fit the new one).
 */
export function effectiveStage3dCut(
	base: JsonObject,
	edits: Stage3dCutEdits | undefined,
	kit?: Stage3dKit,
): JsonObject {
	if (!edits) return base;
	const ids: { [key: string]: Json } = { ...base };
	for (const kind of STAGE3D_MODULE_KINDS)
		if (edits[kind] !== undefined) ids[kind] = edits[kind] as string;
	if (edits.seed !== undefined) ids.seed = edits.seed;
	const baseParams = isObject(base.params) ? base.params : {};
	const params: { [kind: string]: Json } = {};
	for (const kind of STAGE3D_MODULE_KINDS) {
		const same =
			stage3dModuleOf(base, kind, kit) === stage3dModuleOf(ids, kind, kit);
		const values = {
			...(same && isObject(baseParams[kind]) ? baseParams[kind] : {}),
			...(edits.params?.[kind] ?? {}),
		};
		if (Object.keys(values).length > 0) params[kind] = values;
	}
	const { params: _old, ...rest } = ids;
	return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

/** True when 다시 만들기 would render something other than the asset's cut (both normalized: a default picked by name is no change). */
export function stage3dCutChanged(
	base: JsonObject,
	edits: Stage3dCutEdits | undefined,
	kit?: Stage3dKit,
): boolean {
	return (
		canonicalJson(
			normalizeStage3dCut(effectiveStage3dCut(base, edits, kit), kit),
		) !== canonicalJson(normalizeStage3dCut(base, kit))
	);
}

const KINDS = STAGE3D_MODULE_KINDS as readonly string[];

function refuse(path: string, message: string): never {
	return fail("bad_params", path, message);
}

export class SetStage3dCutCommand extends CommandHandler {
	readonly type = "stage3d.set_cut";
	readonly description =
		"Pick 3D kit modules and values for a 3D cut segment (stored on the segment; renders nothing until visual3d.regenerate_cut). null takes a choice back to the cut that made the clip";
	readonly params = {
		segment_id: "A segment whose asset a 3D stage job made",
		set: "Any of stage, camera, motion, look, prop (kit module ids, listed by the CLI's `3d list`) and seed; null drops the choice",
		params:
			"Module values by kind, e.g. {camera: {radius: 5}}; null drops the value. A kind whose module changes loses its values",
	};

	constructor(
		private readonly kit: () => Stage3dKit | undefined = () => undefined,
	) {
		super();
	}

	run(doc: VideoDocument, p: Params): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const set = p.optObject("set");
		const values = p.optObject("params");
		p.done();
		if (!set && !values) refuse("params", "give set, params or both");
		const asset = doc.assets.find((a) => a.id === loc.segment.asset_id);
		const base = stage3dBaseCut(asset);
		if (!base)
			refuse(
				"params.segment_id",
				`segment "${loc.segment.id}" does not have an editable 3D kit cut`,
			);
		const kit = this.kit();
		const before = loc.segment.stage3d_cut ?? {};
		const next = { ...before } as { [key: string]: Json };
		const nextParams: { [kind: string]: { [name: string]: Json } } = {};
		for (const [kind, named] of Object.entries(before.params ?? {}))
			nextParams[kind] = { ...named };
		// the module the cut has now, with what is picked so far
		const moduleNow = (kind: Stage3dModuleKind) =>
			stage3dModuleOf(
				effectiveStage3dCut(base, next as Stage3dCutEdits, kit),
				kind,
				kit,
			);

		for (const [key, value] of Object.entries(set ?? {})) {
			const path = `params.set.${key}`;
			if (key === "seed") {
				if (value === null) delete next.seed;
				else if (
					typeof value === "number" &&
					Number.isSafeInteger(value) &&
					value >= 0
				)
					next.seed = value;
				else refuse(path, "seed must be a non-negative integer");
				continue;
			}
			if (!KINDS.includes(key))
				refuse(
					path,
					`set takes ${[...STAGE3D_MODULE_KINDS, "seed"].join(", ")}`,
				);
			const kind = key as Stage3dModuleKind;
			const was = moduleNow(kind);
			if (value === null) delete next[kind];
			else if (typeof value !== "string" || value === "")
				refuse(path, `${kind} must be a kit module id`);
			else if (kit && !stage3dKitModule(kit, kind, value))
				refuse(
					path,
					`the 3D kit has no ${kind} "${value}" (${kit.modules
						.filter((m) => m.kind === kind)
						.map((m) => m.id)
						.join(", ")})`,
				);
			else next[kind] = value;
			if (moduleNow(kind) !== was) delete nextParams[kind];
		}

		for (const [key, named] of Object.entries(values ?? {})) {
			const path = `params.params.${key}`;
			if (!KINDS.includes(key))
				refuse(path, `params are by kind: ${STAGE3D_MODULE_KINDS.join(", ")}`);
			if (!isObject(named)) refuse(path, `${key} values must be an object`);
			const kind = key as Stage3dModuleKind;
			const module = stage3dKitModule(kit, kind, moduleNow(kind));
			if (kit && !module) refuse(path, `the cut has no ${kind} module to set`);
			const out = { ...(nextParams[kind] ?? {}) };
			for (const [name, value] of Object.entries(named)) {
				const vpath = `${path}.${name}`;
				if (value === null) {
					delete out[name];
					continue;
				}
				if (module) {
					const spec = module.params?.[name];
					if (!spec)
						refuse(
							vpath,
							`${kind} "${module.id}" has no value "${name}" (${
								Object.keys(module.params ?? {}).join(", ") || "none"
							})`,
						);
					const bad = stage3dValueProblem(spec, value);
					if (bad) refuse(vpath, `${kind} "${module.id}" ${name}: ${bad}`);
				}
				out[name] = value;
			}
			if (Object.keys(out).length > 0) nextParams[kind] = out;
			else delete nextParams[kind];
		}

		delete next.params;
		if (Object.keys(nextParams).length > 0) next.params = nextParams;
		const segment =
			Object.keys(next).length > 0
				? { ...loc.segment, stage3d_cut: next as Stage3dCutEdits }
				: without(loc.segment, "stage3d_cut");
		return updateSegment(doc, loc, segment);
	}
}
