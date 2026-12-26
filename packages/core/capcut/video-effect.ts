// Reads the standalone video effect shape observed in CapCut 9.8 (#1424).
import { type DraftFolder, jsonOf } from "./draft/draft-folder.ts";
import { CAPCUT_ID } from "./ids.ts";
import { toJs } from "./json-lossless.ts";
import { asInt, asObj, isObj, type Obj } from "./mapping.ts";
import { jsonEquals } from "./namespace.ts";
import {
	TEMPLATE_NEW_VERSION,
	VIDEO_EFFECT_DEFAULTS,
	videoEffectSegmentHasDefaults,
} from "./new-entries.ts";

export class EffectDraftError extends Error {
	constructor(
		readonly code: "bad_request" | "needs_mapping",
		message: string,
	) {
		super(message);
	}
}
const fail = (code: EffectDraftError["code"], message: string): never => {
	throw new EffectDraftError(code, message);
};
const items = (value: unknown): Obj[] =>
	Array.isArray(value) ? value.filter(isObj) : [];
// These fields establish the standalone shape even when other defaults are omitted.
// Compare their values with the same templates that produce the new effect.
const requiredSegmentFields = [
	"source_timerange",
	"clip",
	"state",
	"visible",
	"speed",
	"volume",
	"enable_lut",
	"enable_adjust",
	"render_timerange",
	"extra_material_refs",
	"keyframe_refs",
	"common_keyframes",
];
const requiredEffectFields = [
	"type",
	"sub_type",
	"item_effect_type",
	"apply_target_type",
	"bind_segment_id",
	"time_range",
	"apply_time_range",
	"value",
	"common_keyframes",
	"effect_mask",
	"disable_effect_faces",
	"platform",
	"source_platform",
	"version",
	"formula_id",
	"transparent_params",
	"sdk_extra",
	"aigc_current_artifact_cnt",
];
const hasFields = (node: Obj, keys: readonly string[]) =>
	keys.every((key) => Object.hasOwn(node, key));

export function effectTimeline(draft: DraftFolder, role: string): Obj {
	const file = jsonOf(draft, draft.timelinePath);
	const info = file && asObj(toJs(file.root));
	if (!info)
		return fail("bad_request", `the ${role} has no plain active timeline`);
	if (info.new_version !== TEMPLATE_NEW_VERSION)
		return fail(
			"needs_mapping",
			`the ${role} needs a CapCut 9.8.0 (193.0.0) timeline`,
		);
	return info;
}

/** Material, track and segment ids share the same namespace in the core document. */
export function timelineIdCounts(info: Obj): Map<string, number> {
	const tracks = items(info.tracks);
	const nodes = [
		...Object.values(asObj(info.materials) ?? {}).flatMap(items),
		...tracks,
		...tracks.flatMap((track) => items(track.segments)),
	];
	const ids = new Map<string, number>();
	for (const node of nodes) {
		if (typeof node.id !== "string") continue;
		const id = node.id.toLowerCase();
		ids.set(id, (ids.get(id) ?? 0) + 1);
	}
	return ids;
}

export interface SavedVideoEffect {
	readonly path: string;
	readonly name: string;
	readonly categoryId: string;
	readonly categoryName: string;
	readonly adjustParams: unknown;
}

export function savedVideoEffects(
	info: Obj,
	resource: string,
): SavedVideoEffect[] {
	const materials = items(asObj(info.materials)?.video_effects).filter(
		(m) => m.resource_id === resource || m.effect_id === resource,
	);
	const ids = timelineIdCounts(info);
	const tracks = items(info.tracks);
	const candidates: SavedVideoEffect[] = [];
	let firstProblem: EffectDraftError | undefined;
	for (const material of materials) {
		try {
			candidates.push(readCandidate(material, resource, tracks, ids));
		} catch (error) {
			if (!(error instanceof EffectDraftError)) throw error;
			firstProblem ??= error;
		}
	}
	if (candidates.length === 0 && firstProblem) throw firstProblem;
	return candidates;
}

function readCandidate(
	material: Obj,
	resource: string,
	tracks: readonly Obj[],
	ids: ReadonlyMap<string, number>,
): SavedVideoEffect {
	const id = material.id;
	const uniqueId = (value: unknown): value is string =>
		typeof value === "string" &&
		CAPCUT_ID.test(value) &&
		ids.get(value.toLowerCase()) === 1;
	if (!uniqueId(id))
		return fail(
			"bad_request",
			"the saved effect has an invalid or duplicate asset id",
		);
	const linked = tracks.flatMap((track) =>
		items(track.segments).flatMap((segment) =>
			segment.material_id === id ? [{ track, segment }] : [],
		),
	);
	const link = linked[0];
	if (
		linked.length !== 1 ||
		!link ||
		link.track.type !== "effect" ||
		!uniqueId(link.track.id) ||
		!uniqueId(link.segment.id)
	)
		return fail(
			"bad_request",
			"the saved effect asset must be linked to exactly one 조각 on an effect track",
		);
	if (
		tracks.some((track) =>
			items(track.segments).some(
				(segment) =>
					Array.isArray(segment.extra_material_refs) &&
					segment.extra_material_refs.some(
						(r) =>
							typeof r === "string" && r.toLowerCase() === id.toLowerCase(),
					),
			),
		)
	)
		return fail(
			"bad_request",
			"the saved effect has a secondary segment reference",
		);
	const { segment } = link;
	const at = asInt(asObj(segment.target_timerange)?.start);
	const duration = asInt(asObj(segment.target_timerange)?.duration);
	if (
		!hasFields(segment, requiredSegmentFields) ||
		asInt(segment.render_index) === undefined ||
		asInt(segment.track_render_index) === undefined ||
		at === undefined ||
		at < 0 ||
		duration === undefined ||
		duration <= 0 ||
		!Number.isSafeInteger(at + duration) ||
		link.track.flag !== 0 ||
		link.track.attribute !== 0 ||
		!videoEffectSegmentHasDefaults(segment) ||
		Object.hasOwn(segment, "owned_entries")
	)
		return fail(
			"bad_request",
			"the saved effect 조각 is malformed or has unsupported links or keyframes",
		);
	if (
		material.resource_id !== resource ||
		material.effect_id !== resource ||
		!hasFields(material, requiredEffectFields) ||
		Object.entries(VIDEO_EFFECT_DEFAULTS).some(
			([key, expected]) =>
				Object.hasOwn(material, key) && !jsonEquals(material[key], expected),
		) ||
		typeof material.path !== "string" ||
		Object.hasOwn(material, "list") ||
		Object.hasOwn(material, "new_entry")
	)
		return fail(
			"bad_request",
			"the saved effect asset is not a standalone video effect with the supported default settings",
		);
	const {
		name,
		category_id: categoryId,
		category_name: categoryName,
	} = material;
	if (
		typeof name !== "string" ||
		name.trim() === "" ||
		typeof categoryId !== "string" ||
		typeof categoryName !== "string"
	)
		return fail(
			"bad_request",
			"the saved effect display name and category must be strings",
		);
	return {
		path: material.path,
		name,
		categoryId,
		categoryName,
		adjustParams: material.adjust_params,
	};
}
