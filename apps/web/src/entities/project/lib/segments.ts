// Read-only views of the document the screens share.

import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";

export {
	documentDuration,
	findAsset,
	findSegment,
} from "@fishcut/core/document";

/** The kinds the daemon ships with, for field labels and defaults (the same classes the daemon checks with). */
const kinds = createDefaultKinds();

/** Tracks top to bottom as a timeline lists them: visual tracks by layer (highest first), then audio tracks. */
export function timelineTracks(doc: VideoDocument): Track[] {
	const visual = doc.tracks
		.filter((t) => t.type === "visual")
		.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0));
	const audio = doc.tracks.filter((t) => t.type === "audio");
	return [...visual, ...audio];
}

/** What a segment is called on screen: a text's words, else its asset's name or file name. */
export function segmentLabel(doc: VideoDocument, s: Segment): string {
	const m = doc.assets.find((x) => x.id === s.asset_id);
	if (m?.kind === "text" && typeof m.props.text === "string")
		return m.props.text;
	return m?.name ?? m?.source?.path.split("/").at(-1) ?? s.asset_id;
}

/** A track with the default name (`visual`, `audio`): made by a button or an insert, not named by anyone. */
const plainName = (t: Track) => !t.name || t.name === t.type;

/**
 * The fixed label of a track head (glossary 메인 트랙, 겹침 트랙; docs/editor-structure.md 6). It never changes
 * with the selection: the main track is "메인"; a track someone named (a frame's own tracks carry the frame's
 * names) keeps its name; the other visual tracks are "겹침 1", "겹침 2"... from the one nearest the main track up
 * (lowest layer first); the other audio tracks "오디오 1", "오디오 2"... top first. Track ids and names stay in the
 * data for the AI and the CLI.
 */
export function trackLabel(doc: VideoDocument, track: Track): string {
	if (track.main) return "메인";
	if (!plainName(track)) return track.name;
	const same = doc.tracks.filter(
		(t) => t.type === track.type && !t.main && plainName(t),
	);
	if (track.type === "visual")
		same.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0));
	const n = same.findIndex((t) => t.id === track.id) + 1;
	return `${track.type === "visual" ? "겹침" : "오디오"} ${n}`;
}

export interface PropRow {
	field: string;
	value: Json;
	/** The segment does not set it; the value is the kind's default. */
	isDefault: boolean;
	description: string;
}

/** A segment's props with the kind's defaults filled in, in the kind's declaration order. */
export function segmentProps(segment: Segment): PropRow[] {
	const kind = kinds.get(segment.kind);
	if (!kind) {
		return Object.entries(segment.props).map(([field, value]) => ({
			field,
			value,
			isDefault: false,
			description: "",
		}));
	}
	const defaults = kind.segmentDefaults();
	return Object.entries(kind.segmentFields).map(([field, schema]) => {
		const set = Object.hasOwn(segment.props, field);
		return {
			field,
			value: (set ? segment.props[field] : defaults[field]) ?? null,
			isDefault: !set,
			description: schema.description,
		};
	});
}
