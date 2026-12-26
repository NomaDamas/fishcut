// One element that moves between places of the page with what React drew in it still running (#2283): the phone's AI
// 작업실 goes from under the preview to over the full-screen picture while Pi is answering. The content is a portal into
// `element` (createPortal), so React never sees a different container; a MovableSlot is a place, and the one that is
// mounted holds the element. Taking an element out of the page forgets how far its parts were scrolled, so a slot writes
// that down as it lets go and the next one puts it back.
import { useLayoutEffect, useRef, useState } from "react";

const scrolled = new WeakMap<HTMLElement, [Element, number][]>();

export function useMovable(className?: string): HTMLElement {
	const [element] = useState(() => {
		const div = document.createElement("div");
		if (className) div.className = className;
		return div;
	});
	return element;
}

export function MovableSlot({
	element,
	className,
}: {
	element: HTMLElement;
	className?: string;
}) {
	const place = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const slot = place.current;
		if (!slot) return;
		slot.append(element);
		for (const [part, top] of scrolled.get(element) ?? []) part.scrollTop = top;
		scrolled.delete(element);
		return () => {
			if (element.parentElement !== slot) return;
			scrolled.set(
				element,
				[...element.querySelectorAll("*")]
					// a list that hangs from its end counts up from there in negative numbers
					.filter((part) => part.scrollTop !== 0)
					.map((part) => [part, part.scrollTop]),
			);
			element.remove();
		};
	}, [element]);
	return <div ref={place} className={className} />;
}
