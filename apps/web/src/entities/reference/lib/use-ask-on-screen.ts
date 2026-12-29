// A card asks for its picture only once it is on screen (#2229).
import { type RefObject, useEffect } from "react";

/**
 * Asks once for a card's picture when the card comes on screen. `ask` is null for a card that wants none. Where nothing
 * tells what is on screen it asks for nothing rather than for every card of a long list.
 */
export function useAskOnScreen(
	card: RefObject<HTMLElement | null>,
	ask: ((id: string) => void) | null | undefined | false,
	id: string | undefined,
): void {
	useEffect(() => {
		const el = card.current;
		if (!ask || !id || !el) return;
		if (typeof IntersectionObserver === "undefined") return;
		const watch = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) {
				ask(id);
				watch.disconnect();
			}
		});
		watch.observe(el);
		return () => watch.disconnect();
	}, [card, ask, id]);
}
