import { expect, test } from "bun:test";
import { PostReviews, parsePostAction } from "../manage.ts";
import { problems } from "../review.ts";
import { youtubePublishAt } from "../schedule.ts";
import type { Channel } from "../types.ts";

const now = Date.parse("2030-06-05T12:00:00Z");
const channel: Channel = {
	id: "ch_12",
	name: "Example",
	platform: "youtube",
	account: { id: "UC987", title: "Demo" },
	createdAt: new Date(now).toISOString(),
};
const op = { action: "metadata_update", title: "new", video_id: "demo123" };
const edit = parsePostAction(channel, op, false, now);

test("post approval authorizes exactly one action for one account and one connection, for ten minutes", () => {
	const reviews = new PostReviews();
	const { hash } = reviews.prepare(channel, edit, now);
	expect(() =>
		reviews.consume(
			channel,
			parsePostAction(channel, { ...op, title: "changed" }, false, now),
			hash,
			now,
		),
	).toThrow("approval");
	expect(() =>
		reviews.consume({ ...channel, id: "other" }, edit, hash, now),
	).toThrow("approval");
	expect(() =>
		reviews.consume(
			{ ...channel, account: { id: "other", title: "Demo" } },
			edit,
			hash,
			now,
		),
	).toThrow("approval");
	expect(() =>
		reviews.consume({ ...channel, connectedAt: "new login" }, edit, hash, now),
	).toThrow("approval");
	expect(() => new PostReviews().consume(channel, edit, hash, now)).toThrow(
		"approval",
	);
	reviews.consume(channel, edit, hash, now + 599999);
	expect(() => reviews.consume(channel, edit, hash, now + 599999)).toThrow(
		"approval",
	);
	const another = reviews.prepare(channel, edit, now);
	expect(another.hash).not.toBe(hash);
	expect(() =>
		reviews.consume(channel, edit, another.hash, now + 600000),
	).toThrow("approval");
});

test("a GET cannot mutate a service and review refuses read operations or accounts of a different service", () => {
	const ig = { ...channel, platform: "instagram" as const };
	const tt = { ...channel, platform: "tiktok" as const };
	const remove = { action: "delete" as const, media_id: "1", comment_id: "2" };
	expect(() => parsePostAction(channel, op, true, now)).toThrow();
	expect(() => parsePostAction(ig, remove, true, now)).toThrow();
	expect(() => parsePostAction(ig, op, false, now)).toThrow();
	expect(() =>
		parsePostAction(tt, { action: "creator_info" }, false, now),
	).toThrow();
	expect(() =>
		parsePostAction(
			channel,
			{ action: "video_get", video_id: "demo123", title: "write" },
			true,
			now,
		),
	).toThrow();
	expect(parsePostAction(ig, remove, false, now).params).toEqual(remove);
	expect(
		parsePostAction(tt, { action: "creator_info" }, true, now).platform,
	).toBe("tiktok");
});

test("YouTube upload review refuses past, malformed, ambiguous, non-private and non-YouTube schedules", () => {
	const req = {
		channel,
		copy: { title: "demo", description: "", tags: [], pinnedComment: "" },
		privacy: "private" as const,
		madeForKids: false,
		containsSyntheticMedia: false,
	};
	const file = { bytes: 800, name: "video.mp4", sha256: "a".repeat(64) };
	for (const date of [
		"",
		"2000-01-01T08:00:00+09:00",
		"2030-06-05T12:00:00Z",
		"2031-02-29T12:00:00Z",
		"2031-01-02T09:00",
		"2031-01-01T25:00:00Z",
	]) {
		expect(
			problems({ ...req, publishAt: date }, file, { now }).length,
		).toBeGreaterThan(0);
	}
	const publishAt = "2030-06-05T21:00:01+09:00";
	expect(youtubePublishAt(publishAt, now)).toBe("2030-06-05T12:00:01.000Z");
	expect(problems({ ...req, publishAt }, file, { now })).toEqual([]);
	expect(
		problems({ ...req, publishAt, privacy: "public" }, file, { now }),
	).toHaveLength(1);
	expect(
		problems(
			{ ...req, publishAt, channel: { ...channel, platform: "instagram" } },
			file,
			{ now },
		),
	).toHaveLength(1);
});
