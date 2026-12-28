// A split clock in fishcut.json refines the native timeranges. If CapCut changes how a segment plays,
// the saved mapping no longer describes that segment. Moving it on the timeline leaves the mapping usable.
import { createHash } from "node:crypto";
import { canonicalJson, type Json } from "../kernel/index.ts";
import { asObj, type Obj } from "./mapping.ts";

export function nativeClockSignature(
	segment: Obj,
	material: Obj | undefined,
	speeds: readonly Json[],
): string {
	return createHash("sha256")
		.update(
			canonicalJson({
				material: segment.material_id ?? null,
				media_duration: material?.duration ?? null,
				media_path: material?.path ?? null,
				reverse_path: segment.reverse ? (material?.reverse_path ?? null) : null,
				duration: asObj(segment.target_timerange)?.duration ?? null,
				source: segment.source_timerange ?? null,
				speed: segment.speed ?? null,
				reverse: segment.reverse ?? null,
				loop: segment.is_loop ?? null,
				speeds,
			}),
		)
		.digest("hex");
}

/** Sign the actual fields emitted in the copy, including an imported compound's retained inner draft. */
export function writtenClockSignatures(
	timeline: Obj,
	requested: ReadonlySet<string>,
): Map<string, string> {
	const found = new Map<string, string>();
	const visit = (draft: Obj) => {
		const materials = asObj(draft.materials);
		const sources = new Map<string, Obj>();
		const speeds = new Map<string, Json>();
		for (const [list, items] of Object.entries(materials ?? {})) {
			if (!Array.isArray(items)) continue;
			for (const raw of items) {
				const entry = asObj(raw);
				if (!entry || typeof entry.id !== "string") continue;
				if (list === "speeds") speeds.set(entry.id, entry);
				else if (!sources.has(entry.id)) sources.set(entry.id, entry);
			}
		}
		for (const raw of Array.isArray(draft.tracks) ? draft.tracks : []) {
			const track = asObj(raw);
			for (const item of Array.isArray(track?.segments) ? track.segments : []) {
				const segment = asObj(item);
				if (
					!segment ||
					typeof segment.id !== "string" ||
					found.has(segment.id) ||
					!requested.has(segment.id)
				)
					continue;
				const refs = Array.isArray(segment.extra_material_refs)
					? segment.extra_material_refs
					: [];
				const linked = refs.flatMap((ref) =>
					typeof ref === "string" && speeds.has(ref)
						? [speeds.get(ref) as Json]
						: [],
				);
				found.set(
					segment.id,
					nativeClockSignature(
						segment,
						typeof segment.material_id === "string"
							? sources.get(segment.material_id)
							: undefined,
						linked,
					),
				);
			}
		}
		if (found.size === requested.size) return;
		for (const raw of Array.isArray(materials?.drafts)
			? materials.drafts
			: []) {
			const inner = asObj(asObj(raw)?.draft);
			if (inner) visit(inner);
		}
	};
	if (requested.size) visit(timeline);
	return found;
}
