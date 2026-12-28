// The entries of one list of a draft's JSON (`texts`, `stickers`, ...): a plain reader for tests and tools that look
// at what a draft file holds without going through the document. Plain objects in, plain objects out.

/** The entries of list `name` of a parsed `draft_info.json`, or an empty list. */
export function entriesOf(
	draftInfo: unknown,
	name: string,
): { [key: string]: unknown }[] {
	const root = draftInfo as { [k: string]: unknown } | null;
	const lists = root?.materials as { [k: string]: unknown } | undefined;
	const list = lists?.[name];
	return Array.isArray(list) ? (list as { [key: string]: unknown }[]) : [];
}

/** The primary entry of `segment` in list `name` (its `material_id`), or undefined. */
export function primaryEntry(
	draftInfo: unknown,
	segment: { [key: string]: unknown },
	name: string,
): { [key: string]: unknown } | undefined {
	const id = segment.material_id;
	return typeof id === "string"
		? entriesOf(draftInfo, name).find((entry) => entry.id === id)
		: undefined;
}

/** Adds `entry` to list `name` of a parsed `draft_info.json` and makes segment `segmentId` own it (for tests and tools). */
export function attachEntry(
	draftInfo: unknown,
	segmentId: string,
	name: string,
	entry: { [key: string]: unknown },
): void {
	const root = draftInfo as {
		[k: string]: unknown;
		tracks?: { segments?: { [k: string]: unknown }[] }[];
	};
	const lists = root.materials as { [k: string]: unknown[] };
	const list = lists[name] ?? [];
	lists[name] = list;
	list.push(entry);
	for (const t of root.tracks ?? [])
		for (const s of t.segments ?? [])
			if (s.id === segmentId)
				(s.extra_material_refs as unknown[]).push(entry.id);
}

/** The segment of a parsed `draft_info.json` that shows entry `entryId` (its `material_id`), or undefined. */
export function segmentOfEntry(
	draftInfo: unknown,
	entryId: unknown,
): { [key: string]: unknown } | undefined {
	const root = draftInfo as {
		tracks?: { segments?: { [k: string]: unknown }[] }[];
	} | null;
	for (const t of root?.tracks ?? [])
		for (const s of t.segments ?? []) if (s.material_id === entryId) return s;
	return undefined;
}
