// The start window's 찾기 창 (단어장 「찾기 창」): ⌘K or the magnifier in the sidebar's head opens it on every view of the
// start window alike. It finds a video (opens it in the editor), a view, and a thing to do; typing changes
// nothing on the page until a row is chosen. The rows are `model/find.ts`'s; the owner (the app) says what the 할 일
// rows and the 레퍼런스 찾기 row do, and leaves out the ones it cannot do there (the remote address makes no project).
import { type RefObject, useEffect, useState } from "react";
import type { ProjectSummary } from "@/shared/api";
import { openSettings } from "@/shared/lib";
import {
	FindDialog,
	type FindGroup,
	type FindItem,
	FolderOpenIcon,
	PlusIcon,
	ReferencesIcon,
	SearchIcon,
	SettingsIcon,
	VideosIcon,
} from "@/shared/ui";
import { type FindRow, type FindTarget, findRows } from "../model/find.ts";
import type { WorkspaceView } from "../model/views.ts";
import { VIEW_ICONS } from "./view-icons.ts";

/** What the 찾기 창's rows that change the page do; a row whose action is missing is not listed. */
export interface FindActions {
	/** 모든 영상 with its filter set to the text. */
	onFilterVideos(query: string): void;
	/** 레퍼런스 찾기 with a search for the text. */
	onSearchReferences?(query: string): void;
	/** A new empty video in the editor. */
	onNewVideo?(): void;
	/** A project folder that exists, picked in the system's folder picker. */
	onOpenFolder?(): void;
}

function iconOf(target: FindTarget) {
	switch (target.kind) {
		case "project":
		case "filter-videos":
			return <VideosIcon />;
		case "view": {
			const Icon = VIEW_ICONS[target.view];
			return <Icon />;
		}
		case "settings":
			return <SettingsIcon />;
		case "search-references":
			return <ReferencesIcon />;
		case "new-video":
			return <PlusIcon />;
		case "open-folder":
			return <FolderOpenIcon />;
	}
}

export function FindWindow({
	open,
	onOpenChange,
	projects,
	onView,
	onOpenProject,
	actions,
	container,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	projects: readonly ProjectSummary[] | null;
	onView(view: WorkspaceView): void;
	onOpenProject(project: ProjectSummary): void;
	actions: FindActions;
	container: RefObject<HTMLElement | null>;
}) {
	const [query, setQuery] = useState("");
	// each opening starts with an empty field
	useEffect(() => {
		if (open) setQuery("");
	}, [open]);
	const rows = findRows(query, projects ?? [], {
		searchReferences: actions.onSearchReferences !== undefined,
		newVideo: actions.onNewVideo !== undefined,
		openFolder: actions.onOpenFolder !== undefined,
	});
	const run = (target: FindTarget) => {
		switch (target.kind) {
			case "project":
				return onOpenProject(target.project);
			case "view":
				return onView(target.view);
			case "settings":
				return openSettings();
			case "filter-videos":
				return actions.onFilterVideos(target.query);
			case "search-references":
				return actions.onSearchReferences?.(target.query);
			case "new-video":
				return actions.onNewVideo?.();
			case "open-folder":
				return actions.onOpenFolder?.();
		}
	};
	const item = (row: FindRow): FindItem => ({
		id: row.id,
		label: row.label,
		...(row.hint ? { hint: row.hint } : {}),
		icon: iconOf(row.target),
		run: () => run(row.target),
		testId: `find-${row.id}`,
	});
	const groups: FindGroup[] = [
		{ id: "videos", label: "영상", items: rows.videos.map(item) },
		{ id: "views", label: "화면", items: rows.views.map(item) },
		{ id: "actions", label: "할 일", items: rows.actions.map(item) },
	];
	return (
		<FindDialog
			open={open}
			onOpenChange={onOpenChange}
			title="찾기"
			placeholder="영상, 화면, 할 일 찾기"
			query={query}
			onQuery={setQuery}
			groups={groups}
			empty="찾는 것이 없습니다."
			container={container}
			icon={<SearchIcon size={18} />}
			data-testid="find-window"
		/>
	);
}
