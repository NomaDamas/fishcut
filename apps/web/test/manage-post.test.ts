import { expect, test } from "bun:test";
import {
	changeNotice,
	destructive,
	fieldsFor,
	futureTime,
	metadataChanges,
	reviewSummary,
} from "../src/widgets/publish/ui/manage-post-model.ts";

test("YouTube details preserve untouched fields and allow explicitly clearing tags and description", () => {
	const video = {
		video_id: "test123",
		title: "A title",
		category_id: "22",
		description: "Something",
		privacy: "private",
		tags: ["keep, together", "tag"],
	};
	const fields = fieldsFor(video);
	expect(metadataChanges(video, fields)).toEqual({});
	expect(metadataChanges(video, { ...fields, title: "Changed" })).toEqual({
		title: "Changed",
	});
	expect(
		metadataChanges(video, { ...fields, tags: "", description: "" }),
	).toEqual({ tags: [], description: "" });
});

test("native schedules use a pinned future instant, never a past or normalized date", () => {
	const now = Date.parse("2026-01-01T00:00:00Z");
	expect(futureTime("2000-01-01T00:00", now)).toBeUndefined();
	expect(futureTime("2028-02-30T12:10", now)).toBeUndefined();
	expect(futureTime("2028-02-29T12:10", now)).toBe(
		new Date(2028, 1, 29, 12, 10).toISOString(),
	);
});

test("captions awaiting processing and an out-of-date local schedule are not shown as confirmed", () => {
	const caption = { action: "caption_add" };
	const ok = changeNotice(caption, { status: "serving" });
	for (const status of ["failed", "syncing", null])
		expect(changeNotice(caption, { status })).not.toBe(ok);
	expect(
		changeNotice(
			{ action: "schedule_cancel" },
			{ record_warning: "local_error" },
		),
	).toContain("Studio");
});

test("only permanent deletions and rejecting a thread require separate confirmation", () => {
	expect(destructive({ action: "delete" })).toBe(true);
	expect(destructive({ action: "hide" })).toBe(false);
	expect(destructive({ action: "comment_moderate", status: "rejected" })).toBe(
		true,
	);
	expect(
		destructive({ action: "comment_moderate", status: "heldForReview" }),
	).toBe(false);
	expect(reviewSummary({ action: "schedule_cancel" })).toContain("비공개");
});
