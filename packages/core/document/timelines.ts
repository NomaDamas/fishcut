// The timelines of a document: its own tracks and the inner tracks of every 복합 조각 asset (#1368). The asset list is
// flat (inner assets, nested compounds too, sit in `assets`), so one pass over it reaches every inner timeline.
import type { Asset, Segment, Track, VideoDocument } from "./types.ts";

/** Every track of the document: its own, then each 복합 조각 asset's inner tracks (in asset order). */
export function allTracks(
	doc: Pick<VideoDocument, "tracks" | "assets">,
): Track[] {
	return [
		...doc.tracks,
		...doc.assets.flatMap((a) => (a.timeline ? a.timeline.tracks : [])),
	];
}

/** A segment can use an asset as its visible content and another as its backdrop. */
export function backdropAssetId(
	props: Readonly<Record<string, unknown>>,
): string | undefined {
	return typeof props.backdrop_asset === "string"
		? props.backdrop_asset
		: undefined;
}

export function segmentsUsingAsset(
	tracks: readonly Track[],
	assetId: string,
): Segment[] {
	return tracks.flatMap((t) =>
		t.segments.filter(
			(s) => s.asset_id === assetId || backdropAssetId(s.props) === assetId,
		),
	);
}

/** Count direct and backdrop uses for every asset in one pass over the document's nested timelines. */
export function assetUseCounts(
	doc: Pick<VideoDocument, "tracks" | "assets">,
): Map<string, number> {
	const counts = new Map<string, number>();
	for (const track of allTracks(doc))
		for (const segment of track.segments) {
			counts.set(segment.asset_id, (counts.get(segment.asset_id) ?? 0) + 1);
			const backdrop = backdropAssetId(segment.props);
			if (backdrop !== undefined)
				counts.set(backdrop, (counts.get(backdrop) ?? 0) + 1);
		}
	return counts;
}

/** The ids of the assets the 조각 of these tracks point at. */
export function assetIdsOf(tracks: readonly Track[]): Set<string> {
	const out = new Set<string>();
	for (const t of tracks)
		for (const s of t.segments) {
			out.add(s.asset_id);
			const backdrop = backdropAssetId(s.props);
			if (backdrop !== undefined) out.add(backdrop);
		}
	return out;
}

/**
 * Assets only 복합 조각 inner timelines use (no 조각 of the document's own tracks points at them), each with the
 * compound asset whose inner timeline uses it first.
 */
export function innerOnlyAssets(
	doc: Pick<VideoDocument, "tracks" | "assets">,
): Map<string, Asset> {
	const outer = assetIdsOf(doc.tracks);
	const out = new Map<string, Asset>();
	for (const a of doc.assets)
		if (a.timeline)
			for (const id of assetIdsOf(a.timeline.tracks))
				if (!outer.has(id) && !out.has(id)) out.set(id, a);
	return out;
}
