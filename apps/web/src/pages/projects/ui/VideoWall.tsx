// 모든 영상 (#1733): the projects the daemon has open, as posters. Each card shows its name and when it was last opened
// (the folder is the card's tooltip). The sort (최근 연 순, 이름 순) is a view setting kept on this device. Each card has
// a project menu, opened by a right click, the ContextMenu key or Shift+F10, or the card's "..." button: 이름 바꾸기,
// Finder에서 보기 (the desktop app), 완료로 옮기기 or 진행 중으로 되돌리기, 목록에서 빼기, and on a 완료 CapCut draft project
// CapCut 초안 삭제 (#2084). 목록에서 빼기 deletes no file: it only closes the project in the daemon, and the folder opens
// again from 기존 폴더 열기. CapCut 초안 삭제 is the one item that moves a folder (the CapCut draft, to the Trash), and only
// after its dialog is confirmed. With no project
// the page offers 새 영상 만들기. The line under a card's name has the frame's name (a pill, #2021) and the last-opened
// time; a project with neither has no line.
// One video is one card (#2250): its versions, and the projects imported from them, are under its "버전 N" button
// (#2205), which unfolds them under the card's row (VersionsRow), one video at a time; a version opens in the editor
// (#2216) and, while it is open in the daemon, has the project menu too. A video made in CapCut (an empty document) shows
// and opens its newest version; its menu opens the video's own project.
// A video with a recorded 출처 has a line for it under the card (SourceLine, #2542).
// Two tabs, 진행 중 and 완료 (#2083), split the list by the daemon's `done` (a complete publish record, or the person's own
// value). The tab is this page's state (it opens on 진행 중 every time); the search and the sort apply inside the tab.
import {
	Fragment,
	type KeyboardEvent,
	type MouseEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	closeVideo,
	foldVersions,
	isDone,
	splitByDone,
	versionsOpen,
} from "@/entities/project";
import { daemon, type ProjectSummary } from "@/shared/api";
import {
	canShowFile,
	errorMessage,
	lastOpenedLabel,
	readViewSetting,
	showFile,
	writeViewSetting,
} from "@/shared/lib";
import {
	Button,
	ContextMenu,
	type MenuEntry,
	MoreIcon,
	PlusIcon,
	Skeleton,
	SkeletonCards,
	separator,
	Tabs,
} from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import {
	DEFAULT_WALL_SORT,
	isWallSort,
	sortProjects,
	WALL_SORTS,
	type WallSort,
} from "../lib/sort-projects.ts";
import type { ProjectStarter } from "../lib/start-project.ts";
import { FrameName, frameName, ProjectPoster } from "./posters.tsx";
import { RenameDialog } from "./RenameDialog.tsx";
import { SourceLine } from "./SourceLine.tsx";
import { TrashDraftDialog } from "./TrashDraftDialog.tsx";
import { VersionsRow } from "./VersionsRow.tsx";
import s from "./VideoWall.module.css";

/** The sort the person chose, kept on this device (a view setting, not the document). */
const SORT_KEY = "fishcut.videos-sort";

const NO_FINDER = "Finder에서 보기는 데스크톱 앱에서만 쓸 수 있습니다";
const NO_TRASH_DAEMON =
	"이 데몬은 CapCut 초안 삭제를 지원하지 않습니다. 앱을 다시 시작하면 새 데몬이 뜹니다";
const TRASHED = "CapCut 초안을 이미 삭제했습니다";
const NOT_PUBLISHED =
	"Fishcut으로 게시한 영상(그 초안이나 그 초안에 이은 프로젝트의 게시 기록이 완료인 영상)의 초안만 삭제할 수 있습니다";
const UNSAVED = "저장하지 못한 변경이 있어 목록에서 뺄 수 없습니다";
const OLD_DAEMON =
	"이 데몬은 완료 표시를 지원하지 않습니다. 앱을 다시 시작하면 새 데몬이 뜹니다";

type WallTab = "active" | "done";
const TAB_LABEL: { [tab in WallTab]: string } = {
	active: "진행 중",
	done: "완료",
};
const TABS: readonly WallTab[] = ["active", "done"];

interface OpenMenu {
	project: ProjectSummary;
	x: number;
	y: number;
	/** What had the focus: it gets it back when the menu closes. */
	opener: HTMLElement | null;
}

