import type { Json } from "@fishcut/core/kernel";
import { tr as label } from "@/shared/lib/page-language.ts";

export type PostParams = Record<string, Json>;
export interface EditorProps {
	channelId: string;
	videoId: string;
	review: (params: PostParams) => void;
}

export interface VideoInfo {
	video_id: string;
	title: string;
	description: string;
	tags?: string[] | null;
	category_id?: string | null;
	privacy: string;
	publish_at?: string | null;
	processing_status?: string | null;
}

export interface VideoFields {
	title: string;
	description: string;
	tags: string;
	category: string;
}

export function fieldsFor(video: VideoInfo): VideoFields {
	return {
		title: video.title,
		description: video.description,
		tags: video.tags?.join("\n") ?? "",
		category: video.category_id ?? "",
	};
}

// Send only explicitly edited fields. A change to the title must not overwrite
// edits made in Studio to the description, tags or category since the read.
export function metadataChanges(
	video: VideoInfo,
	values: VideoFields,
): PostParams {
	const initial = fieldsFor(video);
	const changed: PostParams = {};
	if (values.title !== initial.title) changed.title = values.title;
	if (values.description !== initial.description)
		changed.description = values.description;
	if (values.tags !== initial.tags)
		changed.tags = values.tags
			.split("\n")
			.map((t) => t.trim())
			.filter(Boolean);
	if (values.category !== initial.category)
		changed.category_id = values.category;
	return changed;
}

export function localTime(instant: string): string {
	const when = new Date(instant);
	if (!Number.isFinite(when.getTime())) return "";
	return new Date(when.getTime() - when.getTimezoneOffset() * 60_000)
		.toISOString()
		.slice(0, 16);
}

// The datetime-local field has no offset. Reject a normalized date such as a
// skipped hour, then pin the exact instant for the review and the later apply.
export function futureTime(
	input: string,
	now = Date.now(),
): string | undefined {
	const time = new Date(input);
	if (!(time.getTime() > now) || localTime(input) !== input) return;
	return time.toISOString();
}

export function destructive(params: PostParams) {
	return (
		params.action === "delete" ||
		(params.action === "comment_moderate" && params.status === "rejected")
	);
}

export function reviewSummary(params: PostParams) {
	switch (params.action) {
		case "schedule_set":
			return (
				label("예약 공개 시각 변경", "Schedule release") +
				" (" +
				new Date(String(params.publish_at)).toLocaleString() +
				")"
			);
		case "schedule_cancel":
			return label(
				"예약 취소 후 비공개 유지",
				"Cancel the release and keep the video private",
			);
		case "metadata_update":
			return label(
				"게시 글에서 바꾼 항목만 저장",
				"Save the edited details only",
			);
		case "thumbnail_set":
			return label(
				"선택한 이미지로 썸네일 변경",
				"Replace the thumbnail with the selected image",
			);
		case "caption_add":
			return label("새 자막 트랙 추가", "Add a caption track");
		case "comment_add":
			return params.parent_id
				? label("답글 게시", "Post reply")
				: label("댓글 게시", "Post comment");
		case "comment_moderate":
			return params.status === "rejected"
				? label("댓글과 답글 거부", "Reject thread")
				: params.status === "published"
					? label("댓글 공개", "Publish comment")
					: label("검토 대기로 이동", "Hold comment for review");
		case "hide":
			return label("댓글 숨기기", "Hide comment");
		case "unhide":
			return label("댓글 다시 표시", "Unhide comment");
		case "reply":
			return label("답글 게시", "Post reply");
		case "delete":
			return label("댓글 영구 삭제", "Permanently delete comment");
		default:
			return label("변경할 내용", "Review changes");
	}
}

export function changeNotice(
	params: PostParams,
	result: Record<string, unknown>,
) {
	if (result.record_warning)
		return label(
			"YouTube에서 예약이 바뀌었지만 Fishcut의 기록은 갱신되지 않았습니다. Studio에서 시각을 확인하세요.",
			"YouTube confirmed the schedule change, but the local record could not be updated. Check Studio.",
		);
	if (params.action === "caption_add" && result.status !== "serving") {
		if (result.status === "failed")
			return label(
				"YouTube에서 받은 자막을 처리하지 못했습니다. Studio에서 자막을 확인하세요.",
				"YouTube received the captions but processing failed. Check Studio.",
			);
		if (result.status === "syncing")
			return label(
				"YouTube에서 자막을 처리하고 있습니다.",
				"YouTube is processing the captions.",
			);
		return label(
			"YouTube에서 자막을 받았습니다. Studio에서 처리 결과를 확인하세요.",
			"YouTube received the captions. Check Studio for processing status.",
		);
	}
	return label("변경 사항을 적용했습니다.", "Changes applied.");
}
