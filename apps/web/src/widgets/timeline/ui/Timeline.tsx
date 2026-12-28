// The timeline: tracks top to bottom (visual by layer, highest first; then audio), their segments at scale, a
// ruler that seeks on click and drag, and the playhead. Clicking a segment selects it; clicking an empty part of
// a lane seeks. Dragging a segment moves it in time and onto another track of the same type; dragging one of its
// edges trims it. A drag is one daemon gesture (begin, updates, commit), so it is one undo step; Escape cancels
// it. Clicking an empty part of a lane also clears the selection. Track heads show and lock a track and swap
// visual layers. Zoom changes px per second (the buttons, the slider, or Cmd/Ctrl + wheel and a trackpad pinch,
// which keep the time under the pointer in place); the lanes scroll sideways. A file dragged from the desktop
// and dropped on the lanes goes in at the time under the pointer. The look follows #878 (#775 timeline colours): the toolbar with split, delete and
// track buttons, the zoom and 전체 맞춤, track heads, media clip colours, the coral playhead, and the context line.
// Video and image clips show frame previews (item a of #878): frames of their file along the clip. Sound clips
// (and videos with sound, as a strip) show their waveform (#1005), drawn for the part on screen. The playhead
// line can be grabbed anywhere down the lanes and dragged to scrub (#1005); a trim edge under it still trims.
// The main track (#1094, docs/editor-structure.md 6, 7, 9): fixed labels (메인, 겹침 N, 오디오 N, a frame's or a
// person's names; never the selection, no layer numbers), the main row with its icon and a drop hint while
// empty (or a stand-in row while no track can become the main track, so the first insert makes it), a drop strip above the tracks for a new overlay track
// (files, bin cards, a dragged clip), a drop mark that snaps to the main track edge the magnet will use, and the 자석
// button. CapCut식 rows (#947 R7, docs/editor-structure.md 9): heights by kind from one table (`lib/track-height.ts`:
// main tall, audio medium, every other picture track thin) at the person's step (낮게, 기본, 높게); the rows sit at
// the bottom with the empty room above them, which scrolls vertically when they do not fit; no folded groups. Track
// heads are icons first (lock, hide or mute, and a ... menu with layer order and the track settings); the names can
// be turned off.

import { isCapCutPhoto } from "@fishcut/core/capcut/photo-source";
import { mainPlan, nearestBoundary } from "@fishcut/core/commands";
import {
	type Asset,
	findSegment,
	magnetWorks,
	type Note,
	type Segment,
	type Track,
	timelineNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameStartUs, sounds, sourceTimeExact } from "@fishcut/core/planner";
import {
	frameTrackIds,
	SUBTITLE_TRACK_NAME,
	TEXT_TRACK_NAME,
} from "@fishcut/core/templates";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	documentDuration,
	findAsset,
	segmentLabel,
	timelineTracks,
	trackLabel,
} from "@/entities/project";
import {
	addTrack,
	type Clipboard,
	type DeleteSide,
	type DocumentEditor,
	type DraftRefusal,
	deleteSideCommand,
	dimmedProps,
	type Gesture,
	MEDIA_DRAG_TYPE,
	moveCommand,
	newTrackId,
	reorderLayers,
	setTrackFlag,
	snapToFrame,
	splitTargets,
	swallowClick,
	TEXT_DRAG_TYPE,
	toggleMagnet,
	trimCommand,
	useDraftChecks,
} from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { type CommandJson, daemon } from "@/shared/api";
import {
	canShowAsset,
	durationTimecode,
	formatSeconds,
	formatTime,
	holdCursor,
	isMac,
	isWorkEscape,
	thumbnail,
	timecodeOf,
	useStore,
	useStoreValue,
} from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	ActionPanel,
	ArrowDownIcon,
	ArrowUpIcon,
	AudioIcon,
	ContextMenu,
	EyeIcon,
	EyeOffIcon,
	Grid,
	LayersIcon,
	LiveAnnouncer,
	LockIcon,
	MagnetIcon,
	MainTrackIcon,
	type MenuEntry,
	MoreIcon,
	Popover,
	Radio,
	RadioGroup,
	rangeFill,
	ScissorsIcon,
	SelectModeIcon,
	SnapIcon,
	SplitModeIcon,
	Switch,
	TextIcon,
	Toolbar,
	TrackRowsIcon,
	TrashIcon,
	TrimLeftIcon,
	TrimRightIcon,
	VolumeIcon,
	VolumeOffIcon,
	ZoomInIcon,
	ZoomOutIcon,
} from "@/shared/ui";
import { framePreviewVisible } from "../lib/frame-preview.ts";
import {
	emptyMenu,
	type MenuState,
	type MenuTarget,
	menuIds,
	segmentMenu,
} from "../lib/menu.ts";
import {
	clampZoom,
	fitZoom,
	headWidth,
	playheadScroll,
	rulerEndUs,
	TAIL_ROOM,
	tickLabel,
	tickStepUs,
	timeToX,
	xToTime,
	ZOOM_DEFAULT,
	ZOOM_STEP,
} from "../lib/scale.ts";
import { createLatestScrubQueue } from "../lib/scrub-queue.ts";
import { placedByCore, snapDrag, snapTargets } from "../lib/snap.ts";
import { edgeStartsTrim } from "../lib/touch-trim.ts";
import {
	NEW_OVERLAY_ROW,
	nearestStep,
	rowHeight,
	TRACK_HEIGHT_STEPS,
	type TrackClass,
	trackClass,
} from "../lib/track-height.ts";
import { trimGapWarning } from "../lib/trim-gap.ts";
import { keepsFrames, WAVE_SIZES, type WaveSize } from "../lib/wave-size.ts";
import { segmentItemEdit } from "../model/menu-actions.ts";
import {
	type SplitTarget,
	setTimelineMode,
	timelineMode,
} from "../model/mode.ts";
import { type TimelineRange, timelineRange } from "../model/range.ts";
import { setValueGraph, valueGraph } from "../model/value-graph.ts";
import {
	setTrackHeight,
	setTrackNames,
	setWaveSize,
	timelineView,
	toggleSnap,
} from "../model/view.ts";
import { KeyframeMarks } from "./KeyframeMarks.tsx";
import { SoundEnvelope } from "./SoundEnvelope.tsx";
import { GRAPH_HEIGHT, ValueGraph } from "./ValueGraph.tsx";
import { type LaneView, Waveform } from "./Waveform.tsx";

export interface TimelineProps {
	pairedWorkspace?: boolean;
	projectId: string;
	doc: VideoDocument;
	playback: Playback;
	selection: Selection;
	editor: DocumentEditor;
	/** 현재 위치 분할 and S, ⌘B (no target: the selected segment, or all, at the playhead); 분할 모드's press is a target. */
	onSplit(target?: SplitTarget): void;
	onDelete(): void;
	/** 왼쪽 지우기 (Q) / 오른쪽 지우기 (W) of the selected segment at the playhead. */
	onDeleteSide(side: DeleteSide): void;
	/** Files dropped from the desktop, to go in at `atUs` (one after another); `newOverlay` on the strip above the tracks. */
	onDropFiles(
		files: File[],
		atUs: number,
		where?: { newOverlay?: boolean },
	): void;
	/**
	 * Media bin cards dropped on the timeline, in the order they go in: onto a track (`trackId`), on the main track's
	 * stand-in (neither: core's main track), or on the strip above or the room under the tracks (`newOverlay`).
	 */
	onDropAssets(
		assetIds: string[],
		atUs: number,
		where: { trackId?: string; newOverlay?: boolean },
	): void;
	/** The 글자 panel's card dropped on the timeline: one text (or subtitle) segment at `atUs` (TEXT_DRAG_TYPE). */
	onDropText(subtitle: boolean, atUs: number): void;
	/** 복사 and 특성 복사 hold here; the menu reads whether 붙여넣기 can run (#1168). */
	clipboard: Clipboard;
	/** A picked 타임라인 메뉴 item (#1168, model/menu-actions.ts runs it). */
	onMenuAction(id: string, target: MenuTarget): void;
}

/**
 * What the rows show, top to bottom: tracks, the strip where a drop makes a new overlay track (`below`: the track
 * right under it, which the new one goes above), and the main track's stand-in while a document without a frame has
 * none.
 */
type Row =
	| { readonly kind: "track"; readonly track: Track }
	| { readonly kind: "new-overlay"; readonly below?: string }
	| { readonly kind: "main-stand-in" };

/**
 * Where a drop lands: the element under the pointer says (a row's `data-drop`, else a track row, else the room). The
 * room under the tracks makes a new overlay track, except while the main track's stand-in shows: then the first
 * drop anywhere makes the main track.
 */
function dropTarget(
	el: Element | null,
	standIn = false,
): {
	trackId?: string;
	newOverlay?: boolean;
	main?: boolean;
} {
	const zone = el?.closest<HTMLElement>("[data-drop]");
	if (zone?.dataset.drop === "new-overlay") return { newOverlay: true };
	if (zone?.dataset.drop === "main") return { main: true };
	const row = el?.closest<HTMLElement>("[data-track-id]");
	if (row?.dataset.trackId) return { trackId: row.dataset.trackId };
	return standIn ? {} : { newOverlay: true };
}

/**
 * A text track (CapCut식 TT head): a picture track named 글자 or 자막, or one that holds only text segments. Such a
 * track has no sound button (it has no sound).
 */
function textTrack(doc: VideoDocument, track: Track): boolean {
	if (track.type !== "visual" || track.main !== undefined) return false;
	if (track.name === TEXT_TRACK_NAME || track.name === SUBTITLE_TRACK_NAME)
		return true;
	return (
		track.segments.length > 0 &&
		track.segments.every((s) => findAsset(doc, s.asset_id)?.kind === "text")
	);
}

