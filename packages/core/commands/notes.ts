// Notes (glossary 노트, #680): text at a time of the project, optionally anchored to a segment or a script line,
// open or resolved. They live in the document (`notes[]`), so they are saved with the project and every change is
// one history entry like any other edit. The rule followNoteAnchors keeps an anchored note on its anchor after
// every batch, and lets go of an anchor whose target an edit removed (the note keeps its last time). A note with
// `reference_id` sits on that reference's own time (glossary 레퍼런스, #904): it has no anchor and nothing moves it.
// A note with `end_us` covers a span (glossary 구간 노트, #904): note.add and note.set take `end_us`, note.set with
// `end_us: null` makes it a note at one time again, and an anchored span keeps its length when the anchor moves.
import {
	anchorStart,
	findAsset,
	type Note,
	type NoteAnchor,
	newId,
	REFERENCE_KIND,
	type VideoDocument,
} from "../document/index.ts";
import { defined } from "../kernel/index.ts";
import { CommandHandler, type DocumentRule } from "./command.ts";
import { without } from "./edit.ts";
import type { Params } from "./params.ts";
import {
	badParam,
	type CommandContext,
	conflict,
	fail,
	notFound,
} from "./types.ts";

function locateNote(
	doc: VideoDocument,
	id: string,
	path = "params.note_id",
): { readonly index: number; readonly note: Note } {
	const notes = doc.notes ?? [];
	const index = notes.findIndex((n) => n.id === id);
	if (index < 0) fail("not_found", path, `note "${id}" does not exist`);
	return { index, note: notes[index] as Note };
}

function setNote(doc: VideoDocument, index: number, note: Note): VideoDocument {
	return { ...doc, notes: (doc.notes ?? []).with(index, note) };
}

/** A note list with no notes is stored as no list (one form per value). */
function withNotes(doc: VideoDocument, notes: readonly Note[]): VideoDocument {
	if (notes.length > 0) return { ...doc, notes };
	return without(doc, "notes");
}

/** The anchor for a note at `at_us` on a segment or a line; fails when the target is missing or has no time. */
function anchorAt(
	doc: VideoDocument,
	target: { segment_id?: string; line_id?: string },
	at_us: number,
): NoteAnchor {
	const key = target.segment_id !== undefined ? "segment_id" : "line_id";
	const start = anchorStart(doc, target);
	if ("missing" in start)
		notFound(
			key,
			`${key === "segment_id" ? "segment" : "script line"} "${target[key]}" does not exist`,
		);
	if (start.start_us === undefined)
		conflict(
			key,
			target.segment_id !== undefined
				? `inner segment "${target.segment_id}" has no unique project time; anchor the note to its outer segment`
				: `script line "${target.line_id}" has no time yet (no aligned words, no segments bound to it); anchor the note to a segment or leave it unanchored`,
		);
	return { ...target, offset_us: at_us - start.start_us };
}

/** The reference a note sits on: it must exist, be a reference, and `at_us` (and `end_us`) must be inside it when its length is known. */
function referenceAt(
	doc: VideoDocument,
	referenceId: string,
	at_us: number,
	path = "params.reference_id",
	end_us?: number,
): void {
	const asset = findAsset(doc, referenceId);
	if (!asset) fail("not_found", path, `asset "${referenceId}" does not exist`);
	if (asset.kind !== REFERENCE_KIND)
		fail(
			"bad_params",
			path,
			`asset "${referenceId}" is a ${asset.kind}, not a ${REFERENCE_KIND}`,
		);
	const length = asset.props.duration_us;
	for (const [key, at] of Object.entries(defined({ at_us, end_us })))
		if (typeof length === "number" && at > length)
			badParam(
				key,
				`${key} ${at} is past the end of reference "${referenceId}" (${length} µs)`,
			);
}

/** A span ends after it starts (glossary 구간 노트). */
function checkSpan(at_us: number, end_us: number | undefined): void {
	if (end_us !== undefined && end_us <= at_us)
		badParam("end_us", `end_us ${end_us} must be after at_us ${at_us}`);
}

/** `end_us` of note.set: a number sets the end, null removes it (a note at one time), absent keeps it. */
function readEnd(p: Params): number | null | undefined {
	if (p.has("end_us") && p.raw("end_us") === null) return null;
	return p.optInt("end_us");
}

function readTarget(p: Params): { segment_id?: string; line_id?: string } {
	const segment_id = p.optString("segment_id");
	const line_id = p.optString("line_id");
	if (segment_id !== undefined && line_id !== undefined)
		badParam(
			"line_id",
			"a note follows one anchor: give segment_id or line_id, not both",
		);
	return defined({ segment_id, line_id });
}

