import type { ProjectSummary } from "@/shared/api";

/**
 * Whether the daemon counts the project as 완료 (a complete publish record, or the person's 완료로 옮기기). A daemon
 * from before #2083 sends nothing: the project is in progress then.
 */
export const isDone = (project: ProjectSummary): boolean =>
	project.done?.done === true;

/** `projects` split into the two tabs, each keeping the order it came in. */
export function splitByDone(projects: readonly ProjectSummary[]): {
	active: ProjectSummary[];
	done: ProjectSummary[];
} {
	const active: ProjectSummary[] = [];
	const done: ProjectSummary[] = [];
	for (const p of projects) (isDone(p) ? done : active).push(p);
	return { active, done };
}
