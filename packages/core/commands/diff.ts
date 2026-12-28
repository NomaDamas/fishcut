// Changed nodes between two documents by reference comparison. Commands copy only the nodes they change
// (structural sharing), so an untouched node is the same object in both documents and is skipped without
// looking inside. Cost grows with the number of changed tracks, not with the document size.
import type {
	Asset,
	Segment,
	Track,
	VideoDocument,
} from "../document/index.ts";
import type { ChangeKind, Changes } from "./types.ts";

interface Identified {
	readonly id: string;
}

const byId = <T extends Identified>(list: readonly T[]): Map<string, T> =>
	new Map(list.map((item) => [item.id, item]));

function diffList<T extends Identified>(
	a: readonly T[],
	b: readonly T[],
	out: Map<string, ChangeKind>,
): void {
	if (a === b) return;
	const before = byId(a);
	for (const item of b) {
		const old = before.get(item.id);
		if (old === undefined) out.set(item.id, "add");
		else if (old !== item) out.set(item.id, "update");
		before.delete(item.id);
	}
	for (const id of before.keys()) out.set(id, "remove");
}

/** Track fields other than segments differ (name, layer, flags, main mark). */
function trackHeaderChanged(a: Track, b: Track): boolean {
	return (
		a.name !== b.name ||
		a.type !== b.type ||
		a.layer !== b.layer ||
		a.muted !== b.muted ||
		a.hidden !== b.hidden ||
		a.locked !== b.locked ||
		a.main?.magnet !== b.main?.magnet
	);
}

export function diffDocuments(a: VideoDocument, b: VideoDocument): Changes {
	const out = new Map<string, ChangeKind>();
	if (a === b) return {};

	if (a.tracks !== b.tracks) {
		const before = byId(a.tracks);
		// Segment changes are collected per id over the whole document so a segment that left one track and
		// appeared on another is one "move", not a remove plus an add.
		const removedSegs = new Set<string>();
		const addedSegs = new Set<string>();
		const segChanges = new Map<string, ChangeKind>();
		const visit = (
			oldSegs: readonly Segment[],
			newSegs: readonly Segment[],
		) => {
			const local = new Map<string, ChangeKind>();
			diffList(oldSegs, newSegs, local);
			for (const [id, kind] of local) {
				if (kind === "add") addedSegs.add(id);
				else if (kind === "remove") removedSegs.add(id);
				else segChanges.set(id, kind);
			}
		};
		for (const track of b.tracks) {
			const old = before.get(track.id);
			if (old === undefined) {
				out.set(track.id, "add");
				visit([], track.segments);
			} else if (old !== track) {
				if (trackHeaderChanged(old, track)) out.set(track.id, "update");
				visit(old.segments, track.segments);
			}
			before.delete(track.id);
		}
		for (const [id, track] of before) {
			out.set(id, "remove");
			visit(track.segments, []);
		}
		for (const id of addedSegs)
			segChanges.set(id, removedSegs.delete(id) ? "move" : "add");
		for (const id of removedSegs) segChanges.set(id, "remove");
		for (const [id, kind] of segChanges) out.set(id, kind);
	}

	diffList<Asset>(a.assets, b.assets, out);
	diffList(a.slots, b.slots, out);
	if (a.script !== b.script) diffList(a.script.lines, b.script.lines, out);
	if (a.notes !== b.notes) diffList(a.notes ?? [], b.notes ?? [], out);
	if (a.guides !== b.guides) diffList(a.guides ?? [], b.guides ?? [], out);
	if (
		a.name !== b.name ||
		a.canvas !== b.canvas ||
		a.id !== b.id ||
		a.frame !== b.frame ||
		a.style !== b.style ||
		a.template_snapshot !== b.template_snapshot ||
		a.language !== b.language ||
		a.derived_from !== b.derived_from ||
		a.script.readings !== b.script.readings ||
		a.grid !== b.grid ||
		a.capcut !== b.capcut ||
		a.draft_links !== b.draft_links
	)
		// Older documents could also use the project UUID for a child. Keep both changes addressable.
		out.set(out.has(b.id) ? "@document" : b.id, "update");
	return Object.fromEntries(out);
}
