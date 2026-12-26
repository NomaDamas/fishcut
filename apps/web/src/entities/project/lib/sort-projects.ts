import type { ProjectSummary } from "@/shared/api";

/**
 * `projects` in the order `sort` asks for, as a new list. "recent" puts the newest `opened_at` first; a project
 * without one (an older daemon) counts by its place in the daemon's list, which is the order of the first open. "app"
 * is the home's 이어서 만들기 줄 (#2656): what a person opened in the app first, the newest `app_opened_at` first, then
 * the rest as "recent". "name" is the project's name in Korean order with numbers by value ("영상 2" before "영상 10"),
 * the newest first among equal names.
 */
export function sortProjects(
	projects: readonly ProjectSummary[],
	sort: "recent" | "app" | "name",
): ProjectSummary[] {
	// no time, or one that does not read, is older than any time
	const time = (at: string | undefined) => {
		const ms = at ? Date.parse(at) : Number.NaN;
		return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
	};
	const rows = projects.map((project, place) => ({
		project,
		place,
		opened: time(project.opened_at),
		inApp: time(project.app_opened_at),
	}));
	type Row = (typeof rows)[number];
	// two without a time differ by NaN, which falls through like a tie
	const recent = (a: Row, b: Row) => b.opened - a.opened || b.place - a.place;
	const order = {
		recent,
		app: (a: Row, b: Row) => b.inApp - a.inApp || recent(a, b),
		name: (a: Row, b: Row) =>
			a.project.name.localeCompare(b.project.name, "ko", {
				numeric: true,
				sensitivity: "base",
			}) || recent(a, b),
	}[sort];
	return rows.sort(order).map((row) => row.project);
}
