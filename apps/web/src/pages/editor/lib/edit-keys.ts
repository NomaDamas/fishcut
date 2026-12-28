// The editor's CapCut-style edit keys (#1720, docs/decisions.md 2026-11-25): which press is which edit. One table for
// the bare letters, matched on `code` (the physical key) because `key` is a Hangul letter on a Korean layout; they are
// taken only with no modifier at all, so Cmd+A, Cmd+N, Cmd+P and the like stay the browser's. 모든 트랙 분할 is the one chord and
// follows the 분할 key (Cmd+B, matched on `key` like its plain sibling in EditorPage). The settings dialog lists the
// same keys from `shared/lib/shortcuts.ts`; edit-keys.test.ts keeps the two tables in step.

export type EditKey =
	| "split-all"
	| "split-mode"
	| "select-mode"
	| "magnet"
	| "snap";

/** The part of a keyboard event the match reads. */
export interface EditKeyEvent {
	readonly key: string;
	readonly code: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
}

const BARE: Readonly<Record<string, EditKey>> = {
	KeyB: "split-mode",
	KeyA: "select-mode",
	KeyP: "magnet",
	KeyN: "snap",
};

/** The timeline menu's keys (#1168): the id of the menu item a press runs on the selected segment, or 붙여넣기. */
export type MenuKey =
	| "copy"
	| "cut"
	| "copy-attributes"
	| "paste-attributes"
	| "paste"
	| "disable"
	| "range-segment"
	| "extract-audio";

/**
 * The menu item this press is, or null. Cmd on a Mac is Ctrl elsewhere, as the menu draws it (`keyLabel`: ⌘C is Ctrl+C),
 * so the clipboard keys take either. 오디오 추출 is ⌃⇧S on a Mac too (Ctrl, not Cmd), and Ctrl+Shift+S elsewhere.
 */
export function menuKeyOf(e: EditKeyEvent): MenuKey | null {
	if (e.altKey) return null;
	const mod = e.metaKey || e.ctrlKey;
	const key = e.key.toLowerCase();
	if (e.ctrlKey && !e.metaKey && e.shiftKey && e.code === "KeyS")
		return "extract-audio";
	if (mod && !e.shiftKey) {
		if (key === "c") return "copy";
		if (key === "x") return "cut";
		if (key === "v") return "paste";
		return null;
	}
	if (mod && e.shiftKey) {
		if (key === "c") return "copy-attributes";
		if (key === "v") return "paste-attributes";
		return null;
	}
	if (!e.shiftKey && e.code === "KeyV") return "disable";
	if (e.shiftKey && e.code === "KeyX") return "range-segment";
	return null;
}

/**
 * True when this press is the platform's own paste chord (Cmd+V on a Mac, Ctrl+V elsewhere). The browser answers it with a
 * `paste` event that carries the system clipboard (#2399), so the editor leaves the key alone and acts on that event.
 * `menuKeyOf` also reads the other of the two as 붙여넣기 (Ctrl+V on a Mac): that press has no paste event.
 */
export function isNativePasteChord(e: EditKeyEvent, mac: boolean): boolean {
	return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** The edit this press asks for, or null when it is none of them. */
export function editKeyOf(e: EditKeyEvent): EditKey | null {
	const mod = e.metaKey || e.ctrlKey;
	if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b")
		return "split-all";
	if (mod || e.altKey || e.shiftKey) return null;
	return BARE[e.code] ?? null;
}