export class AddNoteCommand extends CommandHandler {
	readonly type = "note.add";
	readonly description =
		"Leave a note at a time, optionally anchored to a segment or a script line (it then follows that anchor), or on a reference's own time";
	readonly params = {
		id: "Optional id",
		text: "What to look at or fix",
		at_us:
			"Timeline time in µs (with reference_id: the time on that reference)",
		end_us:
			"Optional: end of the span the note covers, after at_us on the same time (glossary 구간 노트)",
		segment_id: "Optional: the segment the note follows",
		line_id: "Optional: the script line the note follows",
		reference_id:
			"Optional: the reference asset whose own time at_us is (no segment_id or line_id then)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const id = p.optString("id") ?? newId("note");
		const text = p.string("text").trim();
		const at_us = p.int("at_us");
		const end_us = p.optInt("end_us");
		const target = readTarget(p);
		const reference_id = p.optString("reference_id");
		p.done();
		if (!text) badParam("text", "a note needs text");
		if (at_us < 0) badParam("at_us", "at_us must be >= 0");
		checkSpan(at_us, end_us);
		if ((doc.notes ?? []).some((n) => n.id === id))
			conflict("id", `note "${id}" already exists`);
		const hasTarget =
			target.segment_id !== undefined || target.line_id !== undefined;
		if (reference_id !== undefined) {
			if (hasTarget)
				badParam(
					"reference_id",
					"a note on a reference sits on the reference's time: give reference_id without segment_id or line_id",
				);
			referenceAt(doc, reference_id, at_us, undefined, end_us);
		}
		const note: Note = {
			id,
			text,
			at_us,
			...defined({
				end_us,
				anchor: hasTarget ? anchorAt(doc, target, at_us) : undefined,
				reference_id,
			}),
			author: ctx.actor,
			status: "open",
		};
		return withNotes(doc, [...(doc.notes ?? []), note]);
	}
}

export class SetNoteCommand extends CommandHandler {
	readonly type = "note.set";
	readonly description =
		"Change a note's text, time or span end (an anchored note keeps its anchor at the new offset)";
	readonly params = {
		note_id: "Note",
		text: "New text",
		at_us: "New time in µs (on the note's reference when it has one)",
		end_us:
			"New end of the span in µs, after at_us (glossary 구간 노트); null makes it a note at one time",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { index, note } = locateNote(doc, p.string("note_id"));
		const text = p.optString("text")?.trim();
		const at_us = p.optInt("at_us");
		const end = readEnd(p);
		p.done();
		if (text === "") badParam("text", "a note needs text");
		if (at_us !== undefined && at_us < 0)
			badParam("at_us", "at_us must be >= 0");
		const start = at_us ?? note.at_us;
		const end_us = end === undefined ? note.end_us : (end ?? undefined);
		checkSpan(start, end_us);
		if (
			note.reference_id !== undefined &&
			(at_us !== undefined || typeof end === "number")
		)
			referenceAt(doc, note.reference_id, start, "params.at_us", end_us);
		const anchor =
			note.anchor && at_us !== undefined
				? anchorAt(doc, without(note.anchor, "offset_us"), at_us)
				: undefined;
		return setNote(doc, index, {
			...without(note, "end_us"),
			...defined({ text, end_us, at_us, anchor }),
		});
	}
}

export class ResolveNoteCommand extends CommandHandler {
	readonly type = "note.resolve";
	readonly description =
		"Mark a note resolved, with what was done and the history entry that fixed it";
	readonly params = {
		note_id: "Note",
		text: "Optional: what was done",
		entry_id: "Optional: id of the history entry that made the fix",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const { index, note } = locateNote(doc, p.string("note_id"));
		const text = p.optString("text");
		const entry_id = p.optString("entry_id");
		p.done();
		return setNote(doc, index, {
			...note,
			status: "resolved",
			resolution: { by: ctx.actor, ...defined({ text, entry_id }) },
		});
	}
}

export class ReopenNoteCommand extends CommandHandler {
	readonly type = "note.reopen";
	readonly description = "Open a resolved note again";
	readonly params = { note_id: "Note" };

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { index, note } = locateNote(doc, p.string("note_id"));
		p.done();
		return setNote(doc, index, {
			...without(note, "resolution"),
			status: "open",
		});
	}
}

export class DeleteNoteCommand extends CommandHandler {
	readonly type = "note.delete";
	readonly description = "Delete a note";
	readonly params = { note_id: "Note" };

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { note } = locateNote(doc, p.string("note_id"));
		p.done();
		return withNotes(
			doc,
			(doc.notes ?? []).filter((n) => n !== note),
		);
	}
}

/**
 * Anchored notes follow their anchor after every batch: time = anchor start + offset (a span keeps its length). An anchor whose target
 * is gone is dropped (the note stays at its last time); a line with no time yet leaves the note where it is.
 */
export const followNoteAnchors: DocumentRule = (doc) => {
	const notes = doc.notes;
	if (!notes) return doc;
	let changed = false;
	const next = notes.map((note) => {
		if (!note.anchor) return note;
		const start = anchorStart(doc, note.anchor);
		if ("missing" in start) {
			changed = true;
			return without(note, "anchor");
		}
		if (start.start_us === undefined) return note;
		const at_us = Math.max(0, start.start_us + note.anchor.offset_us);
		if (at_us === note.at_us) return note;
		changed = true;
		// a span note keeps its length (glossary 구간 노트)
		return note.end_us === undefined
			? { ...note, at_us }
			: { ...note, at_us, end_us: at_us + (note.end_us - note.at_us) };
	});
	return changed ? { ...doc, notes: next } : doc;
};
