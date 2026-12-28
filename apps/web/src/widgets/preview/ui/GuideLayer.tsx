// The 안내선 a person can grab, the 여백 손잡이 of the grid, and the line a dragged 조각 sticks to (#2595). It lies in the
// pointer surface (CanvasOverlay): over the boxes a press picks a 조각 by, under the selection's own handles. Each line
// is a slider to the keyboard: the arrows move it, Delete takes it away. The grid itself is PreviewOverlays'.
import { type Guide, gridPresetOf, guideSide } from "@fishcut/core/document";
import {
	type KeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	useRef,
	useState,
} from "react";
import type { DocumentEditor } from "@/features/edit";
import {
	addGuide,
	deleteGuide,
	guideView,
	newGuideId,
	pickedGuide,
	setGuide,
} from "@/features/guides";
import type { Selection } from "@/features/select-segment";
import { useStore } from "@/shared/lib";
import { ContextMenu } from "@/shared/ui";
import {
	focusGuide,
	type GuideDrag,
	type MarginSide,
	sideAxis,
} from "../lib/use-guide-drag.ts";
import s from "./GuideLayer.module.css";

const SIDES: readonly MarginSide[] = ["top", "right", "bottom", "left"];
const SIDE_NAMES: { readonly [side in MarginSide]: string } = {
	top: "위",
	right: "오른쪽",
	bottom: "아래",
	left: "왼쪽",
};
/** Canvas pixels one arrow press moves a line; with Shift, STEP_BIG. */
const STEP = 1;
const STEP_BIG = 10;
/** How far beside a line its 복제 stands, canvas px. */
const COPY_BESIDE = 40;

const share = (at: number, side: number) => `${(at / side) * 100}%`;

/** Where a dragged 조각 stands on a line now, per axis. */
export interface SnapHits {
	readonly x?: number;
	readonly y?: number;
}

