import { describe, expect, test } from "bun:test";
import {
	captionTags,
	INSTAGRAM_HASHTAG_MAX,
	INSTAGRAM_MENTION_MAX,
	type PublishRequest,
	problems,
} from "../review.ts";
import type { Channel, Platform } from "../types.ts";

const file = { name: "a.mp4", bytes: 10, sha256: "0".repeat(64) };

function request(platform: Platform, description: string): PublishRequest {
	const channel: Channel = {
		id: `${platform}-1`,
		platform,
		name: platform,
		createdAt: "2026-11-30T00:00:00Z",
	};
	return {
		channel,
		copy: { title: "Title", description, tags: [], pinnedComment: "" },
		privacy: "public",
		madeForKids: false,
		containsSyntheticMedia: false,
	};
}

const tags = (mark: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${mark}t${i}`).join(" ");

describe("Instagram caption tags", () => {
	test("hashtags and @ tags are counted, not emails or words with # inside", () => {
		expect(
			captionTags("#one #two_2 #한글 a#b mail@example.com @me (@you) @x.y"),
		).toEqual({ hashtags: 3, mentions: 3 });
	});

	// b9ae8a826: vary the two tag counts independently at and on either side of the service limits.
	test("Instagram checks each tag limit independently in generated captions", () => {
		for (const hashtags of [0, 29, 30, 31, 35]) {
			for (const mentions of [0, 18, 19, 20, 25]) {
				const description = `${tags("#", hashtags)} @mail.example.invalid is one tag; first@example.com ignores the email. ${tags("@", mentions)}`;
				const counts = { hashtags, mentions: mentions + 1 };
				expect(captionTags(description)).toEqual(counts);
				const issues = problems(request("instagram", description), file);
				expect(issues.some((s) => s.includes(" hashtags"))).toBe(
					hashtags > INSTAGRAM_HASHTAG_MAX,
				);
				expect(issues.some((s) => s.includes(" @ tags"))).toBe(
					counts.mentions > INSTAGRAM_MENTION_MAX,
				);
			}
		}
	});

	test("the limits are Instagram's only", () => {
		const many = `${tags("#", 40)} ${tags("@", 30)}`;
		expect(problems(request("tiktok", many), file)).toEqual([]);
	});
});
