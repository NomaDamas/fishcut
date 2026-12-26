// Ids the writer makes (goal capcut-render row 5): CapCut's own ids are uppercase UUIDs, so a node the core made
// (`seg_...`) or a copy of a shared entry gets a new uppercase UUID derived from what it came from, so writing the
// same project twice gives the same draft.
import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";

export const CAPCUT_ID =
	/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

/** A version-5 style UUID (uppercase) from a purpose word and the parts it comes from. */
export function derivedId(
	purpose: string,
	...parts: readonly string[]
): string {
	const h = createHash("sha1")
		.update(["fishcut-capcut", purpose, ...parts].join("\u0000"))
		.digest();
	h[6] = ((h[6] as number) & 0x0f) | 0x50;
	h[8] = ((h[8] as number) & 0x3f) | 0x80;
	const x = h.subarray(0, 16).toString("hex").toUpperCase();
	return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/**
 * The Fishcut project id (lowercase UUID) of an imported draft: from the draft's own id and the name of its folder.
 * CapCut's "copy" makes a draft with the same draft id as its source, so the draft id alone would give two drafts one
 * project id (`project_id_conflict` when both open in one daemon). The folder name tells copies apart, and importing
 * the same folder twice still gives the same id. The draft's own id is never changed by this.
 */
export function projectIdOf(draftId: string, folderRoot: string): string {
	return derivedId(
		"project",
		draftId,
		basename(resolve(folderRoot)),
	).toLowerCase();
}
