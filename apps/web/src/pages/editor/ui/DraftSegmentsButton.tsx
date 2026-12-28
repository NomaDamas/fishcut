// The way out the band offers when 조각 without CapCut 칸 block every edit of a CapCut draft project (#1561, #1534): the
// refusal names them (`details.segments`) and this button selects them in the timeline, so the person sees which
// 조각 the message means before deleting it or re-importing the draft. The selection holds one 조각: with several,
// each press selects the next. Only the 조각 still in the document count: one deleted elsewhere (another window, the
// CLI) is dropped, and with none left there is no button.
import type { VideoDocument } from "@fishcut/core/document";
import { useState } from "react";
import type { Selection } from "@/features/select-segment";
import { Button } from "@/shared/ui";

export function DraftSegmentsButton({
	segments: named,
	doc,
	selection,
}: {
	segments: readonly string[];
	/** The document on screen; null while it loads (then nothing is shown). */
	doc: VideoDocument | null;
	selection: Selection;
}) {
	const [next, setNext] = useState(0);
	const present = new Set(
		doc?.tracks.flatMap((t) => t.segments.map((s) => s.id)) ?? [],
	);
	const segments = named.filter((id) => present.has(id));
	if (segments.length === 0) return null;
	const index = next % segments.length;
	return (
		<Button
			data-testid="draft-select-segments"
			onClick={() => {
				selection.select(segments[index] ?? null);
				setNext(index + 1);
			}}
		>
			{segments.length > 1
				? `그 조각 선택 (${index + 1}/${segments.length})`
				: "그 조각 선택"}
		</Button>
	);
}
