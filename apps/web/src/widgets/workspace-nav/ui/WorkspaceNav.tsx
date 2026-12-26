// What the start window's sidebar holds under its head (WorkspaceWindow draws the head): the views, and the settings at
// its foot. The same on every view: the app hands the one list of projects in, so the count does not change with the
// view (the user's report: "지표를 클릭하면 검색이 사라지는 등의" 일관성, 2026-12-09). No tiles and no section word over
// the views: one line icon per view. The videos to go on with are on the home (#2656).
import { useEffect, useRef } from "react";
import { foldVersions, isDone } from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import { isMac, openSettings } from "@/shared/lib";
import { SettingsIcon } from "@/shared/ui";
import {
	VIEW_LABELS,
	WORKSPACE_VIEWS,
	type WorkspaceView,
} from "../model/views.ts";
import { VIEW_ICONS } from "./view-icons.ts";

export function WorkspaceNav({
	view,
	onView,
	projects,
}: {
	view: WorkspaceView;
	onView(view: WorkspaceView): void;
	/** The projects the daemon has open; null until the list is read. */
	projects: readonly ProjectSummary[] | null;
}) {
	// 진행 중 only (#2083), and one for one video, as 모든 영상 has one card: its versions are under it there (#2250)
	const cards = projects
		? foldVersions(projects).filter((p) => !isDone(p)).length
		: null;
	// a narrow window has the views in one line that scrolls: the row of the view on screen is brought into it
	const row = useRef<HTMLUListElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new view moves `aria-current`, which the effect reads.
	useEffect(() => {
		const list = row.current;
		const item = list?.querySelector("[aria-current]")?.parentElement;
		if (!list || !item || list.scrollWidth <= list.clientWidth) return;
		list.scrollLeft =
			item.offsetLeft -
			list.offsetLeft -
			(list.clientWidth - item.offsetWidth) / 2;
	}, [view]);
	return (
		<>
			<nav className="mac-source-list" aria-label="보기 목록">
				<ul ref={row}>
					{WORKSPACE_VIEWS.map((id) => {
						const Icon = VIEW_ICONS[id];
						const current = view === id;
						return (
							<li key={id}>
								<button
									type="button"
									aria-current={current ? "page" : undefined}
									// the view on screen takes no second go: the same rule for all
									onClick={current ? undefined : () => onView(id)}
									data-testid={`nav-${id}`}
								>
									<span className="mac-nav-icon">
										<Icon />
									</span>
									<span className="mac-label">{VIEW_LABELS[id]}</span>
									{id === "videos" && (
										<span
											className="mac-count"
											title={cards === null ? undefined : `진행 중 ${cards}개`}
										>
											{cards}
										</span>
									)}
								</button>
							</li>
						);
					})}
				</ul>
			</nav>
			<div className="mac-sidebar-foot">
				<button
					type="button"
					className="mac-settings"
					data-testid="app-settings"
					aria-keyshortcuts="Meta+, Control+,"
					onClick={() => openSettings()}
				>
					<span className="mac-nav-icon">
						<SettingsIcon />
					</span>
					<span className="mac-label">설정</span>
					<span className="mac-key" aria-hidden="true">
						{isMac() ? "⌘," : "Ctrl+,"}
					</span>
				</button>
			</div>
		</>
	);
}
