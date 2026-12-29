// A video's curve in its row of the table (#2865): its own colour over 평소 in grey, both over the video's own length.
import type {
	CurvePoint,
	WatchCurve,
} from "@fishcut/core/publishing/watch-curve";
import { memo } from "react";
import { drawnPoints, linePath } from "../lib/watch.ts";
import { curveWords } from "../lib/watch-words.ts";
import s from "./SmallCurve.module.css";

export const SmallCurve = memo(function SmallCurve({
	curve,
	usual,
	tone,
}: {
	curve: WatchCurve;
	usual: readonly CurvePoint[];
	tone: string | undefined;
}) {
	return (
		<svg
			className={s.curve}
			role="img"
			aria-label={curveWords(curve)}
			width="66"
			height="26"
			viewBox="0 0 1000 1000"
			preserveAspectRatio="none"
		>
			<path
				className={s.usual}
				d={linePath(
					usual.filter((point) => point.second <= curve.seconds),
					curve.seconds,
				)}
			/>
			<path data-tone={tone} d={linePath(drawnPoints(curve), curve.seconds)} />
		</svg>
	);
});