type DragMode = "move" | "start" | "end";

/** Pixels the pointer must travel before a press on a segment becomes a drag (below it is a click). */
const DRAG_SLOP_PX = 3;

/** The kinds, for asking core where the first main track insert would go. */
const kinds = createDefaultKinds();

/** History labels of the track head's buttons: [turning the flag on, turning it off]. */
const FLAG_LABELS = {
	hidden: ["트랙 숨기기", "트랙 보이기"],
	locked: ["트랙 잠그기", "트랙 잠금 풀기"],
	muted: ["트랙 소리 끄기", "트랙 소리 켜기"],
} as const;

/**
 * The track settings (CapCut식, #947 R7): the track height step, the track names and, for a visual track (and the
 * toolbar), 오디오 파형 크기 (#1177): how much of a video clip with sound its waveform takes. View preferences on
 * this device; the same panel opens from the toolbar and from every track's ... menu.
 */
function TrackSettings({ wave = true }: { wave?: boolean }) {
	const { trackHeight, trackNames, waveSize } = useStore(timelineView);
	const id = useId();
	return (
		<div className="tl-settings" data-testid="track-settings-panel">
			<fieldset className="app-settings-section">
				<legend id={`${id}-height`}>트랙 높이</legend>
				<RadioGroup
					aria-labelledby={`${id}-height`}
					value={trackHeight}
					onValueChange={setTrackHeight}
				>
					{TRACK_HEIGHT_STEPS.map((step) => (
						<label key={step.id} className="app-setting-row">
							<Radio value={step.id} data-testid={`track-height-${step.id}`} />
							{step.label}
						</label>
					))}
				</RadioGroup>
			</fieldset>
			{wave ? (
				<fieldset className="app-settings-section">
					<legend id={`${id}-wave`}>오디오 파형 크기</legend>
					<RadioGroup
						aria-labelledby={`${id}-wave`}
						value={waveSize}
						onValueChange={setWaveSize}
					>
						{WAVE_SIZES.map((size) => (
							<label key={size.id} className="app-setting-row">
								<Radio value={size.id} data-testid={`wave-size-${size.id}`} />
								{size.label}
							</label>
						))}
					</RadioGroup>
				</fieldset>
			) : null}
			<fieldset className="app-settings-section">
				<legend>트랙 머리</legend>
				<div className="app-setting-row">
					<Switch
						data-testid="track-names"
						aria-label="트랙 이름 보이기"
						checked={trackNames}
						onCheckedChange={setTrackNames}
					/>
					<span>트랙 이름 보이기</span>
				</div>
			</fieldset>
		</div>
	);
}

/** Zoom change per pixel of Cmd/Ctrl + wheel (exponential, so pinching in and out again comes back). */
const WHEEL_ZOOM_PER_PX = 0.01;

/** Width of one frame preview picture on a clip. */
const TILE_PX = 44;
/** At most this many pictures per clip; a long clip spreads them out. */
const MAX_TILES = 32;

/**
 * Frame previews (.timeline-frame-previews): pictures of the clip's file along the clip, each the frame of the
 * source at that point of the clip (an image is the same picture throughout). Drawn under the clip's name; a
 * file the browser cannot open leaves the clip's colour.
 */
function FramePreviews({
	projectId,
	asset,
	segment,
	left,
	width,
	view,
}: {
	projectId: string;
	asset: Asset;
	segment: Segment;
	left: number;
	width: number;
	view: LaneView;
}) {
	const visible = framePreviewVisible(left, width, view.from, view.to);
	const kind = asset.kind === "image" ? "image" : "video";
	const url = daemon.mediaUrl(projectId, asset.id);
	const preserveBt709PngCodes = isCapCutPhoto(asset);
	const count = Math.min(MAX_TILES, Math.max(1, Math.ceil(width / TILE_PX)));
	const times = useMemo(
		() =>
			visible
				? Array.from(
						{ length: count },
						(_, i) =>
							sourceTimeExact(
								segment,
								((i + 0.5) / count) * segment.duration_us,
							) / 1e6,
					)
				: [],
		[visible, count, segment],
	);
	const [pictures, setPictures] = useState<(string | null)[]>([]);
	useEffect(() => {
		if (!visible) return;
		return whileLive(
			Promise.all(
				times.map((t) => thumbnail(url, kind, t, preserveBt709PngCodes)),
			),
			setPictures,
		);
	}, [visible, url, kind, times, preserveBt709PngCodes]);
	if (!visible) return null;
	if (!pictures.some(Boolean)) return null;
	return (
		<span
			className="timeline-frame-previews"
			data-testid="frame-previews"
			aria-hidden="true"
		>
			{pictures.map((src, i) =>
				src ? (
					<img
						// biome-ignore lint/suspicious/noArrayIndexKey: one picture per fixed slot of the clip
						key={i}
						src={src}
						alt=""
						draggable={false}
						style={{ width: `${100 / count}%` }}
					/>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: one picture per fixed slot of the clip
					<span key={i} style={{ width: `${100 / count}%` }} />
				),
			)}
		</span>
	);
}

function Ruler({
	durationUs,
	pxPerSecond,
	laneViewPx,
	notes,
	range,
	onSeek,
}: {
	durationUs: number;
	pxPerSecond: number;
	/** The width of the lanes on screen (px): the ruler's ticks run to its edge when the segments end before it (#1747). */
	laneViewPx: number;
	/** 범위 (#1168): the band from its start to its end. */
	range: TimelineRange | null;
	/** The timeline's notes (#680; not the ones on a reference, #904), marked at their time: open ones in the accent colour, resolved ones dim. */
	notes: readonly Note[];
	onSeek: (us: number) => void;
}) {
	const step = tickStepUs(pxPerSecond);
	const ticks: number[] = [];
	for (
		let t = 0;
		t <= rulerEndUs(durationUs, pxPerSecond, laneViewPx);
		t += step
	)
		ticks.push(t);
	const at = (e: ReactPointerEvent<HTMLDivElement>) => {
		const box = e.currentTarget.getBoundingClientRect();
		onSeek(xToTime(e.clientX - box.left, pxPerSecond));
	};
	return (
		<div
			className="tl-ruler"
			data-testid="timeline-ruler"
			onPointerDown={(e) => {
				e.currentTarget.setPointerCapture(e.pointerId);
				// a press here is a scrub from the first moment: the page shows the drag cursor until the button is up.
				// Only the left button: a right or ctrl click opens a menu and its button-up may not reach the page
				if (e.button === 0) holdCursor("ew-resize");
				at(e);
			}}
			onPointerMove={(e) => {
				if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e);
			}}
		>
			{range ? (
				<span
					className="tl-range"
					data-testid="timeline-range"
					data-in-us={range.in_us}
					data-out-us={range.out_us}
					aria-label={`범위 ${formatTime(range.in_us)}-${formatTime(range.out_us)}`}
					role="img"
					style={{
						left: timeToX(range.in_us, pxPerSecond),
						width: Math.max(
							2,
							timeToX(range.out_us - range.in_us, pxPerSecond),
						),
					}}
				/>
			) : null}
			{ticks.map((t) => (
				<span
					key={t}
					className="tl-tick"
					style={{ left: timeToX(t, pxPerSecond) }}
				>
					{tickLabel(t, step)}
				</span>
			))}
			{notes.map((n) => (
				<span
					key={n.id}
					className={`tl-note is-${n.status}`}
					style={{ left: timeToX(n.at_us, pxPerSecond) }}
					role="img"
					aria-label={`노트 ${formatTime(n.at_us)} ${n.status === "open" ? "열림" : "해결"}: ${n.text}`}
					title={`${formatTime(n.at_us)} ${n.text}`}
					data-testid={`timeline-note-${n.id}`}
					data-status={n.status}
				/>
			))}
		</div>
	);
}

