// The edits that turn a video segment's asset range into a new video asset (docs/glossary.md "영상 처리", "자동 배경
// 제거", "AI 영상 편집", #1169): the one list the daemon's jobs (apps/server/src/video-edit-jobs.ts), the CLI and the
// screen read. Browser-safe: plain data, no Node imports.

/**
 * 영상 처리: ffmpeg filters run on the segment's range (ffmpeg is a separate program, never linked). `filter` is the
 * video filter chain; `slowed` processes need a segment slower than 1x (광학 흐름 makes the in-between frames of a
 * slowed segment, so its result plays at 1x for the segment's length).
 */
export const VIDEO_PROCESSES = [
	{
		id: "stabilize",
		label: "손떨림 보정",
		filter: "deshake=rx=32:ry=32",
		slowed: false,
	},
	{
		id: "denoise",
		label: "노이즈 감소",
		filter: "hqdn3d=4:3:6:4.5",
		slowed: false,
	},
	{
		id: "deflicker",
		label: "깜박임 제거",
		filter: "deflicker=size=5:mode=am",
		slowed: false,
	},
	{
		id: "optical_flow",
		label: "광학 흐름",
		filter: "minterpolate=mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
		slowed: true,
	},
] as const;
export type VideoProcessId = (typeof VIDEO_PROCESSES)[number]["id"];

export function videoProcess(
	id: string,
): (typeof VIDEO_PROCESSES)[number] | undefined {
	return VIDEO_PROCESSES.find((p) => p.id === id);
}

/**
 * AI 영상 편집 kinds, in the CapCut식 order of the 기본 and 보정 tabs. Each is one `video.ai_edit` job with
 * `edit: <id>`; a provider module that registers a `video_ai_edit` model lists the ids it serves in its model's
 * `params.edits`. None ships (no paid API, no cloud, no big download without asking).
 */
export const AI_EDITS = [
	{ id: "enhance", label: "품질 보정" },
	{ id: "ai_erase", label: "AI 삭제" },
	{ id: "ai_expand", label: "AI 확장" },
	{ id: "ai_remix", label: "AI 리믹스" },
	{ id: "gaze", label: "시선 맞춤" },
	{ id: "lip_sync", label: "입 모양 일치" },
	{ id: "relight", label: "재조명" },
	{ id: "auto_reframe", label: "자동 리프레임" },
	{ id: "ai_motion", label: "AI 움직임" },
	{ id: "camera_tracking", label: "카메라 트래킹" },
	{ id: "retouch", label: "인물 보정" },
] as const;
export type AiEditId = (typeof AI_EDITS)[number]["id"];

export function aiEdit(id: string): (typeof AI_EDITS)[number] | undefined {
	return AI_EDITS.find((e) => e.id === id);
}

/** History labels of the three jobs. */
export const VIDEO_EDIT_LABELS = {
	process: "영상 처리",
	background: "자동 배경 제거",
	ai: "AI 영상 편집",
} as const;
