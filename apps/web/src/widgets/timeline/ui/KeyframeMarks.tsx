// Keyframe diamonds on a selected clip (CapCut식, #1160). One diamond per segment-local time that has keyframes (all
// props together; the speed curve is the 속도 tab's). A press seeks there and picks the diamond (Delete takes it
// away); a drag sideways moves every keyframe at that time (keyframe.move, one gesture = one entry; Escape drops
// it). A right-click opens the keyframe menu (the shared ContextMenu, so keys and window clamping match the timeline
// menu; the diamond's own handler stops the clip's menu): three eases and the straight line (checked when it is the curve),
// 곡선 프리셋 모두 보기 (a window of 14 curve cards, a click applies at once), 값 그래프 보기 (Alt+K: the value
// graph inside the clip, ValueGraph.tsx), 사본 (Cmd+C; Cmd+V puts the copy at the playhead) and 삭제. The diamond's
// shape tells its curve: square for 멈춤, round corners for an eased one.

import type { Segment, VideoDocument } from "@fishcut/core/document";
import type { EasingPreset } from "@fishcut/core/planner";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	type CopiedKeyframes,
	copyMark,
	type DocumentEditor,
	deleteAllMarkCommands,
	deleteMarkCommands,
	dragGesture,
	EASING_GRID,
	EASING_LABELS,
	EASING_MENU,
	easingPath,
	FIELD_LABELS,
	type KeyframeMark,
	keyframeMarks,
	markEasingCommands,
	moveMarkCommands,
	pasteKeyframeCommands,
	swallowClick,
	useDraftChecks,
} from "@/features/edit";
import {
	formatSeconds,
	isMac,
	keyBelongsToField,
	useWorkspacePaneVisible,
} from "@/shared/lib";
import { CloseIcon, ContextMenu, type MenuEntry, separator } from "@/shared/ui";
import { keyLabel } from "../lib/menu.ts";

const SLOP_PX = 2;

/** What 사본 copied last (one per page: a copy from one clip pastes on another). */
let copied: CopiedKeyframes | null = null;

type At = { at_us: number; x: number; y: number };

/** A popover placed at a point and kept inside the window once its size is known. */
function usePlaced(
	ref: RefObject<HTMLElement | null>,
	at: At | null,
): CSSProperties {
	const [place, setPlace] = useState<{ left: number; top: number } | null>(
		null,
	);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!at || !el) {
			setPlace(null);
			return;
		}
		const r = el.getBoundingClientRect();
		setPlace({
			left: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)),
			top: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)),
		});
	}, [ref, at]);
	return place ?? (at ? { left: at.x, top: at.y, visibility: "hidden" } : {});
}

/** Closes a popover on a press outside it and on Escape. */
function useDismiss(
	ref: RefObject<HTMLElement | null>,
	open: boolean,
	close: () => void,
) {
	useEffect(() => {
		if (!open) return;
		const down = (e: PointerEvent) => {
			if (!ref.current?.contains(e.target as Node)) close();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				close();
			}
		};
		window.addEventListener("pointerdown", down, true);
		window.addEventListener("keydown", key, true);
		return () => {
			window.removeEventListener("pointerdown", down, true);
			window.removeEventListener("keydown", key, true);
		};
	}, [ref, open, close]);
}

