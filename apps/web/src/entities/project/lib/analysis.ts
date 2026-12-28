import type { ProjectSource } from "@fishcut/core/protocol";
import type { ProjectSummary } from "@/shared/api";

/** A 분석 프로젝트 (#2541): it holds one analysed video and its conversation, and is not one of the person's videos. */
export type AnalysisProject = ProjectSummary & {
	analysis: NonNullable<ProjectSummary["analysis"]>;
};

export const isAnalysis = (
	project: ProjectSummary,
): project is AnalysisProject => project.analysis !== undefined;

/**
 * The daemon's list in two: the person's videos and the analyses. Every list, count and choice of videos on the
 * screen takes `videos`; only 영상 분석 lists `analyses`.
 */
export function splitAnalyses(projects: readonly ProjectSummary[]): {
	videos: ProjectSummary[];
	analyses: AnalysisProject[];
} {
	const videos: ProjectSummary[] = [];
	const analyses: AnalysisProject[] = [];
	for (const project of projects)
		if (isAnalysis(project)) analyses.push(project);
		else videos.push(project);
	return { videos, analyses };
}

/** The 분석 프로젝트 that the link of this video opens: not a second copy that a 프로젝트 묶음 brought. */
export const analysisOfVideo = (
	analyses: readonly ProjectSummary[] | undefined,
	videoId: string,
): ProjectSummary | undefined =>
	analyses?.find(
		({ analysis }) => analysis?.video_id === videoId && !analysis.copy,
	);

/** The videos made from the video an analysis is about: a project with that video among its 출처. */
export const videosFromSource = (
	videos: readonly ProjectSummary[],
	videoId: string,
): ProjectSummary[] =>
	videos.filter((project) =>
		project.sources?.some((source) => source.video_id === videoId),
	);

/** A project's 출처, one per video, the one its template was made from first: a video can be both kinds. */
export const orderedSources = (project: ProjectSummary): ProjectSource[] => {
	const byVideo = new Map<string, ProjectSource>();
	for (const source of project.sources ?? [])
		if (!byVideo.has(source.video_id) || source.role === "template")
			byVideo.set(source.video_id, source);
	return [...byVideo.values()].sort(
		(a, b) => Number(b.role === "template") - Number(a.role === "template"),
	);
};

/** What an analysis says about its own video: the 출처 the daemon recorded for the link, or just the link. */
export const analysisSource = ({
	sources,
	analysis,
}: AnalysisProject): ProjectSource =>
	sources?.find((source) => source.video_id === analysis.video_id) ?? {
		video_id: analysis.video_id,
		url: analysis.url,
		title: null,
		channel: null,
		role: "reference",
		recorded_at: null,
	};

/** Controls, line breaks and the marks that turn text the other way: a title could dress up the line it stands in. */
const HIDDEN =
	/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/gu;

/** Another person's words (a title, a channel) as one plain line, or null when nothing is left to read. */
export const plainLine = (text: string | null | undefined): string | null =>
	text?.replace(HIDDEN, " ").replace(/\s+/g, " ").trim() || null;

/** A recorded address as a link target: a web address or nothing, whatever the record says. */
export function webAddress(url: string): string | undefined {
	try {
		const { protocol, href } = new URL(url);
		return protocol === "https:" || protocol === "http:" ? href : undefined;
	} catch {
		return undefined;
	}
}

/** The name a 출처 goes by where there is room for one: its title, else its channel, else its address. */
export const sourceName = (source: ProjectSource): string =>
	plainLine(source.title) ??
	plainLine(source.channel) ??
	shortAddress(source.url);

/** The address as people read it, so two links without a title are told apart: "instagram.com/reel/abc". */
const shortAddress = (url: string): string =>
	webAddress(url)
		?.replace(/^https?:\/\/(?:www\.)?/, "")
		.replace(/\/$/, "") ?? "링크";

/** The address of an analysis in the start window; `app/router.ts` reads the same one. */
export const analysisHash = (projectId: string): string =>
	`#/analysis/${encodeURIComponent(projectId)}`;
