// 값 그래프 (glossary, CapCut식, #1160): which clip shows its keyed values over time inside a taller row. View state
// of this window like 범위: not in the document, not undoable. Alt+K on the diamonds, the keyframe menu and the clip's
// timeline menu all set it.
import { Store } from "@/shared/lib";

/** The segment whose value graph is open, or null. */
export const valueGraph = new Store<string | null>(null);

/** Open the value graph of `segmentId`, or close it with null (one function, so a memoized row keeps its props). */
export function setValueGraph(segmentId: string | null): void {
	valueGraph.set(segmentId);
}

/** Open the value graph of `segmentId`, or close it when it is the open one. */
export function toggleValueGraph(segmentId: string): void {
	valueGraph.set((open) => (open === segmentId ? null : segmentId));
}
