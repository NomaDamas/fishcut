// The captions of a video with the seconds each one stands (#2865), for a screen that shows what was on the picture at a
// second of the posted video. A read of the document only. picture-words.ts gives a chat what a video says, a start and
// no repeats; here every 조각 stays with its end, so that any second finds its line.
import {
	findAsset,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { documentDuration } from "../document/query.ts";
import { expandCompounds } from "../planner/compound.ts";
import { SUBTITLE_TRACK_NAME } from "../templates/captions.ts";

/** A text 조각 off the 자막 track this long or longer stands for more than a caption does (a title, a banner). */
const OTHER_TEXT_MAX_US = 6_000_000;
/**
 * How far the document's length may be from the posted video's and still be that video: a service counts in whole
 * seconds, and YouTube rounds up.
 */
const LENGTH_SLACK_US = 1_500_000;

export type CaptionLine = {
	start_seconds: number;
	end_seconds: number;
	text: string;
};

/**
 * What is said about one post's captions: the lines of the project it was published from, or why there are none.
 * `lines` and `no_text_segments` both mean that the document is as long as the video, within what a service rounds;
 * `no_text_segments` then says it has no line to show. A line's seconds are the video's: a service counts a length in
 * whole seconds (YouTube makes 29.1 into 30) and the seconds of its curve are counted on that length, so the project's are
 * stretched to it. `project_seconds` is the document's own length, which turns a second of the video back into one of the
 * project. The two names about the project mean what they mean in the report's `PostPictureWords`.
 */
export type PostCaptions =
	| { lines: CaptionLine[]; project_seconds: number }
	| { none: "no_text_segments"; project_seconds: number }
	| {
			none:
				| "not_published_from_a_fishcut_project"
				| "project_unreadable"
				| "post_length_unknown"
				| "length_differs";
	  };

const seconds = (us: number) => Math.round(us / 10_000) / 100;

/**
 * The words of the drawn text 조각 of `tracks` shorter than `under`, each on one line, in order of start, their seconds
 * `stretch` times the document's.
 */
function linesOf(
	doc: VideoDocument,
	tracks: readonly Track[],
	under: number,
	stretch: number,
): CaptionLine[] {
	return tracks
		.flatMap((track) => track.segments)
		.filter((segment) => !segment.disabled && segment.duration_us < under)
		.sort((a, b) => a.at_us - b.at_us)
		.flatMap((segment) => {
			const asset = findAsset(doc, segment.asset_id);
			if (asset?.kind !== "text" || typeof asset.props.text !== "string")
				return [];
			const text = asset.props.text.replace(/\s+/g, " ").trim();
			if (!text) return [];
			return {
				start_seconds: seconds(segment.at_us * stretch),
				end_seconds: seconds((segment.at_us + segment.duration_us) * stretch),
				text,
			};
		});
}

/**
 * The lines of the 자막 track, 복합 조각 included; a hidden track and a 조각 turned off are not drawn and give none. A
 * document whose 자막 track says nothing gives its other short text 조각 instead. Their seconds are the document's times
 * `stretch`.
 */
export function captionLines(doc: VideoDocument, stretch = 1): CaptionLine[] {
	const drawn = expandCompounds(doc).tracks.filter((track) => !track.hidden);
	const subtitle = (track: Track) => track.name === SUBTITLE_TRACK_NAME;
	const lines = linesOf(
		doc,
		drawn.filter(subtitle),
		Number.POSITIVE_INFINITY,
		stretch,
	);
	if (lines.length) return lines;
	return linesOf(
		doc,
		drawn.filter((track) => !subtitle(track)),
		OTHER_TEXT_MAX_US,
		stretch,
	);
}

/**
 * The captions to show beside a video `videoSeconds` long: none when the video's length is not known, when the document
 * has another length now and its seconds are no longer the video's, or when it says nothing. The length is looked at
 * first: a screen offers to open the editor at a second on it, with or without words (#2865).
 */
export function videoCaptions(
	doc: VideoDocument,
	videoSeconds: unknown,
): PostCaptions {
	if (typeof videoSeconds !== "number" || !(videoSeconds > 0))
		return { none: "post_length_unknown" };
	const length = documentDuration(doc);
	const video = videoSeconds * 1_000_000;
	if (Math.abs(length - video) > LENGTH_SLACK_US)
		return { none: "length_differs" };
	const project_seconds = seconds(length);
	// a document of no length has no 조각 to stretch
	const lines = captionLines(doc, video / length);
	if (!lines.length) return { none: "no_text_segments", project_seconds };
	return { lines, project_seconds };
}
