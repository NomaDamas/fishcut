// The captions of a document with their seconds (#2865). Invented words only.
import { describe, expect, test } from "bun:test";
import {
	COMPOUND_KIND,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	SUBTITLE_TRACK_NAME,
	translatedTrackName,
} from "../templates/captions.ts";
import { captionLines, videoCaptions } from "./caption-lines.ts";

const kinds = createDefaultKinds();
const SECOND = 1_000_000;

type Word = readonly [at: number, length: number, text: string];
type Row = {
	name?: string;
	hidden?: boolean;
	off?: boolean;
	words: readonly Word[];
};

/** A document with one text track per row. */
function doc(...rows: Row[]): VideoDocument {
	const assets: VideoDocument["assets"][number][] = [];
	const tracks = rows.map((row, layer) => ({
		...createTrack({
			id: `t${layer}`,
			type: "visual",
			layer: layer + 1,
			...(row.name === undefined ? {} : { name: row.name }),
			segments: row.words.map(([at, length, text], i) => {
				const id = `${layer}-${i}`;
				assets.push(
					createAsset(kinds, { id: `a${id}`, kind: "text", props: { text } }),
				);
				const segment = createSegment(kinds, {
					id: `s${id}`,
					kind: "text",
					asset_id: `a${id}`,
					at_us: Math.round(at * SECOND),
					duration_us: Math.round(length * SECOND),
				});
				return row.off ? { ...segment, disabled: true as const } : segment;
			}),
		}),
		hidden: row.hidden === true,
	}));
	return { ...createDocument({ name: "sample" }), tracks, assets };
}

const captions = (...words: Word[]): Row => ({
	name: SUBTITLE_TRACK_NAME,
	words,
});
const texts = (of: VideoDocument) => captionLines(of).map((l) => l.text);

describe("the caption lines", () => {
	test("are the 자막 track's 조각 in order of start, each with its start and end, on one line", () => {
		expect(
			captionLines(
				doc(captions([2.5, 1, "third"], [0, 1.25, "a line\nbroken  twice"]), {
					words: [[0, 1, "a title off the track"]],
				}),
			),
		).toEqual([
			{ start_seconds: 0, end_seconds: 1.25, text: "a line broken twice" },
			{ start_seconds: 2.5, end_seconds: 3.5, text: "third" },
		]);
	});

	test("keep a repeat, a long line and more than a chat would take", () => {
		const long = "가".repeat(300);
		const many = Array.from(
			{ length: 50 },
			(_, i): Word => [i, 1, i === 0 ? long : "same"],
		);
		const got = captionLines(doc(captions(...many)));
		expect(got).toHaveLength(50);
		expect(got[0]?.text).toBe(long);
	});

	test("leave out what is not on the picture and empty text", () => {
		expect(
			texts(
				doc(
					captions([0, 1, "shown"], [1, 1, "  "]),
					{ ...captions([2, 1, "hidden"]), hidden: true },
					{ ...captions([3, 1, "off"]), off: true },
				),
			),
		).toEqual(["shown"]);
	});

	test("fall back to the other text 조각 shorter than 6 seconds only when the 자막 track says nothing", () => {
		const others: Row[] = [
			{
				words: [
					[0, 20, "a title over the whole video"],
					[1, 6, "six seconds"],
					[2, 5.999999, "just under"],
				],
			},
			{ name: translatedTrackName("en"), words: [[3, 1, "in english"]] },
		];
		expect(texts(doc(captions([0, 1, " "]), ...others))).toEqual([
			"just under",
			"in english",
		]);
		// one caption is enough, and a 자막 조각 may be long
		expect(texts(doc(captions([0, 8, "a long caption"]), ...others))).toEqual([
			"a long caption",
		]);
		expect(texts(doc())).toEqual([]);
	});

	test("hold those of a 자막 track inside a 복합 조각, at their time on the video", () => {
		const inner = doc(captions([1, 1, "inside"]), {
			words: [[0, 1, "an inner title"]],
		});
		const compound = createAsset(kinds, {
			id: "c",
			kind: COMPOUND_KIND,
			props: { duration_us: 4 * SECOND, width: 1080, height: 1920 },
		});
		const outer: Segment = createSegment(kinds, {
			id: "outer",
			kind: COMPOUND_KIND,
			asset_id: "c",
			at_us: 10 * SECOND,
			duration_us: 4 * SECOND,
			source: { in_us: 0, out_us: 4 * SECOND },
		});
		expect(
			captionLines({
				...inner,
				tracks: [
					createTrack({
						id: "main",
						type: "visual",
						layer: 1,
						segments: [outer],
					}),
				],
				assets: [
					...inner.assets,
					{ ...compound, timeline: { tracks: inner.tracks } },
				],
			}),
		).toEqual([{ start_seconds: 11, end_seconds: 12, text: "inside" }]);
	});
});

describe("the captions beside a posted video", () => {
	const made = doc(captions([0, 1, "first"]), { words: [[0, 20, "title"]] });

	test("are given while the document is within 1.5 seconds of the video's length, either way", () => {
		for (const [same, end] of [
			[20, 1],
			[21, 1.05],
			[21.5, 1.08],
			[18.5, 0.93],
		] as const)
			expect(videoCaptions(made, same)).toEqual({
				lines: [{ start_seconds: 0, end_seconds: end, text: "first" }],
				project_seconds: 20,
			});
		for (const other of [21.6, 18.4, 60])
			expect(videoCaptions(made, other)).toEqual({ none: "length_differs" });
	});

	test("are none without the video's length, whether or not the document says anything", () => {
		for (const unknown of [undefined, null, 0, -1, "20", Number.NaN])
			expect(videoCaptions(made, unknown)).toEqual({
				none: "post_length_unknown",
			});
		expect(videoCaptions(doc(), undefined)).toEqual({
			none: "post_length_unknown",
		});
	});

	// a screen opens the editor at a second on the length alone, with or without words
	test("tell the length before the words: no words is said only of a document as long as the video", () => {
		const silent = doc({ words: [[0, 20, "title"]] });
		expect(videoCaptions(silent, 60)).toEqual({ none: "length_differs" });
		expect(videoCaptions(silent, 20)).toEqual({
			none: "no_text_segments",
			project_seconds: 20,
		});
	});

	// YouTube counts a 29.1 second video as 30, and the seconds of its curve are counted on 30
	test("are in the video's seconds, the project's stretched to the length the service counts", () => {
		const short = doc(
			captions([0, 14.7, "one"], [14.7, 11.8, "two"], [26.5, 2.6, "three"]),
		);
		const read = videoCaptions(short, 30);
		if (!("lines" in read)) throw new Error(read.none);
		expect(read.project_seconds).toBe(29.1);
		expect(read.lines.at(-1)?.end_seconds).toBe(30);
		// the line under a place on the curve, as a screen reads it
		const under = (elapsed: number) => {
			const at = Math.min(elapsed * 30, 30 - 0.05);
			return read.lines.findLast(
				(line) => line.start_seconds <= at + 0.01 && line.end_seconds > at,
			)?.text;
		};
		expect([0.5, 0.9, 1].map(under)).toEqual(["one", "two", "three"]);
	});
});
