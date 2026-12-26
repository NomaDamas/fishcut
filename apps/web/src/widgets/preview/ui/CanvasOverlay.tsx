// Picking and transforming on the preview (#997), laid over the compositor canvas: a press selects the top
// drawn segment under the pointer (hidden tracks draw nothing; locked tracks are passed through), the selected
// segment gets a selection box with corner handles (scale keeping the ratio; Shift frees each axis, as in
// CapCut) and a rotation handle above it (Shift snaps to 15 degrees), and dragging the box moves it (Shift keeps
// one axis; its edges and middle stick to the 안내선, the 격자 and the picture's middle unless Cmd or Ctrl is held, #2595). A drag is one daemon gesture (begin, updates, commit), so it is one history entry; Escape cancels it.
// The arrow keys nudge the selected segment by one canvas pixel (Shift: ten); a run of presses less than
// RUN_GAP_MS apart is one history entry (DocumentEditor.runEdit). Double-clicking a text opens an editor for its
// words right on the preview, all selected (Enter makes a new line; leaving or Cmd/Ctrl+Enter keeps the words as
// one history entry, Escape drops them).
// Values follow the inspector's rule: a keyframed field gets a keyframe at the playhead. The boxes come from the
// plan the canvas just drew, so what the person grabs is what they see; pointer positions turn into canvas pixels
// through the canvas element's on-screen box, so it holds at any fit.

import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import { TEXT_FONT_SIZE_DEFAULT } from "@fishcut/core/kinds";
import {
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type DocumentEditor,
	dragGesture,
	localTime,
	setText,
	type TransformValues,
	transformCommands,
	valueAt,
} from "@/features/edit";
import {
	boxEdges,
	guideView,
	nearestStop,
	SNAP_REACH_PX,
	snapStops,
} from "@/features/guides";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { keyBelongsToField, useStore } from "@/shared/lib";
import { listStep } from "@/shared/lib/list-step.ts";
import { LiveAnnouncer } from "@/shared/ui";
import {
	boundsOf,
	type CanvasSize,
	dragBy,
	moveBy,
	orientedBox,
	type Point,
	pick,
	rotateFromHandle,
	type SegmentBox,
	type StartTransform,
	scaleFromHandle,
} from "../lib/canvas-geometry.ts";
import { useCanvasFrame } from "../lib/use-canvas-frame.ts";
import type { GuideDrag } from "../lib/use-guide-drag.ts";
import { GuideLayer, type SnapHits } from "./GuideLayer.tsx";

export interface CanvasOverlayProps {
	doc: VideoDocument;
	boxes: readonly SegmentBox[];
	canvasRef: RefObject<HTMLCanvasElement | null>;
	playback: Playback;
	selection: Selection;
	editor: DocumentEditor;
	guides: GuideDrag;
	/** Opens the 속성 fields of a 안내선. */
	onEditGuide(id: string): void;
}

type Mode = "move" | "scale" | "rotate";
const GESTURE_LABELS: { [mode in Mode]: string } = {
	move: "캔버스에서 옮기기",
	scale: "배율 바꾸기",
	rotate: "회전",
};
const CORNERS = ["nw", "ne", "se", "sw"] as const;
/** Pixels the pointer must travel before a press becomes a drag (below it is a click). */
const DRAG_SLOP_PX = 3;
/** Canvas pixels one arrow press moves the selected segment; with Shift, NUDGE_BIG_PX. */
const NUDGE_PX = 1;
const NUDGE_BIG_PX = 10;
const NO_HITS: SnapHits = {};
const ARROWS: { [key: string]: [number, number] } = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
};

/** The transform values of `segment` at the playhead (its keyframed value there, else its plain value). */
function transformAt(
	doc: VideoDocument,
	segment: Segment,
	playheadUs: number,
): StartTransform {
	const t = localTime(doc, segment, playheadUs);
	const v = (field: string, fallback: number) =>
		valueAt(segment, field, t, fallback);
	return {
		x: v("x", 0),
		y: v("y", 0),
		scale_x: v("scale_x", 1),
		scale_y: v("scale_y", 1),
		rotation: v("rotation", 0),
	};
}

const assetOf = (doc: VideoDocument, segment: Segment) =>
	doc.assets.find((x) => x.id === segment.asset_id);

/** The text a text segment's asset holds, or undefined for any other segment. */
function textOf(doc: VideoDocument, segment: Segment): string | undefined {
	const m = assetOf(doc, segment);
	if (m?.kind !== "text") return undefined;
	return typeof m.props.text === "string" ? m.props.text : "";
}

