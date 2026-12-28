// Dragging a 안내선 or a 여백 손잡이 on the preview (#2595). The line follows the pointer on the screen alone, and letting
// go sends one command, so a drag is one history entry and the frame is not drawn again at every move. What was let
// go stays where it is until the document has it.
import {
	type GridMargin,
	type Guide,
	type GuideAxis,
	gridFits,
	guideSide,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import type { DocumentEditor } from "@/features/edit";
import {
	addGuide,
	boxEdges,
	deleteGuide,
	type GuideLines,
	guideView,
	nearestStop,
	newGuideId,
	pickedGuide,
	SNAP_REACH_PX,
	setGrid,
	setGuide,
	setGuideView,
} from "@/features/guides";
import type { Playback } from "@/features/playback";
import { holdCursor, isWorkEscape } from "@/shared/lib";
import { boundsOf, type SegmentBox } from "./canvas-geometry.ts";

/** A line this far (CSS px) outside the picture is let go of: the 눈금자 is always farther. */
const OUT_PX = 8;
/** Pixels the pointer must travel before a press on a line moves it. */
const SLOP_PX = 3;

export type MarginSide = keyof GridMargin;
export const sideAxis = (side: MarginSide): GuideAxis =>
	side === "left" || side === "right" ? "x" : "y";
const OPPOSITE = {
	top: "bottom",
	bottom: "top",
	left: "right",
	right: "left",
} as const;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Follows one press until the pointer lets go: `end(true)` on release, `end(false)` on Escape or a lost pointer. */
function follow(
	move: (ev: PointerEvent) => void,
	end: (kept: boolean) => void,
) {
	const done = (kept: boolean) => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", up);
		window.removeEventListener("pointercancel", cancel);
		window.removeEventListener("keydown", key, true);
		end(kept);
	};
	const up = (ev: PointerEvent) => {
		move(ev);
		done(true);
	};
	const cancel = () => done(false);
	const key = (ev: KeyboardEvent) => {
		if (!isWorkEscape(ev)) return;
		ev.preventDefault();
		ev.stopPropagation();
		done(false);
	};
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", up);
	window.addEventListener("pointercancel", cancel);
	window.addEventListener("keydown", key, true);
}

export interface GuideDrag {
	/** The lines to show: the document's, or the ones a drag is changing. */
	readonly lines: GuideLines;
	/** The line being dragged; `out` when letting go here takes it away. */
	readonly moving: { readonly id: string; readonly out: boolean } | null;
	/** A press on a placed line; with Option it leaves that one and drags a copy. */
	grab(guide: Guide, e: ReactPointerEvent<HTMLElement>): void;
	/** A press on a 눈금자: a new line comes out of it. */
	pull(axis: GuideAxis, e: ReactPointerEvent<HTMLElement>): void;
	/** A press on a 여백 손잡이. */
	pullMargin(side: MarginSide, e: ReactPointerEvent<HTMLElement>): void;
}

