// What a page holds at the top of its AI 작업실, a video picked on 지표 (#2658) or a post attached on 레퍼런스 찾기 (#2660),
// and how it is let go of: the toolbar's button, the dock's own close, a drawer's Escape and Escape beside a column.
import { useCallback, useEffect, useRef } from "react";
import { MODAL_LAYER, useSettingsSection } from "@/shared/lib";
import { AI_DOCK_ID, type AiDockController } from "@/widgets/ai-dock";

export function useHeldDock({
	dock,
	holding,
	here,
	letGo,
	returnsFocus = false,
}: {
	/** The page's dock, open while something is held. */
	dock: AiDockController;
	holding: boolean;
	/** The page is on screen. */
	here: boolean;
	letGo(): void;
	/** The page puts the focus back itself once the card is gone; else the toolbar's button takes it from the dock. */
	returnsFocus?: boolean;
}) {
	/** Lets go from inside the dock: what the focus was on (the close button, the prompt) may go with the card. */
	const release = useCallback(() => {
		if (
			!returnsFocus &&
			document.getElementById(AI_DOCK_ID)?.contains(document.activeElement)
		)
			// it waits on the toolbar's button
			document
				.querySelector<HTMLElement>(`[aria-controls="${AI_DOCK_ID}"]`)
				?.focus({ preventScroll: true });
		letGo();
	}, [letGo, returnsFocus]);

	// Escape lets go beside a column; a drawer's own Escape closes it, which lets go too
	const hasSettings = useSettingsSection() !== null;
	const escapes = here && holding && !dock.drawer && !hasSettings;
	useEffect(() => {
		if (!escapes) return;
		const onKey = (event: KeyboardEvent) => {
			// Escape in a field of the page is that field's (레퍼런스 찾기's input)
			const field =
				event.target instanceof Element &&
				event.target.matches("input, textarea") &&
				!document.getElementById(AI_DOCK_ID)?.contains(event.target);
			if (
				field ||
				event.key !== "Escape" ||
				event.defaultPrevented ||
				event.isComposing ||
				event.keyCode === 229 ||
				// an open list or dialog takes the key first
				(event.target instanceof Element &&
					event.target.closest(
						"select, [data-agent-model-picker], [data-agent-skill-picker]",
					)) ||
				document.querySelector(`${MODAL_LAYER}, :popover-open`)
			)
				return;
			event.preventDefault();
			release();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [escapes, release]);

	// The toolbar's button and the key hide the dock: what is held goes, as a card has no other place to stand, and that
	// the dock is shut is kept
	const toggled: AiDockController = {
		...dock,
		setOpen: (open) => {
			if (!open) letGo();
			dock.setOpen(open);
		},
	};
	// The dock's own close button (and a drawer's Escape) lets go of the card: the dock is again as it was before,
	// open with the usual conversation or shut
	const inside: AiDockController = {
		...dock,
		setOpen: (open) => {
			if (open || !holding) return dock.setOpen(open);
			release();
		},
	};

	// a column that slides shut keeps what it showed
	const drawn = useRef<unknown>(undefined);
	const whileShutting = <T>(next: T): T => {
		if (dock.open) drawn.current = next;
		return !dock.open && drawn.current ? (drawn.current as T) : next;
	};

	return { toggled, inside, whileShutting };
}
