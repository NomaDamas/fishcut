// JSON in and out. Keys are written sorted so the same document always gives the same bytes and hash.
import { canonicalJson, sortKeys } from "../kernel/index.ts";
import {
	clearInvalidBackdrops,
	isInvalidBackdropReference,
} from "./backdrop-repair.ts";
import { ErrorSink, type ValidationError } from "./errors.ts";
import type { KindLookup } from "./kind-contract.ts";
import { DOCUMENT_VERSION, type VideoDocument } from "./types.ts";
import { isPlainObject, validateDocument } from "./validate.ts";

/** sha256 hex of the canonical JSON. Equal documents give equal hashes (undo returns to the same hash). */
export function hashDocument(doc: VideoDocument): string {
	return new Bun.CryptoHasher("sha256")
		.update(canonicalJson(doc))
		.digest("hex");
}

/** File form: key-sorted, two-space indented, trailing newline. */
export function serializeDocument(doc: VideoDocument): string {
	return `${JSON.stringify(sortKeys(doc), null, 2)}\n`;
}

export type ParseResult =
	| {
			readonly ok: true;
			readonly doc: VideoDocument;
			/** Old editors could delete a backdrop still used by a segment. */
			readonly repaired_backdrops?: true;
	  }
	| { readonly ok: false; readonly errors: readonly ValidationError[] };

interface ParseOptions {
	readonly kinds: KindLookup;
}

/** Parse, check the version, then validate. Never returns an invalid document. */
export function parseDocument(
	text: string,
	options: ParseOptions,
): ParseResult {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		const sink = new ErrorSink();
		sink.add(
			"",
			"bad_json",
			error instanceof Error ? error.message : String(error),
		);
		return { ok: false, errors: sink.errors };
	}
	return readDocument(raw, options);
}

/**
 * The one refusal of a document saved at another version, before validation so it is the only error. Fishcut reads
 * only the current version: an older document is not upgraded (decision 2026-12-19, #1973), a newer one needs a newer
 * Fishcut.
 */
function versionRefusal(raw: unknown): ValidationError[] {
	const sink = new ErrorSink();
	const version = isPlainObject(raw) ? raw.version : undefined;
	if (!isPlainObject(raw))
		sink.add("", "bad_type", "document must be an object");
	else if (
		typeof version !== "number" ||
		!Number.isSafeInteger(version) ||
		version < 1
	)
		sink.add("version", "version", "version must be a positive integer");
	else if (version > DOCUMENT_VERSION)
		sink.add(
			"version",
			"version",
			`document version ${version} is newer than this build (${DOCUMENT_VERSION}); update Fishcut`,
		);
	else if (version < DOCUMENT_VERSION)
		sink.add(
			"version",
			"version",
			`document version ${version} is older than this build (${DOCUMENT_VERSION}); Fishcut no longer opens documents saved before version ${DOCUMENT_VERSION}`,
		);
	return sink.errors;
}

/** Check the version and validate a document already decoded from JSON, including a saved history snapshot. */
export function readDocument(raw: unknown, options: ParseOptions): ParseResult {
	const refused = versionRefusal(raw);
	if (refused.length > 0) return { ok: false, errors: refused };
	const kinds = options.kinds;
	const errors = validateDocument(raw, kinds);
	if (errors.length === 0) return { ok: true, doc: raw as VideoDocument };
	// Only this historical inconsistency is repairable. All document shapes and primary refs have passed.
	if (!errors.every(isInvalidBackdropReference)) return { ok: false, errors };
	const repaired = clearInvalidBackdrops(raw as VideoDocument);
	const remaining = validateDocument(repaired, kinds);
	if (remaining.length) return { ok: false, errors: remaining };
	return { ok: true, doc: repaired, repaired_backdrops: true };
}
