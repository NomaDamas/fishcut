// Applying the cut suggestions a person picked (glossary 잘라 낼 구간 제안, #672): the commands that take those parts out of
// the segments that play the asset and close each gap. Pure: the document and the picked suggestions in, one command
// list out; the caller sends it as ONE batch (one history entry, one undo). Nothing here asks a provider.
//
// A suggestion is on the asset's clock. Every segment of the asset whose range holds (part of) it is cut there:
//   split at the end, split at the start, delete the part between (a part at an edge of the segment is one split).
// Then the gap closes: every other segment on the SAME track that starts at or after the cut moves left by the
// cut's length. Segments on other tracks stay where they are (a title or music on its own track keeps its time): the
// deletes keep the main segment's 딸린 조각 (`dependents: "keep"`, glossary).
import {
	findAsset,
	magnetWorks,
	newId,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { localTimeAtSource } from "../planner/speed.ts";
import type { CutSuggestions } from "./types.ts";

export class CutError extends Error {
	constructor(
		readonly code: "stale" | "unknown_pick" | "blocked" | "nothing_to_cut",
		message: string,
	) {
		super(message);
	}
}

/** A command as the daemon takes it (params always present). */
export interface CutCommand {
	readonly type: string;
	readonly params: { readonly [key: string]: Json };
}

export interface CutPlan {
	readonly commands: CutCommand[];
	/** The picked suggestion ids the plan covers. */
	readonly picked: readonly string[];
	/** Length taken out of the timeline in total, µs. */
	readonly removed_us: number;
}

interface Cut {
	readonly a: number;
	readonly b: number;
}

/** Overlapping or touching spans become one. */
function merge(spans: readonly Cut[]): Cut[] {
	const out: Cut[] = [];
	for (const s of [...spans].sort((x, y) => x.a - y.a)) {
		const last = out.at(-1);
		if (last && s.a <= last.b)
			out[out.length - 1] = { a: last.a, b: Math.max(last.b, s.b) };
		else out.push(s);
	}
	return out;
}

/**
 * The commands for the picked suggestions (`pick`: their ids). Throws CutError when the asset changed since the
 * suggestions were made (`stale`), an id is not in the result (`unknown_pick`), a suggestion may only be looked at
 * (`blocked`), or no segment plays any picked part any more (`nothing_to_cut`).
 */
export function cutCommands(
	doc: VideoDocument,
	result: CutSuggestions,
	pick: readonly string[],
): CutPlan {
	const asset = findAsset(doc, result.asset_id);
	if (!asset || asset.source?.sha256 !== result.asset_sha256)
		throw new CutError(
			"stale",
			`asset ${result.asset_id} changed or is gone since the suggestions were made; run cuts suggest again`,
		);
	const chosen = [...new Set(pick)].map((id) => {
		const s = result.suggestions.find((x) => x.id === id);
		if (!s)
			throw new CutError(
				"unknown_pick",
				`no suggestion "${id}" in this result`,
			);
		if (!s.selectable)
			throw new CutError(
				"blocked",
				`suggestion ${id} (${s.kind}) is only shown: ${s.blocked ?? "differs"}; cut it by hand if it is meant`,
			);
		return s;
	});
	const spans = merge(chosen.map((s) => ({ a: s.from_us, b: s.to_us })));

	// where each segment of the asset is cut, on the timeline
	const cutsOf = new Map<
		string,
		{ trackIndex: number; seg: Segment; cuts: Cut[] }
	>();
	for (const [trackIndex, track] of doc.tracks.entries())
		for (const seg of track.segments) {
			if (seg.asset_id !== result.asset_id || !seg.source) continue;
			const { in_us, out_us } = seg.source;
			const cuts: Cut[] = [];
			for (const s of spans) {
				const from = Math.max(s.a, in_us);
				const to = Math.min(s.b, out_us);
				if (to <= from) continue;
				// The stored source range has whole-µs endpoints. A split's preserved clock may start
				// or end between them: picking that edge covers the timeline edge itself.
				const a =
					seg.at_us +
					(from === in_us ? 0 : Math.round(localTimeAtSource(seg, from)));
				const b =
					seg.at_us +
					(to === out_us
						? seg.duration_us
						: Math.round(localTimeAtSource(seg, to)));
				if (b > a) cuts.push({ a, b });
			}
			if (cuts.length > 0) cutsOf.set(seg.id, { trackIndex, seg, cuts });
		}
	if (cutsOf.size === 0)
		throw new CutError(
			"nothing_to_cut",
			"no segment plays any of the picked parts",
		);

	const commands: CutCommand[] = [];
	const deleted = new Set<string>();
	const pieces: { trackIndex: number; id: string; at: number }[] = [];
	const push = (type: string, params: CutCommand["params"]) =>
		commands.push({ type, params });
	const split = (segment_id: string, at_us: number) => {
		const new_id = newId("seg");
		push("segment.split", { segment_id, at_us, new_id });
		return new_id;
	};
	const remove = (segment_id: string) =>
		push("segment.delete", { segment_id, dependents: "keep" });
	// latest first: on a main track with the magnet on each delete pulls what comes after it, so cutting from the end
	// keeps the times of the cuts still to make where they were
	const latestFirst = [...cutsOf.values()].sort(
		(a, b) => b.seg.at_us - a.seg.at_us,
	);
	for (const { trackIndex, seg, cuts } of latestFirst) {
		let end = seg.at_us + seg.duration_us;
		for (const cut of [...cuts].reverse()) {
			if (cut.b < end)
				pieces.push({ trackIndex, id: split(seg.id, cut.b), at: cut.b });
			if (cut.a > seg.at_us) remove(split(seg.id, cut.a));
			else {
				remove(seg.id);
				deleted.add(seg.id);
			}
			end = cut.a;
		}
	}

	// close the gaps, track by track
	const removedOn = new Map<number, Cut[]>();
	for (const { trackIndex, cuts } of cutsOf.values())
		removedOn.set(trackIndex, [...(removedOn.get(trackIndex) ?? []), ...cuts]);
	let removed = 0;
	for (const [trackIndex, cuts] of removedOn) {
		removed += cuts.reduce((n, c) => n + (c.b - c.a), 0);
		// the magnet already closed this track's gaps in each segment.delete (glossary 자석)
		const track = doc.tracks[trackIndex];
		if (track && magnetWorks(track)) continue;
		const shift = (at: number) =>
			cuts.reduce((n, c) => (c.b <= at ? n + (c.b - c.a) : n), 0);
		const movable = [
			...(track?.segments ?? [])
				.filter((s) => !deleted.has(s.id))
				.map((s) => ({ id: s.id, at: s.at_us })),
			...pieces.filter((p) => p.trackIndex === trackIndex),
		];
		for (const m of movable) {
			const by = shift(m.at);
			if (by > 0) push("segment.move", { segment_id: m.id, at_us: m.at - by });
		}
	}
	return { commands, picked: chosen.map((s) => s.id), removed_us: removed };
}
