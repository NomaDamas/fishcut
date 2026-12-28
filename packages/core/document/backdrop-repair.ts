import type { ValidationError } from "./errors.ts";
import { backdropAssetId } from "./timelines.ts";
import type { Track, VideoDocument } from "./types.ts";

export function isInvalidBackdropReference(error: ValidationError): boolean {
	return (
		(error.code === "dangling_ref" || error.code === "kind_mismatch") &&
		error.path.endsWith(".props.backdrop_asset")
	);
}

/** Drop only the unusable image reference; an image backdrop with no asset drew nothing in earlier versions too. */
export function clearInvalidBackdrops(doc: VideoDocument): VideoDocument {
	const images = new Set(
		doc.assets.filter((a) => a.kind === "image").map((a) => a.id),
	);
	const repair = (tracks: readonly Track[]): Track[] =>
		tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => {
				const id = backdropAssetId(s.props);
				if (id === undefined || images.has(id)) return s;
				const { backdrop_asset: _stale, ...props } = s.props;
				return { ...s, props };
			}),
		}));
	return {
		...doc,
		tracks: repair(doc.tracks),
		assets: doc.assets.map((a) =>
			a.timeline
				? {
						...a,
						timeline: { ...a.timeline, tracks: repair(a.timeline.tracks) },
					}
				: a,
		),
	};
}
