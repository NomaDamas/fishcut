import { gen1 } from "./gen1.ts";
import type { DraftCodec, DraftVersion } from "./types.ts";

/** Every codec, oldest generation first. */
export const CODECS: readonly DraftCodec[] = [gen1];

export function codecFor(version: DraftVersion): DraftCodec | undefined {
	return CODECS.find((c) => c.accepts(version));
}
