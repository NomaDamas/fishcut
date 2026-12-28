// A person's open of a listed project, told to the daemon (#2656): its `opened_at` becomes now and, sent from a window or
// a phone, so does its place in the 이어서 만들기 줄. A version counts for its video too (#2726): a CapCut draft project
// is not kept for the next daemon, so its time alone would be lost with it.
import { daemon, type ProjectSummary } from "@/shared/api";
import { videosOf } from "../lib/versions.ts";

/** Settles when every open was answered; a folder that moved away only loses its time. */
export function openInDaemon(
	projects: readonly ProjectSummary[],
	project: ProjectSummary,
): Promise<unknown> {
	return Promise.allSettled(
		[project, ...videosOf(projects, project)].map((p) =>
			daemon.openProject(p.path, {}),
		),
	);
}
