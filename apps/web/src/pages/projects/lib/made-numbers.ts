// 「이 출처로 만든 영상」 with its views (#2859). The numbers are the 레퍼런스 보관함's (`GET /api/discover/shelf`, the
// metrics' own count of a video): nothing is counted here, a row is only matched by its project.
import type { MadeVideo, ShelfEntry } from "@fishcut/core/discovery/shelf";
import { versionsOpen } from "@/entities/project/lib/versions.ts";
import type { ProjectSummary } from "@/shared/api";
import { shortCount } from "@/shared/lib/services.ts";

/**
 * What the shelf says of each row of the video `videoId`, by the row's project id. The shelf names one project of a
 * video, so a row it does not name has no answer and is not in the map. A post a person took apart is a second video of
 * the same project: the first, the most viewed, is the row's.
 */
export function madeNumbers(
	entries: readonly ShelfEntry[],
	videoId: string,
	rows: readonly ProjectSummary[],
	projects: readonly ProjectSummary[],
): Map<string, MadeVideo> {
	const made = entries.find((entry) => entry.id === videoId)?.made ?? [];
	const found = new Map<string, MadeVideo>();
	for (const row of rows) {
		// a row stands for its versions, and the shelf may name one of them
		const ids = new Set(
			[row, ...versionsOpen(projects, row)].map((project) => project.id),
		);
		const video = made.find(
			({ project_id }) => project_id !== undefined && ids.has(project_id),
		);
		if (video) found.set(row.id, video);
	}
	return found;
}

/** A row's line about its views; null when there is nothing to say, so a number nobody knows is not written. */
export function viewsLine(
	video: MadeVideo | undefined,
): { words: string; tone?: "low" | "high" } | null {
	if (!video) return null;
	if (!video.posted) return { words: "아직 안 올림" };
	if (video.views === undefined) return null;
	const words = `${shortCount(video.views)}회`;
	// the two tones the 지표 page marks; the others are plain numbers there too
	return video.tone === "low" || video.tone === "high"
		? { words, tone: video.tone }
		: { words };
}