/** Why the CapCut draft of a 완료 project cannot be moved at all (초안 삭제, #2084). */
function draftHeld(project: ProjectSummary): string | undefined {
	const facts = project.capcut_trash;
	if (facts === undefined) return NO_TRASH_DAEMON;
	if (facts.trashed_at !== null) return TRASHED;
	return facts.published ? undefined : NOT_PUBLISHED;
}

/** A menu item; with `reason` it is off and says why. */
const item = (id: string, label: string, reason?: string): MenuEntry => ({
	kind: "item",
	id,
	label,
	...(reason ? { disabled: true, reason } : {}),
});

/** The items of one project's menu; what a project or this window cannot do is off, with the reason. */
export function projectMenuEntries(project: ProjectSummary): MenuEntry[] {
	const unsaved =
		project.saved_revision !== project.revision || !!project.last_save_error;
	const done = isDone(project);
	return [
		...(project.newest_version
			? [item("open-video", "영상 프로젝트 열기")]
			: []),
		item("rename", "이름 바꾸기"),
		item("reveal", "Finder에서 보기", canShowFile() ? undefined : NO_FINDER),
		separator,
		// 완료로 옮기기 for a project in progress, 진행 중으로 되돌리기 for a done one (#2083); a daemon that does not
		// send `done` cannot move it
		item(
			done ? "reopen" : "done",
			done ? "진행 중으로 되돌리기" : "완료로 옮기기",
			project.done === undefined ? OLD_DAEMON : undefined,
		),
		...(project.draft_project === true && done
			? [item("trash-draft", "CapCut 초안 삭제…", draftHeld(project))]
			: []),
		item("remove", "목록에서 빼기", unsaved ? UNSAVED : undefined),
	];
}

