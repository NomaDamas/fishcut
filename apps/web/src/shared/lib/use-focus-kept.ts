// A button that is switched off loses the focus, and the keyboard starts over at the top of the page. The pickers of the
// model and the 추론 강도 are off for a moment after a choice, while the settings save it.
import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Gives `button` the focus back when it is on again, if it was there or in `list` (what the button opened) when it was
 * switched off. A press or a key in between means the person has gone on, and nothing is taken from them.
 */
export function useFocusKept(
	button: RefObject<HTMLElement | null>,
	list: RefObject<HTMLElement | null>,
	off: boolean,
): void {
	const due = useRef(false);
	useLayoutEffect(() => {
		const at = document.activeElement;
		const inList = !!list.current?.contains(at);
		if (!off) {
			if (due.current && (at === document.body || inList))
				button.current?.focus({ preventScroll: true });
			due.current = false;
			return;
		}
		due.current = at !== null && (at === button.current || inList);
		if (!due.current) return;
		const goneOn = () => {
			due.current = false;
		};
		document.addEventListener("pointerdown", goneOn, true);
		document.addEventListener("keydown", goneOn, true);
		return () => {
			document.removeEventListener("pointerdown", goneOn, true);
			document.removeEventListener("keydown", goneOn, true);
		};
	}, [button, list, off]);
}
