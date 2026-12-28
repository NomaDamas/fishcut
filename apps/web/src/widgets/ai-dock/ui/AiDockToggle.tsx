// The toolbar owns the shortcut so it can also open a closed dock. The button is the right-panel toggle (#2116,
// shared/ui PanelToggle): the same glyph and motion as the start window's sidebar toggle.
import { useEffect, useRef } from "react";
import { MODAL_LAYER, useSettingsSection } from "@/shared/lib";
import { PanelToggle } from "@/shared/ui";
import type { AiDockController } from "../model/use-ai-dock.ts";
import { AI_DOCK_ID } from "./AiDock.tsx";

const KEY_LABEL = "⌘\\ / Ctrl+\\";
const KEY_SHORTCUTS = "Meta+\\ Control+\\";

/**
 * Another modal layer is open over the start window. Its keys are its own, as the editor's shortcuts leave them
 * (shared/lib keys.ts). The dock's drawer is a modal dialog too, and Cmd+\ must still close it: it is not "another".
 */
function otherModalOpen(): boolean {
	const own = document.getElementById(AI_DOCK_ID);
	return [...document.querySelectorAll(MODAL_LAYER)].some(
		(layer) => !own || !layer.contains(own),
	);
}

export function AiDockToggle({
	dock,
	showLabel = false,
}: {
	dock: AiDockController;
	showLabel?: boolean;
}) {
	const button = useRef<HTMLButtonElement>(null);
	const hasSettings = useSettingsSection() !== null;
	const { open, drawer, setOpen } = dock;

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				hasSettings ||
				event.defaultPrevented ||
				event.isComposing ||
				!(event.metaKey || event.ctrlKey) ||
				event.altKey ||
				event.shiftKey ||
				event.code !== "Backslash" ||
				document.fullscreenElement ||
				otherModalOpen()
			)
				return;
			event.preventDefault();
			setOpen(!open);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [hasSettings, open, setOpen]);

	// A column that closes takes the prompt the focus was in with it: the focus goes back to this button, not to the
	// page's top. (A drawer's Dialog gives the focus back to its opener by itself.) The column is still in the page while
	// it slides shut, so the focus may still be in it, or the browser may already have dropped it.
	const wasOpen = useRef(open);
	useEffect(() => {
		const active = document.activeElement;
		const lost = !active || active === document.body;
		const inside =
			!!active && !!document.getElementById(AI_DOCK_ID)?.contains(active);
		if (wasOpen.current && !open && !drawer && (lost || inside))
			button.current?.focus({ preventScroll: true });
		wasOpen.current = open;
	}, [open, drawer]);

	return (
		<PanelToggle
			ref={button}
			side="right"
			open={open}
			label="AI 작업실"
			shortcut={KEY_LABEL}
			keys={KEY_SHORTCUTS}
			controls={open ? AI_DOCK_ID : undefined}
			testId="ai-dock-toggle"
			onToggle={() => setOpen(!open)}
		>
			{showLabel && <span className="editor-ai-label">AI 작업실</span>}
		</PanelToggle>
	);
}