/** One lane: the segments of one track. An empty main track shows where to drop (`hint`). */
function Lane({
	pairedWorkspace = false,
	projectId,
	doc,
	editor,
	track,
	hint,
	pxPerSecond,
	view,
	selected,
	playheadUs,
	graphFor,
	onGraph,
	onSelect,
	onSeek,
	onPlayhead,
	onDragStart,
	onMenu,
	onKeyboardEdit,
	waveSize = 30,
}: {
	pairedWorkspace?: boolean;
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	track: Track;
	hint?: string;
	pxPerSecond: number;
	view: LaneView;
	selected: string | null;
	playheadUs: number;
	/** The clip whose value graph is open (shown while it is the selected one). */
	graphFor: string | null;
	onGraph: (segmentId: string | null) => void;
	onSelect: (id: string) => void;
	onSeek: (us: number) => void;
	/** Moves the playhead and keeps the selection (keyframe diamonds, the value graph). */
	onPlayhead: (us: number) => void;
	onDragStart: (
		e: ReactPointerEvent<HTMLElement>,
		segment: Segment,
		track: Track,
		mode: DragMode,
	) => void;
	/** 타임라인 메뉴 (#1168): a segment's (`segment`) or this row's empty area at a viewport point and a lane time. */
	onMenu: (
		x: number,
		y: number,
		atUs: number,
		track: Track,
		segment?: Segment,
	) => void;
	onKeyboardEdit(
		segment: Segment,
		track: Track,
		event: React.KeyboardEvent<HTMLElement>,
	): void;
	/** 오디오 파형 크기 (#1177): the share of a video clip with sound its waveform takes; 100 drops the frames. */
	waveSize?: WaveSize;
}) {
	const selectedSegment = track.segments.find((s) => s.id === selected);
	const graphed =
		graphFor !== null && graphFor === selected ? selectedSegment : undefined;
	/** A press on a segment (`move`) or one of its edges: starts a drag, unless the track is locked. */
	const grab =
		(segment: Segment, mode: DragMode) =>
		(e: ReactPointerEvent<HTMLElement>) => {
			e.stopPropagation();
			if (e.button === 0 && !track.locked) onDragStart(e, segment, track, mode);
		};
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the empty area's 타임라인 메뉴 by pointer (CapCut식); its paste is Cmd+V and a focused segment opens its menu with Shift+F10
		<div
			className={`tl-lane tl-lane-${track.type}${track.hidden ? " is-hidden" : ""}${graphed ? " has-graph" : ""}`}
			data-track-id={track.id}
			data-track-type={track.type}
			onPointerDown={(e) => {
				// the right button opens the 타임라인 메뉴 where it was pressed; only the left one seeks
				if (e.target !== e.currentTarget || e.button !== 0) return;
				const box = e.currentTarget.getBoundingClientRect();
				onSeek(xToTime(e.clientX - box.left, pxPerSecond));
			}}
			onContextMenu={(e) => {
				if (e.target !== e.currentTarget) return;
				e.preventDefault();
				e.stopPropagation();
				const box = e.currentTarget.getBoundingClientRect();
				onMenu(
					e.clientX,
					e.clientY,
					xToTime(e.clientX - box.left, pxPerSecond),
					track,
				);
			}}
		>
			{hint ? (
				<span className="tl-lane-hint" data-testid="main-drop-hint">
					{hint}
				</span>
			) : null}
			{graphed ? (
				<ValueGraph
					doc={doc}
					segment={graphed}
					pxPerSecond={pxPerSecond}
					left={timeToX(graphed.at_us, pxPerSecond)}
					width={Math.max(2, timeToX(graphed.duration_us, pxPerSecond))}
					playheadUs={playheadUs}
					locked={track.locked === true}
					editor={editor}
					onSeek={onPlayhead}
				/>
			) : null}
			{track.segments.map((s) => {
				const m = findAsset(doc, s.asset_id);
				const width = Math.max(2, timeToX(s.duration_us, pxPerSecond));
				const pictured = m?.kind === "video" || m?.kind === "image";
				const left = timeToX(s.at_us, pxPerSecond);
				const audible = !!m && sounds(m);
				// 오디오 파형 크기 100%: a video shows only its sound (a picture keeps its picture)
				const frames =
					pictured &&
					!(m?.kind === "video" && audible && !keepsFrames(waveSize));
				const cellState = {
					"aria-selected": selected === s.id,
					tabIndex:
						selected === s.id ||
						(selected === null && track.segments[0]?.id === s.id)
							? 0
							: -1,
				};
				return (
					// biome-ignore lint/a11y/useSemanticElements: clips are positioned cells in a CSS timeline grid, not table cells.
					<button
						type="button"
						role="gridcell"
						{...cellState}
						key={s.id}
						className={`tl-seg kind-${m?.kind ?? s.kind}${selected === s.id ? " is-selected" : ""}${track.locked ? " is-locked" : ""}${s.disabled ? " is-disabled" : ""}`}
						data-disabled={s.disabled ? "true" : undefined}
						data-segment-id={s.id}
						data-start-us={s.at_us}
						data-duration-us={s.duration_us}
						style={{ left, width }}
						title={`${segmentLabel(doc, s)} (${formatSeconds(s.at_us)}, ${formatSeconds(s.duration_us)})`}
						aria-label={`${segmentLabel(doc, s)} ${formatSeconds(s.at_us)} 시작, ${formatSeconds(s.duration_us)} 길이`}
						onPointerDown={grab(s, "move")}
						onClick={() => onSelect(s.id)}
						onContextMenu={(e) => {
							e.preventDefault();
							e.stopPropagation();
							onSelect(s.id);
							const lane =
								e.currentTarget.parentElement?.getBoundingClientRect();
							onMenu(
								e.clientX,
								e.clientY,
								xToTime(e.clientX - (lane?.left ?? 0), pxPerSecond),
								track,
								s,
							);
						}}
						onKeyDown={(e) => {
							onKeyboardEdit(s, track, e);
							if (e.defaultPrevented) return;
							// the menu key, or Shift+F10 where there is none (a Mac keyboard)
							if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)))
								return;
							e.preventDefault();
							e.stopPropagation();
							onSelect(s.id);
							const r = e.currentTarget.getBoundingClientRect();
							onMenu(r.left + 12, r.bottom - 4, -1, track, s);
						}}
					>
						{!pairedWorkspace && (
							<span
								className="tl-trim tl-trim-start"
								data-testid={`trim-start-${s.id}`}
								onPointerDown={grab(s, "start")}
							/>
						)}
						{frames && m ? (
							<FramePreviews
								projectId={projectId}
								asset={m}
								segment={s}
								left={left}
								width={width}
								view={view}
							/>
						) : null}
						{!pairedWorkspace && m && audible ? (
							// the sound: the whole clip for a sound file or at 오디오 파형 크기 100%, else a band under a video's
							// frame previews (CapCut식); its envelope (fades, volume line) sits in the same box
							<span
								className={`tl-sound${frames ? " is-band" : ""}`}
								data-testid={`sound-${s.id}`}
								style={
									frames && m.kind === "video"
										? { height: `${waveSize}%` }
										: undefined
								}
							>
								<Waveform
									projectId={projectId}
									asset={m}
									segment={s}
									pxPerSecond={pxPerSecond}
									left={left}
									width={width}
									view={view}
									strip={frames}
								/>
								<SoundEnvelope
									doc={doc}
									segment={s}
									width={width}
									pxPerSecond={pxPerSecond}
									selected={selected === s.id}
									locked={track.locked === true}
									editor={editor}
								/>
							</span>
						) : null}
						{/* CapCut식: the length as 시간 표시 right after the name, where the clip is wide enough */}
						<span className="tl-seg-label">
							<span className="tl-seg-name">{segmentLabel(doc, s)}</span>
							{width > 150 ? (
								<small
									className="tl-seg-length"
									data-testid={`segment-length-${s.id}`}
								>
									{durationTimecode(s.duration_us, doc.canvas.fps)}
								</small>
							) : null}
						</span>
						{!pairedWorkspace && (
							<span
								className="tl-trim tl-trim-end"
								data-testid={`trim-end-${s.id}`}
								onPointerDown={grab(s, "end")}
							/>
						)}
					</button>
				);
			})}
			{!pairedWorkspace && selectedSegment ? (
				// beside the clip, not in it: the selected clip is its own layer (z 3), and a diamond under the
				// playhead's grab strip (z 8) must still take a press. A cell of the track's row, like the clips (#1700)
				// biome-ignore lint/a11y/useSemanticElements: positioned over the lane by time, not a table cell
				<span
					className="tl-kf-lane"
					role="gridcell"
					tabIndex={-1}
					aria-label="키프레임"
					style={{
						left: timeToX(selectedSegment.at_us, pxPerSecond),
						width: Math.max(
							2,
							timeToX(selectedSegment.duration_us, pxPerSecond),
						),
					}}
				>
					<KeyframeMarks
						doc={doc}
						segment={selectedSegment}
						pxPerSecond={pxPerSecond}
						locked={track.locked === true}
						editor={editor}
						onSeek={onPlayhead}
						playheadUs={playheadUs}
						graphOpen={graphFor === selectedSegment.id}
						onGraph={(open) => onGraph(open ? selectedSegment.id : null)}
					/>
				</span>
			) : null}
		</div>
	);
}

/** Pointer movement updates the hover line without reconciling every timeline clip. */
function HoverLine({
	playback,
	head,
	pxPerSecond,
	viewFrom,
}: {
	playback: Playback;
	head: number;
	pxPerSecond: number;
	viewFrom: number;
}) {
	const time = useStoreValue(playback.store, (state) => state.scrub_us);
	if (time === null) return null;
	const x = timeToX(time, pxPerSecond);
	if (x < viewFrom) return null;
	return (
		<div
			className="tl-hover"
			data-testid="hover-line"
			data-time-us={time}
			style={{ transform: `translateX(${head + x}px)` }}
		/>
	);
}