export function KeyframeMarks({
	doc,
	segment,
	pxPerSecond,
	locked,
	editor,
	onSeek,
	playheadUs,
	graphOpen,
	onGraph,
}: {
	doc: VideoDocument;
	segment: Segment;
	pxPerSecond: number;
	locked: boolean;
	editor: DocumentEditor;
	onSeek: (us: number) => void;
	/** The playhead (timeline µs): Cmd+V puts copied keyframes there. */
	playheadUs: number;
	graphOpen: boolean;
	onGraph: (open: boolean) => void;
}) {
	const paneVisible = useWorkspacePaneVisible();
	const marks = keyframeMarks(segment);
	const [menu, setMenu] = useState<At | null>(null);
	const [presets, setPresets] = useState<At | null>(null);
	/** The diamond last pressed: Delete and Cmd+C act on it. */
	const [picked, setPicked] = useState<number | null>(null);
	const [dragAt, setDragAt] = useState<{ from: number; to: number } | null>(
		null,
	);
	const presetsRef = useRef<HTMLDivElement>(null);
	const [closeMenu] = useState(() => () => setMenu(null));
	const [closePresets] = useState(() => () => setPresets(null));
	useDismiss(presetsRef, paneVisible && presets !== null, closePresets);
	const presetsStyle = usePlaced(presetsRef, paneVisible ? presets : null);

	// the keys of a picked diamond (Delete, Cmd+C), Cmd+V with a copy, and Alt+K for the value graph
	const stateRef = useRef({ segment, picked, playheadUs, graphOpen, locked });
	stateRef.current = { segment, picked, playheadUs, graphOpen, locked };
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.defaultPrevented || keyBelongsToField(e)) return;
			const st = stateRef.current;
			const mod = e.metaKey || e.ctrlKey;
			const mark =
				st.picked === null
					? undefined
					: keyframeMarks(st.segment).find((m) => m.at_us === st.picked);
			if (e.altKey && !mod && e.code === "KeyK") {
				e.preventDefault();
				onGraph(!st.graphOpen);
			} else if (
				mark &&
				!mod &&
				!st.locked &&
				(e.key === "Delete" || e.key === "Backspace")
			) {
				// before the editor's Delete, which would take the whole clip
				e.preventDefault();
				e.stopPropagation();
				void editor.apply(
					deleteMarkCommands(st.segment, mark),
					"키프레임 삭제",
				);
				setPicked(null);
			} else if (mark && mod && e.key.toLowerCase() === "c") {
				e.preventDefault();
				copied = copyMark(st.segment, mark);
			} else if (copied && mod && !st.locked && e.key.toLowerCase() === "v") {
				const at = st.playheadUs - st.segment.at_us;
				if (at < 0 || at > st.segment.duration_us) return;
				e.preventDefault();
				e.stopPropagation();
				void editor.apply(
					pasteKeyframeCommands(st.segment, copied, at),
					"키프레임 붙여넣기",
				);
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [editor, onGraph]);

	const markAt = (at: number | undefined) =>
		at === undefined ? undefined : marks.find((m) => m.at_us === at);
	const open = markAt(menu?.at_us);
	// a CapCut draft project: the open menu's edits, asked when it opens (#1534)
	const checks = useDraftChecks(
		open
			? {
					"kf-delete": deleteMarkCommands(segment, open),
					"kf-delete-all": deleteAllMarkCommands(segment, open),
					...Object.fromEntries(
						EASING_MENU.map((p) => [
							`kf-easing-${p}`,
							markEasingCommands(segment, open, p),
						]),
					),
				}
			: {},
	);
	if (marks.length === 0) return null;
	const px = (us: number) => (us / 1e6) * pxPerSecond;

	const press = (e: ReactPointerEvent<HTMLElement>, mark: KeyframeMark) => {
		// any press on a diamond is the diamond's: the lane under it would select, seek or scroll the timeline
		e.stopPropagation();
		if (e.button !== 0) return;
		e.preventDefault();
		setPicked(mark.at_us);
		const x0 = e.clientX;
		dragGesture(
			editor,
			e,
			"키프레임 옮기기",
			(ev) => {
				const to = mark.at_us + ((ev.clientX - x0) / pxPerSecond) * 1e6;
				setDragAt({ from: mark.at_us, to });
				return moveMarkCommands(doc, segment, mark, to);
			},
			{
				far: (dx) => !locked && Math.abs(dx) >= SLOP_PX,
				cursor: "grabbing",
				onEnd: (ev, dragged) => {
					setDragAt(null);
					if (ev.type === "pointerup") {
						if (dragged) setPicked(null);
						else onSeek(segment.at_us + mark.at_us);
					}
					swallowClick();
				},
			},
		);
	};

	const shownPresets = markAt(presets?.at_us);
	const choose = (mark: KeyframeMark, easing: EasingPreset) =>
		void editor.apply(
			markEasingCommands(segment, mark, easing),
			`키프레임 곡선: ${EASING_LABELS[easing]}`,
		);
	const k = (keys: string) => keyLabel(keys, isMac());
	/** An item as the menu shows it: switched off with the daemon's reason when refused. */
	const checked = (e: MenuEntry): MenuEntry => {
		if (e.kind !== "item") return e;
		const r = checks.refusal(e.id);
		return r ? { ...e, disabled: true, reason: r.reason } : e;
	};
	// removing this diamond alone is refused but removing every keyframe of its values is not: offer that way out
	const deleteAll =
		open &&
		checks.refusal("kf-delete") !== null &&
		checks.refusal("kf-delete-all") === null &&
		deleteAllMarkCommands(segment, open).length >
			deleteMarkCommands(segment, open).length;
	const entries = (mark: KeyframeMark): MenuEntry[] =>
		(
			[
				...EASING_MENU.map(
					(p): MenuEntry => ({
						kind: "item",
						id: `kf-easing-${p}`,
						label: EASING_LABELS[p],
						checked: mark.easing === p,
					}),
				),
				{ kind: "item", id: "kf-presets-open", label: "곡선 프리셋 모두 보기" },
				{
					kind: "item",
					id: "kf-graph-toggle",
					label: graphOpen ? "값 그래프 숨기기" : "값 그래프 보기",
					shortcut: k("⌥K"),
				},
				separator,
				{ kind: "item", id: "kf-copy", label: "사본", shortcut: k("⌘C") },
				{ kind: "item", id: "kf-delete", label: "삭제", shortcut: k("⌫") },
				...(deleteAll
					? [
							{
								kind: "item",
								id: "kf-delete-all",
								label: `${mark.props.map((p) => FIELD_LABELS[p] ?? p).join(", ")} 키프레임 모두 삭제`,
							} satisfies MenuEntry,
						]
					: []),
			] satisfies MenuEntry[]
		).map(checked);
	const pick = (mark: KeyframeMark, at: At, id: string) => {
		closeMenu();
		if (id.startsWith("kf-easing-"))
			choose(mark, id.slice("kf-easing-".length) as EasingPreset);
		else if (id === "kf-presets-open")
			setPresets({ at_us: mark.at_us, x: at.x + 12, y: at.y });
		else if (id === "kf-graph-toggle") onGraph(!graphOpen);
		else if (id === "kf-copy") copied = copyMark(segment, mark);
		else if (id === "kf-delete") {
			void editor.apply(deleteMarkCommands(segment, mark), "키프레임 삭제");
			setPicked(null);
		} else if (id === "kf-delete-all") {
			void editor.apply(
				deleteAllMarkCommands(segment, mark),
				"키프레임 모두 삭제",
			);
			setPicked(null);
		}
	};
	return (
		<>
			<span className="tl-kf-row">
				{marks.map((m) => {
					const shown =
						dragAt && dragAt.from === m.at_us
							? Math.min(segment.duration_us, Math.max(0, dragAt.to))
							: m.at_us;
					return (
						<span
							key={m.at_us}
							role="img"
							className={`tl-kf is-${m.easing}${menu?.at_us === m.at_us || picked === m.at_us ? " is-open" : ""}${locked ? " is-locked" : ""}`}
							data-testid={`kf-mark-${segment.id}-${m.at_us}`}
							data-at-us={m.at_us}
							data-props={m.props.join(",")}
							data-easing={m.easing}
							data-picked={picked === m.at_us ? "true" : undefined}
							aria-label={`키프레임 ${formatSeconds(m.at_us)}: ${m.props.map((p) => FIELD_LABELS[p] ?? p).join(", ")}`}
							title={`${formatSeconds(m.at_us)} / 끌어서 옮기기, 오른쪽 클릭으로 곡선`}
							style={{ left: px(shown) }}
							onPointerDown={(e) => press(e, m)}
							onContextMenu={(e) => {
								e.preventDefault();
								e.stopPropagation();
								setPicked(m.at_us);
								if (!locked)
									setMenu({ at_us: m.at_us, x: e.clientX, y: e.clientY });
							}}
						/>
					);
				})}
			</span>
			{menu && open ? (
				<ContextMenu
					x={menu.x}
					y={menu.y}
					entries={entries(open)}
					label="키프레임"
					testId="kf-menu"
					onPick={(id) => pick(open, menu, id)}
					onClose={closeMenu}
				/>
			) : null}
			{paneVisible && presets && shownPresets
				? createPortal(
						<div
							ref={presetsRef}
							className="kf-presets"
							role="dialog"
							aria-label="곡선 프리셋"
							data-testid="kf-presets"
							style={presetsStyle}
						>
							<header className="kf-presets-head">
								<button
									type="button"
									className="kf-presets-close"
									aria-label="닫기"
									title="닫기"
									data-testid="kf-presets-close"
									onClick={closePresets}
								>
									<CloseIcon size={14} />
								</button>
								<strong>곡선 프리셋</strong>
							</header>
							<div className="kf-presets-grid">
								{EASING_GRID.map((p) => (
									<button
										type="button"
										key={p}
										className={`kf-preset${shownPresets.easing === p ? " is-on" : ""}`}
										aria-pressed={shownPresets.easing === p}
										data-testid={`kf-preset-${p}`}
										onClick={() => choose(shownPresets, p)}
									>
										<svg
											viewBox="-6 -12 52 64"
											className="kf-preset-glyph"
											aria-hidden="true"
										>
											<path className="kf-preset-rule" d="M0 0H40M0 40H40" />
											<path
												className="kf-preset-curve"
												d={easingPath(p, 40, 40)}
											/>
										</svg>
										<span>{EASING_LABELS[p]}</span>
									</button>
								))}
							</div>
						</div>,
						document.body,
					)
				: null}
		</>
	);
}
