// A button can go with what it was in: a sheet that shows its next step, an account that opens in place of the list. The
// focus is at the top of the page then, where a screen reader starts again, and the new content is scrolled as the old was.
import { type RefObject, useEffect, useRef } from "react";

/**
 * Brings `place` to its start, and the focus into it, each time `shown` (which names what is in it) changes. A focus that
 * something outside it holds, such as a field the person types in, stays there.
 */
export function useStartsOver(
	place: RefObject<HTMLElement | null>,
	shown: string | null | undefined,
): void {
	const was = useRef(shown);
	useEffect(() => {
		if (was.current === shown) return;
		was.current = shown;
		const into = place.current;
		if (!into) return;
		into.scrollTop = 0;
		const at = document.activeElement;
		if (!at || at.contains(into) || into.contains(at))
			into.focus({ preventScroll: true });
	}, [place, shown]);
}
