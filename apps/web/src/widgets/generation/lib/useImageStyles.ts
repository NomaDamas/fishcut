import { useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { whileLive } from "@/shared/lib/while-live.ts";
import type { ImageStyleChoice } from "@/shared/ui";

/**
 * The 그림체 presets the picker lists (the daemon's list, read once when the panel opens), and the person's pick for
 * this panel (null is 자동). A list that fails to load leaves only 자동, so generation still works.
 */
export function useImageStyles(): {
	styles: ImageStyleChoice[];
	styleId: string | null;
	setStyleId(id: string | null): void;
} {
	const [styles, setStyles] = useState<ImageStyleChoice[]>([]);
	const [styleId, setStyleId] = useState<string | null>(null);
	useEffect(() => whileLive(daemon.imageStyles(), setStyles, () => {}), []);
	return { styles, styleId, setStyleId };
}
