// Safari on iPhone can fullscreen a native video without exposing fullscreen for a canvas.
// Keep the compositor in place. The top layer escapes editor stacking contexts and clipping.
export function openViewportPreview(area: HTMLElement): () => void {
	const doc = area.ownerDocument;
	const background: HTMLElement[] = [];
	for (
		let child: HTMLElement | null = area;
		child && child !== doc.body;
		child = child.parentElement
	) {
		for (const sibling of child.parentElement?.children ?? []) {
			if (
				sibling !== child &&
				sibling instanceof HTMLElement &&
				!sibling.inert
			) {
				sibling.inert = true;
				background.push(sibling);
			}
		}
	}
	area.dataset.fullscreenViewport = "true";
	area.setAttribute("role", "dialog");
	area.setAttribute("aria-modal", "true");
	area.setAttribute("aria-label", "전체 화면 미리보기");
	if (typeof area.showPopover === "function") {
		area.popover = "manual";
		try {
			area.showPopover();
		} catch {
			area.removeAttribute("popover");
		}
	}
	const cycleFocus = (event: KeyboardEvent) => {
		if (event.key !== "Tab") return;
		const controls = [
			...area.querySelectorAll<HTMLElement>("button:enabled, input:enabled"),
		];
		const first = controls[0],
			last = controls.at(-1);
		if (!first || !last) return;
		if (
			event.shiftKey &&
			(doc.activeElement === first || doc.activeElement === area)
		) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && doc.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	};
	area.addEventListener("keydown", cycleFocus);
	return () => {
		area.removeEventListener("keydown", cycleFocus);
		area.removeAttribute("popover");
		delete area.dataset.fullscreenViewport;
		area.removeAttribute("role");
		area.removeAttribute("aria-modal");
		area.removeAttribute("aria-label");
		for (const sibling of background) sibling.inert = false;
	};
}