export function GuideLayer({
	drag,
	hits,
	editor,
	selection,
	onEdit,
}: {
	drag: GuideDrag;
	hits: SnapHits;
	editor: DocumentEditor;
	selection: Selection;
	/** Opens the 속성 fields of a line. */
	onEdit(id: string): void;
}) {
	const { lines, moving } = drag;
	const { canvas, grid } = lines;
	const view = useStore(guideView);
	const picked = useStore(pickedGuide);
	const nothingPicked = useStore(selection.store) === null;
	const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
	/** The run of arrow presses being added up. */
	const run = useRef({ id: "", at: 0 });
	const guides = view.guides ? (lines.guides ?? []) : [];

	const press = (guide: Guide) => (e: ReactPointerEvent<HTMLElement>) => {
		// a right press opens the menu; neither reaches the pointer surface below
		e.stopPropagation();
		if (e.button !== 0) return;
		selection.select(null);
		e.currentTarget.focus({ preventScroll: true });
		drag.grab(guide, e);
	};
	const remove = (id: string) => {
		pickedGuide.set(null);
		void editor.apply(deleteGuide(id), "안내선 지우기");
	};
	const onKeyDown = (guide: Guide) => (e: KeyboardEvent<HTMLElement>) => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const { id, axis } = guide;
		const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[
			e.key
		];
		if (by !== undefined) {
			// an arrow across the line does nothing: it must not step the frame or move a 조각 from here
			const along =
				axis === "x" ? e.key.endsWith("t") : /Up$|Down$/.test(e.key);
			if (along) {
				const key = `guide:${id}`;
				const from =
					run.current.id === id && editor.runOpen(key)
						? run.current.at
						: guide.at;
				const step = by * (e.shiftKey ? STEP_BIG : STEP);
				const at = Math.max(0, Math.min(guideSide(axis, canvas), from + step));
				run.current = { id, at };
				if (at !== from)
					editor.runEdit(key, setGuide(id, { at }), "안내선 옮기기");
			}
		} else if (e.key === "Delete" || e.key === "Backspace") remove(id);
		else if (e.key === "Enter") onEdit(id);
		else if (e.key === "Escape") {
			pickedGuide.set(null);
			e.currentTarget.blur();
		} else return;
		e.preventDefault();
		e.stopPropagation();
	};
	const pickMenu = (what: string) => {
		const guide = guides.find((g) => g.id === menu?.id);
		if (!guide) return;
		if (what === "guide-edit") onEdit(guide.id);
		else if (what === "guide-delete") remove(guide.id);
		else {
			const id = newGuideId();
			const side = guideSide(guide.axis, canvas);
			const beside = guide.at + COPY_BESIDE;
			const at = beside <= side ? beside : guide.at - COPY_BESIDE;
			pickedGuide.set(id);
			void editor
				.apply(addGuide(id, guide.axis, Math.max(0, at)), "안내선 복제")
				.then(() => focusGuide(id));
		}
	};

	return (
		<>
			{guides.map((guide) => {
				const side = guideSide(guide.axis, canvas);
				const dragged = moving?.id === guide.id;
				const out = dragged && moving?.out === true;
				const name = guide.name ? `${guide.name}  ` : "";
				return (
					<div
						key={guide.id}
						className={s.guide}
						data-testid="guide"
						data-guide={guide.id}
						data-axis={guide.axis}
						data-picked={picked === guide.id || dragged ? "" : undefined}
						data-out={out ? "" : undefined}
						data-locked={view.locked ? "" : undefined}
						// near the far edge the label stands on the line's other side, where the area has room for it
						data-flip={
							guide.at > side * (guide.axis === "x" ? 0.55 : 0.92)
								? ""
								: undefined
						}
						style={{
							[guide.axis === "x" ? "left" : "top"]: share(guide.at, side),
						}}
						role="slider"
						tabIndex={view.locked ? -1 : 0}
						aria-label={`${guide.axis === "x" ? "세로" : "가로"} 안내선${guide.name ? ` ${guide.name}` : ""}`}
						aria-orientation={guide.axis === "x" ? "horizontal" : "vertical"}
						aria-valuemin={0}
						aria-valuemax={side}
						aria-valuenow={guide.at}
						aria-valuetext={`${guide.at}px`}
						onFocus={() => pickedGuide.set(guide.id)}
						onPointerDown={press(guide)}
						onKeyDown={onKeyDown(guide)}
						onDoubleClick={(e) => {
							e.stopPropagation();
							onEdit(guide.id);
						}}
						onContextMenu={(e) => {
							e.preventDefault();
							e.stopPropagation();
							pickedGuide.set(guide.id);
							setMenu({ id: guide.id, x: e.clientX, y: e.clientY });
						}}
					>
						<span className={s.label} aria-hidden="true">
							{out
								? "놓으면 지워집니다"
								: `${name}${guide.at}px, ${((guide.at / side) * 100).toFixed(1)}%`}
						</span>
					</div>
				);
			})}
			{grid?.kind === "cells" &&
			// 3등분 and 중앙선 stand as they are until a value is changed in the 속성 fields (직접)
			!gridPresetOf(grid, canvas) &&
			view.grid &&
			!view.locked &&
			nothingPicked
				? SIDES.map((side) => {
						const { margin } = grid;
						const middle = {
							x: (margin.left + canvas.width - margin.right) / 2,
							y: (margin.top + canvas.height - margin.bottom) / 2,
						};
						const at = {
							...middle,
							...(side === "left" ? { x: margin.left } : {}),
							...(side === "right" ? { x: canvas.width - margin.right } : {}),
							...(side === "top" ? { y: margin.top } : {}),
							...(side === "bottom"
								? { y: canvas.height - margin.bottom }
								: {}),
						};
						return (
							<span
								key={side}
								className={s.margin}
								data-testid={`grid-margin-${side}`}
								data-axis={sideAxis(side)}
								title={`${SIDE_NAMES[side]} 여백 ${margin[side]}px (끌어서 바꾸기)`}
								style={{
									left: share(at.x, canvas.width),
									top: share(at.y, canvas.height),
								}}
								onPointerDown={(e) => {
									e.stopPropagation();
									if (e.button === 0) drag.pullMargin(side, e);
								}}
							/>
						);
					})
				: null}
			{(["x", "y"] as const).map((axis) =>
				hits[axis] === undefined ? null : (
					<i
						key={axis}
						className={s.hit}
						data-testid={`snap-${axis}`}
						data-axis={axis}
						style={{
							[axis === "x" ? "left" : "top"]: share(
								hits[axis],
								guideSide(axis, canvas),
							),
						}}
					/>
				),
			)}
			{menu ? (
				<ContextMenu
					x={menu.x}
					y={menu.y}
					label="안내선"
					testId="guide-menu"
					entries={[
						{ kind: "item", id: "guide-edit", label: "값과 이름 고치기" },
						{ kind: "item", id: "guide-copy", label: "복제" },
						{
							kind: "item",
							id: "guide-delete",
							label: "지우기",
							shortcut: "Delete",
						},
					]}
					onPick={pickMenu}
					onClose={() => setMenu(undefined)}
				/>
			) : null}
		</>
	);
}
