// The words on the picture of a video (#2876): what its text segments (글자 조각, 자막 among them) say, for a reader of
// `publish report --video`. A read of the document only. They are someone's words about a video, so data to a reader.
import { findAsset, type VideoDocument } from "../document/index.ts";
import { expandCompounds } from "../planner/compound.ts";

/** Lines one document gives at most; a narrated video's captions alone can be more than a chat's answer holds. */
export const PICTURE_WORDS_MAX = 40;
/** Characters one line holds at most, the mark of a cut one among them. */
export const PICTURE_WORD_CHARS = 120;

export type PictureWord = { start_seconds: number; text: string };
export type PictureWords = {
	/** By start time. */
	lines: PictureWord[];
	/** How many more lines the document holds. */
	left_out: number;
};
/**
 * What the report says about one post's words: the lines of the project it was published from as that document is now,
 * the post of the same answer that already gave the same lines, or why there are none.
 */
export type PostPictureWords =
	| { lines: PictureWord[]; left_out?: number }
	| { same_as: string }
	| {
			none:
				| "not_published_from_a_fishcut_project"
				| "project_unreadable"
				| "no_text_segments";
	  };

const clipped = (text: string): string => {
	const chars = Array.from(text);
	return chars.length > PICTURE_WORD_CHARS
		? `${chars.slice(0, PICTURE_WORD_CHARS - 3).join("")}...`
		: text;
};

/**
 * The words of every text segment that is drawn (not on a hidden track, not turned off), 복합 조각 included, each on
 * one line. An empty text and an exact repeat of an earlier one are left out without being counted.
 */
export function pictureWords(doc: VideoDocument): PictureWords {
	const found: { at_us: number; text: string }[] = [];
	for (const track of expandCompounds(doc).tracks) {
		if (track.hidden) continue;
		for (const segment of track.segments) {
			if (segment.disabled) continue;
			const asset = findAsset(doc, segment.asset_id);
			if (asset?.kind !== "text" || typeof asset.props.text !== "string")
				continue;
			const text = asset.props.text.replace(/\s+/g, " ").trim();
			if (text) found.push({ at_us: segment.at_us, text });
		}
	}
	const said = new Set<string>();
	const lines: PictureWord[] = [];
	let left_out = 0;
	for (const { at_us, text } of found.sort((a, b) => a.at_us - b.at_us)) {
		if (said.has(text)) continue;
		said.add(text);
		if (lines.length === PICTURE_WORDS_MAX) left_out++;
		else
			lines.push({
				start_seconds: Math.round(at_us / 10_000) / 100,
				text: clipped(text),
			});
	}
	return { lines, left_out };
}
