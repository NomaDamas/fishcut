// A clip's trim edges on a touch screen (CapCut mobile, #1814): they trim only once the clip is
// the selected one. A finger that lands on the 8px edge of another clip while it scrolls past or taps a clip would
// otherwise start a trim, and a trim of a clip before one bound to words is the one edit nothing pulls back. A press
// with a mouse or a pen trims at once (the edge is drawn under the pointer, CapCut desktop), and the selected clip's
// edges trim for any pointer.

/** The pointer kinds a browser reports (`PointerEvent.pointerType`): `mouse`, `pen`, `touch`, or `""` for unknown. */
export type PointerKind = string;

/**
 * Whether a press on a clip's trim edge starts a trim. `selected` is whether that clip is the selected one. A press
 * that does not start one is a tap on the clip: the click that follows selects it, and the next press on its edge trims.
 */
export function edgeStartsTrim(
	pointerType: PointerKind,
	selected: boolean,
): boolean {
	return pointerType !== "touch" || selected;
}
