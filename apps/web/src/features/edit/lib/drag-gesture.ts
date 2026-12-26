import type { CommandJson } from "@/shared/api";
import { type DragCursor, holdCursor, isWorkEscape } from "@/shared/lib";
import type { DocumentEditor, Gesture } from "../model/editor.ts";

/**
 * A press that becomes one daemon gesture (one history entry) when the pointer goes `far` enough: every move sends
 * `commandsAt` (nothing when it has none), letting go sends the last one and commits, and Escape or a lost pointer
 * drops it. `cursor` is what the whole page shows while it lasts (#1633). `onEnd` runs once at the end, `dragged` or
 * not.
 */
export function dragGesture(
	editor: DocumentEditor,
	press: { clientX: number; clientY: number },
	label: string,
	commandsAt: (ev: PointerEvent) => CommandJson | CommandJson[] | undefined,
	{
		far = (dx, dy) => Math.hypot(dx, dy) >= 2,
		cursor,
		onEnd,
	}: {
		far?: (dx: number, dy: number) => boolean;
		cursor?: DragCursor;
		onEnd?: (ev: Event, dragged: boolean) => void;
	} = {},
): void {
	const { clientX: x0, clientY: y0 } = press;
	let gesture: Gesture | undefined;
	let releaseCursor: (() => void) | undefined;
	const send = (ev: PointerEvent) => {
		const commands = commandsAt(ev);
		if (commands) gesture?.update(commands);
	};
	const move = (ev: PointerEvent) => {
		if (!gesture) {
			if (!far(ev.clientX - x0, ev.clientY - y0)) return;
			gesture = editor.gesture(label);
			if (cursor) releaseCursor = holdCursor(cursor);
		}
		send(ev);
	};
	const end = (ev: Event) => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", end);
		window.removeEventListener("pointercancel", end);
		window.removeEventListener("keydown", key, true);
		releaseCursor?.();
		if (gesture && ev.type === "pointerup") {
			send(ev as PointerEvent);
			void gesture.commit();
		} else void gesture?.cancel();
		onEnd?.(ev, gesture !== undefined);
	};
	const key = (ev: KeyboardEvent) => {
		if (!isWorkEscape(ev)) return;
		ev.preventDefault();
		ev.stopPropagation();
		end(ev);
	};
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", end);
	window.addEventListener("pointercancel", end);
	window.addEventListener("keydown", key, true);
}

/** The click that follows a press must not reach the clip under it. */
export function swallowClick(): void {
	const swallow = (click: Event) => {
		click.stopPropagation();
		click.preventDefault();
	};
	window.addEventListener("click", swallow, { capture: true, once: true });
	setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}
