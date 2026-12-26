// 캡처 원본 (glossary): the full capture a picture was cut out of, read off the asset. Nothing in Fishcut makes the cut
// (the agent crops with its own tools, `scripts/tools/capture_boxes.py` only measures), so the asset says it: an agent
// that puts a crop of a page or app capture into the document gives the asset this provenance. The reader is the
// style check's `capture_run` (templates/style-check.ts). The document schema is unchanged (`params` is free JSON).
import type { Asset } from "./types.ts";

/**
 * `provenance.provider` of a picture cut out of a capture (`fishcut.capture`). `recipe_hash` is the sha256 of the cut
 * file itself (its locator's `sha256`, the same rule as `capcut.cache`), `params.capture_source` is the sha256 of the
 * full capture file the picture was cut from (a crop box and a readable path may sit beside it, nothing reads them).
 * The media bin keeps such a file like any imported file (commands/edit.ts `isImportedFile`).
 */
export const CAPTURE_PROVIDER = "fishcut.capture";

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The capture an asset was cut out of: `provenance.params.capture_source` as a lowercase sha256 (trimmed, lowercased
 * like a locator's `sha256`, which `validateDocument` holds to lowercase hex, so the full capture's own `source.sha256`
 * matches it), or undefined when the asset does not say or the value is not a sha256 (a path is not a capture id).
 */
export function captureSourceOf(asset: Asset): string | undefined {
	const given = asset.provenance?.params?.capture_source;
	if (typeof given !== "string") return undefined;
	const sha = given.trim().toLowerCase();
	return SHA256.test(sha) ? sha : undefined;
}
