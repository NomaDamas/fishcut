// The arrangement the editor shows and the pick behind it (#2471, ../lib/arrangement.ts).
import { useState } from "react";
import {
	type Arrangement,
	arrangementOf,
	readArrangementPick,
	writeArrangementPick,
} from "../lib/arrangement.ts";

export function useArrangement(
	canvas: { width: number; height: number } | undefined,
) {
	const [pick, setPick] = useState(readArrangementPick);
	return {
		pick,
		// with no document there is no grid to arrange
		arrangement: canvas ? arrangementOf(pick, canvas) : "wide",
		/** null follows the ratio again. */
		choose(next: Arrangement | null) {
			writeArrangementPick(next);
			setPick(next);
		},
	};
}
