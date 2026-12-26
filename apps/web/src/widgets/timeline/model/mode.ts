// 분할 모드 and 선택 모드 (glossary, CapCut식, #1720): the timeline's pointer mode. View state of this window: not in
// the document, not undoable, not kept; the timeline sets it back to 선택 when it goes away. In 분할 모드 a press on a
// segment cuts it where the pointer is (the timeline asks `onSplit` with a `SplitTarget`) instead of starting a move
// or a trim.
import { Store } from "@/shared/lib";

export type TimelineMode = "select" | "split";

/** One mode for the page's timeline. */
export const timelineMode = new Store<TimelineMode>("select");

export function setTimelineMode(mode: TimelineMode): void {
	timelineMode.set(mode);
}

/** The cut a press makes in 분할 모드: this segment, at this time (the editor snaps it to a frame). */
export interface SplitTarget {
	readonly segmentId: string;
	readonly atUs: number;
}