export function useGuideDrag(
	doc: VideoDocument,
	editor: DocumentEditor,
	playback: Playback,
	canvasRef: RefObject<HTMLCanvasElement | null>,
	boxes: readonly SegmentBox[],
): GuideDrag {
	const [draft, setDraft] = useState<GuideLines | null>(null);
	const [moving, setMoving] = useState<GuideDrag["moving"]>(null);
	const boxesRef = useRef(boxes);
	boxesRef.current = boxes;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the new document is the signal: it has what was let go
	useEffect(() => setDraft(null), [doc]);

	const { canvas } = doc;
	/** The pointer's place along an axis, canvas px, and how many CSS px one of them is. */
	const place = (axis: GuideAxis, ev: { clientX: number; clientY: number }) => {
		const r = canvasRef.current?.getBoundingClientRect();
		if (!r || r.width <= 0) return undefined;
		const k = r.width / canvas.width;
		return {
			k,
			at: (axis === "x" ? ev.clientX - r.left : ev.clientY - r.top) / k,
		};
	};
	const show = (next: {
		guides?: readonly Guide[];
		grid?: GuideLines["grid"];
	}) =>
		setDraft({
			canvas,
			...(doc.guides ? { guides: doc.guides } : {}),
			...(doc.grid ? { grid: doc.grid } : {}),
			...next,
		} as GuideLines);
	const send = async (command: ReturnType<typeof setGuide>, label: string) => {
		if (!(await editor.apply(command, label))) setDraft(null);
	};

	const drag = (
		e: ReactPointerEvent<HTMLElement>,
		guide: Omit<Guide, "at"> & { at?: number },
		fresh: "ruler" | "copy" | null,
	) => {
		const { id, axis } = guide;
		const from = place(axis, e);
		if (!from) return;
		e.preventDefault();
		playback.pause();
		pickedGuide.set(id);
		const side = guideSide(axis, canvas);
		// the line is grabbed where the pointer is on it, so a press alone never moves it
		const grip = guide.at === undefined ? 0 : guide.at - from.at;
		const others = (doc.guides ?? []).filter((g) => g.id !== id);
		// a line sticks to what is on the picture now: the edges and middles of the 조각, and the picture's own middle
		const stops = [
			side / 2,
			...boxesRef.current.flatMap((box) => boxEdges(boundsOf(box), axis)),
		].map((at) => ({ at, kind: "center" as const }));
		let at = guide.at ?? 0;
		let out = fresh === "ruler";
		let moved = false;
		let release: (() => void) | undefined;
		follow(
			(ev) => {
				if (!moved) {
					const far = Math.hypot(
						ev.clientX - e.clientX,
						ev.clientY - e.clientY,
					);
					if (far < SLOP_PX) return;
					moved = true;
					release = holdCursor(axis === "x" ? "ew-resize" : "ns-resize");
				}
				const now = place(axis, ev);
				if (!now) return;
				out = now.at * now.k < -OUT_PX || (now.at - side) * now.k > OUT_PX;
				const free = now.at + grip;
				const pulls = guideView.get().snap && !ev.metaKey && !ev.ctrlKey;
				const snap = pulls
					? nearestStop([free], stops, SNAP_REACH_PX / now.k)
					: undefined;
				at = clamp(Math.round(free + (snap?.by ?? 0)), 0, side);
				setMoving({ id, out });
				show({ guides: [...others, { ...guide, at }] });
			},
			(kept) => {
				release?.();
				setMoving(null);
				if (!kept || !moved || (out && fresh)) {
					setDraft(null);
					if (fresh) pickedGuide.set(null);
				} else if (out) {
					pickedGuide.set(null);
					show({ guides: others });
					void send(deleteGuide(id), "안내선 지우기");
				} else if (fresh) {
					focusGuide(id);
					void send(
						addGuide(id, axis, at),
						fresh === "copy" ? "안내선 복제" : "안내선 추가",
					);
				} else if (at !== guide.at)
					void send(setGuide(id, { at }), "안내선 옮기기");
				else setDraft(null);
			},
		);
	};

	return {
		lines: draft ?? doc,
		moving,
		grab(guide, e) {
			if (e.altKey)
				drag(e, { id: newGuideId(), axis: guide.axis, at: guide.at }, "copy");
			else drag(e, guide, null);
		},
		pull(axis, e) {
			setGuideView({ guides: true });
			drag(e, { id: newGuideId(), axis }, "ruler");
		},
		pullMargin(side, e) {
			const grid = doc.grid;
			if (grid?.kind !== "cells") return;
			e.preventDefault();
			playback.pause();
			const axis = sideAxis(side);
			const whole = guideSide(axis, canvas);
			const far = side === "right" || side === "bottom";
			let next = grid;
			const release = holdCursor(axis === "x" ? "ew-resize" : "ns-resize");
			follow(
				(ev) => {
					const now = place(axis, ev);
					if (!now) return;
					const room = whole - grid.margin[OPPOSITE[side]];
					const value = clamp(
						Math.round(far ? whole - now.at : now.at),
						0,
						room,
					);
					const wanted = {
						...grid,
						margin: { ...grid.margin, [side]: value },
					};
					if (!gridFits(wanted, canvas)) return;
					next = wanted;
					show({ grid: next });
				},
				(kept) => {
					release();
					if (kept && next.margin[side] !== grid.margin[side])
						void send(setGrid(next), "격자 여백 바꾸기");
					else setDraft(null);
				},
			);
		},
	};
}

/** Puts the keyboard on a line, so its arrows and Delete go to it. */
export function focusGuide(id: string): void {
	document
		.querySelector<HTMLElement>(`[data-guide="${CSS.escape(id)}"]`)
		?.focus({ preventScroll: true });
}
