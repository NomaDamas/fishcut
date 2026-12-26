// The value graph of a selected clip (CapCut식, #1160): opened from the keyframe menu or Alt+K, it sits on top of
// the clip in a taller row. The header picks one keyed prop and has the quick curves for the move that the playhead
// is in, and < ◇ > (previous keyframe, a keyframe at the playhead, next keyframe). The plot draws the prop's value
// over the clip (keyframe curves included); a keyframe point can be dragged up or down (its value), and a bezier
// move shows its two handles, dragged to shape the curve (keyframe.set_easing custom for that prop). Each drag is
// one gesture, one entry; Escape drops it.

import type { Keyframe, Segment, VideoDocument } from "@fishcut/core/document";
import {
	type EasingPreset,
	easingOf,
	evaluateKeyframes,
} from "@fishcut/core/planner";
import {
	type PointerEvent as ReactPointerEvent,
	useRef,
	useState,
} from "react";
import {
	type DocumentEditor,
	dragGesture,
	EASING_LABELS,
	EASING_MENU,
	easingPath,
	FIELD_LABELS,
	keyedProps,
	localTime,
	neighbourKeyframe,
	toggleKeyframe,
	valueAt,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import type { DragCursor } from "@/shared/lib";
import { KeyframeIcon, NextIcon, PrevIcon } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";

/** The graph's height on top of the clip, px (the row grows by it). */
export const GRAPH_HEIGHT = 150;
const HEAD = 24;
const PAD = 12;

type Bezier = [number, number, number, number];

export function ValueGraph({
	doc,
	segment,
	pxPerSecond,
	left,
	width,
	playheadUs,
	locked,
	editor,
	onSeek,
}: {
	doc: VideoDocument;
	segment: Segment;
	pxPerSecond: number;
	/** The clip's left edge and width in the lane, px. */
	left: number;
	width: number;
	playheadUs: number;
	locked: boolean;
	editor: DocumentEditor;
	onSeek: (us: number) => void;
}) {
	const props = keyedProps(segment);
	const [choice, setChoice] = useState<string | null>(null);
	const prop = choice && props.includes(choice) ? choice : props[0];
	const svg = useRef<SVGSVGElement>(null);
	/** The column while a drag is on (the document follows a moment later). */
	const [live, setLive] = useState<readonly Keyframe[] | null>(null);
	if (!prop) return null;
	const column = live ?? segment.keyframes?.[prop] ?? [];
	const plotH = GRAPH_HEIGHT - HEAD - 2 * PAD;
	const values = column.map((k) => k.value);
	const lo0 = Math.min(...values);
	const hi0 = Math.max(...values);
	const span = hi0 - lo0 || Math.abs(hi0) || 1;
	const lo = lo0 - span * 0.35;
	const hi = hi0 + span * 0.35;
	const x = (us: number) => (us / 1e6) * pxPerSecond;
	const y = (v: number) => PAD + (1 - (v - lo) / (hi - lo)) * plotH;
	const valueOfY = (py: number) => lo + (1 - (py - PAD) / plotH) * (hi - lo);
	const steps = Math.max(2, Math.ceil(width / 3));
	const line = Array.from({ length: steps + 1 }, (_, i) => {
		const t = (i / steps) * segment.duration_us;
		return `${x(t).toFixed(1)},${y(evaluateKeyframes(column, t)).toFixed(1)}`;
	}).join(" ");
	const t = localTime(doc, segment, playheadUs);
	/** The move the playhead is in: the keyframe that starts it. */
	const current =
		t === undefined
			? undefined
			: [...column].reverse().find((k) => k.at_us <= t);
	const at = (e: { clientX: number; clientY: number }) => {
		const m = svg.current?.getScreenCTM()?.inverse();
		if (!m) return { x: 0, y: 0 };
		const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
		return { x: p.x, y: p.y };
	};
	const easing = (k: Keyframe, preset: EasingPreset | "custom", b?: Bezier) =>
		({
			type: "keyframe.set_easing",
			params: {
				segment_id: segment.id,
				prop,
				at_us: k.at_us,
				easing: preset,
				...(preset === "custom" && b ? { bezier: [...b] } : {}),
			},
		}) as CommandJson;
	/** One drag: the column it would make is shown while moving, its commands are one gesture. */
	const drag = (
		e: ReactPointerEvent,
		label: string,
		cursor: DragCursor,
		next: (p: { x: number; y: number }) => {
			column: Keyframe[];
			commands: CommandJson[];
		},
	) => {
		if (e.button !== 0 || locked) return;
		e.preventDefault();
		e.stopPropagation();
		dragGesture(
			editor,
			e,
			label,
			(ev) => {
				const n = next(at(ev));
				setLive(n.column);
				return n.commands;
			},
			{
				cursor,
				onEnd: (_, dragged) => {
					if (dragged) setTimeout(() => setLive(null), 300);
				},
			},
		);
	};
	const start = segment.keyframes?.[prop] ?? [];
	const dragValue = (e: ReactPointerEvent, i: number) => {
		const k = start[i] as Keyframe;
		drag(e, "키프레임 값 바꾸기", "ns-resize", (p) => {
			const value = Number(valueOfY(p.y).toFixed(4));
			return {
				column: start.map((q, j) => (j === i ? { ...q, value } : q)),
				commands: [
					{
						type: "keyframe.set",
						params: {
							segment_id: segment.id,
							prop,
							at_us: k.at_us,
							value,
						},
					},
				],
			};
		});
	};
	const dragHandle = (e: ReactPointerEvent, i: number, handle: 0 | 1) => {
		const a = start[i] as Keyframe;
		const b = start[i + 1] as Keyframe;
		const from = (a.bezier ?? [0.42, 0, 0.58, 1]) as Bezier;
		const dv = b.value - a.value;
		drag(e, "키프레임 곡선: 사용자 곡선", "grabbing", (p) => {
			const fx = Math.min(
				1,
				Math.max(0, (p.x - x(a.at_us)) / (x(b.at_us) - x(a.at_us))),
			);
			const fy =
				dv === 0
					? (from[handle * 2 + 1] as number)
					: Math.min(2.5, Math.max(-1.5, (valueOfY(p.y) - a.value) / dv));
			const bez: Bezier = [...from];
			bez[handle * 2] = Number(fx.toFixed(3));
			bez[handle * 2 + 1] = Number(fy.toFixed(3));
			return {
				column: start.map((q, j) =>
					j === i ? { ...q, interp: "bezier" as const, bezier: bez } : q,
				),
				commands: [easing(a, "custom", bez)],
			};
		});
	};
	const prev = neighbourKeyframe(segment, [prop], t, "prev");
	const next = neighbourKeyframe(segment, [prop], t, "next");
	const here =
		t !== undefined && column.some((k) => Math.abs(k.at_us - t) < 1000);
	const toggleLabel = here
		? "이 시각의 키프레임 지우기"
		: "이 시각에 키프레임 넣기";
	return (
		// a cell of the track's row, like the clips it is drawn over (#1700)
		// biome-ignore lint/a11y/useSemanticElements: positioned over the lane by time, not a table cell
		<div
			className={`tl-graph${locked ? " is-locked" : ""}`}
			role="gridcell"
			tabIndex={-1}
			aria-label="값 그래프"
			data-testid={`value-graph-${segment.id}`}
			data-prop={prop}
			style={{ left, width, height: GRAPH_HEIGHT }}
			onPointerDown={(e) => e.stopPropagation()}
		>
			<div className="tl-graph-head">
				<Select
					className="tl-graph-prop"
					aria-label="그래프 값"
					data-testid="value-graph-prop"
					value={prop}
					onPick={setChoice}
					options={props.map((p) => [p, FIELD_LABELS[p] ?? p])}
				/>
				<span className="tl-graph-curves">
					{EASING_MENU.map((p) => (
						<button
							type="button"
							key={p}
							className={`tl-graph-curve${current && easingOf(current) === p ? " is-on" : ""}`}
							data-testid={`value-graph-curve-${p}`}
							title={EASING_LABELS[p]}
							aria-label={EASING_LABELS[p]}
							disabled={!current || locked || current === column.at(-1)}
							onClick={() =>
								current &&
								void editor.apply(
									[easing(current, p)],
									`키프레임 곡선: ${EASING_LABELS[p]}`,
								)
							}
						>
							<svg viewBox="-2 -2 16 16" aria-hidden="true">
								<path d={easingPath(p, 12, 12)} />
							</svg>
						</button>
					))}
				</span>
				<span className="tl-graph-nav">
					<button
						type="button"
						data-testid="value-graph-prev"
						aria-label="이전 키프레임"
						title="이전 키프레임"
						disabled={prev === undefined}
						onClick={() => prev !== undefined && onSeek(segment.at_us + prev)}
					>
						<PrevIcon size={14} />
					</button>
					<button
						type="button"
						className={`kf-toggle${here ? " is-on" : ""}`}
						data-testid="value-graph-toggle"
						aria-label={toggleLabel}
						title={toggleLabel}
						aria-pressed={here}
						disabled={t === undefined || locked}
						onClick={() =>
							void editor.apply(
								toggleKeyframe(
									doc,
									segment,
									prop,
									playheadUs,
									valueAt(segment, prop, t, 0),
								),
								"키프레임 넣기/빼기",
							)
						}
					>
						<KeyframeIcon size={10} />
					</button>
					<button
						type="button"
						data-testid="value-graph-next"
						aria-label="다음 키프레임"
						title="다음 키프레임"
						disabled={next === undefined}
						onClick={() => next !== undefined && onSeek(segment.at_us + next)}
					>
						<NextIcon size={14} />
					</button>
				</span>
			</div>
			<svg
				ref={svg}
				className="tl-graph-plot"
				width={width}
				height={GRAPH_HEIGHT - HEAD}
				viewBox={`0 0 ${width} ${GRAPH_HEIGHT - HEAD}`}
				role="img"
				aria-label={`${FIELD_LABELS[prop] ?? prop} 값 그래프`}
			>
				<line
					className="tl-graph-rule"
					x1={0}
					x2={width}
					y1={y(hi0)}
					y2={y(hi0)}
				/>
				<line
					className="tl-graph-rule"
					x1={0}
					x2={width}
					y1={y(lo0)}
					y2={y(lo0)}
				/>
				<text className="tl-graph-label" x={4} y={PAD - 2}>
					{hi.toFixed(2)}
				</text>
				<text className="tl-graph-label" x={4} y={PAD + plotH + 10}>
					{lo.toFixed(2)}
				</text>
				<polyline className="tl-graph-line" points={line} />
				{column.slice(0, -1).map((a, i) => {
					const b = column[i + 1] as Keyframe;
					if (a.interp !== "bezier" || !a.bezier) return null;
					const [x1, y1, x2, y2] = a.bezier;
					const dv = b.value - a.value;
					const handle = (
						n: 0 | 1,
						from: Keyframe,
						hx: number,
						hy: number,
					) => ({
						n,
						from,
						x: x(a.at_us + hx * (b.at_us - a.at_us)),
						y: y(a.value + hy * dv),
					});
					const handles = [handle(0, a, x1, y1), handle(1, b, x2, y2)];
					return (
						<g key={`h${a.at_us}`}>
							{handles.map((h) => (
								<line
									key={h.n}
									className="tl-graph-arm"
									x1={x(h.from.at_us)}
									y1={y(h.from.value)}
									x2={h.x}
									y2={h.y}
								/>
							))}
							{handles.map((h) => (
								<circle
									key={h.n}
									className="tl-graph-handle"
									data-testid={`value-graph-handle-${a.at_us}-${h.n}`}
									cx={h.x}
									cy={h.y}
									r={5}
									onPointerDown={(e) => dragHandle(e, i, h.n)}
								/>
							))}
						</g>
					);
				})}
				{column.map((k, i) => (
					// biome-ignore lint/a11y/noStaticElementInteractions: a keyframe point is dragged with the pointer; the inspector's value field is the keyboard path
					<rect
						key={k.at_us}
						className="tl-graph-point"
						data-testid={`value-graph-point-${k.at_us}`}
						x={x(k.at_us) - 5}
						y={y(k.value) - 5}
						width={10}
						height={10}
						transform={`rotate(45 ${x(k.at_us)} ${y(k.value)})`}
						onPointerDown={(e) => dragValue(e, i)}
						onDoubleClick={() => onSeek(segment.at_us + k.at_us)}
					/>
				))}
			</svg>
		</div>
	);
}
