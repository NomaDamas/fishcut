// What floats over a list says how high it is, so the list can go on under it and still end above it: the height goes into
// a custom property on the element's parent, where the list's stylesheet reads it. It is a ref and not an effect, so the
// height comes and goes with the element (the notes over a prompt, the info under the dock's head).
import type { RefCallback } from "react";

const parentOf = (box: HTMLElement): HTMLElement | null => box.parentElement;

/**
 * `then` is told each height, the first one too. `on` finds the element that carries the property; it is asked again with
 * each height, for a box whose place in the page comes after it (`MovableSlot`). Keep the ref between renders: a new one
 * starts over.
 */
export const standsOver =
	(
		property: `--${string}`,
		then?: () => void,
		on = parentOf,
	): RefCallback<HTMLElement> =>
	(box) => {
		if (!box) return;
		let carrier: HTMLElement | null = null;
		const say = () => {
			// hidden with its page (the settings are open): it is as high as it was when it comes back
			if (!box.offsetHeight) return;
			carrier = on(box);
			carrier?.style.setProperty(property, `${box.offsetHeight}px`);
			then?.();
		};
		say();
		const watch = new ResizeObserver(say);
		// the padding counts too: it alone grows over the build banner and changes with the keyboard
		watch.observe(box, { box: "border-box" });
		return () => {
			watch.disconnect();
			carrier?.style.removeProperty(property);
		};
	};
