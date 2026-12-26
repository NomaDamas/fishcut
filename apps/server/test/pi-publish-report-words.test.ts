// The words on the picture in a chat's `publish report --video` answer (#2876): kept within the answer's limit, and
// cleaned as the answer's other text is. Invented words only.
import { expect, test } from "bun:test";
import {
	publishReportAnswer,
	REPORT_ANSWER_CHARS,
} from "../src/pi-publish-report.ts";

const same = (text: string, limit: number) => text.slice(0, limit);
type Words = {
	lines?: { start_seconds: number; text: string }[];
	left_out?: number;
	same_as?: string;
};
type Answer = {
	video: {
		posts: {
			id: string;
			picture_words: Words;
			observations: unknown[];
			observations_total?: number;
		}[];
	};
};

const lines = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		start_seconds: i,
		text: `${i} ${"a long line of words ".repeat(5)}`,
	}));
const post = (n: number, words: Words, readings = 0) => ({
	id: `instagram:v${n}`,
	picture_words: words,
	observations: Array.from({ length: readings }, () => ({
		at: "2026-06-01T00:00:00.000Z",
		numbers: { views: 1, likes: 2, comments: 3 },
	})),
});
const told = (posts: unknown[], clean = same) =>
	publishReportAnswer(
		{ video: { id: "instagram:v1", posts } },
		clean,
	) as unknown as Answer;

test("words that would not fit lose their last lines and say how many", () => {
	const got = told(
		[1, 2, 3].map((n) => post(n, { lines: lines(40), left_out: 2 }, 30)),
	);
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
	for (const { picture_words } of got.video.posts) {
		const kept = picture_words.lines?.length ?? 0;
		expect(kept).toBeGreaterThan(0);
		expect(kept).toBeLessThan(40);
		// what it said was left out before, and what was cut here
		expect(picture_words.left_out).toBe(2 + 40 - kept);
		expect(picture_words.lines?.[0]?.start_seconds).toBe(0);
	}
});

test("words that fit are left whole when the readings are what is too long", () => {
	const got = told(
		[1, 2, 3].map((n) =>
			post(
				n,
				n === 1 ? { lines: lines(30) } : { same_as: "instagram:v1" },
				200,
			),
		),
	);
	expect(JSON.stringify(got).length).toBeLessThanOrEqual(REPORT_ANSWER_CHARS);
	expect(got.video.posts[0]?.picture_words.lines).toHaveLength(30);
	expect(got.video.posts[0]?.observations_total).toBe(200);
});

test("the words go through the cleaner of the answer's text, and the post named stays whole", () => {
	const masking = (text: string) => text.replace(/\d{13,}/g, "[number]");
	const got = told(
		[
			post(1, {
				lines: [{ start_seconds: 0, text: "call 9999999999999999999" }],
			}),
			post(2, { same_as: "tiktok:9999999999999999999" }),
		],
		masking,
	);
	expect(got.video.posts[0]?.picture_words.lines?.[0]?.text).toBe(
		"call [number]",
	);
	expect(got.video.posts[1]?.picture_words.same_as).toBe(
		"tiktok:9999999999999999999",
	);
});
