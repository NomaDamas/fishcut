// 눈금자 (glossary, #2595): two strips along the top and the left of the preview area with the picture's own pixels on
// them. A press dragged out of one brings a new 안내선: out of the top a level line, out of the left an upright one.
// Pictures to a screen reader; the 보기 menu adds a line without the pointer.
import { type GuideAxis, guideSide } from "@fishcut/core/document";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { CanvasSize } from "../lib/canvas-geometry.ts";
import { useCanvasFrame } from "../lib/use-canvas-frame.ts";
import s from "./Rulers.module.css";

/** The steps a numbered mark can stand at, canvas px; the first that leaves a number room is taken. */
const STEPS = [20, 40, 100, 200, 400, 1000, 2000];
const ROOM_PX = 44;
/** Marks between two numbers. */
const PARTS = 4;

/** Every mark along `side` canvas px at `k` CSS px each: the numbered ones and the short ones between them. */
export function rulerMarks(
	side: number,
	k: number,
): { at: number; numbered: boolean }[] {
	if (!(k > 0)) return [];
	const step = STEPS.find((s) => s * k >= ROOM_PX) ?? (STEPS.at(-1) as number);
	const marks: { at: number; numbered: boolean }[] = [];
	for (let i = 0; (i * step) / PARTS <= side; i++)
		marks.push({ at: (i * step) / PARTS, numbered: i % PARTS === 0 });
	return marks;
}

export function Rulers({
	canvas,
	canvasRef,
	locked,
	onPull,
}: {
	canvas: CanvasSize;
	canvasRef: RefObject<HTMLCanvasElement | null>;
	locked: boolean;
	/** A press on the strip a line of this axis comes out of. */
	onPull(axis: GuideAxis, e: ReactPointerEvent<HTMLElement>): void;
}) {
	const frame = useCanvasFrame(canvasRef);
	const k = frame.width / canvas.width;
	return (
		<>
			{(["x", "y"] as const).map((along) => {
				const start = along === "x" ? frame.left : frame.top;
				const axis = along === "x" ? "y" : "x";
				return (
					<div
						key={along}
						className={s.ruler}
						data-testid={`ruler-${along}`}
						data-along={along}
						data-locked={locked ? "" : undefined}
						aria-hidden="true"
						title={
							locked
								? "안내선이 잠겨 있습니다"
								: `끌면 ${axis === "x" ? "세로" : "가로"} 안내선`
						}
						onPointerDown={(e) => {
							if (e.button === 0) onPull(axis, e);
						}}
					>
						{rulerMarks(guideSide(along, canvas), k).map(({ at, numbered }) => (
							<i
								key={at}
								data-numbered={numbered ? "" : undefined}
								style={{
									[along === "x" ? "left" : "top"]: start + at * k,
								}}
							>
								{numbered ? <span>{at}</span> : null}
							</i>
						))}
					</div>
				);
			})}
			<div className={s.corner} aria-hidden="true" />
		</>
	);
}
