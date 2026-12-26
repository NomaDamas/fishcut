// Test helper: the entries of one CapCut list that a 조각 names in extra_material_refs (read from draft_info.json text).
type Obj = { [key: string]: unknown };

/** Raw CapCut keys used by callers that must inspect the draft tree without renaming its schema. */
export const CAPCUT_DRAFT_LISTS_KEY = "materials";
export const CAPCUT_EXTRA_REFS_KEY = "extra_material_refs";

export function entriesOfSegment(
	infoText: string,
	segmentId: string,
	list: string,
): Obj[] {
	const info = JSON.parse(infoText) as {
		materials: { [list: string]: Obj[] };
		tracks: { segments: Obj[] }[];
	};
	const segment = info.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.id === segmentId);
	const refs = (segment?.extra_material_refs as string[] | undefined) ?? [];
	return (info.materials[list] ?? []).filter((e) =>
		refs.includes(e.id as string),
	);
}

/** A segment's own fields (is_tone_modify, volume ...). */
export function segmentFields(infoText: string, segmentId: string): Obj {
	const info = JSON.parse(infoText) as { tracks: { segments: Obj[] }[] };
	return (info.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.id === segmentId) ?? {}) as Obj;
}
