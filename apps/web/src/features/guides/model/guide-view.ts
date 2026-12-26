// How this device shows the 안내선 and the 미리보기 격자 (glossary, #2595): the 눈금자, whether the lines show, hold still
// and pull, and the line picked now. The lines themselves are the document's (core document/guides.ts); none of this
// is, so it makes no history entry and an agent reads the lines whatever is set here.
import { GRID_PRESETS, type GridPreset } from "@fishcut/core/document";
import { readViewSetting, Store, writeViewSetting } from "@/shared/lib";

export const GUIDE_VIEW_KEY = "fishcut.guide-view";
/** Where #2499 kept the last grid picked on this device, before the grid was the document's. */
const BEFORE_KEY = "fishcut.preview-view";

export interface GuideView {
	readonly ruler: boolean;
	/** The placed 안내선 show. */
	readonly guides: boolean;
	/** They cannot be grabbed, so a press reaches the 조각 under them; the 여백 손잡이 of the grid go too. */
	readonly locked: boolean;
	/** A dragged 조각 sticks to the lines that show and to the picture's middle. */
	readonly snap: boolean;
	/** The document's grid shows. */
	readonly grid: boolean;
	/** What ⌘' puts into a document that has no grid. */
	readonly lastGrid: GridPreset;
}

const FIRST: GuideView = {
	ruler: false,
	guides: true,
	locked: false,
	snap: true,
	grid: true,
	lastGrid: "thirds",
};

function read(saved: string | null): { [key: string]: unknown } {
	try {
		const value: unknown = JSON.parse(saved ?? "");
		if (value && typeof value === "object")
			return value as { [key: string]: unknown };
	} catch {
		// nothing saved, or not ours
	}
	return {};
}

/** The saved text read back; anything missing or unknown is the first choice. `before` is what #2499 saved. */
export function parseGuideView(
	saved: string | null,
	before: string | null = null,
): GuideView {
	const value = read(saved);
	const on = (key: "ruler" | "guides" | "locked" | "snap" | "grid") =>
		typeof value[key] === "boolean" ? value[key] : FIRST[key];
	const last = value.lastGrid ?? read(before).lastGrid;
	return {
		ruler: on("ruler"),
		guides: on("guides"),
		locked: on("locked"),
		snap: on("snap"),
		grid: on("grid"),
		lastGrid: GRID_PRESETS.find((id) => id === last) ?? FIRST.lastGrid,
	};
}

export const guideView = new Store<GuideView>(
	parseGuideView(readViewSetting(GUIDE_VIEW_KEY), readViewSetting(BEFORE_KEY)),
);

export function setGuideView(next: Partial<GuideView>): void {
	guideView.set((now) => ({ ...now, ...next }));
	writeViewSetting(GUIDE_VIEW_KEY, JSON.stringify(guideView.get()));
}

/** The 안내선 picked now: drawn thicker with its value, and marked in the 속성 list. Not saved. */
export const pickedGuide = new Store<string | null>(null);

export const GRID_NAMES: { readonly [id in GridPreset]: string } = {
	thirds: "3등분",
	center: "중앙선",
	square: "정사각",
};
