// The words on the picture of a document (#2876), for `publish report --video`. Invented words only.
import { describe, expect, test } from "bun:test";
import {
	COMPOUND_KIND,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	PICTURE_WORD_CHARS,
	PICTURE_WORDS_MAX,
	pictureWords,
} from "./picture-words.ts";

const kinds = createDefaultKinds();
const SECOND = 1_000_000;

/** A document with one text track per list of `[start in seconds, text]`. */
function doc(
	...tracks: (readonly (readonly [number, string])[])[]
): VideoDocument {
	const base = createDocument({ name: "sample" });
	const assets: VideoDocument["assets"][number][] = [];
	const made: Track[] = tracks.map((words, layer) =>
		createTrack({
			id: `t${layer}`,
			type: "visual",
			layer: layer + 1,
			segments: words.map(([at, text], i) => {
				const id = `${layer}-${i}`;
				assets.push(
					createAsset(kinds, {
						id: `a${id}`,
						kind: "text",
						props: { text },
					}),
				);
				return createSegment(kinds, {
					id: `s${id}`,
					kind: "text",
					asset_id: `a${id}`,
					at_us: at * SECOND,
					duration_us: SECOND / 2,
				});
			}),
		}),
	);
	return { ...base, tracks: made, assets };
}

const texts = (of: VideoDocument) => pictureWords(of).lines.map((l) => l.text);

describe("the words on the picture", () => {
	test("are every track's text segments by start time, each with its start", () => {
		const got = pictureWords(
			doc(
				[
					[3, "third"],
					[0, "a title\nof two lines"],
				],
				[[1.5, "second"]],
			),
		);
		expect(got).toEqual({
			lines: [
				{ start_seconds: 0, text: "a title of two lines" },
				{ start_seconds: 1.5, text: "second" },
				{ start_seconds: 3, text: "third" },
			],
			left_out: 0,
		});
	});

	test("leave out empty text and exact repeats", () => {
		expect(
			texts(
				doc([
					[0, "same"],
					[1, "  "],
					[2, "same"],
					[3, ""],
					[4, "other"],
				]),
			),
		).toEqual(["same", "other"]);
	});

	test("leave out what is not on the picture: a hidden track, a segment turned off", () => {
		const made = doc([[0, "shown"]], [[1, "hidden"]], [[2, "off"]]);
		const [first, second, third] = made.tracks;
		if (!first || !second || !third) throw new Error("three tracks");
		expect(
			texts({
				...made,
				tracks: [
					first,
					{ ...second, hidden: true },
					{
						...third,
						segments: third.segments.map((s) => ({
							...s,
							disabled: true as const,
						})),
					},
				],
			}),
		).toEqual(["shown"]);
	});

	test("hold those inside a 복합 조각, at their time on the video", () => {
		const inner = doc([[1, "inside"]]);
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
			pictureWords({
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
			}).lines,
		).toEqual([{ start_seconds: 11, text: "inside" }]);
	});

	test("are capped in count and length, and say how many were left out", () => {
		const many = Array.from(
			{ length: PICTURE_WORDS_MAX + 7 },
			(_, i) => [i, `line ${i}`] as const,
		);
		const got = pictureWords(doc(many));
		expect(got.lines).toHaveLength(PICTURE_WORDS_MAX);
		expect(got.lines[0]?.text).toBe("line 0");
		expect(got.left_out).toBe(7);

		const [long] = texts(doc([[0, "가".repeat(PICTURE_WORD_CHARS + 50)]]));
		expect(Array.from(long ?? "")).toHaveLength(PICTURE_WORD_CHARS);
		expect(long?.endsWith("...")).toBe(true);
	});

	test("are none for a document without text segments", () => {
		expect(pictureWords(createDocument({ name: "empty" }))).toEqual({
			lines: [],
			left_out: 0,
		});
	});
});
