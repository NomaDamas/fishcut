// A sound segment's envelope on the timeline (CapCut식, #1144; a video's own sound too, #1177, in the sound band under
// its frame previews). Every sound segment with a fade shows its fade
// shapes: a dark area over the clip, from its edge up to where the fade ends, drawn over the clip's name so the
// name never hides it. A selected sound segment also has its handles: a round handle at the top where the fade in
// ends and one where the fade out begins (at the top corners while there is no fade), dragged sideways to change
// the fade's length, and the volume line across the clip at a height in proportion to its volume (the top is the document's +12 dB), dragged up and
// down to change it (relative to where the press began, the whole range over at least LINE_TRAVEL_PX) (not shown while the volume has keyframes: the keyframes are the volume then). A handle or line
// drag is one daemon gesture (one history entry; Escape drops it), built on the document as it was when the drag
// began, so the segment never moves under it. While the volume line is dragged, the level shows in dB beside it
// (`volume-db`); the waveform under it follows the volume as it changes (waveColumns reads the gain).

import type { Segment, VideoDocument } from "@fishcut/core/document";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	useState,
} from "react";
import {
	type DocumentEditor,
	dragGesture,
	type FadeSide,
	fadeCommand,
	swallowClick,
	volumeLevel,
	volumeLineCommand,
	volumeToDb,
} from "@/features/edit";
import type { DragCursor } from "@/shared/lib";

/** The volume line's whole range (silence to +12 dB) takes at least this much pointer travel. */
export const LINE_TRAVEL_PX = 96;

const fadeOf = (segment: Segment, side: FadeSide) =>
	Number(segment.props[side === "in" ? "fade_in_us" : "fade_out_us"] ?? 0) || 0;

/** The dark area of a fade: above a curve that rises from the clip's bottom at its edge to its top where it ends. */
function FadeShape({ side, width }: { side: FadeSide; width: number }) {
	if (width < 1) return null;
	return (
		<svg
			className={`tl-fade tl-fade-${side}`}
			data-testid={`fade-shape-${side}`}
			width={width}
			viewBox="0 0 100 100"
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			<path
				d={
					side === "in"
						? "M0 0 L0 100 C25 45 55 6 100 0 Z"
						: "M100 0 L100 100 C75 45 45 6 0 0 Z"
				}
			/>
		</svg>
	);
}

export function SoundEnvelope({
	doc,
	segment,
	width,
	pxPerSecond,
	selected,
	locked,
	editor,
}: {
	doc: VideoDocument;
	segment: Segment;
	/** The clip's width in px. */
	width: number;
	pxPerSecond: number;
	selected: boolean;
	locked: boolean;
	editor: DocumentEditor;
}) {
	const px = (us: number) => (us / 1e6) * pxPerSecond;
	const fadeIn = Math.min(width, px(fadeOf(segment, "in")));
	const fadeOut = Math.min(width, px(fadeOf(segment, "out")));
	const volume = Number(segment.props.volume ?? 1);
	const keyed = (segment.keyframes?.volume?.length ?? 0) > 0;
	/** The volume line is being dragged: its dB shows beside it. */
	const [dragging, setDragging] = useState(false);

	/**
	 * One drag of a handle or the line: `commandAt` turns the pointer into the command for the gesture, and `cursor`
	 * is what the whole page shows while it lasts (#1633).
	 */
	const drag = (
		e: ReactPointerEvent<HTMLElement>,
		label: string,
		cursor: DragCursor,
		commandAt: (ev: PointerEvent) => ReturnType<typeof fadeCommand>,
	) => {
		if (e.button !== 0 || locked) return;
		e.stopPropagation();
		e.preventDefault();
		dragGesture(editor, e, label, commandAt, {
			cursor,
			onEnd: (_, dragged) => {
				if (!dragged) return;
				setDragging(false);
				swallowClick();
			},
		});
	};

	const fadeHandle = (side: FadeSide) => {
		const distance = side === "in" ? fadeIn : fadeOut;
		const start = fadeOf(segment, side);
		const [doc0, segment0] = [doc, segment];
		return (
			<span
				className={`tl-fade-handle tl-fade-handle-${side}`}
				data-testid={`fade-handle-${side}-${segment.id}`}
				data-fade-us={start}
				// CSS places each handle from its own edge in the sound box, inside the selected clip's border.
				style={{ "--fade-distance": `${distance}px` } as CSSProperties}
				title={side === "in" ? "들어오기 길이 끌기" : "나가기 길이 끌기"}
				onPointerDown={(e) => {
					const x0 = e.clientX;
					drag(
						e,
						side === "in" ? "들어오기 바꾸기" : "나가기 바꾸기",
						"grabbing",
						(ev) => {
							const dx = ((ev.clientX - x0) / pxPerSecond) * 1e6;
							return fadeCommand(
								doc0,
								segment0,
								side,
								start + (side === "in" ? dx : -dx),
							);
						},
					);
				}}
			/>
		);
	};

	const level = volumeLevel(volume);
	return (
		<>
			{fadeIn > 0 ? <FadeShape side="in" width={fadeIn} /> : null}
			{fadeOut > 0 ? <FadeShape side="out" width={fadeOut} /> : null}
			{selected && !locked && !keyed ? (
				<span
					className="tl-volume-line"
					data-testid={`volume-line-${segment.id}`}
					data-volume={volume}
					style={{ top: `${(1 - level) * 100}%` }}
					title={`음량 ${volumeToDb(volume).toFixed(1)}dB, 위아래로 끌기`}
					onPointerDown={(e) => {
						const box = e.currentTarget.parentElement?.getBoundingClientRect();
						// the line moves with the pointer over at least LINE_TRAVEL_PX, so a thin row or a video's sound
						// band still takes small steps (in a taller box the line stays under the pointer)
						const travel = Math.max(box?.height || 1, LINE_TRAVEL_PX);
						const [y0, level0, segment0] = [e.clientY, level, segment];
						drag(e, "음량 바꾸기", "ns-resize", (ev) => {
							setDragging(true);
							return volumeLineCommand(
								segment0,
								level0 - (ev.clientY - y0) / travel,
							);
						});
					}}
				>
					{dragging ? (
						<span className="tl-volume-db" data-testid="volume-db">
							{volumeToDb(volume).toFixed(1)}dB
						</span>
					) : null}
				</span>
			) : null}
			{selected && !locked ? (
				<>
					{fadeHandle("in")}
					{fadeHandle("out")}
				</>
			) : null}
		</>
	);
}
