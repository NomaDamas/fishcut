// The editor's resizable panes (#1012 the timeline's height, #1663 the left panel's and the inspector's width, #2471 the
// tall arrangement's preview, #2498 the AI 작업실's column): the key each size is kept under and the range it may be
// dragged to. The one owner of these numbers. `EditorPage` hands the ranges to the splitters (`shared/ui/Resizer`) and
// `paneVars` hands the ones the stylesheet needs to the grid of panels, so `app/styles/editor-shell.css` keeps only each
// pane's default size (what it has until a person drags it).
import type { PaneLimits } from "@/shared/lib";

/** The narrowest the preview column may get (px). At the desktop window's smallest width (960) the islands' margins and
 *  gaps (#1728) leave the columns 932: the default panels (300 and 268) leave the preview 364, and a panel dragged wide
 *  gives way there so that this minimum holds. */
export const PLAYER_MIN = 300;

export const PANES = {
	left: { storageKey: "fishcut.left-width", min: 280, maxShare: 0.5 },
	right: { storageKey: "fishcut.right-width", min: 240, maxShare: 0.4 },
	timeline: { storageKey: "fishcut.timeline-height", min: 160, maxShare: 0.75 },
} as const;

// The AI 작업실's column beside the toolbar and the panels (#2498). Reserve both side-panel minima and the preview, plus
// space for margins and splitters.
export const EDITOR_AI_PANE = {
	storageKey: "fishcut.editor-ai-width",
	min: 300,
	max: 520,
	workMin: PANES.left.min + PLAYER_MIN + PANES.right.min + 40,
} as const;

export function editorAiLimits(width: number): PaneLimits {
	return {
		min: EDITOR_AI_PANE.min,
		max: Math.max(
			EDITOR_AI_PANE.min,
			Math.min(EDITOR_AI_PANE.max, width - EDITOR_AI_PANE.workMin),
		),
	};
}

/** The tall arrangement's preview column has its own width (#2471): the wide one's is what the other columns leave. */
export const TALL_PREVIEW = {
	storageKey: "fishcut.tall-preview-width",
} as const;

/** What stands above and under the picture in the preview column (px), as preview.css draws it: the head, the area's
 *  padding and the playbar, which takes two lines in a column narrower than `playbarWrapsBelow`. */
const PREVIEW_CHROME = {
	head: 42,
	padding: 12,
	playbar: 44,
	playbarWrapped: 69,
	playbarWrapsBelow: 399,
} as const;

/** The narrowest column whose picture is as tall as fits: `widthIn` is what it needs with this much height between the
 *  head and the playbar. Worked out from the height alone, so the playbar wrapping cannot change the answer it came from. */
function fittingWidth(height: number, widthIn: (room: number) => number) {
	const { head, playbar, playbarWrapped, playbarWrapsBelow } = PREVIEW_CHROME;
	const oneLine = widthIn(height - head - playbar);
	return Math.max(
		PLAYER_MIN,
		oneLine >= playbarWrapsBelow
			? oneLine
			: widthIn(height - head - playbarWrapped),
	);
}

/**
 * The tall arrangement's default preview column: just wide enough for a picture of `ratio` (width over height) at the
 * column's full height.
 */
export function tallPreviewWidth(height: number, ratio: number): number {
	const { padding } = PREVIEW_CHROME;
	return fittingWidth(
		height,
		(room) => Math.ceil(Math.max(0, room - 2 * padding) * ratio) + 2 * padding,
	);
}

/** 같이 보기 (#2543, #2991): what stands around its pictures (px). The stylesheets that draw them (Beside.module.css and
 *  Preview.module.css) read these from `besideLayout`'s `vars`. */
const BESIDE = {
	top: 8,
	bottom: 6,
	/** The line with the name over a picture, and the bar and the time under a reference's. */
	head: 26,
	foot: 40,
	gap: 10,
	rowGap: 8,
} as const;

export interface BesideLayout {
	/** The tall arrangement's preview column: just wide enough for all the pictures. */
	readonly width: number;
	readonly vars: Record<string, string>;
}

