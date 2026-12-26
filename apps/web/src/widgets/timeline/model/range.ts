// 범위 (glossary, CapCut식, #1168): the start and end marked on the timeline ruler. View state of this window: not in
// the document, not undoable, gone when the page closes.
import { Store } from "@/shared/lib";

export interface TimelineRange {
	readonly in_us: number;
	readonly out_us: number;
}

/** One range for the page's timeline. */
export const timelineRange = new Store<TimelineRange | null>(null);
