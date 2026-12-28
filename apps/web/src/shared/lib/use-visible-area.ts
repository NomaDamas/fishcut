// The part of the window the on-screen keyboard leaves (#2520). `100dvh` does not shrink for the keyboard on an iPhone,
// so a page that ends in a prompt is laid out in what the browser says is visible: `--visible-height` and `--visible-top`
// on the element, which its stylesheet reads with `100dvh` and `0px` to fall back on.
import { type RefObject, useLayoutEffect, useState } from "react";

/** A keyboard covers more than this; the browser's own bars cover less. */
const KEYBOARD_MIN = 120;

/** Keeps the element in the visible area. True while the keyboard is up. */
export function useVisibleArea(
	element: RefObject<HTMLElement | null>,
): boolean {
	const [keyboard, setKeyboard] = useState(false);
	useLayoutEffect(() => {
		const view = window.visualViewport;
		if (!view) return;
		const fit = () => {
			const style = element.current?.style;
			// a page the person zoomed into keeps its size: the visible part is then where they look, not what is left
			if (view.scale > 1.01) {
				style?.removeProperty("--visible-height");
				style?.removeProperty("--visible-top");
				return;
			}
			style?.setProperty("--visible-height", `${view.height}px`);
			style?.setProperty("--visible-top", `${view.offsetTop}px`);
			setKeyboard(
				document.documentElement.clientHeight - view.height > KEYBOARD_MIN,
			);
		};
		fit();
		view.addEventListener("resize", fit);
		view.addEventListener("scroll", fit);
		return () => {
			view.removeEventListener("resize", fit);
			view.removeEventListener("scroll", fit);
		};
	}, [element]);
	return keyboard;
}
