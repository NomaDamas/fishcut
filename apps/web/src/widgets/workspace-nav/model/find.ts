// The start window's 찾기 창: its key and what it lists for a text. The rows are data here (no React), so the rules are
// checked without a browser (test/sidebar.test.ts); `ui/FindWindow.tsx` draws them and runs what they name.
import { isDone, matchesProject, sortProjects } from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import { VIEW_LABELS, WORKSPACE_VIEWS, type WorkspaceView } from "./views.ts";

/**
 * Cmd+K (Ctrl+K off a Mac) opens the 찾기 창, the key Linear, Notion and Slack give their own. It is matched by the
 * physical key so a Korean layout types it too. Exactly one of Cmd and Ctrl, and no Option or Shift: the editor's ⌥K
 * (the value graph, KeyframeMarks) is not this key, and the editor has no 찾기 창.
 */
export function isFindShortcut(event: KeyboardEvent): boolean {
	return (
		event.code === "KeyK" &&
		event.metaKey !== event.ctrlKey &&
		!event.altKey &&
		!event.shiftKey
	);
}

/**
 * Cmd+F on a Mac, Ctrl+F elsewhere: to the page's own search field (`FIND_FIELD`), or the 찾기 창 where a view has none.
 * Unlike Cmd+K only the system's own modifier counts: Ctrl+F in a Mac text field moves the caret. The editor's ⇧⌘F is
 * another key.
 */
export function isPageFindShortcut(
	event: KeyboardEvent,
	mac: boolean,
): boolean {
	return (
		event.code === "KeyF" &&
		event.metaKey === mac &&
		event.ctrlKey === !mac &&
		!event.altKey &&
		!event.shiftKey
	);
}
/** The field a view gives ⌘F (모든 영상's filter). */
export const FIND_FIELD = "input[data-find-field]";

/** How many projects the 영상 group shows: the recent ones with no text, the matching ones with a text. */
export const FIND_RECENT = 5;
export const FIND_MATCHES = 8;

/** What a row of the 찾기 창 does, for `FindWindow` to run. */
export type FindTarget =
	| { kind: "project"; project: ProjectSummary }
	| { kind: "view"; view: WorkspaceView }
	| { kind: "settings" }
	| { kind: "filter-videos"; query: string }
	| { kind: "search-references"; query: string }
	| { kind: "new-video" }
	| { kind: "open-folder" };

export interface FindRow {
	id: string;
	label: string;
	hint?: string;
	target: FindTarget;
}

export interface FindRows {
	videos: FindRow[];
	views: FindRow[];
	actions: FindRow[];
}

export function findRows(
	text: string,
	projects: readonly ProjectSummary[],
	can: { searchReferences: boolean; newVideo: boolean; openFolder: boolean },
): FindRows {
	const q = text.trim();
	const has = (label: string) => label.toLowerCase().includes(q.toLowerCase());
	const matching = projects.filter((p) => matchesProject(p, q));
	const shown = q
		? sortProjects(matching, "recent").slice(0, FIND_MATCHES)
		: sortProjects(
				projects.filter((p) => !isDone(p)),
				"recent",
			).slice(0, FIND_RECENT);
	const videos = shown.map(
		(project): FindRow => ({
			id: `project-${project.id}`,
			label: project.name,
			hint: isDone(project) ? "완료" : "진행 중",
			target: { kind: "project", project },
		}),
	);

	const views: FindRow[] = WORKSPACE_VIEWS.filter(
		(view) => !q || has(VIEW_LABELS[view]),
	).map((view: WorkspaceView) => ({
		id: `view-${view}`,
		label: VIEW_LABELS[view],
		target: { kind: "view", view },
	}));
	if (!q || has("설정"))
		views.push({ id: "settings", label: "설정", target: { kind: "settings" } });
	if (q) {
		views.push({
			id: "filter-videos",
			label: `모든 영상에서 "${q}" 거르기`,
			hint: `${matching.length}개`,
			target: { kind: "filter-videos", query: q },
		});
		if (can.searchReferences)
			views.push({
				id: "search-references",
				label: `레퍼런스 찾기에서 "${q}" 검색`,
				target: { kind: "search-references", query: q },
			});
	}

	const actions: FindRow[] = [];
	if (can.newVideo && (!q || has("새 영상")))
		actions.push({
			id: "new-video",
			label: "새 영상",
			target: { kind: "new-video" },
		});
	if (can.openFolder && (!q || has("기존 폴더 열기")))
		actions.push({
			id: "open-folder",
			label: "기존 폴더 열기",
			target: { kind: "open-folder" },
		});
	return { videos, views, actions };
}
