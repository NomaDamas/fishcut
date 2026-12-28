// The start window's sidebar (on every view of `views.ts`): open or shut, kept on this device (#2116).
import { useCallback, useState } from "react";
import { readViewSetting, useMediaQuery, writeViewSetting } from "@/shared/lib";

/** The view setting the person's choice is kept under (`open` or `closed`). It is the sidebar of the start window, not the editor's left panel. */
export const SIDEBAR_KEY = "fishcut.start-sidebar";

/** Open at first: the sidebar is how the window is walked. */
export const SIDEBAR_DEFAULT_OPEN = true;

/**
 * At this width or narrower the sidebar is not a column any more: the window puts it on top as a row of its views
 * (mobile.css, 760px), so there is nothing to shut. Keep it the same number there.
 */
export const SIDEBAR_ROW_QUERY = "(max-width: 760px)";

/** The `id` of the sidebar the toggle controls. */
export const SIDEBAR_ID = "workspace-sidebar";

/** The kept choice, or the default when none is kept (or the kept value is not one of ours). */
export function storedSidebarOpen(): boolean {
	const kept = readViewSetting(SIDEBAR_KEY);
	if (kept === "open") return true;
	if (kept === "closed") return false;
	return SIDEBAR_DEFAULT_OPEN;
}

/**
 * The toggle's key: Option+Cmd+S (Alt+Ctrl+S off a Mac). Apple's Mac shortcut table gives Finder's "Hide Sidebar" that
 * chord (its newer Finder help says Control+Cmd+S). It collides with no key of ours or of the app menu, and Shift+Cmd+S
 * is "Save As" to many hands. It is matched by the physical key, because Option changes the character a key types on a
 * Mac. A Windows layout's AltGr is Ctrl+Alt and types characters, so Ctrl+Alt with AltGr is left alone. Cmd+Option is
 * matched whatever AltGraph says: a Mac has no AltGr key, and a Mac layout can report Option as AltGraph.
 */
export function isSidebarShortcut(event: KeyboardEvent): boolean {
	return (
		event.altKey &&
		!event.shiftKey &&
		event.code === "KeyS" &&
		(event.metaKey || (event.ctrlKey && !event.getModifierState("AltGraph")))
	);
}

export interface SidebarController {
	/** The person's choice. */
	open: boolean;
	setOpen(open: boolean): void;
	/** The window has a sidebar column that can be shut; false where it is a row on top. */
	collapsible: boolean;
}

export function useSidebar(): SidebarController {
	const [open, setOpenState] = useState(storedSidebarOpen);
	const collapsible = !useMediaQuery(SIDEBAR_ROW_QUERY);
	const setOpen = useCallback((next: boolean) => {
		setOpenState(next);
		writeViewSetting(SIDEBAR_KEY, next ? "open" : "closed");
	}, []);
	return { open, setOpen, collapsible };
}