export function Timeline({
	pairedWorkspace = false,
	projectId,
	doc,
	playback,
	selection,
	editor,
	onSplit,
	onDelete,
	onDeleteSide,
	onDropFiles,
	onDropAssets,
	onDropText,
	clipboard,
	onMenuAction,
}: TimelineProps) {
	const [pxPerSecond, setPxPerSecond] = useState(ZOOM_DEFAULT);
	const autoFit = useRef(true);
	const [dropAt, setDropAt] = useState<number | null>(null);
	/** An export cover can also scrub the preview. Only a pointer over the lanes shows the timeline's line. */
	const [hovering, setHovering] = useState(false);
	// Pointer events can arrive faster than a video frame can be decoded. Keep only the latest hover time and
	// publish it once per animation frame, so scrubbing does not queue obsolete seeks.
	const scrubQueue = useRef(
		createLatestScrubQueue((time) => playback.scrub(time)),
	).current;
	useEffect(() => () => scrubQueue.cancel(), [scrubQueue]);
	/** While a segment is dragged: the time the pointer puts its edge at (CapCut식 guide line). */
	const [guideAt, setGuideAt] = useState<number | null>(null);
	const draggingRef = useRef(false);
	/** A clip is being dragged (the strip for a new overlay track shows, as it does for a file or a card). */
	const [clipDrag, setClipDrag] = useState(false);
	/** The lanes' visible range, for drawing waveforms only where they show. */
	const [view, setView] = useState<LaneView>({ from: 0, to: 1600 });
	const time_us = useStoreValue(playback.store, (state) => state.time_us);
	const playing = useStoreValue(playback.store, (state) => state.playing);
	const selected = useStore(selection.store);
	/** 분할 모드 or 선택 모드 (#1720): what a press on a segment does. */
	const mode = useStore(timelineMode);
	// the mode is this window's view state: when the timeline goes away it is 선택 모드 again
	useEffect(() => () => setTimelineMode("select"), []);
	/** The clip whose value graph is open (CapCut식 값 그래프, Alt+K); its row grows while it is selected. */
	const graphFor = useStore(valueGraph);
	const scrollRef = useRef<HTMLDivElement>(null);
	const tracks = useMemo(() => timelineTracks(doc), [doc]);
	const { trackHeight, trackNames, waveSize, snap } = useStore(timelineView);
	const main = doc.tracks.find((t) => t.main !== undefined);
	/** What the 자석 button and the P key do (null: no main track, or it is locked). */
	const magnet = toggleMagnet(doc);
	const framed = useMemo(() => frameTrackIds(doc), [doc]);
	const rows = useMemo((): Row[] => {
		const own = (t: Track) =>
			t.type === "visual" && framed.has(t.id) && t.main === undefined;
		const out: Row[] = tracks.map((track) => ({ kind: "track", track }));
		if (pairedWorkspace) return out;
		// the main track's stand-in, under the visual tracks, until the first insert makes the main track
		if (mainPlan(doc, kinds).at === "new") {
			const firstAudio = out.findIndex(
				(r) => r.kind === "track" && r.track.type === "audio",
			);
			out.splice(firstAudio < 0 ? out.length : firstAudio, 0, {
				kind: "main-stand-in",
			});
		}
		// the strip for a new overlay track: right above the top overlay track or the main track (under a frame's
		// upper tracks), else above the first audio row; none over the stand-in (the first drop makes the main track)
		if (
			out.some((r) => r.kind === "main-stand-in") &&
			!doc.tracks.some((t) => t.type === "visual")
		)
			return out;
		const top = out.findIndex(
			(r) => r.kind === "track" && r.track.type === "visual" && !own(r.track),
		);
		const at =
			top >= 0
				? top
				: out.findIndex((r) => r.kind === "track" && r.track.type === "audio");
		const below = out[top];
		out.splice(at < 0 ? out.length : at, 0, {
			kind: "new-overlay",
			...(below?.kind === "track" ? { below: below.track.id } : {}),
		});
		return out;
	}, [doc, tracks, pairedWorkspace, framed]);
	const standIn = rows.some((r) => r.kind === "main-stand-in");
	/** The strip for a new overlay track, if any: the room above the rows means the same. */
	const strip = rows.find(
		(r): r is Extract<Row, { kind: "new-overlay" }> => r.kind === "new-overlay",
	);
	/** Where a drop at `us` will go on the main track: the edge the magnet uses, 0 on the stand-in. */
	const snapToMain = (us: number, el: Element | null): number => {
		const where = dropTarget(el);
		if (where.main) return 0;
		if (main && where.trackId === main.id && magnetWorks(main))
			return nearestBoundary(main, us);
		return us;
	};
	const durationUs = documentDuration(doc);
	const hasDuration = durationUs > 0;
	/** The head column: narrower with the names off (CapCut식); the lanes start right after it. */
	const head = headWidth(trackNames);
	const headRef = useRef(head);
	headRef.current = head;
	const contentWidth = head + timeToX(durationUs, pxPerSecond) + TAIL_ROOM;
	const playheadX = head + timeToX(time_us, pxPerSecond);
	/**
	 * A time left of the lanes' visible start sits under the sticky head column once the lanes scroll sideways: its
	 * lines are not drawn there and the playhead's grip does not take presses meant for the head buttons (#1700).
	 */
	const behindHead = (us: number) => timeToX(us, pxPerSecond) < view.from;
	const seek = (us: number) => playback.seek(us);
	const [keyboardMessage, setKeyboardMessage] = useState<string | null>(null);
	const keyboardEdit = (
		segment: Segment,
		track: Track,
		event: React.KeyboardEvent<HTMLElement>,
	) => {
		if (pairedWorkspace) return;
		if (
			!(event.key === "ArrowLeft" || event.key === "ArrowRight") ||
			(!event.shiftKey && !event.altKey) ||
			track.locked
		)
			return;
		event.preventDefault();
		event.stopPropagation();
		const frame = frameStartUs(1, doc.canvas.fps);
		const direction = event.key === "ArrowLeft" ? -1 : 1;
		if (event.altKey) {
			const edge = event.key === "ArrowLeft" ? "start" : "end";
			const from =
				edge === "start" ? segment.at_us : segment.at_us + segment.duration_us;
			const command = trimCommand(doc, segment, edge, from + direction * frame);
			editor.runEdit(
				`segment:${segment.id}:trim:${edge}`,
				command,
				`키보드로 ${edge === "start" ? "시작" : "끝"} 다듬기`,
			);
			setKeyboardMessage(
				`${segmentLabel(doc, segment)} ${edge === "start" ? "시작" : "끝"}을 한 프레임 다듬었습니다`,
			);
		} else {
			const command = moveCommand(
				doc,
				segment,
				segment.at_us + direction * frame,
			);
			editor.runEdit(
				`segment:${segment.id}:move`,
				command,
				"키보드로 조각 옮기기",
			);
			setKeyboardMessage(
				`${segmentLabel(doc, segment)}을 한 프레임 ${direction < 0 ? "뒤로" : "앞으로"} 옮겼습니다`,
			);
		}
		selection.select(segment.id);
	};
	const onPlayheadKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const frame = frameStartUs(1, doc.canvas.fps);
		let next = time_us;
		if (event.key === "ArrowLeft" || event.key === "ArrowRight")
			next +=
				(event.key === "ArrowLeft" ? -1 : 1) *
				(event.shiftKey ? 1_000_000 : frame);
		else if (event.key === "PageUp" || event.key === "PageDown")
			next += (event.key === "PageUp" ? -1 : 1) * 1_000_000;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = durationUs;
		else return;
		event.preventDefault();
		event.stopPropagation();
		const clamped = Math.max(0, Math.min(durationUs, next));
		seek(clamped);
		setKeyboardMessage(
			`재생 헤드를 ${timecodeOf(clamped, doc.canvas.fps)}로 옮겼습니다`,
		);
	};
	const docRef = useRef(doc);
	docRef.current = doc;
	const zoomRef = useRef(pxPerSecond);
	zoomRef.current = pxPerSecond;
	/** The open 타임라인 메뉴: where it shows and what it was opened on. */
	const [menu, setMenu] = useState<{
		x: number;
		y: number;
		target: MenuTarget;
	} | null>(null);
	const copied = useStore(clipboard.store);
	const range = useStore(timelineRange);
	/** A lane time of -1 is the keyboard's: the menu then works at the playhead. */
	const openMenu = (
		x: number,
		y: number,
		atUs: number,
		track: Track | undefined,
		segment?: Segment,
	) => {
		if (pairedWorkspace) return;
		const at = atUs < 0 ? playback.state.time_us : Math.max(0, atUs);
		setMenu({
			x,
			y,
			target: segment
				? {
						kind: "segment",
						segmentId: segment.id,
						trackId: (track as Track).id,
						at_us: at,
					}
				: { kind: "empty", ...(track ? { trackId: track.id } : {}), at_us: at },
		});
	};
	const closeMenu = useCallback(() => setMenu(null), []);
	const menuEntries = (() => {
		if (!menu) return [];
		const state: MenuState = {
			doc,
			playheadUs: time_us,
			hasCopy: copied.segment !== null,
			hasAttributes: copied.attributes !== null,
			range,
			canShowAsset: canShowAsset(),
			graphFor,
			mac: isMac(),
			selected,
		};
		const t = menu.target;
		const track =
			t.trackId !== undefined
				? doc.tracks.find((x) => x.id === t.trackId)
				: undefined;
		if (t.kind === "segment") {
			const s = track?.segments.find((x) => x.id === t.segmentId);
			return s && track ? segmentMenu(state, s, track) : [];
		}
		return emptyMenu(state, track, t.at_us);
	})();
	// a CapCut draft project: the plain edits of the open segment menu, asked when it opens (#1534)
	const menuSegment =
		menu?.target.kind === "segment"
			? findSegment(doc, menu.target.segmentId)?.segment
			: undefined;
	const menuCases: { [id: string]: CommandJson | CommandJson[] } = {};
	if (menuSegment)
		for (const id of menuIds(menuEntries)) {
			const edit = segmentItemEdit(id, menuSegment, copied.attributes);
			if (edit) menuCases[id] = edit.commands;
		}
	const menuChecks = useDraftChecks(menuCases);
	const shownEntries = withRefusals(menuEntries, (id) =>
		menuChecks.refusal(id),
	);

	/** Lane time under a viewport x: the ruler starts where the lanes do, wherever the timeline is scrolled. */
	const timeAtClientX = (clientX: number): number => {
		const ruler = scrollRef.current?.querySelector(".tl-ruler");
		if (!ruler) return 0;
		return xToTime(
			clientX - ruler.getBoundingClientRect().left,
			zoomRef.current,
		);
	};

	// Track the visible part of the lanes (scroll and resize), once per frame at most; again when the head column
	// changes width.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a first clip triggers a new measurement; later edits keep the zoom steady
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		let frame = 0;
		let previousWidth = 0;
		const measure = () => {
			frame = 0;
			const width = el.clientWidth - head;
			if (autoFit.current && width > 32 && width !== previousWidth) {
				setPxPerSecond(fitZoom(documentDuration(docRef.current), width - 32));
				el.scrollLeft = 0;
			}
			previousWidth = width;
			setView((v) => {
				const from = el.scrollLeft;
				const to = el.scrollLeft + Math.max(0, width);
				return v.from === from && v.to === to ? v : { from, to };
			});
		};
		const later = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};
		measure();
		el.addEventListener("scroll", later, { passive: true });
		const resize = new ResizeObserver(later);
		resize.observe(el);
		return () => {
			el.removeEventListener("scroll", later);
			resize.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [head, hasDuration]);

	// Cmd/Ctrl + wheel (a trackpad pinch arrives as Ctrl + wheel) zooms about the pointer. A native listener,
	// because React's wheel listener is passive and could not stop the page zoom.
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			if (!e.ctrlKey && !e.metaKey) return;
			e.preventDefault();
			const box = el.getBoundingClientRect();
			const px = e.clientX - box.left;
			const from = zoomRef.current;
			const at = (px + el.scrollLeft - headRef.current) / from;
			// a pinch sends many small deltas, a wheel notch one large one: one notch is at most one button step
			const step = Math.log(ZOOM_STEP) / WHEEL_ZOOM_PER_PX;
			const dy = Math.max(-step, Math.min(step, e.deltaY));
			const to = clampZoom(from * Math.exp(-dy * WHEEL_ZOOM_PER_PX));
			if (to === from) return;
			autoFit.current = false;
			zoomRef.current = to;
			setPxPerSecond(to);
			// keep the time under the pointer where it was once the new width is laid out
			requestAnimationFrame(() => {
				el.scrollLeft = Math.max(0, at * to + headRef.current - px);
			});
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, []);

	// When the rows do not fit, open (and change step) scrolled
	// to the bottom, where the main track and the audio are; the room and the upper tracks are a scroll up.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the height step changes, not on every edit
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [trackHeight]);

	// 값 그래프 (#1700): the row grows by the graph, which can push it out of view. Scroll the least that shows the whole
	// row; a row taller than the lanes shows its clips (the bottom), so what the graph is drawn over stays in sight.
	const shownGraph =
		graphFor !== null && graphFor === selected ? graphFor : null;
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el || shownGraph === null) return;
		const row = el
			.querySelector(`.tl-seg[data-segment-id="${CSS.escape(shownGraph)}"]`)
			?.closest(".tl-row");
		if (!row) return;
		const box = el.getBoundingClientRect();
		const ruler =
			el.querySelector<HTMLElement>(".tl-row-ruler")?.offsetHeight ?? 0;
		const r = row.getBoundingClientRect();
		const lo = r.bottom - (box.top + el.clientHeight);
		const hi = r.top - (box.top + ruler);
		el.scrollTop += lo <= hi ? Math.min(Math.max(0, lo), hi) : lo;
	}, [shownGraph]);

	/** Press on a segment or one of its edges: becomes a gesture once the pointer travels past the slop. */
	const startDrag = (
		e: ReactPointerEvent<HTMLElement>,
		segment: Segment,
		track: Track,
		mode: DragMode,
	) => {
		const x0 = e.clientX;
		const y0 = e.clientY;
		const doc0 = docRef.current;
		const pps = pxPerSecond;
		let gesture: Gesture | undefined;
		/** Ends the drag cursor held over the whole page (#1633): a clip is carried, an edge is trimmed sideways. */
		let releaseCursor: (() => void) | undefined;
		/** The id a drag onto the new-overlay strip gives the track it makes, the same for every update. */
		const madeId = newTrackId();
		// Where things were when the drag began. The preview adds and removes rows (a new overlay track, an emptied one
		// going), so reading the rows under the pointer as they are now flips the target back and forth; the drop
		// zones are measured once, against the top of the timeline content, which only scrolling moves.
		const content = e.currentTarget.closest<HTMLElement>(".tl-content");
		const top0 = content?.getBoundingClientRect().top ?? 0;
		const zones = content
			? [
					...content.querySelectorAll<HTMLElement>(
						'.tl-lane[data-track-id], [data-drop="new-overlay"]',
					),
				].map((el) => {
					const r = el.getBoundingClientRect();
					return {
						top: r.top - top0,
						bottom: r.bottom - top0,
						below:
							el.dataset.drop === "new-overlay" ? el.dataset.below : undefined,
						trackId: el.dataset.trackId,
						type: el.dataset.trackType,
					};
				})
			: [];
		const label =
			mode === "move"
				? "조각 옮기기"
				: mode === "start"
					? "시작 다듬기"
					: "끝 다듬기";
		// 자동 스냅 (#1720): what an edge may stick to, read now (the document and the playhead change under the drag)
		const snapOn = timelineView.get().snap;
		const targets = snapOn
			? snapTargets(doc0, segment.id, playback.state.time_us)
			: [];
		/** For a move: the strip above the tracks (a new overlay track) or the track of its kind under the pointer. */
		const rowOf = (ev: PointerEvent) => {
			const y = ev.clientY - (content?.getBoundingClientRect().top ?? top0);
			const zone = zones.find((z) => y >= z.top && y < z.bottom);
			return {
				strip: zone?.below && track.type === "visual" ? zone.below : undefined,
				target: zone?.type === track.type ? zone.trackId : undefined,
			};
		};
		/**
		 * Where the pointer puts the dragged edge, after 자동 스냅: not on a main track whose magnet works (core places
		 * the clip there, so it is not snapped twice), and not while 자동 스냅 is off.
		 */
		const landing = (ev: PointerEvent) => {
			const row = mode === "move" ? rowOf(ev) : undefined;
			const dest = row?.strip
				? undefined
				: doc0.tracks.find((t) => t.id === (row?.target ?? track.id));
			return {
				row,
				...snapDrag({
					kind: mode,
					at_us: segment.at_us,
					duration_us: segment.duration_us,
					dt: ((ev.clientX - x0) / pps) * 1e6,
					targets: placedByCore(dest) ? [] : targets,
					pxPerSecond: pps,
					toFrame: (us) => snapToFrame(doc0, us),
				}),
			};
		};
		const commandAt = (ev: PointerEvent) => {
			const { row, to } = landing(ev);
			if (mode !== "move") return trimCommand(doc0, segment, mode, to);
			if (row?.strip)
				return moveCommand(doc0, segment, to, undefined, {
					above: row.strip,
					id: madeId,
				});
			return moveCommand(doc0, segment, to, row?.target);
		};
		/** Where the guide line stands: the edge that stuck, else the dragged edge (a trim) or the segment's new start (a move). */
		const guideOf = (ev: PointerEvent) => {
			const { stuck } = landing(ev);
			if (stuck !== null) return stuck;
			const dt = ((ev.clientX - x0) / pps) * 1e6;
			const from =
				mode === "end" ? segment.at_us + segment.duration_us : segment.at_us;
			return Math.max(0, from + dt);
		};
		/** The trimmed edge shows on the canvas (CapCut식, #1143): the playhead goes to its frame (the last one inside for an end). */
		const follow = (command: ReturnType<typeof commandAt>) => {
			if (mode === "move") return;
			const to = Number(command.params?.to_us);
			if (!Number.isFinite(to)) return;
			const frame = frameStartUs(1, doc0.canvas.fps);
			seek(mode === "end" ? Math.max(0, to - frame) : to);
		};
		const onMove = (ev: PointerEvent) => {
			if (
				!gesture &&
				Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP_PX
			)
				return;
			if (!gesture) {
				gesture = editor.gesture(label);
				releaseCursor = holdCursor(mode === "move" ? "grabbing" : "ew-resize");
				selection.select(segment.id);
				draggingRef.current = true;
				if (mode === "move") setClipDrag(true);
				playback.scrub(null);
				setHovering(false);
			}
			setGuideAt(guideOf(ev));
			const command = commandAt(ev);
			gesture.update(command);
			follow(command);
		};
		const finish = (ev: Event) => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", finish);
			window.removeEventListener("pointercancel", finish);
			window.removeEventListener("keydown", onKey, true);
			releaseCursor?.();
			draggingRef.current = false;
			setGuideAt(null);
			setClipDrag(false);
			if (!gesture) return;
			if (ev.type === "pointerup") {
				const dragged = gesture;
				dragged.update(commandAt(ev as PointerEvent));
				// a trim the daemon refused at the release (one that pushes into a clip bound to words) says why: the clip
				// stays where the last accepted update put it, and nothing else on the screen would tell. A trim that was
				// taken but left a gap before a clip bound to words says that (#1814, trimGapWarning).
				void dragged.commit().then(() => {
					if (mode === "move") return;
					const warning =
						dragged.refusal ?? trimGapWarning(doc0, docRef.current, track.id);
					if (warning) editor.fail(warning);
				});
			} else void gesture.cancel();
			// the click that follows a drag must not count as a click
			swallowClick();
		};
		const onKey = (ev: KeyboardEvent) => {
			if (!isWorkEscape(ev)) return;
			ev.preventDefault();
			ev.stopPropagation();
			finish(ev);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", finish);
		window.addEventListener("pointercancel", finish);
		window.addEventListener("keydown", onKey, true);
	};

	/**
	 * A press on a segment or one of its edges. In 분할 모드 it cuts that segment where the pointer is (one history entry;
	 * the editor puts the time on a frame and selects the right part), else it is the start of a drag (a touch on the
	 * edge of a clip that is not selected starts none, `edgeStartsTrim`). The click the press
	 * ends in would select the segment that was cut, ahead of the right part, so it is swallowed.
	 */
	const pressSegment = (
		e: ReactPointerEvent<HTMLElement>,
		segment: Segment,
		track: Track,
		dragMode: DragMode,
	) => {
		if (pairedWorkspace) return;
		if (timelineMode.get() !== "split") {
			// a touch on the edge of a clip that is not selected only selects it (the click that follows, #1814)
			if (
				dragMode === "move" ||
				edgeStartsTrim(e.pointerType, selected === segment.id)
			)
				startDrag(e, segment, track, dragMode);
			return;
		}
		onSplit({ segmentId: segment.id, atUs: timeAtClientX(e.clientX) });
		const end = () => {
			window.removeEventListener("pointerup", end);
			window.removeEventListener("pointercancel", end);
			swallowClick();
		};
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
	};

	/**
	 * A press on the playhead line in the lanes: dragging it scrubs (the selection stays). When a clip's trim
	 * edge is under the pointer too (the playhead sits on a cut), the edge wins and the press trims, since the
	 * playhead can also be dragged from the ruler. A touch does not trim an edge of a clip that is not selected
	 * (`edgeStartsTrim`): it scrubs.
	 */
	const grabPlayhead = (e: ReactPointerEvent<HTMLSpanElement>) => {
		if (e.button !== 0) return;
		const edge = document
			.elementsFromPoint(e.clientX, e.clientY)
			.find((el) => el.classList.contains("tl-trim"));
		const segEl = edge?.closest<HTMLElement>(".tl-seg");
		const id = segEl?.dataset.segmentId;
		const owner = id
			? docRef.current.tracks.find((t) => t.segments.some((x) => x.id === id))
			: undefined;
		const segment = owner?.segments.find((x) => x.id === id);
		e.preventDefault();
		e.stopPropagation();
		if (
			owner &&
			segment &&
			!owner.locked &&
			timelineMode.get() === "select" &&
			edgeStartsTrim(e.pointerType, selected === segment.id)
		) {
			startDrag(
				e,
				segment,
				owner,
				edge?.classList.contains("tl-trim-start") ? "start" : "end",
			);
			return;
		}
		const grip = e.currentTarget;
		grip.setPointerCapture(e.pointerId);
		const x0 = e.clientX;
		const y0 = e.clientY;
		let moved = false;
		let releaseCursor: (() => void) | undefined;
		const onMove = (ev: PointerEvent) => {
			if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP_PX)
				return;
			if (!moved) releaseCursor = holdCursor("ew-resize");
			moved = true;
			seek(timeAtClientX(ev.clientX));
		};
		const done = (ev: PointerEvent) => {
			grip.removeEventListener("pointermove", onMove);
			grip.removeEventListener("pointerup", done);
			grip.removeEventListener("pointercancel", done);
			releaseCursor?.();
			if (moved || ev.type !== "pointerup") return;
			// #1010: a press that never moved is a click on what lies under the line (the 12px band would
			// otherwise swallow clicks on a clip at the playhead): a clip is selected, an empty lane clears it.
			const under = document
				.elementsFromPoint(ev.clientX, ev.clientY)
				.find((el) => el !== grip && el.closest(".tl-seg, .tl-lane"));
			const clip = under?.closest<HTMLElement>(".tl-seg");
			if (clip) clip.click();
			else if (under) selection.select(null);
		};
		grip.addEventListener("pointermove", onMove);
		grip.addEventListener("pointerup", done);
		grip.addEventListener("pointercancel", done);
	};

	// While playing, keep the playhead in view.
	useEffect(() => {
		const el = scrollRef.current;
		if (!el || !playing) return;
		const visibleRight = el.scrollLeft + el.clientWidth;
		if (playheadX > visibleRight - 24 || playheadX < el.scrollLeft + head)
			el.scrollLeft = Math.max(0, playheadX - head - 48);
	}, [playheadX, playing, head]);

	const chosen = selected
		? tracks.flatMap((t) => t.segments).find((x) => x.id === selected)
		: undefined;
	const fps = doc.canvas.fps.num / doc.canvas.fps.den;
	const fit = () => {
		const el = scrollRef.current;
		if (!el) return;
		autoFit.current = true;
		el.scrollLeft = 0;
		setPxPerSecond(fitZoom(durationUs, el.clientWidth - head - 32));
	};
	/** The button and slider zoom (CapCut식): about the playhead, which keeps its place on screen. */
	const zoomTo = (next: number) => {
		const el = scrollRef.current;
		const from = zoomRef.current;
		const to = clampZoom(next);
		if (to === from) return;
		autoFit.current = false;
		zoomRef.current = to;
		setPxPerSecond(to);
		if (!el) return;
		const t = playback.state.time_us;
		const left = playheadScroll(
			t,
			from,
			to,
			el.scrollLeft,
			el.clientWidth,
			head,
		);
		requestAnimationFrame(() => {
			el.scrollLeft = left;
		});
	};
	/** Delete left / right apply only with a segment selected and the playhead inside it. */
	const sideOk = (side: DeleteSide) =>
		deleteSideCommand(doc, selected, side, time_us) !== null;
	/** 현재 위치 분할 applies only when a segment it can cut is under the playhead (the selected one, if any). */
	const canSplit = splitTargets(doc, time_us, selected).length > 0;
	/**
	 * A drag on a row's bottom edge (CapCut식): the row's height follows the pointer, snapped to the nearest step of
	 * its kind, and the step is the one track height setting (all rows, kept on this device, not the document).
	 */
	const resizeRows = (e: ReactPointerEvent<HTMLElement>, cls: TrackClass) => {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const grip = e.currentTarget;
		grip.setPointerCapture(e.pointerId);
		const releaseCursor = holdCursor("row-resize");
		const y0 = e.clientY;
		const h0 = rowHeight(cls, timelineView.get().trackHeight);
		const move = (ev: PointerEvent) => {
			const step = nearestStep(cls, h0 + ev.clientY - y0);
			if (step !== timelineView.get().trackHeight) setTrackHeight(step);
		};
		const done = () => {
			grip.removeEventListener("pointermove", move);
			grip.removeEventListener("pointerup", done);
			grip.removeEventListener("pointercancel", done);
			releaseCursor();
		};
		grip.addEventListener("pointermove", move);
		grip.addEventListener("pointerup", done);
		grip.addEventListener("pointercancel", done);
	};
	return (
		// the timeline panel: its toolbar, ruler, playhead and context line around the grid of track rows (#1700)
		<ActionPanel
			className="timeline"
			ariaLabel="타임라인"
			tabIndex={-1}
			data-testid="timeline"
			data-px-per-second={pxPerSecond}
			data-track-height={trackHeight}
			data-track-names={trackNames ? "on" : "off"}
			data-mode={mode}
			data-head-width={head}
			style={
				{
					"--tl-head-width": `${head}px`,
					"--graph-h": `${GRAPH_HEIGHT}px`,
				} as CSSProperties
			}
		>
			<Toolbar className="tl-toolbar" ariaLabel="타임라인 편집 도구">
				<b className="tl-title">타임라인</b>
				{/* CapCut식 (D2, #1730): the tools are icons only. Each keeps its name as the accessible name
				    (aria-label, the words the button showed) and its tooltip starts with that name. */}
				<div className="tl-tools">
					<button
						type="button"
						data-testid="split"
						aria-label="현재 위치 분할"
						title="현재 위치 분할: 재생 헤드에서 자르기 (S, ⌘B)"
						disabled={!canSplit}
						onClick={() => onSplit()}
					>
						<ScissorsIcon />
					</button>
					<button
						type="button"
						data-testid="delete-left"
						aria-label="왼쪽 지우기"
						title="왼쪽 지우기: 고른 조각에서 재생 헤드 앞을 지웁니다 (Q)"
						disabled={!sideOk("left")}
						onClick={() => onDeleteSide("left")}
					>
						<TrimLeftIcon />
					</button>
					<button
						type="button"
						data-testid="delete-right"
						aria-label="오른쪽 지우기"
						title="오른쪽 지우기: 고른 조각에서 재생 헤드 뒤를 지웁니다 (W)"
						disabled={!sideOk("right")}
						onClick={() => onDeleteSide("right")}
					>
						<TrimRightIcon />
					</button>
					<button
						type="button"
						data-testid="delete"
						aria-label="지우기"
						title="지우기: 고른 조각을 지웁니다 (Delete)"
						disabled={!selected}
						onClick={onDelete}
					>
						<TrashIcon />
					</button>
				</div>
				{!pairedWorkspace && (
					<>
						<span className="tl-divider" />
						<div className="tl-tools">
							{/* the glyph of the track head the new track gets (#1730): 화면 트랙 the layers, 오디오 트랙 the note */}
							<button
								type="button"
								data-testid="add-track-visual"
								aria-label="화면 트랙"
								title="화면 트랙 더하기 (맨 위 레이어)"
								onClick={() =>
									void editor.apply(addTrack("visual"), "트랙 더하기")
								}
							>
								<LayersIcon />
							</button>
							<button
								type="button"
								data-testid="add-track-audio"
								aria-label="오디오 트랙"
								title="오디오 트랙 더하기"
								onClick={() =>
									void editor.apply(addTrack("audio"), "트랙 더하기")
								}
							>
								<AudioIcon />
							</button>
							<button
								type="button"
								data-testid="magnet-toggle"
								className={main?.main?.magnet ? "is-on" : ""}
								aria-label="자석"
								aria-pressed={main?.main?.magnet === true}
								disabled={!magnet}
								title={
									main
										? main.main?.magnet
											? "자석 끄기: 메인 트랙에 틈을 둘 수 있게 (P)"
											: "자석 켜기: 메인 트랙의 틈을 닫고 이어 붙이기 (P)"
										: "자석: 메인 트랙이 생기면 켤 수 있습니다"
								}
								onClick={() => {
									if (magnet) void editor.apply(magnet.command, magnet.label);
								}}
							>
								<MagnetIcon />
							</button>
							<Popover
								face={<TrackRowsIcon />}
								label="트랙 설정"
								className="tl-settings-button"
								align="start"
								float
								data-testid="track-settings"
							>
								{() => <TrackSettings />}
							</Popover>
						</div>
						<span className="tl-divider" />
						<div className="tl-tools">
							<button
								type="button"
								data-testid="mode-select"
								aria-label="선택 모드"
								aria-pressed={mode === "select"}
								title="선택 모드: 조각을 눌러 고르고 끌어 옮깁니다 (A)"
								onClick={() => setTimelineMode("select")}
							>
								<SelectModeIcon />
							</button>
							<button
								type="button"
								data-testid="mode-split"
								aria-label="분할 모드"
								aria-pressed={mode === "split"}
								title="분할 모드: 누른 조각을 그 자리에서 자릅니다 (B)"
								onClick={() => setTimelineMode("split")}
							>
								<SplitModeIcon />
							</button>
							<button
								type="button"
								data-testid="snap-toggle"
								aria-label="자동 스냅"
								aria-pressed={snap}
								title={
									snap
										? "자동 스냅 끄기: 끌 때 다른 조각의 가장자리와 재생 헤드에 붙지 않게 (N)"
										: "자동 스냅 켜기: 끌 때 다른 조각의 가장자리와 재생 헤드에 붙게 (N)"
								}
								onClick={() => toggleSnap()}
							>
								<SnapIcon />
							</button>
						</div>
					</>
				)}
				<div className="tl-zoom">
					<span>확대</span>
					<button
						type="button"
						className="tl-icon"
						aria-label="축소"
						title="축소"
						data-testid="zoom-out"
						onClick={() => zoomTo(zoomRef.current / ZOOM_STEP)}
					>
						<ZoomOutIcon />
					</button>
					<input
						className="insp-range"
						style={rangeFill(
							Math.log(pxPerSecond),
							Math.log(10),
							Math.log(2000),
						)}
						type="range"
						aria-label="확대 정도"
						min={Math.log(10)}
						max={Math.log(2000)}
						step={0.01}
						value={Math.log(pxPerSecond)}
						onChange={(e) => zoomTo(Math.exp(Number(e.target.value)))}
					/>
					<button
						type="button"
						className="tl-icon"
						aria-label="확대"
						title="확대"
						data-testid="zoom-in"
						onClick={() => zoomTo(zoomRef.current * ZOOM_STEP)}
					>
						<ZoomInIcon />
					</button>
					<button type="button" data-testid="zoom-fit" onClick={fit}>
						전체 맞춤
					</button>
				</div>
			</Toolbar>
			{pairedWorkspace && durationUs === 0 && (
				<p className="dim" role="status">
					타임라인에 조각이 없습니다. Mac에서 조각을 추가하면 여기에 표시됩니다.
				</p>
			)}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for files dragged from the desktop; the same files go in through the labelled 이미지 / 영상 / 소리 button */}
			<div
				className={`tl-scroll${dropAt !== null ? " is-drop-target" : ""}${clipDrag ? " is-dragging" : ""}`}
				ref={scrollRef}
				data-testid="timeline-scroll"
				onPointerMove={(e) => {
					// 훑기 (CapCut식): the time under a resting pointer shows in the preview; not while a drag or a
					// press is on (the ruler and the playhead seek), nor while playing, nor over the track heads
					if (draggingRef.current || e.buttons !== 0 || playing) return;
					const ruler = scrollRef.current?.querySelector(".tl-ruler");
					const left = ruler?.getBoundingClientRect().left ?? 0;
					if (e.clientX < left) {
						if (hovering) {
							setHovering(false);
							scrubQueue.enqueue(null);
						}
						return;
					}
					const t = Math.min(timeAtClientX(e.clientX), durationUs);
					setHovering(true);
					scrubQueue.enqueue(t);
				}}
				onPointerLeave={() => {
					setHovering(false);
					scrubQueue.enqueue(null);
				}}
				onDragOver={(e) => {
					if (pairedWorkspace) return;
					if (
						!e.dataTransfer.types.includes("Files") &&
						!e.dataTransfer.types.includes(MEDIA_DRAG_TYPE) &&
						!e.dataTransfer.types.includes(TEXT_DRAG_TYPE)
					)
						return;
					e.preventDefault();
					e.stopPropagation();
					e.dataTransfer.dropEffect = "copy";
					setDropAt(snapToMain(timeAtClientX(e.clientX), e.target as Element));
				}}
				onDragLeave={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null))
						setDropAt(null);
				}}
				onDrop={(e) => {
					if (pairedWorkspace) return;
					setDropAt(null);
					const text = e.dataTransfer.getData(TEXT_DRAG_TYPE);
					if (text) {
						e.preventDefault();
						e.stopPropagation();
						onDropText(text === "subtitle", timeAtClientX(e.clientX));
						return;
					}
					const cards = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
					if (cards) {
						e.preventDefault();
						e.stopPropagation();
						let ids: unknown;
						try {
							ids = JSON.parse(cards);
						} catch {
							return;
						}
						if (!Array.isArray(ids) || ids.length === 0) return;
						const { main: _main, ...where } = dropTarget(
							e.target as Element,
							standIn,
						);
						onDropAssets(
							ids.filter((x): x is string => typeof x === "string"),
							timeAtClientX(e.clientX),
							where,
						);
						return;
					}
					const files = Array.from(e.dataTransfer.files);
					if (!files.length) return;
					e.preventDefault();
					e.stopPropagation();
					const where = dropTarget(e.target as Element, standIn);
					onDropFiles(
						files,
						timeAtClientX(e.clientX),
						where.newOverlay ? { newOverlay: true } : {},
					);
				}}
			>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: the empty area's pointer menu also offers paste via Cmd+V */}
				<div
					className="tl-content"
					style={{ width: contentWidth }}
					onContextMenu={(e) => {
						const target = e.target as Element;
						if (
							target !== e.currentTarget &&
							!target.closest(".tl-room, .tl-new-overlay")
						)
							return;
						e.preventDefault();
						openMenu(e.clientX, e.clientY, timeAtClientX(e.clientX), undefined);
					}}
				>
					<div className="tl-row tl-row-ruler">
						<div
							className="tl-head tl-corner mono"
							data-testid="timeline-timecode"
						>
							{timecodeOf(time_us, doc.canvas.fps)}
						</div>
						<Ruler
							durationUs={durationUs}
							pxPerSecond={pxPerSecond}
							laneViewPx={view.to - view.from}
							notes={timelineNotes(doc)}
							range={range}
							onSeek={seek}
						/>
					</div>
					{rows[0]?.kind !== "new-overlay" && (
						<div
							className="tl-room"
							data-testid="timeline-room"
							{...(strip
								? {
										"data-drop": "new-overlay",
										"data-below": strip.below,
									}
								: {})}
						/>
					)}
					{/* the grid holds the track rows only: a row is a head (rowheader) and its clips (gridcell) (#1700) */}
					<Grid className="tl-rows" ariaLabel="타임라인">
						{rows.map((row) => {
							if (row.kind === "new-overlay")
								return (
									// a drop place a drag shows, not a row to read (#1700)
									<div
										className="tl-row tl-new-overlay"
										key="new-overlay"
										aria-hidden="true"
										data-drop="new-overlay"
										data-below={row.below}
										data-testid="new-overlay-drop"
										style={{ height: rowHeight(NEW_OVERLAY_ROW, trackHeight) }}
									>
										<div className="tl-head">
											<span className="tl-head-note">새 겹침 트랙</span>
										</div>
										<div className="tl-lane tl-lane-strip">
											<span className="tl-lane-hint">
												여기에 놓으면 새 겹침 트랙
											</span>
										</div>
									</div>
								);
							if (row.kind === "main-stand-in")
								return (
									// biome-ignore lint/a11y/useSemanticElements: timeline rows are CSS-positioned editing lanes.
									<div
										className="tl-row is-main is-stand-in"
										key="main-stand-in"
										role="row"
										tabIndex={-1}
										aria-label="메인 트랙"
										data-drop="main"
										data-testid="main-stand-in"
										data-height-class="main"
										style={{ height: rowHeight("main", trackHeight) }}
									>
										{/* biome-ignore lint/a11y/useSemanticElements: a sticky CSS head column, not a table header cell */}
										<div
											className="tl-head"
											role="rowheader"
											tabIndex={-1}
											title="메인"
										>
											<div className="tl-head-name">
												<MainTrackIcon />
												<b
													data-testid="track-label-main"
													className={trackNames ? undefined : "is-name-off"}
												>
													메인
												</b>
											</div>
										</div>
										<div className="tl-lane tl-lane-visual">
											<span
												className="tl-lane-hint"
												data-testid="main-drop-hint"
											>
												영상과 사진을 여기에 끌어 놓기
											</span>
										</div>
									</div>
								);
							const { track } = row;
							const cls = trackClass(track, framed.has(track.id));
							const isMain = cls === "main";
							const label = trackLabel(doc, track);
							// CapCut식: a track with sound has a mute button; a picture track without sound has none
							const audible =
								track.type === "audio" ||
								track.segments.some((x) => {
									const m = findAsset(doc, x.asset_id);
									return !!m && sounds(m);
								});
							return (
								// biome-ignore lint/a11y/useSemanticElements: timeline rows are CSS-positioned editing lanes.
								<div
									className={`tl-row${track.hidden ? " is-hidden" : ""}${track.muted ? " is-muted" : ""} is-${cls}`}
									key={track.id}
									role="row"
									tabIndex={-1}
									aria-label={`${label} 트랙`}
									data-track-id={track.id}
									data-height-class={cls}
									style={{
										height:
											rowHeight(cls, trackHeight) +
											(graphFor !== null &&
											graphFor === selected &&
											track.segments.some((x) => x.id === graphFor)
												? GRAPH_HEIGHT
												: 0),
									}}
								>
									{/* biome-ignore lint/a11y/useSemanticElements: a sticky CSS head column, not a table header cell */}
									<div
										className="tl-head"
										role="rowheader"
										tabIndex={-1}
										title={`${label} (${track.id})`}
									>
										<div
											className="tl-head-resize"
											data-testid={`track-resize-${track.id}`}
											aria-hidden="true"
											title="끌어서 트랙 높이 바꾸기 (낮게, 기본, 높게)"
											onPointerDown={(e) => resizeRows(e, cls)}
										/>
										<div className="tl-head-name">
											{isMain ? (
												<MainTrackIcon />
											) : textTrack(doc, track) ? (
												<TextIcon />
											) : track.type === "visual" ? (
												<LayersIcon />
											) : (
												<AudioIcon />
											)}
											<b
												data-testid={`track-label-${track.id}`}
												className={trackNames ? undefined : "is-name-off"}
											>
												{label}
											</b>
										</div>
										{!pairedWorkspace && (
											<div className="tl-head-tools">
												<TrackFlagButtons
													track={track}
													audible={audible}
													editor={editor}
												/>
												<Popover
													face={<MoreIcon />}
													label="더 보기"
													className="tl-head-btn"
													align="start"
													float
													data-testid={`track-menu-${track.id}`}
												>
													{(close) => (
														<div className="tl-menu">
															{track.type === "visual" ? (
																<LayerMenuItems
																	doc={doc}
																	tracks={tracks}
																	track={track}
																	editor={editor}
																	close={close}
																/>
															) : null}
															<TrackSettings wave={track.type === "visual"} />
														</div>
													)}
												</Popover>
											</div>
										)}
									</div>
									<Lane
										pairedWorkspace={pairedWorkspace}
										projectId={projectId}
										doc={doc}
										editor={editor}
										track={track}
										{...(!pairedWorkspace &&
										isMain &&
										track.segments.length === 0
											? { hint: "영상과 사진을 여기에 끌어 놓기" }
											: {})}
										pxPerSecond={pxPerSecond}
										view={view}
										selected={selected}
										playheadUs={time_us}
										graphFor={graphFor}
										onGraph={setValueGraph}
										onSelect={(id) => selection.select(id)}
										onSeek={(us) => {
											selection.select(null);
											seek(us);
										}}
										onPlayhead={seek}
										onDragStart={pressSegment}
										onMenu={openMenu}
										onKeyboardEdit={keyboardEdit}
										waveSize={waveSize}
									/>
								</div>
							);
						})}
					</Grid>
					{hovering && !playing && (
						<HoverLine
							playback={playback}
							head={head}
							pxPerSecond={pxPerSecond}
							viewFrom={view.from}
						/>
					)}
					{guideAt !== null && !behindHead(guideAt) ? (
						<div
							className="tl-guide"
							data-testid="drag-guide"
							data-time-us={Math.round(guideAt)}
							style={{
								transform: `translateX(${head + timeToX(guideAt, pxPerSecond)}px)`,
							}}
						/>
					) : null}
					{dropAt !== null && !behindHead(dropAt) ? (
						<div
							className="tl-drop-mark"
							data-testid="drop-mark"
							style={{
								transform: `translateX(${head + timeToX(dropAt, pxPerSecond)}px)`,
							}}
						/>
					) : null}
					<div
						className={`tl-playhead${behindHead(time_us) ? " is-behind-head" : ""}`}
						role="slider"
						tabIndex={0}
						aria-label="재생 헤드"
						aria-valuemin={0}
						aria-valuemax={durationUs}
						aria-valuenow={time_us}
						aria-valuetext={timecodeOf(time_us, doc.canvas.fps)}
						onKeyDown={onPlayheadKeyDown}
						data-testid="playhead"
						data-time-us={time_us}
						style={{ transform: `translateX(${playheadX}px)` }}
					>
						<span
							className="tl-playhead-grip"
							data-testid="playhead-grip"
							title="끌어서 이동"
							onPointerDown={grabPlayhead}
						/>
					</div>
				</div>
			</div>
			<footer className="tl-context">
				<span>
					{chosen ? (
						<>
							1개 선택 / <b>{segmentLabel(doc, chosen)}</b>
						</>
					) : null}
				</span>
				<small>
					{Number(fps.toFixed(3))} fps / 위쪽 트랙이 화면 앞 / 트랙{" "}
					{tracks.length}
				</small>
			</footer>
			<LiveAnnouncer
				className="tl-announcer"
				data-testid="timeline-announcement"
				message={
					keyboardMessage ??
					`재생 헤드 ${timecodeOf(time_us, doc.canvas.fps)}${chosen ? `, ${segmentLabel(doc, chosen)} 선택됨` : ", 선택 없음"}`
				}
			/>
			{menu && menuEntries.length > 0 ? (
				<ContextMenu
					x={menu.x}
					y={menu.y}
					entries={shownEntries}
					label={
						menu.target.kind === "segment" ? "조각 메뉴" : "타임라인 빈 곳 메뉴"
					}
					onClose={closeMenu}
					onPick={(id) => onMenuAction(id, menu.target)}
				/>
			) : null}
		</ActionPanel>
	);
}

