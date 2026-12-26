// The words on the picture in the answer of `publish report --video` (#2876), as the CLI puts them in and as a person
// reads them. Invented posts and words only (apps/web/test/metrics-fixture.ts).
import { describe, expect, test } from "bun:test";
import { metricsFixture } from "../../web/test/metrics-fixture.ts";
import {
	publishReport,
	publishReportText,
	reportQuestion,
	type VideoAnswer,
	withPictureWords,
} from "../src/publish-report.ts";

const NOW = Date.parse("2026-06-15T12:00:00Z");

/** A video of three posts. */
function video(): VideoAnswer {
	const fixture = metricsFixture(NOW);
	const listed = publishReport(fixture, reportQuestion({ limit: "9999" }), NOW);
	const row =
		"videos" in listed
			? listed.videos.list.find((v) => v.posts.length === 3)
			: undefined;
	if (!row) throw new Error("the fixture has a video of three posts");
	return publishReport(
		fixture,
		reportQuestion({ video: row.id }),
		NOW,
	) as VideoAnswer;
}

describe("the words on the picture", () => {
	test("go to their post, with a line that says they are the document as it is now", () => {
		const answer = video();
		const [a, b, c] = answer.video.posts.map((p) => p.id) as [
			string,
			string,
			string,
		];
		const got = withPictureWords(answer, [
			{
				id: a,
				picture_words: {
					lines: [
						{ start_seconds: 0, text: "would you" },
						{ start_seconds: 1.96, text: "open\u0007it?\nnow" },
					],
					left_out: 3,
				},
			},
			{ id: b, picture_words: { same_as: a } },
			{ id: c, picture_words: { none: "no_text_segments" } },
		]);
		expect(got.video.posts.map((p) => p.picture_words)).toEqual([
			expect.objectContaining({ left_out: 3 }),
			{ same_as: a },
			{ none: "no_text_segments" },
		]);
		expect(got.video.picture_words_note).toContain(
			"may have changed after publishing",
		);

		const text = publishReportText(got);
		expect(text).toContain(
			[
				"    words on the picture:",
				"      0s  would you",
				// a word cannot make a line of the report
				"      1.96s  open it? now",
				"      (3 more left out)",
			].join("\n"),
		);
		expect(text).toContain(`    words on the picture: the same as ${a}`);
		expect(text).toContain(
			"    no words on the picture: the project's document has no text segments",
		);
		expect(text).toContain("may have changed after publishing");
	});

	test("say which of the other reasons left them out", () => {
		const answer = video();
		const [a, b] = answer.video.posts.map((p) => p.id) as [string, string];
		const text = publishReportText(
			withPictureWords(answer, [
				{
					id: a,
					picture_words: { none: "not_published_from_a_fishcut_project" },
				},
				{ id: b, picture_words: { none: "project_unreadable" } },
			]),
		);
		expect(text).toContain(
			"no words on the picture: no Fishcut project on this computer published this post",
		);
		expect(text).toContain(
			"no words on the picture: the project cannot be read (moved, deleted, or a document this Fishcut does not open)",
		);
	});

	test("an older daemon that gives none is said, and no post is given a reason", () => {
		const answer = video();
		const got = withPictureWords(answer, undefined);
		expect(got.video.posts).toEqual(answer.video.posts);
		expect(got.video.picture_words_note).toContain("older");
		expect(publishReportText(got)).toContain("older");
		expect(publishReportText(got)).not.toContain("no words on the picture");
	});
});
