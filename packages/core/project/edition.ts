// 새 판 (glossary 새 판, #2673): the same video as a new project, to change and post again. Unlike a language version,
// nothing of the video is taken out. This is the pure half: what the new document says and what it is called. The
// daemon copies the folder (apps/server/src/edition.ts).
import { hashDocument, type VideoDocument } from "../document/index.ts";

export class EditionError extends Error {
	constructor(
		readonly code: "edition_empty" | "edition_content_in_capcut",
		message: string,
	) {
		super(message);
		this.name = "EditionError";
	}
}

export interface EditionOptions {
	readonly name: string;
	/** New document id (default a fresh UUID). */
	readonly id?: string;
	/** Where the source lives and which revision it is, recorded in derived_from. */
	readonly source: { readonly path: string; readonly revision: number };
}

/**
 * The document of a new edition of `doc`: a new id and name, `derived_from` for this source, and no draft links (a CapCut
 * draft belongs to the project it was made from). Everything else is the source's. Throws EditionError.
 */
export function deriveEdition(
	doc: VideoDocument,
	options: EditionOptions,
): VideoDocument {
	if (!doc.tracks.some((t) => t.segments.length > 0))
		throw doc.draft_links?.length
			? new EditionError(
					"edition_content_in_capcut",
					"this project has no 조각: its video is in a CapCut draft, which is not copied yet. Duplicate the draft in CapCut and change the copy there",
				)
			: new EditionError(
					"edition_empty",
					"this project has no 조각 to copy; put the video on its timeline first, or make the edition from the project that holds it",
				);
	const { draft_links: _links, derived_from: _from, ...rest } = doc;
	return {
		...rest,
		id: options.id ?? crypto.randomUUID(),
		name: options.name,
		derived_from: {
			document_id: doc.id,
			path: options.source.path,
			revision: options.source.revision,
			document_hash: hashDocument(doc),
			...(doc.language !== undefined ? { language: doc.language } : {}),
		},
	};
}

/** The end an edition's own name has, so that an edition of an edition counts on instead of saying it twice. */
const EDITION_END = / 새 판(?: \d+)?$/u;

/** `<source> 새 판`, then `<source> 새 판 2` and on: the first one that no project in `taken` has. */
export function editionName(
	source: string,
	taken: ReadonlySet<string>,
): string {
	const first = `${source.replace(EDITION_END, "")} 새 판`;
	let name = first;
	for (let n = 2; taken.has(name); n++) name = `${first} ${n}`;
	return name;
}