/**
 * How the references and the video share the preview. In one row they are all one size. `stacked` (안 B of #2991): the
 * video is as tall as fits and the references stand two high beside it, each as wide as fills its height but at most
 * half as wide as the video, so that a wide one does not take the video's place. Where a wide video leaves too little
 * width for that, a reference keeps a third of the video's.
 */
export function besideLayout(
	height: number,
	ratio: number,
	referenceRatios: readonly number[],
	stacked: boolean,
): BesideLayout {
	const { top, bottom, head, foot, gap, rowGap } = BESIDE;
	const count = referenceRatios.length;
	const columns = stacked ? Math.ceil(count / 2) : count;
	const widths = (room: number) => {
		const tall = Math.max(0, room - top - bottom);
		if (!stacked) {
			const picture = Math.max(0, tall - head - foot);
			const all = referenceRatios.reduce((sum, r) => sum + r, 0);
			return { video: picture * ratio, references: picture * all };
		}
		const video = Math.max(0, tall - head) * ratio;
		const picture = Math.max(0, (tall - rowGap) / 2 - head - foot);
		const widest = Math.max(...referenceRatios);
		return {
			video,
			references: columns * Math.min(picture * widest, video / 2),
		};
	};
	const share = widths(height - PREVIEW_CHROME.head - PREVIEW_CHROME.playbar);
	return {
		width: fittingWidth(height, (room) => {
			const { video, references } = widths(room);
			return (
				Math.ceil(video + references) +
				columns * gap +
				2 * PREVIEW_CHROME.padding
			);
		}),
		vars: {
			"--beside-padding": `${top}px ${PREVIEW_CHROME.padding}px ${bottom}px`,
			"--beside-gap": `${gap}px`,
			"--beside-row-gap": `${rowGap}px`,
			"--beside-head": `${head}px`,
			"--beside-foot": `${foot}px`,
			"--beside-columns": String(columns),
			// in a row every picture has the same room; stacked, the room goes by the widths that fill the height
			"--beside-references": String(
				stacked
					? Math.max(share.references, (columns * share.video) / 3)
					: count,
			),
			// no wider than its pictures: what is over goes to the video
			"--beside-references-max": stacked
				? `${share.references + (columns - 1) * gap}px`
				: "none",
			"--beside-video": String(stacked ? share.video : 1),
			// a row's pictures are one size, so the video leaves the room of the bars under the references
			"--beside-video-foot": stacked ? "0px" : `${foot}px`,
		},
	};
}

/** The tall preview's width range: `row` is the room the columns share and `others` the minimums of the columns beside it. */
export function tallPreviewLimits(row: number, others: number): PaneLimits {
	return { min: PLAYER_MIN, max: Math.max(PLAYER_MIN, row - others) };
}

export type SidePane = "left" | "right";

/**
 * A side panel's width range. `row` is the room the row's columns share (the row of panels less the gaps between its
 * islands) and `other` the width the panel on the other side has now (0 when it is folded away): the preview keeps at
 * least `keep` of what they leave. The stylesheet reads the same numbers (`paneVars`), so a width kept for a wider
 * window shrinks into this range when the window does.
 */
export function sideLimits(
	pane: SidePane,
	row: number,
	other: number,
	{ keep = PLAYER_MIN }: { keep?: number } = {},
): PaneLimits {
	const { min, maxShare } = PANES[pane];
	return {
		min,
		max: Math.max(min, Math.min(row * maxShare, row - other - keep)),
	};
}

/** The timeline's height range: as tall as a share of the window. */
export function timelineLimits(windowHeight: number): PaneLimits {
	const { min, maxShare } = PANES.timeline;
	return { min, max: windowHeight * maxShare };
}

/** The limits the grid of panels' stylesheet reads, as custom properties for its `style`. */
export function paneVars(): Record<string, string> {
	return {
		"--player-min": `${PLAYER_MIN}px`,
		"--left-min": `${PANES.left.min}px`,
		"--left-max": `${PANES.left.maxShare * 100}%`,
		"--right-min": `${PANES.right.min}px`,
		"--right-max": `${PANES.right.maxShare * 100}%`,
		"--timeline-max": `${PANES.timeline.maxShare * 100}dvh`,
	};
}
