import type { ProjectSummary } from "@/shared/api";
import { isDone } from "./done.ts";

/** A project linked to drafts other than its own: a video, which its versions go under. */
const isVideo = (p: ProjectSummary): boolean =>
	(p.version_ids ?? []).some((id) => id !== p.version_id);

/** The open projects that are versions of `video`: CapCut drafts opened here and projects imported from them. */
export function versionsOpen(
	projects: readonly ProjectSummary[],
	video: ProjectSummary,
): ProjectSummary[] {
	return projects.filter(
		(p) =>
			p.id !== video.id &&
			!isVideo(p) &&
			p.version_id !== undefined &&
			(video.version_ids ?? []).includes(p.version_id),
	);
}

/** The videos of `projects` that `project` is a version of (the other way round from `versionsOpen`). */
export function videosOf(
	projects: readonly ProjectSummary[],
	project: ProjectSummary,
): ProjectSummary[] {
	return projects.filter((video) =>
		versionsOpen(projects, video).some((v) => v.id === project.id),
	);
}

/**
 * One card for one video (#2250): `projects` without those that are a version of a listed video, which are under its
 * 버전 N, and without working copies (a draft an agent puts together outside the CapCut drafts folder). The video's own
 * card stands for its versions: it was last opened, and last opened in the app, when the last of them was, and it is
 * 완료 when one of them is published or moved there, unless the person moved the video back to 진행 중.
 * A draft keeps its card when no listed video has it (a search can leave the video out).
 */
export function foldVersions(
	projects: readonly ProjectSummary[],
): ProjectSummary[] {
	const under = new Set<string>();
	const videos = new Map<string, ProjectSummary>();
	for (const p of projects) {
		if (!isVideo(p)) continue;
		const open = versionsOpen(projects, p);
		for (const v of open) under.add(v.id);
		const latest = (key: "opened_at" | "app_opened_at") =>
			[p, ...open]
				.map((v) => v[key])
				.filter((at) => at !== undefined)
				.sort()
				.at(-1);
		const opened_at = latest("opened_at");
		const app_opened_at = latest("app_opened_at");
		const done =
			p.done && !isDone(p) && p.done.override !== "active"
				? open.find(isDone)?.done
				: undefined;
		videos.set(p.id, {
			...p,
			...(opened_at ? { opened_at } : {}),
			...(app_opened_at ? { app_opened_at } : {}),
			...(p.done && done
				? { done: { ...p.done, done: true, by: done.by } }
				: {}),
		});
	}
	return projects
		.filter((p) => !under.has(p.id) && !p.work_copy)
		.map((p) => videos.get(p.id) ?? p);
}
