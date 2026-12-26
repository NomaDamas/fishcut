// One cursor for the whole page while a drag is on (#1633). A drag listens on `window`, so the pointer leaves the
// thing it grabbed (a trimmed edge snaps to a frame, a clip is dragged over other rows and the ruler); without this the
// cursor would follow whatever lies under it. `holdCursor` sets `data-drag-cursor` on the root, and the one block in
// `app/styles.css` that reads it forces that cursor on every element until the hold ends.
//
// A drag calls `holdCursor` once it has moved past its slop and the returned release when it ends (pointer up, pointer
// cancel, Escape). The hold also ends by itself on any pointer up or cancel and when the window loses focus, so a drag
// whose own code misses its end can never leave the page stuck on one cursor.

/** The cursors a drag holds; each has a rule in `app/styles.css`. */
export type DragCursor =
	| "grabbing"
	| "ew-resize"
	| "ns-resize"
	| "row-resize"
	| "col-resize";

/** What `holdCursor` needs of the page: the root's data attributes and the window's events. */
interface Page {
	root: { dataset: Record<string, string | undefined> };
	window: Pick<EventTarget, "addEventListener" | "removeEventListener">;
}

/**
 * What ends a hold on its own. `blur` is the window's own, not captured: a captured one would also catch the blur of
 * any button that loses focus when a press begins.
 */
const ENDS = [
	{ type: "pointerup", capture: true },
	{ type: "pointercancel", capture: true },
	{ type: "blur", capture: false },
] as const;

/** The holds of one page, newest last: nested drags (a keyframe drag inside another) end in any order. */
export function dragCursors(page: () => Page) {
	const holds: { cursor: DragCursor }[] = [];
	const paint = () => {
		const { dataset } = page().root;
		const top = holds.at(-1);
		if (top) dataset.dragCursor = top.cursor;
		else delete dataset.dragCursor;
	};
	return function holdCursor(cursor: DragCursor): () => void {
		const hold = { cursor };
		const win = page().window;
		holds.push(hold);
		paint();
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			for (const { type, capture } of ENDS)
				win.removeEventListener(type, release, capture);
			const at = holds.lastIndexOf(hold);
			if (at >= 0) holds.splice(at, 1);
			paint();
		};
		for (const { type, capture } of ENDS)
			win.addEventListener(type, release, capture);
		return release;
	};
}

/** Holds `cursor` over the whole page until the returned function is called (or a pointer up, cancel or blur). */
export const holdCursor = dragCursors(() => ({
	root: document.documentElement,
	window,
}));
