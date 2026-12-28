// The editor's view settings on this device (timeline height #1012, the timeline's track height and track names
// #947 R7): plain values in localStorage under `fishcut.*` keys. They change how the editor looks, never the
// document, so they are not commands and not in the history. A browser without storage keeps them for the page.

export function readViewSetting(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeViewSetting(key: string, value: string | null): void {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// not saved; still applied for this page
	}
}
