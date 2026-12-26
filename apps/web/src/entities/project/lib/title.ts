import type { ProjectSummary } from "@/shared/api";

/**
 * What a person knows the video by: the title its frame shows, on one line, or the project's name while it has none. A
 * phone lists videos by it (#2520); the Mac's cards keep the project's name.
 */
export const projectTitle = ({
	title,
	name,
}: Pick<ProjectSummary, "title" | "name">): string =>
	(title ?? [])
		.map((line) => line.trim())
		.filter(Boolean)
		.join(" ") || name;
