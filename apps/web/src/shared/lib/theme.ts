// Light or dark (#634 #724): the person picks light, dark or the system setting; without a
// choice the system decides and a macOS appearance change applies at once. The result is <html data-theme>,
// which tokens.css reads. In the desktop app the window asset and buttons follow the same choice.
import "./desktop.ts"; // the window.fishcutDesktop type (the desktop shell's preload)
import { Store } from "./store.ts";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

const KEY = "fishcut-theme";

function systemTheme(): Theme {
	return typeof matchMedia === "function" &&
		matchMedia("(prefers-color-scheme: dark)").matches
		? "dark"
		: "light";
}

function readPreference(): ThemePreference {
	try {
		const saved = localStorage.getItem(KEY);
		if (saved === "light" || saved === "dark" || saved === "system")
			return saved;
	} catch {
		// storage can be unavailable; the system setting decides
	}
	return "system";
}

export interface ThemeState {
	preference: ThemePreference;
	theme: Theme;
}

const resolve = (p: ThemePreference): Theme =>
	p === "system" ? systemTheme() : p;

export const themeStore = new Store<ThemeState>({
	preference: "system",
	theme: "light",
});

/** Puts the choice's theme on <html>, where tokens.css reads it. */
function mark(preference: ThemePreference): Theme {
	const theme = resolve(preference);
	document.documentElement.dataset.theme = theme;
	return theme;
}

function apply(preference: ThemePreference): void {
	themeStore.set({ preference, theme: mark(preference) });
	window.fishcutDesktop?.setTheme?.(preference);
}

/**
 * Puts the saved choice on <html> and nothing else (no store, no listener, no desktop call). The page's early script
 * (app/theme-early.ts, a blocking <script> in the head that apps/web/build.ts adds) runs it before the first paint,
 * so a dark setup never flashes the light palette (#1682); initTheme() then applies the same choice.
 */
export function markSavedTheme(): void {
	mark(readPreference());
}

/** Reads the saved choice, applies it and follows system changes. Call once, before the first render. */
export function initTheme(): void {
	apply(readPreference());
	if (typeof matchMedia === "function")
		matchMedia("(prefers-color-scheme: dark)").addEventListener(
			"change",
			() => {
				if (themeStore.get().preference === "system") apply("system");
			},
		);
	// the desktop shell on macOS draws the window buttons over the toolbar and shows vibrancy behind the sidebar
	if (window.fishcutDesktop?.platform === "darwin")
		document.documentElement.dataset.desktop = "mac";
}

export function setThemePreference(preference: ThemePreference): void {
	try {
		localStorage.setItem(KEY, preference);
	} catch {
		// not saved; still applied for this page
	}
	apply(preference);
}
