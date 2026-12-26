// F6 and Shift+F6 walk the editor's visible regions (#1739): the toolbar, the left panel, the preview, the inspector,
// the timeline and the AI 작업실. The keyboard reached the timeline only at the fiftieth Tab, and a person in a field
// could not leave it without walking on. The focus lands on the region itself, a container that takes the focus by code only
// (`tabindex="-1"`), so the Tab order is what it was: the next Tab goes to the first control inside that region. The
// settings dialog lists the keys from `shared/lib/shortcuts.ts`; regions.test.ts keeps the two in step.

/** The part of a keyboard event the match reads. */
export interface RegionKeyEvent {
	readonly key: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
}

/** 1 for F6 (the next region), -1 for Shift+F6 (the previous one), null for any other press. */
export function regionStepOf(e: RegionKeyEvent): 1 | -1 | null {
	if (e.key !== "F6" || e.metaKey || e.ctrlKey || e.altKey) return null;
	return e.shiftKey ? -1 : 1;
}

export interface Region {
	readonly id:
		| "toolbar"
		| "left"
		| "preview"
		| "inspector"
		| "timeline"
		| "assistant";
	/** The name the shortcut table and the tests use. */
	readonly name: string;
	/** What the region holds: a focus inside it is in the region. */
	readonly within: string;
	/** What takes the focus: the region's own container. */
	readonly target: string;
}

/**
 * The regions in the order F6 walks them, which is the DOM order (the same in both arrangements, #2471; in 세로 the 속성
 * panel is drawn left of the preview it follows here). The first four are the page's own islands; the target is the
 * widget's own root where it already takes the focus by code (the inspector, the timeline).
 */
export const REGIONS: readonly Region[] = [
	{
		id: "toolbar",
		name: "툴바",
		within: ".editor-topbar",
		target: ".editor-topbar",
	},
	{
		id: "left",
		name: "왼쪽 패널",
		within: ".workspace-left",
		target: ".workspace-left",
	},
	{
		id: "preview",
		name: "미리보기",
		within: ".workspace-canvas",
		target: ".workspace-canvas .preview",
	},
	{
		id: "inspector",
		name: "속성",
		within: ".workspace-right",
		target: ".workspace-right .inspector",
	},
	{
		id: "timeline",
		name: "타임라인",
		within: ".workspace-timeline",
		target: ".workspace-timeline .timeline",
	},
	{
		id: "assistant",
		name: "AI 작업실",
		within: ".editor-ai-column",
		target: ".editor-ai-column #ai-dock",
	},
];

/**
 * The index of the region a step lands on, or null when none is shown (a folded panel is not). `at` is where the focus
 * is: the index of the region it is in, or, when it is in none of them, the region before it (a step of 1) or after
 * it (a step of -1), so -1 and `shown.length` are the two ends. The walk wraps around.
 */
export function nextRegion(
	shown: readonly boolean[],
	at: number,
	step: 1 | -1,
): number | null {
	const n = shown.length;
	for (let i = 1; i <= n; i++) {
		const k = (((at + step * i) % n) + n) % n;
		if (shown[k]) return k;
	}
	return null;
}

/**
 * The mark on the region F6 put the focus on. The ring is for that focus only: a click on a bare spot of a panel
 * focuses the same container, and the first key after it (Space, to play) would turn `:focus-visible` on there.
 */
export const REGION_MARK = "data-region-focus";

/** A blur ends the mark, wherever the focus goes next. */
function clearMark(e: Event) {
	(e.currentTarget as HTMLElement).removeAttribute(REGION_MARK);
}

/** Whether a region can take the focus now: its container is drawn (not folded, not under a hidden panel). */
function isShown(el: HTMLElement | null): el is HTMLElement {
	// AiDockColumn keeps the closed dock mounted during its exit transition. Its column is `inert` while
	// closed, but it still has a layout rect, so a closed AI dock must not win the region walk.
	return !!el && !el.closest("[inert]") && el.getClientRects().length > 0;
}

/**
 * Moves the focus to the next region (step 1) or the previous one (-1) and returns it, or null when no region is
 * shown. From a focus outside every region (a side panel's width handle, the page itself) it goes to the nearest region in that
 * direction in the page's order.
 */
export function moveRegionFocus(
	step: 1 | -1,
	root: Document = document,
): Region | null {
	const targets = REGIONS.map((r) => root.querySelector<HTMLElement>(r.target));
	const shown = targets.map(isShown);
	const active = root.activeElement;
	let at = step > 0 ? -1 : REGIONS.length;
	if (active && active !== root.body) {
		const inside = REGIONS.findIndex((r) =>
			root.querySelector(r.within)?.contains(active),
		);
		if (inside >= 0) at = inside;
		else
			REGIONS.forEach((r, i) => {
				const box = root.querySelector(r.within);
				if (!box) return;
				const where = active.compareDocumentPosition(box);
				// forward: `at` is the last region before the focus; backward: the first region after it
				if (step < 0 && where & Node.DOCUMENT_POSITION_FOLLOWING && i < at)
					at = i;
				if (step > 0 && where & Node.DOCUMENT_POSITION_PRECEDING && i > at)
					at = i;
			});
	}
	const to = nextRegion(shown, at, step);
	if (to === null) return null;
	const target = targets[to];
	if (target) {
		target.setAttribute(REGION_MARK, "");
		target.addEventListener("blur", clearMark, { once: true });
		target.focus();
	}
	return REGIONS[to] ?? null;
}