/**
 * The track head's 잠그기, 숨기기 and 소리 끄기 buttons. In a CapCut draft project a button whose press the daemon would
 * refuse is dimmed with the reason as its tooltip, and pressing it shows the reason instead of sending (#1534).
 */
function TrackFlagButtons({
	track,
	audible,
	editor,
}: {
	track: Track;
	audible: boolean;
	editor: DocumentEditor;
}) {
	const press = (name: "hidden" | "locked" | "muted") =>
		setTrackFlag(track.id, name, !track[name]);
	const checks = useDraftChecks({
		locked: press("locked"),
		hidden: track.type === "visual" ? press("hidden") : null,
		muted: audible ? press("muted") : null,
	});
	const flag = (name: "hidden" | "locked" | "muted") => {
		if (checks.blocked(name)) return;
		void editor.apply(press(name), FLAG_LABELS[name][track[name] ? 1 : 0]);
	};
	return (
		<>
			<button
				type="button"
				className={`tl-head-btn${track.locked ? "" : " is-off"}`}
				data-testid={`track-lock-${track.id}`}
				aria-label={track.locked ? "잠금 풀기" : "잠그기"}
				{...dimmedProps(
					checks.refusal("locked"),
					track.locked ? "잠금 풀기" : "잠그기",
				)}
				onClick={() => flag("locked")}
			>
				<LockIcon />
			</button>
			{track.type === "visual" ? (
				<button
					type="button"
					className={`tl-head-btn${track.hidden ? " is-off" : ""}`}
					data-testid={`track-hide-${track.id}`}
					aria-label={track.hidden ? "보이기" : "숨기기"}
					{...dimmedProps(
						checks.refusal("hidden"),
						track.hidden ? "보이기" : "숨기기",
					)}
					onClick={() => flag("hidden")}
				>
					{track.hidden ? <EyeOffIcon /> : <EyeIcon />}
				</button>
			) : null}
			{audible ? (
				<button
					type="button"
					className={`tl-head-btn${track.muted ? " is-off" : ""}`}
					data-testid={`track-mute-${track.id}`}
					aria-label={track.muted ? "소리 켜기" : "소리 끄기"}
					{...dimmedProps(
						checks.refusal("muted"),
						track.muted ? "소리 켜기" : "소리 끄기",
					)}
					onClick={() => flag("muted")}
				>
					{track.muted ? <VolumeOffIcon /> : <VolumeIcon />}
				</button>
			) : null}
		</>
	);
}

