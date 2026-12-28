// A part that slides shut before it leaves the page (#2116): a side panel that is drawn only while it is open must
// stay in the tree for the length of its closing slide, and a panel that mounts to open is drawn closed for one frame
// first, so its open state is a change the browser can transition.
import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

export interface Presence {
	/** The part belongs in the tree: it is open, or it is still sliding shut. */
	mounted: boolean;
	/** Draw it open. False while a part that just mounted waits one frame, and from the moment a close starts. */
	shown: boolean;
	/**
	 * A slide is under way. The stylesheet puts the transition on only then (`[data-moving]`), so what else changes the
	 * part's size (a drag on its edge, the window's width) is never slowed down by it.
	 */
	moving: boolean;
}

/** CSS times (`0.1s, 75ms`) as seconds. */
function seconds(list: string): number[] {
	return list.split(",").map((part) => {
		const text = part.trim();
		const value = Number.parseFloat(text);
		if (!Number.isFinite(value)) return 0;
		return text.endsWith("ms") ? value / 1000 : value;
	});
}

/** The longest transition (ms) the element has now; 0 when it has none or the person asked for less motion. */
function transitionMs(element: HTMLElement | null): number {
	if (!element) return 0;
	const style = getComputedStyle(element);
	const durations = seconds(style.transitionDuration);
	const delays = seconds(style.transitionDelay);
	return (
		1000 *
		Math.max(
			0,
			...durations.map((d, i) => d + (delays[i % delays.length] ?? 0)),
		)
	);
}

/**
 * `open` is what the person asked for. `element` is the part's own box: its computed transition tells how long the
 * slide takes (0 under reduced motion, and then the part leaves at once), so no `transitionend` is waited for (it
 * never comes without a transition, or in a window the system has hidden).
 */
export function usePresence(
	open: boolean,
	element: RefObject<HTMLElement | null>,
): Presence {
	const [mounted, setMounted] = useState(open);
	const [entered, setEntered] = useState(open);
	const [moving, setMoving] = useState(false);
	const [last, setLast] = useState(open);
	// adjusted while rendering, so the very frame of the change already carries it
	if (open !== last) {
		setLast(open);
		setMoving(true);
		if (open && !mounted) {
			setMounted(true);
			setEntered(false);
		}
	}
	useLayoutEffect(() => {
		if (!open || !mounted || entered) return;
		// style the closed state first: the next change is then a transition, not a first paint
		element.current?.getBoundingClientRect();
		setEntered(true);
	}, [open, mounted, entered, element]);
	useEffect(() => {
		if (!moving || (open && !entered)) return;
		const done = () => {
			setMoving(false);
			if (!open) {
				setMounted(false);
				setEntered(false);
			}
		};
		const ms = transitionMs(element.current);
		if (ms <= 0) {
			done();
			return;
		}
		const timer = setTimeout(done, ms + 30);
		return () => clearTimeout(timer);
	}, [moving, open, entered, element]);
	return { mounted, shown: open && entered, moving };
}