/** The font size, in canvas px, the planner draws a text asset with (the kind's default when unset). */
function fontSizeOf(doc: VideoDocument, segment: Segment): number {
	const size = assetOf(doc, segment)?.props.font_size;
	return typeof size === "number" ? size : TEXT_FONT_SIZE_DEFAULT;
}

interface TextEdit {
	segmentId: string;
	/** The words when editing began; leaving with the same words sends nothing. */
	from: string;
	draft: string;
}

function owner(
	doc: VideoDocument,
	id: string,
): { track: Track; segment: Segment } | undefined {
	for (const track of doc.tracks) {
		const segment = track.segments.find((s) => s.id === id);
		if (segment) return { track, segment };
	}
	return undefined;
}

export function CanvasOverlay({
	doc,
	boxes,
	canvasRef,
	playback,
	selection,
	editor,
	guides,
	onEditGuide,
}: CanvasOverlayProps) {
	const selected = useStore(selection.store);
	const frame = useCanvasFrame(canvasRef);
	const [hover, setHover] = useState<string | null>(null);
	const [active, setActive] = useState<Mode | null>(null);
	const [hits, setHits] = useState(NO_HITS);
	const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
	const [keyboardMessage, setKeyboardMessage] = useState(
		"미리보기 개체를 선택하세요",
	);
	const docRef = useRef(doc);
	docRef.current = doc;
	/** The run of arrow presses being added up: the segment, its values when the run began, and the offset. */
	const nudge = useRef<{
		segmentId: string;
		base: StartTransform;
		dx: number;
		dy: number;
	} | null>(null);
	const canvas: CanvasSize = doc.canvas;
	const k = frame.width > 0 ? frame.width / canvas.width : 0;
	const locked = useMemo(() => {
		const ids = new Set<string>();
		for (const t of doc.tracks)
			if (t.locked) for (const s of t.segments) ids.add(s.id);
		return ids;
	}, [doc]);
	const pickable = (id: string) => !locked.has(id);

	/** A pointer position in canvas pixels (the document's pixel grid). */
	const toCanvas = (clientX: number, clientY: number): Point | undefined => {
		const el = canvasRef.current;
		if (!el) return undefined;
		const r = el.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) return undefined;
		return {
			x: ((clientX - r.left) * canvas.width) / r.width,
			y: ((clientY - r.top) * canvas.height) / r.height,
		};
	};

	const begin = (
		e: ReactPointerEvent<HTMLElement>,
		segmentId: string,
		mode: Mode,
	) => {
		const doc0 = docRef.current;
		const found = owner(doc0, segmentId);
		const from = toCanvas(e.clientX, e.clientY);
		if (!found || found.track.locked || !from) return;
		e.preventDefault();
		const { segment } = found;
		const playhead = playback.state.time_us;
		const start = transformAt(doc0, segment, playhead);
		const box = boxes.find((b) => b.segment_id === segmentId);
		const bounds = box && boundsOf(box);
		const stops = snapStops(guides.lines, guideView.get());
		/** Where a move to `to` leaves the 조각: at the pointer, or on the line one of its edges or its middle came near. */
		const moveTo = (to: Point, ev: PointerEvent) => {
			const by = dragBy(to.x - from.x, to.y - from.y, ev.shiftKey);
			const hit: { x?: number; y?: number } = {};
			if (bounds && k > 0 && !ev.metaKey && !ev.ctrlKey)
				for (const [i, axis] of (["x", "y"] as const).entries()) {
					// a move that is off along this axis (Shift, or a pointer that went straight) stays off
					if (!by[i]) continue;
					const snap = nearestStop(
						boxEdges(bounds, axis).map((v) => v + (by[i] as number)),
						stops[axis],
						SNAP_REACH_PX / k,
					);
					if (!snap) continue;
					by[i] += snap.by;
					hit[axis] = snap.stop.at;
				}
			setHits((was) => (was.x === hit.x && was.y === hit.y ? was : hit));
			return moveBy(start, ...by, canvas);
		};
		const valuesAt = (ev: PointerEvent): TransformValues | undefined => {
			const to = toCanvas(ev.clientX, ev.clientY);
			if (!to) return undefined;
			if (mode === "move") return moveTo(to, ev);
			if (mode === "scale")
				return scaleFromHandle(start, canvas, from, to, !ev.shiftKey);
			return rotateFromHandle(start, canvas, from, to, ev.shiftKey);
		};
		dragGesture(
			editor,
			e,
			GESTURE_LABELS[mode],
			(ev) => {
				setActive(mode);
				const values = valuesAt(ev);
				return values && transformCommands(doc0, segment, values, playhead);
			},
			{
				far: (dx, dy) => Math.hypot(dx, dy) >= DRAG_SLOP_PX,
				onEnd: () => {
					setActive(null);
					setHits(NO_HITS);
				},
			},
		);
	};

	const onPress = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		const p = toCanvas(e.clientX, e.clientY);
		if (!p) return;
		playback.pause();
		// what the person sees on top is what they grab (a layer under it is reached by the layer list or the
		// timeline, or by locking the one above)
		const hit = pick(boxes, p, pickable);
		selection.select(hit?.segment_id ?? null);
		if (hit) begin(e, hit.segment_id, "move");
	};

	const onHover = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.buttons !== 0 || active) return;
		const p = toCanvas(e.clientX, e.clientY);
		const id = p ? (pick(boxes, p, pickable)?.segment_id ?? null) : null;
		if (id !== hover) setHover(id);
	};

	// The arrow keys nudge the selected visual segment. Capture phase, so the page's own arrow keys (a frame step)
	// do not also run; a key typed into a field is never taken.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const dir = ARROWS[e.key];
			if (!dir || e.metaKey || e.ctrlKey || e.altKey || keyBelongsToField(e))
				return;
			// a 안내선 with the keyboard on it moves itself (GuideLayer)
			if (e.target instanceof Element && e.target.closest("[data-guide]"))
				return;
			const id = selection.current;
			const doc0 = docRef.current;
			const found = id ? owner(doc0, id) : undefined;
			if (found?.track.type !== "visual" || found.track.locked) return;
			e.preventDefault();
			e.stopPropagation();
			playback.pause();
			const { segment } = found;
			const playhead = playback.state.time_us;
			const key = `nudge:${segment.id}`;
			let run = nudge.current;
			if (!run || run.segmentId !== segment.id || !editor.runOpen(key)) {
				run = {
					segmentId: segment.id,
					base: transformAt(doc0, segment, playhead),
					dx: 0,
					dy: 0,
				};
				nudge.current = run;
			}
			const step = e.shiftKey ? NUDGE_BIG_PX : NUDGE_PX;
			run.dx += dir[0] * step;
			run.dy += dir[1] * step;
			const values = moveBy(run.base, run.dx, run.dy, doc0.canvas);
			editor.runEdit(
				key,
				transformCommands(doc0, segment, values, playhead),
				"조금씩 옮기기",
			);
			setKeyboardMessage("선택한 미리보기 개체를 키보드로 옮겼습니다");
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [editor, playback, selection]);

	/** A double click on a text opens its words for editing right on the preview, all selected. */
	const onDoubleClick = () => {
		if (!selected || locked.has(selected)) return;
		const m = owner(doc, selected);
		const text = m ? textOf(doc, m.segment) : undefined;
		if (text === undefined) return;
		playback.pause();
		setTextEdit({ segmentId: selected, from: text, draft: text });
	};
	// the latest edit, read by the handlers: Escape and the blur that follows the editor closing end it only once
	const textEditRef = useRef(textEdit);
	textEditRef.current = textEdit;
	const finishTextEdit = (keep: boolean) => {
		const edit = textEditRef.current;
		if (!edit) return;
		textEditRef.current = null;
		setTextEdit(null);
		// Enter makes a new line; one left at the end (Enter pressed to finish) is not part of the words
		const words = edit.draft.replace(/\n+$/, "");
		if (keep && words !== edit.from)
			void editor.apply(setText(edit.segmentId, words), "글자 고치기");
	};
	// the edited segment went away (an undo, a delete): the editor closes without sending
	useEffect(() => {
		if (textEdit && !owner(doc, textEdit.segmentId)) setTextEdit(null);
	}, [doc, textEdit]);

	const place = (box: SegmentBox) => {
		const o = orientedBox(box);
		return {
			left: (o.cx - o.w / 2) * k,
			top: (o.cy - o.h / 2) * k,
			width: o.w * k,
			height: o.h * k,
			transform: o.angle ? `rotate(${o.angle}deg)` : undefined,
		};
	};
	const placeOf = (id: string | null | undefined) => {
		const box = boxes.find((b) => b.segment_id === id);
		return box && place(box);
	};
	const chosen = placeOf(selected) && selected;
	const chosenLocked = chosen ? locked.has(chosen) : false;
	const hovered = hover !== selected && placeOf(hover);
	const edited = textEdit && placeOf(textEdit.segmentId);
	const editedSegment = textEdit ? owner(doc, textEdit.segmentId) : undefined;
	const objectLabel = (id: string): string => {
		const found = owner(doc, id);
		if (!found) return id;
		return assetOf(doc, found.segment)?.name ?? found.segment.kind;
	};
	const grab = (mode: Mode) => (e: ReactPointerEvent<HTMLElement>) => {
		if (e.button !== 0 || !chosen) return;
		e.stopPropagation();
		begin(e, chosen, mode);
	};
	// the list is the one Tab stop and its aria-activedescendant names the picked option, so no option takes Tab
	const objectState = (id: string) => ({
		role: "option" as const,
		"aria-selected": selected === id,
		tabIndex: -1,
	});
	const onObjectListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const current = selected ?? boxes[0]?.segment_id;
		if (!current || boxes.length === 0) return;
		const at = boxes.findIndex((box) => box.segment_id === current);
		const next = boxes[listStep(event.key, at, boxes.length) ?? -1];
		if (!next && event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		selection.select(next?.segment_id ?? current);
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the pointer surface over the canvas; the same edits have labelled controls in the inspector and the layer list
		<div
			className={`canvas-overlay${active ? ` is-${active}` : hover ? " is-over" : ""}`}
			data-testid="canvas-overlay"
			data-selected={chosen ?? ""}
			// test hook: the segments the last drawn frame shows, in draw order (what a click can pick right now)
			data-boxes={boxes.map((b) => b.segment_id).join(" ")}
			style={frame}
			onPointerDown={onPress}
			onPointerMove={onHover}
			onPointerLeave={() => setHover(null)}
			onDoubleClick={onDoubleClick}
		>
			<div
				className="canvas-object-list"
				role="listbox"
				aria-label="미리보기 개체"
				// only an option that is drawn exists to point at: a picked clip outside the shown frame has none
				aria-activedescendant={chosen ? `preview-object-${chosen}` : undefined}
				data-testid="preview-object-list"
				tabIndex={0}
				onFocus={() => {
					if (!selected && boxes[0]) selection.select(boxes[0].segment_id);
				}}
				onKeyDown={onObjectListKeyDown}
			>
				{boxes.map((box) => (
					<button
						type="button"
						key={box.segment_id}
						id={`preview-object-${box.segment_id}`}
						{...objectState(box.segment_id)}
						aria-label={objectLabel(box.segment_id)}
						className="canvas-object-option"
						style={{ ...place(box), pointerEvents: "none" }}
					/>
				))}
			</div>
			{hovered ? <div className="canvas-hover" style={hovered} /> : null}
			<GuideLayer
				drag={guides}
				hits={hits}
				editor={editor}
				selection={selection}
				onEdit={onEditGuide}
			/>
			{chosen ? (
				<div
					className={`canvas-selection${chosenLocked ? " is-locked" : ""}`}
					data-testid="canvas-selection"
					data-segment-id={chosen}
					style={placeOf(chosen)}
				>
					{chosenLocked || textEdit
						? null
						: CORNERS.map((c) => (
								<span
									key={c}
									className={`canvas-handle ${c}`}
									data-testid={`canvas-handle-${c}`}
									title="크기 (비율 유지, Shift: 가로세로 따로)"
									onPointerDown={grab("scale")}
								/>
							))}
					{chosenLocked || textEdit ? null : (
						<span
							className="canvas-rotate"
							data-testid="canvas-rotate"
							title="회전 (Shift: 15도씩)"
							onPointerDown={grab("rotate")}
						/>
					)}
				</div>
			) : null}
			{textEdit && edited && editedSegment ? (
				<textarea
					className="canvas-text-edit"
					data-testid="canvas-text-edit"
					aria-label="글자 내용"
					// biome-ignore lint/a11y/noAutofocus: a double click on the text asked for this editor
					autoFocus
					rows={Math.max(1, textEdit.draft.split("\n").length)}
					spellCheck={false}
					style={{
						left: edited.left + edited.width / 2,
						top: edited.top + edited.height / 2,
						fontSize: Math.min(
							48,
							Math.max(
								13,
								fontSizeOf(doc, editedSegment.segment) *
									k *
									Math.abs(
										transformAt(
											doc,
											editedSegment.segment,
											playback.state.time_us,
										).scale_y,
									),
							),
						),
					}}
					value={textEdit.draft}
					onFocus={(e) => e.currentTarget.select()}
					onChange={(e) =>
						setTextEdit({ ...textEdit, draft: e.currentTarget.value })
					}
					onPointerDown={(e) => e.stopPropagation()}
					onDoubleClick={(e) => e.stopPropagation()}
					onBlur={() => finishTextEdit(true)}
					onKeyDown={(e) => {
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							finishTextEdit(false);
						} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							finishTextEdit(true);
						}
					}}
				/>
			) : null}
			<LiveAnnouncer
				className="canvas-announcer"
				data-testid="preview-announcement"
				message={keyboardMessage}
			/>
		</div>
	);
}