/** The track menu's 위 레이어로 and 아래 레이어로, asked when the menu opens (#1534). */
function LayerMenuItems({
	doc,
	tracks,
	track,
	editor,
	close,
}: {
	doc: VideoDocument;
	tracks: readonly Track[];
	track: Track;
	editor: DocumentEditor;
	close: () => void;
}) {
	const up = reorderLayers(doc, track.id, "up");
	const down = reorderLayers(doc, track.id, "down");
	const checks = useDraftChecks({ up, down });
	const move = (name: "up" | "down", label: string) => {
		if (!checks.blocked(name))
			void editor.apply(name === "up" ? up : down, label);
		close();
	};
	return (
		<div className="tl-menu-items">
			<button
				type="button"
				className="tl-menu-item"
				data-testid={`layer-up-${track.id}`}
				disabled={tracks[0]?.id === track.id}
				{...dimmedProps(checks.refusal("up"))}
				onClick={() => move("up", "레이어 위로")}
			>
				<ArrowUpIcon />위 레이어로
			</button>
			<button
				type="button"
				className="tl-menu-item"
				data-testid={`layer-down-${track.id}`}
				disabled={tracks.findLast((t) => t.type === "visual")?.id === track.id}
				{...dimmedProps(checks.refusal("down"))}
				onClick={() => move("down", "레이어 아래로")}
			>
				<ArrowDownIcon />
				아래 레이어로
			</button>
		</div>
	);
}

/** The menu with each refused item switched off, its reason as the item's tooltip (ContextMenu's disabled + reason). */
function withRefusals(
	entries: readonly MenuEntry[],
	refusal: (id: string) => DraftRefusal | null,
): MenuEntry[] {
	return entries.map((e) => {
		if (e.kind !== "item") return e;
		const r = e.disabled ? null : refusal(e.id);
		const submenu = e.submenu ? withRefusals(e.submenu, refusal) : undefined;
		return {
			...e,
			...(submenu ? { submenu } : {}),
			...(r ? { disabled: true, reason: r.reason } : {}),
		};
	});
}
