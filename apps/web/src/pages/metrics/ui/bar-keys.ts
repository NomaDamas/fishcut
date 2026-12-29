import type { KeyboardEvent } from "react";

/** Where the arrow keys, Home and End take the focus from button `at` of a graph's row of buttons (`data-bar`). */
export function stepBars(event: KeyboardEvent<HTMLButtonElement>, at: number) {
	const bars = [
		...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
			"button[data-bar]",
		) ?? []),
	];
	const next = {
		ArrowLeft: at - 1,
		ArrowRight: at + 1,
		Home: 0,
		End: bars.length - 1,
	}[event.key];
	if (next === undefined) return;
	event.preventDefault();
	bars[next]?.focus();
}
