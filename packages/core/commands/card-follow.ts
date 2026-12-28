// #1953: the title card follows the line after its title line. `frame.set_title` binds the card's hold pieces and
// opening pieces to the first word of the next line (`next_line_id`, default the script's second line: the line right
// after the title line when the title line is the first). A script edit that puts another line there (`script.set`,
// `script.insert_line`) used to leave the card on the old word, so it stayed up until that word's time. This moves it,
// in the same command, so the same undo step.
//
// The `next_line_id` choice is not recorded, only the anchors are, so the intent is read from the script before the
// edit: a card that was on the first word of the first line with words after its title line followed that line, and
// follows whatever line is there now. A card that was on any other line is a chosen one and stays. A person who chose
// that line explicitly cannot be told from the default and follows too. Only the card's own pieces move: the screen
// cuts and subtitles bound to the old line stay on it.
import {
	mapSegments,
	type VideoDocument,
	type WordAnchor,
} from "../document/index.ts";
import {
	cardBinding,
	followsNextLine,
	frameTrackRoles,
} from "../templates/index.ts";
import { withMovedAnchors } from "./edit.ts";

/**
 * `after` (the script as a command changed it) with the card bound to the first word of the line right after its
 * title line, when `before` had it there. The anchors only move; the times follow the next timing command
 * (`script.estimate`, `script.set_word_times`, `speech.align`) as for every bound segment. The same object comes back
 * when nothing moves: no card, a chosen line, a card that already follows, or no line with words after the title line
 * (the anchors stay and the style check's `card_next_line` warns).
 */
export function followCardLine(
	before: VideoDocument,
	after: VideoDocument,
): VideoDocument {
	const cardTracks = new Set(
		[...frameTrackRoles(after)]
			.filter(([, role]) => role === "card")
			.map(([id]) => id),
	);
	if (cardTracks.size === 0) return after;
	const was = cardBinding(before, cardTracks);
	if (!was || !followsNextLine(was)) return after;
	const now = cardBinding(after, cardTracks);
	const to = now?.following?.words[0]?.id;
	if (!now || to === undefined || followsNextLine(now)) return after;
	const move = (a: WordAnchor | undefined): WordAnchor | undefined =>
		a?.word_id === now.word_id ? { ...a, word_id: to } : a;
	return mapSegments(after, (s, track) =>
		cardTracks.has(track.id) ? withMovedAnchors(s, move) : s,
	);
}
