// Which badged tool tabs the tab row hides, and on which side (#1737). Pure: ToolTabs measures the boxes and draws a dot
// on the chevron of each side that hides one; a badge counts as hidden when any part of it is out of the visible span.

/** A horizontal span, the row's visible part (the chevrons lie over its ends, so they are cut off already). */
export interface Span {
	left: number;
	right: number;
}

export interface BadgeBox extends Span {
	/** The name read for the tab ("검토, 열린 노트 2개"). */
	name: string;
}

/** The names of the badged tabs cut off at the start and at the end of the visible span. */
export function hiddenBadges(
	visible: Span,
	badges: readonly BadgeBox[],
): { before: string[]; after: string[] } {
	const hidden: { before: string[]; after: string[] } = {
		before: [],
		after: [],
	};
	// a pixel of slack for the fractions of a laid-out box
	for (const b of badges) {
		if (b.left < visible.left - 1) hidden.before.push(b.name);
		else if (b.right > visible.right + 1) hidden.after.push(b.name);
	}
	return hidden;
}
