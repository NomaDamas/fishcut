// What a reload of this page would throw away (#2509): text the person typed and did not send or save yet. The page reloads by
// itself when the daemon comes back with a new build (app/BuildBanner.tsx), and fishcut.app reloads its windows when it
// restarts the daemon; both ask here first and wait.
import { useEffect } from "react";

const held = new Set<symbol>();

/**
 * Says that this component keeps typed text a reload would lose, while `holds` is true. For text that is not on the
 * page at every moment: a phone draws no AI composer while the daemon is away, and its draft waits in state.
 */
export function useUnsentInput(holds: boolean): void {
	useEffect(() => {
		if (!holds) return;
		const key = Symbol("unsent");
		held.add(key);
		return () => {
			held.delete(key);
		};
	}, [holds]);
}

/** The focused field's text when it took the focus: the same text again is saved text the person only stands in. */
let atFocus = "";
const textOf = (element: Element | null): string | undefined =>
	element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
		? element.value
		: undefined;
globalThis.document?.addEventListener("focusin", (event) => {
	atFocus = textOf(event.target as Element) ?? "";
});

/**
 * Whether a reload now would lose what the person is doing: a registered draft, an open dialog, or a field whose text
 * changed since it took the focus. A filled text box alone says nothing: most hold text that is already saved (the
 * script, a caption), and counting them would keep a window from ever being updated.
 */
export function holdsInput(): boolean {
	if (held.size > 0 || document.querySelector("dialog[open]")) return true;
	const active = document.activeElement;
	if (active instanceof HTMLElement && active.isContentEditable) return true;
	const text = textOf(active);
	return !!text && text !== atFocus; // an emptied field has nothing to lose
}
