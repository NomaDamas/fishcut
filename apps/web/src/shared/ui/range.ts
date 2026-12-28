// What a `.insp-range` slider (styles.css, CapCut식 2px line, #1731) needs to draw its filled part: `--at` and
// `--origin`, each 0..1 along the track. The filled part runs from the origin to the thumb, so a slider that starts at
// a value in the middle (0 on the 조정 and 회전 sliders, #1747) and one that starts at the left end are the same rule.
import type { CSSProperties } from "react";

/** The two properties for a slider at `value` between `min` and `max`; `origin` defaults to the left end. */
export function rangeFill(
	value: number,
	min: number,
	max: number,
	origin: number = min,
): CSSProperties {
	const along = (v: number) =>
		max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0;
	return { "--at": along(value), "--origin": along(origin) } as CSSProperties;
}
