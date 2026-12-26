// Constructors for new nodes. They fill kind defaults and omit absent optional fields (so JSON round-trips
// exactly). They do not validate; run validateDocument on the result.
import { defined } from "../kernel/index.ts";
import type { KindContract, KindLookup } from "./kind-contract.ts";
import {
	type Asset,
	type Canvas,
	DOCUMENT_SCHEMA,
	DOCUMENT_VERSION,
	type Locator,
	type MainTrack,
	type Props,
	type Provenance,
	type Segment,
	type SourceClock,
	type SourceRange,
	type Timing,
	type Track,
	type TrackType,
	type VideoDocument,
} from "./types.ts";

export const SHORTS_CANVAS: Canvas = {
	width: 1080,
	height: 1920,
	fps: { num: 30, den: 1 },
};

/** Short random node id, e.g. "seg_3f9a1c2b7d4e". Project ids are full UUIDs. */
export function newId(prefix: string): string {
	return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export function createDocument(options: {
	readonly name: string;
	readonly id?: string;
	readonly canvas?: Canvas;
}): VideoDocument {
	return {
		schema: DOCUMENT_SCHEMA,
		version: DOCUMENT_VERSION,
		id: options.id ?? crypto.randomUUID(),
		name: options.name,
		canvas: options.canvas ?? SHORTS_CANVAS,
		tracks: [],
		assets: [],
		slots: [],
		script: { lines: [] },
	};
}

export function createTrack(options: {
	readonly id?: string;
	readonly type: TrackType;
	readonly name?: string;
	readonly layer?: number;
	readonly main?: MainTrack;
	readonly segments?: readonly Segment[];
}): Track {
	if (options.type === "visual" && options.layer === undefined)
		throw new Error("visual tracks need a layer");
	return {
		id: options.id ?? newId("trk"),
		type: options.type,
		name: options.name ?? options.type,
		...(options.type === "visual" ? { layer: options.layer } : {}),
		muted: false,
		hidden: false,
		locked: false,
		...(options.main ? { main: options.main } : {}),
		segments: options.segments ?? [],
	};
}

function kindOf(kinds: KindLookup, id: string): KindContract {
	const kind = kinds.get(id);
	if (!kind) throw new Error(`kind "${id}" is not registered`);
	return kind;
}

export function createAsset(
	kinds: KindLookup,
	options: {
		readonly id?: string;
		readonly kind: string;
		readonly name?: string;
		readonly source?: Locator;
		readonly provenance?: Provenance;
		readonly props?: Props;
	},
): Asset {
	const kind = kindOf(kinds, options.kind);
	return {
		id: options.id ?? newId("asset"),
		kind: kind.id,
		...defined({
			name: options.name,
			source: options.source,
			provenance: options.provenance,
		}),
		props: { ...kind.assetDefaults(), ...options.props },
	};
}

export function createSegment(
	kinds: KindLookup,
	options: {
		readonly id?: string;
		readonly kind: string;
		readonly asset_id: string;
		readonly at_us: number;
		readonly duration_us: number;
		readonly source?: SourceRange;
		readonly source_clock?: SourceClock;
		readonly timing?: Timing;
		readonly props?: Props;
	},
): Segment {
	const kind = kindOf(kinds, options.kind);
	const source =
		options.source ??
		(kind.timed ? { in_us: 0, out_us: options.duration_us } : undefined);
	return {
		id: options.id ?? newId("seg"),
		kind: kind.id,
		asset_id: options.asset_id,
		at_us: options.at_us,
		duration_us: options.duration_us,
		...(source !== undefined ? { source } : {}),
		...(options.source_clock ? { source_clock: options.source_clock } : {}),
		timing: options.timing ?? "estimated",
		props: { ...kind.segmentDefaults(), ...options.props },
	};
}

/** `doc` with every segment `change` gives back changed; the tracks it leaves alone, and then the document, stay the same objects. */
export function mapSegments(
	doc: VideoDocument,
	change: (segment: Segment, track: Track) => Segment,
): VideoDocument {
	let changed = false;
	const tracks = doc.tracks.map((track) => {
		const segments = track.segments.map((s) => change(s, track));
		if (segments.every((s, i) => s === track.segments[i])) return track;
		changed = true;
		return { ...track, segments };
	});
	return changed ? { ...doc, tracks } : doc;
}
