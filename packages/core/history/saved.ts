// A history kept on disk (#1376): the undo and redo entries of a project, so undo goes on after the daemon restarts.
// Entries are snapshot pairs that share most of their nodes (a command copies only what it changes), so the file keeps
// every distinct thing once: nodes (the document's own fields, each asset, each track's own fields, each 조각), lists
// of node numbers (a track's 조각, the assets) and tracks (a track node and its 조각 list). A snapshot is three numbers.
// A track's 조각 list that differs from the same track's list in the snapshot before it in a few places is kept as those
// places (a patch), so an entry adds about the nodes it changed, however many 조각 the track holds. Pure: text in,
// text out.

import { diffDocuments } from "../commands/index.ts";
import type { Track, VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { redactSecrets } from "../protocol/failure.ts";
import { type HistoryEntry, remembered } from "./history.ts";

export const SAVED_HISTORY_SCHEMA = "fishcut.history";
/** Where a project keeps its saved history, relative to the project folder. */
export const SAVED_HISTORY_FILE = ".fishcut/history.json";

export class SavedHistoryReadError extends Error {
	readonly code = "history_corrupt" as const;
}

interface SavedSnapshot {
	/** Node of the document without its assets and tracks. */
	readonly root: number;
	/** List of the asset nodes. */
	readonly assets: number;
	/** List of the tracks (indexes into `tracks`). */
	readonly tracks: number;
}

interface SavedTrack {
	/** Node of the track without its 조각. */
	readonly node: number;
	/** List of its 조각 nodes. */
	readonly segments: number;
}

interface SavedEntry {
	readonly id: string;
	readonly actor: string;
	readonly label: string;
	readonly group?: string;
	readonly commands: readonly string[];
	readonly before: number;
	readonly after: number;
}

/** A list of node numbers, or another list with some places set: `[place, node]`. */
type SavedList =
	| readonly number[]
	| {
			readonly base: number;
			readonly set: readonly (readonly [number, number])[];
	  };

interface SavedFile {
	readonly schema: typeof SAVED_HISTORY_SCHEMA;
	readonly version: 1;
	readonly nodes: readonly Json[];
	readonly lists: readonly SavedList[];
	readonly tracks: readonly SavedTrack[];
	readonly snapshots: readonly SavedSnapshot[];
	readonly undo: readonly SavedEntry[];
	readonly redo: readonly SavedEntry[];
}

/** A table that keeps each distinct value once, by its JSON text; `at` gives the value's index. */
function table<T>(): { rows: T[]; at: (value: T) => number } {
	const rows: T[] = [];
	const index = new Map<string, number>();
	return {
		rows,
		at(value) {
			const key = JSON.stringify(value);
			const at = index.get(key) ?? rows.push(value) - 1;
			index.set(key, at);
			return at;
		},
	};
}

/** The newest `limit` undo entries and every redo entry, as file text. */
export function saveHistory(
	undo: readonly HistoryEntry[],
	redo: readonly HistoryEntry[],
	limit = 100,
): string {
	const nodes = table<Json>();
	const lists = table<SavedList>();
	// the last 조각 list of each track (by track id): the next one of that track is kept as a patch when close
	const lastOfTrack = new Map<string, { at: number; ids: number[] }>();
	const segmentList = (trackId: string, ids: number[]): number => {
		const last = lastOfTrack.get(trackId);
		let at: number;
		if (last && last.ids.length === ids.length && last.ids.length > 16) {
			const set: [number, number][] = [];
			for (let i = 0; i < ids.length && set.length <= ids.length / 4; i++)
				if (ids[i] !== last.ids[i]) set.push([i, ids[i] as number]);
			at =
				set.length === 0
					? last.at
					: set.length <= ids.length / 4
						? lists.at({ base: last.at, set })
						: lists.at(ids);
		} else at = lists.at(ids);
		lastOfTrack.set(trackId, { at, ids });
		return at;
	};
	const tracks = table<SavedTrack>();
	// an object seen before (snapshots share them) is not printed again
	const node = remembered((v: object) => nodes.at(v as Json));
	// A snapshot normally shares all untouched tracks and its asset array with the previous one.
	// Indexes belong to this file only; a later save builds its own tables.
	const trackIndex = remembered(({ segments, ...rest }: Track) =>
		tracks.at({
			node: nodes.at(rest as unknown as Json),
			segments: segmentList(rest.id, segments.map(node)),
		}),
	);
	const assetListIndex = remembered((assets: VideoDocument["assets"]) =>
		lists.at(assets.map(node)),
	);
	const snapshots: SavedSnapshot[] = [];
	const snap = remembered((doc: VideoDocument) => {
		const { assets, tracks: docTracks, ...root } = doc;
		return (
			snapshots.push({
				root: nodes.at(root as unknown as Json),
				assets: assetListIndex(assets),
				tracks: lists.at(docTracks.map(trackIndex)),
			}) - 1
		);
	});
	const entry = (e: HistoryEntry): SavedEntry => ({
		id: e.id,
		actor: e.actor,
		label: e.label,
		...(e.group !== undefined ? { group: e.group } : {}),
		commands: e.commands,
		before: snap(e.before),
		after: snap(e.after),
	});
	const file: SavedFile = {
		schema: SAVED_HISTORY_SCHEMA,
		version: 1,
		undo: undo.slice(Math.max(0, undo.length - limit)).map(entry),
		redo: redo.map(entry),
		nodes: nodes.rows,
		lists: lists.rows,
		tracks: tracks.rows,
		snapshots,
	};
	return `${JSON.stringify(file)}\n`;
}

/** The entries of a saved history, or undefined when the text is not one. Snapshots shared on disk are shared again. */
export interface LoadHistoryResult {
	readonly history?: { undo: HistoryEntry[]; redo: HistoryEntry[] };
	readonly error?: SavedHistoryReadError;
}

/** Reads saved history while distinguishing an absent/invalid file from a valid empty history. */
export function loadHistoryState(text: string): LoadHistoryResult {
	let file: SavedFile;
	try {
		file = JSON.parse(text) as SavedFile;
	} catch (error) {
		return {
			error: new SavedHistoryReadError(
				`saved history is not valid JSON (${text.length} characters, ${redactSecrets((error as Error).message).slice(0, 200)})`,
			),
		};
	}
	if (file?.schema !== SAVED_HISTORY_SCHEMA || file.version !== 1)
		return {
			error: new SavedHistoryReadError("saved history has an unknown schema"),
		};
	const at = <T>(rows: readonly T[], i: number, what: string): T => {
		const v = rows[i];
		if (v === undefined) throw new Error(`${what} ${i} is missing`);
		return v;
	};
	const nodeOf = (i: number): Json => at(file.nodes, i, "node");
	// a list read once is one array again; a patch is read over its base (a base is always an earlier list)
	const listOf = remembered((i: number): readonly number[] => {
		const l = at(file.lists, i, "list");
		if (Array.isArray(l)) return l;
		const p = l as Exclude<SavedList, readonly number[]>;
		if (!(p.base < i)) throw new Error(`list ${i} has a later base`);
		const ids = [...listOf(p.base)];
		for (const [place, n] of p.set) {
			if (!(place >= 0 && place < ids.length))
				throw new Error(`list ${i} sets a place outside the list`);
			ids[place] = n;
		}
		return ids;
	});
	// a track or an asset list read once is one object again, shared by the snapshots that name it
	const trackOf = remembered((i: number) => {
		const t = at(file.tracks, i, "track");
		return {
			...(nodeOf(t.node) as object),
			segments: listOf(t.segments).map(nodeOf),
		};
	});
	const doc = remembered((i: number) => {
		const s = at(file.snapshots, i, "snapshot");
		return {
			...(nodeOf(s.root) as object),
			assets: listOf(s.assets).map(nodeOf),
			tracks: listOf(s.tracks).map(trackOf),
		} as unknown as VideoDocument;
	});
	const entry = (e: SavedEntry): HistoryEntry => {
		const before = doc(e.before);
		const after = doc(e.after);
		return {
			id: e.id,
			actor: e.actor as HistoryEntry["actor"],
			label: e.label,
			...(e.group !== undefined ? { group: e.group } : {}),
			commands: e.commands,
			before,
			after,
			changes: diffDocuments(before, after),
		};
	};
	try {
		return {
			history: { undo: file.undo.map(entry), redo: file.redo.map(entry) },
		};
	} catch (error) {
		return {
			error: new SavedHistoryReadError(
				`saved history contains invalid snapshots (${redactSecrets((error as Error).message).slice(0, 200)})`,
			),
		};
	}
}

/** Backwards-compatible reader for callers that only need the valid history. */
export function loadHistory(
	text: string,
): { undo: HistoryEntry[]; redo: HistoryEntry[] } | undefined {
	return loadHistoryState(text).history;
}
