// The videos of a phone's lists (#2520): one row for one video, as 모든 영상 has one card, with what Pi does in it.
import type { PiConversationSummary } from "@fishcut/core/agent";
import {
	foldVersions,
	isDone,
	projectTitle,
	sortProjects,
	versionsOpen,
} from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import {
	type PiOverview,
	urgentFirst,
	type VideoStatus,
	videoStatus,
} from "@/widgets/ai-dock";

export interface PhoneVideo {
	/** The card: its picture, its name. */
	project: ProjectSummary;
	/** The project and the versions of it that are open. */
	ids: readonly string[];
	/** What a tap opens: the project, or the version of it where Pi works, waits or has answered. */
	open: ProjectSummary;
	title: string;
	status: VideoStatus;
	done: boolean;
}

/** `projects` as cards, the ones that need the person first, then the last opened. */
export function phoneVideos(
	projects: readonly ProjectSummary[],
	{
		activity,
		conversations,
		answered,
	}: Pick<PiOverview, "activity" | "conversations" | "answered">,
	now = new Date(),
): PhoneVideo[] {
	const talks = new Map<string, PiConversationSummary>();
	for (const talk of conversations ?? [])
		if (!talks.has(talk.project_id)) talks.set(talk.project_id, talk);
	const seen = (project: ProjectSummary) => ({
		project,
		status: videoStatus(
			{
				activity: activity.get(project.id),
				talk: talks.get(project.id),
				answered: answered.has(project.id),
				openedAt: project.opened_at,
			},
			now,
		),
	});
	return urgentFirst(
		sortProjects(foldVersions(projects), "recent").map((project) => {
			const all = [project, ...versionsOpen(projects, project)];
			const own = seen(project);
			const [first = own] = urgentFirst(all.map(seen));
			return {
				project,
				ids: all.map((p) => p.id),
				open: first.project,
				title: projectTitle(project),
				status: first.status,
				done: isDone(project),
			};
		}),
	);
}

/**
 * The home's rows: videos in progress, and a finished one only while Pi works, waits or has answered there. The ones that
 * need the person come first, then the order of the Mac's 이어서 만들기 줄: what they opened in the app before the rest
 * (#2656). 모든 영상 keeps the order `videos` came in.
 */
export function homeVideos(videos: readonly PhoneVideo[]): PhoneVideo[] {
	const cards = new Map(
		videos
			.filter((video) => !video.done || video.status.kind !== "quiet")
			.map((video) => [video.project, video]),
	);
	// reversed: a tie goes to the later place, so two that compare equal stay as `videos` had them
	const ordered = sortProjects([...cards.keys()].reverse(), "app");
	return urgentFirst(ordered.flatMap((project) => cards.get(project) ?? []));
}

/** What the words of the home's prompt are for. */
export interface HomeTarget {
	/** The project they go to; undefined is a new video. */
	id: string | undefined;
	/** Its card; undefined for a new video, and for one that has left the list. */
	video: PhoneVideo | undefined;
}

/**
 * The video the person chose, also when it is done by now or Pi went on in another version of it, or else a new one. Where
 * none can start it is the home's first video.
 */
export function homeTarget(
	chosen: string | undefined,
	videos: readonly PhoneVideo[],
	startsVideo: boolean,
): HomeTarget {
	if (chosen !== undefined)
		return { id: chosen, video: videos.find((v) => v.ids.includes(chosen)) };
	const video = startsVideo ? undefined : homeVideos(videos)[0];
	return { id: video?.open.id, video };
}