export function VideoWall({
	projects,
	analyses,
	error,
	searching,
	start,
	onOpenProject,
	onChanged,
}: {
	/** The projects to list (the search already applied); null while loading. */
	projects: ProjectSummary[] | null;
	/** The analyses a card's 출처 may lead to (#2542); without them it leads to the original. */
	analyses?: readonly ProjectSummary[] | undefined;
	error: string | null;
	searching: boolean;
	start?: ProjectStarter;
	onOpenProject(project: ProjectSummary): void;
	/** A project was renamed or taken out of the list: read the list again. */
	onChanged?(): Promise<void>;
}) {
	const [sort, setSort] = useState<WallSort>(() => {
		const saved = readViewSetting(SORT_KEY);
		return isWallSort(saved) ? saved : DEFAULT_WALL_SORT;
	});
	const [menu, setMenu] = useState<OpenMenu | null>(null);
	const [renaming, setRenaming] = useState<ProjectSummary | null>(null);
	const [trashing, setTrashing] = useState<ProjectSummary | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [tab, setTab] = useState<WallTab>("active");
	/** What the last move between the tabs did, said once for a screen reader and for the eye. */
	const [notice, setNotice] = useState<string | null>(null);
	/** The video whose versions are unfolded; one at a time. */
	const [unfolded, setUnfolded] = useState<string | null>(null);
	const root = useRef<HTMLDivElement>(null);
	// after a card is taken out of the list its button is gone: the focus goes to the first thing on the page
	const [refocus, setRefocus] = useState(0);
	useEffect(() => {
		if (refocus === 0) return;
		// in this order, not one selector list (that finds the first in the page, and the tabs come before the sort)
		for (const selector of [
			"[data-testid=videos-sort]",
			"[data-testid=videos-empty-new]",
			"[role=tab][aria-selected=true]",
		]) {
			const target = root.current?.querySelector<HTMLElement>(selector);
			if (target) {
				target.focus();
				return;
			}
		}
	}, [refocus]);

	const closeMenu = () => {
		menu?.opener?.focus();
		setMenu(null);
	};

	const pick = (id: string) => {
		const target = menu?.project;
		if (!target) return;
		setProblem(null);
		setNotice(null);
		if (id === "open-video")
			onOpenProject({ ...target, newest_version: undefined });
		else if (id === "rename") setRenaming(target);
		else if (id === "trash-draft") setTrashing(target);
		else if (id === "reveal")
			void showFile(target.document_path).then((ok) => {
				if (!ok) setProblem("Finder에서 열지 못했습니다");
			});
		else if (id === "done" || id === "reopen")
			void daemon
				.setProjectDone(target.id, id === "done" ? "done" : "active")
				.then(async (answer) => {
					await onChanged?.();
					setNotice(
						`${answer.project.done?.done ? "완료로 옮겼습니다" : "진행 중으로 되돌렸습니다"}: ${target.name}`,
					);
					setRefocus((n) => n + 1);
				})
				.catch((failure) => setProblem(errorMessage(failure)));
		else if (id === "remove")
			void closeVideo(projects ?? [], target)
				.then(onChanged)
				.then(
					() => setRefocus((n) => n + 1),
					(failure) => setProblem(errorMessage(failure)),
				);
	};

	const onContextMenu = (project: ProjectSummary) => (e: MouseEvent) => {
		e.preventDefault();
		const opener = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(
			".project-item",
		);
		setMenu({ project, x: e.clientX, y: e.clientY, opener });
	};

	const onKeyDown = (project: ProjectSummary) => (e: KeyboardEvent) => {
		if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
		e.preventDefault();
		const opener = e.currentTarget as HTMLElement;
		const box = opener.getBoundingClientRect();
		setMenu({ project, x: box.left + 24, y: box.top + 48, opener });
	};

	// the phone's list has no versions to unfold, so it folds none
	const folds = start !== undefined;
	const split = useMemo(
		() => splitByDone(folds ? foldVersions(projects ?? []) : (projects ?? [])),
		[folds, projects],
	);
	const other: WallTab = tab === "active" ? "done" : "active";
	const sorted = projects ? sortProjects(split[tab], sort) : null;
	const newVideo =
		start && !searching ? (
			<Button
				icon={<PlusIcon />}
				disabled={start.busy}
				data-testid="videos-empty-new"
				onClick={() => void start.create(null)}
			>
				새 영상 만들기
			</Button>
		) : null;

	const menuButton = (project: ProjectSummary) => (
		<button
			type="button"
			className={s.more}
			aria-label="프로젝트 메뉴"
			aria-haspopup="menu"
			aria-expanded={menu?.project.id === project.id}
			data-testid="project-menu-button"
			data-menu-for={project.id}
			onClick={(e) => {
				const opener = e.currentTarget;
				const box = opener.getBoundingClientRect();
				setMenu({ project, x: box.left, y: box.bottom + 4, opener });
			}}
		>
			<MoreIcon size={16} />
		</button>
	);

	return (
		<div className="mac-wall" ref={root}>
			{error ? (
				<p className="warn" role="alert" data-testid="list-error">
					{error}
				</p>
			) : sorted === null ? (
				<Skeleton label="불러오는 중">
					<SkeletonCards count={8} />
				</Skeleton>
			) : projects?.length === 0 ? (
				<div className={s.empty}>
					<p className="mac-empty">
						{searching ? "찾는 영상이 없습니다." : "아직 연 영상이 없습니다."}
					</p>
					{newVideo}
				</div>
			) : (
				<>
					<div className={s.bar}>
						<div className={s.tabs}>
							<Tabs<WallTab>
								look="segmented"
								ariaLabel="영상 보기"
								testId="videos-tabs"
								value={tab}
								onValueChange={(next) => {
									setTab(next);
									setNotice(null);
								}}
								items={TABS.map((id) => ({
									id,
									label: `${TAB_LABEL[id]} ${split[id].length}`,
									ariaLabel: `${TAB_LABEL[id]}, ${split[id].length}개`,
									testId: `videos-tab-${id}`,
									tabId: `videos-tab-${id}`,
									controls: "videos-panel",
								}))}
							/>
						</div>
						{sorted && sorted.length > 0 ? (
							<Select
								aria-label="정렬"
								data-testid="videos-sort"
								value={sort}
								onPick={(next) => {
									setSort(next);
									writeViewSetting(SORT_KEY, next);
								}}
								options={WALL_SORTS.map((o) => [o.id, o.label])}
							/>
						) : null}
					</div>
					{notice ? (
						<p className="dim" role="status" data-testid="wall-notice">
							{notice}
						</p>
					) : null}
					{problem ? (
						<p className="warn" role="alert" data-testid="wall-error">
							{problem}
						</p>
					) : null}
					<div
						id="videos-panel"
						role="tabpanel"
						aria-labelledby={`videos-tab-${tab}`}
						data-tab={tab}
					>
						{sorted && sorted.length === 0 ? (
							<div className={s.empty}>
								<p className="mac-empty" data-testid="videos-tab-empty">
									{searching
										? "찾는 영상이 없습니다."
										: tab === "active"
											? "진행 중인 영상이 없습니다."
											: "완료한 영상이 없습니다. 게시를 마친 영상은 저절로 이곳에 모이고, 카드 메뉴의 완료로 옮기기로 직접 옮길 수도 있습니다."}
								</p>
								{searching && split[other].length > 0 ? (
									<Button
										data-testid="videos-other-tab"
										onClick={() => setTab(other)}
									>
										{TAB_LABEL[other]}에서 {split[other].length}개 보기
									</Button>
								) : null}
								{tab === "active" ? newVideo : null}
							</div>
						) : (
							<ul className={`mac-wall-grid ${s.wall}`} data-sort={sort}>
								{(sorted ?? []).map((p) => {
									const opened = lastOpenedLabel(p.opened_at);
									const frame = frameName(p);
									// the phone's list has no versions: the daemon does not serve them to the remote address
									const versions = start ? (p.versions ?? 0) : 0;
									const open = versions > 0 && unfolded === p.id;
									return (
										<Fragment key={p.id}>
											<li
												className={s.card}
												onContextMenu={start ? onContextMenu(p) : undefined}
											>
												<button
													type="button"
													className="project-item"
													onClick={() => onOpenProject(p)}
													onKeyDown={start ? onKeyDown(p) : undefined}
													data-project-id={p.id}
													title={p.path}
												>
													<ProjectPoster project={p} />
													<strong>{p.name}</strong>
													{frame || opened || p.capcut_trash?.trashed_at ? (
														<span className={s.meta}>
															<span className={s.metaRow}>
																{frame ? <FrameName name={frame} /> : null}
																{p.capcut_trash?.trashed_at ? (
																	<span
																		className={s.trashed}
																		title={`CapCut 초안을 휴지통으로 옮긴 시각 ${new Date(p.capcut_trash.trashed_at).toLocaleString("ko-KR")}`}
																		data-testid="project-capcut-trashed"
																	>
																		CapCut 초안 삭제됨
																	</span>
																) : null}
																{opened ? (
																	<time
																		className={s.opened}
																		dateTime={p.opened_at}
																		title={`마지막으로 연 시각 ${new Date(p.opened_at ?? "").toLocaleString("ko-KR")}`}
																		data-testid="project-opened"
																	>
																		{opened}
																	</time>
																) : null}
															</span>
														</span>
													) : null}
												</button>
												<SourceLine project={p} analyses={analyses} />
												{start ? menuButton(p) : null}
												{versions > 0 ? (
													<button
														type="button"
														className={s.versions}
														aria-expanded={open}
														aria-label={`${p.name}, 버전 ${versions}개`}
														data-testid="project-versions-button"
														data-versions-for={p.id}
														onClick={() => setUnfolded(open ? null : p.id)}
													>
														버전 {versions}
													</button>
												) : null}
											</li>
											{open ? (
												<VersionsRow
													project={p}
													open={versionsOpen(projects ?? [], p)}
													menuButton={menuButton}
													onOpenProject={onOpenProject}
													onClose={() => {
														setUnfolded(null);
														root.current
															?.querySelector<HTMLElement>(
																`[data-versions-for="${CSS.escape(p.id)}"]`,
															)
															?.focus();
													}}
												/>
											) : null}
										</Fragment>
									);
								})}
							</ul>
						)}
					</div>
				</>
			)}
			{menu ? (
				<ContextMenu
					key={`${menu.project.id}:${menu.x}:${menu.y}`}
					x={menu.x}
					y={menu.y}
					entries={projectMenuEntries(menu.project)}
					label="프로젝트 메뉴"
					testId="project-menu"
					onPick={pick}
					onClose={closeMenu}
				/>
			) : null}
			{trashing ? (
				<TrashDraftDialog
					project={trashing}
					onClose={() => setTrashing(null)}
					onDone={() => {
						const done = trashing;
						setTrashing(null);
						void onChanged?.().then(() => {
							setNotice(`CapCut 초안을 휴지통으로 옮겼습니다: ${done.name}`);
							setRefocus((n) => n + 1);
						});
					}}
				/>
			) : null}
			{renaming ? (
				<RenameDialog
					project={renaming}
					onClose={() => setRenaming(null)}
					onDone={() => {
						setRenaming(null);
						void onChanged?.();
					}}
				/>
			) : null}
		</div>
	);
}
