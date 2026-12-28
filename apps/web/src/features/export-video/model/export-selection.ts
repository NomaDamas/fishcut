import {
	findSegment,
	segmentDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
/** The same selected-document view the daemon renders. Cover times are local to that export. */
export function exportSelection(
	doc: VideoDocument,
	segmentId: string | undefined,
	playheadUs: number,
) {
	if (!segmentId) return { doc, playheadUs, available: true };
	const found = findSegment(doc, segmentId);
	const selected = segmentDocument(doc, segmentId);
	return {
		doc: selected ?? { ...doc, tracks: [] },
		available: !!selected,
		playheadUs: found
			? Math.max(
					0,
					Math.min(
						playheadUs - found.segment.at_us,
						found.segment.duration_us - 1,
					),
				)
			: 0,
	};
}
export function selectedExportParams(
	params: { [key: string]: Json },
	segmentId?: string,
): { [key: string]: Json } {
	return segmentId ? { ...params, segment_id: segmentId } : params;
}
