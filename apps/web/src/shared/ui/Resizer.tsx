// A splitter on the edge of an editor pane (the ARIA window splitter pattern): drag it, or press the arrow keys, to change
// the pane's size along one axis; a double click puts the pane's own size back (what its CSS gives it). The timeline's
// top edge sets its height (#1012); the left panel's right edge and the inspector's left edge set their widths (#1663).
// The size a person picks is kept with the editor's view settings (`shared/lib/pane-size.ts`) under the key the page
// gives `usePaneSize`. How far each pane may go is the page's to say (`limits`), so this part holds no pane's numbers.
import { useCallback, useEffect, useRef, useState } from "react";
import {
	clampSize,
	holdCursor,
	type PaneLimits,
	readPaneSize,
	writePaneSize,
} from "@/shared/lib";
import s from "./Resizer.module.css";

const STEP = 24;

/**
 * Which edge of its pane the splitter is on. The pane grows when that edge moves away from the pane: up for the top
 * edge, left for a left edge, right for a right edge.
 */
export type ResizerEdge = "top" | "left" | "right";

/** The picked size (null: the pane's CSS size) and the setter. Kept per device under `storageKey`. */
export function usePaneSize(storageKey: string) {
	const [size, setSize] = useState<number | null>(() =>
		readPaneSize(storageKey),
	);
	useEffect(() => writePaneSize(storageKey, size), [storageKey, size]);
	return [size, setSize] as const;
}

/** What the splitter tells a screen reader: the pane's size now and the range it may take (px). */
interface Reading {
	now: number;
	min: number;
	max: number;
}

const sameReading = (a: Reading | null, b: Reading | null) =>
	a === b ||
	(!!a && !!b && a.now === b.now && a.min === b.min && a.max === b.max);

/** The pane's size along the splitter's axis now (its CSS size before any pick); 0 while it is folded away. */
function sizeOf(pane: HTMLElement | null, wide: boolean): number {
	const box = pane?.getBoundingClientRect();
	return box ? (wide ? box.width : box.height) : 0;
}

/** Which way an arrow key moves the edge along the splitter's axis: -1 up or left, 1 down or right, 0 not its key. */
function moveOf(key: string, wide: boolean): number {
	if (key === (wide ? "ArrowLeft" : "ArrowUp")) return -1;
	if (key === (wide ? "ArrowRight" : "ArrowDown")) return 1;
	return 0;
}

export function Resizer({
	pane,
	edge,
	limits,
	onSize,
	label,
	testId,
	className,
}: {
	/** The pane whose size this sets (read when a drag starts, so its CSS size is the start). */
	pane: () => HTMLElement | null;
	edge: ResizerEdge;
	/** The range the pane may take now. Called whenever it is needed: the window and the neighbours change. */
	limits: () => PaneLimits;
	/** The new size in px; null puts the pane's CSS size back. */
	onSize(size: number | null): void;
	label: string;
	testId?: string;
	className?: string;
}) {
	const wide = edge !== "top"; // a left or right edge sets a width, the top edge a height
	const grow = edge === "right" ? 1 : -1; // the pointer's step along the axis that makes the pane larger
	const latest = useRef({ pane, limits, wide });
	latest.current = { pane, limits, wide };

	const own = () => sizeOf(latest.current.pane(), latest.current.wide);
	const clamp = (size: number) => clampSize(size, latest.current.limits());

	// What the splitter reports comes from state read after the layout, not from the DOM while rendering: a size
	// read while rendering is the one before this render's change. A folded pane has no size to report.
	const [reading, setReading] = useState<Reading | null>(null);
	const measure = useCallback(() => {
		const now = sizeOf(latest.current.pane(), latest.current.wide);
		const { min, max } = latest.current.limits();
		const next =
			now > 0
				? {
						now: Math.round(now),
						min: Math.round(min),
						max: Math.round(Math.max(min, max)),
					}
				: null;
		setReading((prev) => (sameReading(prev, next) ? prev : next));
	}, []);
	useEffect(measure); // after every render: a pick or the other panel changed the sizes
	useEffect(() => {
		// and when the window or the row of panels changes without a render of the page
		const el = latest.current.pane();
		if (!el) return;
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		if (el.parentElement) ro.observe(el.parentElement);
		return () => ro.disconnect();
	}, [measure]);

	return (
		// biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or a drag; this is the ARIA window splitter pattern
		<div
			className={className ? `${s.resizer} ${className}` : s.resizer}
			data-edge={edge}
			role="separator"
			aria-orientation={wide ? "vertical" : "horizontal"}
			aria-label={label}
			aria-valuemin={reading?.min}
			aria-valuemax={reading?.max}
			aria-valuenow={reading?.now}
			tabIndex={0}
			title={
				wide
					? `${label}: 끌어서 너비 바꾸기, 두 번 눌러 처음 너비`
					: `${label}: 끌어서 높이 바꾸기, 두 번 눌러 처음 높이`
			}
			data-testid={testId}
			onPointerDown={(e) => {
				if (e.button !== 0) return;
				e.preventDefault();
				const el = e.currentTarget;
				el.setPointerCapture(e.pointerId);
				const releaseCursor = holdCursor(wide ? "col-resize" : "row-resize");
				const at = (p: { clientX: number; clientY: number }) =>
					wide ? p.clientX : p.clientY;
				const from = at(e);
				const size0 = own() || latest.current.limits().min;
				const move = (m: PointerEvent) =>
					onSize(clamp(size0 + grow * (at(m) - from)));
				const up = () => {
					el.removeEventListener("pointermove", move);
					el.removeEventListener("pointerup", up);
					el.removeEventListener("pointercancel", up);
					releaseCursor();
				};
				el.addEventListener("pointermove", move);
				el.addEventListener("pointerup", up);
				el.addEventListener("pointercancel", up);
			}}
			onDoubleClick={() => onSize(null)}
			onKeyDown={(e) => {
				const to = moveOf(e.key, wide);
				if (!to || e.metaKey || e.ctrlKey || e.altKey) return;
				onSize(clamp(own() + grow * to * STEP));
				e.preventDefault();
				e.stopPropagation();
			}}
		/>
	);
}
