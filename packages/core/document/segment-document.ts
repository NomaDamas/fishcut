// Read-only export view: shared by the selected-segment dialog and daemon job preparation.
import { findSegment } from "./query.ts";
import type { VideoDocument } from "./types.ts";
export function segmentDocument(
	doc: VideoDocument,
	segmentId: string,
): VideoDocument | undefined {
	const found = findSegment(doc, segmentId);
	if (!found) return undefined;
	const { notes: _notes, ...rest } = doc;
	return {
		...rest,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.id === found.track.id ? [{ ...found.segment, at_us: 0 }] : [],
		})),
	};
}
