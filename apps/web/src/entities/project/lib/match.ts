import type { ProjectSummary } from "@/shared/api";

/**
 * Whether a project matches a text the person typed: its name or its folder holds the text, letter case aside; an empty
 * text matches every project. 모든 영상's filter and the 찾기 창's 영상 rows use this one rule.
 */
export const matchesProject = (project: ProjectSummary, text: string) =>
	`${project.name} ${project.path}`
		.toLowerCase()
		.includes(text.trim().toLowerCase());
