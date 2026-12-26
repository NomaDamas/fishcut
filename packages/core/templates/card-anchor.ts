// Where the title card is bound in the script (#1953). `frame.set_title` binds the card's pieces to two lines: the
// hold pieces run from the title line's first word to the first word of the line after it, and the opening pieces
// (카드 열림) start at that same word. Which line follows is a `next_line_id` choice (default: the script's second line,
// which is the line right after the title line when the title line is the first), but the choice is not recorded: only
// the anchors are. So the binding is read from the anchors, and the card counts as following the script when it is on
// the first word of the first line after its title line that has words. Pure: the script commands (`followCardLine`
// in ../commands) and the style check (`card_next_line`) read the same thing.
import type { ScriptLine, Segment, VideoDocument } from "../document/index.ts";

/** What the card's pieces are bound to, read from a document. */
export interface CardBinding {
	/** The line whose first word the card starts at (the title line). */
	readonly title: ScriptLine;
	/** The word the hold pieces end at and the opening pieces start at (`frame.set_title`: the next line's first word). */
	readonly word_id: string;
	/** The line that word is in; undefined when the word is gone from the script. */
	readonly next: ScriptLine | undefined;
	/**
	 * The first line after the title line that has words (a line without words has no first word to bind to): where
	 * `frame.set_title` binds the card by default, and where the script commands keep it. Undefined when there is none.
	 */
	readonly following: ScriptLine | undefined;
}

/** The segments on the frame's card tracks. */
function cardSegments(
	doc: VideoDocument,
	cardTracks: ReadonlySet<string>,
): Segment[] {
	return doc.tracks
		.filter((t) => cardTracks.has(t.id))
		.flatMap((t) => t.segments);
}

/**
 * The card's binding: the hold piece (a segment on a card track bound at its start and its end to different words,
 * both at a word's start) names the title line and the opening word. Read from the anchors and the card tracks, not
 * from segment ids, so it does not depend on the ids `frame.set_title` gives. Undefined when there is no such piece or
 * its title word is gone.
 */
export function cardBinding(
	doc: VideoDocument,
	cardTracks: ReadonlySet<string>,
): CardBinding | undefined {
	const hold = cardSegments(doc, cardTracks).find((s) => {
		const a = s.anchors;
		return (
			a?.start !== undefined &&
			a.end !== undefined &&
			a.start.edge === "start" &&
			a.end.edge === "start" &&
			a.start.word_id !== a.end.word_id
		);
	});
	const start = hold?.anchors?.start;
	const end = hold?.anchors?.end;
	if (!start || !end) return undefined;
	const lines = doc.script.lines;
	const lineOf = (word: string) =>
		lines.find((l) => l.words.some((w) => w.id === word));
	const title = lineOf(start.word_id);
	if (!title) return undefined;
	const following = lines
		.slice(lines.indexOf(title) + 1)
		.find((l) => l.words.length > 0);
	return {
		title,
		word_id: end.word_id,
		next: lineOf(end.word_id),
		following,
	};
}

/** Is the card bound to the first word of the first line with words after its title line (`frame.set_title`'s default)? */
export function followsNextLine(b: CardBinding): boolean {
	return (
		b.following !== undefined &&
		b.next === b.following &&
		b.following.words[0]?.id === b.word_id
	);
}
