// The size a person drags an editor pane to (#1012 the timeline's height, #1663 the left panel's and the inspector's
// width): the range it may take, the clamp into that range, and the value kept with the editor's view settings
// (`view-settings.ts`). A pane with nothing kept has the size its CSS gives it. What the range is for each pane lives
// in `pages/editor/lib/panes.ts`; the splitter that changes the size is `shared/ui/Resizer`.
import { readViewSetting, writeViewSetting } from "./view-settings.ts";

/** The smallest and the largest size (px) a pane may be dragged to. When `max` is below `min`, `min` wins. */
export interface PaneLimits {
	readonly min: number;
	readonly max: number;
}

/** `size` brought into `limits`, whole pixels. */
export function clampSize(size: number, { min, max }: PaneLimits): number {
	return Math.round(Math.min(Math.max(size, min), Math.max(min, max)));
}

/** The size kept under `key` (px), or null when none is kept or the kept value is not a size. */
export function readPaneSize(key: string): number | null {
	const v = Number(readViewSetting(key));
	return Number.isFinite(v) && v > 0 ? v : null;
}

/** Keeps `size` under `key`; null forgets it, so the pane has its CSS size again. */
export function writePaneSize(key: string, size: number | null): void {
	writeViewSetting(key, size === null ? null : String(Math.round(size)));
}
