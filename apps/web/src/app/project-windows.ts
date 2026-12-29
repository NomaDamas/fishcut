// A desktop browser keeps the dashboard alive while each named editor uses its own browsing context.
// Phones, including iPadOS requesting desktop sites, keep their existing in-place workspace navigation.
import {
	type DashboardView,
	editorSeconds,
	hashAt,
	REOPEN_EDITOR_EVENT,
	REVEAL_ASSISTANT_EVENT,
} from "@/shared/lib";
import { routeHash } from "./router.ts";

export function desktopBrowserWorkspace() {
	if (location.pathname !== "/" || window.fishcutDesktop) return false;
	return !touchDevice();
}

function touchDevice() {
	return (
		/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ||
		window.matchMedia("(pointer: coarse) and (hover: none)").matches
	);
}

/** The shorter side of a screen from which a touch device is a tablet (Android's `sw600dp` line). */
const TABLET_SHORT_SIDE = 600;

/**
 * A phone, whichever way it is held: the screen's shorter side, not the window's width, so turning the phone does not
 * change the page and a narrow window on a computer or a tablet keeps the editor. A phone opens a video on its AI
 * conversation (#2091, #2249).
 */
export function phoneDevice() {
	return (
		touchDevice() &&
		Math.min(window.screen.width, window.screen.height) < TABLET_SHORT_SIDE
	);
}

const prefix = "fishcut-editor-";

function editorName(projectId: string) {
	return prefix + encodeURIComponent(projectId);
}

function ownedWindow(other: Window, name: string, hash: string) {
	try {
		return (
			!other.closed &&
			other.name === name &&
			other.location.origin === location.origin &&
			other.location.pathname === "/" &&
			other.location.hash.split("?")[0] === hash
		);
	} catch {
		return false;
	}
}

/** Only a same-origin Fishcut opener of an editor created here is a dashboard to return to. */
export function browserDashboard(): Window | null {
	if (!desktopBrowserWorkspace() || !window.name.startsWith(prefix))
		return null;
	try {
		const opener: Window | null = window.opener;
		return opener &&
			!opener.closed &&
			opener.location.origin === location.origin &&
			opener.location.pathname === "/" &&
			!opener.location.hash.startsWith("#/p/")
			? opener
			: null;
	} catch {
		return null;
	}
}

/** Opens the project's editor window, or returns to it. `atSeconds` asks it for that second (#2865). */
export function openBrowserEditor(
	projectId: string,
	atSeconds?: number,
): boolean {
	const hash = routeHash({ page: "editor", projectId });
	const name = editorName(projectId);
	// Opening a language version from an existing child keeps the original dashboard as its owner.
	const dashboard = browserDashboard() ?? window;
	// An empty URL looks up the named context without navigating it. This works
	// even after reloading the dashboard or opening the child from a sibling editor.
	const child = dashboard.open("", name);
	if (!child || child.closed) return false;
	const at = editorSeconds(atSeconds);
	if (ownedWindow(child, name, hash)) {
		child.dispatchEvent(
			at === undefined
				? new Event(REOPEN_EDITOR_EVENT)
				: new CustomEvent(REOPEN_EDITOR_EVENT, { detail: at }),
		);
	} else {
		const url = new URL("/", location.origin);
		url.hash = hashAt(hash, at);
		child.location.replace(url.href);
	}
	child.focus();
	return true;
}

export function focusBrowserDashboard(
	dashboard: Window,
	view?: DashboardView,
	projectId?: string,
) {
	if (view === "assistant" && projectId) {
		const hash = routeHash({ page: "assistant", projectId });
		if (dashboard.location.hash === hash)
			dashboard.dispatchEvent(
				new CustomEvent(REVEAL_ASSISTANT_EVENT, { detail: projectId }),
			);
		else dashboard.location.hash = hash;
	} else if (view === "analysis" && projectId)
		dashboard.location.hash = routeHash({ page: "analysis", projectId });
	else if (view === "home" || view === "videos")
		dashboard.location.hash = routeHash({ page: view });
	dashboard.focus();
}
