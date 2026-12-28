import { useEffect } from "react";
import { whileLive } from "@/shared/lib/while-live.ts";
import { daemon, type ModelSummary } from "./daemon.ts";

/**
 * Populate one picker's list, again for each new `revision` (a model was fetched). An older request must not replace a
 * newer capability's models.
 */
export function useLoadModels(
	capability: string,
	setModels: (models: ModelSummary[]) => void,
	revision = 0,
): void {
	useEffect(
		() =>
			whileLive(
				revision ? daemon.refreshModels(capability) : daemon.models(capability),
				setModels,
				() => setModels([]),
			),
		[capability, setModels, revision],
	);
}
