// A modal dialog over its workspace pane: the native <dialog> opened with showModal, so
// the page under it stays mounted but inert, and the dialog sits in the top layer above every popover. The element
// fills the window and dims it; `children` is the panel. Closing is the owner's: `onClose` runs for the Escape key,
// a click on the dimmed area and a close the browser makes by itself, and the owner unmounts the dialog. Escape that
// a field uses (a text field, a select, or a handler that called preventDefault, such as the key form's cancel)
// stays with the field. Tab and Shift+Tab stay inside the dialog; on close the focus returns to what opened it.
// While it is open no key reaches the editor's shortcuts (shared/lib keys.ts).
import {
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	useLayoutEffect,
	useRef,
} from "react";

import { useWorkspacePaneVisible } from "../lib/workspace-pane.ts";

/** What can take the focus inside a dialog or a popover panel. */
export const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export interface DialogProps {
	/** The id of the element that names the dialog (its title). */
	labelledBy: string;
	onClose(): void;
	className?: string;
	"data-testid"?: string;
	children: ReactNode;
}

const fieldTakesEscape = (t: EventTarget | null): boolean =>
	t instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName);

/** A button that is off and keeps the focus (Button's focusableWhenDisabled): it prevents every key and uses none. */
const isOffButton = (t: EventTarget | null): boolean =>
	t instanceof HTMLElement && t.ariaDisabled === "true";

export function Dialog({
	labelledBy,
	onClose,
	className,
	children,
	...rest
}: DialogProps) {
	const ref = useRef<HTMLDialogElement>(null);
	const visible = useWorkspacePaneVisible();
	const closeRef = useRef(onClose);
	closeRef.current = onClose;
	const downOnBackdrop = useRef(false);

	useLayoutEffect(() => {
		const d = ref.current;
		if (!d || !visible) return;
		const opener =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		// the browser's own close request: keep the element open and let the owner decide (onKeyDown does Escape)
		const onCancel = (e: Event) => e.preventDefault();
		// a close the browser forced anyway (repeated close requests): the owner closes too
		const onNativeClose = () => {
			if (!d.open) closeRef.current();
		};
		d.addEventListener("cancel", onCancel);
		d.addEventListener("close", onNativeClose);
		if (!d.open) d.showModal();
		// The owner can mark responsive alternatives; focus the first one visible in this layout. A panel that would take the
		// focus itself (a phone's sheet) leaves it to a field in it that asks for it.
		const marked = [
			...d.querySelectorAll<HTMLElement>("[data-autofocus]"),
		].filter((el) => el.getClientRects().length > 0);
		marked
			.find((el) => !marked.some((other) => other !== el && el.contains(other)))
			?.focus();
		return () => {
			// the listeners go first, so the close below is not taken for one the browser made
			d.removeEventListener("cancel", onCancel);
			d.removeEventListener("close", onNativeClose);
			if (d.open) d.close();
			if (opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, [visible]);

	const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
		if (e.key === "Escape") {
			if (e.defaultPrevented && !isOffButton(e.target)) return;
			if (fieldTakesEscape(e.target)) return;
			e.preventDefault();
			closeRef.current();
			return;
		}
		if (e.key !== "Tab" || !ref.current) return;
		const items = [
			...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE),
		].filter((el) => el.getClientRects().length > 0);
		const first = items[0];
		const lastItem = items.at(-1);
		if (!first || !lastItem) {
			e.preventDefault();
			return;
		}
		const at = document.activeElement;
		const inside = items.includes(at as HTMLElement);
		if (e.shiftKey && (at === first || !inside)) {
			e.preventDefault();
			lastItem.focus();
		} else if (!e.shiftKey && (at === lastItem || !inside)) {
			e.preventDefault();
			first.focus();
		}
	};

	// the dimmed area is the <dialog> itself; a press that starts in the panel and ends outside is not a click on it
	const onMouseDown = (e: MouseEvent<HTMLDialogElement>) => {
		downOnBackdrop.current = e.target === e.currentTarget;
	};
	const onClick = (e: MouseEvent<HTMLDialogElement>) => {
		if (downOnBackdrop.current && e.target === e.currentTarget)
			closeRef.current();
		downOnBackdrop.current = false;
	};

	return (
		<dialog
			ref={ref}
			className={`dialog${className ? ` ${className}` : ""}`}
			aria-modal="true"
			aria-labelledby={labelledBy}
			data-testid={rest["data-testid"]}
			onKeyDown={onKeyDown}
			onMouseDown={onMouseDown}
			onClick={onClick}
		>
			{children}
		</dialog>
	);
}
